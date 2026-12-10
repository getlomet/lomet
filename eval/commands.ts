// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The eval:lock and eval:run commands. They take an EvalEnvironment, so tests
// inject the clock, the directories, the tokenizer, the frozen config, the
// git status reader and the output streams; only eval/bin/*.ts touches
// `process`.

import * as path from "node:path";
import { stripControlCharacters } from "../src/core/sanitize.js";
import { parseFlags } from "./args.js";
import { createBm25Baseline } from "./baseline/bm25.js";
import { createPlainFilesBaseline } from "./baseline/plain-files.js";
import { hashBundle, type BundleError } from "./bundle.js";
import type { CommitError, ReadCommit } from "./commit.js";
import type { FrozenConfig } from "./config.js";
import {
  describeGitFailure,
  type CommitScope,
  type GitStatus,
  type GitStatusError,
} from "./git.js";
import {
  errorCode,
  isAllowedLockPath,
  isAllowedResultPath,
  isInside,
  readTextFile,
  writeTextFileAtomic,
} from "./io.js";
import {
  checkBundle,
  checkConfig,
  checkDataset,
  createLock,
  DEFAULT_LOCK_PATH,
  parseLock,
  sameLockTarget,
  serializeLock,
  type BundleMismatch,
  type Gate1Lock,
} from "./lock.js";
import {
  parseDataset,
  readDatasetBytes,
  type DatasetError,
  type LmeQuestion,
} from "./longmemeval/load.js";
import { evalMessages } from "./messages.js";
import { evaluate, type EvalSummary } from "./metrics.js";
import { buildReport, renderReport, type GateReport } from "./report.js";
import { err, ok, type Result } from "./result.js";
import type { Retriever } from "./retriever.js";
import type { Tokenizer } from "./tokenize.js";

export interface EvalEnvironment {
  readonly argv: readonly string[];
  /** The repository root; the default lock path resolves against it. */
  readonly repoRoot: string;
  /** Where the user ran the command; paths they type resolve against it. */
  readonly invocationDir: string;
  readonly now: () => Date;
  readonly tokenizer: Tokenizer;
  /** The frozen config of this checkout, built from the same tokenizer. */
  readonly config: FrozenConfig;
  /** The built harness whose sha256 is pinned in the lock: the directory the entry point runs from. */
  readonly bundleDir: string;
  /** The esbuild version that built the harness, recorded in the lock. */
  readonly esbuildVersion: string;
  /** Reads `git status --porcelain` for a commit scope (eval/git.ts). */
  readonly gitStatus: GitStatus;
  readonly writeStdout: (text: string) => void;
  readonly writeStderr: (text: string) => void;
}

export const EXIT_OK = 0;
export const EXIT_REFUSED = 1;
export const EXIT_USAGE = 2;

// Paths and flags come from the user; strip control characters before they
// reach a terminal.
function say(write: (text: string) => void, message: string): void {
  write(`${stripControlCharacters(message)}\n`);
}

function datasetErrorMessage(error: DatasetError): string {
  switch (error.kind) {
    case "unreadable":
      return evalMessages.datasetUnreadable(error.path, errorCode(error.cause));
    case "not-json":
      return evalMessages.datasetNotJson;
    case "invalid":
      return evalMessages.datasetInvalid(error.at, error.reason);
  }
}

function bundleErrorDetail(error: BundleError): string | null {
  switch (error.kind) {
    case "unreadable":
      return errorCode(error.cause);
    case "empty":
      return evalMessages.bundleEmpty;
    case "not-a-file":
      return evalMessages.bundleNotAFile(error.entry);
  }
}

/** What the commit check needs; eval:thai passes its own environment (eval/thai/dataset-command.ts). */
export type CommitCheckEnvironment = Pick<
  EvalEnvironment,
  "repoRoot" | "gitStatus" | "writeStderr"
>;

function gitErrorMessage(
  env: CommitCheckEnvironment,
  scope: CommitScope,
  error: GitStatusError,
): string {
  if (error.kind === "not-top-level") {
    return evalMessages.gitNotTopLevel(env.repoRoot, error.topLevel);
  }
  const failure = describeGitFailure(error.cause);
  return evalMessages.gitFailed(
    scope,
    failure.kind === "errno"
      ? failure.code
      : evalMessages.gitExit(failure.status, failure.firstLine),
  );
}

// Names a different esbuild as the likely cause when the versions differ.
function bundleMismatchMessage(mismatch: BundleMismatch): string {
  const { expected, actual, expectedEsbuild, actualEsbuild } = mismatch;
  return expectedEsbuild === actualEsbuild
    ? evalMessages.bundleMismatch(expected, actual)
    : evalMessages.bundleMismatchEsbuild(expected, actual, expectedEsbuild, actualEsbuild);
}

