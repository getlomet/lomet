// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Thai set runner. Three commands, in order:
//
// 1. `lock` pins the test split and the eval config, thresholds included,
//    as soon as the set is written (lock.ts).
// 2. `run --split tune` scores the tune split; `--params` overrides Lomet's
//    parameters for tuning. It needs the split lock and an unchanged test
//    split, so the test split is frozen before any tuning.
// 3. `freeze` pins this checkout's Lomet parameters once tuning is done
//    (params-lock.ts), and `run --split test` scores both splits with only
//    those parameters, refuses `--params`, and applies the locked gate.
//
// It reuses the Gate 1 lock helpers, baseline and metrics. The system under test
// comes in through `RetrieverFactory`, so the Lomet adapter plugs in there and
// tests use a fake. Commands take a ThaiEnvironment; nothing here touches
// `process`.

import * as path from "node:path";
import { stripControlCharacters } from "../../src/core/sanitize.js";
import { parseFlags } from "../args.js";
import { createPlainFilesBaseline } from "../baseline/plain-files.js";
import { EXIT_OK, EXIT_REFUSED, EXIT_USAGE } from "../commands.js";
import { BASELINE_CONTEXT_FILES, type LometFrozenParams } from "../config.js";
import {
  errorCode,
  isAllowedResultPath,
  isInside,
  readTextFile,
  writeTextFileAtomic,
} from "../io.js";
import { readDatasetBytes } from "../longmemeval/load.js";
import { err, ok, type Result } from "../result.js";
import type { Tokenizer } from "../tokenize.js";
import { fromLmeRetriever, type ThaiRetriever } from "./as-question.js";
import {
  checkThaiConfig,
  createThaiLock,
  DEFAULT_THAI_LOCK_PATH,
  HIT_K,
  parseThaiLock,
  sameThaiLockTarget,
  serializeLock,
  thaiConfig,
  THRESHOLDS,
  type LockFileError,
  type ThaiLock,
} from "./lock.js";
import { thaiMessages } from "./messages.js";
import {
  checkParamsLock,
  createParamsLock,
  DEFAULT_THAI_PARAMS_LOCK_PATH,
  parseParamsLock,
  sameParamsLockTarget,
  type ThaiParamsLock,
} from "./params-lock.js";
import { parseTuneParams, type ParamsError } from "./params.js";
import { parseThaiSet, SPLITS, type Split, type ThaiSet } from "./schema.js";
import { gateVerdict, scoreSplit, type GateVerdict, type SplitScore } from "./score.js";
import { validateThaiSet, type ValidationIssue } from "./validate.js";

/** Builds the system under test with the given Lomet parameters. */
export type RetrieverFactory = (params: LometFrozenParams) => ThaiRetriever;

export interface ThaiEnvironment {
  readonly argv: readonly string[];
  /** The repository root; the default lock paths resolve against it. */
  readonly repoRoot: string;
  /** Where the user ran the command; paths they type resolve against it. */
  readonly invocationDir: string;
  readonly now: () => Date;
  readonly tokenizer: Tokenizer;
  /** This checkout's Lomet parameters; null when none are defined. */
  readonly lometParams: LometFrozenParams | null;
  readonly createRetriever: RetrieverFactory;
  readonly writeStdout: (text: string) => void;
  readonly writeStderr: (text: string) => void;
}

/** The test split ran and missed a locked threshold. Not a refusal: the result is real. */
export const EXIT_GATE_FAILED = 3;

// Paths, flags and ids come from the user; strip control characters before
// they reach a terminal.
function say(write: (text: string) => void, message: string): void {
  write(`${stripControlCharacters(message)}\n`);
}

function usage(env: ThaiEnvironment, message: string, usageText: string): number {
  say(env.writeStderr, message);
  env.writeStderr(`${usageText}\n`);
  return EXIT_USAGE;
}

function refuse(env: ThaiEnvironment, message: string): number {
  say(env.writeStderr, message);
  return EXIT_REFUSED;
}

