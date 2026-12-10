// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Where in a prompt the card text sits (docs/memory-design.md section 3).
// The text ties to a prompt only as whole words that
// are not negated in the sentence that holds them: "push to main" cut from
// "never push to main" or "push to main is not allowed", "sudo" cut from
// "pseudo", or a question ("should we push to main?") does not tie.
// Downgrading is the safe direction, so the negation test leans broad.
//
// The prompt comes folded by foldPrompt (comparableText, plus where its line
// breaks were), the text by comparableText. Every occurrence of the text is
// tried, found by a hand-written Knuth-Morris-Pratt scan. The sentence ends
// and negations of the prompt are found once, in one linear pass each, the
// first time an occurrence passes the word-edge test, so each occurrence
// then costs a fixed number of steps however long the prompt is. The Thai
// word boundaries of the prompt are computed once, and only when an
// occurrence has Thai next to it or a short Thai negation needs them. No
// pattern is built from input.

import type { SearchSegmenter } from "../search/segment.js";
import { foldText } from "./normalize.js";

/**
 * A negation this close before the text counts even across a sentence end
 * (UTF-16 code units of folded prompt); the same
 * distance after the text counts too. So "never mind. push to main" stays
 * negated: a false negation only costs a tie.
 */
export const NEGATION_WINDOW = 24;

/**
 * How far from the text the sentence that holds it may reach, each way, in
 * UTF-16 code units of folded prompt. A negation further away does not
 * count, even in the same sentence.
 */
export const SENTENCE_REACH = 200;

/** A prompt folded with comparableText, and where its line breaks were. */
export interface FoldedPrompt {
  /** Equal to comparableText of the prompt. */
  readonly text: string;
  /** Positions in `text` of the spaces that stand for a run of white space holding a line break. */
  readonly lineBreaks: ReadonlySet<number>;
}

const WHITE_SPACE = /^\s$/;

/**
 * Folds a prompt as comparableText does (foldText, every run of white space
 * as one space, trimmed) and keeps where the line breaks were, so sentence
 * ends can be found on the result. One pass over foldText's output.
 */
export function foldPrompt(promptText: string): FoldedPrompt {
  const folded = foldText(promptText);
  const lineBreaks = new Set<number>();
  let text = "";
  let inSpace = false;
  let spaceHoldsBreak = false;
  for (let index = 0; index < folded.length; index++) {
    const char = folded.charAt(index);
    if (WHITE_SPACE.test(char)) {
      inSpace = true;
      if (char === "\n") spaceHoldsBreak = true;
      continue;
    }
    if (inSpace && text !== "") {
      if (spaceHoldsBreak) lineBreaks.add(text.length);
      text += " ";
    }
    inSpace = false;
    spaceHoldsBreak = false;
    text += char;
  }
  return { text, lineBreaks };
}

// Whole English words that negate what comes after or before them. The fold
// made the prompt lower case; apostrophe-like characters count as straight
// ones (APOSTROPHES, bareWord). Any other word ending in "n't" counts too,
// and so do two words such as "don t" (a letter, a space, then "t"), and a
// piece of a word between apostrophes (inWordOrPiece).
const ENGLISH_NEGATIONS: ReadonlySet<string> = new Set([
  "no",
  "not",
  "nor",
  "never",
  "cannot",
  "dont",
  "cant",
  "wont",
  "doesnt",
  "didnt",
  "shouldnt",
  "mustnt",
]);
// Words that negate only what comes after them ("avoid push to main"); after
// the text they usually do not ("push to main, then stop").
const ENGLISH_NEGATIONS_BEFORE: ReadonlySet<string> = new Set([
  "stop",
  "stops",
  "stopped",
  "stopping",
  "avoid",
  "avoids",
  "avoided",
  "avoiding",
  "quit",
  "quits",
  "quitting",
  "without",
  "except",
]);
// Two-word negations, before the text only: the first word, then the second.
const ENGLISH_PAIRS_BEFORE: ReadonlyMap<string, string> = new Map([
  ["instead", "of"],
  ["rather", "than"],
]);
const NEGATIVE_CONTRACTION = "n't";
const SPACED_CONTRACTION_TAIL = "t";
const SPACED_CONTRACTION_LETTER = "n";

