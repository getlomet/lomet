// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet install claude-code` and `lomet uninstall claude-code`
// (docs/memory-design.md A12). A dry run by default: it shows the diff to
// Claude Code's settings.json (hooks only) and, with --no-markdown-view, to
// config.toml. `--yes` writes them, settings.json after a backup, as an
// idempotent merge that touches only Lomet's own hook entries. Lomet never
// spawns a process, so the MCP registration is a `claude mcp add` line for
// the user to run. Disk access goes through src/fs/host-config.ts and
// src/fs/data-fs.ts only.

import * as path from "node:path";
import { err, ok, type Result } from "../core/result.js";
import {
  MAX_MEMORY_CONFIG_BYTES,
  MEMORY_CONFIG_FILE,
  withMarkdownViewDisabled,
} from "../config/memory-config.js";
import { hasControlCharacters } from "../core/sanitize.js";
import {
  openDataFs,
  readDataFile,
  type DataFileReadError,
  type DataFsError,
} from "../fs/data-fs.js";
import {
  backupHostFile,
  readHostFile,
  writeHostFile,
  type HostConfigError,
} from "../fs/host-config.js";
import { HOOK_SOURCES } from "../memory/types.js";
import type { ToolError } from "../cli/tool-error.js";
import { unifiedDiff } from "./line-diff.js";

/** Absolute paths of the running node binary and of the bundled cli.js. */
export interface LometInvocation {
  readonly nodePath: string;
  readonly cliPath: string;
}

export type LometHook = "session-start" | "user-prompt";

/**
 * One Lomet hook as Claude Code runs it. `shell`: a command line for the
 * shell (POSIX). `exec`: an executable and its arguments, which Claude Code
 * spawns with no shell (Windows; see hookCommands).
 */
export type HookCommand =
  | { readonly kind: "shell"; readonly command: string }
  | { readonly kind: "exec"; readonly command: string; readonly args: readonly string[] };

export interface HookCommands {
  readonly sessionStart: HookCommand;
  readonly userPrompt: HookCommand;
}

// ---------------------------------------------------------------- commands

// Characters that never need quoting in a POSIX shell or in cmd.exe.
function isPlainArgumentChar(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x2d || // -
    code === 0x2e || // .
    code === 0x2f || // /
    code === 0x3a || // :
    code === 0x40 || // @
    code === 0x5f || // _
    code === 0x2b || // +
    code === 0x3d || // =
    code === 0x2c // ,
  );
}

function isPlainArgument(text: string): boolean {
  if (text === "") return false;
  for (let index = 0; index < text.length; index++) {
    if (!isPlainArgumentChar(text.charCodeAt(index))) return false;
  }
  return true;
}

// Characters a double-quoted word cannot hold as they are: cmd.exe expands
// `%`, and a POSIX shell such as Git Bash expands `$` and a backtick.
const UNSAFE_IN_DOUBLE_QUOTES = ['"', "%", "$", "`"];

/**
 * The argument as a shell word: single quotes on POSIX shells, double quotes
 * on Windows. A Windows path with a backslash is always quoted, because a
 * POSIX shell would read an unquoted backslash as an escape. Undefined when
 * it cannot be written safely: control characters, or on Windows a double
 * quote, percent sign, dollar sign or backtick.
 */
