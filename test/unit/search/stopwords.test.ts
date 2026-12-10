// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Thai and English stopword lists (stopwords.ts).

import { describe, expect, it } from "vitest";
import { foldForSearch, searchWords } from "../../../src/search/segment.js";
import {
  ENGLISH_STOPWORDS,
  isEnglishStopword,
  isThaiStopword,
  THAI_STOPWORDS,
} from "../../../src/search/stopwords.js";
import { icuSegmenter } from "./test-segmenter.js";

const THAI_ONLY = /^[฀-๿]+$/u;
const ASCII_LETTERS_ONLY = /^[a-z]+$/u;

describe("THAI_STOPWORDS", () => {
  it("holds every entry in folded form", () => {
    const unfolded = [...THAI_STOPWORDS].filter((word) => foldForSearch(word) !== word);
    expect(unfolded).toEqual([]);
  });

  it("holds Thai script only", () => {
    expect([...THAI_STOPWORDS].filter((word) => !THAI_ONLY.test(word))).toEqual([]);
  });

  it("keeps words that can be part of a topic or a name", () => {
    expect(["เปล่า", "ตอน", "คุณ", "พี่", "น้อง"].filter(isThaiStopword)).toEqual([]);
  });

  it("keeps topic verbs such as ใช้ out of the list", () => {
    expect(["ใช้", "ส่ง", "แก้", "ทดสอบ"].filter(isThaiStopword)).toEqual([]);
  });

  it("keeps the longer question and time words", () => {
    expect(["หรือเปล่า", "ตอนนี้"].every(isThaiStopword)).toBe(true);
  });
});

describe("ENGLISH_STOPWORDS", () => {
  it("holds lower-case ASCII letters only, so every entry is folded", () => {
    expect([...ENGLISH_STOPWORDS].filter((word) => !ASCII_LETTERS_ONLY.test(word))).toEqual([]);
  });

  it("is a short list of function words", () => {
    expect(ENGLISH_STOPWORDS.size).toBeGreaterThanOrEqual(120);
    expect(ENGLISH_STOPWORDS.size).toBeLessThanOrEqual(180);
  });

  it("keeps the negations", () => {
    expect(
      ["no", "not", "nor", "never", "neither", "nothing", "without"].filter(isEnglishStopword),
    ).toEqual([]);
  });

  it("keeps content verbs and words a dev memory can hinge on", () => {
    const kept = ["use", "run", "deploy", "prefer", "like", "want", "need", "test", "get", "done"];
    const hinges = ["am", "us", "up", "down", "off", "out", "only", "won", "let", "go", "one"];
    expect([...kept, ...hinges].filter(isEnglishStopword)).toEqual([]);
  });

  it("holds every fragment the segmenter makes of common contractions", () => {
    const contractions = "I'm don't it's you're I've we'll I'd didn't isn't wasn't can't";
    const fragments = searchWords(contractions, icuSegmenter).map((word) => word.text);
    expect(fragments.filter((fragment) => !isEnglishStopword(fragment))).toEqual([]);
  });
});
