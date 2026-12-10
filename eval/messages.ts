// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Every string the eval commands print. Plain, short English (docs/voice.md);
// the eval harness is a developer tool, so Tenu never speaks here.

import { COMMIT_PATHSPECS, type CommitScope } from "./git.js";

const SOURCES_PATHS = COMMIT_PATHSPECS.sources.join(", ");
const THAI_PATHS = COMMIT_PATHSPECS.thai.join(", ");

const SCOPE_NAMES: Readonly<Record<CommitScope, string>> = {
  eval: "eval/ is",
  sources: "the harness sources are",
  thai: "the Thai harness sources are",
};

// "(EACCES)" after a failed file operation when Node gave an errno code.
const withCode = (code: string | null): string => (code === null ? "" : ` (${code})`);

export const evalMessages = {
  lockUsage:
    "Usage: npm run eval:lock -- --data <dataset.json> [--lock <lock.json>]\n" +
    "Relative paths are taken from the directory you ran npm in.",
  runUsage:
    "Usage: npm run eval:run -- --data <dataset.json> [--lock <lock.json>] [--out <results.json>] [--report <report.md>]\n" +
    "Relative paths are taken from the directory you ran npm in.",
  unknownFlag: (flag: string) => `Unknown option: ${flag}`,
  missingValue: (flag: string) => `Option ${flag} needs a value.`,
  repeatedFlag: (flag: string) => `Option ${flag} was given more than once.`,
  missingData: "Give the dataset path with --data. The dataset is never copied into the repo.",
  datasetUnreadable: (datasetPath: string, code: string | null) =>
    `Could not read the dataset at ${datasetPath}${withCode(code)}. Check the --data path.`,
  datasetNotJson: "The dataset is not valid JSON. Pass the LongMemEval JSON file itself.",
  datasetInvalid: (at: string, reason: string) =>
    `The dataset is not in LongMemEval shape: ${at} ${reason}.`,
  lockMissing: (lockPath: string) => `No lock at ${lockPath}. Run npm run eval:lock first.`,
  lockUnreadable: (lockPath: string, code: string | null) =>
    `Could not read the lock at ${lockPath}${withCode(code)}.`,
  lockNotJson: (lockPath: string) => `The lock at ${lockPath} is not valid JSON.`,
  lockInvalid: (lockPath: string, reason: string) =>
    `The lock at ${lockPath} is not valid: ${reason}.`,
  lockExists: (lockPath: string) =>
    `A different lock already exists at ${lockPath}. A lock is never edited after results are seen, so it was left as is. Pass the dataset file it was made from, and run from the commit that made it.`,
  lockUnchanged: (lockPath: string) =>
    `The lock at ${lockPath} already pins this dataset, config and harness. Nothing changed.`,
  lockOutsideLocks: (lockPath: string) =>
    `Locks live under eval/locks/, so git can show they are committed. Refused: ${lockPath}`,
  lockWritten: (lockPath: string, sha256: string, questions: number) =>
    `Locked the dataset (sha256 ${sha256}, ${String(questions)} questions) in ${lockPath}. Commit it before the first run.`,
  lockWriteFailed: (lockPath: string, code: string | null) =>
    `Could not write the lock at ${lockPath}${withCode(code)}.`,
  datasetMismatch: (expected: string, actual: string) =>
    `The dataset does not match the lock. Expected sha256 ${expected}, got ${actual}. Nothing was run. Pass the dataset file the lock was made from.`,
  configMismatch: (expected: string, actual: string) =>
    `The eval config does not match the lock. Expected config sha256 ${expected}, got ${actual}. Nothing was run. Run the harness from the commit that made the lock, on a Node with the same ICU.`,
  bundleMismatch: (expected: string, actual: string) =>
    `The eval harness does not match the lock. Expected bundle sha256 ${expected}, got ${actual}. Nothing was run. Run the harness from the commit that made the lock.`,
  bundleMismatchEsbuild: (
    expected: string,
    actual: string,
    lockedEsbuild: string,
    currentEsbuild: string,
  ) =>
    `The eval harness does not match the lock. Expected bundle sha256 ${expected}, got ${actual}. The lock was made with esbuild ${lockedEsbuild}, but this harness was built with esbuild ${currentEsbuild}, which can change the bundle. Nothing was run. Run npm ci from the commit that made the lock, then npm run eval:run again.`,
  bundleUnreadable: (bundleDir: string, detail: string | null) =>
    `Could not hash the eval harness at ${bundleDir}${withCode(detail)}. Run npm run eval:build first.`,
  bundleEmpty: "no files",
  bundleNotAFile: (entry: string) => `${entry} is not a regular file`,
  uncommitted: (scope: CommitScope, changes: number) => {
    const counted =
      changes === 1 ? "1 uncommitted change" : `${String(changes)} uncommitted changes`;
    const fix = changes === 1 ? "Commit or remove it first:" : "Commit or remove them first:";
    switch (scope) {
      case "eval":
        return `eval/ has ${counted}, so the harness may not match a commit. ${fix}`;
      case "sources":
        return `The harness sources (${SOURCES_PATHS}) have ${counted}, so the lock may not match a commit. ${fix}`;
      case "thai":
        return `The Thai harness sources (${THAI_PATHS}) have ${counted}, so the pin or run may not match a commit. Nothing changed. ${fix}`;
    }
  },
  evalDirtyEntry: (entry: string) => `  ${entry}`,
  evalDirtyMore: (more: number) => `  and ${String(more)} more`,
  gitFailed: (scope: CommitScope, detail: string) =>
    `Could not run git to check that ${SCOPE_NAMES[scope]} committed (${detail}). Run the harness from a git checkout with git on the PATH.`,
  gitExit: (status: number | null, firstLine: string) =>
    `${status === null ? "git failed" : `exit ${String(status)}`}${firstLine === "" ? "" : `: ${firstLine}`}`,
  gitNotTopLevel: (repoRoot: string, topLevel: string) =>
    `Run the harness from the top of the git checkout (${topLevel}), not ${repoRoot}.`,
  outInsideRepo: (outPath: string) =>
    `Results hold dataset ids, so they go outside the repo or under eval/data/. Refused: ${outPath}`,
  resultsWritten: (outPath: string) => `Wrote results to ${outPath}.`,
  resultsWriteFailed: (outPath: string, code: string | null) =>
    `Could not write results to ${outPath}${withCode(code)}.`,
  reportInsideRepo: (reportPath: string) =>
    `The report goes outside the repo or under eval/data/, so it can never replace a tracked file such as the lock. Refused: ${reportPath}`,
  reportSameAsInput: (reportPath: string) =>
    `The report path is also the dataset or the results path. Refused: ${reportPath}`,
  commitUnknown: (detail: string) =>
    `Could not read the commit from .git (${detail}), so the report says the commit is unknown.`,
  reportWritten: (reportPath: string) => `Wrote the report to ${reportPath}.`,
  reportWriteFailed: (reportPath: string, code: string | null) =>
    `Could not write the report to ${reportPath}${withCode(code)}.`,
  sqliteUnavailable:
    "This Node has no node:sqlite, so Lomet cannot run. Use Node 22.16 or newer, as package.json says.",
} as const;

