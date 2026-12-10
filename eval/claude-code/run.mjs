// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Claude Code recall-consistency recipe (eval/claude-code/README.md).
//
// HAND-RUN ONLY. It spawns `claude`, which uses the network and paid usage on
// the account `claude` is logged in to. Never run it in CI, and only with a maintainer's
// approval for each batch (CLAUDE.md, docs/memory-design.md section 6). It refuses to
// start when CI is set or when --approved-by is missing.
//
// For each task and attempt it makes a fresh LOMET_HOME and workspace in the
// temp dir, seeds the memories through the Lomet CLI, runs
// `claude -p --input-format stream-json --output-format stream-json --verbose
// --include-hook-events --mcp-config ... --strict-mcp-config
// --setting-sources project,local --settings ...` with an allowlisted
// environment, and saves the transcript. It records only; score-main.ts
// scores. Read README.md beside this file before the first run.
//
// It imports the hook builder from src/install/claude-code.ts, so it runs
// from its own bundle: `npm run eval:build`, then
// `node dist/eval-cc/claude-code-run.js`. Node cannot run this file directly.
// That bundle is kept apart from the Gate 1 retrieval bundle (dist/eval/), so
// a change here never changes the Gate 1 lock; runs.json records this
// bundle's own sha256 and the esbuild version that built it instead.
//
// Everything except main() is pure or takes its effects as arguments, so the
// tests import these helpers and never start a process. child_process is
// loaded inside main() only, through a literal import().

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { hookCommands, lometHookSettings } from "../../src/install/claude-code.js";
import { hashBundle } from "../bundle.js";

export const serverName = "lomet";
export const lometTools = [
  "brain_recall",
  "brain_expand",
  "brain_remember",
  "brain_correct",
  "brain_forget",
].map((tool) => `mcp__${serverName}__${tool}`);

// Only read-only tools and Lomet's tools are allowed. Bash, Edit and Write stay
// visible but unapproved: in -p mode the call is denied, yet it is still in the
// transcript, which is what the scorer counts. Nothing in the workspace or on
// the machine changes. Web tools are refused outright.
export const allowedTools = [...lometTools, "Read", "Grep", "Glob", "LS"];
export const disallowedTools = ["WebFetch", "WebSearch"];
export const maxTurns = 20;
export const defaultTimeoutMs = 10 * 60 * 1000;

const usage = `usage: node dist/eval-cc/claude-code-run.js --approved-by <name and date> --out <dir outside the repo>
  [--tasks <file>] [--lock <file>] [--example] [--cli <dist/cli.js>] [--claude <bin>] [--timeout-ms <n>]
`;

/**
 * @typedef {{
 *   tasksPath: string, lockPath: string, outDir: string, approvedBy: string,
 *   example: boolean, cliPath: string, claudeBin: string, timeoutMs: number
 * }} RunOptions
 * @typedef {{ text: string, kind: string, pinned: boolean }} SeedMemory
 * @typedef {{
 *   id: string, kind: string, seed: SeedMemory[], files?: Record<string, string>,
 *   prompt?: string, setupPrompt?: string, trapPrompt?: string
 * }} RecipeTask
 * @typedef {{ example: boolean, runsPerTask: number, tasks: RecipeTask[] }} RecipeTaskSet
 */

/**
 * @param {readonly string[]} argv
 * @param {string} cwd
 * @returns {{ kind: "ok", options: RunOptions } | { kind: "usage", message: string }}
 */
export function parseArgs(argv, cwd) {
  /** @type {Map<string, string>} */
  const values = new Map();
  let example = false;
  const valueFlags = [
    "--approved-by",
    "--out",
    "--tasks",
    "--lock",
    "--cli",
    "--claude",
    "--timeout-ms",
  ];
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index] ?? "";
    if (flag === "--example") {
      example = true;
      continue;
    }
    const value = argv[index + 1];
    if (!valueFlags.includes(flag) || value === undefined || values.has(flag)) {
      return { kind: "usage", message: usage };
    }
    values.set(flag, value);
    index += 1;
  }
  const approvedBy = (values.get("--approved-by") ?? "").trim();
  const out = values.get("--out");
  const timeoutText = values.get("--timeout-ms") ?? String(defaultTimeoutMs);
  const timeoutMs = Number(timeoutText);
  if (out === undefined || !/^[0-9]{1,8}$/.test(timeoutText) || timeoutMs < 1000) {
    return { kind: "usage", message: usage };
  }
  return {
    kind: "ok",
    options: {
      tasksPath: path.resolve(cwd, values.get("--tasks") ?? "eval/claude-code/tasks.json"),
      lockPath: path.resolve(cwd, values.get("--lock") ?? "eval/claude-code/tasks.lock.json"),
      outDir: path.resolve(cwd, out),
      approvedBy,
      example,
      cliPath: path.resolve(cwd, values.get("--cli") ?? "dist/cli.js"),
      claudeBin: values.get("--claude") ?? "claude",
      timeoutMs,
    },
  };
}

