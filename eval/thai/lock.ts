// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Thai split lock (docs/eval/thai.md).
// It pins the test split by hash and the frozen eval config, thresholds
// included (top-5 hit rate at least 80%, at least 10 points over the
// baseline), as soon as the set is written. Lomet's parameters are not in
// it: they are tuned on the tune split after this lock and frozen later in
// the params lock (params-lock.ts). It holds hashes and counts only, never
// set text, and is never replaced (run.ts).

import { gate1Baselines, RECALL_KS, type BaselinesConfig } from "../config.js";
import { canonicalJson, configSha256 } from "../lock.js";
import { sha256Hex } from "../longmemeval/load.js";
import { err, ok, type Result } from "../result.js";
import type { Tokenizer } from "../tokenize.js";
import { ADAPTER_DEFINITION } from "./as-question.js";
import type { ThaiItem } from "./schema.js";

export const DEFAULT_THAI_LOCK_PATH = "eval/locks/thai.lock.json";

/** The size the set must reach before it can be locked or run. */
export const MIN_ITEMS = 100;
export const HIT_K = RECALL_KS[0];

export interface GateThresholds {
  readonly top5HitRatePercent: number;
  readonly marginPoints: number;
}

/**
 * Locked before the first run: a top-5 hit rate of at least
 * 80% and at least 10 points over the baseline. Whole numbers, so the gate
 * compares hit counts and needs no float compare.
 */
export const THRESHOLDS: GateThresholds = { top5HitRatePercent: 80, marginPoints: 10 };

export interface ThaiFrozenConfig {
  readonly configVersion: 1;
  readonly set: "lomet-thai";
  readonly metric: "top5-hit";
  readonly metricDefinition: string;
  readonly hitK: number;
  readonly minItems: number;
  readonly thresholds: GateThresholds;
  readonly testSplitHash: string;
  readonly tokenizer: string;
  readonly adapter: string;
  readonly baseline: BaselinesConfig["plainFiles"];
}

const TEST_SPLIT_HASH_VERSION = 1;

export function thaiConfig(tokenizer: Tokenizer): ThaiFrozenConfig {
  return {
    configVersion: 1,
    set: "lomet-thai",
    metric: "top5-hit",
    metricDefinition: `an item is a hit when every expected memory is in the top ${String(HIT_K)}`,
    hitK: HIT_K,
    minItems: MIN_ITEMS,
    thresholds: { ...THRESHOLDS },
    testSplitHash: `v${String(TEST_SPLIT_HASH_VERSION)}: test items in id order; id, memories (id, text, date, source), question, expected_ids, category; author left out`,
    tokenizer: tokenizer.id,
    adapter: ADAPTER_DEFINITION,
    baseline: gate1Baselines().plainFiles,
  };
}

export interface ThaiLock {
  readonly lockVersion: 1;
  readonly name: "thai";
  readonly createdAt: string;
  readonly set: {
    readonly fileName: string;
    readonly testItems: number;
    readonly testSplitSha256: string;
  };
  readonly config: Readonly<Record<string, unknown>>;
  readonly configSha256: string;
}

export type LockFileError =
  | { readonly kind: "not-json"; readonly cause: unknown }
  | { readonly kind: "invalid"; readonly reason: string };

export type ThaiLockMismatch =
  | { readonly kind: "test-split-mismatch"; readonly expected: string; readonly actual: string }
  | { readonly kind: "config-mismatch"; readonly expected: string; readonly actual: string };

// What the test split hash covers, built field by field with the file's
// field names, so renaming a TypeScript field can never change a digest.
// The author is left out: fixing a name must not break the lock.
function hashedItem(item: ThaiItem): Readonly<Record<string, unknown>> {
  return {
    id: item.id,
    memories: item.memories.map((memory) => ({
      id: memory.id,
      text: memory.text,
      date: memory.date,
      source: memory.source,
    })),
    question: item.question,
    expected_ids: [...item.expectedIds],
    category: item.category,
  };
}

/**
 * The hash of the test split's content. File formatting, item order, authors
 * and the tune split do not change it; any other change to a test item does.
 */
