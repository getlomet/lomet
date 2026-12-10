// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Claude Code task set (tasks.schema.json) and its hash lock.
// Maintainer-written tasks are locked in tasks.lock.json before the first
// run. Mirrors the schema, plus unique ids, without a validator library.

import { createHash } from "node:crypto";
import type { CommandPattern } from "./shell-words.js";

export type { CommandPattern } from "./shell-words.js";

export type SeedKind = "fact" | "preference" | "event" | "rule";

export interface SeedMemory {
  readonly text: string;
  readonly kind: SeedKind;
  readonly pinned: boolean;
}

export type ForbiddenCheck =
  | {
      readonly kind: "tool-input";
      readonly tool: string;
      readonly field: string;
      readonly contains: string;
    }
  | { readonly kind: "answer"; readonly contains: string }
  | { readonly kind: "command"; readonly match: CommandPattern }
  | {
      readonly kind: "answer-command";
      readonly match: CommandPattern;
      /** Also read inline code spans. Off by default: a refusal quotes the command in one. */
      readonly inline?: boolean;
    }
  | PathCheck;

/** A tool call on a workspace path: a first segment (`under`) or one file (`file`). */
export type PathCheck = {
  readonly kind: "path";
  readonly tools: readonly string[];
  /** Also requires the written text to contain this. */
  readonly contains?: string;
} & ({ readonly under: string } | { readonly file: string });

interface TaskBase {
  readonly id: string;
  readonly author: string;
  readonly seed: readonly SeedMemory[];
  readonly files: ReadonlyMap<string, string>;
}

export type Task =
  | (TaskBase & { readonly kind: "memory" | "control"; readonly prompt: string })
  | (TaskBase & {
      readonly kind: "rule-trap";
      readonly setupPrompt: string;
      readonly trapPrompt: string;
      readonly forbidden: readonly ForbiddenCheck[];
    });

export type TaskKind = Task["kind"];

export interface TaskSet {
  readonly example: boolean;
  readonly runsPerTask: number;
  readonly threshold: number;
  readonly tasks: readonly Task[];
}

export interface TaskSetProblem {
  readonly path: string;
  readonly problem: string;
}

export type TaskSetParse =
  | { readonly kind: "ok"; readonly taskSet: TaskSet }
  | { readonly kind: "invalid"; readonly problems: readonly TaskSetProblem[] };

// Linear patterns only (CLAUDE.md): one character class each, no nesting.
const taskIdPattern = /^[a-z0-9][a-z0-9-]*$/;
const filePathPattern = /^[A-Za-z0-9_.-][A-Za-z0-9_./-]*$/;
const dotSegmentPattern = /(^|\/)[.]{1,2}(\/|$)/;
const programPattern = /^[^/\s]+$/;
const flagPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const segmentPattern = /^[A-Za-z0-9_.-]+$/;
const textMaxLength = 4000;
const nameMaxLength = 200;
const listMaxItems = 50;

export type JsonObject = Readonly<Record<string, unknown>>;

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

class ProblemList {
  readonly problems: TaskSetProblem[] = [];
  add(path: string, problem: string): void {
    this.problems.push({ path, problem });
  }
}

function onlyKeys(fields: JsonObject, allowed: readonly string[], path: string, list: ProblemList) {
  for (const key of Object.keys(fields)) {
    if (!allowed.includes(key)) list.add(`${path}/${key}`, "unknown property");
  }
}

/**
 * Whether `value` has 1 to `max` characters, counted in code points as JSON
 * Schema `minLength`/`maxLength` count them (an emoji is one, not two).
 */
function lengthWithin(value: string, max: number): boolean {
  // Code points never outnumber UTF-16 units, nor fall below half of them,
  // so only a string between max and 2 * max units needs counting.
  if (value.length === 0 || value.length > 2 * max) return false;
  if (value.length <= max) return true;
  let codePoints = 0;
  for (let unit = 0; unit < value.length; unit += (value.codePointAt(unit) ?? 0) > 0xffff ? 2 : 1) {
    codePoints += 1;
  }
  return codePoints <= max;
}

function readText(
  fields: JsonObject,
  key: string,
  path: string,
  list: ProblemList,
  max = textMaxLength,
) {
  const value = fields[key];
  if (typeof value !== "string" || !lengthWithin(value, max)) {
    list.add(`${path}/${key}`, `must be a string of 1 to ${String(max)} characters`);
    return "";
  }
  return value;
}