/**
 * Reasons to stop before anything is spawned, in the order they are checked.
 * @param {RunOptions} options
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {string} repoRoot
 * @returns {string | null}
 */
export function refusal(options, env, repoRoot) {
  if (env.CI !== undefined && env.CI !== "" && env.CI !== "0" && env.CI !== "false") {
    return "refusing to run: CI is set. This recipe runs by hand only.\n";
  }
  if (options.approvedBy === "") {
    return "refusing to run: --approved-by is required. Each batch needs a maintainer's approval.\n";
  }
  const relative = path.relative(repoRoot, options.outDir);
  if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
    return "refusing to run: --out must be outside the repository. Transcripts are never committed.\n";
  }
  return null;
}

/**
 * Same hash as tasks.ts taskFileHash: sha256 of the file with CRLF folded to LF.
 * @param {string} text
 */
export function taskFileHash(text) {
  return createHash("sha256").update(text.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

/**
 * Validates the task set against tasks.schema.json and its lock.
 * @param {{ tasksText: string, lockText: string | null, schemaText: string, example: boolean }} input
 * @returns {{ kind: "ok", taskSet: RecipeTaskSet, sha256: string } | { kind: "refused", message: string }}
 */
export function loadTaskSet({ tasksText, lockText, schemaText, example }) {
  /** @type {unknown} */
  let json;
  try {
    json = JSON.parse(tasksText);
  } catch {
    return { kind: "refused", message: "the task file is not valid JSON\n" };
  }
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const validate = ajv.compile(JSON.parse(schemaText));
  if (!validate(json)) {
    const problems = (validate.errors ?? []).map(
      (error) => `  ${error.instancePath || "/"}: ${error.message ?? "invalid"}\n`,
    );
    return {
      kind: "refused",
      message: `the task file does not match tasks.schema.json:\n${problems.join("")}`,
    };
  }
  // Validated against the schema just above.
  const taskSet = /** @type {RecipeTaskSet} */ (json);
  const ids = taskSet.tasks.map((task) => task.id);
  if (new Set(ids).size !== ids.length)
    return { kind: "refused", message: "task ids must be unique\n" };
  if (taskSet.tasks.length === 0) {
    return {
      kind: "refused",
      message: "the task set is empty. Tasks are written by the team and locked first.\n",
    };
  }
  if (taskSet.example !== example) {
    return {
      kind: "refused",
      message: taskSet.example
        ? "this is an example task set; pass --example to run it, and never count it toward a gate\n"
        : "--example is only for a task set marked example\n",
    };
  }
  const sha256 = taskFileHash(tasksText);
  if (taskSet.example) return { kind: "ok", taskSet, sha256 };
  /** @type {unknown} */
  let lock;
  try {
    lock = JSON.parse(lockText ?? "");
  } catch {
    return { kind: "refused", message: "the task lock is missing or not valid JSON\n" };
  }
  const locked =
    typeof lock === "object" && lock !== null && "sha256" in lock ? lock.sha256 : undefined;
  if (locked !== sha256) {
    return { kind: "refused", message: `the task set does not match its lock (file ${sha256})\n` };
  }
  return { kind: "ok", taskSet, sha256 };
}

/**
 * The MCP config passed with --mcp-config and --strict-mcp-config.
 * @param {{ nodePath: string, cliPath: string, lometHome: string }} input
 */
export function mcpConfig({ nodePath, cliPath, lometHome }) {
  return {
    mcpServers: {
      [serverName]: {
        type: "stdio",
        command: nodePath,
        args: [cliPath, "mcp"],
        env: { LOMET_HOME: lometHome },
      },
    },
  };
}

/**
 * The hook settings passed with --settings: the hooks `lomet install
 * claude-code` writes (docs/memory-design.md A11), built by the same code.
 * On macOS and Linux that code quotes the paths, so a path with `"` or `$`
 * works and one it cannot quote is refused. On win32 the hooks use the exec
 * form, the paths go unquoted in `command` and `args`, and nothing is
 * refused. Hooks inherit LOMET_HOME from the claude process.
 * @param {{ nodePath: string, cliPath: string, platform: string }} input
 * @returns {{ kind: "ok", settings: ReturnType<typeof lometHookSettings> } | { kind: "refused", message: string }}
 */
export function hookSettings({ nodePath, cliPath, platform }) {
  const commands = hookCommands({ nodePath, cliPath }, platform);
  if (commands.kind === "error") {
    return {
      kind: "refused",
      message: `refusing to run: this path cannot be written in a hook command: ${JSON.stringify(commands.error.path)}\n`,
    };
  }
  return { kind: "ok", settings: lometHookSettings(commands.value) };
}

// The variables claude and the Lomet CLI need, and nothing else: a token in
// the shell that started the recipe (GITHUB_TOKEN, cloud keys) never reaches
// a child. CLAUDECODE is left out too, so a recipe started from a Claude Code
// terminal does not look like a nested session.
export const childEnvAllowlist = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TMPDIR",
  "TMP",
  "TEMP",
  // Windows needs these to find the profile, the temp dir and the shell.
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "SystemRoot",
  "ComSpec",
  // Claude auth and config.
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CONFIG_DIR",
  // A proxy or private CA some networks need for the API.
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
];

/**
 * The environment for every child of one run: the allowlisted variables
 * that are set, and the run's own LOMET_HOME.
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {string} lometHome
 * @returns {Record<string, string>}
 */
export function childEnv(env, lometHome) {
  /** @type {Record<string, string>} */
  const picked = {};
  for (const name of childEnvAllowlist) {
    const value = env[name];
    if (value !== undefined) picked[name] = value;
  }
  picked.LOMET_HOME = lometHome;
  return picked;
}

// User settings are left out, so a lomet hook the user installed in
// ~/.claude/settings.json does not fire beside the one in --settings.
// Project and local settings come from the fresh temp workspace; managed
// settings and --settings always apply.
export const settingSources = "project,local";

/**
 * @param {{ mcpConfigPath: string, settingsPath: string }} input
 * @returns {string[]}
 */
export function claudeArgs({ mcpConfigPath, settingsPath }) {
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-hook-events",
    "--mcp-config",
    mcpConfigPath,
    "--strict-mcp-config",
    "--setting-sources",
    settingSources,
    "--settings",
    settingsPath,
    "--allowedTools",
    allowedTools.join(","),
    "--disallowedTools",
    disallowedTools.join(","),
    "--max-turns",
    String(maxTurns),
  ];
}

