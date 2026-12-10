// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet install codex` and `lomet install antigravity` (docs/memory-design.md
// A12). They print the MCP entry, with the full paths of the running node and
// cli.js, and the file to paste it into. They never write: this module
// imports nothing that touches the disk, and only builds text.

import * as path from "node:path";
import type { ToolError } from "../cli/tool-error.js";
import { err, ok, type Result } from "../core/result.js";
import { hasControlCharacters } from "../core/sanitize.js";
import { isAbsoluteOn } from "../fs/data-dir.js";
import type { LometInvocation } from "./claude-code.js";

/** The `lomet install` targets that only print. */
export type PrintOnlyTarget = "codex" | "antigravity";

/** Codex reads its config dir from this variable when it is set. */
export const CODEX_HOME_VARIABLE = "CODEX_HOME";

/** Codex waits 10 seconds by default; a slow first start gets more room. */
export const CODEX_STARTUP_TIMEOUT_SECONDS = 30;

export interface ClientConfigInputs {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
  readonly homeDir: string | undefined;
  readonly invocation: LometInvocation;
}

export interface ClientConfig {
  readonly target: PrintOnlyTarget;
  /** The file the user pastes the entry into, in this platform's form. */
  readonly configPath: string;
  /** The entry, one line per element, exactly as it is to be pasted. */
  readonly block: readonly string[];
  /**
   * `codex mcp add ...` or `agy mcp add ...`: undefined on Windows, where
   * the docs give it for macOS and Linux only, and for a path with control
   * characters, which no shell word holds safely.
   */
  readonly addLine: string | undefined;
  readonly removeLine: string;
}

const SERVER_NAME = "lomet";

function serverArgs(invocation: LometInvocation): readonly string[] {
  return [invocation.cliPath, "mcp", "--me-only"];
}

// ---------------------------------------------------------------- quoting

function unicodeEscape(code: number): string {
  return `\\u${code.toString(16).toUpperCase().padStart(4, "0")}`;
}

const TOML_BASIC_ESCAPES: ReadonlyMap<string, string> = new Map([
  ['"', '\\"'],
  ["\\", "\\\\"],
  ["\b", "\\b"],
  ["\t", "\\t"],
  ["\n", "\\n"],
  ["\f", "\\f"],
  ["\r", "\\r"],
]);

/**
 * A TOML string: a literal (single-quoted) string, so a Windows path keeps
 * its backslashes as typed. A literal string cannot hold a single quote or a
 * control character, so such a text becomes a basic (double-quoted) string
 * with escapes. A tab is escaped too: it would not survive the terminal.
 */
export function tomlString(text: string): string {
  if (!text.includes("'") && !hasControlCharacters(text)) return `'${text}'`;
  let quoted = '"';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const escape = TOML_BASIC_ESCAPES.get(char);
    if (escape !== undefined) quoted += escape;
    else if (hasControlCharacters(char)) quoted += unicodeEscape(code);
    else quoted += char;
  }
  return `${quoted}"`;
}

/**
 * A JSON string. JSON.stringify escapes quotes, backslashes and C0 controls;
 * DEL and C1 controls are escaped as well, so none reaches the terminal.
 */
export function jsonString(text: string): string {
  let quoted = "";
  for (const char of JSON.stringify(text)) {
    quoted += hasControlCharacters(char) ? unicodeEscape(char.charCodeAt(0)) : char;
  }
  return quoted;
}