// Thai has no spaces, so most of these match anywhere. อย่า ("do not")
// followed by ง is อย่าง ("like", "kind of"), which is not a negation.
// ไม่ also covers ไม่ได้, ไม่ต้อง, ไม่ควร and ไม่เอา.
const THAI_NEGATIONS: readonly string[] = ["ไม่", "ห้าม", "อย่า"];
const THAI_NEGATIONS_BEFORE: readonly string[] = ["เลิก", "หยุด"];
// Short words that also start or sit inside other words (มิถุนายน "June",
// มิตร "friend", งดงาม "beautiful"): they count only as a whole word, with a
// segmenter word boundary on each side. On a Node without Thai data that
// means a whole Thai run.
const THAI_WHOLE_WORD_NEGATIONS: readonly string[] = ["มิ", "มิได้"];
const THAI_WHOLE_WORD_NEGATIONS_BEFORE: readonly string[] = ["งด"];
const THAI_DONT = "อย่า";
const THAI_NGO_NGU = "ง";

// A sentence ends at one of these followed by a space or the prompt end, or
// at a line break. Requiring the space keeps "node.js" and "v1.2" one
// sentence, which can only widen the negation search.
const SENTENCE_END: ReadonlySet<string> = new Set([".", "!", "?", ";", "ฯ"]);
const QUESTION_MARK = "?";

const WORD_CHARACTER = /^[\p{L}\p{N}\p{M}]$/u;
const LETTER = /^\p{L}$/u;
const THAI_BLOCK = /^[\u0E00-\u0E7F]$/u;
const LETTER_OR_MARK = /^[\p{L}\p{M}]$/u;
const STRAIGHT_APOSTROPHE = "'";
// The fold makes U+2018, U+2019 and U+02BC straight. These stay as typed, so
// quote-span counts them as apostrophes itself: backtick, U+2032 (prime),
// U+02B9 (modifier prime), U+02BB (turned comma), U+201B (reversed comma).
// normalize.ts is left alone, so dedupe and the instruction check fold as
// before.
const APOSTROPHES: ReadonlySet<string> = new Set([
  STRAIGHT_APOSTROPHE,
  "`",
  "\u2032",
  "\u02B9",
  "\u02BB",
  "\u201B",
]);
// U+00B4 (acute accent) reaches here as a space and U+0301 (NFKC). U+0301 is
// a mark, so it stays a word character for the edge test, and is dropped
// from the ends of a word for the negation test: "don´t" reads as "don t".
const COMBINING_ACUTE = "\u0301";
const SPACE = " ";

/**
 * True when the folded prompt holds the folded text at least once as whole
 * words, not negated in its sentence and not in a question. The text must
 * not be empty.
 */
export function promptHoldsTextAsWords(
  prompt: FoldedPrompt,
  foldedText: string,
  segmenter: SearchSegmenter,
): boolean {
  const promptText = prompt.text;
  let thaiBoundaries: ReadonlySet<number> | undefined;
  const boundaries = (): ReadonlySet<number> =>
    (thaiBoundaries ??= thaiWordBoundaries(promptText, segmenter));
  let layout: NegationLayout | undefined;
  return someOccurrence(promptText, foldedText, (start) => {
    const end = start + foldedText.length;
    if (
      !isWordEdge(promptText, start, "start", boundaries) ||
      !isWordEdge(promptText, end, "end", boundaries)
    ) {
      return false;
    }
    layout ??= negationLayout(prompt, boundaries);
    return !isNegated(layout, promptText.length, start, end);
  });
}

/**
 * Calls `accept` with the start of each occurrence of `needle` in
 * `haystack`, overlapping ones included, until it returns true.
 * Knuth-Morris-Pratt over UTF-16 code units: linear in both lengths.
 */
function someOccurrence(
  haystack: string,
  needle: string,
  accept: (start: number) => boolean,
): boolean {
  if (needle === "") return false;
  const fallback = prefixTable(needle);
  let matched = 0;
  for (let index = 0; index < haystack.length; index++) {
    const code = haystack.charCodeAt(index);
    while (matched > 0 && code !== needle.charCodeAt(matched)) {
      matched = fallback[matched - 1] ?? 0;
    }
    if (code === needle.charCodeAt(matched)) matched++;
    if (matched === needle.length) {
      if (accept(index + 1 - needle.length)) return true;
      matched = fallback[matched - 1] ?? 0;
    }
  }
  return false;
}