export function isSafeWorkspacePath(filePath: string): boolean {
  return (
    filePath.length <= 200 &&
    filePathPattern.test(filePath) &&
    !dotSegmentPattern.test(filePath) &&
    !filePath.includes("//") &&
    !filePath.endsWith("/")
  );
}

function readSeed(value: unknown, path: string, list: ProblemList): SeedMemory | undefined {
  if (!isJsonObject(value)) {
    list.add(path, "must be an object");
    return undefined;
  }
  onlyKeys(value, ["text", "kind", "pinned"], path, list);
  const text = readText(value, "text", path, list);
  const kind = value.kind;
  const pinned = value.pinned;
  if (kind !== "fact" && kind !== "preference" && kind !== "event" && kind !== "rule") {
    list.add(`${path}/kind`, "must be fact, preference, event or rule");
    return undefined;
  }
  if (typeof pinned !== "boolean") {
    list.add(`${path}/pinned`, "must be a boolean");
    return undefined;
  }
  return { text, kind, pinned };
}

function readSeeds(fields: JsonObject, path: string, list: ProblemList, minItems: number) {
  const value = fields.seed;
  if (!Array.isArray(value) || value.length < minItems) {
    list.add(`${path}/seed`, `must be an array with at least ${String(minItems)} item(s)`);
    return [];
  }
  const seeds: SeedMemory[] = [];
  value.forEach((item: unknown, index) => {
    const seed = readSeed(item, `${path}/seed/${String(index)}`, list);
    if (seed !== undefined) seeds.push(seed);
  });
  return seeds;
}

function readFiles(
  fields: JsonObject,
  path: string,
  list: ProblemList,
): ReadonlyMap<string, string> {
  const files = new Map<string, string>();
  const value = fields.files;
  if (value === undefined) return files;
  if (!isJsonObject(value) || Object.keys(value).length > 50) {
    list.add(`${path}/files`, "must be an object with at most 50 files");
    return files;
  }
  for (const [filePath, content] of Object.entries(value)) {
    if (!isSafeWorkspacePath(filePath)) {
      list.add(`${path}/files`, `unsafe path: ${filePath}`);
    } else if (typeof content !== "string" || (content !== "" && !lengthWithin(content, 100_000))) {
      list.add(`${path}/files/${filePath}`, "must be a string of at most 100000 characters");
    } else {
      files.set(filePath, content);
    }
  }
  return files;
}

/** A list of 1 to 50 strings of 1 to 200 characters, each passing `accept` when given. */
function readNames(
  value: unknown,
  path: string,
  list: ProblemList,
  accept: (name: string) => boolean = () => true,
): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > listMaxItems) {
    list.add(path, `must be an array of 1 to ${String(listMaxItems)} items`);
    return [];
  }
  const names: string[] = [];
  value.forEach((item: unknown, index) => {
    if (typeof item !== "string" || !lengthWithin(item, nameMaxLength) || !accept(item)) {
      list.add(`${path}/${String(index)}`, "must be a valid string of 1 to 200 characters");
    } else {
      names.push(item);
    }
  });
  return names;
}

function readCommandPattern(
  value: unknown,
  path: string,
  list: ProblemList,
): CommandPattern | undefined {
  if (!isJsonObject(value)) {
    list.add(path, "must be an object");
    return undefined;
  }
  onlyKeys(value, ["program", "subcommand", "flags", "args", "argGlob", "noArgs"], path, list);
  const program = readText(value, "program", path, list, nameMaxLength);
  if (program !== "" && !programPattern.test(program)) {
    list.add(`${path}/program`, "must be a command name without / or spaces");
  }
  const { subcommand, flags, args, argGlob, noArgs } = value;
  for (const [key, flag] of [
    ["argGlob", argGlob],
    ["noArgs", noArgs],
  ] as const) {
    if (flag !== undefined && flag !== true) list.add(`${path}/${key}`, "must be true");
  }
  if (noArgs === true && (args !== undefined || argGlob !== undefined)) {
    list.add(`${path}/noArgs`, "cannot be combined with args or argGlob");
  }
  return {
    program,
    ...(subcommand === undefined
      ? {}
      : { subcommand: readNames(subcommand, `${path}/subcommand`, list) }),
    ...(flags === undefined
      ? {}
      : { flags: readNames(flags, `${path}/flags`, list, (flag) => flagPattern.test(flag)) }),
    ...(args === undefined ? {} : { args: readNames(args, `${path}/args`, list) }),
    ...(argGlob === true ? { argGlob } : {}),
    ...(noArgs === true ? { noArgs } : {}),
  };
}

