// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// path claims from inline code spans and relative markdown links in prose
// (docs/architecture.md section 6). Every exclusion prefers no claim over a guess. The
// .gitignore and outside-root exclusions need repo data, so the path
// check applies them; this module only looks at the text.

import { SKIPPED_DIRECTORIES } from "../discover.js";
import type { MarkdownLine, ProseLine } from "../markdown.js";
import { hasControlCharacters } from "../sanitize.js";
import type { PathClaim } from "../types.js";
import {
  claimBase,
  isNegatedAt,
  proseView,
  sentenceAt,
  sentencesOf,
  type Extractor,
  type Sentence,
  type SourceRef,
  wordsOf,
} from "./shared.js";

const GLOB_CHARACTERS = ["*", "?", "[", "]", "{", "}"];
// Placeholders and characters that only appear in commands, not paths.
const NOT_PATH_CHARACTERS = [
  "<",
  ">",
  "$",
  "|",
  ";",
  "&",
  "'",
  '"',
  "=",
  "(",
  ")",
  ",",
  "%",
  ":",
  "\\",
  "`",
];
const PLACEHOLDER_TEXT = ["path/to/", "your-", "example", "..."];

const MAX_EXTENSION_LENGTH = 10;

/** Last-segment names that are files even without a suffix. */
const EXTENSIONLESS_FILENAMES = new Set([
  "Dockerfile",
  "Containerfile",
  "Makefile",
  "makefile",
  "GNUmakefile",
  "BSDmakefile",
  "Procfile",
  "Vagrantfile",
  "Gemfile",
  "Rakefile",
  "Brewfile",
  "Justfile",
  "Jenkinsfile",
  "Podfile",
]);

function hasExtension(segment: string): boolean {
  const dot = segment.lastIndexOf(".");
  if (dot <= 0 || dot === segment.length - 1) return false;
  const extension = segment.slice(dot + 1);
  return extension.length <= MAX_EXTENSION_LENGTH && /^[A-Za-z0-9]+$/.test(extension);
}

function hasWhitespace(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) <= 0x20) return true;
  }
  return false;
}

/** The text as a path is written: trimmed; a link target without `#fragment` or `?query`. */
function writtenPath(raw: string, via: "code" | "link"): string {
  const text = raw.trim();
  if (via === "code") return text;
  const cut = [text.indexOf("#"), text.indexOf("?")].filter((index) => index !== -1);
  return cut.length > 0 ? text.slice(0, Math.min(...cut)) : text;
}

/**
 * The path a code span or link names, or `undefined` when it is excluded.
 * Code spans must also look like a file path, because `react-dom/client`,
 * `origin/main` and `application/json` contain a slash too: they need a
 * leading `./` or `../`, a trailing `/`, a file extension, or a well-known
 * extensionless filename such as `Dockerfile` or `Makefile`.
 */
export function pathCandidate(raw: string, via: "code" | "link"): string | undefined {
  const text = writtenPath(raw, via);
  if (text === "" || hasWhitespace(text) || hasControlCharacters(text)) return undefined;
  // URLs, `mailto:`, `C:\`, `node:fs` and `file.ts:12` all carry a colon,
  // which NOT_PATH_CHARACTERS rejects below.
  if (
    text.startsWith("/") ||
    text.startsWith("~") ||
    text.startsWith("@") ||
    text.startsWith("-")
  ) {
    return undefined;
  }
  if (GLOB_CHARACTERS.some((character) => text.includes(character))) return undefined;
  if (NOT_PATH_CHARACTERS.some((character) => text.includes(character))) return undefined;
  const lower = text.toLowerCase();
  if (PLACEHOLDER_TEXT.some((placeholder) => lower.includes(placeholder))) return undefined;

  const trailingSlash = text.endsWith("/");
  let pathEnd = text.length;
  while (pathEnd > 0 && text.charCodeAt(pathEnd - 1) === 0x2f) pathEnd--;
  const path = text.slice(0, pathEnd);
  // A bare name in a code span is ambiguous: which `parse.ts`? A link target
  // is not: markdown resolves it against the file's own directory.
  if (path === "" || (via === "code" && !text.includes("/"))) return undefined;
  const segments = path.split("/");
  if (segments.some((segment) => segment === "")) return undefined;
  if (segments.every((segment) => segment === "." || segment === "..")) return undefined;
  if (segments.some((segment) => SKIPPED_DIRECTORIES.includes(segment))) return undefined;

  if (via === "code") {
    const explicit = path.startsWith("./") || path.startsWith("../") || trailingSlash;
    const last = segments.at(-1) ?? "";
    if (!explicit && !hasExtension(last) && !EXTENSIONLESS_FILENAMES.has(last)) {
      return undefined;
    }
  }
  return path;
}