/** The sha256 of the built harness, or null after saying why it failed. */
function bundleSha256(env: EvalEnvironment): string | null {
  const hash = hashBundle(env.bundleDir);
  if (hash.ok) return hash.value;
  say(
    env.writeStderr,
    evalMessages.bundleUnreadable(displayPath(env, env.bundleDir), bundleErrorDetail(hash.error)),
  );
  return null;
}

/** At most this many uncommitted paths are listed. */
const DIRTY_LISTED = 10;

/** True when `scope` has no uncommitted change; otherwise says what is wrong. */
export function isCommitted(env: CommitCheckEnvironment, scope: CommitScope): boolean {
  const status = env.gitStatus(env.repoRoot, scope);
  if (!status.ok) {
    say(env.writeStderr, gitErrorMessage(env, scope, status.error));
    return false;
  }
  const changes = status.value.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (changes.length === 0) return true;
  say(env.writeStderr, evalMessages.uncommitted(scope, changes.length));
  for (const change of changes.slice(0, DIRTY_LISTED)) {
    say(env.writeStderr, evalMessages.evalDirtyEntry(change));
  }
  if (changes.length > DIRTY_LISTED) {
    say(env.writeStderr, evalMessages.evalDirtyMore(changes.length - DIRTY_LISTED));
  }
  return false;
}

function readLock(lockPath: string): Result<Gate1Lock | null, string> {
  const text = readTextFile(lockPath);
  if (!text.ok) {
    if (text.error.kind === "io") {
      return err(evalMessages.lockUnreadable(lockPath, errorCode(text.error.cause)));
    }
    return ok(null);
  }
  const lock = parseLock(text.value);
  if (lock.ok) return lock;
  return err(
    lock.error.kind === "not-json"
      ? evalMessages.lockNotJson(lockPath)
      : evalMessages.lockInvalid(lockPath, lock.error.reason),
  );
}

interface CommonFlags {
  readonly datasetPath: string;
  readonly lockPath: string;
  readonly outPath: string | null;
  readonly reportPath: string | null;
}

function commonFlags(
  env: EvalEnvironment,
  allowed: readonly string[],
  usage: string,
): Result<CommonFlags, null> {
  const flags = parseFlags(env.argv, allowed);
  if (!flags.ok) {
    say(env.writeStderr, flags.error);
    env.writeStderr(`${usage}\n`);
    return err(null);
  }
  const data = flags.value.get("--data");
  if (data === undefined) {
    say(env.writeStderr, evalMessages.missingData);
    env.writeStderr(`${usage}\n`);
    return err(null);
  }
  const lock = flags.value.get("--lock");
  const userPath = (name: string): string | null => {
    const given = flags.value.get(name);
    return given === undefined ? null : path.resolve(env.invocationDir, given);
  };
  return ok({
    datasetPath: path.resolve(env.invocationDir, data),
    lockPath:
      lock === undefined
        ? path.resolve(env.repoRoot, DEFAULT_LOCK_PATH)
        : path.resolve(env.invocationDir, lock),
    outPath: userPath("--out"),
    reportPath: userPath("--report"),
  });
}

/** A path for messages: POSIX-style and relative to the repo root when inside it. */
function displayPath(env: EvalEnvironment, target: string): string {
  const root = path.resolve(env.repoRoot);
  return isInside(root, target) ? path.relative(root, target).split(path.sep).join("/") : target;
}

/** True when the lock path is under eval/locks/; otherwise says so. */
function lockPathAllowed(env: EvalEnvironment, lockPath: string): boolean {
  if (isAllowedLockPath(lockPath, env.repoRoot)) return true;
  say(env.writeStderr, evalMessages.lockOutsideLocks(displayPath(env, lockPath)));
  return false;
}

/**
 * `eval:lock`: hash the dataset, the frozen config and the harness bundle into
 * the lock file. Every source of the bundle (eval/, src/, the build script
 * and the lockfile) must be committed, so the bundle can be rebuilt from a
 * commit.
 */