/** A path for messages: POSIX-style and relative to the repo root when inside it. */
function displayPath(env: ThaiEnvironment, target: string): string {
  const root = path.resolve(env.repoRoot);
  return isInside(root, target) ? path.relative(root, target).split(path.sep).join("/") : target;
}

// The locks live only at their committed paths under the repo root. There is
// no flag to point elsewhere: a second params lock in another file would let
// the test split be scored with a second set of parameters.
function repoPath(env: ThaiEnvironment, relative: string): string {
  return path.resolve(env.repoRoot, relative);
}

// Null when the file does not exist; a message when it cannot be used.
function readLockFile<T>(
  env: ThaiEnvironment,
  lockPath: string,
  parse: (text: string) => Result<T, LockFileError>,
): Result<T | null, string> {
  const shown = displayPath(env, lockPath);
  const text = readTextFile(lockPath);
  if (!text.ok) {
    if (text.error.kind === "io") {
      return err(thaiMessages.lockUnreadable(shown, errorCode(text.error.cause)));
    }
    return ok(null);
  }
  const lock = parse(text.value);
  if (lock.ok) return lock;
  return err(
    lock.error.kind === "not-json"
      ? thaiMessages.lockNotJson(shown)
      : thaiMessages.lockInvalid(shown, lock.error.reason),
  );
}

// A lock that must exist: a message when it is missing or unusable.
function requireLock<T>(
  env: ThaiEnvironment,
  lockPath: string,
  parse: (text: string) => Result<T, LockFileError>,
  missing: (shown: string) => string,
): Result<T, string> {
  const lock = readLockFile(env, lockPath, parse);
  if (!lock.ok) return lock;
  return lock.value === null ? err(missing(displayPath(env, lockPath))) : ok(lock.value);
}

interface NewLock<T> {
  readonly lockPath: string;
  readonly lock: T;
  readonly parse: (text: string) => Result<T, LockFileError>;
  readonly sameTarget: (left: T, right: T) => boolean;
  readonly writtenMessage: string;
}

// Writes a lock once. The same content again is a no-op; different content
// is refused, because a lock is never edited after results are seen.
function writeLockOnce<T extends object>(env: ThaiEnvironment, newLock: NewLock<T>): number {
  const shown = displayPath(env, newLock.lockPath);
  const existing = readLockFile(env, newLock.lockPath, newLock.parse);
  if (!existing.ok) return refuse(env, existing.error);
  if (existing.value !== null) {
    if (!newLock.sameTarget(existing.value, newLock.lock)) {
      return refuse(env, thaiMessages.lockExists(shown));
    }
    say(env.writeStdout, thaiMessages.lockUnchanged(shown));
    return EXIT_OK;
  }
  // Exclusive, so a lock created since the check above is never replaced.
  const written = writeTextFileAtomic(newLock.lockPath, serializeLock(newLock.lock), {
    exclusive: true,
  });
  if (!written.ok) {
    return refuse(
      env,
      written.error.kind === "io"
        ? thaiMessages.lockWriteFailed(shown, errorCode(written.error.cause))
        : thaiMessages.lockExists(shown),
    );
  }
  say(env.writeStdout, newLock.writtenMessage);
  return EXIT_OK;
}

function readSet(setPath: string, shownSet: string): Result<ThaiSet, string> {
  const bytes = readDatasetBytes(setPath);
  if (!bytes.ok) {
    const cause = bytes.error.kind === "unreadable" ? bytes.error.cause : null;
    return err(thaiMessages.setUnreadable(shownSet, errorCode(cause)));
  }
  const set = parseThaiSet(bytes.value.bytes);
  if (set.ok) return set;
  return err(
    set.error.kind === "not-json"
      ? thaiMessages.setNotJson
      : thaiMessages.setInvalid(set.error.at, set.error.reason),
  );
}

