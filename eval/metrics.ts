// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Retrieval metrics for Gate 1 (docs/eval/gate1.md):
// session- and turn-level Recall@5 and @10, NDCG@10 with binary relevance,
// and context tokens (chars/4). Abstention questions (`_abs`) are excluded.
//
// Recall@k is the share of evidence ids found in the top k. RecallAll@k is 1
// only when every evidence id is in the top k; it is reported too, because
// the choice of primary metric is still open.

import { CHARS_PER_TOKEN, NDCG_K, RECALL_KS } from "./config.js";
import { answerTurnIds, type LmeQuestion } from "./longmemeval/load.js";
import type { Retriever } from "./retriever.js";

export interface LevelScores {
  readonly recall5: number;
  readonly recall10: number;
  readonly recallAll5: number;
  readonly recallAll10: number;
  readonly ndcg10: number;
}

export interface QuestionResult {
  readonly id: string;
  readonly type: string;
  readonly session: LevelScores;
  /** Null when the question has no turn marked `has_answer`. */
  readonly turn: LevelScores | null;
  readonly contextTokens: number;
}

export interface EvalSummary {
  readonly retriever: string;
  readonly counts: {
    readonly questions: number;
    readonly abstentionExcluded: number;
    /** Non-abstention questions with no answer session; they cannot be scored. */
    readonly noEvidenceExcluded: number;
    readonly scored: number;
    readonly turnScored: number;
  };
  readonly means: {
    readonly session: LevelScores | null;
    readonly turn: LevelScores | null;
    readonly contextTokens: number | null;
  };
  readonly questions: readonly QuestionResult[];
}

/** The first k distinct ids of a ranking. */
function topDistinct(ranked: readonly string[], k: number): readonly string[] {
  const seen = new Set<string>();
  for (const id of ranked) {
    if (seen.size >= k) break;
    seen.add(id);
  }
  return [...seen];
}

export function recallAtK(
  ranked: readonly string[],
  relevant: ReadonlySet<string>,
  k: number,
): number {
  if (relevant.size === 0) return 0;
  const hits = topDistinct(ranked, k).filter((id) => relevant.has(id)).length;
  return hits / relevant.size;
}

export function recallAllAtK(
  ranked: readonly string[],
  relevant: ReadonlySet<string>,
  k: number,
): number {
  if (relevant.size === 0) return 0;
  return recallAtK(ranked, relevant, k) === 1 ? 1 : 0;
}

export function ndcgAtK(
  ranked: readonly string[],
  relevant: ReadonlySet<string>,
  k: number,
): number {
  if (relevant.size === 0) return 0;
  let dcg = 0;
  topDistinct(ranked, k).forEach((id, index) => {
    if (relevant.has(id)) dcg += 1 / Math.log2(index + 2);
  });
  let idealDcg = 0;
  for (let index = 0; index < Math.min(relevant.size, k); index++) {
    idealDcg += 1 / Math.log2(index + 2);
  }
  return dcg / idealDcg;
}

export function contextTokens(contextChars: number): number {
  return Math.ceil(contextChars / CHARS_PER_TOKEN);
}

// The same constants are frozen in the config, so the lock and the scores agree.
const [SMALL_K, LARGE_K] = RECALL_KS;

export function scoreLevel(ranked: readonly string[], relevant: ReadonlySet<string>): LevelScores {
  return {
    recall5: recallAtK(ranked, relevant, SMALL_K),
    recall10: recallAtK(ranked, relevant, LARGE_K),
    recallAll5: recallAllAtK(ranked, relevant, SMALL_K),
    recallAll10: recallAllAtK(ranked, relevant, LARGE_K),
    ndcg10: ndcgAtK(ranked, relevant, NDCG_K),
  };
}

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function meanLevel(levels: readonly LevelScores[]): LevelScores | null {
  if (levels.length === 0) return null;
  const average = (pick: (level: LevelScores) => number): number =>
    levels.reduce((total, level) => total + pick(level), 0) / levels.length;
  return {
    recall5: average((level) => level.recall5),
    recall10: average((level) => level.recall10),
    recallAll5: average((level) => level.recallAll5),
    recallAll10: average((level) => level.recallAll10),
    ndcg10: average((level) => level.ndcg10),
  };
}

/** Runs the retriever on every scorable question and averages the metrics. */
export function evaluate(questions: readonly LmeQuestion[], retriever: Retriever): EvalSummary {
  let abstentionExcluded = 0;
  let noEvidenceExcluded = 0;
  const results: QuestionResult[] = [];
  for (const question of questions) {
    if (question.isAbstention) {
      abstentionExcluded++;
      continue;
    }
    if (question.answerSessionIds.length === 0) {
      noEvidenceExcluded++;
      continue;
    }
    const retrieval = retriever.retrieve(question);
    const evidenceTurns = new Set(answerTurnIds(question));
    results.push({
      id: question.id,
      type: question.type,
      session: scoreLevel(retrieval.sessionIds, new Set(question.answerSessionIds)),
      turn: evidenceTurns.size === 0 ? null : scoreLevel(retrieval.turnIds, evidenceTurns),
      contextTokens: contextTokens(retrieval.contextChars),
    });
  }
  const turnLevels = results.flatMap((result) => (result.turn === null ? [] : [result.turn]));
  return {
    retriever: retriever.name,
    counts: {
      questions: questions.length,
      abstentionExcluded,
      noEvidenceExcluded,
      scored: results.length,
      turnScored: turnLevels.length,
    },
    means: {
      session: meanLevel(results.map((result) => result.session)),
      turn: meanLevel(turnLevels),
      contextTokens: mean(results.map((result) => result.contextTokens)),
    },
    questions: results,
  };
}