// Characters that never need quoting in a POSIX shell.
function isPlainShellChar(code: number): boolean {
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

/**
 * The text as one POSIX shell word: as it is when every character is plain,
 * else in single quotes with each `'` written as `'\''`. Undefined for a
 * text with control characters.
 */
export function shellQuote(text: string): string | undefined {
  if (hasControlCharacters(text)) return undefined;
  let plain = text !== "";
  for (let index = 0; index < text.length && plain; index++) {
    plain = isPlainShellChar(text.charCodeAt(index));
  }
  return plain ? text : `'${text.replaceAll("'", `'\\''`)}'`;
}

function addLine(program: string, inputs: ClientConfigInputs): string | undefined {
  if (inputs.platform === "win32") return undefined;
  const words = [inputs.invocation.nodePath, inputs.invocation.cliPath].map(shellQuote);
  const [node, cli] = words;
  if (node === undefined || cli === undefined) return undefined;
  return `${program} mcp add ${SERVER_NAME} -- ${node} ${cli} mcp --me-only`;
}

// ---------------------------------------------------------------- paths

function pathsOn(platform: string): path.PlatformPath {
  return platform === "win32" ? path.win32 : path.posix;
}

function homePath(
  inputs: ClientConfigInputs,
  target: PrintOnlyTarget,
  ...segments: readonly string[]
): Result<string, ToolError> {
  const { homeDir, platform } = inputs;
  if (homeDir === undefined || !isAbsoluteOn(platform, homeDir))
    return err({ code: "no-home-dir", target });
  return ok(pathsOn(platform).join(homeDir, ...segments));
}

/** `$CODEX_HOME/config.toml` when set, else `<home>/.codex/config.toml`. */
export function codexConfigPath(inputs: ClientConfigInputs): Result<string, ToolError> {
  const override = inputs.env[CODEX_HOME_VARIABLE];
  if (override !== undefined && override !== "") {
    if (!isAbsoluteOn(inputs.platform, override))
      return err({ code: "relative-env-path", variable: CODEX_HOME_VARIABLE, value: override });
    return ok(pathsOn(inputs.platform).join(override, "config.toml"));
  }
  return homePath(inputs, "codex", ".codex", "config.toml");
}

/** `<home>/.gemini/config/mcp_config.json`, the file the Antigravity docs name. */
export function antigravityConfigPath(inputs: ClientConfigInputs): Result<string, ToolError> {
  return homePath(inputs, "antigravity", ".gemini", "config", "mcp_config.json");
}

// ---------------------------------------------------------------- entries

export function codexConfig(inputs: ClientConfigInputs): Result<ClientConfig, ToolError> {
  const configPath = codexConfigPath(inputs);
  if (configPath.kind === "error") return configPath;
  const args = serverArgs(inputs.invocation).map(tomlString).join(", ");
  return ok({
    target: "codex",
    configPath: configPath.value,
    block: [
      `[mcp_servers.${SERVER_NAME}]`,
      `command = ${tomlString(inputs.invocation.nodePath)}`,
      `args = [${args}]`,
      `startup_timeout_sec = ${String(CODEX_STARTUP_TIMEOUT_SECONDS)}`,
    ],
    addLine: addLine("codex", inputs),
    removeLine: `codex mcp remove ${SERVER_NAME}`,
  });
}

export function antigravityConfig(inputs: ClientConfigInputs): Result<ClientConfig, ToolError> {
  const configPath = antigravityConfigPath(inputs);
  if (configPath.kind === "error") return configPath;
  const args = serverArgs(inputs.invocation).map(jsonString).join(", ");
  return ok({
    target: "antigravity",
    configPath: configPath.value,
    block: [
      "{",
      '  "mcpServers": {',
      `    ${jsonString(SERVER_NAME)}: {`,
      `      "command": ${jsonString(inputs.invocation.nodePath)},`,
      `      "args": [${args}]`,
      "    }",
      "  }",
      "}",
    ],
    addLine: addLine("agy", inputs),
    removeLine: `agy mcp remove ${SERVER_NAME}`,
  });
}

export function clientConfig(
  target: PrintOnlyTarget,
  inputs: ClientConfigInputs,
): Result<ClientConfig, ToolError> {
  switch (target) {
    case "codex":
      return codexConfig(inputs);
    case "antigravity":
      return antigravityConfig(inputs);
  }
}