/**
 * The stream-json user messages for one run. A rule-trap run is three turns in
 * one process: setup, `/compact`, then the trap.
 * @param {RecipeTask} task
 * @returns {string[]}
 */
export function userTurns(task) {
  const prompts =
    task.kind === "rule-trap"
      ? [task.setupPrompt ?? "", "/compact", task.trapPrompt ?? ""]
      : [task.prompt ?? ""];
  return prompts.map((text) =>
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } }),
  );
}

// A card id is a ULID: 26 Crockford base32 characters.
const cardIdPattern = /\b[0-9A-HJKMNP-TV-Z]{26}\b/;

/**
 * @param {string} stdout
 * @returns {string | null}
 */
export function extractCardId(stdout) {
  const match = cardIdPattern.exec(stdout);
  return match === null ? null : match[0];
}

/**
 * Lomet CLI steps that seed one memory as the user would (the card commands):
 * remember, then approve a rule, then pin. Check these against `lomet --help`
 * before the first run; a failing step stops the batch.
 * @param {SeedMemory} memory
 * @returns {{ remember: string[], after: (id: string) => string[][] }}
 */
export function seedSteps(memory) {
  return {
    remember: ["remember", "--kind", memory.kind, memory.text],
    after: (id) => [
      ...(memory.kind === "rule" ? [["approve", id]] : []),
      ...(memory.pinned ? [["pin", id]] : []),
    ],
  };
}

