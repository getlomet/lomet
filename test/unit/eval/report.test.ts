// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { reportConfig, type ReportConfig } from "../../../eval/config.js";
import type { EvalSummary, LevelScores, QuestionResult } from "../../../eval/metrics.js";
import {
  buildReport,
  pairedBootstrap,
  renderReport,
  score,
  signed,
  xorshift32,
  type GateReport,
  type RunMetadata,
} from "../../../eval/report.js";

const METADATA: RunMetadata = {
  generatedAt: "2026-11-27T09:00:00.000Z",
  commit: "0123456789abcdef0123456789abcdef01234567",
  datasetSha256: "a".repeat(64),
  configSha256: "b".repeat(64),
  bundleSha256: "c".repeat(64),
  node: "v24.0.0",
  icu: "77.1",
  tokenizer: "lomet-search-words-v1+th:icu+icu:77.1",
};

/** A small bootstrap keeps these tests fast; the frozen config uses 10000. */
const CONFIG: ReportConfig = {
  ...reportConfig(),
  bootstrap: { ...reportConfig().bootstrap, resamples: 200 },
};

function level(recall5: number): LevelScores {
  return { recall5, recall10: recall5, recallAll5: recall5, recallAll10: recall5, ndcg10: recall5 };
}

function result(id: string, type: string, recall5: number, tokens = 100): QuestionResult {
  return { id, type, session: level(recall5), turn: level(recall5), contextTokens: tokens };
}

function summary(retriever: string, questions: readonly QuestionResult[]): EvalSummary {
  return {
    retriever,
    counts: {
      questions: questions.length,
      abstentionExcluded: 0,
      noEvidenceExcluded: 0,
      scored: questions.length,
      turnScored: questions.length,
    },
    means: { session: null, turn: null, contextTokens: null },
    questions,
  };
}

/** Per question: [id, type, lomet recall@5, baseline recall@5]. */
type Row = readonly [string, string, number, number];

function report(rows: readonly Row[], floorRows: readonly Row[] = rows): GateReport {
  return buildReport({
    lomet: summary(
      "lomet",
      rows.map(([id, type, lomet]) => result(id, type, lomet)),
    ),
    claim: summary(
      "bm25",
      rows.map(([id, type, , baseline]) => result(id, type, baseline)),
    ),
    floor: summary(
      "plain-files",
      floorRows.map(([id, type, , baseline]) => result(id, type, baseline)),
    ),
    config: CONFIG,
    metadata: METADATA,
  });
}

const MIXED: readonly Row[] = [
  ["q1", "temporal-reasoning", 0, 1],
  ["q2", "temporal-reasoning", 0.5, 1],
  ["q3", "multi-session", 0.5, 1],
  ["q4", "knowledge-update", 1, 1],
  ["q5", "single-session-user", 1, 0],
  ["q6", "single-session-user", 1, 0.5],
];