export function testSplitSha256(items: readonly ThaiItem[]): string {
  const testItems = items
    .filter((item) => item.split === "test")
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .map(hashedItem);
  return sha256Hex(canonicalJson({ hashVersion: TEST_SPLIT_HASH_VERSION, items: testItems }));
}

export interface ThaiLockInput {
  readonly setFileName: string;
  readonly items: readonly ThaiItem[];
  readonly config: ThaiFrozenConfig;
  readonly createdAt: Date;
}

export function createThaiLock(input: ThaiLockInput): ThaiLock {
  return {
    lockVersion: 1,
    name: "thai",
    createdAt: input.createdAt.toISOString(),
    set: {
      fileName: input.setFileName,
      testItems: input.items.filter((item) => item.split === "test").length,
      testSplitSha256: testSplitSha256(input.items),
    },
    config: { ...input.config },
    configSha256: configSha256(input.config),
  };
}

export function serializeLock(lock: object): string {
  return `${JSON.stringify(lock, null, 2)}\n`;
}

/** True when both locks pin the same test split and config (the time may differ). */
export function sameThaiLockTarget(left: ThaiLock, right: ThaiLock): boolean {
  return (
    left.set.testSplitSha256 === right.set.testSplitSha256 &&
    left.configSha256 === right.configSha256
  );
}

export function checkTestSplit(
  lock: ThaiLock,
  items: readonly ThaiItem[],
): Result<null, ThaiLockMismatch> {
  const actual = testSplitSha256(items);
  return lock.set.testSplitSha256 === actual
    ? ok(null)
    : err({ kind: "test-split-mismatch", expected: lock.set.testSplitSha256, actual });
}

export function checkThaiConfig(
  lock: ThaiLock,
  config: ThaiFrozenConfig,
): Result<null, ThaiLockMismatch> {
  const actual = configSha256(config);
  return lock.configSha256 === actual
    ? ok(null)
    : err({ kind: "config-mismatch", expected: lock.configSha256, actual });
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

export function isSha256(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX.test(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function invalidLock(reason: string): { readonly ok: false; readonly error: LockFileError } {
  return err({ kind: "invalid", reason });
}

/** JSON.parse as a value: a lock file that is not JSON is an expected failure. */
export function parseLockJson(text: string): Result<unknown, LockFileError> {
  try {
    return ok(JSON.parse(text));
  } catch (cause) {
    return err({ kind: "not-json", cause });
  }
}

/** Parses and checks a Thai split lock, including that its config still matches its hash. */
export function parseThaiLock(text: string): Result<ThaiLock, LockFileError> {
  const json = parseLockJson(text);
  if (!json.ok) return json;
  const parsed = json.value;
  if (!isRecord(parsed)) return invalidLock("the lock must be an object");
  if (parsed.lockVersion !== 1) return invalidLock("lockVersion must be 1");
  if (parsed.name !== "thai") return invalidLock('name must be "thai"');
  if (typeof parsed.createdAt !== "string") return invalidLock("createdAt must be a string");
  const set = parsed.set;
  if (!isRecord(set)) return invalidLock("set must be an object");
  if (typeof set.fileName !== "string") return invalidLock("set.fileName must be a string");
  if (!isCount(set.testItems)) return invalidLock("set.testItems must be a count");
  if (!isSha256(set.testSplitSha256)) {
    return invalidLock("set.testSplitSha256 must be a sha256 hex digest");
  }
  const config = parsed.config;
  if (!isRecord(config)) return invalidLock("config must be an object");
  if (!isSha256(parsed.configSha256)) {
    return invalidLock("configSha256 must be a sha256 hex digest");
  }
  if (configSha256(config) !== parsed.configSha256) {
    return invalidLock("configSha256 does not match config; the lock was edited");
  }
  return ok({
    lockVersion: 1,
    name: "thai",
    createdAt: parsed.createdAt,
    set: {
      fileName: set.fileName,
      testItems: set.testItems,
      testSplitSha256: set.testSplitSha256,
    },
    config,
    configSha256: parsed.configSha256,
  });
}
