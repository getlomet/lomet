// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The eval harness's own tokenizer. Text is split at
// script boundaries first (Thai, other letters, digits), because ICU keeps a
// mixed run such as "ใช้pnpmมากกว่าnpm" as one word. Each Thai run is then
// segmented with Intl.Segmenter. A hand-written scanner, linear in the input.
//
// Everything that ranks text takes a `Tokenizer`, so it can be a
// tokenizer built on the core segmenter (src/search/segment.ts) so the
// baseline and Lomet split words the same way. The `id` goes into the frozen
// config, so a change of tokenizer changes the lock.
// Gate 1 runs on `createSearchTokenizer`.

import { createSearchSegmenter, searchWords, type SearchSegmenter } from "../src/search/segment.js";

export interface Tokenizer {
  /** Stable name of the tokenizer and its Thai support, recorded in the lock. */
  readonly id: string;
  /** Case-folded word tokens, in order, duplicates kept. */
  tokenize(text: string): readonly string[];
}

/** Splits one run of Thai characters into words. */
export type ThaiSegmenter = (thaiRun: string) => readonly string[];

const TOKENIZER_NAME = "eval-script-split-v1";

const THAI_START = 0x0e00;
const THAI_END = 0x0e7f;
const LETTER_OR_MARK = /^[\p{L}\p{M}]$/u;
const DIGIT = /^\p{Nd}$/u;

type CharClass = "thai" | "letter" | "digit" | "separator";

function classify(char: string): CharClass {
  const code = char.codePointAt(0) ?? 0;
  if (code >= THAI_START && code <= THAI_END) return "thai";
  if (DIGIT.test(char)) return "digit";
  if (LETTER_OR_MARK.test(char)) return "letter";
  return "separator";
}

interface ScriptRun {
  readonly charClass: Exclude<CharClass, "separator">;
  readonly text: string;
}

/** Splits text into runs of one script class, dropping separators. */
export function splitScriptRuns(text: string): readonly ScriptRun[] {
  const runs: ScriptRun[] = [];
  let current: CharClass = "separator";
  let buffer = "";
  const flush = (): void => {
    if (current !== "separator" && buffer !== "") runs.push({ charClass: current, text: buffer });
    buffer = "";
  };
  for (const char of text) {
    const charClass = classify(char);
    if (charClass !== current) {
      flush();
      current = charClass;
    }
    if (charClass !== "separator") buffer += char;
  }
  flush();
  return runs;
}

/** An Intl.Segmenter for Thai, or null when this Node's ICU has no Thai data (small-icu). */
export function intlThaiSegmenter(): ThaiSegmenter | null {
  if (Intl.Segmenter.supportedLocalesOf(["th"]).length === 0) return null;
  const segmenter = new Intl.Segmenter("th", { granularity: "word" });
  return (thaiRun) => {
    const words: string[] = [];
    for (const segment of segmenter.segment(thaiRun)) {
      if (segment.isWordLike === true) words.push(segment.segment);
    }
    return words;
  };
}

/**
 * Builds the eval tokenizer. With no Thai segmenter, each Thai run stays one
 * token; the id says so, so a run on a small-icu Node cannot match a lock
 * made with full ICU.
 */
export function createEvalTokenizer(thaiSegmenter: ThaiSegmenter | null): Tokenizer {
  const id = `${TOKENIZER_NAME}+th:${thaiSegmenter === null ? "none" : "intl"}`;
  return {
    id,
    tokenize(text) {
      const tokens: string[] = [];
      for (const run of splitScriptRuns(text.normalize("NFKC"))) {
        const words =
          run.charClass === "thai" && thaiSegmenter !== null ? thaiSegmenter(run.text) : [run.text];
        for (const word of words) tokens.push(word.toLowerCase());
      }
      return tokens;
    },
  };
}

/** The eval's own tokenizer on this Node. Gate 1 uses `createSearchTokenizer`. */
export function defaultEvalTokenizer(): Tokenizer {
  return createEvalTokenizer(intlThaiSegmenter());
}

// v2: Thai digits fold to ASCII (search index format 2). The query-only
// stopwords and aliases do not change these words, but they changed the
// search, so the id moved with them.
const SEARCH_TOKENIZER_NAME = "lomet-search-words-v2";

/**
 * Lomet's own search words (src/search/segment.ts) as a tokenizer, so the
 * baselines split text exactly as Lomet's words index does. The id
 * names the Thai support and the ICU version, which change the words.
 */
export function createSearchTokenizer(segmenter: SearchSegmenter): Tokenizer {
  return {
    id: `${SEARCH_TOKENIZER_NAME}+th:${segmenter.thai}+icu:${segmenter.icuVersion ?? "none"}`,
    tokenize: (text) => searchWords(text, segmenter).map((word) => word.text),
  };
}

/** The search segmenter of this Node: its Intl.Segmenter and the ICU version it reports. */
export function nodeSearchSegmenter(icuVersion: string | null): SearchSegmenter {
  return createSearchSegmenter({ segmenter: Intl.Segmenter, icuVersion });
}
