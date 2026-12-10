// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../../support/time-budget.js";
import { configSha256 } from "../../../../eval/lock.js";
import { createEvalTokenizer } from "../../../../eval/tokenize.js";
import {
  checkTestSplit,
  checkThaiConfig,
  createThaiLock,
  isSha256,
  parseThaiLock,
  sameThaiLockTarget,
  serializeLock,
  testSplitSha256,
  thaiConfig,
  type ThaiLock,
} from "../../../../eval/thai/lock.js";
import { parseThaiSet, type ThaiItem } from "../../../../eval/thai/schema.js";
import { CANARY, exampleSet, setBytes, type RawItem, type RawSet } from "./fixture.js";

const NOW = new Date("2026-11-26T09:00:00.000Z");
const tokenizer = createEvalTokenizer(null);
const config = thaiConfig(tokenizer);

// Pinned: a change here means every committed Thai lock stops matching, and
// a lock is never replaced. Bump TEST_SPLIT_HASH_VERSION on purpose instead.
const EXAMPLE_TEST_SPLIT_SHA256 =
  "3bc01e0926818263c1f28aed9a0d8b8c110a1c3ae8c7d33cc5695e4fe97a9b05";

function itemsOf(set: RawSet): readonly ThaiItem[] {
  const result = parseThaiSet(setBytes(set));
  if (!result.ok) throw new Error("fixture must parse");
  return result.value.items;
}

function lockOf(set: RawSet = exampleSet()): ThaiLock {
  return createThaiLock({
    setFileName: "thai-set.json",
    items: itemsOf(set),
    config,
    createdAt: NOW,
  });
}

function withTestItem(change: (item: RawItem) => void): RawSet {
  const set = exampleSet();
  const testItem = set.items[2];
  if (testItem === undefined) throw new Error("fixture has a test item");
  change(testItem);
  return set;
}

function changedTestItem(): RawSet {
  return withTestItem((item) => {
    item.expected_ids = ["m-editor"];
  });
}

function reasonOf(text: string): string {
  const result = parseThaiLock(text);
  if (result.ok) throw new Error("expected an invalid lock");
  return result.error.kind === "invalid" ? result.error.reason : result.error.kind;
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return Object.fromEntries(Object.entries(value));
}

// Parses the serialized lock, changes it, and serializes it again.
function edited(change: (raw: Record<string, unknown>) => void): string {
  const raw = record(JSON.parse(serializeLock(lockOf())));
  raw.config = record(raw.config);
  raw.set = record(raw.set);
  change(raw);
  return JSON.stringify(raw);
}

