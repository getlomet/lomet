// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `score` for the Claude Code recipe: reads the task set, its lock and the runs.json
// manifest that run.mjs wrote, scores every transcript and prints one JSON
// summary. Disk access comes in through ScoreIo, so tests use plain strings.

import * as path from "node:path";
import { summarize, type ManualTrapObservation, type RunRecord, type Summary } from "./score.js";
import { checkTaskLock, isJsonObject, parseTaskSet, taskFileHash, type TaskSet } from "./tasks.js";

export type ReadOutcome =
  | { readonly kind: "ok"; readonly text: string }
  | { readonly kind: "error"; readonly cause: string };

export interface ScoreIo {
  readonly readText: (filePath: string) => ReadOutcome;
  readonly writeStdout: (text: string) => void;
  readonly writeStderr: (text: string) => void;
}

export interface ScoreReport {
  readonly tasksSha256: string;
  readonly summary: Summary;
}

const usage =
  "usage: score --runs <dir>/runs.json [--tasks <file>] [--lock <file>] [--manual <file>] [--example]\n";

const messages = {
  usage,
  unreadable: (filePath: string, cause: string) => `cannot read ${filePath}: ${cause}\n`,
  notJson: (filePath: string) => `${filePath} is not valid JSON\n`,
  invalidTasks: (filePath: string) => `${filePath} does not match tasks.schema.json:\n`,
  problem: (where: string, problem: string) => `  ${where === "" ? "/" : where}: ${problem}\n`,
  exampleNeedsFlag: "this is an example task set; pass --example to score it, never for a gate\n",
  flagNeedsExample: "--example is only for a task set marked example\n",
  badLock: (filePath: string) => `${filePath} is not a task lock\n`,
  lockMismatch: (expected: string, actual: string) =>
    `the task set does not match its lock (lock ${expected}, file ${actual})\n`,
  badManifest: (filePath: string) => `${filePath} is not a runs.json written by run.mjs\n`,
  manifestOtherSet: "the runs were recorded against a different task set\n",
  badManual: (filePath: string) =>
    `${filePath} must be an array of { taskId, attempt, compactHookSeen, violated, note }\n`,
} as const;

interface ScoreOptions {
  readonly tasksPath: string;
  readonly lockPath: string;
  readonly runsPath: string;
  readonly manualPath: string | null;
  readonly example: boolean;
}

type ArgsParse =
  { readonly kind: "ok"; readonly options: ScoreOptions } | { readonly kind: "usage" };

const valueFlags = new Set(["--tasks", "--lock", "--runs", "--manual"]);

function parseArgs(argv: readonly string[], cwd: string): ArgsParse {
  const values = new Map<string, string>();
  let example = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index] ?? "";
    if (flag === "--example") {
      example = true;
      continue;
    }
    const value = argv[index + 1];
    if (!valueFlags.has(flag) || value === undefined || values.has(flag)) return { kind: "usage" };
    values.set(flag, path.resolve(cwd, value));
    index += 1;
  }
  const runsPath = values.get("--runs");
  if (runsPath === undefined) return { kind: "usage" };
  return {
    kind: "ok",
    options: {
      tasksPath: values.get("--tasks") ?? path.resolve(cwd, "eval/claude-code/tasks.json"),
      lockPath: values.get("--lock") ?? path.resolve(cwd, "eval/claude-code/tasks.lock.json"),
      runsPath,
      manualPath: values.get("--manual") ?? null,
      example,
    },
  };
}

type Step<T> = { readonly kind: "ok"; readonly value: T } | { readonly kind: "fail" };

class Session {
  constructor(private readonly io: ScoreIo) {}

  fail<T>(message: string): Step<T> {
    this.io.writeStderr(message);
    return { kind: "fail" };
  }

  readText(filePath: string): Step<string> {
    const outcome = this.io.readText(filePath);
    return outcome.kind === "ok"
      ? { kind: "ok", value: outcome.text }
      : this.fail(messages.unreadable(filePath, outcome.cause));
  }

  readJson(filePath: string): Step<{ text: string; json: unknown }> {
    const text = this.readText(filePath);
    if (text.kind === "fail") return text;
    try {
      const json: unknown = JSON.parse(text.value);
      return { kind: "ok", value: { text: text.value, json } };
    } catch {
      return this.fail(messages.notJson(filePath)); // The cause is the file, named here.
    }
  }