function issueMessage(issue: ValidationIssue): string {
  switch (issue.kind) {
    case "example-set":
      return thaiMessages.issueExample;
    case "too-few-items":
      return thaiMessages.issueTooFew(issue.count, issue.min);
    case "empty-split":
      return thaiMessages.issueEmptySplit(issue.split);
    case "duplicate-id":
      return thaiMessages.issueDuplicateId(issue.id);
    case "test-split-mismatch":
      return thaiMessages.issueTestSplitMismatch(issue.expected, issue.actual);
  }
}

// Reads, parses and validates the set; prints every problem and returns null
// when it cannot be used. The set is private: one inside the repo, outside
// the gitignored eval/data/, could be committed by mistake, so it is refused.
function usableSet(env: ThaiEnvironment, setPath: string, lock: ThaiLock | null): ThaiSet | null {
  if (!isAllowedResultPath(setPath, env.repoRoot)) {
    say(env.writeStderr, thaiMessages.dataInsideRepo(displayPath(env, setPath)));
    return null;
  }
  const set = readSet(setPath, displayPath(env, setPath));
  if (!set.ok) {
    say(env.writeStderr, set.error);
    return null;
  }
  const issues = validateThaiSet(set.value, lock);
  if (issues.length === 0) return set.value;
  say(env.writeStderr, thaiMessages.setRejected);
  for (const issue of issues) say(env.writeStderr, issueMessage(issue));
  return null;
}

// The split lock, checked against this checkout's eval config.
function verifiedSplitLock(env: ThaiEnvironment, lockPath: string): Result<ThaiLock, string> {
  const lock = requireLock(env, lockPath, parseThaiLock, thaiMessages.lockMissing);
  if (!lock.ok) return lock;
  const check = checkThaiConfig(lock.value, thaiConfig(env.tokenizer));
  return check.ok
    ? lock
    : err(thaiMessages.configMismatch(check.error.expected, check.error.actual));
}

/** `lock`: validate the set and pin its test split and the eval config. */
export function runThaiLockCommand(env: ThaiEnvironment): number {
  const flags = parseFlags(env.argv, ["--data"]);
  if (!flags.ok) return usage(env, flags.error, thaiMessages.lockUsage);
  const data = flags.value.get("--data");
  if (data === undefined) return usage(env, thaiMessages.missingData, thaiMessages.lockUsage);
  const setPath = path.resolve(env.invocationDir, data);
  const lockPath = repoPath(env, DEFAULT_THAI_LOCK_PATH);
  const set = usableSet(env, setPath, null);
  if (set === null) return EXIT_REFUSED;
  const lock = createThaiLock({
    setFileName: path.basename(setPath),
    items: set.items,
    config: thaiConfig(env.tokenizer),
    createdAt: env.now(),
  });
  return writeLockOnce(env, {
    lockPath,
    lock,
    parse: parseThaiLock,
    sameTarget: sameThaiLockTarget,
    writtenMessage: thaiMessages.lockWritten(
      displayPath(env, lockPath),
      lock.set.testSplitSha256,
      lock.set.testItems,
    ),
  });
}

/** `freeze`: pin this checkout's Lomet parameters against the split lock. */
export function runThaiFreezeCommand(env: ThaiEnvironment): number {
  const flags = parseFlags(env.argv, []);
  if (!flags.ok) return usage(env, flags.error, thaiMessages.freezeUsage);
  if (env.lometParams === null) return refuse(env, thaiMessages.lometNotFrozen);
  const splitLock = verifiedSplitLock(env, repoPath(env, DEFAULT_THAI_LOCK_PATH));
  if (!splitLock.ok) return refuse(env, splitLock.error);
  const lockPath = repoPath(env, DEFAULT_THAI_PARAMS_LOCK_PATH);
  const lock = createParamsLock(splitLock.value, env.lometParams, env.now());
  return writeLockOnce(env, {
    lockPath,
    lock,
    parse: parseParamsLock,
    sameTarget: sameParamsLockTarget,
    writtenMessage: thaiMessages.paramsFrozen(displayPath(env, lockPath), lock.paramsSha256),
  });
}