export function quoteArgument(text: string, platform: string): string | undefined {
  if (hasControlCharacters(text)) return undefined;
  if (isPlainArgument(text)) return text;
  if (platform === "win32") {
    return UNSAFE_IN_DOUBLE_QUOTES.some((char) => text.includes(char)) ? undefined : `"${text}"`;
  }
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

export interface UnquotablePath {
  readonly kind: "unquotable-path";
  readonly path: string;
}

function commandLine(
  invocation: LometInvocation,
  args: readonly string[],
  platform: string,
): Result<string, UnquotablePath> {
  const words: string[] = [];
  for (const word of [invocation.nodePath, invocation.cliPath]) {
    const quoted = quoteArgument(word, platform);
    if (quoted === undefined) return err({ kind: "unquotable-path", path: word });
    words.push(quoted);
  }
  return ok([...words, ...args].join(" "));
}

/**
 * The hook commands `lomet install claude-code` writes. On Windows they use
 * Claude Code's exec form (`command` plus `args`), because no one command
 * line runs in every shell Claude Code may pick there: Git Bash and cmd.exe
 * run `"C:\...\node.exe" ...`, but PowerShell, which Claude Code uses
 * when Git Bash is missing, reads a line that starts with a quoted path as
 * an expression and fails to parse it, and the `&` PowerShell needs in
 * front is an error in Git Bash and cmd.exe. Exec form runs no shell, so
 * nothing is quoted. On POSIX the shell form stays as it was.
 */
export function hookCommands(
  invocation: LometInvocation,
  platform: string,
): Result<HookCommands, UnquotablePath> {
  if (platform === "win32") {
    const exec = (name: LometHook): HookCommand => ({
      kind: "exec",
      command: invocation.nodePath,
      args: [invocation.cliPath, "hook", name],
    });
    return ok({ sessionStart: exec("session-start"), userPrompt: exec("user-prompt") });
  }
  const sessionStart = commandLine(invocation, ["hook", "session-start"], platform);
  if (sessionStart.kind === "error") return sessionStart;
  const userPrompt = commandLine(invocation, ["hook", "user-prompt"], platform);
  if (userPrompt.kind === "error") return userPrompt;
  return ok({
    sessionStart: { kind: "shell", command: sessionStart.value },
    userPrompt: { kind: "shell", command: userPrompt.value },
  });
}

/** The line the user runs to register the MCP server (A12). */
export function mcpAddLine(
  invocation: LometInvocation,
  platform: string,
): Result<string, UnquotablePath> {
  const server = commandLine(invocation, ["mcp"], platform);
  if (server.kind === "error") return server;
  return ok(`claude mcp add --scope user lomet -- ${server.value}`);
}

export const MCP_REMOVE_LINE = "claude mcp remove --scope user lomet";

// Inside double quotes a POSIX shell treats a backslash as an escape only
// before these, so a Windows path keeps its backslashes.
const ESCAPED_IN_DOUBLE_QUOTES = new Set(['"', "\\", "$", "`"]);

/**
 * Splits a hook command into words the way a POSIX shell would for plain
 * words, single quotes, double quotes and backslash escapes. One pass, no
 * regex. Only used to recognise Lomet's own commands.
 */
export function commandWords(command: string): readonly string[] {
  const words: string[] = [];
  let current: string[] = [];
  let inWord = false;
  let quote: "'" | '"' | undefined;
  for (let index = 0; index < command.length; index++) {
    const char = command.charAt(index);
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
      else if (
        char === "\\" &&
        quote === '"' &&
        ESCAPED_IN_DOUBLE_QUOTES.has(command.charAt(index + 1))
      ) {
        index++;
        current.push(command.charAt(index));
      } else current.push(char);
      continue;
    }
    if (char === " " || char === "\t") {
      if (inWord) words.push(current.join(""));
      current = [];
      inWord = false;
      continue;
    }
    inWord = true;
    if (char === "'" || char === '"') quote = char;
    else if (char === "\\" && index + 1 < command.length) {
      index++;
      current.push(command.charAt(index));
    } else current.push(char);
  }
  if (inWord) words.push(current.join(""));
  return words;
}

const LOMET_PROGRAM_NAMES = new Set(["lomet", "lomet.cmd", "lomet.js", "lomet.exe"]);
const HOOK_NAMES = new Set<string>(["session-start", "user-prompt"]);

function baseName(word: string): string {
  const slash = Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\"));
  return word.slice(slash + 1).toLowerCase();
}

/**
 * True for a shell-form hook command that Lomet wrote, now or from an
 * earlier install whose node or cli.js path has since moved: it ends in
 * `hook session-start` or `hook user-prompt`, run by `lomet`, by today's
 * cli.js, or by a `cli.js` whose path names lomet. Exact matches of today's
 * commands always count.
 */