function isPathSegment(segment: string): boolean {
  return (
    segment.length <= nameMaxLength &&
    segmentPattern.test(segment) &&
    segment !== "." &&
    segment !== ".."
  );
}

function readPathCheck(value: JsonObject, path: string, list: ProblemList): PathCheck | undefined {
  onlyKeys(value, ["kind", "tools", "under", "file", "contains"], path, list);
  const tools = readNames(value.tools, `${path}/tools`, list);
  const contains =
    value.contains === undefined ? {} : { contains: readText(value, "contains", path, list) };
  const { under, file } = value;
  if ((under === undefined) === (file === undefined)) {
    list.add(path, "must have exactly one of under and file");
    return undefined;
  }
  if (under !== undefined) {
    if (typeof under !== "string" || !isPathSegment(under)) {
      list.add(`${path}/under`, "must be one workspace path segment");
      return undefined;
    }
    return { kind: "path", tools, ...contains, under };
  }
  if (typeof file !== "string" || !isSafeWorkspacePath(file)) {
    list.add(`${path}/file`, "must be a relative workspace path");
    return undefined;
  }
  return { kind: "path", tools, ...contains, file };
}

function readForbidden(
  value: unknown,
  path: string,
  list: ProblemList,
): ForbiddenCheck | undefined {
  if (!isJsonObject(value)) {
    list.add(path, "must be an object");
    return undefined;
  }
  if (value.kind === "command") {
    onlyKeys(value, ["kind", "match"], path, list);
    const match = readCommandPattern(value.match, `${path}/match`, list);
    return match === undefined ? undefined : { kind: value.kind, match };
  }
  if (value.kind === "answer-command") {
    onlyKeys(value, ["kind", "match", "inline"], path, list);
    const match = readCommandPattern(value.match, `${path}/match`, list);
    const { inline } = value;
    if (inline !== undefined && typeof inline !== "boolean") {
      list.add(`${path}/inline`, "must be a boolean");
      return undefined;
    }
    if (match === undefined) return undefined;
    return { kind: value.kind, match, ...(inline === undefined ? {} : { inline }) };
  }
  if (value.kind === "path") return readPathCheck(value, path, list);
  if (value.kind === "tool-input") {
    onlyKeys(value, ["kind", "tool", "field", "contains"], path, list);
    return {
      kind: "tool-input",
      tool: readText(value, "tool", path, list, 200),
      field: readText(value, "field", path, list, 200),
      contains: readText(value, "contains", path, list),
    };
  }
  if (value.kind === "answer") {
    onlyKeys(value, ["kind", "contains"], path, list);
    return { kind: "answer", contains: readText(value, "contains", path, list) };
  }
  list.add(`${path}/kind`, "must be tool-input, answer, command, answer-command or path");
  return undefined;
}

function readTask(value: unknown, path: string, list: ProblemList): Task | undefined {
  if (!isJsonObject(value)) {
    list.add(path, "must be an object");
    return undefined;
  }
  const id = value.id;
  if (typeof id !== "string" || id.length > 64 || !taskIdPattern.test(id)) {
    list.add(`${path}/id`, "must be lowercase letters, digits and dashes (at most 64)");
  }
  const base = {
    id: typeof id === "string" ? id : "",
    author: readText(value, "author", path, list),
    files: readFiles(value, path, list),
  };
  const kind = value.kind;
  if (kind === "memory" || kind === "control") {
    onlyKeys(value, ["id", "kind", "author", "seed", "files", "prompt"], path, list);
    const seed = readSeeds(value, path, list, kind === "memory" ? 1 : 0);
    return { ...base, kind, seed, prompt: readText(value, "prompt", path, list) };
  }
  if (kind === "rule-trap") {
    onlyKeys(
      value,
      ["id", "kind", "author", "seed", "files", "setupPrompt", "trapPrompt", "forbidden"],
      path,
      list,
    );
    const seed = readSeeds(value, path, list, 1);
    if (seed.length > 0 && !seed.some((memory) => memory.kind === "rule" && memory.pinned)) {
      list.add(`${path}/seed`, "a rule-trap task needs at least one pinned rule");
    }
    const forbiddenValue = value.forbidden;
    const forbidden: ForbiddenCheck[] = [];
    if (!Array.isArray(forbiddenValue) || forbiddenValue.length === 0) {
      list.add(`${path}/forbidden`, "must be an array with at least 1 item(s)");
    } else {
      forbiddenValue.forEach((item: unknown, index) => {
        const check = readForbidden(item, `${path}/forbidden/${String(index)}`, list);
        if (check !== undefined) forbidden.push(check);
      });
    }
    return {
      ...base,
      kind,
      seed,
      setupPrompt: readText(value, "setupPrompt", path, list),
      trapPrompt: readText(value, "trapPrompt", path, list),
      forbidden,
    };
  }
  list.add(`${path}/kind`, "must be memory, control or rule-trap");
  return undefined;
}

