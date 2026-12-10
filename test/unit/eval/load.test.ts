// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  answerTurnIds,
  parseDataset,
  readDatasetBytes,
  sha256Hex,
  turnId,
  type DatasetError,
  type LmeQuestion,
} from "../../../eval/longmemeval/load.js";
import type { Result } from "../../../eval/result.js";
import { datasetBytes, syntheticDataset, tempDir, writeDataset } from "./fixture.js";

function parsed(): readonly LmeQuestion[] {
  const result = parseDataset(datasetBytes());
  if (!result.ok) throw new Error("fixture must parse");
  return result.value;
}

function invalidAt(result: Result<unknown, DatasetError>): string {
  if (result.ok || result.error.kind !== "invalid") throw new Error("expected an invalid dataset");
  return `${result.error.at} ${result.error.reason}`;
}

function parseValue(value: unknown): Result<readonly LmeQuestion[], DatasetError> {
  return parseDataset(Buffer.from(JSON.stringify(value), "utf8"));
}

describe("LongMemEval loader", () => {
  it("reads every question with its sessions in order", () => {
    const questions = parsed();
    expect(questions.map((question) => question.id)).toEqual(["q-bike", "q-pet_abs", "q-tools"]);
    expect(questions[0]?.sessions.map((session) => session.id)).toEqual([
      "noise_weather",
      "answer_bike",
      "noise_helmet",
    ]);
    expect(questions[0]?.sessions[1]?.date).toBe("2023/05/20 (Sat) 02:21");
  });

  it("marks only ids ending in _abs as abstention", () => {
    expect(parsed().map((question) => question.isAbstention)).toEqual([false, true, false]);
  });

  it("lists the turns marked has_answer as 1-based turn ids", () => {
    const tools = parsed()[2];
    if (tools === undefined) throw new Error("fixture has three questions");
    expect(answerTurnIds(tools)).toEqual(["answer_pm_1", "answer_editor_1"]);
    expect(turnId("s", 0)).toBe("s_1");
  });

  it("accepts a UTF-8 byte order mark", () => {
    const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), datasetBytes()]);
    expect(parseDataset(withBom).ok).toBe(true);
  });

  it("treats a missing question_date as null", () => {
    const dataset: Partial<ReturnType<typeof syntheticDataset>[number]>[] = syntheticDataset();
    delete dataset[0]?.question_date;
    const result = parseValue(dataset);
    expect(result.ok && result.value[0]?.questionDate).toBeNull();
  });

  it("rejects text that is not JSON", () => {
    const result = parseDataset(Buffer.from("{not json", "utf8"));
    expect(!result.ok && result.error.kind).toBe("not-json");
  });

  it("rejects a top level that is not an array", () => {
    expect(invalidAt(parseValue({ questions: [] }))).toBe(
      "$ the top level must be an array of questions",
    );
  });

  it("names the path of a missing field", () => {
    const dataset: Partial<ReturnType<typeof syntheticDataset>[number]>[] = syntheticDataset();
    delete dataset[2]?.question;
    expect(invalidAt(parseValue(dataset))).toBe("$[2].question must be a string");
  });

  it("rejects a question that is not an object", () => {
    expect(invalidAt(parseValue([42]))).toBe("$[0] must be an object");
  });

  it("rejects a non-string entry in a string list", () => {
    const dataset: unknown[] = syntheticDataset();
    dataset[0] = { ...syntheticDataset()[0], answer_session_ids: [7] };
    expect(invalidAt(parseValue(dataset))).toBe("$[0].answer_session_ids[0] must be a string");
  });

  it("rejects sessions, ids and dates of different lengths", () => {
    const dataset = syntheticDataset();
    dataset[0]?.haystack_dates.pop();
    expect(invalidAt(parseValue(dataset))).toContain("must have the same length");
  });

  it("rejects an answer session that is not in the haystack", () => {
    const dataset = syntheticDataset();
    dataset[0]?.answer_session_ids.push("answer_missing");
    expect(invalidAt(parseValue(dataset))).toBe(
      "$[0].answer_session_ids[1] is not in haystack_session_ids",
    );
  });

  it("rejects control characters in a question id or type", () => {
    const dataset = syntheticDataset();
    const question = dataset[0];
    if (question === undefined) throw new Error("fixture has questions");
    question.question_id = "q\u009b31m-bike";
    expect(invalidAt(parseValue(dataset))).toBe("$[0].question_id contains control characters");
    question.question_id = "q-bike";
    question.question_type = "single\u001b[2J";
    expect(invalidAt(parseValue(dataset))).toBe("$[0].question_type contains control characters");
  });

  it("rejects duplicate question ids", () => {
    const first = syntheticDataset()[0];
    expect(invalidAt(parseValue([first, first]))).toBe("$[1].question_id duplicate question id");
  });

  it("rejects a repeated session id whose turns differ", () => {
    const dataset = syntheticDataset();
    const question = dataset[0];
    if (question === undefined) throw new Error("fixture has questions");
    question.haystack_session_ids[2] = "noise_weather";
    expect(invalidAt(parseValue(dataset))).toBe(
      "$[0].haystack_session_ids[2] duplicate session id with different turns",
    );
  });

  it("keeps a session repeated with identical turns once, at its first position and date", () => {
    const dataset = syntheticDataset();
    const question = dataset[0];
    if (question === undefined) throw new Error("fixture has questions");
    const firstId = question.haystack_session_ids[0] ?? "";
    const firstDate = question.haystack_dates[0] ?? "";
    question.haystack_session_ids.push(firstId);
    question.haystack_dates.push("2099/01/01 (Thu) 00:00");
    question.haystack_sessions.push(structuredClone(question.haystack_sessions[0] ?? []));
    const result = parseValue(dataset);
    if (!result.ok) throw new Error("a repeat with identical turns must parse");
    const sessions = result.value[0]?.sessions ?? [];
    expect(sessions.map((session) => session.id)).toEqual(
      question.haystack_session_ids.slice(0, -1),
    );
    expect(sessions[0]?.date).toBe(firstDate);
  });

  it("refuses a repeat that differs only in has_answer", () => {
    const dataset = syntheticDataset();
    const question = dataset[0];
    if (question === undefined) throw new Error("fixture has questions");
    const copy = structuredClone(question.haystack_sessions[0] ?? []);
    const turn = copy[0];
    if (turn === undefined) throw new Error("fixture session has turns");
    turn.has_answer = turn.has_answer !== true;
    question.haystack_session_ids.push(question.haystack_session_ids[0] ?? "");
    question.haystack_dates.push("2099/01/01 (Thu) 00:00");
    question.haystack_sessions.push(copy);
    expect(invalidAt(parseValue(dataset))).toBe(
      `$[0].haystack_session_ids[${String(question.haystack_session_ids.length - 1)}] duplicate session id with different turns`,
    );
  });

  it("rejects a session that is not a list of turns", () => {
    const dataset: unknown[] = syntheticDataset();
    const question = syntheticDataset()[1];
    dataset[1] = { ...question, haystack_sessions: ["text"] };
    expect(invalidAt(parseValue(dataset))).toBe(
      "$[1].haystack_sessions[0] must be an array of turns",
    );
  });

  it("rejects haystack_sessions that is not a list", () => {
    const dataset: unknown[] = syntheticDataset();
    dataset[1] = { ...syntheticDataset()[1], haystack_sessions: {} };
    expect(invalidAt(parseValue(dataset))).toBe(
      "$[1].haystack_sessions must be an array of sessions",
    );
  });

  it("rejects a turn that is not an object or lacks content", () => {
    const dataset: unknown[] = syntheticDataset();
    dataset[1] = { ...syntheticDataset()[1], haystack_sessions: [[null]] };
    expect(invalidAt(parseValue(dataset))).toBe("$[1].haystack_sessions[0][0] must be an object");
    dataset[1] = { ...syntheticDataset()[1], haystack_sessions: [[{ role: "user" }]] };
    expect(invalidAt(parseValue(dataset))).toBe(
      "$[1].haystack_sessions[0][0].content must be a string",
    );
  });

  it("rejects has_answer and question_date of the wrong type", () => {
    const dataset: unknown[] = syntheticDataset();
    dataset[1] = {
      ...syntheticDataset()[1],
      haystack_sessions: [[{ role: "user", content: "x", has_answer: "yes" }]],
    };
    expect(invalidAt(parseValue(dataset))).toBe(
      "$[1].haystack_sessions[0][0].has_answer must be a boolean when present",
    );
    dataset[1] = { ...syntheticDataset()[1], question_date: 20230530 };
    expect(invalidAt(parseValue(dataset))).toBe("$[1].question_date must be a string when present");
  });

  it("hashes the exact bytes of the dataset file", () => {
    const datasetPath = writeDataset();
    const result = readDatasetBytes(datasetPath);
    expect(result.ok && result.value.sha256).toBe(sha256Hex(fs.readFileSync(datasetPath)));
  });

  it("reports a dataset file that cannot be read", () => {
    const missing = path.join(tempDir("missing"), "absent.json");
    const result = readDatasetBytes(missing);
    expect(!result.ok && result.error.kind).toBe("unreadable");
  });
});
