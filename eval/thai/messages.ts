// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Every string the Thai runner prints. Plain, short English (docs/voice.md);
// the eval harness is a developer tool, so Tenu never speaks here.

const withCode = (code: string | null): string => (code === null ? "" : ` (${code})`);

const percent = (hits: number, items: number): string =>
  `${(items === 0 ? 0 : (hits * 100) / items).toFixed(1)}% (${String(hits)} of ${String(items)})`;

export const thaiMessages = {
  lockUsage:
    "Usage: thai lock --data <set.json>\n" +
    "Locks the test split in eval/locks/thai.lock.json before any tuning. Relative paths are taken from the directory you ran the command in.",
  freezeUsage:
    "Usage: thai freeze\n" +
    "Freezes this checkout's Lomet parameters in eval/locks/thai-params.lock.json once tuning is done.",
  runUsage:
    "Usage: thai run --data <set.json> --split tune|test [--out <results.json>] [--params key=value,...]\n" +
    "--params is for the tune split only. Relative paths are taken from the directory you ran the command in.",
  missingData: "Give the Thai set path with --data. The set is never copied into the repo.",
  dataInsideRepo: (setPath: string) =>
    `The Thai set stays private, so it must be outside the repo or under eval/data/. Refused: ${setPath}`,
  missingSplit: 'Give the split to run with --split, "tune" or "test".',
  invalidSplit: (split: string) => `Unknown split: ${split}. Use "tune" or "test".`,
  paramsOnTestSplit:
    "The test split runs only with the frozen parameters, so --params is refused. Tune on the tune split.",
  paramsMalformed: (entry: string) =>
    `Could not read --params entry "${entry}". Write key=value, separated by commas.`,
  paramsDuplicate: (key: string) => `--params sets ${key} more than once.`,
  paramsUnknown: (key: string) => `--params sets ${key}, which is not a Lomet parameter.`,
  paramsWrongType: (key: string, expected: string) =>
    `--params sets ${key} to a value that is not a ${expected}.`,
  lometNotFrozen:
    "This checkout has no Lomet parameters yet. Nothing was frozen or run on the test split.",
  setUnreadable: (setPath: string, code: string | null) =>
    `Could not read the Thai set at ${setPath}${withCode(code)}. Check the --data path.`,
  setNotJson: "The Thai set is not valid JSON.",
  setInvalid: (at: string, reason: string) =>
    `The Thai set is not in the expected shape: ${at} ${reason}.`,
  setRejected: "The Thai set cannot be used yet:",
  issueExample: "  It is marked as an example. An example set is never locked or scored.",
  issueTooFew: (count: number, min: number) =>
    `  It has ${String(count)} items. It needs at least ${String(min)}.`,
  issueEmptySplit: (split: string) => `  The ${split} split has no items.`,
  issueDuplicateId: (id: string) => `  The item id ${id} is used more than once.`,
  issueTestSplitMismatch: (expected: string, actual: string) =>
    `  The test split does not match the lock. Expected sha256 ${expected}, got ${actual}. The test split is frozen once locked; nothing was run.`,
  lockMissing: (lockPath: string) =>
    `No Thai lock at ${lockPath}. Lock the test split before the first run.`,
  paramsLockMissing: (lockPath: string) =>
    `No Thai params lock at ${lockPath}. Freeze the Lomet parameters before the test split runs.`,
  lockUnreadable: (lockPath: string, code: string | null) =>
    `Could not read the lock at ${lockPath}${withCode(code)}.`,
  lockNotJson: (lockPath: string) => `The lock at ${lockPath} is not valid JSON.`,
  lockInvalid: (lockPath: string, reason: string) =>
    `The lock at ${lockPath} is not valid: ${reason}.`,
  lockExists: (lockPath: string) =>
    `A different lock already exists at ${lockPath}. A lock is never edited after results are seen, so it was left as is.`,
  lockUnchanged: (lockPath: string) =>
    `The lock at ${lockPath} already pins the same content. Nothing changed.`,
  lockWritten: (lockPath: string, sha256: string, testItems: number) =>
    `Locked the test split (sha256 ${sha256}, ${String(testItems)} items) and the thresholds in ${lockPath}. Commit it before any tuning.`,
  paramsFrozen: (lockPath: string, sha256: string) =>
    `Froze the Lomet parameters (sha256 ${sha256}) in ${lockPath}. Commit it before the test split runs.`,
  lockWriteFailed: (lockPath: string, code: string | null) =>
    `Could not write the lock at ${lockPath}${withCode(code)}.`,
  configMismatch: (expected: string, actual: string) =>
    `The Thai eval config does not match the lock. Expected config sha256 ${expected}, got ${actual}. Nothing was run. Run from the commit that made the lock, on a Node with the same ICU.`,
  paramsLockOtherSplit:
    "The params lock was frozen against a different split lock. Nothing was run.",
  paramsMismatch: (expected: string, actual: string) =>
    `This checkout's Lomet parameters do not match the params lock. Expected sha256 ${expected}, got ${actual}. Nothing was run on the test split.`,
  outInsideRepo: (outPath: string) =>
    `Results hold item ids, so they go outside the repo or under eval/data/. Refused: ${outPath}`,
  resultsWritten: (outPath: string) => `Wrote results to ${outPath}.`,
  resultsWriteFailed: (outPath: string, code: string | null) =>
    `Could not write results to ${outPath}${withCode(code)}.`,
  splitScore: (split: string, retriever: string, k: number, hits: number, items: number) =>
    `${split} split, ${retriever}: top-${String(k)} hit rate ${percent(hits, items)}.`,
  gatePassed: (k: number, ratePercent: number, marginPoints: number) =>
    `Thai gate passed: top-${String(k)} hit rate at least ${String(ratePercent)}% and at least ${String(marginPoints)} points over the baseline.`,
  gateFailed: (k: number, ratePercent: number, marginPoints: number) =>
    `Thai gate failed: it needs a top-${String(k)} hit rate of at least ${String(ratePercent)}% and at least ${String(marginPoints)} points over the baseline. No Thai search claim.`,
} as const;