/** Leading spaces or tabs before the first non-blank character. */
function leadingIndent(text: string): number {
  return /^[ \t]*/.exec(text)?.[0].length ?? 0;
}

/**
 * Indent of a markdown list marker (`- `, `* `, `+ `, `1. `, `1) `), or
 * `undefined` when the line is not a list item.
 */
function listMarkerIndent(text: string): number | undefined {
  return /^([ \t]*)(?:[-*+]|[0-9]+[.)])[ \t]/.exec(text)?.[1]?.length;
}

/**
 * How a line takes part in the list whose items sit at `indent`: an item or a
 * wrapped continuation is "item", a nested item is "nested", and a parent
 * item, a blank line or anything that is not prose ends the list.
 */
function listPart(
  entry: MarkdownLine,
  markerIndent: number | undefined,
  indent: number,
): "item" | "nested" | "end" {
  if (entry.kind !== "prose") return "end";
  if (markerIndent === indent) return "item";
  if (markerIndent !== undefined) return markerIndent > indent ? "nested" : "end";
  return leadingIndent(entry.text) > indent ? "item" : "end";
}

/** True when the text hedges the path with a home path or optional wording. */
function phraseMarksOptional(text: string): boolean {
  if (text.includes("~/")) return true;
  const lower = text.toLowerCase();
  return lower.includes("may use") || lower.includes("if present");
}

/**
 * The span is optional when its sentence, or the list it sits in, contains
 * a `~/` path or the phrase "may use" or "if present".
 */
function sentenceIsOptional(view: string, sentences: readonly Sentence[], column: number): boolean {
  const sentence = sentenceAt(sentences, column - 1);
  return sentence !== undefined && phraseMarksOptional(view.slice(sentence.start, sentence.end));
}

/** First path parts that sit inside a package, so a package hint can place them. */
export const SHORT_PACKAGE_ROOTS: readonly string[] = ["src", "tests", "docs"];

// Unlike isHeading in scope-hints.ts, a tab counts toward the indent here.
function isAtxHeading(text: string): boolean {
  return /^[ \t]{0,3}#{1,6}(?:[ \t]|$)/.test(text);
}

/** A directory or package name, not a file path or a src/tests/docs claim. */
function packageHintCandidate(raw: string): string | undefined {
  const text = raw.trim().replace(/\/+$/, "");
  if (text === "" || hasWhitespace(text) || hasControlCharacters(text)) return undefined;
  if (text.startsWith("~") || text.startsWith("/") || text.startsWith("-")) return undefined;
  const first = text.split("/")[0] ?? "";
  if (SHORT_PACKAGE_ROOTS.includes(first)) return undefined;
  if (text.startsWith("@") && text.includes("/")) return text;
  if (text.startsWith("packages/") || text.startsWith("crates/") || text.startsWith("apps/")) {
    return text;
  }
  if (text.includes("/") && !hasExtension(text.split("/").at(-1) ?? "")) return text;
  if (!text.includes("/") && !hasExtension(text)) return text;
  return undefined;
}

