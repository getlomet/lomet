// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Where commands come from and how a code line splits into them (docs/architecture.md
// section 6). A command starts a code line, follows a `$ ` prompt, or follows
// `&&`, `||`, `;` or `|`. Prose without backticks is never read for commands.
// The tokenizer is a single forward pass, no regex.

import type { MarkdownLine } from "../markdown.js";
import { isNegatedAt, proseView, sentencesOf } from "./shared.js";

/** Fence info strings read for commands; "" is a fence with no info string. */
export const SHELL_FENCE_INFOS: readonly string[] = [
  "",
  "sh",
  "bash",
  "zsh",
  "shell",
  "console",
  "shell-session",
  "ps1",
  "powershell",
  "cmd",
];

// In these, only lines with a `$ ` prompt are commands; the rest is output.
const SESSION_FENCE_INFOS = ["console", "shell-session"];

export type CommandSource =
  | {
      readonly line: number;
      readonly text: string;
      readonly origin: "fence";
      /** Which fenced block of the file, counted from 0. */
      readonly block: number;
    }
  | { readonly line: number; readonly text: string; readonly origin: "inline" };

export interface Command {
  /** Words with quotes removed; leading `VAR=value` assignments and `sudo` dropped. */
  readonly words: readonly string[];
  /** An earlier command on the same line changed directory (`cd`, `pushd`). */
  readonly afterDirectoryChange: boolean;
}

function stripPrompt(text: string): { text: string; hadPrompt: boolean } {
  const trimmed = text.trimStart();
  if (trimmed.startsWith("$ ") || trimmed === "$") {
    return { text: trimmed.slice(1).trimStart(), hadPrompt: true };
  }
  return { text: trimmed, hadPrompt: false };
}

/** The line without a trailing `\` continuation, or `undefined` when it has none. */
function continued(text: string): string | undefined {
  const trimmed = text.trimEnd();
  return trimmed.endsWith("\\") ? trimmed.slice(0, -1).trim() : undefined;
}

/**
 * Code text that may hold commands: shell fence lines (continuations joined
 * onto the first line) and inline code spans outside negated sentences.
 */
export function commandSources(lines: readonly MarkdownLine[]): CommandSource[] {
  const sources: CommandSource[] = [];
  // Parts of a command continued over several lines, joined once at the end.
  let pending: { line: number; parts: string[] } | undefined;
  let block = -1;
  const flush = (): void => {
    if (pending === undefined) return;
    sources.push({ line: pending.line, text: pending.parts.join(" "), origin: "fence", block });
    pending = undefined;
  };

  for (const line of lines) {
    if (line.kind === "fence-open") block++;
    if (line.kind === "code") {
      if (!SHELL_FENCE_INFOS.includes(line.fenceInfo)) continue;
      let text = line.text.trim();
      if (pending === undefined) {
        const prompt = stripPrompt(line.text);
        if (SESSION_FENCE_INFOS.includes(line.fenceInfo) && !prompt.hadPrompt) continue;
        text = prompt.text;
        pending = { line: line.number, parts: [] };
      }
      const head = continued(text);
      pending.parts.push(head ?? text);
      if (head === undefined) flush();
      continue;
    }
    // A continuation that ran into the closing fence ends there.
    flush();
    if (line.kind !== "prose" || line.inlineCode.length === 0) continue;
    const sentences = sentencesOf(proseView(line, "unwrap"));
    for (const span of line.inlineCode) {
      if (isNegatedAt(sentences, span.column - 1)) continue;
      sources.push({ line: line.number, text: stripPrompt(span.content).text, origin: "inline" });
    }
  }
  flush();
  return sources;
}

const SEPARATOR_CODES = new Set([0x26, 0x7c, 0x3b, 0x28, 0x29]); // & | ; ( )

function isSpace(code: number): boolean {
  return code === 0x20 || code === 0x09;
}

/** The command changes the working directory (`cd`, `pushd`). */
export function isDirectoryChange(words: readonly string[]): boolean {
  const [first] = words;
  return first === "cd" || first === "pushd";
}

/** Splits a code line into commands. Quotes and backslashes are honoured; `#` starts a comment. */
export function tokenizeCommands(text: string): Command[] {
  const commands: Command[] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: number | undefined;
  let afterDirectoryChange = false;

  const endWord = (): void => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endCommand = (): void => {
    endWord();
    const cleaned = dropPrefixes(words);
    if (cleaned.length > 0) {
      commands.push({ words: cleaned, afterDirectoryChange });
      if (isDirectoryChange(cleaned)) afterDirectoryChange = true;
    }
    words = [];
  };

  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    const character = text[index] ?? "";
    if (quote !== undefined) {
      if (code === quote) quote = undefined;
      else if (code === 0x5c && quote === 0x22 && index + 1 < text.length)
        word += text[++index] ?? "";
      else word += character;
      continue;
    }
    if (code === 0x22 || code === 0x27) {
      quote = code;
      inWord = true;
    } else if (code === 0x5c && index + 1 < text.length) {
      word += text[++index] ?? "";
      inWord = true;
    } else if (isSpace(code)) {
      endWord();
    } else if (SEPARATOR_CODES.has(code)) {
      endCommand();
    } else if (code === 0x23 && !inWord) {
      break;
    } else {
      word += character;
      inWord = true;
    }
  }
  endCommand();
  return commands;
}

function isAssignment(word: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(word);
}

// `FOO=1 npm test` and `sudo make install` run the same program.
function dropPrefixes(words: readonly string[]): string[] {
  let start = 0;
  while (start < words.length) {
    const word = words[start] ?? "";
    if (isAssignment(word) || word === "sudo") start++;
    else break;
  }
  return words.slice(start);
}