describe("report", () => {
  it("report lists every question type where baseline wins", () => {
    const built = report(MIXED);
    const claim = built.comparisons[0];
    expect(
      claim?.byType.filter((type) => type.outcome === "loss").map((type) => type.questionType),
    ).toEqual(["temporal-reasoning", "multi-session"]);
    const markdown = renderReport(built);
    const losses = markdown.slice(
      markdown.indexOf("### Question types where bm25 wins"),
      markdown.indexOf("### Other question types"),
    );
    expect(losses).toContain("| temporal-reasoning | 2 | 0.250 | 1.000 | -0.750 |");
    expect(losses).toContain("| multi-session | 1 | 0.500 | 1.000 | -0.500 |");
    expect(losses).not.toContain("single-session-user");
    expect(losses).not.toContain("knowledge-update");
  });

  it("lists losses first, the largest first, then ties, then wins", () => {
    const types = report(MIXED).comparisons[0]?.byType.map((type) => [
      type.questionType,
      type.outcome,
    ]);
    expect(types).toEqual([
      ["temporal-reasoning", "loss"],
      ["multi-session", "loss"],
      ["knowledge-update", "tie"],
      ["single-session-user", "win"],
    ]);
  });

  it("puts the losses section before the other question types in the markdown", () => {
    const markdown = renderReport(report(MIXED));
    expect(markdown.indexOf("### Question types where bm25 wins")).toBeLessThan(
      markdown.indexOf("### Other question types"),
    );
  });

  it("compares with the claim baseline first and the floor second", () => {
    const comparisons = report(MIXED).comparisons.map((comparison) => [
      comparison.baseline,
      comparison.role,
    ]);
    expect(comparisons).toEqual([
      ["bm25", "claim"],
      ["plain-files", "floor"],
    ]);
  });

  it("says Lomet beats the baseline only when the interval's lower bound is above 0", () => {
    const clear = report([
      ["q1", "a", 1, 0],
      ["q2", "a", 1, 0],
      ["q3", "b", 1, 0.5],
    ]);
    expect(clear.comparisons[0]?.overall.beats).toBe(true);
    const mixed = report(MIXED);
    expect(mixed.comparisons[0]?.overall.difference).toBeCloseTo(-0.5 / 6, 12);
    expect(mixed.comparisons[0]?.overall.beats).toBe(false);
  });

  it("does not claim a win from a positive mean whose interval reaches 0", () => {
    const rows: Row[] = [
      ["q1", "a", 1, 0],
      ["q2", "a", 0, 1],
      ["q3", "a", 1, 0],
    ];
    const overall = report(rows).comparisons[0]?.overall;
    expect(overall?.outcome).toBe("win");
    expect(overall?.interval?.lower).toBeLessThanOrEqual(0);
    expect(overall?.beats).toBe(false);
  });

  it("reports each system's means on every metric", () => {
    const overall = report(MIXED).comparisons[0]?.overall;
    expect(overall?.lomet).toEqual({
      sessionRecall5: 4 / 6,
      sessionRecall10: 4 / 6,
      sessionNdcg10: 4 / 6,
      turnRecall5: 4 / 6,
      contextTokens: 100,
    });
  });

  it("leaves turn recall out when no question has an evidence turn", () => {
    const noTurn = (questionResult: QuestionResult): QuestionResult => ({
      ...questionResult,
      turn: null,
    });
    const built = buildReport({
      lomet: summary("lomet", [noTurn(result("q1", "a", 1))]),
      claim: summary("bm25", [noTurn(result("q1", "a", 0))]),
      floor: summary("plain-files", [noTurn(result("q1", "a", 0))]),
      config: CONFIG,
      metadata: METADATA,
    });
    expect(built.comparisons[0]?.overall.lomet?.turnRecall5).toBeNull();
    expect(renderReport(built)).toContain("| Turn Recall@5 | n/a | n/a | n/a |");
  });

  it("refuses summaries of different questions, which would be a harness bug", () => {
    expect(() =>
      buildReport({
        lomet: summary("lomet", [result("q1", "a", 1)]),
        claim: summary("bm25", [result("q2", "a", 1)]),
        floor: summary("plain-files", [result("q1", "a", 1)]),
        config: CONFIG,
        metadata: METADATA,
      }),
    ).toThrow("bm25 did not score a question Lomet scored");
    expect(() =>
      buildReport({
        lomet: summary("lomet", [result("q1", "a", 1)]),
        claim: summary("bm25", [result("q1", "a", 1), result("q2", "a", 1)]),
        floor: summary("plain-files", [result("q1", "a", 1)]),
        config: CONFIG,
        metadata: METADATA,
      }),
    ).toThrow("bm25 scored other questions than Lomet");
    expect(() =>
      buildReport({
        lomet: summary("lomet", [result("q1", "a", 1), result("q1", "a", 1)]),
        claim: summary("bm25", [result("q1", "a", 1), result("q2", "a", 1)]),
        floor: summary("plain-files", [result("q1", "a", 1), result("q2", "a", 1)]),
        config: CONFIG,
        metadata: METADATA,
      }),
    ).toThrow("bm25 scored other questions than Lomet");
  });

  it("handles a run with no scored questions", () => {
    const empty = report([]);
    const overall = empty.comparisons[0]?.overall;
    expect(overall).toMatchObject({ questions: 0, difference: 0, interval: null, beats: false });
    expect(renderReport(empty)).toContain(
      "Lomet does not beat bm25 on session Recall@5: 0.000 (n/a) over 0 questions.",
    );
  });

  it("renders the whole report in exact text", () => {
    // Equal differences on every question make the interval exact.
    const built = report([
      ["q1", "multi-session", 1, 0.5],
      ["q2", "multi-session", 1, 0.5],
    ]);
    expect(renderReport(built)).toBe(
      [
        "# Gate 1 retrieval report",
        "",
        "Retrieval only. No reader or judge model ran, so these numbers are not answer accuracy.",
        "Compared metric: session Recall@5 over scored questions; abstention questions are left out. Intervals: paired bootstrap, 200 resamples, seed 20261126, 95%.",
        "",
        "## Run",
        "",
        "| Item | Value |",
        "| --- | --- |",
        "| Generated | 2026-11-27T09:00:00.000Z |",
        "| Commit | 0123456789abcdef0123456789abcdef01234567 |",
        `| Dataset sha256 | ${"a".repeat(64)} |`,
        `| Config sha256 | ${"b".repeat(64)} |`,
        `| Harness bundle sha256 | ${"c".repeat(64)} |`,
        "| Node | v24.0.0 |",
        "| ICU | 77.1 |",
        "| Tokenizer | lomet-search-words-v1+th:icu+icu:77.1 |",
        "",
        "## Lomet vs bm25 (claim baseline)",
        "",
        "Lomet beats bm25 on session Recall@5: +0.500 (95% CI +0.500 to +0.500) over 2 questions.",
        "",
        "### Question types where bm25 wins",
        "",
        "None.",
        "",
        "### Other question types",
        "",
        "| Question type | Questions | Lomet | bm25 | Difference | Interval |",
        "| --- | --- | --- | --- | --- | --- |",
        "| multi-session | 2 | 1.000 | 0.500 | +0.500 | 95% CI +0.500 to +0.500 |",
        "",
        "### All metrics, all question types",
        "",
        "| Metric | Lomet | bm25 | Difference |",
        "| --- | --- | --- | --- |",
        "| Session Recall@5 | 1.000 | 0.500 | +0.500 |",
        "| Session Recall@10 | 1.000 | 0.500 | +0.500 |",
        "| Session NDCG@10 | 1.000 | 0.500 | +0.500 |",
        "| Turn Recall@5 | 1.000 | 0.500 | +0.500 |",
        "| Context tokens per question | 100.0 | 100.0 |  |",
        "",
        "## Lomet vs plain-files (floor only, no claim is made against it)",
        "",
        "Lomet beats plain-files on session Recall@5: +0.500 (95% CI +0.500 to +0.500) over 2 questions.",
        "",
        "### Question types where plain-files wins",
        "",
        "None.",
        "",
        "### Other question types",
        "",
        "| Question type | Questions | Lomet | plain-files | Difference | Interval |",
        "| --- | --- | --- | --- | --- | --- |",
        "| multi-session | 2 | 1.000 | 0.500 | +0.500 | 95% CI +0.500 to +0.500 |",
        "",
        "### All metrics, all question types",
        "",
        "| Metric | Lomet | plain-files | Difference |",
        "| --- | --- | --- | --- |",
        "| Session Recall@5 | 1.000 | 0.500 | +0.500 |",
        "| Session Recall@10 | 1.000 | 0.500 | +0.500 |",
        "| Session NDCG@10 | 1.000 | 0.500 | +0.500 |",
        "| Turn Recall@5 | 1.000 | 0.500 | +0.500 |",
        "| Context tokens per question | 100.0 | 100.0 |  |",
        "",
      ].join("\n"),
    );
  });

  it("says when the commit and ICU are unknown", () => {
    const built = { ...report(MIXED), metadata: { ...METADATA, commit: null, icu: null } };
    const markdown = renderReport(built);
    expect(markdown).toContain("| Commit | unknown (HEAD could not be read) |");
    expect(markdown).toContain("| ICU | none |");
  });

  it("escapes pipes and strips control characters in question types", () => {
    const markdown = renderReport(report([["q1", "odd|type\u001b[31m\nnext", 0, 1]]));
    expect(markdown).toContain("| odd\\|type next | 1 |");
    expect(markdown).not.toContain("\u001b");
  });
});