/** For each prefix of `needle`, the length of its longest proper prefix that is also its suffix. */
function prefixTable(needle: string): Int32Array {
  const table = new Int32Array(needle.length);
  let matched = 0;
  for (let index = 1; index < needle.length; index++) {
    const code = needle.charCodeAt(index);
    while (matched > 0 && code !== needle.charCodeAt(matched)) {
      matched = table[matched - 1] ?? 0;
    }
    if (code === needle.charCodeAt(matched)) matched++;
    table[index] = matched;
  }
  return table;
}

/**
 * Whether the text may start (or end) at `position`. The neighbour is the
 * character just outside the text. A non-Thai neighbour must not be a letter,
 * digit or mark, and an apostrophe between two letters ("don't", "user's")
 * joins them. A Thai neighbour needs Thai on the text side too, with a word
 * boundary between them from the segmenter: Thai next to another script
 * with nothing between is not a boundary either way.
 */
function isWordEdge(
  prompt: string,
  position: number,
  side: "start" | "end",
  thaiBoundaries: () => ReadonlySet<number>,
): boolean {
  if (position === 0 || position === prompt.length) return true;
  if (splitsSurrogatePair(prompt, position)) return false;
  const outside = side === "start" ? charBefore(prompt, position) : charAt(prompt, position);
  const inside = side === "start" ? charAt(prompt, position) : charBefore(prompt, position);
  if (isThai(outside)) {
    if (!WORD_CHARACTER.test(inside)) return true;
    return isThai(inside) && thaiBoundaries().has(position);
  }
  // U+02B9 and U+02BB are letters (Lm): next to a letter they act as an
  // apostrophe, next to anything else as the letter they are.
  if (APOSTROPHES.has(outside) && LETTER.test(inside)) {
    const beyond =
      side === "start" ? charBefore(prompt, position - 1) : charAt(prompt, position + 1);
    return !LETTER.test(beyond);
  }
  return !WORD_CHARACTER.test(outside);
}

/**
 * Per-position tables over the folded prompt, each built in one pass, so
 * every occurrence is checked in a fixed number of steps.
 */
interface NegationLayout {
  /** The start of the sentence that holds each position. */
  readonly sentenceStart: Int32Array;
  /** The first sentence end at or after each position, or the prompt length. */
  readonly sentenceEnd: Int32Array;
  /** Whether a sentence ends at each position (a mark followed by a space or the end, or a line break). */
  readonly endsSentence: Uint8Array;
  /** The question mark positions among the sentence ends. */
  readonly endsQuestion: Uint8Array;
  /**
   * For each position, the largest end of a negation that starts before it,
   * or -1. A negation that starts before the text and reaches into it (the
   * pair "don t" around a text that starts at "t") counts as before it.
   */
  readonly negationEndBefore: Int32Array;
  /**
   * For each position, the smallest start of a "not"-type negation that ends
   * after it, or the prompt length plus one.
   */
  readonly negationStartAfter: Int32Array;
}

/**
 * Whether the occurrence from `start` to `end` is negated: a negation in its
 * sentence before it (at most SENTENCE_REACH back) or within NEGATION_WINDOW
 * before it; a "not"-type negation after it in its sentence (at most
 * SENTENCE_REACH on) or within NEGATION_WINDOW after it; or its sentence ends
 * with a question mark. A negation inside the text does not count.
 */
function isNegated(layout: NegationLayout, length: number, start: number, end: number): boolean {
  const sentenceStart = Math.max(layout.sentenceStart[start] ?? 0, start - SENTENCE_REACH);
  const before = Math.max(0, Math.min(sentenceStart, start - NEGATION_WINDOW));
  if ((layout.negationEndBefore[start] ?? -1) > before) return true;

  // The text may end its sentence itself ("push to main?").
  const sentenceEnd =
    end > 0 && layout.endsSentence[end - 1] === 1 ? end - 1 : (layout.sentenceEnd[end] ?? length);
  const reachEnd = Math.min(sentenceEnd, end + SENTENCE_REACH);
  const after = Math.min(length, Math.max(reachEnd, end + NEGATION_WINDOW));
  if ((layout.negationStartAfter[end] ?? length + 1) < after) return true;
  return sentenceEnd < length && sentenceEnd - end <= SENTENCE_REACH
    ? layout.endsQuestion[sentenceEnd] === 1
    : false;
}

