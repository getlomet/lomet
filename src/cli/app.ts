// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The CLI without `process`: argv, environment, working directory and today
// in; stdout text, stderr text and the exit code out. cli/main.ts is the only
// caller that touches the real process (docs/architecture.md sections 2 and 3).

import * as path from "node:path";
import { loadConfig } from "../config/load.js";
import type { Config } from "../config/schema.js";
import { discover, findRoot } from "../core/discover.js";
import { runCheck } from "../core/run.js";
import { err, ok, type Result } from "../core/result.js";
import { resolveDataDir, type DataDirError } from "../fs/data-dir.js";
import {
  CLAUDE_CONFIG_DIR_VARIABLE,
  claudeSettingsPath,
  type HostPathError,
} from "../fs/host-config.js";
import { createRepoFs, hasGitEntry, type RepoFs } from "../fs/safe-fs.js";
import { runClaudeCodeInstall, type LometInvocation } from "../install/claude-code.js";
import { clientConfig, type PrintOnlyTarget } from "../install/client-config.js";
import { stableInvocation, type PathProbe } from "../install/stable-path.js";
import {
  clientConfigLines,
  clientUninstallLines,
  helpText,
  installReportLines,
  toolErrorLines,
} from "../messages.js";
import {
  helpWidth,
  isGithubActions,
  resolveOutputSettings,
  type Environment,
} from "../output/env.js";
import { inertBlock, inertJson, renderGithub } from "../output/github.js";
import { renderJson } from "../output/json.js";
import { renderText } from "../output/text.js";
import { wrapText } from "../output/wrap.js";
import { VERSION } from "../version.js";
import { parseCommandLine, type CheckOptions } from "./args.js";
import { runAsk, type MemoryRuntime, type StoreRequest } from "./ask.js";
import { runDoctor } from "./doctor.js";
import { runInit } from "./init.js";
import { runCardCommand } from "./memory-commands.js";
import { runMorning } from "./morning.js";
import { runPrivacy } from "./privacy.js";
import { runNow, runProject } from "./project-commands.js";
import { runReview } from "./review.js";
import type { ToolError } from "./tool-error.js";
import { runUsage } from "./usage.js";
import type { UserPlace } from "./user-layer.js";
import { runChanges, runView, runWhere } from "./view.js";

export interface CliInput {
  /** Arguments after the node binary and script. */
  readonly argv: readonly string[];
  readonly environment: Environment;
  /** Absolute current directory. */
  readonly cwd: string;
  /** Today in UTC as `YYYY-MM-DD`; `--today` overrides it. */
  readonly today: string;
  /** The clock. Names settings.json backups. */
  readonly now: () => Date;
  /** Absolute paths of node and cli.js, for the commands `lomet install` writes. */
  readonly invocation: LometInvocation;
  /**
   * Resolves links on the real disk, so `lomet install` can print the node
   * on PATH in place of the versioned path it links to. Without it the
   * install prints `invocation` as it is.
   */
  readonly pathProbe?: PathProbe;
  /**
   * node:sqlite, the time zone, randomness and the segmenter for the memory
   * commands; main loads them, after its warning filter, only for those.
   */
  readonly memory?: MemoryRuntime;
  /** `process.versions.node`, for `lomet doctor`; main always passes it. */
  readonly nodeVersion?: string;
}

export interface CliOutput {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: 0 | 1 | 2;
  /** Write stderr before stdout: a warning the user needs before reading the output. */
  readonly stderrFirst?: boolean;
}

function failed(...errors: readonly ToolError[]): CliOutput {
  const lines = errors.flatMap((error) => toolErrorLines(error));
  return { stdout: "", stderr: `${lines.join("\n")}\n`, exitCode: 2 };
}

export type RepoRelative =
  { readonly kind: "inside"; readonly path: string } | { readonly kind: "outside" };

