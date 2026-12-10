// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Gate 1 report (docs/eval/gate1.md). It compares
// Lomet with each baseline, the claim baseline (BM25) first and the floor
// (plain-files) second, overall and per question type. Question types where
// the baseline wins come first. Each difference has a paired bootstrap
// interval from a seeded generator, so the same results always give the same
// report. The run metadata says which commit, lock, Node and ICU made it.
//
// The report holds question types, counts and numbers only, never question
// ids or dataset text, so it can be published as it is.

import { stripControlCharacters } from "../src/core/sanitize.js";
import type { ReportConfig } from "./config.js";
import { reportMessages } from "./messages.js";
import type { EvalSummary, QuestionResult } from "./metrics.js";

/** Means of the metrics the report shows, over one set of questions. */
export interface SystemMeans {
  readonly sessionRecall5: number;
  readonly sessionRecall10: number;
  readonly sessionNdcg10: number;
  /** Null when none of the questions has a turn marked `has_answer`. */
  readonly turnRecall5: number | null;
  readonly contextTokens: number;
}

export interface Interval {
  readonly lower: number;
  readonly upper: number;
}

export type Outcome = "loss" | "tie" | "win";

export interface Comparison {
  /** Null for all question types together. */
  readonly questionType: string | null;
  readonly questions: number;
  readonly lomet: SystemMeans | null;
  readonly baseline: SystemMeans | null;
  /** Mean of Lomet minus baseline on the compared metric; 0 with no questions. */
  readonly difference: number;
  /** Null when there are no questions to resample. */
  readonly interval: Interval | null;
  readonly outcome: Outcome;
  /** The difference and the interval's lower bound are both above 0. */
  readonly beats: boolean;
}

export interface BaselineComparison {
  readonly baseline: string;
  readonly role: "claim" | "floor";
  readonly overall: Comparison;
  /** Losses first (largest first), then ties, then wins (smallest first). */
  readonly byType: readonly Comparison[];
}

export interface RunMetadata {
  readonly generatedAt: string;
  /** The checked-out commit, or null when HEAD could not be read. */
  readonly commit: string | null;
  readonly datasetSha256: string;
  readonly configSha256: string;
  readonly bundleSha256: string;
  readonly node: string;
  readonly icu: string | null;
  readonly tokenizer: string;
}

export interface GateReport {
  readonly kind: "lomet-gate1-report";
  readonly retrievalOnly: true;
  readonly comparedMetric: ReportConfig["comparedMetric"];
  readonly bootstrap: {
    readonly resamples: number;
    readonly seed: number;
    readonly confidence: number;
  };
  readonly metadata: RunMetadata;
  /** The claim baseline first, then the floor. */
  readonly comparisons: readonly BaselineComparison[];
}

export interface ReportInput {
  readonly lomet: EvalSummary;
  readonly claim: EvalSummary;
  readonly floor: EvalSummary;
  readonly config: ReportConfig;
  readonly metadata: RunMetadata;
}

/** Differences closer to 0 than this are ties; they come from float sums only. */
const TIE_EPSILON = 1e-12;

/** A 32-bit xorshift generator (Marsaglia 2003): uniform numbers in [0, 1). */
export function xorshift32(seed: number): () => number {
  // The state must not be 0, or every number after it is 0 too.
  let state = seed >>> 0 || 1;
  return () => {
    state = (state ^ (state << 13)) >>> 0;
    state = (state ^ (state >>> 17)) >>> 0;
    state = (state ^ (state << 5)) >>> 0;
    return state / 2 ** 32;
  };
}

export interface BootstrapOptions {
  readonly resamples: number;
  readonly seed: number;
  readonly confidence: number;
}

/**
 * The paired percentile bootstrap interval of the mean of `differences`.
 * Each resample draws n differences with replacement; the generator starts
 * from the seed on every call, so a fixed seed always gives the same interval.
 */
export function pairedBootstrap(
  differences: readonly number[],
  options: BootstrapOptions,
): Interval | null {
  const count = differences.length;
  if (count === 0) return null;
  const next = xorshift32(options.seed);
  const means = new Float64Array(options.resamples);
  for (let resample = 0; resample < options.resamples; resample++) {
    let total = 0;
    for (let draw = 0; draw < count; draw++) {
      total += differences[Math.floor(next() * count)] ?? 0;
    }
    means[resample] = total / count;
  }
  means.sort();
  const tail = (1 - options.confidence) / 2;
  // The nudge keeps float error in B * tail from moving an index by one.
  const lowerIndex = Math.floor(options.resamples * tail + 1e-9);
  const upperIndex = Math.ceil(options.resamples * (1 - tail) - 1e-9) - 1;
  return { lower: means[lowerIndex] ?? 0, upper: means[upperIndex] ?? 0 };
}

