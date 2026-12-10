// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Scores the Thai set with the retrieval metrics and applies the locked gate. An
// item is a hit when every expected memory is in the top 5
// (RecallAll@5), so an item with two expected memories needs both. HIT_K and
// `recallAll5` both come from RECALL_KS[0], so the label and the metric
// cannot drift apart.

import type { LmeQuestion } from "../longmemeval/load.js";
import { evaluate, type EvalSummary } from "../metrics.js";
import { itemAsQuestion, itemQuery, type ThaiRetriever } from "./as-question.js";
import type { GateThresholds } from "./lock.js";
import type { Split, ThaiItem } from "./schema.js";

export interface SplitScore {
  readonly retriever: string;
  readonly split: Split;
  readonly items: number;
  readonly top5Hits: number;
  /** Hits over items, from 0 to 1; 0 for an empty split. */
  readonly top5HitRate: number;
  /** The full retrieval summary: Recall@5/10, NDCG@10, context tokens, per item. */
  readonly summary: EvalSummary;
}

export function scoreSplit(
  items: readonly ThaiItem[],
  split: Split,
  retriever: ThaiRetriever,
): SplitScore {
  // evaluate() walks questions; each maps back to its item by identity,
  // and the system under test gets the item's query: sources included,
  // expected ids left out.
  const itemOf = new Map<LmeQuestion, ThaiItem>();
  for (const item of items.filter((candidate) => candidate.split === split)) {
    itemOf.set(itemAsQuestion(item), item);
  }
  const questions = [...itemOf.keys()];
  const summary = evaluate(questions, {
    name: retriever.name,
    retrieve: (question) => {
      const item = itemOf.get(question);
      if (item === undefined) throw new Error("evaluate passed a question it was not given");
      return retriever.retrieve(itemQuery(item));
    },
  });
  const top5Hits = summary.questions.filter((result) => result.session.recallAll5 === 1).length;
  return {
    retriever: retriever.name,
    split,
    items: questions.length,
    top5Hits,
    top5HitRate: questions.length === 0 ? 0 : top5Hits / questions.length,
    summary,
  };
}

export interface GateVerdict {
  readonly passed: boolean;
  /** Lomet's top-5 hit rate reached the locked threshold. */
  readonly hitRateMet: boolean;
  /** Lomet beat the baseline by at least the locked margin, in percentage points. */
  readonly marginMet: boolean;
  readonly thresholds: GateThresholds;
}

/**
 * The Thai gate on one split. Compared in whole hit counts, so 8 of 10
 * against 7 of 10 is exactly 10 points and passes a 10-point margin.
 */
export function gateVerdict(
  system: SplitScore,
  baseline: SplitScore,
  thresholds: GateThresholds,
): GateVerdict {
  if (system.items !== baseline.items || system.split !== baseline.split || system.items === 0) {
    throw new Error("gateVerdict needs two scores of the same non-empty split");
  }
  const items = system.items;
  const hitRateMet = system.top5Hits * 100 >= thresholds.top5HitRatePercent * items;
  const marginMet = (system.top5Hits - baseline.top5Hits) * 100 >= thresholds.marginPoints * items;
  return { passed: hitRateMet && marginMet, hitRateMet, marginMet, thresholds };
}