/** A path typed relative to `cwd`, as a POSIX path relative to `root` (D1). */
export function repoRelativePath(cwd: string, root: string, typed: string): RepoRelative {
  const relative = path.relative(root, path.resolve(cwd, typed));
  if (relative === "") return { kind: "inside", path: "." };
  if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`))
    return { kind: "outside" };
  return { kind: "inside", path: relative.split(path.sep).join("/") };
}

type Loaded =
  | { readonly kind: "ok"; readonly config: Config }
  | { readonly kind: "error"; readonly error: ToolError };

function loadCheckConfig(
  repoFs: RepoFs,
  input: CliInput,
  root: string,
  typed: string | undefined,
): Loaded {
  let explicitPath: string | undefined;
  if (typed !== undefined) {
    const resolved = repoRelativePath(input.cwd, root, typed);
    if (resolved.kind === "outside")
      return { kind: "error", error: { code: "path-outside-root", path: typed } };
    explicitPath = resolved.path;
  }
  const outcome = loadConfig(repoFs, explicitPath);
  if (outcome.kind === "ok") return outcome;
  const shownPath = typed ?? outcome.path;
  const [first] = outcome.errors;
  if (first?.key === "" && first.problem.code === "missing")
    return { kind: "error", error: { code: "path-missing", path: shownPath } };
  return { kind: "error", error: { code: "config", path: shownPath, errors: outcome.errors } };
}

function runCheckCommand(input: CliInput, options: CheckOptions): CliOutput {
  const root = findRoot(input.cwd, hasGitEntry);
  const created = createRepoFs(root);
  if (created.kind !== "ok") return failed({ code: "root-unreadable", path: root });
  const { repoFs } = created;

  const loaded = loadCheckConfig(repoFs, input, root, options.config);
  if (loaded.kind === "error") return failed(loaded.error);

  const typedByRepoPath = new Map<string, string>();
  const outside: ToolError[] = [];
  for (const typed of options.paths) {
    const resolved = repoRelativePath(input.cwd, root, typed);
    if (resolved.kind === "outside") outside.push({ code: "path-outside-root", path: typed });
    else typedByRepoPath.set(resolved.path, typed);
  }
  if (outside.length > 0) return failed(...outside);

  const discovery = discover(repoFs, {
    include: loaded.config.include,
    ignore: loaded.config.ignore,
    paths: [...typedByRepoPath.keys()],
  });
  const today = options.today ?? input.today;
  const outcome = runCheck({
    config: loaded.config,
    discovery,
    repoFs,
    today,
    strict: options.strict,
  });
  if (outcome.kind === "argument-error") {
    // With no path argument, the only argument is the root the walk starts at.
    if (options.paths.length === 0) return failed({ code: "root-unreadable", path: root });
    const shown = typedByRepoPath.get(outcome.path) ?? outcome.path;
    switch (outcome.problem) {
      case "file-missing":
        return failed({ code: "path-missing", path: shown });
      case "file-outside-root":
        return failed({ code: "path-outside-root", path: shown });
      case "file-too-large":
        return failed({ code: "path-too-large", path: shown });
      case "file-unreadable":
        return failed({ code: "path-unreadable", path: shown });
    }
  }

  const { report } = outcome;
  const settings = resolveOutputSettings(input.environment, options);
  // The runner reads stdout for workflow commands too, and repo paths reach
  // every format, so an explicit --format text or json stays inert there:
  // text the way GitHub output keeps it, JSON with no `#` left.
  const onActions = isGithubActions(input.environment);
  let stdout: string;
  if (settings.format === "json") {
    const json = renderJson(report, { version: VERSION, today });
    stdout = onActions ? inertJson(json) : json;
  } else if (settings.format === "github") {
    stdout = renderGithub(report, settings);
  } else {
    const text = renderText(report, settings);
    stdout = onActions ? inertBlock(text) : text;
  }
  return { stdout, stderr: "", exitCode: report.exitCode };
}

/**
 * `lomet check` on GitHub Actions, in any format. The runner reads stderr for
 * workflow commands too, and a failure can quote repo text: a config key such
 * as `x##[add-mask]y`, a path from lomet.yaml, or a path or flag a workflow
 * built from the repo's file names. inertBlock keeps it inert, as it does for
 * the text in GitHub output.
 */
function inertCheckStderr(input: CliInput, output: CliOutput): CliOutput {
  if (!isGithubActions(input.environment)) return output;
  return { ...output, stderr: inertBlock(output.stderr) };
}