describe("thai split lock", () => {
  it("refuses the test split when its hash does not match the lock", () => {
    const check = checkTestSplit(lockOf(), itemsOf(changedTestItem()));
    expect(check).toEqual({
      ok: false,
      error: {
        kind: "test-split-mismatch",
        expected: testSplitSha256(itemsOf(exampleSet())),
        actual: testSplitSha256(itemsOf(changedTestItem())),
      },
    });
  });

  it("accepts the test split it was made from", () => {
    expect(checkTestSplit(lockOf(), itemsOf(exampleSet())).ok).toBe(true);
  });

  it("hashes the example test split to a pinned digest", () => {
    expect(testSplitSha256(itemsOf(exampleSet()))).toBe(EXAMPLE_TEST_SPLIT_SHA256);
  });

  it("keeps the test split hash when only the tune split changes", () => {
    const set = exampleSet();
    const tuneItem = set.items[0];
    if (tuneItem === undefined) throw new Error("fixture has a tune item");
    tuneItem.question = "a different tune question";
    expect(checkTestSplit(lockOf(), itemsOf(set)).ok).toBe(true);
  });

  it("keeps the test split hash when items are reordered", () => {
    const set = exampleSet();
    set.items.reverse();
    expect(testSplitSha256(itemsOf(set))).toBe(testSplitSha256(itemsOf(exampleSet())));
  });

  it("keeps the test split hash when only an author changes", () => {
    const set = withTestItem((item) => {
      item.author = "someone else";
    });
    expect(checkTestSplit(lockOf(), itemsOf(set)).ok).toBe(true);
  });

  it("changes the test split hash when a memory source or category changes", () => {
    const source = withTestItem((item) => {
      const [first] = item.memories;
      if (first !== undefined) first.source = "ai_inferred";
    });
    const category = withTestItem((item) => {
      item.category = "other";
    });
    expect(checkTestSplit(lockOf(), itemsOf(source)).ok).toBe(false);
    expect(checkTestSplit(lockOf(), itemsOf(category)).ok).toBe(false);
  });

  it("counts the test split and pins the thresholds of 80% and 10 points", () => {
    const lock = lockOf();
    expect(lock.set).toEqual({
      fileName: "thai-set.json",
      testItems: 1,
      testSplitSha256: testSplitSha256(itemsOf(exampleSet())),
    });
    expect(lock.config.thresholds).toEqual({ top5HitRatePercent: 80, marginPoints: 10 });
    expect(lock.config.minItems).toBe(100);
    expect(lock.createdAt).toBe("2026-11-26T09:00:00.000Z");
    expect(lock.configSha256).toBe(configSha256(config));
  });

  it("leaves Lomet's parameters out, so tuning can follow the lock", () => {
    expect(Object.keys(lockOf().config)).not.toContain("lomet");
  });

  it("holds no set text", () => {
    const text = serializeLock(lockOf());
    expect(text).not.toContain(CANARY);
    expect(text).not.toContain("vim");
    expect(text).not.toContain("ฉันใช้");
  });

  it("refuses a config made with a different tokenizer", () => {
    const check = checkThaiConfig(lockOf(), thaiConfig(createEvalTokenizer(() => [])));
    expect(check.ok ? null : check.error.kind).toBe("config-mismatch");
  });

  it("treats locks of the same test split and config as the same target", () => {
    const later = createThaiLock({
      setFileName: "renamed.json",
      items: itemsOf(exampleSet()),
      config,
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
    });
    expect(sameThaiLockTarget(lockOf(), later)).toBe(true);
    expect(sameThaiLockTarget(lockOf(), lockOf(changedTestItem()))).toBe(false);
  });

  it("reads back the lock it wrote", () => {
    expect(parseThaiLock(serializeLock(lockOf()))).toEqual({ ok: true, value: lockOf() });
  });

  it("refuses a lock whose config was edited after locking", () => {
    const text = edited((raw) => {
      raw.config = {
        ...record(raw.config),
        thresholds: { top5HitRatePercent: 50, marginPoints: 0 },
      };
    });
    expect(reasonOf(text)).toBe("configSha256 does not match config; the lock was edited");
  });

  it("refuses a lock with missing or wrong fields", () => {
    expect(reasonOf("[]")).toBe("the lock must be an object");
    expect(reasonOf("{ nope")).toBe("not-json");
    expect(reasonOf(edited((raw) => (raw.lockVersion = 2)))).toBe("lockVersion must be 1");
    expect(reasonOf(edited((raw) => (raw.name = "gate1")))).toBe('name must be "thai"');
    expect(reasonOf(edited((raw) => (raw.createdAt = 1)))).toBe("createdAt must be a string");
    expect(reasonOf(edited((raw) => (raw.set = null)))).toBe("set must be an object");
    expect(reasonOf(edited((raw) => (raw.config = [])))).toBe("config must be an object");
    expect(reasonOf(edited((raw) => (raw.configSha256 = "abc")))).toBe(
      "configSha256 must be a sha256 hex digest",
    );
  });

  it("refuses a lock whose set block is malformed", () => {
    const set = (change: (block: Record<string, unknown>) => void): string =>
      edited((raw) => {
        const block = record(raw.set);
        change(block);
        raw.set = block;
      });
    expect(reasonOf(set((block) => (block.fileName = 3)))).toBe("set.fileName must be a string");
    expect(reasonOf(set((block) => (block.testItems = -1)))).toBe("set.testItems must be a count");
    expect(reasonOf(set((block) => (block.testSplitSha256 = "A".repeat(64))))).toBe(
      "set.testSplitSha256 must be a sha256 hex digest",
    );
  });

  it("checks a 100000-character digest in linear time", () => {
    const started = performance.now();
    expect(isSha256("a".repeat(100_000))).toBe(false);
    expect(isSha256(`${"a".repeat(64)}${"g".repeat(100_000)}`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});
