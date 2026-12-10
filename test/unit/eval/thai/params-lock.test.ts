// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { configSha256 } from "../../../../eval/lock.js";
import { createEvalTokenizer } from "../../../../eval/tokenize.js";
import {
  createThaiLock,
  serializeLock,
  thaiConfig,
  type ThaiLock,
} from "../../../../eval/thai/lock.js";
import {
  checkParamsLock,
  createParamsLock,
  parseParamsLock,
  sameParamsLockTarget,
} from "../../../../eval/thai/params-lock.js";
import { parseThaiSet } from "../../../../eval/thai/schema.js";
import { exampleSet, setBytes, type RawSet } from "./fixture.js";

const NOW = new Date("2026-11-26T09:00:00.000Z");
const PARAMS = { recencyWeight: 0.2, budget: 1200, trigram: true };

function splitLock(set: RawSet = exampleSet()): ThaiLock {
  const parsed = parseThaiSet(setBytes(set));
  if (!parsed.ok) throw new Error("fixture must parse");
  return createThaiLock({
    setFileName: "thai-set.json",
    items: parsed.value.items,
    config: thaiConfig(createEvalTokenizer(null)),
    createdAt: NOW,
  });
}

function otherSplitLock(): ThaiLock {
  const set = exampleSet();
  const testItem = set.items[2];
  if (testItem === undefined) throw new Error("fixture has a test item");
  testItem.question = "Which shell do I use?";
  return splitLock(set);
}

function reasonOf(text: string): string {
  const result = parseParamsLock(text);
  if (result.ok) throw new Error("expected an invalid lock");
  return result.error.kind === "invalid" ? result.error.reason : result.error.kind;
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return Object.fromEntries(Object.entries(value));
}

function edited(change: (raw: Record<string, unknown>) => void): string {
  const raw = record(JSON.parse(serializeLock(createParamsLock(splitLock(), PARAMS, NOW))));
  change(raw);
  return JSON.stringify(raw);
}

describe("thai params lock", () => {
  it("binds the frozen parameters to the split lock", () => {
    const lock = createParamsLock(splitLock(), PARAMS, NOW);
    expect(lock.splitLock).toEqual({
      testSplitSha256: splitLock().set.testSplitSha256,
      configSha256: splitLock().configSha256,
    });
    expect(lock.params).toEqual(PARAMS);
    expect(lock.paramsSha256).toBe(configSha256(PARAMS));
  });

  it("accepts the same parameters against the same split lock", () => {
    const lock = createParamsLock(splitLock(), PARAMS, NOW);
    expect(checkParamsLock(lock, splitLock(), { ...PARAMS }).ok).toBe(true);
  });

  it("refuses parameters that differ from the frozen ones", () => {
    const lock = createParamsLock(splitLock(), PARAMS, NOW);
    const check = checkParamsLock(lock, splitLock(), { ...PARAMS, budget: 900 });
    expect(check.ok ? null : check.error.kind).toBe("params-mismatch");
  });

  it("refuses a params lock frozen against another split lock", () => {
    const lock = createParamsLock(otherSplitLock(), PARAMS, NOW);
    expect(checkParamsLock(lock, splitLock(), PARAMS)).toEqual({
      ok: false,
      error: { kind: "split-lock-mismatch" },
    });
  });

  it("treats a later freeze of the same parameters as the same target", () => {
    const first = createParamsLock(splitLock(), PARAMS, NOW);
    const later = createParamsLock(splitLock(), PARAMS, new Date("2026-12-01T00:00:00.000Z"));
    expect(sameParamsLockTarget(first, later)).toBe(true);
    expect(sameParamsLockTarget(first, createParamsLock(splitLock(), { budget: 1 }, NOW))).toBe(
      false,
    );
    expect(sameParamsLockTarget(first, createParamsLock(otherSplitLock(), PARAMS, NOW))).toBe(
      false,
    );
  });

  it("reads back the lock it wrote", () => {
    const lock = createParamsLock(splitLock(), PARAMS, NOW);
    expect(parseParamsLock(serializeLock(lock))).toEqual({ ok: true, value: lock });
  });

  it("refuses a lock whose parameters were edited after freezing", () => {
    const text = edited((raw) => (raw.params = { ...PARAMS, budget: 1 }));
    expect(reasonOf(text)).toBe("paramsSha256 does not match params; the lock was edited");
  });

  it("refuses a lock with missing or wrong fields", () => {
    expect(reasonOf("{ nope")).toBe("not-json");
    expect(reasonOf("1")).toBe("the lock must be an object");
    expect(reasonOf(edited((raw) => (raw.lockVersion = 2)))).toBe("lockVersion must be 1");
    expect(reasonOf(edited((raw) => (raw.name = "thai")))).toBe('name must be "thai-params"');
    expect(reasonOf(edited((raw) => (raw.createdAt = null)))).toBe("createdAt must be a string");
    expect(reasonOf(edited((raw) => (raw.splitLock = { testSplitSha256: "x" })))).toBe(
      "splitLock must hold testSplitSha256 and configSha256 digests",
    );
    expect(reasonOf(edited((raw) => (raw.params = [])))).toBe("params must be an object");
    expect(reasonOf(edited((raw) => (raw.params = { budget: { nested: 1 } })))).toBe(
      "params.budget must be a string, number or boolean",
    );
    expect(reasonOf(edited((raw) => (raw.paramsSha256 = 7)))).toBe(
      "paramsSha256 must be a sha256 hex digest",
    );
  });

  it("keeps a __proto__ key as data instead of changing the prototype", () => {
    const protoParams: unknown = JSON.parse('{"__proto__": 1}');
    const text = edited((raw) => (raw.params = protoParams));
    expect(reasonOf(text)).toBe("paramsSha256 does not match params; the lock was edited");
  });
});
