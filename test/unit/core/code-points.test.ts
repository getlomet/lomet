// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import { codePointsOver } from "../../../src/core/code-points.js";

describe("codePointsOver", () => {
  it("counts a surrogate pair as one code point", () => {
    expect(codePointsOver("😀😀", 2)).toBe(false);
    expect(codePointsOver("😀😀😀", 2)).toBe(true);
  });

  it("is false at the limit and true one past it", () => {
    expect(codePointsOver("abc", 3)).toBe(false);
    expect(codePointsOver("abcd", 3)).toBe(true);
    expect(codePointsOver("", 0)).toBe(false);
    expect(codePointsOver("a", 0)).toBe(true);
  });

  it("counts a lone surrogate as one code point", () => {
    expect(codePointsOver("\ud800\ud800", 2)).toBe(false);
  });

  it("finishes on a 100000-char input in under 250 ms", () => {
    const started = performance.now();
    codePointsOver("😀".repeat(100_000), 150_000);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});