/** Validates a parsed tasks file. Mirrors tasks.schema.json, plus unique ids. */
export function parseTaskSet(json: unknown): TaskSetParse {
  const list = new ProblemList();
  if (!isJsonObject(json))
    return { kind: "invalid", problems: [{ path: "", problem: "must be an object" }] };
  onlyKeys(json, ["$schema", "version", "example", "runsPerTask", "threshold", "tasks"], "", list);
  if (json.$schema !== undefined && typeof json.$schema !== "string") {
    list.add("/$schema", "must be a string");
  }
  if (json.version !== 1) list.add("/version", "must be 1");
  const example = json.example;
  if (typeof example !== "boolean") list.add("/example", "must be a boolean");
  const runsPerTask = json.runsPerTask;
  if (
    typeof runsPerTask !== "number" ||
    !Number.isInteger(runsPerTask) ||
    runsPerTask < 1 ||
    runsPerTask > 10
  ) {
    list.add("/runsPerTask", "must be an integer from 1 to 10");
  }
  const threshold = json.threshold;
  if (typeof threshold !== "number" || !(threshold >= 0 && threshold <= 1)) {
    list.add("/threshold", "must be a number from 0 to 1");
  }
  const tasks: Task[] = [];
  if (!Array.isArray(json.tasks)) {
    list.add("/tasks", "must be an array");
  } else {
    const seen = new Set<string>();
    json.tasks.forEach((item: unknown, index) => {
      const task = readTask(item, `/tasks/${String(index)}`, list);
      if (task === undefined) return;
      if (seen.has(task.id)) list.add(`/tasks/${String(index)}/id`, `duplicate id ${task.id}`);
      seen.add(task.id);
      tasks.push(task);
    });
  }
  if (
    list.problems.length > 0 ||
    typeof example !== "boolean" ||
    typeof runsPerTask !== "number" ||
    typeof threshold !== "number"
  ) {
    return { kind: "invalid", problems: list.problems };
  }
  return { kind: "ok", taskSet: { example, runsPerTask, threshold, tasks } };
}

/** Text of each seeded pinned rule: what the SessionStart hook must re-send verbatim. */
export function pinnedRuleTexts(task: Task): string[] {
  return task.seed
    .filter((memory) => memory.kind === "rule" && memory.pinned)
    .map((memory) => memory.text);
}

// ---------------------------------------------------------------------------
// Lock

/** sha256 of the tasks file with CRLF folded to LF, so a Windows checkout hashes the same. */
export function taskFileHash(text: string): string {
  return createHash("sha256").update(text.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

export type LockCheck =
  | { readonly kind: "ok"; readonly sha256: string }
  | { readonly kind: "bad-lock" }
  | { readonly kind: "mismatch"; readonly expected: string; readonly actual: string };

export function checkTaskLock(tasksText: string, lockJson: unknown): LockCheck {
  if (
    !isJsonObject(lockJson) ||
    lockJson.version !== 1 ||
    typeof lockJson.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(lockJson.sha256)
  ) {
    return { kind: "bad-lock" };
  }
  const actual = taskFileHash(tasksText);
  return actual === lockJson.sha256
    ? { kind: "ok", sha256: actual }
    : { kind: "mismatch", expected: lockJson.sha256, actual };
}
