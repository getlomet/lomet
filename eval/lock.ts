// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Gate 1 lock (docs/eval/gate1.md): the sha256 of the dataset
// file, the frozen config and the built harness bundle (dist/eval/), with the
// esbuild version that built it, kept in eval/locks/gate1.lock.json. It holds
// hashes, counts and that version only, never dataset text. A run refuses
// data, config or harness code that does not match it.

import type { FrozenConfig } from "./config.js";
import type { DatasetBytes, LmeQuestion } from "./longmemeval/load.js";
import { sha256Hex } from "./longmemeval/load.js";
import { err, ok, type Result } from "./result.js";

export const DEFAULT_LOCK_PATH = "eval/locks/gate1.lock.json";

export interface Gate1Lock {
  readonly lockVersion: 1;
  readonly name: "gate1";
  readonly createdAt: string;
  readonly dataset: {
    readonly fileName: string;
    readonly bytes: number;
    readonly sha256: string;
    readonly questions: number;
    readonly abstentionQuestions: number;
  };
  readonly config: Readonly<Record<string, unknown>>;
  readonly configSha256: string;
  readonly harness: {
    /** sha256 of the built dist/eval/ bundle (see eval/bundle.ts). */
    readonly bundleSha256: string;
    /**
     * The esbuild version that built the bundle. The bundle hash already
     * covers it; it is kept so a mismatch can name the likely cause.
     */
    readonly esbuildVersion: string;
  };
}

export type LockError =
  | { readonly kind: "not-json"; readonly cause: unknown }
  | { readonly kind: "invalid"; readonly reason: string };

export type LockMismatch =
  | { readonly kind: "dataset-mismatch"; readonly expected: string; readonly actual: string }
  | { readonly kind: "config-mismatch"; readonly expected: string; readonly actual: string }
  | BundleMismatch;

export interface BundleMismatch {
  readonly kind: "bundle-mismatch";
  readonly expected: string;
  readonly actual: string;
  readonly expectedEsbuild: string;
  readonly actualEsbuild: string;
}

/** The harness that is running: its bundle hash and the esbuild that built it. */
export interface HarnessBuild {
  readonly bundleSha256: string;
  readonly esbuildVersion: string;
}

/** JSON with object keys sorted at every level, so equal values hash equally. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

export function configSha256(config: unknown): string {
  return sha256Hex(canonicalJson(config));
}

export interface LockInput {
  readonly datasetFileName: string;
  readonly dataset: DatasetBytes;
  readonly questions: readonly LmeQuestion[];
  readonly config: FrozenConfig;
  readonly harness: HarnessBuild;
  readonly createdAt: Date;
}

export function createLock(input: LockInput): Gate1Lock {
  return {
    lockVersion: 1,
    name: "gate1",
    createdAt: input.createdAt.toISOString(),
    dataset: {
      fileName: input.datasetFileName,
      bytes: input.dataset.bytes.length,
      sha256: input.dataset.sha256,
      questions: input.questions.length,
      abstentionQuestions: input.questions.filter((question) => question.isAbstention).length,
    },
    config: { ...input.config },
    configSha256: configSha256(input.config),
    harness: {
      bundleSha256: input.harness.bundleSha256,
      esbuildVersion: input.harness.esbuildVersion,
    },
  };
}

export function serializeLock(lock: Gate1Lock): string {
  return `${JSON.stringify(lock, null, 2)}\n`;
}

/** True when both locks pin the same dataset, config and harness (the time may differ). */
export function sameLockTarget(left: Gate1Lock, right: Gate1Lock): boolean {
  return (
    left.dataset.sha256 === right.dataset.sha256 &&
    left.configSha256 === right.configSha256 &&
    left.harness.bundleSha256 === right.harness.bundleSha256 &&
    left.harness.esbuildVersion === right.harness.esbuildVersion
  );
}

export function checkDataset(lock: Gate1Lock, datasetSha256: string): Result<null, LockMismatch> {
  return lock.dataset.sha256 === datasetSha256
    ? ok(null)
    : err({ kind: "dataset-mismatch", expected: lock.dataset.sha256, actual: datasetSha256 });
}