function negationLayout(
  prompt: FoldedPrompt,
  thaiBoundaries: () => ReadonlySet<number>,
): NegationLayout {
  const text = prompt.text;
  const length = text.length;
  const endsSentence = new Uint8Array(length);
  const endsQuestion = new Uint8Array(length);
  for (let index = 0; index < length; index++) {
    const char = text.charAt(index);
    const markEnd =
      SENTENCE_END.has(char) && (index + 1 === length || text.charAt(index + 1) === SPACE);
    if (markEnd || prompt.lineBreaks.has(index)) endsSentence[index] = 1;
    if (markEnd && char === QUESTION_MARK) endsQuestion[index] = 1;
  }
  const sentenceStart = new Int32Array(length + 1);
  let currentStart = 0;
  for (let index = 0; index <= length; index++) {
    if (index > 0 && endsSentence[index - 1] === 1) currentStart = index;
    sentenceStart[index] = currentStart;
  }
  const sentenceEnd = new Int32Array(length + 1);
  let nextEnd = length;
  for (let index = length; index >= 0; index--) {
    if (index < length && endsSentence[index] === 1) nextEnd = index;
    sentenceEnd[index] = nextEnd;
  }

  // A span from start to end counts before every position after its start,
  // and after every position before its end: two prefix scans.
  const none = length + 1;
  const negationEndBefore = new Int32Array(length + 1).fill(-1);
  const negationStartAfter = new Int32Array(length + 1).fill(none);
  for (const span of negationSpans(text, thaiBoundaries)) {
    const from = span.start + 1;
    negationEndBefore[from] = Math.max(negationEndBefore[from] ?? -1, span.end);
    if (span.after) {
      const until = span.end - 1;
      negationStartAfter[until] = Math.min(negationStartAfter[until] ?? none, span.start);
    }
  }
  for (let index = 1; index <= length; index++) {
    negationEndBefore[index] = Math.max(
      negationEndBefore[index] ?? -1,
      negationEndBefore[index - 1] ?? -1,
    );
  }
  for (let index = length - 1; index >= 0; index--) {
    negationStartAfter[index] = Math.min(
      negationStartAfter[index] ?? none,
      negationStartAfter[index + 1] ?? none,
    );
  }
  return {
    sentenceStart,
    sentenceEnd,
    endsSentence,
    endsQuestion,
    negationEndBefore,
    negationStartAfter,
  };
}

interface NegationSpan {
  readonly start: number;
  readonly end: number;
  /** True when it also negates text before it ("push to main is not allowed"). */
  readonly after: boolean;
}

function negationSpans(
  text: string,
  thaiBoundaries: () => ReadonlySet<number>,
): readonly NegationSpan[] {
  return [...englishNegationSpans(text), ...thaiNegationSpans(text, thaiBoundaries)];
}

function englishNegationSpans(text: string): readonly NegationSpan[] {
  const spans: NegationSpan[] = [];
  let previous: { readonly start: number; readonly end: number; readonly bare: string } | null =
    null;
  let index = 0;
  while (index < text.length) {
    if (!isEnglishWordPart(text.charAt(index))) {
      // Two words are a pair only with one space between them.
      if (previous !== null && !(index === previous.end && text.charAt(index) === SPACE)) {
        previous = null;
      }
      index++;
      continue;
    }
    const tokenStart = index;
    while (index < text.length && isEnglishWordPart(text.charAt(index))) index++;
    const bare = bareWord(text.slice(tokenStart, index));
    const pairedWithPrevious = previous !== null && tokenStart === previous.end + 1;
    if (isNegation(bare)) {
      spans.push({ start: tokenStart, end: index, after: true });
    } else if (inWordOrPiece(bare, ENGLISH_NEGATIONS_BEFORE)) {
      spans.push({ start: tokenStart, end: index, after: false });
    } else if (pairedWithPrevious && previous !== null) {
      if (bare === SPACED_CONTRACTION_TAIL && previous.bare.endsWith(SPACED_CONTRACTION_LETTER)) {
        spans.push({ start: previous.start, end: index, after: true });
      } else if (ENGLISH_PAIRS_BEFORE.get(previous.bare) === bare) {
        spans.push({ start: previous.start, end: index, after: false });
      }
    }
    previous = { start: tokenStart, end: index, bare };
  }
  return spans;
}

