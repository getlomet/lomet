// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { gate1Config } from "../../../eval/config.js";
import {
  canonicalJson,
  checkBundle,
  checkConfig,
  checkDataset,
  configSha256,
  createLock,
  parseLock,
  sameLockTarget,
  serializeLock,
  type Gate1Lock,
  type HarnessBuild,
} from "../../../eval/lock.js";
import { parseDataset, sha256Hex } from "../../../eval/longmemeval/load.js";
import { lometFrozenConfig } from "../../../eval/lomet/adapter.js";
import { createEvalTokenizer } from "../../../eval/tokenize.js";
import { icuSegmenter } from "../search/test-segmenter.js";
import { CANARY, datasetBytes } from "./fixture.js";

const NOW = new Date("2026-11-26T09:00:00.000Z");
const LOMET = lometFrozenConfig(icuSegmenter);
const config = gate1Config(createEvalTokenizer(null), LOMET);
const BUNDLE_SHA = sha256Hex("the built harness");
const ESBUILD = "0.28.2";
const HARNESS: HarnessBuild = { bundleSha256: BUNDLE_SHA, esbuildVersion: ESBUILD };

function lock(bytes: Buffer = datasetBytes(), harness: HarnessBuild = HARNESS): Gate1Lock {
  const questions = parseDataset(bytes);
  if (!questions.ok) throw new Error("fixture must parse");
  return createLock({
    datasetFileName: "longmemeval_s_cleaned.json",
    dataset: { bytes, sha256: sha256Hex(bytes) },
    questions: questions.value,
    config,
    harness,
    createdAt: NOW,
  });
}

function reasonOf(text: string): string {
  const result = parseLock(text);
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
  const raw = record(JSON.parse(serializeLock(lock())));
  raw.config = record(raw.config);
  raw.dataset = record(raw.dataset);
  change(raw);
  return JSON.stringify(raw);
}

