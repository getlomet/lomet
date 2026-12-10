// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import type { ThaiQuery } from "../../../../eval/thai/as-question.js";
import { THRESHOLDS as thresholds } from "../../../../eval/thai/lock.js";
import { parseThaiSet, SPLITS, type ThaiItem } from "../../../../eval/thai/schema.js";
import { gateVerdict, scoreSplit, type SplitScore } from "../../../../eval/thai/score.js";
import { exampleSet, scriptedRetriever, setBytes } from "./fixture.js";

const memoryIds = (query: ThaiQuery): readonly string[] =>
  query.memories.map((memory) => memory.id);

function exampleItems(): readonly ThaiItem[] {
  const result = parseThaiSet(setBytes(exampleSet()));
  if (!result.ok) throw new Error("fixture must parse");
  return result.value.items;
}

function score(hits: number, items: number, retriever = "lomet"): SplitScore {
  return {
    retriever,
    split: "test",
    items,
    top5Hits: hits,
    top5HitRate: hits / items,
    summary: {
      retriever,
      counts: {
        questions: items,
        abstentionExcluded: 0,
        noEvidenceExcluded: 0,
        scored: items,
        turnScored: 0,
      },
      means: { session: null, turn: null, contextTokens: null },
      questions: [],
    },
  };
}

describe("thai scoring", () => {
  it("reports top-5 hit rate per split", () => {
    const retriever = scriptedRetriever("fake", new Set(["example-1", "example-3"]));
    const scores = SPLITS.map((split) => scoreSplit(exampleItems(), split, retriever));
    expect(
      scores.map(({ split, items, top5Hits, top5HitRate }) => ({
        split,
        items,
        top5Hits,
        top5HitRate,
      })),
    ).toEqual([
      { split: "tune", items: 2, top5Hits: 1, top5HitRate: 0.5 },
      { split: "test", items: 1, top5Hits: 1, top5HitRate: 1 },
    ]);
  });

  it("keeps the full retrieval summary, with item ids and categories", () => {
    const retriever = scriptedRetriever("fake", new Set(["example-1"]));
    const tune = scoreSplit(exampleItems(), "tune", retriever);
    expect(tune.retriever).toBe("fake");
    expect(tune.summary.questions.map((result) => [result.id, result.type])).toEqual([
      ["example-1", "example-preference"],
      ["example-2", "example-fact"],
    ]);
  });

  it("gives the system under test each item with its memory sources", () => {
    const seen: ThaiQuery[] = [];
    scoreSplit(exampleItems(), "tune", scriptedRetriever("fake", new Set(), seen));
    expect(seen.map((query) => query.memories.map((memory) => memory.source))).toEqual([
      ["user_typed", "user_stated"],
      ["user_typed", "ai_inferred"],
    ]);
  });

  it("never shows the system under test the expected ids or the author", () => {
    const seen: ThaiQuery[] = [];
    scoreSplit(exampleItems(), "test", scriptedRetriever("fake", new Set(), seen));
    expect(seen.map((query) => Object.keys(query))).toEqual([["id", "question", "memories"]]);
  });

  it("counts an item as a hit only when every expected memory is in the top 5", () => {
    const halfRight = {
      name: "half",
      retrieve: (query: ThaiQuery) => ({
        sessionIds: memoryIds(query).slice(0, 1),
        turnIds: [],
        contextChars: 0,
      }),
    };
    const test = scoreSplit(exampleItems(), "test", halfRight);
    expect(test.top5Hits).toBe(0);
    expect(test.summary.means.session?.recall5).toBe(0.5);
  });

  it("counts an expected memory ranked sixth as a miss", () => {
    const sixth = {
      name: "sixth",
      retrieve: (query: ThaiQuery) => ({
        sessionIds: ["x1", "x2", "x3", "x4", "x5", ...memoryIds(query)],
        turnIds: [],
        contextChars: 0,
      }),
    };
    expect(scoreSplit(exampleItems(), "tune", sixth).top5Hits).toBe(0);
  });

  it("scores an empty split as zero items", () => {
    const tuneOnly = exampleItems().filter((item) => item.split === "tune");
    const test = scoreSplit(tuneOnly, "test", scriptedRetriever("fake", new Set()));
    expect([test.items, test.top5HitRate]).toEqual([0, 0]);
  });
});

describe("thai gate", () => {
  it("passes at exactly 80% and exactly 10 points over the baseline", () => {
    const verdict = gateVerdict(score(80, 100), score(70, 100, "plain-files"), thresholds);
    expect(verdict).toEqual({ passed: true, hitRateMet: true, marginMet: true, thresholds });
  });

  it("passes 8 of 10 against 7 of 10, where float subtraction would fall short", () => {
    expect(gateVerdict(score(8, 10), score(7, 10, "plain-files"), thresholds).passed).toBe(true);
  });

  it("fails below an 80% top-5 hit rate", () => {
    const verdict = gateVerdict(score(79, 100), score(0, 100, "plain-files"), thresholds);
    expect([verdict.passed, verdict.hitRateMet, verdict.marginMet]).toEqual([false, false, true]);
  });

  it("fails when the lead over the baseline is under 10 points", () => {
    const verdict = gateVerdict(score(90, 100), score(81, 100, "plain-files"), thresholds);
    expect([verdict.passed, verdict.hitRateMet, verdict.marginMet]).toEqual([false, true, false]);
  });

  it("refuses to compare scores of different sizes", () => {
    expect(() => gateVerdict(score(8, 10), score(8, 11), thresholds)).toThrow();
    expect(() => gateVerdict(score(0, 0), score(0, 0), thresholds)).toThrow();
  });
});