export function runCli(input: CliInput): CliOutput {
  const parsed = parseCommandLine(input.argv);
  switch (parsed.kind) {
    case "error":
      return input.argv[0] === "check"
        ? inertCheckStderr(input, failed(parsed.error))
        : failed(parsed.error);
    case "help":
      return {
        stdout: wrapText(helpText(parsed.command), helpWidth(input.environment)),
        stderr: "",
        exitCode: 0,
      };
    case "version":
      return { stdout: `${VERSION}\n`, stderr: "", exitCode: 0 };
    case "init": {
      const outcome = runInit(findRoot(input.cwd, hasGitEntry), parsed.force);
      if (outcome.kind === "error") return failed(outcome.error);
      return { stdout: `${outcome.lines.join("\n")}\n`, stderr: "", exitCode: 0 };
    }
    case "check":
      return inertCheckStderr(input, runCheckCommand(input, parsed.options));
    case "install":
      return parsed.target === "claude-code"
        ? runInstallCommand(input, "install", parsed.yes, !parsed.markdownView)
        : runClientConfigCommand(input, "install", parsed.target);
    case "uninstall":
      return parsed.target === "claude-code"
        ? runInstallCommand(input, "uninstall", parsed.yes, false)
        : runClientConfigCommand(input, "uninstall", parsed.target);
    case "ask": {
      const { env, platform, homeDir } = input.environment;
      const dataDir = resolveDataDir({ env, platform, homeDir });
      if (dataDir.kind === "error") return failed(envPathError(dataDir.error));
      return runAsk({
        action: parsed.action,
        dataDir: dataDir.value,
        platform,
        memory: input.memory,
        now: input.now,
        place: placeOf(input),
      });
    }
    case "usage": {
      const request = storeRequest(input);
      if (request.kind === "error") return failed(request.error);
      const lines = runUsage(request.value);
      if (lines.kind === "error") return failed(lines.error);
      return { stdout: `${lines.value.join("\n")}\n`, stderr: "", exitCode: 0 };
    }
    case "morning":
    case "view":
    case "where":
    case "changes": {
      const request = storeRequest(input);
      if (request.kind === "error") return failed(request.error);
      const listRequest = { ...request.value, all: parsed.all, place: placeOf(input) };
      const page =
        parsed.kind === "morning"
          ? runMorning(listRequest)
          : parsed.kind === "view"
            ? runView(listRequest)
            : parsed.kind === "where"
              ? runWhere(listRequest)
              : runChanges(listRequest);
      if (page.kind === "error") return failed(page.error);
      const { lines, warning } = page.value;
      return {
        // A quiet morning card has no lines, and then nothing is printed.
        stdout: lines.length === 0 ? "" : `${lines.join("\n")}\n`,
        stderr: "",
        exitCode: 0,
        // A LOMET_PROJECT Lomet could not use: said before the page.
        ...(warning.length === 0 ? {} : { stderr: `${warning.join("\n")}\n`, stderrFirst: true }),
      };
    }
    case "review": {
      const request = storeRequest(input);
      if (request.kind === "error") return failed(request.error);
      return runReview({ ...request.value, place: placeOf(input) });
    }
    case "privacy": {
      const request = storeRequest(input);
      if (request.kind === "error") return failed(request.error);
      return runPrivacy(
        { all: parsed.all, quiet: parsed.quiet },
        { ...request.value, environment: input.environment, cwd: input.cwd },
      );
    }
    case "doctor": {
      const request = storeRequest(input);
      if (request.kind === "error") return failed(request.error);
      const doctor = runDoctor({
        ...request.value,
        nodeVersion: input.nodeVersion,
        place: placeOf(input),
      });
      return { ...doctor, stderr: "" };
    }
    case "project":
    case "now": {
      const request = storeRequest(input);
      if (request.kind === "error") return failed(request.error);
      const commandInput = { ...request.value, environment: input.environment, cwd: input.cwd };
      return parsed.kind === "project"
        ? runProject(parsed.action, commandInput)
        : runNow({ project: parsed.project, quiet: parsed.quiet }, commandInput);
    }
    case "card": {
      const { memory } = input;
      if (memory === undefined) throw new Error("card commands need the memory runtime");
      return runCardCommand(parsed.command, {
        environment: input.environment,
        cwd: input.cwd,
        sqlite: memory.sqlite,
        nowMs: () => input.now().getTime(),
        randomBytes: memory.randomBytes,
        segmenter: memory.segmenter,
      });
    }
    case "hook":
      // A hook reads stdin and the store, so cli/main runs it through
      // runHookCommand; reaching this line is a bug.
      throw new Error("lomet hook runs through runHookCommand");
    case "mcp":
      // lomet mcp is long-running and needs the streams; cli/main sends it
      // to runMcpCommand (cli/mcp-command.ts) before it calls runCli.
      throw new Error("lomet mcp runs through runMcpCommand, not runCli");
  }
}