export function runLockCommand(env: EvalEnvironment): number {
  const common = commonFlags(env, ["--data", "--lock"], evalMessages.lockUsage);
  if (!common.ok) return EXIT_USAGE;
  const { datasetPath, lockPath } = common.value;
  if (!lockPathAllowed(env, lockPath)) return EXIT_REFUSED;
  const shownLock = displayPath(env, lockPath);
  const bundle = bundleSha256(env);
  if (bundle === null) return EXIT_REFUSED;
  if (!isCommitted(env, "sources")) return EXIT_REFUSED;
  const dataset = readDatasetBytes(datasetPath);
  if (!dataset.ok) {
    say(env.writeStderr, datasetErrorMessage(dataset.error));
    return EXIT_REFUSED;
  }
  const questions = parseDataset(dataset.value.bytes);
  if (!questions.ok) {
    say(env.writeStderr, datasetErrorMessage(questions.error));
    return EXIT_REFUSED;
  }
  const lock = createLock({
    datasetFileName: path.basename(datasetPath),
    dataset: dataset.value,
    questions: questions.value,
    config: env.config,
    harness: { bundleSha256: bundle, esbuildVersion: env.esbuildVersion },
    createdAt: env.now(),
  });
  const existing = readLock(lockPath);
  if (!existing.ok) {
    say(env.writeStderr, existing.error);
    return EXIT_REFUSED;
  }
  if (existing.value !== null) {
    if (sameLockTarget(existing.value, lock)) {
      say(env.writeStdout, evalMessages.lockUnchanged(shownLock));
      return EXIT_OK;
    }
    say(env.writeStderr, evalMessages.lockExists(shownLock));
    return EXIT_REFUSED;
  }
  // Exclusive, so a lock created since the check above is never replaced.
  const written = writeTextFileAtomic(lockPath, serializeLock(lock), { exclusive: true });
  if (!written.ok) {
    say(
      env.writeStderr,
      written.error.kind === "io"
        ? evalMessages.lockWriteFailed(shownLock, errorCode(written.error.cause))
        : evalMessages.lockExists(shownLock),
    );
    return EXIT_REFUSED;
  }
  say(
    env.writeStdout,
    evalMessages.lockWritten(shownLock, lock.dataset.sha256, lock.dataset.questions),
  );
  return EXIT_OK;
}

/**
 * The results document: ids, types and numbers only, never dataset text. The
 * loader refuses ids with control characters, and JSON escapes the rest.
 */
export interface ResultsDocument {
  readonly kind: "lomet-eval-results";
  readonly generatedAt: string;
  readonly retrievalOnly: true;
  readonly lock: {
    readonly datasetSha256: string;
    readonly configSha256: string;
    readonly bundleSha256: string;
  };
  /** External claims compare against `claim`; `floor` is a floor only. */
  readonly baselines: { readonly claim: string; readonly floor: string };
  /** One summary per system: the floor, the claim baseline, then Lomet. */
  readonly results: readonly EvalSummary[];
  /** Lomet against each baseline, losses first (eval/report.ts). */
  readonly report: GateReport;
}

/** What eval:run needs beyond eval:lock: Lomet itself and facts about this run. */
export interface RunEnvironment extends EvalEnvironment {
  /** The Lomet adapter (eval/lomet/adapter.ts), built from `config.lomet`. */
  readonly lomet: Retriever;
  readonly runtime: { readonly node: string; readonly icu: string | null };
  readonly readCommit: ReadCommit;
}

interface VerifiedRun {
  readonly lock: Gate1Lock;
  readonly questions: readonly LmeQuestion[];
}

// Checks the code first (harness bundle and config against the lock, eval/
// committed), then the dataset bytes against the lock before parsing them, so
// mismatched code or data is never run.
function verifiedInputs(env: EvalEnvironment, common: CommonFlags): Result<VerifiedRun, null> {
  const lock = readLock(common.lockPath);
  if (!lock.ok || lock.value === null) {
    say(
      env.writeStderr,
      lock.ok ? evalMessages.lockMissing(displayPath(env, common.lockPath)) : lock.error,
    );
    return err(null);
  }
  const bundle = bundleSha256(env);
  if (bundle === null) return err(null);
  const bundleCheck = checkBundle(lock.value, {
    bundleSha256: bundle,
    esbuildVersion: env.esbuildVersion,
  });
  if (!bundleCheck.ok) {
    say(env.writeStderr, bundleMismatchMessage(bundleCheck.error));
    return err(null);
  }
  const configCheck = checkConfig(lock.value, env.config);
  if (!configCheck.ok) {
    const { expected, actual } = configCheck.error;
    say(env.writeStderr, evalMessages.configMismatch(expected, actual));
    return err(null);
  }
  if (!isCommitted(env, "eval")) return err(null);
  const dataset = readDatasetBytes(common.datasetPath);
  if (!dataset.ok) {
    say(env.writeStderr, datasetErrorMessage(dataset.error));
    return err(null);
  }
  const datasetCheck = checkDataset(lock.value, dataset.value.sha256);
  if (!datasetCheck.ok) {
    const { expected, actual } = datasetCheck.error;
    say(env.writeStderr, evalMessages.datasetMismatch(expected, actual));
    return err(null);
  }
  const questions = parseDataset(dataset.value.bytes);
  if (!questions.ok) {
    say(env.writeStderr, datasetErrorMessage(questions.error));
    return err(null);
  }
  return ok({ lock: lock.value, questions: questions.value });
}

/**
 * The report follows the rule for results (outside the repo or under
 * eval/data/), so it can never replace the lock, a source file or anything
 * else git tracks. It may not be the dataset or the results file either.
 * Checked before the run, so a bad path costs nothing.
 */