function mean(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function meansOf(results: readonly QuestionResult[]): SystemMeans | null {
  if (results.length === 0) return null;
  const turns = results.flatMap((result) => (result.turn === null ? [] : [result.turn.recall5]));
  return {
    sessionRecall5: mean(results.map((result) => result.session.recall5)),
    sessionRecall10: mean(results.map((result) => result.session.recall10)),
    sessionNdcg10: mean(results.map((result) => result.session.ndcg10)),
    turnRecall5: turns.length === 0 ? null : mean(turns),
    contextTokens: mean(results.map((result) => result.contextTokens)),
  };
}

interface Pair {
  readonly lomet: QuestionResult;
  readonly baseline: QuestionResult;
}

/** Lomet's and the baseline's result for each question, in Lomet's order. */
function pairQuestions(lomet: EvalSummary, baseline: EvalSummary): readonly Pair[] {
  const byId = new Map(baseline.questions.map((result) => [result.id, result]));
  const lometIds = new Set(lomet.questions.map((result) => result.id));
  if (byId.size !== lomet.questions.length || lometIds.size !== lomet.questions.length) {
    throw new Error(`report: ${baseline.retriever} scored other questions than Lomet`);
  }
  return lomet.questions.map((result) => {
    const other = byId.get(result.id);
    if (other === undefined) {
      throw new Error(`report: ${baseline.retriever} did not score a question Lomet scored`);
    }
    return { lomet: result, baseline: other };
  });
}

function outcomeOf(difference: number): Outcome {
  if (difference < -TIE_EPSILON) return "loss";
  if (difference > TIE_EPSILON) return "win";
  return "tie";
}

function compare(
  questionType: string | null,
  pairs: readonly Pair[],
  options: BootstrapOptions,
): Comparison {
  const differences = pairs.map(
    (pair) => pair.lomet.session.recall5 - pair.baseline.session.recall5,
  );
  const difference = differences.length === 0 ? 0 : mean(differences);
  const interval = pairedBootstrap(differences, options);
  const outcome = outcomeOf(difference);
  return {
    questionType,
    questions: pairs.length,
    lomet: meansOf(pairs.map((pair) => pair.lomet)),
    baseline: meansOf(pairs.map((pair) => pair.baseline)),
    difference,
    interval,
    outcome,
    beats: outcome === "win" && interval !== null && interval.lower > 0,
  };
}

const OUTCOME_ORDER: Readonly<Record<Outcome, number>> = { loss: 0, tie: 1, win: 2 };

function ordinal(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function byLossesFirst(left: Comparison, right: Comparison): number {
  return (
    OUTCOME_ORDER[left.outcome] - OUTCOME_ORDER[right.outcome] ||
    left.difference - right.difference ||
    ordinal(left.questionType ?? "", right.questionType ?? "")
  );
}

function compareWith(
  lomet: EvalSummary,
  baseline: EvalSummary,
  role: "claim" | "floor",
  options: BootstrapOptions,
): BaselineComparison {
  const pairs = pairQuestions(lomet, baseline);
  const types = [...new Set(pairs.map((pair) => pair.lomet.type))];
  return {
    baseline: baseline.retriever,
    role,
    overall: compare(null, pairs, options),
    byType: types
      .map((type) =>
        compare(
          type,
          pairs.filter((pair) => pair.lomet.type === type),
          options,
        ),
      )
      .sort(byLossesFirst),
  };
}

export function buildReport(input: ReportInput): GateReport {
  const { resamples, seed, confidence } = input.config.bootstrap;
  const options: BootstrapOptions = { resamples, seed, confidence };
  return {
    kind: "lomet-gate1-report",
    retrievalOnly: true,
    comparedMetric: input.config.comparedMetric,
    bootstrap: options,
    metadata: input.metadata,
    comparisons: [
      compareWith(input.lomet, input.claim, "claim", options),
      compareWith(input.lomet, input.floor, "floor", options),
    ],
  };
}

// --- Markdown ---

/** A table cell: no control characters, no line breaks, pipes escaped. */
function cell(text: string): string {
  // Line breaks first, so the words on either side stay apart.
  return stripControlCharacters(text.replace(/[\r\n]+/g, " ")).replaceAll("|", "\\|");
}

function row(cells: readonly string[]): string {
  return `| ${cells.map(cell).join(" | ")} |`;
}

function table(header: readonly string[], rows: readonly (readonly string[])[]): string[] {
  return [row(header), row(header.map(() => "---")), ...rows.map(row)];
}

/** A score to three places; "-0.000" never appears. */
export function score(value: number): string {
  const rounded = Number(value.toFixed(3));
  return (rounded === 0 ? 0 : rounded).toFixed(3);
}

/** A difference to three places with its sign; 0 has none. */
export function signed(value: number): string {
  const rounded = Number(value.toFixed(3));
  if (rounded === 0) return "0.000";
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(3)}`;
}

function intervalText(interval: Interval | null, confidence: number): string {
  return interval === null
    ? reportMessages.notAvailable
    : reportMessages.interval(confidence, signed(interval.lower), signed(interval.upper));
}

function maybeScore(value: number | null | undefined): string {
  return value === null || value === undefined ? reportMessages.notAvailable : score(value);
}

function typeRows(comparisons: readonly Comparison[], confidence: number): string[][] {
  return comparisons.map((comparison) => [
    comparison.questionType ?? reportMessages.allTypes,
    String(comparison.questions),
    maybeScore(comparison.lomet?.sessionRecall5),
    maybeScore(comparison.baseline?.sessionRecall5),
    signed(comparison.difference),
    intervalText(comparison.interval, confidence),
  ]);
}

function metricRows(overall: Comparison): string[][] {
  const { lomet, baseline } = overall;
  const metric = (label: string, pick: (means: SystemMeans) => number | null): string[] => {
    const left = lomet === null ? null : pick(lomet);
    const right = baseline === null ? null : pick(baseline);
    return [
      label,
      maybeScore(left),
      maybeScore(right),
      left === null || right === null ? reportMessages.notAvailable : signed(left - right),
    ];
  };
  const tokens = (means: SystemMeans | null): string =>
    means === null ? reportMessages.notAvailable : means.contextTokens.toFixed(1);
  return [
    metric(reportMessages.metricSessionRecall5, (means) => means.sessionRecall5),
    metric(reportMessages.metricSessionRecall10, (means) => means.sessionRecall10),
    metric(reportMessages.metricSessionNdcg10, (means) => means.sessionNdcg10),
    metric(reportMessages.metricTurnRecall5, (means) => means.turnRecall5),
    [reportMessages.metricContextTokens, tokens(lomet), tokens(baseline), ""],
  ];
}

function verdict(comparison: BaselineComparison, confidence: number): string {
  const { overall, baseline } = comparison;
  const interval = intervalText(overall.interval, confidence);
  if (overall.beats) {
    return reportMessages.beats(baseline, signed(overall.difference), interval, overall.questions);
  }
  return reportMessages.doesNotBeat(
    baseline,
    signed(overall.difference),
    interval,
    overall.questions,
  );
}

function comparisonSection(comparison: BaselineComparison, confidence: number): string[] {
  const { baseline } = comparison;
  const header = reportMessages.typeHeader(baseline);
  const losses = comparison.byType.filter((type) => type.outcome === "loss");
  const others = comparison.byType.filter((type) => type.outcome !== "loss");
  const typeTable = (types: readonly Comparison[]): string[] =>
    types.length === 0 ? [reportMessages.none] : table(header, typeRows(types, confidence));
  return [
    comparison.role === "claim"
      ? reportMessages.claimHeading(baseline)
      : reportMessages.floorHeading(baseline),
    "",
    verdict(comparison, confidence),
    "",
    reportMessages.lossesHeading(baseline),
    "",
    ...typeTable(losses),
    "",
    reportMessages.othersHeading,
    "",
    ...typeTable(others),
    "",
    reportMessages.metricsHeading,
    "",
    ...table(reportMessages.metricHeader(baseline), metricRows(comparison.overall)),
    "",
  ];
}

/** The report as markdown, for people. The JSON results hold the same numbers. */
export function renderReport(report: GateReport): string {
  const { metadata, bootstrap } = report;
  const lines = [
    reportMessages.title,
    "",
    reportMessages.retrievalOnly,
    reportMessages.method(bootstrap.resamples, bootstrap.seed, bootstrap.confidence),
    "",
    reportMessages.runHeading,
    "",
    ...table(reportMessages.runHeader, [
      [reportMessages.runGenerated, metadata.generatedAt],
      [reportMessages.runCommit, metadata.commit ?? reportMessages.commitUnknown],
      [reportMessages.runDataset, metadata.datasetSha256],
      [reportMessages.runConfig, metadata.configSha256],
      [reportMessages.runBundle, metadata.bundleSha256],
      [reportMessages.runNode, metadata.node],
      [reportMessages.runIcu, metadata.icu ?? reportMessages.icuNone],
      [reportMessages.runTokenizer, metadata.tokenizer],
    ]),
    "",
    ...report.comparisons.flatMap((comparison) =>
      comparisonSection(comparison, bootstrap.confidence),
    ),
  ];
  return `${lines.join("\n").trimEnd()}\n`;
}