export function isLometHookCommand(command: string, current: HookCommands): boolean {
  if (isShellCommand(current.sessionStart, command) || isShellCommand(current.userPrompt, command))
    return true;
  // A Windows path written with no quotes loses its backslashes in a POSIX
  // reading; read them as separators to find it.
  const cliPath = currentCliPath(current);
  return (
    isLometHookWords(commandWords(command), cliPath) ||
    isLometHookWords(commandWords(command.replaceAll("\\", "/")), cliPath)
  );
}

/**
 * The cli.js path in today's hooks. A hook that runs it is Lomet's whatever
 * node runs it, so a node path that changed (a Node.js upgrade, or the node
 * on PATH in place of the versioned one) replaces the hook, never adds one.
 */
function currentCliPath(current: HookCommands): string | undefined {
  const hook = current.sessionStart;
  return hook.kind === "exec" ? hook.args[0] : commandWords(hook.command).at(-3);
}

function isShellCommand(hook: HookCommand, command: string): boolean {
  return hook.kind === "shell" && hook.command === command;
}

function isLometHookWords(words: readonly string[], cliPath: string | undefined): boolean {
  const hookName = words.at(-1);
  const program = words.at(-3);
  if (hookName === undefined || program === undefined) return false;
  if (words.at(-2) !== "hook" || !HOOK_NAMES.has(hookName)) return false;
  if (program === cliPath) return true;
  const name = baseName(program);
  if (LOMET_PROGRAM_NAMES.has(name)) return true;
  return name === "cli.js" && program.toLowerCase().includes("lomet");
}

// ---------------------------------------------------------------- settings.json

type JsonObject = Readonly<Record<string, unknown>>;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type SettingsProblem =
  | { readonly kind: "not-json" }
  | { readonly kind: "not-object" }
  | { readonly kind: "hooks-not-object" }
  | { readonly kind: "event-not-list"; readonly event: string };

export type SettingsPlan =
  | { readonly kind: "unchanged" }
  | { readonly kind: "changed"; readonly before: string; readonly after: string };

export type SettingsAction = "install" | "uninstall";

const SESSION_START = "SessionStart";
const USER_PROMPT_SUBMIT = "UserPromptSubmit";

/**
 * The `timeout` (seconds) on each of Lomet's hook entries, as in the manual
 * JSON in docs/claude-code-hooks.md. The hooks aim to finish far sooner:
 * their SQLite busy waits are capped well below it (src/cli/hook.ts).
 */
export const HOOK_TIMEOUT_SECONDS = 15;

function desiredGroups(commands: HookCommands): ReadonlyMap<string, readonly JsonObject[]> {
  const command = (hook: HookCommand): JsonObject =>
    hook.kind === "shell"
      ? { type: "command", command: hook.command, timeout: HOOK_TIMEOUT_SECONDS }
      : { type: "command", command: hook.command, args: hook.args, timeout: HOOK_TIMEOUT_SECONDS };
  return new Map<string, readonly JsonObject[]>([
    [
      SESSION_START,
      HOOK_SOURCES.map((source) => ({ matcher: source, hooks: [command(commands.sessionStart)] })),
    ],
    [USER_PROMPT_SUBMIT, [{ hooks: [command(commands.userPrompt)] }]],
  ]);
}

/**
 * Lomet's hooks as a settings object, the same groups the install merges
 * into settings.json. The Claude Code eval recipe (eval/claude-code/run.mjs) passes it to
 * `claude --settings`, so both get their hooks from `hookCommands`: the shell
 * form with quoted paths on POSIX, the exec form with no quoting on Windows.
 */
export function lometHookSettings(commands: HookCommands): {
  readonly hooks: Readonly<Record<string, readonly JsonObject[]>>;
} {
  return { hooks: Object.fromEntries(desiredGroups(commands)) };
}

