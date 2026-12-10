// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Loads a LongMemEval (cleaned) dataset file from a path the user gives with
// --data. The file is read once; the same bytes are hashed and parsed, so the
// lock check and the run see identical data. Nothing is copied anywhere.
// Shape checks are hand-written; unknown fields are ignored.
//
// The published LongMemEval_S cleaned file repeats a few haystack sessions
// within one question: the same session id, with identical turns, at two
// positions and two dates (13 of 500 questions at revision 98d7416, none of
// them an evidence session). Such a repeat is kept once, at its first
// position and date, for every system alike, so no system ranks one session
// twice. A repeated id whose turns differ is still refused: there is no safe
// way to pick one. The rule is frozen in the config (DUPLICATE_SESSION_RULE).

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { hasControlCharacters } from "../../src/core/sanitize.js";
import { err, ok, type Result } from "../result.js";

export interface LmeTurn {
  readonly role: string;
  readonly content: string;
  /** LongMemEval marks evidence turns with `has_answer: true`. */
  readonly hasAnswer: boolean;
}

export interface LmeSession {
  readonly id: string;
  /** As written in the dataset, for example "2023/05/20 (Sat) 02:21". */
  readonly date: string;
  readonly turns: readonly LmeTurn[];
}

export interface LmeQuestion {
  readonly id: string;
  readonly type: string;
  readonly question: string;
  readonly questionDate: string | null;
  readonly sessions: readonly LmeSession[];
  readonly answerSessionIds: readonly string[];
  /** LongMemEval abstention questions have ids ending in `_abs`. */
  readonly isAbstention: boolean;
}

export interface DatasetBytes {
  readonly bytes: Buffer;
  readonly sha256: string;
}

export type DatasetError =
  | { readonly kind: "unreadable"; readonly path: string; readonly cause: unknown }
  | { readonly kind: "not-json"; readonly cause: unknown }
  | { readonly kind: "invalid"; readonly at: string; readonly reason: string };

const ABSTENTION_SUFFIX = "_abs";

/** How a repeated haystack session is handled; frozen in the Gate 1 config. */
export const DUPLICATE_SESSION_RULE =
  "a session id repeated within one question with identical turns is kept once, at its first position and date; a repeat whose turns differ is refused";

function sameTurns(left: readonly LmeTurn[], right: readonly LmeTurn[]): boolean {
  return (
    left.length === right.length &&
    left.every((turn, index) => {
      const other = right[index];
      return (
        turn.role === other?.role &&
        turn.content === other.content &&
        turn.hasAnswer === other.hasAnswer
      );
    })
  );
}

export function sha256Hex(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Reads the dataset file and hashes its bytes. */
export function readDatasetBytes(datasetPath: string): Result<DatasetBytes, DatasetError> {
  try {
    const bytes = readFileSync(datasetPath);
    return ok({ bytes, sha256: sha256Hex(bytes) });
  } catch (cause) {
    return err({ kind: "unreadable", path: datasetPath, cause });
  }
}

/** The turn id used for turn-level metrics: the session id and the 1-based turn number. */
export function turnId(sessionId: string, turnIndex: number): string {
  return `${sessionId}_${String(turnIndex + 1)}`;
}

/** Ids of the turns marked `has_answer`, across all sessions of a question. */
export function answerTurnIds(question: LmeQuestion): readonly string[] {
  const ids: string[] = [];
  for (const session of question.sessions) {
    session.turns.forEach((turn, index) => {
      if (turn.hasAnswer) ids.push(turnId(session.id, index));
    });
  }
  return ids;
}

/** Parses dataset bytes (UTF-8, optional BOM) into questions. */
export function parseDataset(bytes: Buffer): Result<readonly LmeQuestion[], DatasetError> {
  let text = bytes.toString("utf8");
  if (text.startsWith("﻿")) text = text.slice(1);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return err({ kind: "not-json", cause });
  }
  if (!Array.isArray(parsed)) return invalid("$", "the top level must be an array of questions");
  const questions: LmeQuestion[] = [];
  const seenIds = new Set<string>();
  for (const [index, entry] of parsed.entries()) {
    const question = parseQuestion(entry, `$[${String(index)}]`);
    if (!question.ok) return question;
    if (seenIds.has(question.value.id)) {
      return invalid(`$[${String(index)}].question_id`, "duplicate question id");
    }
    seenIds.add(question.value.id);
    questions.push(question.value);
  }
  return ok(questions);
}

interface Invalid {
  readonly ok: false;
  readonly error: DatasetError;
}