interface RunFlags {
  readonly setPath: string;
  readonly split: Split;
  readonly outPath: string | null;
  readonly params: string | null;
}

function isSplit(value: string): value is Split {
  return SPLITS.some((split) => split === value);
}

function runFlags(env: ThaiEnvironment): Result<RunFlags, string> {
  const flags = parseFlags(env.argv, ["--data", "--split", "--out", "--params"]);
  if (!flags.ok) return flags;
  const data = flags.value.get("--data");
  if (data === undefined) return err(thaiMessages.missingData);
  const split = flags.value.get("--split");
  if (split === undefined) return err(thaiMessages.missingSplit);
  if (!isSplit(split)) return err(thaiMessages.invalidSplit(split));
  const out = flags.value.get("--out");
  return ok({
    setPath: path.resolve(env.invocationDir, data),
    split,
    outPath: out === undefined ? null : path.resolve(env.invocationDir, out),
    params: flags.value.get("--params") ?? null,
  });
}

function paramsErrorMessage(error: ParamsError): string {
  switch (error.kind) {
    case "malformed":
      return thaiMessages.paramsMalformed(error.entry);
    case "duplicate":
      return thaiMessages.paramsDuplicate(error.key);
    case "unknown":
      return thaiMessages.paramsUnknown(error.key);
    case "wrong-type":
      return thaiMessages.paramsWrongType(error.key, error.expected);
  }
}

interface RunParams {
  readonly params: LometFrozenParams;
  /** The params lock a test run used; null on the tune split. */
  readonly paramsLock: ThaiParamsLock | null;
}

// The tune split uses this checkout's parameters with --params on top. The
// test split uses the params lock, which must belong to this split lock and
// match this checkout's parameters.
function runParams(
  env: ThaiEnvironment,
  flags: RunFlags,
  splitLock: ThaiLock,
): Result<RunParams, string> {
  if (flags.split === "tune") {
    if (flags.params === null) return ok({ params: env.lometParams ?? {}, paramsLock: null });
    const params = parseTuneParams(flags.params, env.lometParams);
    return params.ok
      ? ok({ params: params.value, paramsLock: null })
      : err(paramsErrorMessage(params.error));
  }
  if (env.lometParams === null) return err(thaiMessages.lometNotFrozen);
  const paramsLock = requireLock(
    env,
    repoPath(env, DEFAULT_THAI_PARAMS_LOCK_PATH),
    parseParamsLock,
    thaiMessages.paramsLockMissing,
  );
  if (!paramsLock.ok) return paramsLock;
  const check = checkParamsLock(paramsLock.value, splitLock, env.lometParams);
  if (!check.ok) {
    return err(
      check.error.kind === "split-lock-mismatch"
        ? thaiMessages.paramsLockOtherSplit
        : thaiMessages.paramsMismatch(check.error.expected, check.error.actual),
    );
  }
  return ok({ params: paramsLock.value.params, paramsLock: paramsLock.value });
}

export interface SplitResult {
  readonly split: Split;
  readonly system: SplitScore;
  readonly baseline: SplitScore;
}

/**
 * The results document: ids, categories and numbers only, never set text.
 * Ids and categories with control characters are refused by the schema, and
 * JSON escapes the rest.
 */
export interface ThaiResultsDocument {
  readonly kind: "lomet-thai-eval-results";
  readonly generatedAt: string;
  readonly retrievalOnly: true;
  readonly split: Split;
  readonly lock: {
    readonly testSplitSha256: string;
    readonly configSha256: string;
    /** The params lock of a test run; null on the tune split. */
    readonly paramsSha256: string | null;
  };
  /** The Lomet parameters of this run; on the test split, the frozen ones. */
  readonly params: LometFrozenParams;
  readonly tuned: boolean;
  readonly splits: readonly SplitResult[];
  /** The locked gate, on the test split only. */
  readonly gate: GateVerdict | null;
}

// A tune run sees only the tune split. A test run uses frozen parameters, so
// it reports both splits; the gate is on the test split.
function splitsToScore(split: Split): readonly Split[] {
  return split === "test" ? SPLITS : ["tune"];
}

