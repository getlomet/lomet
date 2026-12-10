// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { bm25Scores, createBm25Baseline, rankByBm25 } from "../../../eval/baseline/bm25.js";
import { countTerms, sessionMarkdown, type CorpusDocument } from "../../../eval/baseline/corpus.js";
import { rankByDistinctTerms } from "../../../eval/baseline/plain-files.js";
import { BM25_B, BM25_K1, gate1Baselines } from "../../../eval/config.js";
import { parseDataset, type LmeQuestion } from "../../../eval/longmemeval/load.js";
import { defaultEvalTokenizer } from "../../../eval/tokenize.js";
import { datasetBytes, syntheticDataset } from "./fixture.js";

const LOCKED = { k1: BM25_K1, b: BM25_B };

function question(index: number): LmeQuestion {
  const result = parseDataset(datasetBytes());
  const found = result.ok ? result.value[index] : undefined;
  if (found === undefined) throw new Error("fixture question missing");
  return found;
}

function documentOf(
  id: string,
  tokens: readonly string[],
  dateKey: string,
  order = 0,
): CorpusDocument {
  return { id, termCounts: countTerms(tokens), length: tokens.length, dateKey, order };
}

function baseline(contextFiles = 5) {
  return createBm25Baseline({ tokenizer: defaultEvalTokenizer(), contextFiles, ...LOCKED });
}

describe("bm25 baseline", () => {
  it("locks k1 = 1.2 and b = 0.75 in the frozen config", () => {
    const { bm25 } = gate1Baselines();
    expect([bm25.k1, bm25.b]).toEqual([1.2, 0.75]);
  });

  it("names bm25 as the claim baseline and plain-files as the floor", () => {
    const { claim, floor } = gate1Baselines();
    expect({ claim, floor }).toEqual({ claim: "bm25", floor: "plain-files" });
  });

  it("computes the textbook score for a small corpus", () => {
    // N = 2, n(a) = 1, so idf = ln(1 + 1.5 / 1.5) = ln 2. avgdl = 3, |d1| = 2,
    // so the denominator is 1 + 1.2 * (0.25 + 0.75 * 2 / 3) = 1.9.
    const scores = bm25Scores(
      new Set(["a"]),
      [documentOf("d1", ["a", "b"], "1"), documentOf("d2", ["b", "c", "c", "c"], "1")],
      LOCKED,
    );
    expect(scores[0]).toBeCloseTo((Math.LN2 * 2.2) / 1.9, 12);
    expect(scores[1]).toBe(0);
  });

  it("ranks a rare query term above a common one where plain-files cannot", () => {
    const query = new Set(["the", "zebra"]);
    const documents = [
      documentOf("rare", ["zebra", "y", "z"], "202001010000"),
      documentOf("common-1", ["the", "the", "x"], "202301010000"),
      documentOf("common-2", ["the", "w", "v"], "202302010000"),
      documentOf("common-3", ["the", "u", "t"], "202303010000"),
    ];
    expect(rankByBm25(query, documents, LOCKED)[0]).toBe("rare");
    expect(rankByDistinctTerms(query, documents)[0]).toBe("common-3");
  });

  it("scores a repeated term higher, with saturation", () => {
    const query = new Set(["bike"]);
    const scores = bm25Scores(
      query,
      [
        documentOf("three", ["bike", "bike", "bike"], "1"),
        documentOf("one", ["bike", "x", "y"], "1"),
        documentOf("none", ["x", "y", "z"], "1"),
      ],
      LOCKED,
    );
    const [three = 0, one = 0] = scores;
    expect(three).toBeGreaterThan(one);
    expect(three).toBeLessThan(3 * one);
  });

  it("ranks the shorter of two documents with the same term count first", () => {
    const documents = [
      documentOf("short", ["bike", "x"], "202001010000"),
      documentOf("long", ["bike", "x", "y", "z", "w", "v"], "202301010000"),
      documentOf("none", ["x"], "202001010000"),
    ];
    expect(rankByBm25(new Set(["bike"]), documents, LOCKED)[0]).toBe("short");
    // With no length normalization the two tie, so the newer one wins.
    expect(rankByBm25(new Set(["bike"]), documents, { k1: 1.2, b: 0 })[0]).toBe("long");
  });

  it("ignores term frequency when k1 is 0", () => {
    const documents = [
      documentOf("many", ["bike", "bike", "bike"], "202001010000"),
      documentOf("once", ["bike", "x", "y"], "202301010000"),
    ];
    expect(rankByBm25(new Set(["bike"]), documents, LOCKED)[0]).toBe("many");
    expect(rankByBm25(new Set(["bike"]), documents, { k1: 0, b: 0.75 })[0]).toBe("once");
  });

  it("breaks ties in favour of the newer document", () => {
    const ranked = rankByBm25(
      new Set(["bike"]),
      [
        documentOf("older", ["bike"], "202305200221"),
        documentOf("newer", ["bike"], "202305220000"),
        documentOf("same-date-earlier", ["bike"], "202305220000", -1),
      ],
      LOCKED,
    );
    expect(ranked).toEqual(["newer", "same-date-earlier", "older"]);
  });

  it("returns no scores for an empty haystack", () => {
    expect(bm25Scores(new Set(["bike"]), [], LOCKED)).toEqual([]);
  });

  it("is named bm25 in the results", () => {
    expect(baseline().name).toBe("bm25");
  });

  it("ranks the evidence session first for a plain English question", () => {
    expect(baseline().retrieve(question(0)).sessionIds[0]).toBe("answer_bike");
  });

  it("finds a Thai session from a query without spaces", () => {
    const top = baseline().retrieve(question(2)).sessionIds.slice(0, 2);
    expect([...top].sort()).toEqual(["answer_editor", "answer_pm"]);
  });

  it("ranks turns by turn text for turn-level metrics", () => {
    expect(baseline().retrieve(question(0)).turnIds[0]).toBe("answer_bike_1");
  });

  it("measures context as the same top files plain-files would hand over", () => {
    const one = baseline(1).retrieve(question(0));
    const bike = question(0).sessions[1];
    if (bike === undefined) throw new Error("fixture has sessions");
    expect(one.contextChars).toBe(sessionMarkdown(bike).length);
  });

  it("does not rank an answer_ session higher for the word answer", () => {
    const dataset = syntheticDataset().slice(0, 1);
    const raw = dataset[0];
    if (raw === undefined) throw new Error("fixture has questions");
    raw.question = "answer";
    const parsed = parseDataset(datasetBytes(dataset));
    if (!parsed.ok || parsed.value[0] === undefined) throw new Error("fixture must parse");
    // No file holds the word, so every score is 0 and the newest file wins.
    expect(baseline().retrieve(parsed.value[0]).sessionIds[0]).toBe("noise_helmet");
  });
});
