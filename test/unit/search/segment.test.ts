// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The search word splitter (docs/memory-design.md A10). Tests check which
// words come out where the split is Lomet's own (script boundaries, folding,
// the fallback) and only that Thai is split into several words where ICU
// decides, since ICU versions differ.

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import {
  createSearchSegmenter,
  foldForSearch,
  searchWords,
  splitScriptRuns,
} from "../../../src/search/segment.js";
import { icuSegmenter, noThaiSegmenter, TEST_ICU_VERSION } from "./test-segmenter.js";

const ADVERSARIAL_LENGTH = 100_000;
const TIME_LIMIT_MS = timeBudgetMs(250);

function timeMs(work: () => unknown): number {
  const start = performance.now();
  work();
  return performance.now() - start;
}

describe("splitScriptRuns", () => {
  it("splits Thai from Latin before segmenting", () => {
    expect(splitScriptRuns("ใช้pnpmมากกว่าnpm")).toEqual([
      { script: "thai", text: "ใช้" },
      { script: "letter", text: "pnpm" },
      { script: "thai", text: "มากกว่า" },
      { script: "letter", text: "npm" },
    ]);
  });

  it("drops spaces, punctuation, symbols and control characters", () => {
    expect(splitScriptRuns("  a-b, c\u0000d\u001b[31m!  ")).toEqual([
      { script: "letter", text: "a" },
      { script: "letter", text: "b" },
      { script: "letter", text: "c" },
      { script: "letter", text: "d" },
      { script: "digit", text: "31" },
      { script: "letter", text: "m" },
    ]);
    expect(splitScriptRuns("")).toEqual([]);
    expect(splitScriptRuns(" .,;!? ")).toEqual([]);
  });

  it("keeps digits apart from letters, and Thai digits with other digits", () => {
    expect(splitScriptRuns("node22 พ.ศ.๒๕๖๙")).toEqual([
      { script: "letter", text: "node" },
      { script: "digit", text: "22" },
      { script: "thai", text: "พ" },
      { script: "thai", text: "ศ" },
      { script: "digit", text: "๒๕๖๙" },
    ]);
  });

  it("treats Thai punctuation and the baht sign as separators", () => {
    expect(splitScriptRuns("ไป๚ราคา฿๏มา")).toEqual([
      { script: "thai", text: "ไป" },
      { script: "thai", text: "ราคา" },
      { script: "thai", text: "มา" },
    ]);
  });

  it("keeps combining marks with their letters", () => {
    expect(splitScriptRuns("ผู้ใช้ café")).toEqual([
      { script: "thai", text: "ผู้ใช้" },
      { script: "letter", text: "café" },
    ]);
  });

  it("keeps characters outside the basic plane whole", () => {
    expect(splitScriptRuns("a\u{1D400}b 😀 c")).toEqual([
      { script: "letter", text: "a\u{1D400}b" },
      { script: "letter", text: "c" },
    ]);
  });

  it.each([
    ["alternating scripts", "aก1".repeat(ADVERSARIAL_LENGTH / 3)],
    ["one long Thai run", "ก".repeat(ADVERSARIAL_LENGTH)],
    ["only separators", " ,".repeat(ADVERSARIAL_LENGTH / 2)],
  ])(`splits a ${String(ADVERSARIAL_LENGTH)}-char input of %s in under 250 ms`, (_, text) => {
    expect(timeMs(() => splitScriptRuns(text))).toBeLessThan(TIME_LIMIT_MS);
  });
});

