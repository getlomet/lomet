// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// GitHub Actions output (docs/architecture.md section 10, D8): the text output, then one
// workflow command per wrong (`::error`) or warn (`::warning`) result.
// Unchecked results get no annotation. Values are escaped so repo text can
// neither start a new line nor end a property early.

import { createHash } from "node:crypto";
import { stripControlCharacters } from "../core/sanitize.js";
import type { Report, Result } from "../core/types.js";
import { resultMessages } from "../messages.js";
import { renderText, type TextSettings } from "./text.js";

/** Escaping for the message part of a workflow command. */
export function escapeData(text: string): string {
  return text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

/** Escaping for a property value: data escaping plus `:` and `,`. */
export function escapeProperty(text: string): string {
  return escapeData(text).replaceAll(":", "%3A").replaceAll(",", "%2C");
}

/** `message` comes from `resultMessages`, so it matches the text line. */
export function annotation(result: Result, message: string): string | undefined {
  const command =
    result.status === "wrong" ? "error" : result.status === "warn" ? "warning" : undefined;
  if (command === undefined) return undefined;
  const file = escapeProperty(stripControlCharacters(result.location.file));
  const line = String(result.location.line);
  return `::${command} file=${file},line=${line},title=lomet::${escapeData(message)}`;
}

/**
 * The text block as GitHub output prints it. The runner takes `::cmd` at a
 * line's start, and the legacy `##[cmd]` anywhere in a line, for a workflow
 * command. Repo paths reach the text in file headers and in result lines, so
 * a path such as `x/##[stop-commands]tok/AGENTS.md` could stop the runner
 * from reading Lomet's annotations, mask a value or set an output. While
 * commands are stopped, the runner reads nothing but the resume token, in
 * either form. The token is a hash of the text, so the text cannot hold it,
 * and the same text always prints the same way. A text without a final line
 * break gets one, so the resume token starts its own line.
 */
export function inertBlock(text: string): string {
  if (text === "") return text;
  const token = createHash("sha256").update(text).digest("hex");
  const ended = text.endsWith("\n") ? text : `${text}\n`;
  return `::stop-commands::${token}\n${ended}::${token}::\n`;
}

/**
 * JSON output on GitHub Actions. A stop-commands line would make the output
 * invalid JSON, so `#` is written as `\u0023` instead: `#` can only stand in
 * a string, where the escape parses to the same value, and without it no
 * `##[cmd]` is left. `::cmd` cannot start a line either: each line of the
 * pretty-printed JSON starts with spaces and then a quote, a bracket, a
 * brace, a digit or a literal, and a line break in a string is escaped.
 */
export function inertJson(json: string): string {
  return json.replaceAll("#", "\\u0023");
}

export function renderGithub(report: Report, settings: TextSettings): string {
  const annotations = resultMessages(report.results).flatMap(({ result, message }) => {
    const command = annotation(result, message);
    return command === undefined ? [] : [command];
  });
  const text = renderText(report, { ...settings, interactive: false });
  return inertBlock(text) + annotations.map((command) => `${command}\n`).join("");
}
