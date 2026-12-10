// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `thai-set`: the Thai dataset commands (dataset.ts).
//
//   thai-set validate --data <dir>   check the files; no lock needed (for authors)
//   thai-set pin --data <dir> [--final]  write eval/locks/thai-dataset.lock.json
//   thai-set run --data <dir> [--out <results.json>]
//
// `pin` and `run` refuse unless git shows the Thai harness sources
// (COMMIT_PATHSPECS.thai) committed, and outside a git checkout.
// `run` refuses unless the pin exists and every file matches it. The data
// dir must be outside the repo or under the gitignored eval/data/. Results
// hold fact and question ids (no text) and follow the same --out rule.
// Nothing here touches `process`.

import { readFileSync } from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { stripControlCharacters } from "../../src/core/sanitize.js";
import { EXIT_OK, EXIT_REFUSED, EXIT_USAGE, isCommitted } from "../commands.js";
import type { GitStatus } from "../git.js";
import { isAllowedResultPath, writeTextFileAtomic } from "../io.js";
import {
  loadThaiDataset,
  MIN_FINAL_QUESTIONS,
  type DatasetIssue,
  type ThaiDataset,
} from "./dataset.js";
import {
  checkDataset,
  createDatasetLock,
  DATASET_SCORING,
  parseDatasetLock,
  THAI_DATASET_LOCK_PATH,
  type ThaiDatasetLock,
} from "./dataset-lock.js";
import {
  scoreSystem,
  summaryTable,
  type FactRetriever,
  type SystemScore,
} from "./dataset-score.js";

export interface ThaiSetEnvironment {
  readonly argv: readonly string[];
  readonly repoRoot: string;
  readonly invocationDir: string;
  readonly now: () => Date;
  /** Reads `git status --porcelain` (eval/git.ts); pin and run refuse unless the harness is committed. */
  readonly gitStatus: GitStatus;
  /** The systems to score, in report order; built only after the checks pass. */
  readonly systems: (dataset: ThaiDataset) => readonly FactRetriever[];
  /** Notes the systems gathered (for example Lomet's correct fallbacks). */
  readonly notes?: () => Readonly<Record<string, unknown>>;
  readonly writeStdout: (text: string) => void;
  readonly writeStderr: (text: string) => void;
}

export const THAI_SET_USAGE =
  "Usage: thai-set validate|pin|run --data <dir> [--final] [--out <results.json>]\n" +
  "validate checks the questions-*.jsonl and corpus-*.jsonl files. pin writes their hashes to " +
  `${THAI_DATASET_LOCK_PATH}. run scores Lomet, bm25 and plain-files on the pinned set.`;

const say = (write: (text: string) => void, message: string): void => {
  write(`${stripControlCharacters(message)}\n`);
};

function listIssues(env: ThaiSetEnvironment, issues: readonly DatasetIssue[]): void {
  say(env.writeStderr, `The Thai set has ${String(issues.length)} problem(s):`);
  for (const issue of issues) say(env.writeStderr, `  ${issue.at}: ${issue.reason}`);
}

function load(env: ThaiSetEnvironment, dataDir: string): ThaiDataset | null {
  const loaded = loadThaiDataset(dataDir);
  if (loaded.ok) return loaded.value;
  if (loaded.error.kind === "unreadable") {
    const code = loaded.error.code === null ? "" : ` (${loaded.error.code})`;
    say(env.writeStderr, `Could not read ${loaded.error.path}${code}.`);
  } else {
    listIssues(env, loaded.error.issues);
  }
  return null;
}

function readLock(env: ThaiSetEnvironment): { lock: ThaiDatasetLock | null; error: string | null } {
  const lockPath = path.join(env.repoRoot, THAI_DATASET_LOCK_PATH);
  let text: string;
  try {
    text = readFileSync(lockPath, "utf8");
  } catch (cause) {
    const code = (cause as { code?: unknown }).code;
    if (code === "ENOENT") return { lock: null, error: null };
    return { lock: null, error: `Could not read ${THAI_DATASET_LOCK_PATH}.` };
  }
  const parsed = parseDatasetLock(text);
  return parsed.ok
    ? { lock: parsed.value, error: null }
    : { lock: null, error: `${THAI_DATASET_LOCK_PATH} is not valid: ${parsed.error}.` };
}