function placeOf(input: CliInput): UserPlace {
  return { environment: input.environment, cwd: input.cwd };
}

/** Where a memory command opens the store: the data dir from LOMET_HOME or the home dir. */
function storeRequest(input: CliInput): Result<StoreRequest, ToolError> {
  const { env, platform, homeDir } = input.environment;
  const dataDir = resolveDataDir({ env, platform, homeDir });
  if (dataDir.kind === "error") return err(envPathError(dataDir.error));
  return ok({ dataDir: dataDir.value, platform, memory: input.memory, now: input.now });
}

/** `target`: set by `lomet install claude-code`, whose advice names its own variables. */
export function envPathError(
  error: DataDirError | HostPathError,
  target?: "claude-code",
): ToolError {
  switch (error.kind) {
    case "no-home-dir":
      return target === undefined ? { code: "no-home-dir" } : { code: "no-home-dir", target };
    case "relative-lomet-home":
      return { code: "relative-env-path", variable: "LOMET_HOME", value: error.value };
    case "relative-claude-config-dir":
      return {
        code: "relative-env-path",
        variable: CLAUDE_CONFIG_DIR_VARIABLE,
        value: error.value,
      };
  }
}

/** The node and cli.js paths every `lomet install` target prints or writes. */
function installInvocation(input: CliInput): LometInvocation {
  const { env, platform } = input.environment;
  return input.pathProbe === undefined
    ? input.invocation
    : stableInvocation(input.invocation, { env, platform, probe: input.pathProbe });
}

/**
 * `lomet install codex|antigravity` prints the entry to paste, and
 * `lomet uninstall` the same targets prints how to remove it. Neither writes:
 * client-config.ts builds text only.
 */
function runClientConfigCommand(
  input: CliInput,
  action: "install" | "uninstall",
  target: PrintOnlyTarget,
): CliOutput {
  const { env, platform, homeDir } = input.environment;
  const invocation = installInvocation(input);
  const config = clientConfig(target, { env, platform, homeDir, invocation });
  if (config.kind === "error") return failed(config.error);
  const dataDir = resolveDataDir({ env, platform, homeDir });
  const lines =
    action === "install"
      ? clientConfigLines(config.value)
      : clientUninstallLines(config.value, dataDir.kind === "ok" ? dataDir.value : undefined);
  return { stdout: `${lines.join("\n")}\n`, stderr: "", exitCode: 0 };
}

function runInstallCommand(
  input: CliInput,
  action: "install" | "uninstall",
  write: boolean,
  disableMarkdownView: boolean,
): CliOutput {
  const { env, platform, homeDir } = input.environment;
  const pathInputs = { env, platform, homeDir };
  const settingsPath = claudeSettingsPath(pathInputs);
  if (settingsPath.kind === "error") return failed(envPathError(settingsPath.error, "claude-code"));
  const dataDir = resolveDataDir(pathInputs);
  const outcome = runClaudeCodeInstall({
    action,
    write,
    disableMarkdownView,
    invocation: installInvocation(input),
    platform,
    settingsPath: settingsPath.value,
    dataDir: dataDir.kind === "ok" ? dataDir : err(envPathError(dataDir.error, "claude-code")),
    now: input.now(),
  });
  switch (outcome.kind) {
    case "ok":
      return {
        stdout: `${installReportLines(outcome.report).join("\n")}\n`,
        stderr: "",
        exitCode: 0,
      };
    case "error":
      return failed(outcome.error);
    case "partial":
      return {
        ...failed(outcome.error),
        stdout: `${installReportLines(outcome.report).join("\n")}\n`,
      };
  }
}
