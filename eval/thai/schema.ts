// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Thai set file format. The set is written by
// the maintainers, lives outside the repo, and its path is given with --data. This
// module only checks the shape of one file; set-level rules (size, splits,
// unique ids, the test split lock) are in validate.ts. Unknown fields are
// ignored, as in the LongMemEval loader.
//
// {
//   "format": "lomet-thai-set", "version": 1, "example": false,
//   "items": [{
//     "id": "...", "split": "tune" | "test",
//     "memories": [{ "id": "...", "text": "...", "date": "YYYY-MM-DD", "source": "user_typed" }],
//     "question": "...", "expected_ids": ["..."], "category": "...", "author": "..."
//   }]
// }

import { hasControlCharacters } from "../../src/core/sanitize.js";
import { err, ok, type Result } from "../result.js";

export const SET_FORMAT = "lomet-thai-set";
export const SET_VERSION = 1;

export const SPLITS = ["tune", "test"] as const;
export type Split = (typeof SPLITS)[number];

/** Card origins from docs/memory-design.md section 3; the Lomet adapter decides how each maps. */
export const MEMORY_SOURCES = [
  "user_typed",
  "user_stated",
  "ai_inferred",
  "tool",
  "web",
  "file",
  "agent",
  "markdown_edit",
] as const;
export type MemorySource = (typeof MEMORY_SOURCES)[number];

export interface ThaiMemory {
  readonly id: string;
  readonly text: string;
  /** A calendar date, `YYYY-MM-DD`. */
  readonly date: string;
  readonly source: MemorySource;
}

export interface ThaiItem {
  readonly id: string;
  readonly split: Split;
  readonly memories: readonly ThaiMemory[];
  readonly question: string;
  /** Ids of the memories that answer the question; never empty. */
  readonly expectedIds: readonly string[];
  readonly category: string;
  readonly author: string;
}

export interface ThaiSet {
  /** True for a hand-made example; an example set is never locked or scored. */
  readonly example: boolean;
  readonly items: readonly ThaiItem[];
}

export type SetError =
  | { readonly kind: "not-json"; readonly cause: unknown }
  | { readonly kind: "invalid"; readonly at: string; readonly reason: string };

interface Invalid {
  readonly ok: false;
  readonly error: SetError;
}

function invalid(at: string, reason: string): Invalid {
  return err({ kind: "invalid", at, reason });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOneOf<T extends string>(value: unknown, options: readonly T[]): value is T {
  return typeof value === "string" && options.some((option) => option === value);
}

// Free text (memory text, the question) goes only to the retrievers, so any
// string is accepted.
function textField(
  record: Readonly<Record<string, unknown>>,
  key: string,
  at: string,
): Result<string, SetError> {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") {
    return invalid(`${at}.${key}`, "must be a non-empty string");
  }
  return ok(value);
}

// Ids, categories and authors reach the terminal and the results file, and
// pair results across systems; stripping control characters could merge two
// of them, so they are refused instead.
function labelField(
  record: Readonly<Record<string, unknown>>,
  key: string,
  at: string,
): Result<string, SetError> {
  const value = textField(record, key, at);
  if (!value.ok) return value;
  if (hasControlCharacters(value.value)) {
    return invalid(`${at}.${key}`, "contains control characters");
  }
  return value;
}