function invalid(at: string, reason: string): Invalid {
  return err({ kind: "invalid", at, reason });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(
  record: Readonly<Record<string, unknown>>,
  key: string,
  at: string,
): Result<string, DatasetError> {
  const value = record[key];
  return typeof value === "string" ? ok(value) : invalid(`${at}.${key}`, "must be a string");
}

function stringArrayField(
  record: Readonly<Record<string, unknown>>,
  key: string,
  at: string,
): Result<readonly string[], DatasetError> {
  const value = record[key];
  if (!Array.isArray(value)) return invalid(`${at}.${key}`, "must be an array of strings");
  const strings: string[] = [];
  for (const [index, item] of value.entries()) {
    if (typeof item !== "string")
      return invalid(`${at}.${key}[${String(index)}]`, "must be a string");
    strings.push(item);
  }
  return ok(strings);
}

function parseQuestion(entry: unknown, at: string): Result<LmeQuestion, DatasetError> {
  if (!isRecord(entry)) return invalid(at, "must be an object");
  const id = stringField(entry, "question_id", at);
  if (!id.ok) return id;
  const type = stringField(entry, "question_type", at);
  if (!type.ok) return type;
  // Ids and types reach the terminal and pair results across systems;
  // stripping control characters could merge two ids, so they are refused.
  if (hasControlCharacters(id.value)) {
    return invalid(`${at}.question_id`, "contains control characters");
  }
  if (hasControlCharacters(type.value)) {
    return invalid(`${at}.question_type`, "contains control characters");
  }
  const question = stringField(entry, "question", at);
  if (!question.ok) return question;
  const rawDate = entry.question_date;
  if (rawDate !== undefined && typeof rawDate !== "string") {
    return invalid(`${at}.question_date`, "must be a string when present");
  }
  const sessionIds = stringArrayField(entry, "haystack_session_ids", at);
  if (!sessionIds.ok) return sessionIds;
  const dates = stringArrayField(entry, "haystack_dates", at);
  if (!dates.ok) return dates;
  const answerSessionIds = stringArrayField(entry, "answer_session_ids", at);
  if (!answerSessionIds.ok) return answerSessionIds;
  const sessions = parseSessions(entry.haystack_sessions, sessionIds.value, dates.value, at);
  if (!sessions.ok) return sessions;
  const known = new Set(sessionIds.value);
  for (const [index, answerId] of answerSessionIds.value.entries()) {
    if (!known.has(answerId)) {
      return invalid(
        `${at}.answer_session_ids[${String(index)}]`,
        "is not in haystack_session_ids",
      );
    }
  }
  return ok({
    id: id.value,
    type: type.value,
    question: question.value,
    questionDate: rawDate ?? null,
    sessions: sessions.value,
    answerSessionIds: answerSessionIds.value,
    isAbstention: id.value.endsWith(ABSTENTION_SUFFIX),
  });
}

function parseSessions(
  value: unknown,
  sessionIds: readonly string[],
  dates: readonly string[],
  at: string,
): Result<readonly LmeSession[], DatasetError> {
  const sessionsAt = `${at}.haystack_sessions`;
  if (!Array.isArray(value)) return invalid(sessionsAt, "must be an array of sessions");
  if (value.length !== sessionIds.length || dates.length !== sessionIds.length) {
    return invalid(
      sessionsAt,
      "haystack_sessions, haystack_session_ids and haystack_dates must have the same length",
    );
  }
  const seen = new Map<string, LmeSession>();
  const sessions: LmeSession[] = [];
  for (const [index, rawSession] of value.entries()) {
    const sessionAt = `${sessionsAt}[${String(index)}]`;
    const id = sessionIds[index];
    const date = dates[index];
    if (id === undefined || date === undefined) return invalid(sessionAt, "has no id or date");
    if (!Array.isArray(rawSession)) return invalid(sessionAt, "must be an array of turns");
    const turns: LmeTurn[] = [];
    for (const [turnIndex, rawTurn] of rawSession.entries()) {
      const turn = parseTurn(rawTurn, `${sessionAt}[${String(turnIndex)}]`);
      if (!turn.ok) return turn;
      turns.push(turn.value);
    }
    const first = seen.get(id);
    if (first !== undefined) {
      if (!sameTurns(first.turns, turns)) {
        return invalid(
          `${at}.haystack_session_ids[${String(index)}]`,
          "duplicate session id with different turns",
        );
      }
      continue;
    }
    const session = { id, date, turns };
    seen.set(id, session);
    sessions.push(session);
  }
  return ok(sessions);
}

function parseTurn(value: unknown, at: string): Result<LmeTurn, DatasetError> {
  if (!isRecord(value)) return invalid(at, "must be an object");
  const role = stringField(value, "role", at);
  if (!role.ok) return role;
  const content = stringField(value, "content", at);
  if (!content.ok) return content;
  const hasAnswer = value.has_answer;
  if (hasAnswer !== undefined && typeof hasAnswer !== "boolean") {
    return invalid(`${at}.has_answer`, "must be a boolean when present");
  }
  return ok({ role: role.value, content: content.value, hasAnswer: hasAnswer === true });
}
