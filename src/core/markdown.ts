// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Line model for instruction files (docs/architecture.md section 6). A hand-written
// scanner, linear in the input length: no regex runs over line content, and
// every forward search either advances a cursor that never moves back or is
// memoised, so adversarial lines cannot cause quadratic work.

export const MAX_LINE_CHARS = 4000;

export interface InlineCodeSpan {
  readonly content: string;
  /** 1-based column of the opening backtick, in UTF-16 code units. */
  readonly column: number;
  /** 1-based column just past the closing backtick run. */
  readonly endColumn: number;
}

export interface MarkdownLink {
  /** The destination only: link text and title are dropped. */
  readonly target: string;
  /** 1-based column of the opening `[`. */
  readonly column: number;
  /** 1-based column just past the closing `)`. */
  readonly endColumn: number;
}

export interface HtmlComment {
  readonly content: string;
  /** 1-based column of `<!--`. */
  readonly column: number;
  /** 1-based column just past `-->`. */
  readonly endColumn: number;
}

interface LineBase {
  /** 1-based line number. */
  readonly number: number;
  /** The line without its line ending, truncated to MAX_LINE_CHARS. */
  readonly text: string;
}

export interface ProseLine extends LineBase {
  readonly kind: "prose";
  readonly inlineCode: readonly InlineCodeSpan[];
  readonly links: readonly MarkdownLink[];
  readonly htmlComments: readonly HtmlComment[];
}

export interface CodeLine extends LineBase {
  readonly kind: "fence-open" | "code" | "fence-close";
  /** First word of the fence info string, lowercased; "" when there is none. */
  readonly fenceInfo: string;
}

export interface PlainLine extends LineBase {
  readonly kind: "frontmatter" | "blank";
}

export type MarkdownLine = ProseLine | CodeLine | PlainLine;

export function parseLines(input: string): MarkdownLine[] {
  const texts = splitLines(input).map(capLine);
  const frontmatterEnd = findFrontmatterEnd(texts);
  const lines: MarkdownLine[] = [];
  let fence: Fence | undefined;

  texts.forEach((text, index) => {
    const number = index + 1;
    if (index <= frontmatterEnd) {
      lines.push({ number, text, kind: "frontmatter" });
    } else if (fence !== undefined) {
      const closes = isFenceClose(text, fence);
      lines.push({ number, text, kind: closes ? "fence-close" : "code", fenceInfo: fence.info });
      if (closes) fence = undefined;
    } else {
      fence = parseFenceOpen(text);
      if (fence !== undefined) {
        lines.push({ number, text, kind: "fence-open", fenceInfo: fence.info });
      } else if (isBlank(text)) {
        lines.push({ number, text, kind: "blank" });
      } else {
        lines.push({ number, text, kind: "prose", ...scanInline(text) });
      }
    }
  });
  return lines;
}

// ---------------------------------------------------------------- lines

function splitLines(input: string): string[] {
  const text = input.startsWith("﻿") ? input.slice(1) : input;
  if (text === "") return [];
  const lines: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === LF || code === CR) {
      lines.push(text.slice(start, index));
      if (code === CR && text.charCodeAt(index + 1) === LF) index++;
      start = index + 1;
    }
  }
  // A final line ending does not open another line.
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

function capLine(text: string): string {
  return text.length > MAX_LINE_CHARS ? text.slice(0, MAX_LINE_CHARS) : text;
}

function isBlank(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    if (!isSpaceOrTab(text.charCodeAt(index))) return false;
  }
  return true;
}

// Frontmatter is a `---` line at line 1 up to the next `---` line. Without a
// closing line it is not frontmatter, so -1 is returned.
function findFrontmatterEnd(texts: readonly string[]): number {
  if (texts[0]?.trimEnd() !== "---") return -1;
  for (let index = 1; index < texts.length; index++) {
    if (texts[index]?.trimEnd() === "---") return index;
  }
  return -1;
}

// ---------------------------------------------------------------- fences

interface Fence {
  readonly marker: number;
  readonly length: number;
  readonly info: string;
}

const MAX_FENCE_INDENT = 3;
const MIN_FENCE_LENGTH = 3;

function fenceIndent(text: string): number | undefined {
  let indent = 0;
  while (text.charCodeAt(indent) === SPACE) indent++;
  return indent <= MAX_FENCE_INDENT ? indent : undefined;
}

function runLength(text: string, start: number, code: number): number {
  let end = start;
  while (text.charCodeAt(end) === code) end++;
  return end - start;
}

function parseFenceOpen(text: string): Fence | undefined {
  const indent = fenceIndent(text);
  if (indent === undefined) return undefined;
  const marker = text.charCodeAt(indent);
  if (marker !== BACKTICK && marker !== TILDE) return undefined;
  const length = runLength(text, indent, marker);
  if (length < MIN_FENCE_LENGTH) return undefined;
  const infoString = text.slice(indent + length).trim();
  // A backtick fence's info string cannot contain a backtick; such a line is
  // inline code (for example "```js```").
  if (marker === BACKTICK && infoString.includes("`")) return undefined;
  return { marker, length, info: firstWord(infoString).toLowerCase() };
}