describe("pairedBootstrap", () => {
  const differences = [0.5, -0.25, 1, 0, 0.75, -1, 0.25, 0.5];
  const options = { resamples: 1000, seed: 7, confidence: 0.95 };

  it("bootstrap is deterministic for a fixed seed", () => {
    const first = pairedBootstrap(differences, options);
    expect(pairedBootstrap(differences, options)).toEqual(first);
    expect(report(MIXED)).toEqual(report(MIXED));
  });

  it("gives another interval for another seed", () => {
    expect(pairedBootstrap(differences, { ...options, seed: 8 })).not.toEqual(
      pairedBootstrap(differences, options),
    );
  });

  it("brackets the mean difference", () => {
    const interval = pairedBootstrap(differences, options);
    const meanDifference = differences.reduce((total, value) => total + value, 0) / 8;
    expect(interval?.lower).toBeLessThan(meanDifference);
    expect(interval?.upper).toBeGreaterThan(meanDifference);
  });

  it("takes the 2.5% and 97.5% order statistics of the resample means", () => {
    // Two values, one resample each way: with 40 resamples the bounds are
    // the 2nd and 39th sorted means.
    const interval = pairedBootstrap([0, 1], { resamples: 40, seed: 3, confidence: 0.95 });
    const next = xorshift32(3);
    const means: number[] = [];
    for (let resample = 0; resample < 40; resample++) {
      const first = Math.floor(next() * 2);
      const second = Math.floor(next() * 2);
      means.push((first + second) / 2);
    }
    means.sort((left, right) => left - right);
    expect(interval).toEqual({ lower: means[1], upper: means[38] });
  });

  it("has no interval without questions", () => {
    expect(pairedBootstrap([], options)).toBeNull();
  });
});

describe("xorshift32", () => {
  it("gives numbers in [0, 1), the same for the same seed", () => {
    const first = xorshift32(42);
    const second = xorshift32(42);
    for (let draw = 0; draw < 1000; draw++) {
      const value = first();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
      expect(second()).toBe(value);
    }
  });

  it("does not get stuck at 0 with a zero seed", () => {
    const next = xorshift32(0);
    expect(next()).toBeGreaterThan(0);
  });
});

describe("number formats", () => {
  it("prints scores to three places, never as -0.000", () => {
    expect([score(0.25), score(-0.0001), score(1)]).toEqual(["0.250", "0.000", "1.000"]);
  });

  it("prints differences with a sign, and 0 without one", () => {
    expect([signed(0.25), signed(-0.5), signed(0.0001), signed(-0.0001)]).toEqual([
      "+0.250",
      "-0.500",
      "0.000",
      "0.000",
    ]);
  });
});