function scoreRun(
  env: ThaiEnvironment,
  set: ThaiSet,
  split: Split,
  params: LometFrozenParams,
): readonly SplitResult[] {
  const system = env.createRetriever(params);
  const baseline = fromLmeRetriever(
    createPlainFilesBaseline({ tokenizer: env.tokenizer, contextFiles: BASELINE_CONTEXT_FILES }),
  );
  return splitsToScore(split).map((scored) => ({
    split: scored,
    system: scoreSplit(set.items, scored, system),
    baseline: scoreSplit(set.items, scored, baseline),
  }));
}

function summaryLines(document: ThaiResultsDocument): readonly string[] {
  const lines = document.splits.flatMap((result) =>
    [result.system, result.baseline].map((score) =>
      thaiMessages.splitScore(result.split, score.retriever, HIT_K, score.top5Hits, score.items),
    ),
  );
  const gate = document.gate;
  if (gate === null) return lines;
  const { top5HitRatePercent, marginPoints } = gate.thresholds;
  return [
    ...lines,
    gate.passed
      ? thaiMessages.gatePassed(HIT_K, top5HitRatePercent, marginPoints)
      : thaiMessages.gateFailed(HIT_K, top5HitRatePercent, marginPoints),
  ];
}

/** `run`: verify the locks, score against the baseline, print or write the results. */
export function runThaiRunCommand(env: ThaiEnvironment): number {
  const flags = runFlags(env);
  if (!flags.ok) return usage(env, flags.error, thaiMessages.runUsage);
  const { split, outPath } = flags.value;
  if (split === "test" && flags.value.params !== null) {
    return refuse(env, thaiMessages.paramsOnTestSplit);
  }
  if (outPath !== null && !isAllowedResultPath(outPath, env.repoRoot)) {
    return refuse(env, thaiMessages.outInsideRepo(displayPath(env, outPath)));
  }
  const splitLock = verifiedSplitLock(env, repoPath(env, DEFAULT_THAI_LOCK_PATH));
  if (!splitLock.ok) return refuse(env, splitLock.error);
  const set = usableSet(env, flags.value.setPath, splitLock.value);
  if (set === null) return EXIT_REFUSED;
  const run = runParams(env, flags.value, splitLock.value);
  if (!run.ok) return refuse(env, run.error);
  const splits = scoreRun(env, set, split, run.value.params);
  const testResult = splits.find((result) => result.split === "test");
  const document: ThaiResultsDocument = {
    kind: "lomet-thai-eval-results",
    generatedAt: env.now().toISOString(),
    retrievalOnly: true,
    split,
    lock: {
      testSplitSha256: splitLock.value.set.testSplitSha256,
      configSha256: splitLock.value.configSha256,
      paramsSha256: run.value.paramsLock?.paramsSha256 ?? null,
    },
    params: run.value.params,
    tuned: flags.value.params !== null,
    splits,
    gate:
      testResult === undefined
        ? null
        : // The config, thresholds included, matched the split lock above.
          gateVerdict(testResult.system, testResult.baseline, THRESHOLDS),
  };
  const exitCode = document.gate?.passed === false ? EXIT_GATE_FAILED : EXIT_OK;
  const json = `${JSON.stringify(document, null, 2)}\n`;
  if (outPath === null) {
    env.writeStdout(json);
    for (const line of summaryLines(document)) say(env.writeStderr, line);
    return exitCode;
  }
  const shownOut = displayPath(env, outPath);
  const written = writeTextFileAtomic(outPath, json);
  if (!written.ok) {
    const code = written.error.kind === "io" ? errorCode(written.error.cause) : null;
    return refuse(env, thaiMessages.resultsWriteFailed(shownOut, code));
  }
  for (const line of summaryLines(document)) say(env.writeStdout, line);
  say(env.writeStdout, thaiMessages.resultsWritten(shownOut));
  return exitCode;
}
