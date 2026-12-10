// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Directory scope hints for script claims (docs/architecture.md section 6 and D18).
// Docs often say "run these from within a package directory", put commands
// under a heading such as "## `apps/web`", or open a code block with
// "# From the project directory". Scripts listed there live in some other
// package.json, so the script check must not compare them with this file's
// directory. Pure and linear: no regex, one pass over the lines, and a
// bounded look-ahead of six words per preposition.
//
// The phrase pattern, over the lowercase words of one clause (a clause ends
// at , ; : ( ) or |, and at . ! ? before a space or the end of the text):
//
//   PREPOSITION  word{0,5}  NOUN
//   PREPOSITION = from | inside | within | in
//   NOUN        = directory | folder | dir | package | project | workspace |
//                 crate, or their plurals
//
// unless the word just before NOUN is root, this, repo, repository or level
// ("from the repo root directory", "in this directory", "top-level folder"),
// or the word just after it is root, json, manager, lock or lockfile ("from
// the project root", "in the package.json", "in the package manager").
// "From the repo root" and "from the root" have no NOUN, so they are not
// hints: root scripts are checked.

import type { MarkdownLine, ProseLine } from "../markdown.js";
import { proseView, wordsOf } from "./shared.js";

const PREPOSITIONS = new Set(["from", "inside", "within", "in"]);
const NOUNS = new Set([
  "directory",
  "directories",
  "folder",
  "folders",
  "dir",
  "dirs",
  "package",
  "packages",
  "project",
  "projects",
  "workspace",
  "workspaces",
  "crate",
  "crates",
]);
const MAX_WORDS_BETWEEN = 5;
const NOT_BEFORE_NOUN = new Set(["root", "this", "repo", "repository", "level"]);
const NOT_AFTER_NOUN = new Set(["root", "json", "manager", "lock", "lockfile"]);

/** Heading words that, next to a code span, name a directory. */
const HEADING_WORDS = new Set(["directory", "folder", "package", "workspace"]);

/** How many non-blank lines before a claim are read for a phrase. */
export const HINT_WINDOW_LINES = 3;

const CLAUSE_BREAKS = new Set([0x2c, 0x3b, 0x3a, 0x28, 0x29, 0x7c]); // , ; : ( ) |
const SENTENCE_ENDS = new Set([0x2e, 0x21, 0x3f]); // . ! ?

// A sentence end needs a space or the end after it, so `package.json` stays whole.
function isClauseBreak(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  if (CLAUSE_BREAKS.has(code)) return true;
  if (!SENTENCE_ENDS.has(code)) return false;
  const next = text.charCodeAt(index + 1);
  return Number.isNaN(next) || next === 0x20 || next === 0x09;
}

function clausesOf(text: string): string[] {
  const clauses: string[] = [];
  let start = 0;
  for (let index = 0; index <= text.length; index++) {
    if (index === text.length || isClauseBreak(text, index)) {
      if (index > start) clauses.push(text.slice(start, index));
      start = index + 1;
    }
  }
  return clauses;
}

function clauseHasPhrase(words: readonly string[]): boolean {
  for (let index = 0; index < words.length; index++) {
    if (!PREPOSITIONS.has(words[index] ?? "")) continue;
    const last = Math.min(words.length - 1, index + MAX_WORDS_BETWEEN + 1);
    for (let noun = index + 1; noun <= last; noun++) {
      if (!NOUNS.has(words[noun] ?? "")) continue;
      const before = noun > index + 1 ? (words[noun - 1] ?? "") : "";
      const after = words[noun + 1] ?? "";
      if (!NOT_BEFORE_NOUN.has(before) && !NOT_AFTER_NOUN.has(after)) return true;
    }
  }
  return false;
}

/** True when the text says where to run something: "from within a package directory". */
export function hasScopePhrase(text: string): boolean {
  return clausesOf(text).some((clause) => clauseHasPhrase(wordsOf(clause)));
}

/** An ATX heading: up to three spaces, one to six `#`, then a space or the end. */
export function isHeading(text: string): boolean {
  return /^ {0,3}#{1,6}(?:[ \t]|$)/.test(text);
}

/**
 * A heading that names a directory: it has a code span, and either a span
 * holds a `/` ("## `apps/web`") or the heading outside its spans says
 * directory, folder, package or workspace ("## In the `web` package").
 */
export function isScopeHeading(line: ProseLine): boolean {
  if (line.inlineCode.length === 0) return false;
  if (line.inlineCode.some((span) => span.content.includes("/"))) return true;
  return wordsOf(proseView(line, "mask")).some((word) => HEADING_WORDS.has(word));
}

/** The comment part of a shell code line: a whole `#` line or a trailing ` # ...`. */
export function shellComment(text: string): string | undefined {
  const trimmed = text.trimStart();
  if (trimmed.startsWith("#")) return trimmed.slice(1);
  for (let index = 1; index < trimmed.length; index++) {
    if (trimmed.charCodeAt(index) !== 0x23) continue;
    const previous = trimmed.charCodeAt(index - 1);
    if (previous === 0x20 || previous === 0x09) return trimmed.slice(index + 1);
  }
  return undefined;
}

interface WindowEntry {
  readonly hint: boolean;
  /** The fenced block the line sits in; `undefined` for prose. */
  readonly block: number | undefined;
}

/**
 * Line numbers whose script claims are scoped to some other directory:
 * - the nearest heading above names a directory (`isScopeHeading`), or
 * - the line itself, or one of the HINT_WINDOW_LINES non-blank lines before
 *   it (not across a heading), holds a scope phrase. Inside a fenced block,
 *   only `#` comments of that block count, plus the prose window just
 *   before the block opened, which then covers the whole block.
 */
export function directoryScopedLines(lines: readonly MarkdownLine[]): ReadonlySet<number> {
  const scoped = new Set<number>();
  let headingScoped = false;
  let window: WindowEntry[] = [];
  let block = -1;
  let leadHint = false;
  const remember = (entry: WindowEntry): void => {
    window.push(entry);
    if (window.length > HINT_WINDOW_LINES) window = window.slice(-HINT_WINDOW_LINES);
  };
  const windowHint = (inBlock: number | undefined): boolean =>
    window.some((entry) => entry.hint && entry.block === inBlock);

  for (const line of lines) {
    switch (line.kind) {
      case "prose": {
        if (isHeading(line.text)) {
          headingScoped = isScopeHeading(line);
          window = [];
          break;
        }
        const hint = hasScopePhrase(proseView(line, "unwrap"));
        if (headingScoped || hint || windowHint(undefined)) scoped.add(line.number);
        remember({ hint, block: undefined });
        break;
      }
      case "fence-open":
        block++;
        leadHint = windowHint(undefined);
        break;
      case "code": {
        const comment = shellComment(line.text);
        const hint = comment !== undefined && hasScopePhrase(comment);
        if (headingScoped || leadHint || hint || windowHint(block)) scoped.add(line.number);
        remember({ hint, block });
        break;
      }
      case "fence-close":
      case "blank":
      case "frontmatter":
        break;
    }
  }
  return scoped;
}
