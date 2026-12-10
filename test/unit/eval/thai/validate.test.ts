// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { createEvalTokenizer } from "../../../../eval/tokenize.js";
import { createThaiLock, thaiConfig, type ThaiLock } from "../../../../eval/thai/lock.js";
import { parseThaiSet, type ThaiSet } from "../../../../eval/thai/schema.js";
import { validateThaiSet } from "../../../../eval/thai/validate.js";
import { exampleSet, placeholderSet, setBytes, type RawSet } from "./fixture.js";

const NOW = new Date("2026-11-26T09:00:00.000Z");
const config = thaiConfig(createEvalTokenizer(null));

function parsed(set: RawSet): ThaiSet {
  const result = parseThaiSet(setBytes(set));
  if (!result.ok) throw new Error("fixture must parse");
  return result.value;
}

function lockOf(set: ThaiSet): ThaiLock {
  return createThaiLock({ setFileName: "thai-set.json", items: set.items, config, createdAt: NOW });
}

describe("thai set validation", () => {
  it("rejects a set with fewer than 100 items", () => {
    const set = parsed({ ...exampleSet(), example: false });
    expect(validateThaiSet(set, null)).toEqual([{ kind: "too-few-items", count: 3, min: 100 }]);
  });

  it("rejects a set marked as an example, whatever its size", () => {
    const set = parsed({ ...placeholderSet(), example: true });
    expect(validateThaiSet(set, null)).toEqual([{ kind: "example-set" }]);
  });

  it("accepts 100 items with both splits non-empty and unique ids", () => {
    expect(validateThaiSet(parsed(placeholderSet(50, 50)), null)).toEqual([]);
  });

  it("rejects a set whose test split is empty", () => {
    expect(validateThaiSet(parsed(placeholderSet(100, 0)), null)).toEqual([
      { kind: "empty-split", split: "test" },
    ]);
  });

  it("rejects a set whose tune split is empty", () => {
    expect(validateThaiSet(parsed(placeholderSet(0, 100)), null)).toEqual([
      { kind: "empty-split", split: "tune" },
    ]);
  });

  it("rejects an item id used twice, once per id", () => {
    const raw = placeholderSet();
    const [first, second, third] = raw.items;
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error("fixture has items");
    }
    second.id = first.id;
    third.id = first.id;
    expect(validateThaiSet(parsed(raw), null)).toEqual([
      { kind: "duplicate-id", id: "placeholder-000" },
    ]);
  });

  it("lists every problem of the example set at once", () => {
    expect(validateThaiSet(parsed(exampleSet()), null).map((issue) => issue.kind)).toEqual([
      "example-set",
      "too-few-items",
    ]);
  });

  it("accepts a set whose test split matches the lock", () => {
    const set = parsed(placeholderSet());
    expect(validateThaiSet(set, lockOf(set))).toEqual([]);
  });

  it("rejects a set whose test split no longer matches the lock", () => {
    const set = parsed(placeholderSet());
    const lock = lockOf(set);
    const raw = placeholderSet();
    const testItem = raw.items.at(-1);
    if (testItem === undefined) throw new Error("fixture has items");
    testItem.question = "placeholder question changed after the lock";
    const issues = validateThaiSet(parsed(raw), lock);
    expect(issues.map((issue) => issue.kind)).toEqual(["test-split-mismatch"]);
  });
});