function firstWord(text: string): string {
  let end = 0;
  while (end < text.length && !isWhitespace(text.charCodeAt(end))) end++;
  return text.slice(0, end);
}

function isFenceClose(text: string, fence: Fence): boolean {
  const indent = fenceIndent(text);
  if (indent === undefined) return false;
  const length = runLength(text, indent, fence.marker);
  return length >= fence.length && isBlank(text.slice(indent + length));
}

// ---------------------------------------------------------------- inline

interface InlineSyntax {
  readonly inlineCode: readonly InlineCodeSpan[];
  readonly links: readonly MarkdownLink[];
  readonly htmlComments: readonly HtmlComment[];
}

// Left to right, as CommonMark resolves precedence: a code span or comment
// that starts first wins, and links cannot contain links.
function scanInline(text: string): InlineSyntax {
  const inlineCode: InlineCodeSpan[] = [];
  const links: MarkdownLink[] = [];
  const htmlComments: HtmlComment[] = [];
  const closers = new BacktickCloserFinder(text);
  const commentEnds = new CommentEndFinder(text);
  let linkTails: LinkTailParser | undefined;
  let openBrackets: number[] = [];

  let index = 0;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === BACKSLASH && isAsciiPunctuation(text.charCodeAt(index + 1))) {
      index += 2;
    } else if (code === BACKTICK) {
      const length = runLength(text, index, BACKTICK);
      const closer = closers.next(length, index + length);
      if (closer === undefined) {
        // An unmatched run is literal text.
        index += length;
      } else {
        inlineCode.push({
          content: codeSpanContent(text.slice(index + length, closer)),
          column: index + 1,
          endColumn: closer + length + 1,
        });
        index = closer + length;
      }
    } else if (code === LESS_THAN && text.startsWith("<!--", index)) {
      // "<!-->" and "<!--->" are complete (empty) comments in CommonMark.
      const end = commentEnds.next(index + 2);
      if (end === undefined) {
        index += 4;
      } else {
        htmlComments.push({
          content: text.slice(index + 4, Math.max(index + 4, end)),
          column: index + 1,
          endColumn: end + 4,
        });
        index = end + 3;
      }
    } else if (code === OPEN_BRACKET) {
      openBrackets.push(index);
      index++;
    } else if (code === CLOSE_BRACKET) {
      // Every "]" consumes the nearest "[", whether or not a link follows.
      const opener = openBrackets.pop();
      const tail =
        opener !== undefined && text.charCodeAt(index + 1) === OPEN_PAREN
          ? (linkTails ??= new LinkTailParser(text)).parse(index + 2)
          : undefined;
      if (tail === undefined) {
        index++;
      } else {
        if (tail.target !== "") {
          links.push({
            target: tail.target,
            column: (opener ?? index) + 1,
            endColumn: tail.end + 1,
          });
        }
        openBrackets = [];
        index = tail.end;
      }
    } else {
      index++;
    }
  }
  return { inlineCode, links, htmlComments };
}

// CommonMark strips one space from each side when both sides have one and the
// content is not only spaces.
function codeSpanContent(raw: string): string {
  if (raw.length >= 2 && raw.startsWith(" ") && raw.endsWith(" ") && !isBlank(raw)) {
    return raw.slice(1, -1);
  }
  return raw;
}

// Finds the next backtick run of an exact length starting at or after a
// position. Queries arrive with increasing positions, so each per-length
// cursor only moves forward and the total work is linear.
class BacktickCloserFinder {
  private readonly runsByLength = new Map<number, number[]>();
  private readonly cursors = new Map<number, number>();

  constructor(text: string) {
    let index = 0;
    while (index < text.length) {
      if (text.charCodeAt(index) === BACKTICK) {
        const length = runLength(text, index, BACKTICK);
        const runs = this.runsByLength.get(length);
        if (runs === undefined) this.runsByLength.set(length, [index]);
        else runs.push(index);
        index += length;
      } else {
        index++;
      }
    }
  }

  next(length: number, from: number): number | undefined {
    const runs = this.runsByLength.get(length);
    if (runs === undefined) return undefined;
    let cursor = this.cursors.get(length) ?? 0;
    while (cursor < runs.length && (runs[cursor] ?? Infinity) < from) cursor++;
    this.cursors.set(length, cursor);
    return runs[cursor];
  }
}

// Finds the next "-->". Remembers the last answer so repeated unclosed
// "<!--" openers do not rescan the rest of the line.
class CommentEndFinder {
  private readonly text: string;
  private searchedFrom = -1;
  private found = -1;

  constructor(text: string) {
    this.text = text;
  }

  next(from: number): number | undefined {
    const reusable =
      this.searchedFrom >= 0 &&
      from >= this.searchedFrom &&
      (this.found === -1 || this.found >= from);
    if (!reusable) {
      this.searchedFrom = from;
      this.found = this.text.indexOf("-->", from);
    }
    return this.found === -1 ? undefined : this.found;
  }
}