// Anchored and linear: fixed-width digit runs only.
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a real calendar date written as `YYYY-MM-DD`. */
export function isCalendarDate(date: string): boolean {
  const match = ISO_DATE.exec(date);
  if (match === null) return false;
  const [year, month, day] = match.slice(1).map(Number);
  if (year === undefined || month === undefined || day === undefined) return false;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

function parseMemory(value: unknown, at: string): Result<ThaiMemory, SetError> {
  if (!isRecord(value)) return invalid(at, "must be an object");
  const id = labelField(value, "id", at);
  if (!id.ok) return id;
  const text = textField(value, "text", at);
  if (!text.ok) return text;
  const date = value.date;
  if (typeof date !== "string" || !isCalendarDate(date)) {
    return invalid(`${at}.date`, "must be a calendar date written as YYYY-MM-DD");
  }
  const source = value.source;
  if (!isOneOf(source, MEMORY_SOURCES)) {
    return invalid(`${at}.source`, `must be one of ${MEMORY_SOURCES.join(", ")}`);
  }
  return ok({ id: id.value, text: text.value, date, source });
}

function parseMemories(value: unknown, at: string): Result<readonly ThaiMemory[], SetError> {
  if (!Array.isArray(value) || value.length === 0) {
    return invalid(at, "must be a non-empty array of memories");
  }
  const memories: ThaiMemory[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    const memoryAt = `${at}[${String(index)}]`;
    const memory = parseMemory(entry, memoryAt);
    if (!memory.ok) return memory;
    if (seen.has(memory.value.id)) return invalid(`${memoryAt}.id`, "duplicate memory id");
    seen.add(memory.value.id);
    memories.push(memory.value);
  }
  return ok(memories);
}

function parseExpectedIds(
  value: unknown,
  memories: readonly ThaiMemory[],
  at: string,
): Result<readonly string[], SetError> {
  if (!Array.isArray(value) || value.length === 0) {
    return invalid(at, "must be a non-empty array of memory ids");
  }
  const known = new Set(memories.map((memory) => memory.id));
  const ids: string[] = [];
  for (const [index, id] of value.entries()) {
    const idAt = `${at}[${String(index)}]`;
    if (typeof id !== "string") return invalid(idAt, "must be a string");
    if (!known.has(id)) return invalid(idAt, "is not the id of a memory in this item");
    if (ids.includes(id)) return invalid(idAt, "duplicate expected id");
    ids.push(id);
  }
  return ok(ids);
}

function parseItem(value: unknown, at: string): Result<ThaiItem, SetError> {
  if (!isRecord(value)) return invalid(at, "must be an object");
  const id = labelField(value, "id", at);
  if (!id.ok) return id;
  const split = value.split;
  if (!isOneOf(split, SPLITS)) return invalid(`${at}.split`, 'must be "tune" or "test"');
  const memories = parseMemories(value.memories, `${at}.memories`);
  if (!memories.ok) return memories;
  const question = textField(value, "question", at);
  if (!question.ok) return question;
  const expectedIds = parseExpectedIds(value.expected_ids, memories.value, `${at}.expected_ids`);
  if (!expectedIds.ok) return expectedIds;
  const category = labelField(value, "category", at);
  if (!category.ok) return category;
  const author = labelField(value, "author", at);
  if (!author.ok) return author;
  return ok({
    id: id.value,
    split,
    memories: memories.value,
    question: question.value,
    expectedIds: expectedIds.value,
    category: category.value,
    author: author.value,
  });
}

/** Parses Thai set bytes (UTF-8, optional BOM). Duplicate item ids are left to validate.ts. */
export function parseThaiSet(bytes: Buffer): Result<ThaiSet, SetError> {
  let text = bytes.toString("utf8");
  if (text.startsWith("﻿")) text = text.slice(1);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return err({ kind: "not-json", cause });
  }
  if (!isRecord(parsed)) return invalid("$", "the top level must be an object");
  if (parsed.format !== SET_FORMAT) return invalid("$.format", `must be "${SET_FORMAT}"`);
  if (parsed.version !== SET_VERSION) {
    return invalid("$.version", `must be ${String(SET_VERSION)}`);
  }
  const example = parsed.example;
  if (example !== undefined && typeof example !== "boolean") {
    return invalid("$.example", "must be a boolean when present");
  }
  if (!Array.isArray(parsed.items)) return invalid("$.items", "must be an array of items");
  const items: ThaiItem[] = [];
  for (const [index, entry] of parsed.items.entries()) {
    const item = parseItem(entry, `$.items[${String(index)}]`);
    if (!item.ok) return item;
    items.push(item.value);
  }
  return ok({ example: example === true, items });
}
