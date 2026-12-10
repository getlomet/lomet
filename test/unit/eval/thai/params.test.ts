// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../../support/time-budget.js";
import { parseTuneParams } from "../../../../eval/thai/params.js";

const frozen = { recencyWeight: 0.2, budget: 1200, trigram: true, mode: "words" };

describe("thai tuning params", () => {
  it("lays typed overrides over the frozen parameters", () => {
    expect(parseTuneParams("recencyWeight=0.35,trigram=false,mode=trigram", frozen)).toEqual({
      ok: true,
      value: { recencyWeight: 0.35, budget: 1200, trigram: false, mode: "trigram" },
    });
  });

  it("keeps a string parameter a string even when it looks like a number", () => {
    const result = parseTuneParams("mode=12", frozen);
    expect(result.ok ? result.value.mode : null).toBe("12");
  });

  it("refuses a key that is not a frozen parameter", () => {
    expect(parseTuneParams("recencyWieght=0.3", frozen)).toEqual({
      ok: false,
      error: { kind: "unknown", key: "recencyWieght" },
    });
  });

  it("does not take inherited object keys for frozen parameters", () => {
    expect(parseTuneParams("constructor=1", frozen)).toEqual({
      ok: false,
      error: { kind: "unknown", key: "constructor" },
    });
  });

  it("refuses a value of the wrong type", () => {
    expect(parseTuneParams("budget=lots", frozen)).toEqual({
      ok: false,
      error: { kind: "wrong-type", key: "budget", expected: "number" },
    });
    expect(parseTuneParams("trigram=1", frozen).ok).toBe(false);
  });

  it("refuses malformed entries", () => {
    for (const text of ["budget", "budget=", "=1", "9lives=1", "budget=1,"]) {
      expect(parseTuneParams(text, frozen).ok ? null : "refused").toBe("refused");
    }
  });

  it("refuses a key set twice", () => {
    expect(parseTuneParams("budget=1,budget=2", frozen)).toEqual({
      ok: false,
      error: { kind: "duplicate", key: "budget" },
    });
  });

  it("infers types when nothing is frozen yet", () => {
    expect(parseTuneParams("a=1,b=-2.5,c=true,d=x1", null)).toEqual({
      ok: true,
      value: { a: 1, b: -2.5, c: true, d: "x1" },
    });
  });

  it("never turns a digit run too long for a number into Infinity", () => {
    const huge = "9".repeat(400);
    expect(parseTuneParams(`budget=${huge}`, frozen)).toEqual({
      ok: false,
      error: { kind: "wrong-type", key: "budget", expected: "number" },
    });
    const inferred = parseTuneParams(`a=${huge}`, null);
    expect(inferred.ok ? inferred.value.a : null).toBe(huge);
  });

  it("reads a 100000-character entry in linear time", () => {
    const started = performance.now();
    parseTuneParams(`a${"b".repeat(100_000)}!=1`, null);
    parseTuneParams(`a=${"1".repeat(100_000)}.x`, null);
    parseTuneParams(`a=-${"1".repeat(50_000)}.${"2".repeat(50_000)}z`, null);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});