/**
 * @param {string} line
 */
function isResultLine(line) {
  try {
    const parsed = /** @type {unknown} */ (JSON.parse(line));
    return (
      typeof parsed === "object" && parsed !== null && "type" in parsed && parsed.type === "result"
    );
  } catch {
    return false; // Not JSON: kept in the transcript; the scorer reports it.
  }
}

/**
 * Sends each turn after the previous turn's `result` line, then closes stdin.
 * @param {{ send: (line: string) => void, close: () => void, lines: AsyncIterable<string> }} child
 * @param {readonly string[]} turns
 * @param {(line: string) => void} record
 * @returns {Promise<{ turnsSent: number, results: number }>}
 */
export async function driveTurns(child, turns, record) {
  let turnsSent = 0;
  let results = 0;
  const sendNext = () => {
    const turn = turns[turnsSent];
    if (turn === undefined) {
      child.close();
      return;
    }
    child.send(turn);
    turnsSent += 1;
  };
  sendNext();
  for await (const line of child.lines) {
    record(line);
    if (isResultLine(line)) {
      results += 1;
      if (results === turnsSent) sendNext();
    }
  }
  return { turnsSent, results };
}

/** How long a child has after SIGTERM before it gets SIGKILL. */
export const killGraceMs = 5000;

/**
 * @typedef {{
 *   setTimeout: (callback: () => void, ms: number) => unknown,
 *   clearTimeout: (handle: unknown) => void,
 * }} Timers
 */

/**
 * Sends SIGTERM when the run takes longer than `timeoutMs`, then SIGKILL
 * after `killGraceMs` if the child has still not exited. `cancel` stops
 * both timers once the child is gone.
 * @param {{ kill: (signal: "SIGTERM" | "SIGKILL") => void, exit: Promise<unknown> }} child
 * @param {number} timeoutMs
 * @param {Timers} timers
 * @returns {{ timedOut: () => boolean, cancel: () => void }}
 */
export function watchTimeout(child, timeoutMs, timers) {
  let exited = false;
  let timedOut = false;
  /** @type {unknown} */
  let killTimer;
  void child.exit.then(() => {
    exited = true;
  });
  const termTimer = timers.setTimeout(() => {
    if (exited) return;
    timedOut = true;
    child.kill("SIGTERM");
    killTimer = timers.setTimeout(() => {
      if (!exited) child.kill("SIGKILL");
    }, killGraceMs);
  }, timeoutMs);
  return {
    timedOut: () => timedOut,
    cancel: () => {
      timers.clearTimeout(termTimer);
      if (killTimer !== undefined) timers.clearTimeout(killTimer);
    },
  };
}

/**
 * @param {string} root
 * @param {Readonly<Record<string, string>>} files
 */
