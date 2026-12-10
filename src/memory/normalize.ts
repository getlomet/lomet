// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Text comparison for the write path: the instruction-like check, the quote
// check against recent prompts, and dedupe. Each pattern here is linear.

import { stripInvisibleCharacters } from "../core/sanitize.js";

const CONTROL = /\p{Cc}/gu;
const LINE_BREAK = /\r\n?/g;
const HORIZONTAL_SPACE = /[^\S\n]+/g;
const ANY_SPACE = /\s+/g;
const APOSTROPHE_LIKE = /[\u2018\u2019\u02BC]/g;
const THAI_DIGIT = /[\u{0E50}-\u{0E59}]/gu;
const THAI_DIGIT_ZERO = 0x0e50;
const ASCII_DIGIT_ZERO = 0x30;

/**
 * Folds text so look-alike spellings compare equal: NFKC (so full-width
 * letters become ASCII), Thai digits as ASCII digits, lower case, CRLF and
 * CR as LF, tabs and other
 * spaces as one space, no control characters, and no invisible characters
 * (stripInvisibleCharacters, the set cardText drops: zero-width spaces,
 * joiners, soft hyphens, bidi marks, variation selectors and the other
 * default-ignorable code points), which could otherwise hide a word from a
 * pattern. Line breaks stay, so a check can find line starts.
 */
export function foldText(text: string): string {
  return (
    text
      .normalize("NFKC")
      // NFKC splits SARA AM into NIKHAHIT and SARA AA; join them again so
      // Thai patterns written with SARA AM still match, whichever way the
      // input spelled it.
      .replaceAll("\u0E4D\u0E32", "\u0E33")
      // NFKC keeps curly apostrophes (U+2018, U+2019, U+02BC), which would
      // hide "mustn't" and "don't" from patterns written with a straight one.
      .replace(APOSTROPHE_LIKE, "'")
      // NFKC keeps Thai digits, so "๙๐ วินาที" and "90 วินาที" would be two
      // cards and a quote in one would not tie to the other. The same table
      // as foldForSearch; one code unit each way, so
      // positions in the folded text do not move.
      .replace(THAI_DIGIT, (digit) =>
        String.fromCharCode(
          (digit.codePointAt(0) ?? THAI_DIGIT_ZERO) - THAI_DIGIT_ZERO + ASCII_DIGIT_ZERO,
        ),
      )
      .replace(LINE_BREAK, "\n")
      .split("\n")
      // Spaces first, so a tab (a control character) still parts two
      // words, then once more for spaces that a removed character had kept
      // apart.
      .map((line) =>
        stripInvisibleCharacters(line.replace(HORIZONTAL_SPACE, " ").replace(CONTROL, "")).replace(
          HORIZONTAL_SPACE,
          " ",
        ),
      )
      .join("\n")
      .toLowerCase()
  );
}

/** foldText with every run of white space, line breaks too, as one space, trimmed. */
export function comparableText(text: string): string {
  return foldText(text).replace(ANY_SPACE, " ").trim();
}
