// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `<!-- lomet: ... -->` directives (docs/architecture.md sections 6 and 8). A trailing
// comment applies to its own line; a comment alone on a line applies to the
// next non-blank line. Parsing is token based, no regex over comment text.

import { isCalendarDate } from "./dates.js";
import type { MarkdownLine, ProseLine } from "./markdown.js";
import type { MalformedAnnotationReason } from "./types.js";

/** Accepted range for `ttl=Nd`, shared with `expiry.verified_ttl_days`. */
export const TTL_DAYS_RANGE = { min: 1, max: 3650 } as const;

export type Directive =
  | { readonly verb: "expires"; readonly date: string }
  | { readonly verb: "verified"; readonly verified: string; readonly ttlDays: number | "default" }
  | { readonly verb: "ignore" }
  | { readonly verb: "ignore-file" }
  | { readonly verb: "malformed"; readonly reason: MalformedAnnotationReason };

export interface Annotation {
  readonly directive: Directive;
  /** Line that holds the comment. */
  readonly commentLine: number;
  /** Fact line the directive applies to; `undefined` when nothing follows. */
  readonly targetLine: number | undefined;
  /** The comment as written, `<!--` to `-->`. */
  readonly text: string;
}

export interface FileAnnotations {
  readonly annotations: readonly Annotation[];
  /** `ignore-file` appears somewhere in the file. */
  readonly ignoreFile: boolean;
  /** Lines whose claims `ignore` suppresses. */
  readonly ignoredLines: ReadonlySet<number>;
}

const PREFIX = "lomet:";

function splitWords(text: string): string[] {
  const words: string[] = [];
  let start = -1;
  for (let index = 0; index <= text.length; index++) {
    const code = text.charCodeAt(index);
    const isSpace = index === text.length || code <= 0x20;
    if (isSpace) {
      if (start !== -1) words.push(text.slice(start, index));
      start = -1;
    } else if (start === -1) {
      start = index;
    }
  }
  return words;
}

/** Parses the inside of an HTML comment; `undefined` when it is not a Lomet directive. */
export function parseDirective(commentContent: string): Directive | undefined {
  const trimmed = commentContent.trim();
  if (!trimmed.startsWith(PREFIX)) return undefined;
  const [verb, ...args] = splitWords(trimmed.slice(PREFIX.length));
  const malformed = (reason: MalformedAnnotationReason): Directive => ({
    verb: "malformed",
    reason,
  });
  switch (verb) {
    case undefined:
      return malformed("missing-verb");
    case "ignore":
    case "ignore-file":
      return args.length === 0 ? { verb } : malformed("unexpected-argument");
    case "expires": {
      const [date, ...rest] = args;
      if (date === undefined) return malformed("missing-date");
      if (!isCalendarDate(date)) return malformed("bad-date");
      return rest.length === 0 ? { verb, date } : malformed("unexpected-argument");
    }
    case "verified": {
      const [date, ttl, ...rest] = args;
      if (date === undefined) return malformed("missing-date");
      if (!isCalendarDate(date)) return malformed("bad-date");
      if (rest.length > 0) return malformed("unexpected-argument");
      if (ttl === undefined) return { verb, verified: date, ttlDays: "default" };
      const ttlDays = parseTtl(ttl);
      return ttlDays === undefined ? malformed("bad-ttl") : { verb, verified: date, ttlDays };
    }
    default:
      return malformed("unknown-verb");
  }
}

// `ttl=30d`: digits only, then `d`, inside TTL_DAYS_RANGE.
function parseTtl(word: string): number | undefined {
  const digits = /^ttl=([0-9]{1,4})d$/.exec(word)?.[1];
  if (digits === undefined) return undefined;
  const value = Number(digits);
  return value >= TTL_DAYS_RANGE.min && value <= TTL_DAYS_RANGE.max ? value : undefined;
}

// True when the line is nothing but HTML comments and spaces.
function isCommentOnly(line: ProseLine): boolean {
  let cursor = 0;
  for (const comment of line.htmlComments) {
    if (line.text.slice(cursor, comment.column - 1).trim() !== "") return false;
    cursor = comment.endColumn - 1;
  }
  return line.htmlComments.length > 0 && line.text.slice(cursor).trim() === "";
}

function lometDirectives(line: MarkdownLine): { directive: Directive; text: string }[] {
  if (line.kind !== "prose") return [];
  const found: { directive: Directive; text: string }[] = [];
  for (const comment of line.htmlComments) {
    const directive = parseDirective(comment.content);
    if (directive !== undefined) {
      found.push({ directive, text: line.text.slice(comment.column - 1, comment.endColumn - 1) });
    }
  }
  return found;
}

// A standalone line that holds only Lomet directives; stacked directives skip
// over each other to reach the fact line.
function isStandaloneAnnotation(line: MarkdownLine): line is ProseLine {
  return line.kind === "prose" && isCommentOnly(line) && lometDirectives(line).length > 0;
}

/** Reads every directive in a file and maps each one to its target line. */
export function readAnnotations(lines: readonly MarkdownLine[]): FileAnnotations {
  const annotations: Annotation[] = [];
  const ignoredLines = new Set<number>();
  let ignoreFile = false;

  lines.forEach((line, index) => {
    const directives = lometDirectives(line);
    if (directives.length === 0) return;
    const standalone = isStandaloneAnnotation(line);
    const targetIndex = standalone ? nextTargetIndex(lines, index + 1) : index;
    const target = targetIndex === undefined ? undefined : lines[targetIndex];
    for (const { directive, text } of directives) {
      if (directive.verb === "ignore-file") {
        ignoreFile = true;
      } else if (directive.verb === "ignore") {
        if (target !== undefined && targetIndex !== undefined) {
          for (const ignored of ignoredRange(lines, targetIndex)) ignoredLines.add(ignored);
        }
      }
      annotations.push({
        directive,
        commentLine: line.number,
        targetLine: target?.number,
        text,
      });
    }
  });
  return { annotations, ignoreFile, ignoredLines };
}

function nextTargetIndex(lines: readonly MarkdownLine[], from: number): number | undefined {
  for (let index = from; index < lines.length; index++) {
    const line = lines[index];
    if (line === undefined) break;
    if (line.kind !== "blank" && !isStandaloneAnnotation(line)) return index;
  }
  return undefined;
}

// `ignore` before a fenced block covers the whole block, since the fence line
// itself holds no claims.
function ignoredRange(lines: readonly MarkdownLine[], targetIndex: number): number[] {
  const target = lines[targetIndex];
  if (target === undefined) return [];
  if (target.kind !== "fence-open") return [target.number];
  const covered = [target.number];
  for (let index = targetIndex + 1; index < lines.length; index++) {
    const line = lines[index];
    if (line === undefined || (line.kind !== "code" && line.kind !== "fence-close")) break;
    covered.push(line.number);
    if (line.kind === "fence-close") break;
  }
  return covered;
}