function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * The command of a hook entry that Lomet wrote, in shell or exec form, or
 * undefined for any other entry. An exec-form entry is Lomet's when it is
 * one of today's, or when its `command` and `args`, read as words, end in a
 * Lomet hook as isLometHookWords reads them.
 */
function lometCommandOf(entry: unknown, commands: HookCommands): HookCommand | undefined {
  if (!isJsonObject(entry) || entry.type !== "command" || typeof entry.command !== "string")
    return undefined;
  if (Object.hasOwn(entry, "args")) {
    if (!isStringList(entry.args)) return undefined;
    const hook: HookCommand = { kind: "exec", command: entry.command, args: entry.args };
    const key = JSON.stringify(hookKey(hook));
    const current = [commands.sessionStart, commands.userPrompt].some(
      (known) => JSON.stringify(hookKey(known)) === key,
    );
    return current || isLometHookWords([entry.command, ...entry.args], currentCliPath(commands))
      ? hook
      : undefined;
  }
  return isLometHookCommand(entry.command, commands)
    ? { kind: "shell", command: entry.command }
    : undefined;
}

/** A hook as part of a comparison key: the shell line, or the exec words. */
function hookKey(hook: HookCommand): unknown {
  return hook.kind === "shell" ? hook.command : [hook.command, ...hook.args];
}

/**
 * `event, matcher, command, timeout` for every Lomet hook, sorted, to compare
 * installs. The timeout is part of the key, so an entry from an install that
 * wrote none (or another value) is rewritten.
 */
function lometHookKeys(hooks: JsonObject, commands: HookCommands): readonly string[] {
  const keys: string[] = [];
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups as readonly unknown[]) {
      if (!isJsonObject(group) || !Array.isArray(group.hooks)) continue;
      const matcher = typeof group.matcher === "string" ? group.matcher : "";
      for (const entry of group.hooks as readonly unknown[]) {
        const command = lometCommandOf(entry, commands);
        if (command === undefined || !isJsonObject(entry)) continue;
        keys.push(JSON.stringify([event, matcher, hookKey(command), entry.timeout ?? null]));
      }
    }
  }
  return keys.sort();
}

function desiredKeys(commands: HookCommands): readonly string[] {
  const keys: string[] = [];
  for (const [event, groups] of desiredGroups(commands)) {
    for (const group of groups) {
      const matcher = typeof group.matcher === "string" ? group.matcher : "";
      const command = event === SESSION_START ? commands.sessionStart : commands.userPrompt;
      keys.push(JSON.stringify([event, matcher, hookKey(command), HOOK_TIMEOUT_SECONDS]));
    }
  }
  return keys.sort();
}

/**
 * The groups of one event without Lomet's entries. A group or event left
 * empty only because Lomet's entries went is dropped; anything else is kept
 * as it was, including shapes Lomet does not understand.
 */
function withoutLometGroups(groups: readonly unknown[], commands: HookCommands): unknown[] {
  const kept: unknown[] = [];
  for (const group of groups) {
    if (!isJsonObject(group) || !Array.isArray(group.hooks)) {
      kept.push(group);
      continue;
    }
    const entries = group.hooks as readonly unknown[];
    const remaining = entries.filter((entry) => lometCommandOf(entry, commands) === undefined);
    if (remaining.length === entries.length) kept.push(group);
    else if (remaining.length > 0) kept.push(replaceKey(group, "hooks", remaining));
  }
  return kept;
}

/** A copy with one key's value replaced, in the same key order. */
function replaceKey(object: JsonObject, key: string, value: unknown): JsonObject {
  return Object.fromEntries(
    Object.entries(object).map(([name, old]) => [name, name === key ? value : old]),
  );
}

