// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Thai dataset format. It replaces the single-file format (schema.ts)
// for authoring. The data is written by the
// maintainers, never copied or translated from another dataset, and lives
// OUTSIDE the repo; the repo pins its hash only (dataset-lock.ts).
//
// One directory, per-author JSONL files:
//
//   questions-<author>.jsonl  {"id","query","required_fact_ids":[...],"category","note"?}
//   corpus-<author>.jsonl     {"id","text","created_at":"ISO 8601 with offset","supersedes":null|"<fact id>"}
//
// All corpus files form ONE memory store; every question is asked against
// all of it. A fact with `supersedes` replaces the fact it names (only the
// current fact counts as an answer). Category `absent` asks for something
// the store does not hold: its required_fact_ids is [] and it is scored
// apart from Recall@5. Unknown fields are ignored. Every problem is listed,
// so an author can fix a file in one pass.

import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { hasControlCharacters } from "../../src/core/sanitize.js";
import { sha256Hex } from "../longmemeval/load.js";
import { err, ok, type Result } from "../result.js";

export const CATEGORIES = [
  "direct",
  "paraphrase",
  "colloquial",
  "code-switch",
  "superseded",
  "absent",
  "no-space",
  "transliteration",
  "numbers",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const ABSENT: Category = "absent";
/** At most this many `absent` questions. */
export const MAX_ABSENT = 10;
/** The set may be pinned as final only at this size. */
export const MIN_FINAL_QUESTIONS = 100;

const QUESTIONS_FILE = /^questions-([a-z0-9][a-z0-9_-]{0,31})\.jsonl$/;
const CORPUS_FILE = /^corpus-([a-z0-9][a-z0-9_-]{0,31})\.jsonl$/;
// Anchored, fixed widths: YYYY-MM-DDTHH:MM[:SS] with Z or a ±HH:MM offset.
const ISO_WITH_OFFSET = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})$/;

export interface ThaiFact {
  readonly id: string;
  readonly text: string;
  readonly createdAt: string;
  /** Milliseconds since the epoch of `createdAt`. */
  readonly createdMs: number;
  readonly supersedes: string | null;
  readonly file: string;
}

export interface ThaiQuestion {
  readonly id: string;
  readonly query: string;
  readonly requiredFactIds: readonly string[];
  readonly category: Category;
  readonly file: string;
  /** From the file name: questions-<author>.jsonl. */
  readonly author: string;
}

export interface DatasetFile {
  readonly name: string;
  readonly sha256: string;
  readonly lines: number;
}

export interface ThaiDataset {
  /** Oldest first; ties keep file order (corpus files sorted by name). */
  readonly facts: readonly ThaiFact[];
  readonly questions: readonly ThaiQuestion[];
  /** Every questions-* and corpus-* file, sorted by name. */
  readonly files: readonly DatasetFile[];
  readonly datasetSha256: string;
}

export interface DatasetIssue {
  /** `<file>:<line>` or a file name or `dataset`. */
  readonly at: string;
  readonly reason: string;
}