interface LinkTail {
  readonly target: string;
  /** Index just past the closing parenthesis. */
  readonly end: number;
}

// CommonMark's limit on nested parentheses in a link destination. It also
// bounds how far overlapping failed attempts can rescan the same text.
const MAX_DESTINATION_PAREN_DEPTH = 32;

// Parses `(destination "title")` after `]`. Lookups for the next occurrence of
// a character are precomputed tables, so each attempt costs constant time
// outside the bounded destination scan.
class LinkTailParser {
  private readonly text: string;
  private readonly nextNonSpace: Int32Array;
  private readonly nextChar = new Map<number, Int32Array>();

  constructor(text: string) {
    this.text = text;
    this.nextNonSpace = buildNextTable(text, (code) => !isSpaceOrTab(code));
  }

  parse(start: number): LinkTail | undefined {
    const text = this.text;
    let position = this.skipSpaces(start);
    let target: string;
    if (text.charCodeAt(position) === LESS_THAN) {
      const close = this.find(GREATER_THAN, position + 1);
      if (close === undefined) return undefined;
      const nestedOpen = this.find(LESS_THAN, position + 1);
      if (nestedOpen !== undefined && nestedOpen < close) return undefined;
      target = text.slice(position + 1, close);
      position = close + 1;
    } else {
      const end = this.scanBareDestination(position);
      if (end === undefined) return undefined;
      target = text.slice(position, end);
      position = end;
    }
    const afterDestination = position;
    position = this.skipSpaces(position);
    if (text.charCodeAt(position) === CLOSE_PAREN) return { target, end: position + 1 };
    // A title must be separated from the destination by whitespace.
    if (position === afterDestination) return undefined;
    const titleClose = titleCloser(text.charCodeAt(position));
    if (titleClose === undefined) return undefined;
    const titleEnd = this.find(titleClose, position + 1);
    if (titleEnd === undefined) return undefined;
    position = this.skipSpaces(titleEnd + 1);
    return text.charCodeAt(position) === CLOSE_PAREN ? { target, end: position + 1 } : undefined;
  }

  // A bare destination ends at whitespace or at an unbalanced ")".
  private scanBareDestination(start: number): number | undefined {
    const text = this.text;
    let depth = 0;
    let position = start;
    while (position < text.length) {
      const code = text.charCodeAt(position);
      if (isWhitespace(code)) break;
      if (code === BACKSLASH && isAsciiPunctuation(text.charCodeAt(position + 1))) {
        position += 2;
        continue;
      }
      if (code === OPEN_PAREN) {
        depth++;
        if (depth > MAX_DESTINATION_PAREN_DEPTH) return undefined;
      } else if (code === CLOSE_PAREN) {
        if (depth === 0) break;
        depth--;
      }
      position++;
    }
    return depth === 0 ? position : undefined;
  }

  private skipSpaces(from: number): number {
    return this.nextNonSpace[from] ?? this.text.length;
  }

  private find(code: number, from: number): number | undefined {
    let table = this.nextChar.get(code);
    if (table === undefined) {
      table = buildNextTable(this.text, (candidate) => candidate === code);
      this.nextChar.set(code, table);
    }
    const found = table[from] ?? this.text.length;
    return found < this.text.length ? found : undefined;
  }
}

// table[i] is the smallest j >= i where matches(text[j]), or text.length.
function buildNextTable(text: string, matches: (code: number) => boolean): Int32Array {
  const table = new Int32Array(text.length + 1);
  table[text.length] = text.length;
  for (let index = text.length - 1; index >= 0; index--) {
    table[index] = matches(text.charCodeAt(index)) ? index : (table[index + 1] ?? text.length);
  }
  return table;
}

function titleCloser(code: number): number | undefined {
  if (code === DOUBLE_QUOTE || code === SINGLE_QUOTE) return code;
  return code === OPEN_PAREN ? CLOSE_PAREN : undefined;
}

// ---------------------------------------------------------------- characters

const TAB = 0x09;
const LF = 0x0a;
const CR = 0x0d;
const SPACE = 0x20;
const DOUBLE_QUOTE = 0x22;
const SINGLE_QUOTE = 0x27;
const OPEN_PAREN = 0x28;
const CLOSE_PAREN = 0x29;
const LESS_THAN = 0x3c;
const GREATER_THAN = 0x3e;
const OPEN_BRACKET = 0x5b;
const BACKSLASH = 0x5c;
const CLOSE_BRACKET = 0x5d;
const BACKTICK = 0x60;
const TILDE = 0x7e;

function isSpaceOrTab(code: number): boolean {
  return code === SPACE || code === TAB;
}

// Space and ASCII control characters, which CommonMark forbids in a bare
// link destination.
function isWhitespace(code: number): boolean {
  return code <= SPACE || code === 0x7f;
}

function isAsciiPunctuation(code: number): boolean {
  return (
    (code >= 0x21 && code <= 0x2f) ||
    (code >= 0x3a && code <= 0x40) ||
    (code >= 0x5b && code <= 0x60) ||
    (code >= 0x7b && code <= 0x7e)
  );
}