describe("gate1 lock", () => {
  it("records the dataset hash, counts and the frozen config", () => {
    const created = lock();
    expect(created.dataset).toEqual({
      fileName: "longmemeval_s_cleaned.json",
      bytes: datasetBytes().length,
      sha256: sha256Hex(datasetBytes()),
      questions: 3,
      abstentionQuestions: 1,
    });
    expect(created.createdAt).toBe("2026-11-26T09:00:00.000Z");
    expect(created.configSha256).toBe(configSha256(config));
  });

  it("holds no dataset text", () => {
    expect(serializeLock(lock())).not.toContain(CANARY);
    expect(serializeLock(lock())).not.toContain("bike");
  });

  it("hashes config the same whatever the key order", () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe('{"a":[{"c":3,"d":2}],"b":1}');
    expect(configSha256({ b: 1, a: 2 })).toBe(configSha256({ a: 2, b: 1 }));
  });

  it("round-trips through its file form", () => {
    const parsed = parseLock(serializeLock(lock()));
    expect(parsed.ok && parsed.value).toEqual(lock());
  });

  it("refuses a dataset whose hash does not match the lock", () => {
    const other = sha256Hex("other bytes");
    expect(checkDataset(lock(), other)).toEqual({
      ok: false,
      error: { kind: "dataset-mismatch", expected: sha256Hex(datasetBytes()), actual: other },
    });
    expect(checkDataset(lock(), sha256Hex(datasetBytes())).ok).toBe(true);
  });

  it("refuses a config that differs from the frozen one", () => {
    const other = gate1Config(
      createEvalTokenizer(() => []),
      LOMET,
    );
    const result = checkConfig(lock(), other);
    expect(!result.ok && result.error.kind).toBe("config-mismatch");
    expect(checkConfig(lock(), config).ok).toBe(true);
  });

  it("treats locks of the same dataset and config as the same target", () => {
    const later = { ...lock(), createdAt: "2027-01-01T00:00:00.000Z" };
    expect(sameLockTarget(lock(), later)).toBe(true);
    expect(sameLockTarget(lock(), lock(Buffer.from("[]")))).toBe(false);
  });

  it("records the sha256 of the built harness bundle and the esbuild that built it", () => {
    expect(lock().harness).toEqual({ bundleSha256: BUNDLE_SHA, esbuildVersion: ESBUILD });
  });

  it("refuses a harness bundle whose hash does not match the lock", () => {
    const other = sha256Hex("an edited harness");
    expect(checkBundle(lock(), { bundleSha256: other, esbuildVersion: "0.29.0" })).toEqual({
      ok: false,
      error: {
        kind: "bundle-mismatch",
        expected: BUNDLE_SHA,
        actual: other,
        expectedEsbuild: ESBUILD,
        actualEsbuild: "0.29.0",
      },
    });
    expect(checkBundle(lock(), HARNESS).ok).toBe(true);
  });

  it("accepts a matching bundle hash whatever esbuild version is reported", () => {
    const harness = { bundleSha256: BUNDLE_SHA, esbuildVersion: "0.29.0" };
    expect(checkBundle(lock(), harness).ok).toBe(true);
  });

  it("treats a lock made with another harness bundle as a different target", () => {
    const otherBundle = { ...HARNESS, bundleSha256: sha256Hex("other harness") };
    expect(sameLockTarget(lock(), lock(datasetBytes(), otherBundle))).toBe(false);
  });

  it("treats a lock made with another esbuild version as a different target", () => {
    const otherEsbuild = { ...HARNESS, esbuildVersion: "0.29.0" };
    expect(sameLockTarget(lock(), lock(datasetBytes(), otherEsbuild))).toBe(false);
  });

  it("rejects a lock without a valid harness bundle hash", () => {
    expect(reasonOf(edited((raw) => delete raw.harness))).toBe("harness must be an object");
    expect(
      reasonOf(edited((raw) => (raw.harness = { bundleSha256: "abc", esbuildVersion: ESBUILD }))),
    ).toBe("harness.bundleSha256 must be a sha256 hex digest");
  });

  it("rejects a lock without a valid esbuild version", () => {
    const withVersion = (esbuildVersion: unknown): string =>
      reasonOf(edited((raw) => (raw.harness = { bundleSha256: BUNDLE_SHA, esbuildVersion })));
    const reason = "harness.esbuildVersion must be a version such as 0.28.2";
    expect(withVersion(undefined)).toBe(reason);
    expect(withVersion("")).toBe(reason);
    expect(withVersion("0.28.2\u001b[31m")).toBe(reason);
    expect(withVersion("1".repeat(65))).toBe(reason);
  });

  it("accepts a prerelease esbuild version", () => {
    const text = edited(
      (raw) => (raw.harness = { bundleSha256: BUNDLE_SHA, esbuildVersion: "1.0.0-rc.1+build.5" }),
    );
    expect(parseLock(text).ok).toBe(true);
  });

  it("rejects a lock whose config was edited after locking", () => {
    const text = edited((raw) => {
      raw.config = { ...record(raw.config), ndcgK: 20 };
    });
    expect(reasonOf(text)).toBe("configSha256 does not match config; the lock was edited");
  });

  it("rejects a lock that is not JSON or not an object", () => {
    expect(reasonOf("{")).toBe("not-json");
    expect(reasonOf("[]")).toBe("the lock must be an object");
  });

  it("rejects a lock with a wrong field", () => {
    const cases: [(raw: Record<string, unknown>) => void, string][] = [
      [(raw) => (raw.lockVersion = 2), "lockVersion must be 1"],
      [(raw) => (raw.name = "gate2"), 'name must be "gate1"'],
      [(raw) => (raw.createdAt = 0), "createdAt must be a string"],
      [(raw) => (raw.dataset = null), "dataset must be an object"],
      [(raw) => (raw.config = []), "config must be an object"],
      [(raw) => (raw.configSha256 = "ABC"), "configSha256 must be a sha256 hex digest"],
      [(raw) => (raw.configSha256 = "z".repeat(64)), "configSha256 must be a sha256 hex digest"],
    ];
    for (const [change, reason] of cases) expect(reasonOf(edited(change))).toBe(reason);
  });

  it("rejects a lock with a wrong dataset field", () => {
    const dataset = (change: (value: Record<string, unknown>) => void): string =>
      edited((raw) => {
        const value = record(raw.dataset);
        change(value);
        raw.dataset = value;
      });
    expect(reasonOf(dataset((value) => (value.fileName = 1)))).toBe(
      "dataset.fileName must be a string",
    );
    expect(reasonOf(dataset((value) => (value.sha256 = "")))).toBe(
      "dataset.sha256 must be a sha256 hex digest",
    );
    expect(reasonOf(dataset((value) => (value.bytes = -1)))).toBe(
      "dataset.bytes and dataset.questions must be counts",
    );
    expect(reasonOf(dataset((value) => (value.abstentionQuestions = 1.5)))).toBe(
      "dataset.abstentionQuestions must be a count",
    );
  });
});