export function checkConfig(lock: Gate1Lock, config: FrozenConfig): Result<null, LockMismatch> {
  const actual = configSha256(config);
  return lock.configSha256 === actual
    ? ok(null)
    : err({ kind: "config-mismatch", expected: lock.configSha256, actual });
}

/** The hash decides; the esbuild versions only explain a mismatch. */
export function checkBundle(lock: Gate1Lock, harness: HarnessBuild): Result<null, BundleMismatch> {
  return lock.harness.bundleSha256 === harness.bundleSha256
    ? ok(null)
    : err({
        kind: "bundle-mismatch",
        expected: lock.harness.bundleSha256,
        actual: harness.bundleSha256,
        expectedEsbuild: lock.harness.esbuildVersion,
        actualEsbuild: harness.esbuildVersion,
      });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SHA256_LENGTH = 64;

function isSha256(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== SHA256_LENGTH) return false;
  for (const char of value) {
    if (!"0123456789abcdef".includes(char)) return false;
  }
  return true;
}

const VERSION_MAX_LENGTH = 64;
const VERSION_CHARS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.+-";

// A semver string as npm reports it. The version is printed in messages, so
// anything else is refused rather than echoed.
function isVersion(value: unknown): value is string {
  if (typeof value !== "string" || value === "" || value.length > VERSION_MAX_LENGTH) return false;
  for (const char of value) {
    if (!VERSION_CHARS.includes(char)) return false;
  }
  return true;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function invalid(reason: string): { readonly ok: false; readonly error: LockError } {
  return err({ kind: "invalid", reason });
}

/** Parses and checks a lock file, including that its config still matches its config hash. */
export function parseLock(text: string): Result<Gate1Lock, LockError> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return err({ kind: "not-json", cause });
  }
  if (!isRecord(parsed)) return invalid("the lock must be an object");
  if (parsed.lockVersion !== 1) return invalid("lockVersion must be 1");
  if (parsed.name !== "gate1") return invalid('name must be "gate1"');
  if (typeof parsed.createdAt !== "string") return invalid("createdAt must be a string");
  const dataset = parsed.dataset;
  if (!isRecord(dataset)) return invalid("dataset must be an object");
  if (typeof dataset.fileName !== "string") return invalid("dataset.fileName must be a string");
  if (!isSha256(dataset.sha256)) return invalid("dataset.sha256 must be a sha256 hex digest");
  if (!isCount(dataset.bytes) || !isCount(dataset.questions)) {
    return invalid("dataset.bytes and dataset.questions must be counts");
  }
  if (!isCount(dataset.abstentionQuestions)) {
    return invalid("dataset.abstentionQuestions must be a count");
  }
  const config = parsed.config;
  if (!isRecord(config)) return invalid("config must be an object");
  if (!isSha256(parsed.configSha256)) return invalid("configSha256 must be a sha256 hex digest");
  if (configSha256(config) !== parsed.configSha256) {
    return invalid("configSha256 does not match config; the lock was edited");
  }
  const harness = parsed.harness;
  if (!isRecord(harness)) return invalid("harness must be an object");
  if (!isSha256(harness.bundleSha256)) {
    return invalid("harness.bundleSha256 must be a sha256 hex digest");
  }
  if (!isVersion(harness.esbuildVersion)) {
    return invalid("harness.esbuildVersion must be a version such as 0.28.2");
  }
  return ok({
    lockVersion: 1,
    name: "gate1",
    createdAt: parsed.createdAt,
    dataset: {
      fileName: dataset.fileName,
      bytes: dataset.bytes,
      sha256: dataset.sha256,
      questions: dataset.questions,
      abstentionQuestions: dataset.abstentionQuestions,
    },
    config,
    configSha256: parsed.configSha256,
    harness: { bundleSha256: harness.bundleSha256, esbuildVersion: harness.esbuildVersion },
  });
}