describe("searchWords", () => {
  it("splits Thai from Latin before segmenting, so no word mixes scripts", () => {
    const words = searchWords("ใช้pnpmมากกว่าnpm", icuSegmenter);
    expect(words.filter((word) => word.script === "letter").map((word) => word.text)).toEqual([
      "pnpm",
      "npm",
    ]);
    for (const word of words) expect(splitScriptRuns(word.text)).toHaveLength(1);
  });

  it("splits a Thai sentence without spaces into several words", () => {
    const words = searchWords("ผู้ใช้ชอบกาแฟดำ", icuSegmenter);
    expect(words.length).toBeGreaterThan(1);
    expect(words.every((word) => word.script === "thai")).toBe(true);
    expect(words.map((word) => word.text).join("")).toBe("ผู้ใช้ชอบกาแฟดำ");
  });

  it("keeps a Thai run whole when Thai segmentation is unavailable", () => {
    expect(searchWords("ผู้ใช้ชอบกาแฟดำ and tea", noThaiSegmenter)).toEqual([
      { script: "thai", text: "ผู้ใช้ชอบกาแฟดำ" },
      { script: "letter", text: "and" },
      { script: "letter", text: "tea" },
    ]);
  });

  it("folds case and composes accents the same way for text and queries", () => {
    expect(searchWords("CAFÉ Déjà", icuSegmenter).map((word) => word.text)).toEqual([
      "café",
      "déjà",
    ]);
  });

  it(`finishes on a ${String(ADVERSARIAL_LENGTH)}-char mixed input in under 250 ms`, () => {
    const text = "ใช้pnpm ".repeat(ADVERSARIAL_LENGTH / 8);
    expect(timeMs(() => searchWords(text, noThaiSegmenter))).toBeLessThan(TIME_LIMIT_MS);
  });
});

describe("foldForSearch", () => {
  it("keeps the Thai vowel SARA AM as typed", () => {
    expect(foldForSearch("น้ำดำ")).toBe("น้ำดำ");
  });

  it("lower-cases without the locale", () => {
    expect(foldForSearch("ISTANBUL")).toBe("istanbul");
  });

  it("maps all ten Thai digits to ASCII digits", () => {
    expect(foldForSearch("๐๑๒๓๔๕๖๗๘๙")).toBe("0123456789");
  });

  it("leaves other Thai text unchanged around Thai digits", () => {
    expect(foldForSearch("ห้อง ๑๒ น้ำดำ ๏๚฿")).toBe("ห้อง 12 น้ำดำ ๏๚฿");
  });

  it(`folds a ${String(ADVERSARIAL_LENGTH)}-char run of Thai digits in under 250 ms`, () => {
    const text = "๑ก".repeat(ADVERSARIAL_LENGTH / 2);
    expect(timeMs(() => foldForSearch(text))).toBeLessThan(TIME_LIMIT_MS);
  });
});

describe("searchWords with Thai digits", () => {
  it("gives the same digit words for Thai and ASCII digits", () => {
    const digitWords = (text: string): readonly string[] =>
      searchWords(text, icuSegmenter)
        .filter((word) => word.script === "digit")
        .map((word) => word.text);
    expect(digitWords("เวอร์ชัน ๑.๔.๒")).toEqual(["1", "4", "2"]);
    expect(digitWords("เวอร์ชัน ๑.๔.๒")).toEqual(digitWords("เวอร์ชัน 1.4.2"));
  });
});

describe("createSearchSegmenter", () => {
  it("uses ICU for Thai when the locale is supported", () => {
    expect(icuSegmenter.thai).toBe("icu");
    expect(icuSegmenter.icuVersion).toBe(TEST_ICU_VERSION);
  });

  it("reports Thai as unavailable when ICU has no Thai data", () => {
    expect(noThaiSegmenter.thai).toBe("unavailable");
    expect(noThaiSegmenter.splitThai("กาแฟดำ")).toEqual(["กาแฟดำ"]);
  });

  it("reports Thai as unavailable on a Node built without Intl.Segmenter", () => {
    const segmenter = createSearchSegmenter({ segmenter: undefined, icuVersion: null });
    expect(segmenter.thai).toBe("unavailable");
    expect(segmenter.icuVersion).toBeNull();
    expect(segmenter.splitThai("กาแฟ")).toEqual(["กาแฟ"]);
  });

  it("keeps a Thai run whole when ICU finds no word in it", () => {
    class MarksOnly {
      static supportedLocalesOf(): readonly string[] {
        return ["th"];
      }

      segment(input: string): Iterable<{ readonly segment: string; readonly isWordLike: boolean }> {
        return [{ segment: input, isWordLike: false }];
      }
    }
    const segmenter = createSearchSegmenter({ segmenter: MarksOnly, icuVersion: "x" });
    expect(segmenter.thai).toBe("icu");
    expect(segmenter.splitThai("่้")).toEqual(["่้"]);
  });
});