function commandHints(text: string): string[] {
  const hints: string[] = [];
  const tokens = text.split(/\s+/);
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === undefined) continue;
    const next = tokens[index + 1];
    const stripQuotes = (value: string): string => value.replace(/^[`"']+|[`"',.;:]+$/g, "");
    if ((token === "cd" || token === "pushd") && next !== undefined) {
      const hint = packageHintCandidate(stripQuotes(next));
      if (hint !== undefined) hints.push(hint);
    }
    if (token.startsWith("--filter=")) {
      const hint = packageHintCandidate(stripQuotes(token.slice("--filter=".length)));
      if (hint !== undefined) hints.push(hint);
    } else if ((token === "--filter" || token === "-F") && next !== undefined) {
      const hint = packageHintCandidate(stripQuotes(next));
      if (hint !== undefined) hints.push(hint);
    }
  }
  return hints;
}

function hintsFromLine(line: {
  readonly text: string;
  readonly inlineCode: readonly { readonly content: string }[];
}): string[] {
  const hints: string[] = [];
  for (const span of line.inlineCode) {
    const hint = packageHintCandidate(span.content);
    if (hint !== undefined) hints.push(hint);
    hints.push(...commandHints(span.content));
  }
  hints.push(...commandHints(line.text));
  return hints;
}

function hintsForClaim(shared: readonly string[], raw: string, path: string): string[] {
  const skip = new Set([raw.trim().replace(/\/+$/, ""), path]);
  return shared.filter((hint) => !skip.has(hint));
}

