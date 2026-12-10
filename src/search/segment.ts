// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Splits text into search words (docs/memory-design.md A10). Text is first
// split at script boundaries (Thai, other letters, digits), because ICU keeps
// a mixed run such as "ใช้pnpmมากกว่าnpm" as one word. Each Thai run is then
// split into words by Intl.Segmenter when this Node's ICU has Thai data. On a
// small-icu build it has none, so a Thai run stays whole and search leans on
// the trigram index instead.
//
// What ICU offers is detected once, from values cli/main passes in (the
// Intl.Segmenter constructor and the ICU version), so tests can stand in a
// Node without Thai data. The scanner is hand-written and linear in its input.

/** The parts of Intl.Segmenter that search uses. */
export interface IntlSegmenterLike {
  supportedLocalesOf(locales: readonly string[]): readonly string[];
  new (
    locale: string,
    options: { readonly granularity: "word" },
  ): {
    segment(input: string): Iterable<{ readonly segment: string; readonly isWordLike?: boolean }>;
  };
}

/** What this Node offers for Thai, and how to split a Thai run. */
export interface SearchSegmenter {
  /** `icu` when ICU can split Thai into words; `unavailable` on a small-icu build. */
  readonly thai: "icu" | "unavailable";
  /** The ICU version Node reports, or null. A change of either field reindexes. */
  readonly icuVersion: string | null;
  /** The words of one Thai run, or the run whole when Thai is unavailable. */
  splitThai(thaiRun: string): readonly string[];
}

export interface SegmenterSource {
  /** `Intl.Segmenter`, or undefined on a Node built without Intl. */
  readonly segmenter: IntlSegmenterLike | undefined;
  /** `process.versions.icu`, or null. */
  readonly icuVersion: string | null;
}

export function createSearchSegmenter(source: SegmenterSource): SearchSegmenter {
  const { segmenter: Segmenter, icuVersion } = source;
  if (Segmenter === undefined || Segmenter.supportedLocalesOf(["th"]).length === 0) {
    return { thai: "unavailable", icuVersion, splitThai: (thaiRun) => [thaiRun] };
  }
  const thai = new Segmenter("th", { granularity: "word" });
  return {
    thai: "icu",
    icuVersion,
    splitThai: (thaiRun) => {
      const words: string[] = [];
      for (const piece of thai.segment(thaiRun)) {
        if (piece.isWordLike === true) words.push(piece.segment);
      }
      return words.length > 0 ? words : [thaiRun];
    },
  };
}

export type Script = "thai" | "letter" | "digit";

/** One run of a single script, separators dropped. */
export interface ScriptRun {
  readonly script: Script;
  readonly text: string;
}

const THAI_FIRST = 0x0e00;
const THAI_LAST = 0x0e7f;
const DIGIT = /^\p{Nd}$/u;
const LETTER_OR_MARK = /^[\p{L}\p{M}]$/u;

function scriptOf(char: string): Script | undefined {
  // Digits first, so Thai digits join other digits.
  if (DIGIT.test(char)) return "digit";
  // Thai punctuation and the baht sign (๏ ๚ ๛ ฿) separate words, as every
  // other punctuation does; the words index would drop them anyway.
  if (!LETTER_OR_MARK.test(char)) return undefined;
  const code = char.codePointAt(0) ?? 0;
  return code >= THAI_FIRST && code <= THAI_LAST ? "thai" : "letter";
}

/**
 * Splits text into runs of one script: Thai, other letters (with their
 * marks), or digits. Everything else (spaces, punctuation, symbols, control
 * characters) separates runs and is dropped.
 */
export function splitScriptRuns(text: string): readonly ScriptRun[] {
  const runs: ScriptRun[] = [];
  let script: Script | undefined;
  let start = 0;
  let index = 0;
  const flush = (end: number): void => {
    if (script !== undefined && end > start) runs.push({ script, text: text.slice(start, end) });
  };
  for (const char of text) {
    const next = scriptOf(char);
    if (next !== script) {
      flush(index);
      script = next;
      start = index;
    }
    index += char.length;
  }
  flush(index);
  return runs;
}

/** One search word and the script it came from. */
export interface SearchWord {
  readonly script: Script;
  readonly text: string;
}

/**
 * The search words of a text: folded (NFC, lower case), split at script
 * boundaries, and Thai runs split into words. In order, duplicates kept.
 */
export function searchWords(text: string, segmenter: SearchSegmenter): readonly SearchWord[] {
  const words: SearchWord[] = [];
  for (const run of splitScriptRuns(foldForSearch(text))) {
    if (run.script !== "thai") {
      words.push(run);
      continue;
    }
    for (const word of segmenter.splitThai(run.text)) {
      // ICU words never leave the run, but a word could still hold a
      // character of another class; split again so every word has one script.
      for (const part of splitScriptRuns(word)) words.push(part);
    }
  }
  return words;
}

const THAI_DIGIT_ZERO = 0x0e50;
const ASCII_DIGIT_ZERO = 0x30;
const THAI_DIGITS = /[๐-๙]/gu;

/**
 * The fold applied to card text and queries alike before indexing or search:
 * NFC, lower case, then Thai digits (U+0E50..U+0E59) as ASCII 0..9, so
 * "๑.๔.๒" finds "1.4.2" and "2570" finds "๒๕๗๐". NFC, not NFKC: NFKC
 * rewrites the Thai vowel SARA AM (U+0E33) as two characters, so folded Thai
 * would no longer match the text a user typed. Card text itself is unchanged.
 */
export function foldForSearch(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(THAI_DIGITS, (digit) =>
      String.fromCharCode(
        (digit.codePointAt(0) ?? THAI_DIGIT_ZERO) - THAI_DIGIT_ZERO + ASCII_DIGIT_ZERO,
      ),
    );
}