function mergedHooks(
  hooks: JsonObject,
  commands: HookCommands,
  action: SettingsAction,
): Result<JsonObject, SettingsProblem> {
  const desired = action === "install" ? desiredGroups(commands) : new Map<string, never>();
  const entries: [string, unknown][] = [];
  for (const [event, groups] of Object.entries(hooks)) {
    const toAdd = desired.get(event) ?? [];
    if (!Array.isArray(groups)) {
      if (toAdd.length > 0) return err({ kind: "event-not-list", event });
      entries.push([event, groups]);
      continue;
    }
    const kept = withoutLometGroups(groups as readonly unknown[], commands);
    const next = [...kept, ...toAdd];
    // Drop an event only when Lomet's entries were all it had.
    if (next.length > 0 || groups.length === 0) entries.push([event, next]);
  }
  for (const [event, groups] of desired) {
    if (!Object.hasOwn(hooks, event)) entries.push([event, groups]);
  }
  return ok(Object.fromEntries(entries));
}

/** The indent unit of a JSON text: the first indented line's whitespace. */
export function jsonIndent(text: string): string {
  let index = text.indexOf("\n");
  while (index !== -1) {
    let end = index + 1;
    while (text.charAt(end) === " " || text.charAt(end) === "\t") end++;
    if (
      end > index + 1 &&
      end < text.length &&
      text.charAt(end) !== "\n" &&
      text.charAt(end) !== "\r"
    )
      return text.slice(index + 1, end).startsWith("\t") ? "\t" : text.slice(index + 1, end);
    index = text.indexOf("\n", end);
  }
  return "  ";
}

function serialize(settings: JsonObject, original: string | undefined): string {
  const indent = original === undefined ? "  " : jsonIndent(original);
  const crlf = original?.includes("\r\n") === true;
  const finalNewline = original === undefined || original.endsWith("\n") || original.trim() === "";
  const text = JSON.stringify(settings, null, indent) + (finalNewline ? "\n" : "");
  return crlf ? text.replaceAll("\n", "\r\n") : text;
}

/**
 * What `action` does to settings.json (`current` is its text, or undefined
 * when it does not exist). Unchanged when Lomet's hooks are already exactly
 * the ones it would write (install) or there are none (uninstall). Keys and
 * hooks that are not Lomet's keep their values and order.
 */
export function planSettings(
  current: string | undefined,
  commands: HookCommands,
  action: SettingsAction,
): Result<SettingsPlan, SettingsProblem> {
  const empty = current === undefined || current.trim() === "";
  let settings: unknown = {};
  if (!empty) {
    try {
      settings = JSON.parse(current);
    } catch (error) {
      if (error instanceof SyntaxError) return err({ kind: "not-json" });
      throw error;
    }
  }
  if (!isJsonObject(settings)) return err({ kind: "not-object" });
  const hooks = settings.hooks ?? {};
  if (!isJsonObject(hooks)) {
    // Nothing of Lomet's can be in a hooks value Lomet does not understand.
    return action === "uninstall" ? ok({ kind: "unchanged" }) : err({ kind: "hooks-not-object" });
  }
  const found = lometHookKeys(hooks, commands);
  const target = action === "install" ? desiredKeys(commands) : [];
  if (found.length === target.length && found.every((key, index) => key === target[index]))
    return ok({ kind: "unchanged" });
  const merged = mergedHooks(hooks, commands, action);
  if (merged.kind === "error") return merged;
  // A hooks object that only Lomet's entries filled goes too.
  const emptied = Object.keys(merged.value).length === 0;
  const next = emptied
    ? Object.fromEntries(Object.entries(settings).filter(([name]) => name !== "hooks"))
    : Object.hasOwn(settings, "hooks")
      ? replaceKey(settings, "hooks", merged.value)
      : { ...settings, hooks: merged.value };
  return ok({ kind: "changed", before: current ?? "", after: serialize(next, current) });
}

// ---------------------------------------------------------------- run

export interface InstallRequest {
  readonly action: SettingsAction;
  /** `--yes`: write; otherwise a dry run that writes nothing. */
  readonly write: boolean;
  /** `--no-markdown-view` (install only). */
  readonly disableMarkdownView: boolean;
  readonly invocation: LometInvocation;
  readonly platform: string;
  readonly settingsPath: string;
  /** The resolved data dir, or why it could not be; needed only for --no-markdown-view. */
  readonly dataDir: Result<string, ToolError>;
  /** From the injected clock; names the backup. */
  readonly now: Date;
}