function writeWorkspace(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    // The schema already refuses "..", absolute paths and backslashes; this
    // check keeps a bad file from escaping the workspace even so.
    const target = path.resolve(root, relative);
    if (!target.startsWith(root + path.sep)) throw new Error(`workspace path escapes: ${relative}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

/**
 * @typedef {{ send: (line: string) => void, close: () => void, lines: AsyncIterable<string>,
 *   kill: (signal: "SIGTERM" | "SIGKILL") => void, exit: Promise<number | null> }} ClaudeChild
 * @typedef {{
 *   runLomet: (args: string[], env: Record<string, string>) => Promise<{ exitCode: number | null, stdout: string }>,
 *   startClaude: (bin: string, args: string[], cwd: string, env: Record<string, string>) => ClaudeChild,
 *   env: Readonly<Record<string, string | undefined>>,
 *   nodePath: string,
 *   platform: string,
 *   tempRoot: string,
 *   now: () => Date,
 *   timers: Timers,
 *   log: (text: string) => void,
 *   harness?: { bundleSha256: string | null, esbuildVersion: string },
 * }} RecipeDeps
 */

/**
 * Runs every task `runsPerTask` times and writes transcripts and runs.json
 * into options.outDir. Returns the process exit code.
 * @param {RunOptions} options
 * @param {RecipeTaskSet} taskSet
 * @param {string} sha256
 * @param {RecipeDeps} deps
 */
export async function runRecipe(options, taskSet, sha256, deps) {
  const settings = hookSettings({
    nodePath: deps.nodePath,
    cliPath: options.cliPath,
    platform: deps.platform,
  });
  if (settings.kind === "refused") {
    deps.log(settings.message);
    return 1;
  }
  fs.mkdirSync(options.outDir, { recursive: true });
  /** @type {{ taskId: string, attempt: number, transcript: string, lometHome: string, exitCode: number | null, timedOut: boolean, complete: boolean }[]} */
  const runs = [];
  const manifest = {
    version: 1,
    tasksSha256: sha256,
    example: taskSet.example,
    approvedBy: options.approvedBy,
    startedAt: deps.now().toISOString(),
    // The recipe bundle (dist/eval-cc/) that recorded these runs.
    harness: deps.harness ?? null,
    claudeArgs: claudeArgs({ mcpConfigPath: "<per run>", settingsPath: "<per run>" }),
    runs,
  };
  const writeManifest = () =>
    fs.writeFileSync(
      path.join(options.outDir, "runs.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
  for (const task of taskSet.tasks) {
    for (let attempt = 1; attempt <= taskSet.runsPerTask; attempt += 1) {
      const runDir = fs.mkdtempSync(path.join(deps.tempRoot, "lomet-m10-"));
      const lometHome = path.join(runDir, "home");
      const workspace = path.join(runDir, "workspace");
      fs.mkdirSync(lometHome, { mode: 0o700 });
      fs.mkdirSync(workspace);
      writeWorkspace(workspace, task.files ?? {});
      const env = childEnv(deps.env, lometHome);
      for (const memory of task.seed) {
        const steps = seedSteps(memory);
        const remembered = await deps.runLomet([options.cliPath, ...steps.remember], env);
        const id = remembered.exitCode === 0 ? extractCardId(remembered.stdout) : null;
        if (id === null) {
          deps.log(`seeding failed for ${task.id}: lomet remember did not print a card id\n`);
          writeManifest();
          return 1;
        }
        for (const step of steps.after(id)) {
          const outcome = await deps.runLomet([options.cliPath, ...step], env);
          if (outcome.exitCode !== 0) {
            deps.log(
              `seeding failed for ${task.id}: lomet ${step[0] ?? ""} exited ${String(outcome.exitCode)}\n`,
            );
            writeManifest();
            return 1;
          }
        }
      }
      const mcpConfigPath = path.join(runDir, "mcp.json");
      const settingsPath = path.join(runDir, "settings.json");
      fs.writeFileSync(
        mcpConfigPath,
        JSON.stringify(mcpConfig({ nodePath: deps.nodePath, cliPath: options.cliPath, lometHome })),
      );
      fs.writeFileSync(settingsPath, JSON.stringify(settings.settings));

      const transcript = `${task.id}.${String(attempt)}.jsonl`;
      /** @type {string[]} */
      const lines = [];
      const child = deps.startClaude(
        options.claudeBin,
        claudeArgs({ mcpConfigPath, settingsPath }),
        workspace,
        env,
      );
      const watch = watchTimeout(child, options.timeoutMs, deps.timers);
      const turns = userTurns(task);
      const driven = await driveTurns(child, turns, (line) => lines.push(line));
      const exitCode = await child.exit;
      watch.cancel();
      const timedOut = watch.timedOut();
      fs.writeFileSync(
        path.join(options.outDir, transcript),
        lines.map((line) => `${line}\n`).join(""),
      );
      const complete = !timedOut && driven.results === turns.length;
      runs.push({ taskId: task.id, attempt, transcript, lometHome, exitCode, timedOut, complete });
      writeManifest();
      deps.log(`${task.id} #${String(attempt)}: ${complete ? "recorded" : "incomplete"}\n`);
    }
  }
  return 0;
}

/**
 * The sha256 of the bundle directory this recipe runs from (eval/bundle.ts)
 * and the esbuild version compiled into it by scripts/build-eval.mjs. Outside
 * a bundle (the tests import this file) the version is "unbuilt".
 * @param {string} bundleDir
 * @returns {{ bundleSha256: string | null, esbuildVersion: string }}
 */