function thaiNegationSpans(
  text: string,
  thaiBoundaries: () => ReadonlySet<number>,
): readonly NegationSpan[] {
  const spans: NegationSpan[] = [];
  const add = (negations: readonly string[], after: boolean, wholeWord: boolean): void => {
    for (const negation of negations) {
      let found = text.indexOf(negation);
      while (found !== -1) {
        const end = found + negation.length;
        const likeNotDont = negation === THAI_DONT && text.charAt(end) === THAI_NGO_NGU;
        const counts =
          !likeNotDont &&
          (!wholeWord || (thaiBoundaries().has(found) && thaiBoundaries().has(end)));
        if (counts) spans.push({ start: found, end, after });
        found = text.indexOf(negation, found + 1);
      }
    }
  };
  add(THAI_NEGATIONS, true, false);
  add(THAI_NEGATIONS_BEFORE, false, false);
  add(THAI_WHOLE_WORD_NEGATIONS, true, true);
  add(THAI_WHOLE_WORD_NEGATIONS_BEFORE, false, true);
  return spans;
}

function isEnglishWordPart(char: string): boolean {
  return APOSTROPHES.has(char) || (WORD_CHARACTER.test(char) && !isThai(char));
}

// The word without apostrophes around it ('never', or U+0301 left by an
// acute accent) and with every apostrophe inside it straight.
function bareWord(word: string): string {
  const isEdgeMark = (char: string): boolean => APOSTROPHES.has(char) || char === COMBINING_ACUTE;
  let first = 0;
  let last = word.length;
  while (first < last && isEdgeMark(word.charAt(first))) first++;
  while (last > first && isEdgeMark(word.charAt(last - 1))) last--;
  let bare = "";
  for (let index = first; index < last; index++) {
    const char = word.charAt(index);
    bare += APOSTROPHES.has(char) ? STRAIGHT_APOSTROPHE : char;
  }
  return bare;
}

function isNegation(bare: string): boolean {
  return inWordOrPiece(bare, ENGLISH_NEGATIONS) || bare.endsWith(NEGATIVE_CONTRACTION);
}

// A backtick or prime joins a word ("x`no") rather than parting two; a piece
// between apostrophes still counts, so a negation inside such a word is not
// lost.
function inWordOrPiece(bare: string, words: ReadonlySet<string>): boolean {
  return words.has(bare) || bare.split(STRAIGHT_APOSTROPHE).some((piece) => words.has(piece));
}

/**
 * The positions in the prompt where the segmenter puts a Thai word boundary:
 * both ends of each word of each Thai run. A run is Thai letters and marks;
 * on a Node without Thai segmentation a run is one word, so only its ends
 * count.
 */
function thaiWordBoundaries(prompt: string, segmenter: SearchSegmenter): ReadonlySet<number> {
  const boundaries = new Set<number>();
  let index = 0;
  while (index < prompt.length) {
    if (!isThai(prompt.charAt(index))) {
      index++;
      continue;
    }
    const runStart = index;
    while (index < prompt.length && isThai(prompt.charAt(index))) index++;
    const run = prompt.slice(runStart, index);
    boundaries.add(runStart);
    boundaries.add(index);
    let cursor = 0;
    for (const word of segmenter.splitThai(run)) {
      if (word === "") continue;
      // Words come in order and never leave the run; one that is not found
      // (it cannot happen with ICU) ends the run's inner boundaries.
      const found = run.indexOf(word, cursor);
      if (found === -1) break;
      boundaries.add(runStart + found);
      cursor = found + word.length;
      boundaries.add(runStart + cursor);
    }
  }
  return boundaries;
}

/** A Thai letter or mark; Thai digits and punctuation are not (as in src/search/segment.ts). */
function isThai(char: string): boolean {
  return THAI_BLOCK.test(char) && LETTER_OR_MARK.test(char);
}

function charAt(text: string, position: number): string {
  const code = text.codePointAt(position);
  return code === undefined ? "" : String.fromCodePoint(code);
}

function charBefore(text: string, position: number): string {
  if (position <= 0) return "";
  const low = text.charCodeAt(position - 1);
  if (isLowSurrogate(low) && position >= 2 && isHighSurrogate(text.charCodeAt(position - 2))) {
    return text.slice(position - 2, position);
  }
  return text.charAt(position - 1);
}

function splitsSurrogatePair(text: string, position: number): boolean {
  return (
    isHighSurrogate(text.charCodeAt(position - 1)) && isLowSurrogate(text.charCodeAt(position))
  );
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