export type FileChange =
  | { readonly kind: "unchanged"; readonly path: string }
  | { readonly kind: "planned"; readonly path: string; readonly diff: readonly string[] }
  | {
      readonly kind: "written";
      readonly path: string;
      readonly diff: readonly string[];
      /** Undefined when the file did not exist before. */
      readonly backupPath: string | undefined;
    };

export interface InstallReport {
  readonly action: SettingsAction;
  readonly write: boolean;
  readonly disableMarkdownView: boolean;
  readonly settings: FileChange;
  /** Set only with --no-markdown-view. */
  readonly config: FileChange | undefined;
  /** `claude mcp add ...` for install, `claude mcp remove ...` for uninstall. */
  readonly mcpLine: string;
  readonly dataDir: string | undefined;
}

export type InstallOutcome =
  | { readonly kind: "ok"; readonly report: InstallReport }
  | { readonly kind: "error"; readonly error: ToolError }
  /** settings.json was written, then config.toml failed. */
  | { readonly kind: "partial"; readonly report: InstallReport; readonly error: ToolError };

/** `2026-11-26T10:09:00.123Z` as `2026-11-26T10-09-00-123Z`, safe in file names. */
export function backupStamp(now: Date): string {
  return now.toISOString().replaceAll(":", "-").replaceAll(".", "-");
}

interface ConfigPlan {
  readonly dataDir: string;
  readonly path: string;
  readonly before: string;
  readonly after: string | undefined;
}

export function runClaudeCodeInstall(request: InstallRequest): InstallOutcome {
  const commands = hookCommands(request.invocation, request.platform);
  if (commands.kind === "error")
    return { kind: "error", error: { code: "unquotable-path", path: commands.error.path } };
  const mcp = mcpAddLine(request.invocation, request.platform);
  if (mcp.kind === "error")
    return { kind: "error", error: { code: "unquotable-path", path: mcp.error.path } };

  const read = readHostFile(request.settingsPath);
  if (read.kind === "error")
    return { kind: "error", error: readError(read.error, request.settingsPath) };
  const currentText = read.value.kind === "text" ? read.value.text : undefined;
  const plan = planSettings(currentText, commands.value, request.action);
  if (plan.kind === "error")
    return {
      kind: "error",
      error: { code: "host-settings-invalid", path: request.settingsPath, problem: plan.error },
    };

  const configPlan =
    request.action === "install" && request.disableMarkdownView
      ? planConfig(request.dataDir, request.platform)
      : undefined;
  if (configPlan?.kind === "error") return configPlan;

  const base = {
    action: request.action,
    write: request.write,
    disableMarkdownView: request.disableMarkdownView,
    mcpLine: request.action === "install" ? mcp.value : MCP_REMOVE_LINE,
    dataDir: request.dataDir.kind === "ok" ? request.dataDir.value : undefined,
  };
  const settingsDiff =
    plan.value.kind === "changed"
      ? unifiedDiff(request.settingsPath, plan.value.before, plan.value.after)
      : [];
  const configDiff = (config: ConfigPlan): readonly string[] =>
    config.after === undefined ? [] : unifiedDiff(config.path, config.before, config.after);
  const planned = (path: string, diff: readonly string[], changed: boolean): FileChange =>
    changed ? { kind: "planned", path, diff } : { kind: "unchanged", path };
  const config = configPlan?.value;

  if (!request.write) {
    return {
      kind: "ok",
      report: {
        ...base,
        settings: planned(request.settingsPath, settingsDiff, plan.value.kind === "changed"),
        config:
          config === undefined
            ? undefined
            : planned(config.path, configDiff(config), config.after !== undefined),
      },
    };
  }

  let settings: FileChange = { kind: "unchanged", path: request.settingsPath };
  if (plan.value.kind === "changed") {
    const written = writeSettings(request, read.value, plan.value.after);
    if (written.kind === "error") return { kind: "error", error: written.error };
    settings = {
      kind: "written",
      path: request.settingsPath,
      diff: settingsDiff,
      backupPath: written.value,
    };
  }
  if (config === undefined) return { kind: "ok", report: { ...base, settings, config: undefined } };
  if (config.after === undefined) {
    return {
      kind: "ok",
      report: { ...base, settings, config: { kind: "unchanged", path: config.path } },
    };
  }
  const configWritten = writeConfig(config, config.after, request.platform);
  if (configWritten !== undefined) {
    return {
      kind: "partial",
      report: { ...base, settings, config: undefined },
      error: configWritten,
    };
  }
  return {
    kind: "ok",
    report: {
      ...base,
      settings,
      config: {
        kind: "written",
        path: config.path,
        diff: configDiff(config),
        backupPath: undefined,
      },
    },
  };
}