function counts(dataset: ThaiDataset): string {
  const absent = dataset.questions.filter((question) => question.category === "absent").length;
  return `${String(dataset.questions.length)} questions (${String(absent)} absent), ${String(dataset.facts.length)} facts, ${String(dataset.files.length)} files`;
}

function runValidate(env: ThaiSetEnvironment, dataDir: string): number {
  const dataset = load(env, dataDir);
  if (dataset === null) return EXIT_REFUSED;
  say(env.writeStdout, `OK: ${counts(dataset)}. sha256 ${dataset.datasetSha256}.`);
  const missing = MIN_FINAL_QUESTIONS - dataset.questions.length;
  if (missing > 0)
    say(
      env.writeStdout,
      `${String(missing)} more question(s) before the set can be pinned as final.`,
    );
  const byAuthor = new Map<string, number>();
  for (const question of dataset.questions)
    byAuthor.set(question.author, (byAuthor.get(question.author) ?? 0) + 1);
  say(
    env.writeStdout,
    `Questions per author: ${[...byAuthor].map(([a, n]) => `${a} ${String(n)}`).join(", ")}.`,
  );
  const { lock } = readLock(env);
  if (lock !== null) {
    const mismatch = checkDataset(lock, dataset);
    say(
      env.writeStdout,
      mismatch === null
        ? "It matches the pin in the repo."
        : `It differs from the pin in the repo (${mismatch.files.join(", ")}); run pin before run.`,
    );
  }
  return EXIT_OK;
}

function runPin(env: ThaiSetEnvironment, dataDir: string, final: boolean): number {
  const dataset = load(env, dataDir);
  if (dataset === null) return EXIT_REFUSED;
  if (final && dataset.questions.length < MIN_FINAL_QUESTIONS) {
    say(
      env.writeStderr,
      `--final needs at least ${String(MIN_FINAL_QUESTIONS)} questions; the set has ${String(dataset.questions.length)}. Nothing changed.`,
    );
    return EXIT_REFUSED;
  }
  const { lock: existing, error } = readLock(env);
  if (error !== null) return (say(env.writeStderr, error), EXIT_REFUSED);
  if (existing !== null && checkDataset(existing, dataset) === null && existing.final === final) {
    say(env.writeStdout, `${THAI_DATASET_LOCK_PATH} already pins this set. Nothing changed.`);
    return EXIT_OK;
  }
  if (existing?.final === true) {
    say(
      env.writeStderr,
      `${THAI_DATASET_LOCK_PATH} pins the final set, so it is never replaced. Nothing changed.`,
    );
    return EXIT_REFUSED;
  }
  const lock = createDatasetLock(dataset, env.now(), final);
  const written = writeTextFileAtomic(
    path.join(env.repoRoot, THAI_DATASET_LOCK_PATH),
    `${JSON.stringify(lock, null, 2)}\n`,
  );
  if (!written.ok)
    return (say(env.writeStderr, `Could not write ${THAI_DATASET_LOCK_PATH}.`), EXIT_REFUSED);
  say(
    env.writeStdout,
    `Pinned ${counts(dataset)} (sha256 ${lock.datasetSha256}) in ${THAI_DATASET_LOCK_PATH}, ${lock.final ? "final: it is never replaced" : "provisional: pin --final when the set is reviewed"}. Commit it before run.`,
  );
  return EXIT_OK;
}

export interface ThaiSetResults {
  readonly kind: "lomet-thai-set-results";
  readonly generatedAt: string;
  readonly retrievalOnly: true;
  readonly datasetSha256: string;
  readonly final: boolean;
  readonly scoring: typeof DATASET_SCORING;
  readonly systems: readonly SystemScore[];
  readonly notes: Readonly<Record<string, unknown>>;
}