function reportPathAllowed(env: EvalEnvironment, common: CommonFlags, reportPath: string): boolean {
  if (!isAllowedResultPath(reportPath, env.repoRoot)) {
    say(env.writeStderr, evalMessages.reportInsideRepo(displayPath(env, reportPath)));
    return false;
  }
  if (reportPath === common.datasetPath || reportPath === common.outPath) {
    say(env.writeStderr, evalMessages.reportSameAsInput(reportPath));
    return false;
  }
  return true;
}

function commitErrorDetail(error: CommitError): string {
  return error.kind === "unresolved" ? error.reason : (errorCode(error.cause) ?? error.path);
}

/** Writes a file the user named and says so; false after saying why it failed. */
function writeUserFile(
  env: EvalEnvironment,
  target: string,
  text: string,
  messages: {
    readonly written: (target: string) => string;
    readonly failed: (target: string, code: string | null) => string;
  },
  status: (text: string) => void,
): boolean {
  const written = writeTextFileAtomic(target, text);
  if (!written.ok) {
    const code = written.error.kind === "io" ? errorCode(written.error.cause) : null;
    say(env.writeStderr, messages.failed(target, code));
    return false;
  }
  say(status, messages.written(target));
  return true;
}

/**
 * `eval:run`: verify the lock, run both baselines and Lomet, then print or
 * write the results, and write the markdown report when asked.
 */
export function runEvalCommand(env: RunEnvironment): number {
  const common = commonFlags(env, ["--data", "--lock", "--out", "--report"], evalMessages.runUsage);
  if (!common.ok) return EXIT_USAGE;
  const { outPath, lockPath, reportPath } = common.value;
  if (outPath !== null && !isAllowedResultPath(outPath, env.repoRoot)) {
    say(env.writeStderr, evalMessages.outInsideRepo(displayPath(env, outPath)));
    return EXIT_REFUSED;
  }
  if (reportPath !== null && !reportPathAllowed(env, common.value, reportPath)) {
    return EXIT_REFUSED;
  }
  if (!lockPathAllowed(env, lockPath)) return EXIT_REFUSED;
  const inputs = verifiedInputs(env, common.value);
  if (!inputs.ok) return EXIT_REFUSED;
  const { lock, questions } = inputs.value;
  const { baselines } = env.config;
  const plainFiles = createPlainFilesBaseline({
    tokenizer: env.tokenizer,
    contextFiles: baselines.plainFiles.contextFiles,
  });
  const bm25 = createBm25Baseline({
    tokenizer: env.tokenizer,
    contextFiles: baselines.bm25.contextFiles,
    k1: baselines.bm25.k1,
    b: baselines.bm25.b,
  });
  const generatedAt = env.now().toISOString();
  const floor = evaluate(questions, plainFiles);
  const claim = evaluate(questions, bm25);
  const lomet = evaluate(questions, env.lomet);
  const commit = env.readCommit(env.repoRoot);
  if (!commit.ok) say(env.writeStderr, evalMessages.commitUnknown(commitErrorDetail(commit.error)));
  const report = buildReport({
    lomet,
    claim,
    floor,
    config: env.config.report,
    metadata: {
      generatedAt,
      commit: commit.ok ? commit.value : null,
      datasetSha256: lock.dataset.sha256,
      configSha256: lock.configSha256,
      bundleSha256: lock.harness.bundleSha256,
      node: env.runtime.node,
      icu: env.runtime.icu,
      tokenizer: env.tokenizer.id,
    },
  });
  const document: ResultsDocument = {
    kind: "lomet-eval-results",
    generatedAt,
    retrievalOnly: true,
    lock: {
      datasetSha256: lock.dataset.sha256,
      configSha256: lock.configSha256,
      bundleSha256: lock.harness.bundleSha256,
    },
    baselines: { claim: baselines.claim, floor: baselines.floor },
    results: [floor, claim, lomet],
    report,
  };
  const json = `${JSON.stringify(document, null, 2)}\n`;
  // With no --out, stdout carries the JSON alone, so status lines go to stderr.
  const status = outPath === null ? env.writeStderr : env.writeStdout;
  // The report first: if it cannot be written, no results were printed either.
  if (
    reportPath !== null &&
    !writeUserFile(
      env,
      reportPath,
      renderReport(report),
      { written: evalMessages.reportWritten, failed: evalMessages.reportWriteFailed },
      status,
    )
  ) {
    return EXIT_REFUSED;
  }
  if (outPath === null) {
    env.writeStdout(json);
    return EXIT_OK;
  }
  const written = writeUserFile(
    env,
    outPath,
    json,
    { written: evalMessages.resultsWritten, failed: evalMessages.resultsWriteFailed },
    status,
  );
  return written ? EXIT_OK : EXIT_REFUSED;
}