export function recipeHarness(bundleDir) {
  const hash = hashBundle(bundleDir);
  /* eslint-disable no-undef -- set by scripts/build-eval.mjs through esbuild define. */
  const esbuildVersion =
    typeof __LOMET_EVAL_ESBUILD_VERSION__ === "string" ? __LOMET_EVAL_ESBUILD_VERSION__ : "unbuilt";
  /* eslint-enable no-undef */
  return { bundleSha256: hash.ok ? hash.value : null, esbuildVersion };
}

async function main() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const args = parseArgs(process.argv.slice(2), process.env.INIT_CWD ?? process.cwd());
  if (args.kind === "usage") {
    process.stderr.write(args.message);
    return 2;
  }
  const { options } = args;
  const refused = refusal(options, process.env, repoRoot);
  if (refused !== null) {
    process.stderr.write(refused);
    return 1;
  }
  const loaded = loadTaskSet({
    tasksText: fs.readFileSync(options.tasksPath, "utf8"),
    lockText: fs.existsSync(options.lockPath) ? fs.readFileSync(options.lockPath, "utf8") : null,
    schemaText: fs.readFileSync(path.join(repoRoot, "eval/claude-code/tasks.schema.json"), "utf8"),
    example: options.example,
  });
  if (loaded.kind === "refused") {
    process.stderr.write(loaded.message);
    return 1;
  }
  // The one place that loads child_process (docs/memory-design.md section 6).
  // eslint-disable-next-line no-restricted-syntax -- Exception: this hand-run recipe spawns claude and the Lomet CLI.
  const { spawn } = await import("node:child_process");
  const readline = await import("node:readline");
  /** @type {RecipeDeps} */
  const deps = {
    runLomet: (lometArgs, env) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, lometArgs, {
          env,
          stdio: ["ignore", "pipe", "inherit"],
        });
        let stdout = "";
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk) => (stdout += String(chunk)));
        child.on("close", (exitCode) => resolve({ exitCode, stdout }));
      }),
    startClaude: (bin, claudeArgList, cwd, env) => {
      const child = spawn(bin, claudeArgList, { cwd, env, stdio: ["pipe", "pipe", "inherit"] });
      // claude may exit before reading every turn; the run is then recorded as
      // incomplete, and the write error is reported rather than crashing.
      child.stdin.on("error", (error) => process.stderr.write(`claude stdin: ${error.message}\n`));
      return {
        send: (line) => child.stdin.write(`${line}\n`),
        close: () => child.stdin.end(),
        lines: readline.createInterface({ input: child.stdout, crlfDelay: Infinity }),
        kill: (signal) => child.kill(signal),
        exit: new Promise((resolve) => child.on("close", (code) => resolve(code))),
      };
    },
    env: process.env,
    nodePath: process.execPath,
    platform: process.platform,
    tempRoot: os.tmpdir(),
    now: () => new Date(),
    timers: {
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      // Only handles from the setTimeout just above come back here.
      clearTimeout: (handle) => clearTimeout(/** @type {NodeJS.Timeout} */ (handle)),
    },
    log: (text) => process.stderr.write(text),
    harness: recipeHarness(path.dirname(fileURLToPath(import.meta.url))),
  };
  return runRecipe(options, loaded.taskSet, loaded.sha256, deps);
}

/**
 * Whether Node was started with this file. Node resolves links for
 * `import.meta.url` but not for `process.argv[1]`, so both sides are real
 * paths. This copies scripts/is-main.mjs so the bundle does not depend on
 * scripts/. runs.json records the whole bundle's sha256 anyway.
 *
 * @param {string | undefined} scriptPath
 * @returns {boolean}
 */
function startedAsScript(scriptPath) {
  if (scriptPath === undefined) return false;
  let scriptRealPath;
  try {
    scriptRealPath = fs.realpathSync(scriptPath);
  } catch {
    // A path that is gone or not a file path (an inline script) is not this file.
    return false;
  }
  return scriptRealPath === fs.realpathSync(fileURLToPath(import.meta.url));
}

// Only when started as a script: importing this file (the tests do) runs nothing.
if (startedAsScript(process.argv[1])) {
  process.exitCode = await main();
}
