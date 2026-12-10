// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import {
  countTerms,
  dateSortKey,
  sessionMarkdown,
  type CorpusDocument,
} from "../../../eval/baseline/corpus.js";
import {
  createPlainFilesBaseline,
  rankByDistinctTerms,
} from "../../../eval/baseline/plain-files.js";
import { parseDataset, type LmeQuestion } from "../../../eval/longmemeval/load.js";
import { createEvalTokenizer, defaultEvalTokenizer } from "../../../eval/tokenize.js";
import { datasetBytes, syntheticDataset } from "./fixture.js";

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

describe("plain-files baseline", () => {
  it("baseline ranks files by distinct query terms", () => {
    const query = new Set(["bike", "blue"]);
    const ranked = rankByDistinctTerms(query, [
      documentOf("one-term", ["bike"], "202301010000"),
      documentOf("two-terms", ["bike", "blue", "paint"], "202001010000"),
      documentOf("no-terms", ["weather"], "202401010000"),
    ]);
    expect(ranked).toEqual(["two-terms", "one-term", "no-terms"]);
  });

  it("counts a term repeated in a file only once", () => {
    const tokenizer = createEvalTokenizer(null);
    const baseline = createPlainFilesBaseline({ tokenizer, contextFiles: 5 });
    const dataset = syntheticDataset().slice(0, 1);
    const raw = dataset[0];
    if (raw === undefined) throw new Error("fixture has questions");
    raw.question = "bike blue";
    raw.haystack_sessions = [
      [{ role: "user", content: "bike bike bike bike bike" }],
      [{ role: "user", content: "a blue bike", has_answer: true }],
      [{ role: "user", content: "nothing here" }],
    ];
    const parsed = parseDataset(datasetBytes(dataset));
    if (!parsed.ok || parsed.value[0] === undefined) throw new Error("fixture must parse");
    expect(baseline.retrieve(parsed.value[0]).sessionIds[0]).toBe("answer_bike");
  });

  it("breaks ties in favour of the newer file", () => {
    const ranked = rankByDistinctTerms(new Set(["bike"]), [
      documentOf("older", ["bike"], "202305200221"),
      documentOf("newer", ["bike"], "202305220000"),
      documentOf("same-date-earlier", ["bike"], "202305220000", -1),
    ]);
    expect(ranked).toEqual(["newer", "same-date-earlier", "older"]);
  });

  it("ranks the evidence session first for a plain English question", () => {
    const baseline = createPlainFilesBaseline({
      tokenizer: defaultEvalTokenizer(),
      contextFiles: 5,
    });
    expect(baseline.retrieve(question(0)).sessionIds[0]).toBe("answer_bike");
  });

  it("finds a Thai session from a query without spaces", () => {
    const baseline = createPlainFilesBaseline({
      tokenizer: defaultEvalTokenizer(),
      contextFiles: 5,
    });
    const top = baseline.retrieve(question(2)).sessionIds.slice(0, 2);
    expect([...top].sort()).toEqual(["answer_editor", "answer_pm"]);
  });

  it("ranks turns with the same scoring for turn-level metrics", () => {
    const baseline = createPlainFilesBaseline({
      tokenizer: defaultEvalTokenizer(),
      contextFiles: 5,
    });
    expect(baseline.retrieve(question(0)).turnIds[0]).toBe("answer_bike_1");
  });

  it("measures context as the top files handed to a reader", () => {
    const tokenizer = defaultEvalTokenizer();
    const one = createPlainFilesBaseline({ tokenizer, contextFiles: 1 }).retrieve(question(0));
    const bike = question(0).sessions[1];
    if (bike === undefined) throw new Error("fixture has sessions");
    expect(one.contextChars).toBe(sessionMarkdown(bike).length);
    const all = createPlainFilesBaseline({ tokenizer, contextFiles: 10 }).retrieve(question(0));
    const total = question(0).sessions.reduce(
      (sum, session) => sum + sessionMarkdown(session).length,
      0,
    );
    expect(all.contextChars).toBe(total);
  });

  it("keeps session ids out of the file text", () => {
    const bike = question(0).sessions[1];
    if (bike === undefined) throw new Error("fixture has sessions");
    expect(sessionMarkdown(bike)).not.toContain("answer_bike");
    expect(sessionMarkdown(bike)).toContain("**user:** I painted my bike blue");
  });

  it("does not rank an answer_ session higher for the word answer", () => {
    const baseline = createPlainFilesBaseline({
      tokenizer: createEvalTokenizer(null),
      contextFiles: 5,
    });
    const dataset = syntheticDataset().slice(0, 1);
    const raw = dataset[0];
    if (raw === undefined) throw new Error("fixture has questions");
    raw.question = "answer";
    const parsed = parseDataset(datasetBytes(dataset));
    if (!parsed.ok || parsed.value[0] === undefined) throw new Error("fixture must parse");
    // No file holds the word, so the newest file wins the tie.
    expect(baseline.retrieve(parsed.value[0]).sessionIds[0]).toBe("noise_helmet");
  });

  it("turns a LongMemEval date into a sortable key", () => {
    expect(dateSortKey("2023/05/20 (Sat) 02:21")).toBe("202305200221");
    expect(dateSortKey("May 20, 2023")).toBe("");
  });

  it("rejects a 100000-char adversarial date in under 250 ms", () => {
    const input = `2023/05/20 (Sat) ${"0".repeat(100_000)}`;
    const start = performance.now();
    expect(dateSortKey(input)).toBe("");
    expect(performance.now() - start).toBeLessThan(timeBudgetMs(250));
  });
});
