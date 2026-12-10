// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Shapes a Thai item as a LongMemEval question, so the retrieval metrics
// and the baseline run on the Thai set unchanged. Each memory becomes one session
// with one user turn, dated at 00:00 of its day; the expected memories are
// the answer sessions. Memory order is kept, so on the same day a later
// memory counts as newer (the baseline's tie rule).
//
// The system under test gets the whole item instead (ThaiRetriever), so it
// sees each memory's source. How a source maps to a card (trust, status) is
// Lomet's choice and is frozen with its parameters (params-lock.ts).

import type { LmeQuestion, LmeSession } from "../longmemeval/load.js";
import type { Retrieval, Retriever } from "../retriever.js";
import type { ThaiItem, ThaiMemory } from "./schema.js";

/** Written into the frozen config, so a change here changes the lock. */
export const ADAPTER_DEFINITION =
  "the system under test gets each item with its memory sources; the baseline gets each memory as one session with one user turn, dated at 00:00 of its day, and ignores sources; expected memories are the answer sessions";

/**
 * What a system under test sees of an item: never the expected ids or the
 * author, so an adapter cannot read the answers by mistake.
 */
export interface ThaiQuery {
  readonly id: string;
  readonly question: string;
  readonly memories: readonly ThaiMemory[];
}

/** A system scored on the Thai set. Retrieval ids are memory ids. */
export interface ThaiRetriever {
  readonly name: string;
  retrieve(query: ThaiQuery): Retrieval;
}

export function itemQuery(item: ThaiItem): ThaiQuery {
  return { id: item.id, question: item.question, memories: item.memories };
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** `2026-10-01` as LongMemEval writes dates: `2026/10/01 (Thu) 00:00`. */
export function toLmeDate(isoDate: string): string {
  const [year = 0, month = 1, day = 1] = isoDate.split("-").map(Number);
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] ?? "Sun";
  return `${isoDate.split("-").join("/")} (${weekday}) 00:00`;
}

function memorySession(memory: ThaiMemory, expected: ReadonlySet<string>): LmeSession {
  return {
    id: memory.id,
    date: toLmeDate(memory.date),
    turns: [{ role: "user", content: memory.text, hasAnswer: expected.has(memory.id) }],
  };
}

function asQuestion(query: ThaiQuery, type: string, expectedIds: readonly string[]): LmeQuestion {
  const expected = new Set(expectedIds);
  return {
    id: query.id,
    type,
    question: query.question,
    questionDate: null,
    sessions: query.memories.map((memory) => memorySession(memory, expected)),
    answerSessionIds: expectedIds,
    isAbstention: false,
  };
}

/** The scored form, answers included, for the retrieval metrics. */
export function itemAsQuestion(item: ThaiItem): LmeQuestion {
  return asQuestion(itemQuery(item), item.category, item.expectedIds);
}

/**
 * Runs a LongMemEval retriever, such as the baseline, on Thai queries. It
 * gets a question with no answer sessions and no turn marked as an answer.
 */
export function fromLmeRetriever(retriever: Retriever): ThaiRetriever {
  return {
    name: retriever.name,
    retrieve: (query) => retriever.retrieve(asQuestion(query, "", [])),
  };
}