function runRun(env: ThaiSetEnvironment, dataDir: string, outPath: string | null): number {
  if (outPath !== null && !isAllowedResultPath(outPath, env.repoRoot)) {
    say(
      env.writeStderr,
      `Results hold ids, so they go outside the repo or under eval/data/. Refused: ${outPath}`,
    );
    return EXIT_REFUSED;
  }
  const { lock, error } = readLock(env);
  if (error !== null) return (say(env.writeStderr, error), EXIT_REFUSED);
  if (lock === null) {
    say(env.writeStderr, `No pin at ${THAI_DATASET_LOCK_PATH}. Run pin and commit it first.`);
    return EXIT_REFUSED;
  }
  const dataset = load(env, dataDir);
  if (dataset === null) return EXIT_REFUSED;
  const mismatch = checkDataset(lock, dataset);
  if (mismatch !== null) {
    say(
      env.writeStderr,
      `The Thai set does not match the pin. Expected sha256 ${mismatch.expected}, got ${mismatch.actual}. Changed: ${mismatch.files.join(", ")}. Nothing was run.`,
    );
    return EXIT_REFUSED;
  }
  const scores = env
    .systems(dataset)
    .map((system) => scoreSystem(dataset, system, DATASET_SCORING.k));
  const results: ThaiSetResults = {
    kind: "lomet-thai-set-results",
    generatedAt: env.now().toISOString(),
    retrievalOnly: true,
    datasetSha256: dataset.datasetSha256,
    final: lock.final,
    scoring: DATASET_SCORING,
    systems: scores,
    notes: env.notes?.() ?? {},
  };
  const lines = [
    `Thai set ${dataset.datasetSha256.slice(0, 12)} (${counts(dataset)}), ${lock.final ? "final pin" : "provisional pin, not a gate result"}. Hit = every required fact in the top ${String(DATASET_SCORING.k)}.`,
    ...summaryTable(scores),
  ];
  const json = `${JSON.stringify(results, null, 2)}\n`;
  if (outPath === null) {
    env.writeStdout(json);
    for (const line of lines) say(env.writeStderr, line);
    return EXIT_OK;
  }
  const written = writeTextFileAtomic(outPath, json);
  if (!written.ok)
    return (say(env.writeStderr, `Could not write results to ${outPath}.`), EXIT_REFUSED);
  for (const line of lines) say(env.writeStdout, line);
  say(env.writeStdout, `Wrote results to ${outPath}.`);
  return EXIT_OK;
}

export function runThaiSetCommand(env: ThaiSetEnvironment): number {
  const [command, ...rest] = env.argv;
  let values: { data?: string; out?: string; final?: boolean };
  try {
    ({ values } = parseArgs({
      args: [...rest],
      options: { data: { type: "string" }, out: { type: "string" }, final: { type: "boolean" } },
      strict: true,
      allowPositionals: false,
    }));
  } catch (cause) {
    say(env.writeStderr, cause instanceof Error ? cause.message : String(cause));
    env.writeStderr(`${THAI_SET_USAGE}\n`);
    return EXIT_USAGE;
  }
  if (command !== "validate" && command !== "pin" && command !== "run") {
    env.writeStderr(`${THAI_SET_USAGE}\n`);
    return EXIT_USAGE;
  }
  if (values.data === undefined) {
    say(
      env.writeStderr,
      "Give the Thai set directory with --data. The set is never copied into the repo.",
    );
    return EXIT_USAGE;
  }
  const dataDir = path.resolve(env.invocationDir, values.data);
  if (!isAllowedResultPath(dataDir, env.repoRoot)) {
    say(
      env.writeStderr,
      `The Thai set stays private, so it must be outside the repo or under eval/data/. Refused: ${dataDir}`,
    );
    return EXIT_REFUSED;
  }
  if (command === "validate") return runValidate(env, dataDir);
  // A pin or a result is only worth keeping if it can be traced to a commit.
  if (!isCommitted(env, "thai")) return EXIT_REFUSED;
  if (command === "pin") return runPin(env, dataDir, values.final === true);
  const out = values.out === undefined ? null : path.resolve(env.invocationDir, values.out);
  return runRun(env, dataDir, out);
}
