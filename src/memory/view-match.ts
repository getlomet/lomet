// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// How a delete finds a deleted text in a file under the view root
// (docs/memory-design.md section 8.4). Used by
// markdown-view.ts to search the view, and by edited-files.ts to make sure
// that what a delete records still finds every copy the search found. For
// comparing only: nothing here is stored or shown. Every pattern is linear.

import { stripControlCharacters, stripInvisibleCharacters } from "../core/sanitize.js";
import { displayText, escapeText } from "../view/markdown/line.js";

const PRESENTATION_SELECTOR = /[\u{FE0E}\u{FE0F}]/gu;
// A blockquote marker at a line start, with the markers and spaces after it
// (`> `, `>> `, `> > `). One class after the first `>`, so nothing nests.
const QUOTE_PREFIX = /^[ \t]*>[> \t]*/gmu;
// White space between two Thai letters: Thai is written without spaces
// between words, so an editor wraps it anywhere, and a line break there
// stands for no space at all.
const THAI_GAP = /(?<=[\u{0E00}-\u{0E7F}])\s+(?=[\u{0E00}-\u{0E7F}])/gu;
// `\s` also takes NBSP, U+3000 and the other Unicode spaces. That is on
// purpose: it only makes more texts match, which is the safe direction for
// a delete check.
const SPACE_RUN = /\s+/gu;

/**
 * Whether a squash drops blockquote markers at line starts. Both are tried:
 * dropping them finds a quote the user wrapped, keeping them finds a text
 * with its own ` > ` that an editor wrapped just before the `>`.
 */
export type QuoteMarkers = "keep" | "drop";

export const QUOTE_MARKERS: readonly QuoteMarkers[] = ["keep", "drop"];

/** Finds one deleted text in the text of a file. */
export interface TextMatcher {
  holds(fileText: string): boolean;
}

/** A matcher for `text`, or undefined when the text has nothing to look for. */
export function textMatcher(text: string): TextMatcher | undefined {
  const needles = needlesFor(text);
  if (needles.length === 0) return undefined;
  const squashedNeedles = squashNeedles(needles);
  return { holds: (fileText) => holdsAny(fileText, needles, squashedNeedles) };
}

/**
 * Needles for one deleted text: as the view shows it, escaped, and with
 * invisible characters kept (for a row stored before the write path
 * removed them).
 */
export function needlesFor(text: string): readonly string[] {
  const needles = new Set<string>();
  const flat = displayText(text);
  if (flat !== "") {
    needles.add(flat);
    needles.add(escapeText(flat));
  }
  const keptInvisible = flatKeepingInvisible(text);
  if (keptInvisible !== flat && keptInvisible !== "") {
    needles.add(keptInvisible);
    needles.add(escapeText(keptInvisible));
  }
  return [...needles];
}

/**
 * Whether the file holds a needle as it is, or once cleaned the way card text
 * is (cardText in remember.ts): a user file can hold the text with a zero
 * width space in it, for example Thai text pasted from the web. Last, the
 * cleaned text and the needles are squashed: a user
 * file can hold the text across lines (an editor's hard wrap, LF or CRLF, in
 * a blockquote, or in Thai with no space), saved in another Unicode form, or
 * with a different emoji presentation selector than the stored text.
 */
function holdsAny(
  fileText: string,
  needles: readonly string[],
  squashedNeedles: readonly string[],
): boolean {
  if (needles.some((needle) => fileText.includes(needle))) return true;
  const cleaned = cleanFileText(fileText);
  if (cleaned !== fileText && needles.some((needle) => cleaned.includes(needle))) return true;
  if (squashedNeedles.length === 0) return false;
  const kept = squash(cleaned, "keep");
  if (squashedNeedles.some((needle) => kept.includes(needle))) return true;
  const dropped = squash(cleaned, "drop");
  return dropped !== kept && squashedNeedles.some((needle) => dropped.includes(needle));
}

/**
 * NFC, U+FE0E and U+FE0F gone, blockquote markers at line starts gone when
 * `quotes` is "drop", white space between Thai letters gone, and every other
 * run of white space one space. Each step is one linear pass.
 */
export function squash(text: string, quotes: QuoteMarkers): string {
  const unselected = text.normalize("NFC").replace(PRESENTATION_SELECTOR, "");
  const unquoted = quotes === "drop" ? unselected.replace(QUOTE_PREFIX, "") : unselected;
  return unquoted.replace(THAI_GAP, "").replace(SPACE_RUN, " ");
}

/**
 * A needle without its blockquote markers is used only when at least this
 * long (code points): `>5` would otherwise look for `5` in every file.
 */
const MIN_UNQUOTED_NEEDLE_LENGTH = 8;

/**
 * The needles squashed both ways, once per check, trimmed, without
 * duplicates. A needle can start with `>` (a card whose text does, as the
 * view shows it), so it also loses its marker the way a file line does; a
 * shorter needle only finds more, unless it gets too short. One that
 * squashes to nothing is left out, so it cannot match every file.
 */
function squashNeedles(needles: readonly string[]): readonly string[] {
  const squashed = new Set<string>();
  for (const needle of needles) {
    const kept = squash(needle, "keep").trim();
    if (kept !== "") squashed.add(kept);
    const dropped = squash(needle, "drop").trim();
    if (dropped !== kept && Array.from(dropped).length >= MIN_UNQUOTED_NEEDLE_LENGTH) {
      squashed.add(dropped);
    }
  }
  return [...squashed];
}

/** Each line without control and invisible characters, joined with LF. */
export function cleanFileText(fileText: string): string {
  return fileText
    .split(/\r\n?|\n/u)
    .map((line) => stripInvisibleCharacters(stripControlCharacters(line)))
    .join("\n");
}

/** displayText without the invisible-character strip: invisible characters stay. */
function flatKeepingInvisible(text: string): string {
  return stripControlCharacters(text.split(/\r\n?|[\n\u{2028}\u{2029}]/u).join(" ")).trim();
}