/** Package hints from a list item's text: `cd` and `--filter` words, and code spans. */
function listItemHints(text: string): string[] {
  const hints = commandHints(text);
  for (const span of text.match(/`([^`]+)`/g) ?? []) {
    const hint = packageHintCandidate(span.slice(1, -1));
    if (hint !== undefined) hints.push(hint);
  }
  return hints;
}

/**
 * Most hints taken from one list, paragraph or line. A file of a few
 * thousand package names in one list would otherwise give every claim in it
 * every name, which is quadratic in the length of the list. Real files stay
 * well under it (this repo's longest table gives under a hundred).
 */
const MAX_PACKAGE_HINTS = 256;

/** The first `MAX_PACKAGE_HINTS` distinct hints, in order. */
function firstHints(hints: Iterable<string>): readonly string[] {
  const kept = new Set<string>();
  for (const hint of hints) {
    if (kept.size >= MAX_PACKAGE_HINTS) break;
    kept.add(hint);
  }
  return [...kept];
}

interface ListBlock {
  /** An item hedges with a `~/` path, "may use" or "if present". */
  readonly optional: boolean;
  readonly hints: readonly string[];
}

/**
 * What a line takes from the lines around it: the list it sits in and its
 * package hints. A list, a paragraph, a parent item and the nearest heading
 * are each worked out once per file, so a long list or a file with no
 * heading stays linear (SECURITY.md promises linear-time matching).
 */
interface LineContext {
  /** The list a list item sits in; `undefined` for any other line. */
  readonly listBlock: (index: number) => ListBlock | undefined;
  /**
   * Package names from the same list or paragraph, the parent list item,
   * the nearest preceding ATX heading, or a cd or --filter just above.
   */
  readonly packageHints: (index: number) => readonly string[];
}

function lineContext(lines: readonly MarkdownLine[]): LineContext {
  const markerIndents = lines.map((line) =>
    line.kind === "prose" ? listMarkerIndent(line.text) : undefined,
  );
  const headingLines = lines.map((line) => line.kind === "prose" && isAtxHeading(line.text));
  // One forward pass: the nearest heading above each line, the first line
  // of each run of prose lines that are not headings (a paragraph), and the
  // parent of each list item: the nearest item above with a smaller indent
  // in the same run of prose lines.
  const headingAbove: (number | undefined)[] = [];
  const paragraphStart: (number | undefined)[] = [];
  const parentItem: (number | undefined)[] = [];
  const openItems: { readonly index: number; readonly indent: number }[] = [];
  let heading: number | undefined;
  let start: number | undefined;
  lines.forEach((line, index) => {
    headingAbove.push(heading);
    if (line.kind !== "prose") {
      openItems.length = 0;
      start = undefined;
    } else if (headingLines[index] === true) {
      heading = index;
      start = undefined;
    } else {
      start ??= index;
    }
    paragraphStart.push(start);
    const indent = markerIndents[index];
    if (indent === undefined) {
      parentItem.push(undefined);
      return;
    }
    // An item at the same or a deeper indent can no longer be a parent of
    // anything below this one.
    while ((openItems.at(-1)?.indent ?? -1) >= indent) openItems.pop();
    parentItem.push(openItems.at(-1)?.index);
    openItems.push({ index, indent });
  });

  const lineHintCache = new Map<number, readonly string[]>();
  const hintsOfLine = (index: number): readonly string[] => {
    const line = lines[index];
    if (line?.kind !== "prose") return [];
    let hints = lineHintCache.get(index);
    if (hints === undefined) {
      hints = firstHints(hintsFromLine(line));
      lineHintCache.set(index, hints);
    }
    return hints;
  };

  const blocks = new Map<number, ListBlock>();
  const listBlock = (index: number): ListBlock | undefined => {
    const indent = markerIndents[index];
    if (indent === undefined) return undefined;
    const known = blocks.get(index);
    if (known !== undefined) return known;
    const partAt = (cursor: number): "item" | "nested" | "end" => {
      const entry = lines[cursor];
      return entry === undefined ? "end" : listPart(entry, markerIndents[cursor], indent);
    };
    let first = index;
    while (first > 0 && partAt(first - 1) !== "end") first--;
    let last = index;
    while (last < lines.length - 1 && partAt(last + 1) !== "end") last++;
    const members: number[] = [];
    for (let cursor = first; cursor <= last; cursor++) {
      if (partAt(cursor) === "item") members.push(cursor);
    }
    const texts = members.map((member) => lines[member]?.text ?? "");
    const block: ListBlock = {
      optional: texts.some((text) => phraseMarksOptional(text)),
      hints: firstHints(texts.flatMap(listItemHints)),
    };
    // Every item at this indent in the range has the same list.
    for (const member of members) {
      if (markerIndents[member] === indent) blocks.set(member, block);
    }
    return block;
  };

  const paragraphs = new Map<number, readonly string[]>();
  const paragraphHints = (index: number): readonly string[] => {
    const first = paragraphStart[index];
    if (first === undefined) return [];
    let hints = paragraphs.get(first);
    if (hints === undefined) {
      const members: number[] = [];
      for (let cursor = first; paragraphStart[cursor] === first; cursor++) members.push(cursor);
      hints = firstHints(members.flatMap(hintsOfLine));
      paragraphs.set(first, hints);
    }
    return hints;
  };

  const commandHintsAbove = (index: number): readonly string[] => {
    const hints: string[] = [];
    let seen = 0;
    for (let cursor = index - 1; cursor >= 0 && seen < 3; cursor--) {
      const entry = lines[cursor];
      if (entry === undefined || entry.kind === "blank") continue;
      if (entry.kind !== "prose" || headingLines[cursor] === true) break;
      hints.push(...commandHints(entry.text));
      seen++;
    }
    return firstHints(hints);
  };

  const packageHints = (index: number): readonly string[] => {
    const parts: (readonly string[])[] = [hintsOfLine(index)];
    const block = listBlock(index);
    if (block !== undefined) {
      parts.push(block.hints);
      // The parent list item often names the package (a nested "CLI" bullet
      // under `4. **CLI** — packages/@n8n/cli/`).
      const parent = parentItem[index];
      if (parent !== undefined) parts.push(hintsOfLine(parent));
    } else if (headingLines[index] === true) {
      parts.push(paragraphHints(index - 1), paragraphHints(index + 1));
    } else {
      parts.push(paragraphHints(index));
    }
    const headingIndex = headingAbove[index];
    if (headingIndex !== undefined) parts.push(hintsOfLine(headingIndex));
    parts.push(commandHintsAbove(index));
    return [...new Set(parts.flat())];
  };

  return { listBlock, packageHints };
}

const MAX_GLOB_SCOPES = 8;

/** The leading literal directories of a glob: `lib/app/**\/*.py` gives `lib/app`. */
function globPrefix(glob: string): string | undefined {
  const text = glob.trim().replace(/^["']|["']$/g, "");
  if (text === "" || text.startsWith("/") || text.startsWith("~") || hasControlCharacters(text))
    return undefined;
  const segments = text.split("/").filter((segment) => segment !== "" && segment !== ".");
  const literal: string[] = [];
  for (const segment of segments) {
    if (
      segment === ".." ||
      [...GLOB_CHARACTERS, "!"].some((character) => segment.includes(character))
    )
      break;
    literal.push(segment);
  }
  // A glob with no wildcard names a file: its directory is the scope.
  if (literal.length === segments.length && literal.length > 0) literal.pop();
  return literal.length === 0 ? undefined : literal.join("/");
}

/** `globs:` prefixes of a Cursor `.mdc` rule file, as extra scope directories. */
function globScopeDirs(lines: readonly MarkdownLine[], file: SourceRef): string[] {
  if (!file.path.endsWith(".mdc")) return [];
  const globs: string[] = [];
  let inList = false;
  for (const line of lines) {
    if (line.kind !== "frontmatter") break;
    const text = line.text.trim();
    if (text === "---") continue;
    if (inList && text.startsWith("- ")) {
      globs.push(text.slice(2));
      continue;
    }
    inList = false;
    if (!text.startsWith("globs:")) continue;
    const value = text.slice("globs:".length).trim();
    if (value === "") inList = true;
    else globs.push(...value.replace(/^\[|\]$/g, "").split(","));
  }
  const dirs: string[] = [];
  for (const glob of globs) {
    const prefix = globPrefix(glob);
    if (prefix !== undefined && !dirs.includes(prefix) && dirs.length < MAX_GLOB_SCOPES)
      dirs.push(prefix);
  }
  return dirs;
}

/** The sentence around `column` talks about a branch. */
function sentenceMentionsBranch(
  view: string,
  sentences: readonly Sentence[],
  column: number,
): boolean {
  const sentence = sentenceAt(sentences, column - 1);
  return (
    sentence !== undefined &&
    wordsOf(view.slice(sentence.start, sentence.end)).some((word) => word.startsWith("branch"))
  );
}

const HAVE_WORDS = new Set([
  "have",
  "has",
  "contain",
  "contains",
  "include",
  "includes",
  "ship",
  "ships",
]);

/** The words end in "no", "without", or "not have" (also "doesn't have"). */
function endsWithAbsenceCue(words: readonly string[]): boolean {
  const last = words.at(-1);
  if (last === "no" || last === "without") return true;
  const previous = words.at(-2);
  return (
    last !== undefined &&
    previous !== undefined &&
    HAVE_WORDS.has(last) &&
    (previous === "not" || previous.endsWith("n't") || previous.endsWith("n\u2019t"))
  );
}

function comparablePath(text: string): string {
  return text.trim().replace(/^\.\//, "").replace(/\/+$/, "");
}

/** Code spans written right after an absence cue: "has no `aw.json`". */
function absentSpans(
  line: ProseLine,
  view: string,
  sentences: readonly Sentence[],
): ReadonlySet<string> {
  const absent = new Set<string>();
  for (const span of line.inlineCode) {
    const sentence = sentenceAt(sentences, span.column - 1);
    if (sentence === undefined) continue;
    const before = wordsOf(view.slice(sentence.start, span.column - 1));
    if (endsWithAbsenceCue(before)) absent.add(comparablePath(span.content));
  }
  return absent;
}

function mentionedAsAbsent(absent: ReadonlySet<string>, path: string): boolean {
  if (absent.size === 0) return false;
  const base = path.slice(path.lastIndexOf("/") + 1);
  return absent.has(path) || absent.has(base);
}

/** How many leading lines of a file count as its header. */
const HEADER_LINE_LIMIT = 10;

/**
 * Instruction-file paths named in a "Generated from" phrase in the header
 * (an HTML comment or prose, including `.mdc` frontmatter). The check adds
 * the file's directory as a scope only when the file exists.
 */
function generatedFromFiles(lines: readonly MarkdownLine[]): string[] {
  const found: string[] = [];
  for (const line of lines) {
    if (line.number > HEADER_LINE_LIMIT) break;
    const texts: string[] = [line.text];
    if (line.kind === "prose") texts.push(...line.htmlComments.map((comment) => comment.content));
    for (const text of texts) {
      for (const path of generatedFromIn(text)) {
        if (!found.includes(path)) found.push(path);
      }
    }
  }
  return found;
}

const GENERATED_FROM = /Generated from\s+/gi;

function generatedFromIn(text: string): string[] {
  const found: string[] = [];
  GENERATED_FROM.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = GENERATED_FROM.exec(text)) !== null) {
    const rest = text.slice(match.index + match[0].length);
    const path = generatedFromPath(rest);
    if (path !== undefined) found.push(path);
  }
  return found;
}

function generatedFromPath(rest: string): string | undefined {
  const trimmed = rest.trimStart();
  const quote = trimmed[0];
  let raw: string;
  if (quote === "`" || quote === '"' || quote === "'") {
    const end = trimmed.indexOf(quote, 1);
    if (end <= 1) return undefined;
    raw = trimmed.slice(1, end);
  } else {
    const token = trimmed.split(/\s/, 1)[0] ?? "";
    raw = token.replace(/[.,;:]+$/, "");
  }
  return generatedFromCandidate(raw);
}

function generatedFromCandidate(raw: string): string | undefined {
  const text = raw.trim();
  if (text === "" || hasWhitespace(text) || hasControlCharacters(text)) return undefined;
  if (text.startsWith("/") || text.startsWith("~") || text.startsWith("@")) return undefined;
  if (GLOB_CHARACTERS.some((character) => text.includes(character))) return undefined;
  if (NOT_PATH_CHARACTERS.some((character) => text.includes(character))) return undefined;
  let pathEnd = text.length;
  while (pathEnd > 0 && text.charCodeAt(pathEnd - 1) === 0x2f) pathEnd--;
  const path = text.slice(0, pathEnd);
  if (path === "") return undefined;
  const segments = path.split("/");
  if (segments.some((segment) => segment === "" || segment === "..")) return undefined;
  if (segments.every((segment) => segment === ".")) return undefined;
  return path;
}

export const extractPaths: Extractor<PathClaim> = (lines, file) => {
  const claims: PathClaim[] = [];
  const extraScopeDirs = globScopeDirs(lines, file);
  const generatedFrom = generatedFromFiles(lines);
  const context = lineContext(lines);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line?.kind !== "prose") continue;
    if (line.inlineCode.length === 0 && line.links.length === 0) continue;
    // "`src/old.ts` was removed" is true when the file is gone.
    const view = proseView(line, "unwrap");
    const sentences = sentencesOf(view);
    const listOptional = context.listBlock(index)?.optional === true;
    const lineHints = context.packageHints(index);
    const absent = absentSpans(line, view, sentences);
    const add = (raw: string, column: number, via: "code" | "link"): void => {
      if (isNegatedAt(sentences, column - 1)) return;
      const path = pathCandidate(raw, via);
      if (path === undefined) return;
      const trailingSlash = writtenPath(raw, via).endsWith("/");
      claims.push({
        kind: "path",
        ...claimBase(file, line.number, raw),
        path,
        via,
        trailingSlash,
        optionalContext: listOptional || sentenceIsOptional(view, sentences, column),
        extraScopeDirs,
        generatedFrom,
        negatedMention: mentionedAsAbsent(absent, path),
        branchContext:
          via === "code" &&
          trailingSlash &&
          !path.includes("/") &&
          sentenceMentionsBranch(view, sentences, column),
        packageHints: hintsForClaim(lineHints, raw, path),
      });
    };
    for (const span of line.inlineCode) add(span.content, span.column, "code");
    for (const link of line.links) add(link.target, link.column, "link");
  }
  return claims.sort((left, right) => left.location.line - right.location.line);
};