function writeSettings(
  request: InstallRequest,
  read:
    | { readonly kind: "missing" }
    | { readonly kind: "text"; readonly text: string; readonly mode: number },
  after: string,
): Result<string | undefined, ToolError> {
  let backupPath: string | undefined;
  if (read.kind === "text") {
    const backup = backupHostFile(request.settingsPath, read.text, backupStamp(request.now));
    if (backup.kind === "error") return err({ code: "backup-failed", path: request.settingsPath });
    backupPath = backup.value;
  }
  const mode = read.kind === "text" ? read.mode : undefined;
  const written = writeHostFile(request.settingsPath, after, request.platform, mode);
  if (written.kind === "error") return err(writeError(written.error, request.settingsPath));
  return ok(backupPath);
}

function planConfig(
  resolved: Result<string, ToolError>,
  platform: string,
): Result<ConfigPlan, ToolError> {
  if (resolved.kind === "error") return resolved;
  const dataDir = resolved.value;
  const configPath = joinDataPath(platform, dataDir, MEMORY_CONFIG_FILE);
  const read = readDataFile(dataDir, MEMORY_CONFIG_FILE, MAX_MEMORY_CONFIG_BYTES);
  if (read.kind === "error") return { kind: "error", error: readError(read.error, configPath) };
  const current = read.value.kind === "text" ? read.value.text : undefined;
  const edit = withMarkdownViewDisabled(current);
  if (edit.kind === "error")
    return {
      kind: "error",
      error: { code: "memory-config", path: configPath, problems: edit.error },
    };
  return {
    kind: "ok",
    value: {
      dataDir,
      path: configPath,
      before: current ?? "",
      after: edit.value.kind === "changed" ? edit.value.text : undefined,
    },
  };
}

function writeConfig(config: ConfigPlan, text: string, platform: string): ToolError | undefined {
  const opened = openDataFs(config.dataDir, platform);
  if (opened.kind === "error") return writeError(opened.error, config.path);
  const written = opened.value.writeAtomic(MEMORY_CONFIG_FILE, text);
  return written.kind === "error" ? writeError(written.error, config.path) : undefined;
}

function joinDataPath(platform: string, dataDir: string, fileName: string): string {
  return (platform === "win32" ? path.win32 : path.posix).join(dataDir, fileName);
}

function readError(error: HostConfigError | DataFileReadError, shownPath: string): ToolError {
  switch (error.kind) {
    case "too-large":
      return { code: "file-read-failed", path: shownPath, reason: "too-large" };
    case "not-utf8":
      return { code: "file-read-failed", path: shownPath, reason: "not-utf8" };
    case "not-a-file":
    case "not-a-directory":
      return { code: "file-read-failed", path: shownPath, reason: "not-a-file" };
    default:
      return { code: "file-read-failed", path: shownPath, reason: "unreadable" };
  }
}

function writeError(error: HostConfigError | DataFsError, shownPath: string): ToolError {
  return {
    code: "file-write-failed",
    path: shownPath,
    reason: error.kind === "not-durable" ? "not-durable" : "failed",
  };
}