/** sha256 over `<name>\0<sha256 of file>\n` for each file, sorted by name. */
export function datasetSha256Of(files: readonly DatasetFile[]): string {
  const sorted = [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return sha256Hex(sorted.map((file) => `${file.name}\0${file.sha256}\n`).join(""));
}

/** Milliseconds of an ISO 8601 time with an offset, or null when it is not one. */
export function parseIsoWithOffset(value: string): number | null {
  const match = ISO_WITH_OFFSET.exec(value);
  if (match === null) return null;
  const [, y, mo, d, h, mi, s, zone] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = s === undefined ? 0 : Number(s);
  if (hour > 23 || minute > 59 || second > 59) return null;
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day
  ) {
    return null;
  }
  let offsetMinutes = 0;
  if (zone !== undefined && zone !== "Z") {
    const sign = zone.startsWith("-") ? -1 : 1;
    const offsetHours = Number(zone.slice(1, 3));
    const offsetMins = Number(zone.slice(4, 6));
    if (offsetHours > 14 || offsetMins > 59) return null;
    offsetMinutes = sign * (offsetHours * 60 + offsetMins);
  }
  return Date.UTC(year, month - 1, day, hour, minute, second) - offsetMinutes * 60_000;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLabel(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim() === value &&
    value !== "" &&
    value.length <= 64 &&
    !hasControlCharacters(value)
  );
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

interface RawLine {
  readonly at: string;
  readonly value: unknown;
}

function jsonLines(name: string, text: string, issues: DatasetIssue[]): readonly RawLine[] {
  const body = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const lines: RawLine[] = [];
  body.split(/\r?\n/).forEach((line, index) => {
    const at = `${name}:${String(index + 1)}`;
    if (line.trim() === "") return;
    try {
      lines.push({ at, value: JSON.parse(line) });
    } catch {
      issues.push({ at, reason: "is not valid JSON (one JSON object per line)" });
    }
  });
  return lines;
}

function parseFact(line: RawLine, file: string, issues: DatasetIssue[]): ThaiFact | null {
  const { at, value } = line;
  if (!isRecord(value)) {
    issues.push({ at, reason: "must be a JSON object" });
    return null;
  }
  const before = issues.length;
  const bad = (reason: string): void => {
    issues.push({ at, reason });
  };
  if (!isLabel(value.id))
    bad("id must be a short string with no outer spaces or control characters");
  if (!isText(value.text)) bad("text must be a non-empty string");
  const createdMs =
    typeof value.created_at === "string" ? parseIsoWithOffset(value.created_at) : null;
  if (createdMs === null)
    bad("created_at must be ISO 8601 with an offset, e.g. 2026-11-20T09:30:00+07:00");
  const supersedes = value.supersedes ?? null;
  if (supersedes !== null && !isLabel(supersedes)) bad("supersedes must be null or a fact id");
  if (issues.length !== before || createdMs === null) return null;
  return {
    id: value.id as string,
    text: value.text as string,
    createdAt: value.created_at as string,
    createdMs,
    supersedes: supersedes as string | null,
    file,
  };
}

function isCategory(value: unknown): value is Category {
  return typeof value === "string" && CATEGORIES.some((category) => category === value);
}

function parseQuestion(line: RawLine, file: string, issues: DatasetIssue[]): ThaiQuestion | null {
  const { at, value } = line;
  if (!isRecord(value)) {
    issues.push({ at, reason: "must be a JSON object" });
    return null;
  }
  const before = issues.length;
  const bad = (reason: string): void => {
    issues.push({ at, reason });
  };
  // Each field is narrowed into its own const, so the result needs no cast.
  const id = isLabel(value.id) ? value.id : null;
  if (id === null) bad("id must be a short string with no outer spaces or control characters");
  const query = isText(value.query) ? value.query : null;
  if (query === null) bad("query must be a non-empty string");
  const category = isCategory(value.category) ? value.category : null;
  if (category === null) bad(`category must be one of ${CATEGORIES.join(", ")}`);
  const required = value.required_fact_ids;
  const requiredFactIds = Array.isArray(required) && required.every(isLabel) ? required : null;
  if (requiredFactIds === null) {
    bad("required_fact_ids must be an array of fact ids");
  } else if (new Set(requiredFactIds).size !== requiredFactIds.length) {
    bad("required_fact_ids lists a fact twice");
  } else if (category !== null) {
    if (category === ABSENT && requiredFactIds.length !== 0)
      bad("an absent question has required_fact_ids []");
    if (category !== ABSENT && requiredFactIds.length === 0)
      bad("required_fact_ids may be [] only for category absent");
  }
  if (value.note !== undefined && typeof value.note !== "string")
    bad("note must be a string when present");
  if (
    issues.length !== before ||
    id === null ||
    query === null ||
    category === null ||
    requiredFactIds === null
  )
    return null;
  return {
    id,
    query,
    requiredFactIds: [...requiredFactIds],
    category,
    file,
    author: QUESTIONS_FILE.exec(file)?.[1] ?? file,
  };
}

export interface InputFile {
  readonly name: string;
  readonly text: string;
  /** sha256 of the raw file bytes; the text's UTF-8 bytes when left out. */
  readonly sha256?: string;
}

export interface ParsedFiles {
  readonly factsFiles: readonly InputFile[];
  readonly questionFiles: readonly InputFile[];
}

/** Checks the whole dataset; pure, so tests can feed it strings. */
export function buildDataset(input: ParsedFiles): Result<ThaiDataset, readonly DatasetIssue[]> {
  const issues: DatasetIssue[] = [];
  const byName = (a: { name: string }, b: { name: string }): number =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  const factFiles = [...input.factsFiles].sort(byName);
  const questionFiles = [...input.questionFiles].sort(byName);
  if (factFiles.length === 0) issues.push({ at: "dataset", reason: "has no corpus-*.jsonl file" });
  if (questionFiles.length === 0)
    issues.push({ at: "dataset", reason: "has no questions-*.jsonl file" });

  const files: DatasetFile[] = [];
  const facts: ThaiFact[] = [];
  const factAt = new Map<string, string>();
  for (const file of factFiles) {
    const lines = jsonLines(file.name, file.text, issues);
    files.push({
      name: file.name,
      sha256: file.sha256 ?? sha256Hex(file.text),
      lines: lines.length,
    });
    for (const line of lines) {
      const fact = parseFact(line, file.name, issues);
      if (fact === null) continue;
      const seen = factAt.get(fact.id);
      if (seen !== undefined) {
        issues.push({ at: line.at, reason: `fact id ${fact.id} is already used at ${seen}` });
        continue;
      }
      factAt.set(fact.id, line.at);
      facts.push(fact);
    }
  }
  const factById = new Map(facts.map((fact) => [fact.id, fact]));
  const supersededBy = new Map<string, string>();
  for (const fact of facts) {
    if (fact.supersedes === null) continue;
    const at = factAt.get(fact.id) ?? fact.file;
    const older = factById.get(fact.supersedes);
    if (older === undefined) {
      issues.push({
        at,
        reason: `supersedes ${fact.supersedes}, which is not a fact in any corpus file`,
      });
      continue;
    }
    if (older.id === fact.id) {
      issues.push({ at, reason: "a fact cannot supersede itself" });
      continue;
    }
    if (older.createdMs >= fact.createdMs) {
      issues.push({ at, reason: `must be created after the fact it supersedes (${older.id})` });
    }
    const other = supersededBy.get(older.id);
    if (other !== undefined) {
      issues.push({
        at,
        reason: `${older.id} is already superseded by ${other}; supersede the newest fact instead`,
      });
      continue;
    }
    supersededBy.set(older.id, fact.id);
  }

  const questions: ThaiQuestion[] = [];
  const questionAt = new Map<string, string>();
  for (const file of questionFiles) {
    const lines = jsonLines(file.name, file.text, issues);
    files.push({
      name: file.name,
      sha256: file.sha256 ?? sha256Hex(file.text),
      lines: lines.length,
    });
    for (const line of lines) {
      const question = parseQuestion(line, file.name, issues);
      if (question === null) continue;
      const seen = questionAt.get(question.id) ?? factAt.get(question.id);
      if (seen !== undefined) {
        issues.push({ at: line.at, reason: `id ${question.id} is already used at ${seen}` });
        continue;
      }
      questionAt.set(question.id, line.at);
      for (const id of question.requiredFactIds) {
        if (!factById.has(id)) {
          issues.push({ at: line.at, reason: `required fact ${id} is not in any corpus file` });
        } else if (supersededBy.has(id)) {
          issues.push({
            at: line.at,
            reason: `required fact ${id} is superseded by ${supersededBy.get(id) ?? ""}; only the current fact can count`,
          });
        }
      }
      questions.push(question);
    }
  }
  const absent = questions.filter((question) => question.category === ABSENT).length;
  if (absent > MAX_ABSENT) {
    issues.push({
      at: "dataset",
      reason: `has ${String(absent)} absent questions; at most ${String(MAX_ABSENT)}`,
    });
  }
  if (issues.length > 0) return err(issues);
  const ordered = facts
    .map((fact, index) => ({ fact, index }))
    .sort((a, b) => a.fact.createdMs - b.fact.createdMs || a.index - b.index)
    .map(({ fact }) => fact);
  const sortedFiles = files.sort(byName);
  return ok({
    facts: ordered,
    questions,
    files: sortedFiles,
    datasetSha256: datasetSha256Of(sortedFiles),
  });
}

export type LoadError =
  | { readonly kind: "unreadable"; readonly path: string; readonly code: string | null }
  | { readonly kind: "invalid"; readonly issues: readonly DatasetIssue[] };

function codeOf(cause: unknown): string | null {
  return isRecord(cause) && typeof cause.code === "string" ? cause.code : null;
}

/** Reads every questions-*.jsonl and corpus-*.jsonl in `dir` and checks them. */
export function loadThaiDataset(dir: string): Result<ThaiDataset, LoadError> {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (cause) {
    return err({ kind: "unreadable", path: dir, code: codeOf(cause) });
  }
  const factsFiles: InputFile[] = [];
  const questionFiles: InputFile[] = [];
  for (const name of names.sort()) {
    const isCorpus = CORPUS_FILE.test(name);
    const isQuestions = QUESTIONS_FILE.test(name);
    if (!isCorpus && !isQuestions) continue;
    const filePath = path.join(dir, name);
    let bytes: Buffer;
    try {
      bytes = readFileSync(filePath);
    } catch (cause) {
      return err({ kind: "unreadable", path: filePath, code: codeOf(cause) });
    }
    (isCorpus ? factsFiles : questionFiles).push({
      name,
      text: bytes.toString("utf8"),
      sha256: sha256Hex(bytes),
    });
  }
  const built = buildDataset({ factsFiles, questionFiles });
  return built.ok ? built : err({ kind: "invalid", issues: built.error });
}

/** The current facts: every fact that no other fact supersedes. */
export function currentFactIds(dataset: ThaiDataset): ReadonlySet<string> {
  const superseded = new Set(
    dataset.facts.flatMap((fact) => (fact.supersedes === null ? [] : [fact.supersedes])),
  );
  return new Set(dataset.facts.filter((fact) => !superseded.has(fact.id)).map((fact) => fact.id));
}
