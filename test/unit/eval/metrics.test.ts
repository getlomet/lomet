// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import type { LmeQuestion } from "../../../eval/longmemeval/load.js";
import { parseDataset } from "../../../eval/longmemeval/load.js";
import {
  contextTokens,
  evaluate,
  ndcgAtK,
  recallAllAtK,
  recallAtK,
} from "../../../eval/metrics.js";
import type { Retriever } from "../../../eval/retriever.js";
import { datasetBytes, syntheticDataset, type RawQuestion } from "./fixture.js";

function questions(dataset: readonly RawQuestion[] = syntheticDataset()): readonly LmeQuestion[] {
  const result = parseDataset(datasetBytes(dataset));
  if (!result.ok) throw new Error("fixture must parse");
  return result.value;
}

/** A retriever that returns the haystack in reverse order, with a fixed context size. */
const reverseRetriever: Retriever = {
  name: "reverse",
  retrieve(question) {
    const sessionIds = question.sessions.map((session) => session.id).reverse();
    const turnIds = question.sessions
      .flatMap((session) => session.turns.map((_, index) => `${session.id}_${String(index + 1)}`))
      .reverse();
    return { sessionIds, turnIds, contextChars: 10 };
  },
};

describe("eval metrics", () => {
  it("computes recall at k from answer session ids", () => {
    const ranked = ["a", "answer_1", "b", "c", "d", "answer_2"];
    const relevant = new Set(["answer_1", "answer_2"]);
    expect(recallAtK(ranked, relevant, 5)).toBe(0.5);
    expect(recallAtK(ranked, relevant, 10)).toBe(1);
  });

  it("counts recall-all only when every answer session is in the top k", () => {
    const ranked = ["a", "answer_1", "b", "c", "d", "answer_2"];
    const relevant = new Set(["answer_1", "answer_2"]);
    expect(recallAllAtK(ranked, relevant, 5)).toBe(0);
    expect(recallAllAtK(ranked, relevant, 10)).toBe(1);
  });

  it("counts a repeated id in a ranking once", () => {
    const ranked = ["a", "a", "a", "a", "a", "answer_1"];
    expect(recallAtK(ranked, new Set(["answer_1"]), 2)).toBe(1);
  });

  it("scores a perfect ranking as ndcg 1 and a later hit lower", () => {
    const relevant = new Set(["answer_1"]);
    expect(ndcgAtK(["answer_1", "a"], relevant, 10)).toBe(1);
    expect(ndcgAtK(["a", "answer_1"], relevant, 10)).toBeCloseTo(1 / Math.log2(3), 12);
    expect(ndcgAtK(["a", "b"], relevant, 10)).toBe(0);
  });

  it("normalizes ndcg by the ideal ranking of all answer sessions", () => {
    const relevant = new Set(["x", "y"]);
    const ideal = 1 + 1 / Math.log2(3);
    expect(ndcgAtK(["x", "a", "y"], relevant, 10)).toBeCloseTo((1 + 1 / Math.log2(4)) / ideal, 12);
  });

  it("scores zero when there is nothing relevant", () => {
    const none = new Set<string>();
    expect([
      recallAtK(["a"], none, 5),
      recallAllAtK(["a"], none, 5),
      ndcgAtK(["a"], none, 5),
    ]).toEqual([0, 0, 0]);
  });

  it("converts context characters to tokens with chars/4 rounded up", () => {
    expect([contextTokens(0), contextTokens(4), contextTokens(5)]).toEqual([0, 1, 2]);
  });

  it("excludes abstention questions", () => {
    const summary = evaluate(questions(), reverseRetriever);
    expect(summary.counts.abstentionExcluded).toBe(1);
    expect(summary.questions.map((question) => question.id)).toEqual(["q-bike", "q-tools"]);
  });

  it("averages session and turn metrics over scored questions", () => {
    const summary = evaluate(questions(), reverseRetriever);
    // q-bike: answer_bike is 2nd of 3; q-tools: both answer sessions are in the top 3.
    expect(summary.means.session?.recall5).toBe(1);
    expect(summary.means.session?.ndcg10).toBeCloseTo(
      (1 / Math.log2(3) + (1 + 1 / Math.log2(4)) / (1 + 1 / Math.log2(3))) / 2,
      12,
    );
    expect(summary.counts.turnScored).toBe(2);
    expect(summary.means.contextTokens).toBe(3);
  });

  it("leaves turn metrics out for a question with no has_answer turn", () => {
    const dataset = syntheticDataset().slice(0, 1);
    for (const session of dataset[0]?.haystack_sessions ?? []) {
      for (const turn of session) delete turn.has_answer;
    }
    const summary = evaluate(questions(dataset), reverseRetriever);
    expect(summary.questions[0]?.turn).toBeNull();
    expect(summary.means.turn).toBeNull();
  });

  it("skips a non-abstention question with no answer session", () => {
    const dataset = syntheticDataset().slice(0, 1);
    const question = dataset[0];
    if (question === undefined) throw new Error("fixture has questions");
    question.answer_session_ids = [];
    const summary = evaluate(questions(dataset), reverseRetriever);
    expect(summary.counts).toEqual({
      questions: 1,
      abstentionExcluded: 0,
      noEvidenceExcluded: 1,
      scored: 0,
      turnScored: 0,
    });
    expect(summary.means).toEqual({ session: null, turn: null, contextTokens: null });
  });
});
