// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The frozen Gate 1 configuration (docs/eval/gate1.md). It is
// hashed into the lock before the first run and never changed after results
// are seen. It holds the metrics, both baselines, Lomet's settings (the
// recall weights, card limit, budget, search index and ICU version) and the
// report's bootstrap, so a change to any of them needs a new lock.

import type { LometFrozenConfig } from "./lomet/adapter.js";
import { DUPLICATE_SESSION_RULE } from "./longmemeval/load.js";
import type { Tokenizer } from "./tokenize.js";

/** Cutoffs for Recall@k at both the session and the turn level: [small, large]. */
export const RECALL_KS = [5, 10] as const;
export const NDCG_K = 10;
/** Context tokens use the same chars/4 proxy as recall's token budget. */
export const CHARS_PER_TOKEN = 4;
/** Each baseline hands this many top-ranked session files to the reader. */
export const BASELINE_CONTEXT_FILES = 5;
/** BM25 term-frequency saturation. */
export const BM25_K1 = 1.2;
/** BM25 document-length normalization. */
export const BM25_B = 0.75;

/** Paired bootstrap of the report (docs/eval/gate1.md): resamples, seed and interval. */
export const BOOTSTRAP_RESAMPLES = 10_000;
export const BOOTSTRAP_SEED = 20_261_126;
export const BOOTSTRAP_CONFIDENCE = 0.95;

/** Tunable parameters of the Thai runner (eval/thai): flat names and values. */
export type LometFrozenParams = Readonly<Record<string, string | number | boolean>>;

const BASELINE_UNIT =
  "one markdown file per session (date heading, role labels, turn text); turns ranked by turn text only";
const BASELINE_TIES = "newer file first, then later in the haystack";

export interface BaselinesConfig {
  /** External claims compare Lomet against this baseline. */
  readonly claim: "bm25";
  /** A floor only: no claim is made against it. */
  readonly floor: "plain-files";
  readonly plainFiles: {
    readonly name: "plain-files";
    readonly version: 1;
    readonly unit: string;
    readonly scoring: "distinct query terms, case-folded";
    readonly ties: string;
    readonly contextFiles: number;
  };
  readonly bm25: {
    readonly name: "bm25";
    readonly version: 1;
    readonly unit: string;
    readonly scoring: string;
    readonly k1: number;
    readonly b: number;
    readonly ties: string;
    readonly contextFiles: number;
  };
}

export interface ReportConfig {
  /** The metric the bootstrap compares and the losses are sorted by. */
  readonly comparedMetric: "session.recall@5";
  readonly bootstrap: {
    readonly resamples: number;
    readonly seed: number;
    readonly confidence: number;
    readonly method: string;
  };
  readonly beats: string;
  readonly order: string;
}

export interface FrozenConfig {
  readonly configVersion: 1;
  readonly dataset: "longmemeval-cleaned";
  readonly primaryMetric: "session.recall@5";
  readonly recallKs: readonly number[];
  readonly ndcgK: number;
  readonly charsPerToken: number;
  readonly excludeAbstention: true;
  /** How a haystack session repeated within one question is loaded (eval/longmemeval/load.ts). */
  readonly duplicateSessions: string;
  readonly retrievalOnly: true;
  readonly tokenizer: string;
  readonly baselines: BaselinesConfig;
  readonly lomet: LometFrozenConfig;
  readonly report: ReportConfig;
}

export function gate1Baselines(): BaselinesConfig {
  return {
    claim: "bm25",
    floor: "plain-files",
    plainFiles: {
      name: "plain-files",
      version: 1,
      unit: BASELINE_UNIT,
      scoring: "distinct query terms, case-folded",
      ties: BASELINE_TIES,
      contextFiles: BASELINE_CONTEXT_FILES,
    },
    bm25: {
      name: "bm25",
      version: 1,
      unit: BASELINE_UNIT,
      scoring:
        "Okapi BM25 over distinct case-folded query terms; idf = ln(1 + (N - n + 0.5) / (n + 0.5)); N, n and avgdl from the ranked documents of one question's haystack",
      k1: BM25_K1,
      b: BM25_B,
      ties: BASELINE_TIES,
      contextFiles: BASELINE_CONTEXT_FILES,
    },
  };
}

export function reportConfig(): ReportConfig {
  return {
    comparedMetric: "session.recall@5",
    bootstrap: {
      resamples: BOOTSTRAP_RESAMPLES,
      seed: BOOTSTRAP_SEED,
      confidence: BOOTSTRAP_CONFIDENCE,
      method:
        "paired percentile: draw n scored questions with replacement (xorshift32 from the seed, restarted per comparison, index = floor(u * n)) and average Lomet minus baseline; the interval is the sorted resample means at floor(B * 0.025) and ceil(B * 0.975) - 1",
    },
    beats:
      "the mean difference (Lomet minus baseline) is above 0 and so is the interval's lower bound",
    order: "question types where the baseline wins first, largest loss first; then ties; then wins",
  };
}

export function gate1Config(tokenizer: Tokenizer, lomet: LometFrozenConfig): FrozenConfig {
  return {
    configVersion: 1,
    dataset: "longmemeval-cleaned",
    primaryMetric: "session.recall@5",
    recallKs: [...RECALL_KS],
    ndcgK: NDCG_K,
    charsPerToken: CHARS_PER_TOKEN,
    excludeAbstention: true,
    duplicateSessions: DUPLICATE_SESSION_RULE,
    retrievalOnly: true,
    tokenizer: tokenizer.id,
    baselines: gate1Baselines(),
    lomet,
    report: reportConfig(),
  };
}
