// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import {
  createEvalTokenizer,
  defaultEvalTokenizer,
  intlThaiSegmenter,
  splitScriptRuns,
} from "../../../eval/tokenize.js";

const THAI = /^[฀-๿]+$/;
const LATIN = /^[a-z]+$/;

describe("eval tokenizer", () => {
  it("splits Thai from Latin before segmenting", () => {
    const tokens = defaultEvalTokenizer().tokenize("ใช้pnpmมากกว่าnpm");
    expect(tokens).toContain("pnpm");
    expect(tokens).toContain("npm");
    expect(tokens.every((token) => THAI.test(token) || LATIN.test(token))).toBe(true);
  });

  it("segments a Thai run into more than one word when ICU has Thai data", () => {
    const tokens = defaultEvalTokenizer().tokenize("ฉันใช้pnpmมากกว่าnpm");
    expect(tokens.filter((token) => THAI.test(token)).length).toBeGreaterThan(1);
  });

  it("case-folds Latin words", () => {
    expect(createEvalTokenizer(null).tokenize("Pnpm NPM")).toEqual(["pnpm", "npm"]);
  });

  it("splits letters from digits and drops punctuation", () => {
    expect(createEvalTokenizer(null).tokenize("node22, v2.1!")).toEqual([
      "node",
      "22",
      "v",
      "2",
      "1",
    ]);
  });

  it("keeps a Thai run whole when Thai segmentation is unavailable", () => {
    const tokenizer = createEvalTokenizer(null);
    expect(tokenizer.tokenize("ใช้pnpmมากกว่าnpm")).toEqual(["ใช้", "pnpm", "มากกว่า", "npm"]);
    expect(tokenizer.id).toBe("eval-script-split-v1+th:none");
  });

  it("passes each Thai run to the injected segmenter", () => {
    const runs: string[] = [];
    const tokenizer = createEvalTokenizer((run) => {
      runs.push(run);
      return [run];
    });
    tokenizer.tokenize("ใช้pnpmมากกว่าnpm");
    expect(runs).toEqual(["ใช้", "มากกว่า"]);
    expect(tokenizer.id).toBe("eval-script-split-v1+th:intl");
  });

  it("normalizes full-width letters before splitting", () => {
    expect(createEvalTokenizer(null).tokenize("ＮＰＭ")).toEqual(["npm"]);
  });

  it("returns script runs in order without separators", () => {
    expect(splitScriptRuns("a1 ก")).toEqual([
      { charClass: "letter", text: "a" },
      { charClass: "digit", text: "1" },
      { charClass: "thai", text: "ก" },
    ]);
  });

  it("finds a Thai segmenter on this Node", () => {
    expect(intlThaiSegmenter()).not.toBeNull();
  });

  it("tokenizes a 100000-char adversarial input in under 250 ms", () => {
    const input = "aก1-".repeat(25_000);
    const tokenizer = createEvalTokenizer(null);
    const start = performance.now();
    const tokens = tokenizer.tokenize(input);
    expect(performance.now() - start).toBeLessThan(timeBudgetMs(250));
    expect(tokens.length).toBe(75_000);
  });
});
