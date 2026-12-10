// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Helpers every extractor shares: the claim base, the prose views of a line,
// and the sentence-level negation filter that keeps "do not use npm" from
// becoming an npm claim.

import type { MarkdownLine, ProseLine } from "../markdown.js";
import { stripControlCharacters } from "../sanitize.js";
import type { Location } from "../types.js";

/** The instruction file a line belongs to. */
export interface SourceRef {
  readonly path: string;
  readonly scopeDir: string;
}

export type Extractor<ClaimType> = (lines: readonly MarkdownLine[], file: SourceRef) => ClaimType[];

export const MAX_CLAIM_TEXT = 200;

export interface ClaimBaseFields {
  readonly location: Location;
  readonly text: string;
  readonly scopeDir: string;
}

// Escape sequences are short, so cleaning a bounded prefix still leaves at
// least MAX_CLAIM_TEXT visible characters. Bounding first keeps a line with
// thousands of claims linear.
const CLAIM_TEXT_PREFIX = MAX_CLAIM_TEXT * 4;

export function claimBase(file: SourceRef, line: number, matched: string): ClaimBaseFields {
  const clean = stripControlCharacters(matched.trimStart().slice(0, CLAIM_TEXT_PREFIX)).trim();
  return {
    location: { file: file.path, line },
    text: clean.length > MAX_CLAIM_TEXT ? clean.slice(0, MAX_CLAIM_TEXT) : clean,
    scopeDir: file.scopeDir,
  };
}

export type CodeSpanView = "keep" | "mask" | "unwrap";

/**
 * The line with HTML comments and link destinations blanked out, so their
 * text is not read as prose. Code spans are kept, blanked, or kept without
 * their backticks. Blanking keeps every other character at its column.
 */
export function proseView(line: ProseLine, codeSpans: CodeSpanView): string {
  // One array of UTF-16 units, edited in place, keeps this linear however
  // many spans the line holds.
  const units = line.text.split("");
  const blank = (from: number, to: number): void => {
    for (let index = from; index < to; index++) units[index] = " ";
  };
  for (const comment of line.htmlComments) blank(comment.column - 1, comment.endColumn - 1);
  for (const link of line.links) {
    const close = link.endColumn - 1;
    const open = line.text.lastIndexOf("](", close);
    if (open >= link.column - 1) blank(open + 1, close);
  }
  for (const span of line.inlineCode) {
    const start = span.column - 1;
    const end = span.endColumn - 1;
    if (codeSpans === "mask") {
      blank(start, end);
    } else if (codeSpans === "unwrap") {
      const raw = line.text.slice(start, end);
      let ticks = 0;
      while (raw.charCodeAt(ticks) === 0x60) ticks++;
      blank(start, start + ticks);
      blank(end - ticks, end);
    }
  }
  return units.join("");
}

export interface Sentence {
  readonly start: number;
  readonly end: number;
  readonly negated: boolean;
}

const NEGATION_WORDS = new Set([
  "not",
  "never",
  "no",
  "nor",
  "cannot",
  "avoid",
  "instead",
  "without",
  "except",
  "deprecated",
  "dropped",
  "removed",
  "unsupported",
  "formerly",
  "previously",
  "legacy",
]);

function isWordCode(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x27 ||
    code === 0x2019
  );
}

/** Lowercase words of a text, apostrophes kept so "don't" stays one word. */
export function wordsOf(text: string): string[] {
  const words: string[] = [];
  let start = -1;
  for (let index = 0; index <= text.length; index++) {
    const inWord = index < text.length && isWordCode(text.charCodeAt(index));
    if (inWord && start === -1) start = index;
    if (!inWord && start !== -1) {
      words.push(text.slice(start, index).toLowerCase());
      start = -1;
    }
  }
  return words;
}

function isNegation(word: string): boolean {
  return NEGATION_WORDS.has(word) || word.endsWith("n't") || word.endsWith("n’t");
}

function isSentenceEnd(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  if (code === 0x3b) return true; // ";"
  if (code !== 0x2e && code !== 0x21 && code !== 0x3f) return false; // . ! ?
  const next = text.charCodeAt(index + 1);
  return Number.isNaN(next) || next === 0x20 || next === 0x09;
}

/**
 * Splits a prose view into sentences at `.`, `!`, `?` followed by a space or
 * the end, and at `;`. A sentence with a negation word is `negated`.
 */
export function sentencesOf(view: string): Sentence[] {
  const sentences: Sentence[] = [];
  let start = 0;
  for (let index = 0; index <= view.length; index++) {
    if (index === view.length || isSentenceEnd(view, index)) {
      const end = Math.min(index + 1, view.length);
      if (end > start) {
        const negated = wordsOf(view.slice(start, end)).some(isNegation);
        sentences.push({ start, end, negated });
      }
      start = end;
    }
  }
  return sentences;
}

/** True when the character at `index` sits in a negated sentence. */
export function isNegatedAt(sentences: readonly Sentence[], index: number): boolean {
  return sentenceAt(sentences, index)?.negated === true;
}

/** The sentence holding the character at `index`. */
export function sentenceAt(sentences: readonly Sentence[], index: number): Sentence | undefined {
  // Sentences are sorted and contiguous: binary search keeps many matches on
  // one long line from costing sentences times matches.
  let low = 0;
  let high = sentences.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const sentence = sentences[middle];
    if (sentence === undefined) return undefined;
    if (index < sentence.start) high = middle - 1;
    else if (index >= sentence.end) low = middle + 1;
    else return sentence;
  }
  return undefined;
}

/** Every global regex match on a text. The regex must carry the `g` flag. */
export function matchesOf(pattern: RegExp, text: string): RegExpExecArray[] {
  pattern.lastIndex = 0;
  const found: RegExpExecArray[] = [];
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    found.push(match);
    if (match[0] === "") pattern.lastIndex++;
  }
  return found;
}