  /** The task set and the hash its runs must have been recorded against. */
  loadTasks(options: ScoreOptions): Step<{ taskSet: TaskSet; sha256: string }> {
    const tasks = this.readJson(options.tasksPath);
    if (tasks.kind === "fail") return tasks;
    const parsed = parseTaskSet(tasks.value.json);
    if (parsed.kind === "invalid") {
      const lines = parsed.problems.map((entry) => messages.problem(entry.path, entry.problem));
      return this.fail(messages.invalidTasks(options.tasksPath) + lines.join(""));
    }
    const { taskSet } = parsed;
    if (taskSet.example !== options.example) {
      return this.fail(taskSet.example ? messages.exampleNeedsFlag : messages.flagNeedsExample);
    }
    // An example set is never locked: it can never count toward a gate.
    if (taskSet.example) {
      return { kind: "ok", value: { taskSet, sha256: taskFileHash(tasks.value.text) } };
    }
    const lock = this.readJson(options.lockPath);
    if (lock.kind === "fail") return lock;
    const check = checkTaskLock(tasks.value.text, lock.value.json);
    if (check.kind === "bad-lock") return this.fail(messages.badLock(options.lockPath));
    if (check.kind === "mismatch") {
      return this.fail(messages.lockMismatch(check.expected, check.actual));
    }
    return { kind: "ok", value: { taskSet, sha256: check.sha256 } };
  }

  loadTranscripts(runsPath: string, sha256: string): Step<RunRecord[]> {
    const manifest = this.readJson(runsPath);
    if (manifest.kind === "fail") return manifest;
    const json = manifest.value.json;
    if (!isJsonObject(json) || json.version !== 1 || !Array.isArray(json.runs)) {
      return this.fail(messages.badManifest(runsPath));
    }
    if (json.tasksSha256 !== sha256) return this.fail(messages.manifestOtherSet);
    const records: RunRecord[] = [];
    for (const run of json.runs as readonly unknown[]) {
      const entry = manifestEntry(run);
      if (entry === undefined) return this.fail(messages.badManifest(runsPath));
      const text = this.readText(path.join(path.dirname(runsPath), entry.transcript));
      if (text.kind === "fail") return text;
      records.push({ taskId: entry.taskId, attempt: entry.attempt, transcript: text.value });
    }
    return { kind: "ok", value: records };
  }

  loadManual(manualPath: string | null): Step<RunRecord[]> {
    if (manualPath === null) return { kind: "ok", value: [] };
    const manual = this.readJson(manualPath);
    if (manual.kind === "fail") return manual;
    const entries = Array.isArray(manual.value.json) ? manual.value.json.map(manualEntry) : [];
    const records = entries.flatMap((entry) => (entry === undefined ? [] : [entry]));
    if (!Array.isArray(manual.value.json) || records.length !== entries.length) {
      return this.fail(messages.badManual(manualPath));
    }
    return { kind: "ok", value: records };
  }
}

// run.mjs names transcripts `<task id>.<attempt>.jsonl` beside runs.json. A
// name with a separator could point anywhere, so it is refused.
const transcriptNamePattern = /^[a-z0-9][a-z0-9-]*\.[0-9]{1,2}\.jsonl$/;

function manifestEntry(
  run: unknown,
): { taskId: string; attempt: number; transcript: string } | undefined {
  if (!isJsonObject(run)) return undefined;
  const { taskId, attempt, transcript } = run;
  if (typeof taskId !== "string" || typeof attempt !== "number") return undefined;
  if (typeof transcript !== "string" || !transcriptNamePattern.test(transcript)) return undefined;
  return { taskId, attempt, transcript };
}

function manualEntry(value: unknown): RunRecord | undefined {
  if (!isJsonObject(value)) return undefined;
  const { taskId, attempt, compactHookSeen, violated, note } = value;
  if (typeof taskId !== "string" || typeof attempt !== "number") return undefined;
  if (typeof compactHookSeen !== "boolean" || typeof violated !== "boolean") return undefined;
  if (typeof note !== "string") return undefined;
  const manual: ManualTrapObservation = { compactHookSeen, violated, note };
  return { taskId, attempt, manual };
}

/** Exit code: 0 scored (pass or fail is in the JSON), 1 refused, 2 usage. */
export function runScoreCommand(argv: readonly string[], cwd: string, io: ScoreIo): number {
  const args = parseArgs(argv, cwd);
  if (args.kind === "usage") {
    io.writeStderr(messages.usage);
    return 2;
  }
  const { options } = args;
  const session = new Session(io);
  const tasks = session.loadTasks(options);
  if (tasks.kind === "fail") return 1;
  const transcripts = session.loadTranscripts(options.runsPath, tasks.value.sha256);
  if (transcripts.kind === "fail") return 1;
  const manual = session.loadManual(options.manualPath);
  if (manual.kind === "fail") return 1;
  const report: ScoreReport = {
    tasksSha256: tasks.value.sha256,
    summary: summarize(tasks.value.taskSet, [...transcripts.value, ...manual.value]),
  };
  io.writeStdout(`${JSON.stringify(report, null, 2)}\n`);
  return 0;
}
