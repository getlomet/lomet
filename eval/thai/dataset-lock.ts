// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Thai dataset pin, eval/locks/thai-dataset.lock.json. It holds the
// sha256 of every questions-* and corpus-* file, the combined digest and
// counts: never any dataset text. `run` refuses unless the files on disk
// match it byte for byte.
//
// While the set is being written or reviewed the pin is provisional and
// `pin` may replace it, so the history of the set is in git. `pin --final`
// (only at MIN_FINAL_QUESTIONS or more) makes it final, and a final pin is
// never replaced: results on the full set are only comparable on one set.

import { canonicalJson } from "../lock.js";
import { sha256Hex } from "../longmemeval/load.js";
import { err, ok, type Result } from "../result.js";
import { ABSENT, type DatasetFile, type ThaiDataset } from "./dataset.js";

export const THAI_DATASET_LOCK_PATH = "eval/locks/thai-dataset.lock.json";

/** The hit rule, pinned so a lock and a run agree on what a hit is. */
export const DATASET_SCORING = {
  metric: "all-required-recall@5",
  k: 5,
  definition:
    "a question is a hit only when every required fact is in the system's top 5; absent questions are scored apart (the system returns nothing)",
} as const;

export interface ThaiDatasetLock {
  readonly lockVersion: 1;
  readonly name: "thai-dataset";
  readonly createdAt: string;
  readonly final: boolean;
  readonly datasetSha256: string;
  readonly files: readonly DatasetFile[];
  readonly counts: {
    readonly questions: number;
    readonly scoredQuestions: number;
    readonly absentQuestions: number;
    readonly facts: number;
  };
  readonly scoring: typeof DATASET_SCORING;
  /** sha256 of the canonical JSON of everything above but createdAt and this field. */
  readonly lockSha256: string;
}

function body(lock: Omit<ThaiDatasetLock, "createdAt" | "lockSha256">): string {
  return canonicalJson({
    lockVersion: lock.lockVersion,
    name: lock.name,
    final: lock.final,
    datasetSha256: lock.datasetSha256,
    files: lock.files,
    counts: lock.counts,
    scoring: lock.scoring,
  });
}

export function createDatasetLock(
  dataset: ThaiDataset,
  createdAt: Date,
  final: boolean,
): ThaiDatasetLock {
  const absent = dataset.questions.filter((question) => question.category === ABSENT).length;
  const unsigned = {
    lockVersion: 1 as const,
    name: "thai-dataset" as const,
    final,
    datasetSha256: dataset.datasetSha256,
    files: dataset.files.map((file) => ({ ...file })),
    counts: {
      questions: dataset.questions.length,
      scoredQuestions: dataset.questions.length - absent,
      absentQuestions: absent,
      facts: dataset.facts.length,
    },
    scoring: DATASET_SCORING,
  };
  return { ...unsigned, createdAt: createdAt.toISOString(), lockSha256: sha256Hex(body(unsigned)) };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SHA256_HEX = /^[0-9a-f]{64}$/;
const isSha = (value: unknown): value is string =>
  typeof value === "string" && SHA256_HEX.test(value);
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function parseLockFile(value: unknown): DatasetFile | null {
  if (!isRecord(value)) return null;
  const { name, sha256, lines } = value;
  if (typeof name !== "string" || !isSha(sha256) || !isCount(lines)) return null;
  return { name, sha256, lines };
}

/** Every entry of a pin's files list, or null when any entry is not one. */
function parseLockFiles(value: unknown): readonly DatasetFile[] | null {
  if (!Array.isArray(value)) return null;
  const files: DatasetFile[] = [];
  for (const entry of value) {
    const file = parseLockFile(entry);
    if (file === null) return null;
    files.push(file);
  }
  return files;
}

/** Parses a pin and checks that it was not edited by hand. */
export function parseDatasetLock(text: string): Result<ThaiDatasetLock, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return err("it is not valid JSON");
  }
  if (!isRecord(parsed)) return err("it must be an object");
  if (parsed.lockVersion !== 1 || parsed.name !== "thai-dataset") {
    return err('lockVersion must be 1 and name "thai-dataset"');
  }
  if (typeof parsed.createdAt !== "string" || typeof parsed.final !== "boolean") {
    return err("createdAt must be a string and final a boolean");
  }
  if (!isSha(parsed.datasetSha256) || !isSha(parsed.lockSha256)) {
    return err("datasetSha256 and lockSha256 must be sha256 hex digests");
  }
  const files = parseLockFiles(parsed.files);
  if (files === null) return err("files must list name, sha256 and lines");
  const counts = parsed.counts;
  if (
    !isRecord(counts) ||
    !isCount(counts.questions) ||
    !isCount(counts.scoredQuestions) ||
    !isCount(counts.absentQuestions) ||
    !isCount(counts.facts)
  ) {
    return err("counts must hold questions, scoredQuestions, absentQuestions and facts");
  }
  if (canonicalJson(parsed.scoring) !== canonicalJson(DATASET_SCORING)) {
    return err("scoring does not match this checkout's hit rule");
  }
  const lock: ThaiDatasetLock = {
    lockVersion: 1,
    name: "thai-dataset",
    createdAt: parsed.createdAt,
    final: parsed.final,
    datasetSha256: parsed.datasetSha256,
    files,
    counts: {
      questions: counts.questions,
      scoredQuestions: counts.scoredQuestions,
      absentQuestions: counts.absentQuestions,
      facts: counts.facts,
    },
    scoring: DATASET_SCORING,
    lockSha256: parsed.lockSha256,
  };
  if (sha256Hex(body(lock)) !== lock.lockSha256)
    return err("lockSha256 does not match; the lock was edited");
  return ok(lock);
}

export interface DatasetMismatch {
  readonly expected: string;
  readonly actual: string;
  /** Files added, removed or changed since the pin. */
  readonly files: readonly string[];
}

/** Null when the dataset on disk is exactly the pinned one. */
export function checkDataset(lock: ThaiDatasetLock, dataset: ThaiDataset): DatasetMismatch | null {
  if (lock.datasetSha256 === dataset.datasetSha256) return null;
  const pinned = new Map(lock.files.map((file) => [file.name, file.sha256]));
  const onDisk = new Map(dataset.files.map((file) => [file.name, file.sha256]));
  const names = new Set([...pinned.keys(), ...onDisk.keys()]);
  const changed = [...names].filter((name) => pinned.get(name) !== onDisk.get(name)).sort();
  return { expected: lock.datasetSha256, actual: dataset.datasetSha256, files: changed };
}
