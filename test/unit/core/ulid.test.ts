// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import { createUlidFactory, isUlid } from "../../../src/core/ulid.js";

const ENCODING = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function decodeTime(id: string): number {
  let ms = 0;
  for (const char of id.slice(0, 10)) ms = ms * 32 + ENCODING.indexOf(char);
  return ms;
}

function fixedBytes(value: number): (length: number) => Uint8Array {
  return (length) => new Uint8Array(length).fill(value);
}

function steppingClock(times: readonly number[]): () => number {
  let index = 0;
  return () => {
    const time = times[Math.min(index, times.length - 1)] ?? 0;
    index++;
    return time;
  };
}

describe("createUlidFactory", () => {
  it("generates monotonic ulids within one millisecond", () => {
    const next = createUlidFactory({ nowMs: () => 1_764_126_000_000, randomBytes: fixedBytes(7) });
    const ids = Array.from({ length: 1000 }, () => next());
    const sorted = [...ids].sort();
    expect(new Set(ids).size).toBe(1000);
    expect(ids).toEqual(sorted);
  });

  it("encodes the clock time in the first ten characters", () => {
    const next = createUlidFactory({ nowMs: () => 1_764_126_000_123, randomBytes: fixedBytes(0) });
    const id = next();
    expect(decodeTime(id)).toBe(1_764_126_000_123);
    expect(id).toBe("01KAZ1N0ZV0000000000000000");
  });

  it("increments the random part by one within the same millisecond", () => {
    const next = createUlidFactory({ nowMs: () => 0, randomBytes: fixedBytes(0) });
    expect(next()).toBe("00000000000000000000000000");
    expect(next()).toBe("00000000000000000000000001");
  });

  it("carries into the next digit when a random digit is at its maximum", () => {
    const bytes = new Uint8Array(10);
    bytes[9] = 0x1f;
    const next = createUlidFactory({ nowMs: () => 0, randomBytes: () => bytes });
    expect(next().slice(-2)).toBe("0Z");
    expect(next().slice(-2)).toBe("10");
  });

  it("draws fresh random bits when the clock moves forward", () => {
    let calls = 0;
    const next = createUlidFactory({
      nowMs: steppingClock([5, 6]),
      randomBytes: (length) => new Uint8Array(length).fill(calls++ === 0 ? 0 : 0xff),
    });
    expect(next().slice(10)).toBe("0000000000000000");
    expect(next().slice(10)).toBe("ZZZZZZZZZZZZZZZZ");
  });

  it("keeps order when the clock steps back", () => {
    const next = createUlidFactory({
      nowMs: steppingClock([2000, 1000]),
      randomBytes: fixedBytes(3),
    });
    const first = next();
    const second = next();
    expect(second > first).toBe(true);
    expect(decodeTime(second)).toBe(2000);
  });

  it("throws when the random part overflows within one millisecond", () => {
    const next = createUlidFactory({ nowMs: () => 0, randomBytes: fixedBytes(0xff) });
    expect(next()).toBe("0000000000ZZZZZZZZZZZZZZZZ");
    expect(() => next()).toThrow(RangeError);
  });

  it("throws on a clock value outside 48 bits", () => {
    for (const bad of [-1, 2 ** 48, 1.5, Number.NaN]) {
      const next = createUlidFactory({ nowMs: () => bad, randomBytes: fixedBytes(0) });
      expect(() => next()).toThrow(RangeError);
    }
  });

  it("throws when the random source gives the wrong number of bytes", () => {
    const next = createUlidFactory({ nowMs: () => 0, randomBytes: () => new Uint8Array(4) });
    expect(() => next()).toThrow(RangeError);
  });

  it("accepts the largest 48-bit time", () => {
    const next = createUlidFactory({ nowMs: () => 2 ** 48 - 1, randomBytes: fixedBytes(0) });
    expect(next().slice(0, 10)).toBe("7ZZZZZZZZZ");
  });
});

describe("isUlid", () => {
  it("accepts generated ids", () => {
    const next = createUlidFactory({ nowMs: () => 1_764_126_000_000, randomBytes: fixedBytes(9) });
    expect(isUlid(next())).toBe(true);
  });

  it("rejects wrong length, excluded letters, lower case and a first digit over 7", () => {
    expect(isUlid("0000000000000000000000000")).toBe(false);
    expect(isUlid("000000000000000000000000000")).toBe(false);
    expect(isUlid("0000000000000000000000000I")).toBe(false);
    expect(isUlid("0000000000000000000000000u")).toBe(false);
    expect(isUlid("80000000000000000000000000")).toBe(false);
  });

  it("checks a 100000-char input in under 250 ms", () => {
    const input = "0".repeat(100_000);
    const started = performance.now();
    expect(isUlid(input)).toBe(false);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});