const percent = (share: number): string => `${String(Math.round(share * 100))}%`;
const questionsCounted = (count: number): string =>
  count === 1 ? "1 question" : `${String(count)} questions`;

/** The markdown report (eval/report.ts). */
export const reportMessages = {
  title: "# Gate 1 retrieval report",
  retrievalOnly:
    "Retrieval only. No reader or judge model ran, so these numbers are not answer accuracy.",
  method: (resamples: number, seed: number, confidence: number) =>
    `Compared metric: session Recall@5 over scored questions; abstention questions are left out. Intervals: paired bootstrap, ${String(resamples)} resamples, seed ${String(seed)}, ${percent(confidence)}.`,
  runHeading: "## Run",
  runHeader: ["Item", "Value"],
  runGenerated: "Generated",
  runCommit: "Commit",
  runDataset: "Dataset sha256",
  runConfig: "Config sha256",
  runBundle: "Harness bundle sha256",
  runNode: "Node",
  runIcu: "ICU",
  runTokenizer: "Tokenizer",
  commitUnknown: "unknown (HEAD could not be read)",
  icuNone: "none",
  claimHeading: (baseline: string) => `## Lomet vs ${baseline} (claim baseline)`,
  floorHeading: (baseline: string) =>
    `## Lomet vs ${baseline} (floor only, no claim is made against it)`,
  beats: (baseline: string, difference: string, interval: string, questions: number) =>
    `Lomet beats ${baseline} on session Recall@5: ${difference} (${interval}) over ${questionsCounted(questions)}.`,
  doesNotBeat: (baseline: string, difference: string, interval: string, questions: number) =>
    `Lomet does not beat ${baseline} on session Recall@5: ${difference} (${interval}) over ${questionsCounted(questions)}.`,
  interval: (confidence: number, lower: string, upper: string) =>
    `${percent(confidence)} CI ${lower} to ${upper}`,
  lossesHeading: (baseline: string) => `### Question types where ${baseline} wins`,
  othersHeading: "### Other question types",
  metricsHeading: "### All metrics, all question types",
  typeHeader: (baseline: string) => [
    "Question type",
    "Questions",
    "Lomet",
    baseline,
    "Difference",
    "Interval",
  ],
  metricHeader: (baseline: string) => ["Metric", "Lomet", baseline, "Difference"],
  metricSessionRecall5: "Session Recall@5",
  metricSessionRecall10: "Session Recall@10",
  metricSessionNdcg10: "Session NDCG@10",
  metricTurnRecall5: "Turn Recall@5",
  metricContextTokens: "Context tokens per question",
  allTypes: "all",
  notAvailable: "n/a",
  none: "None.",
} as const;
