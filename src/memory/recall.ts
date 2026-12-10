// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Recall (docs/memory-design.md A10): finds the
// AI-visible cards of the session's layer that match a query, ranks them,
// keeps as many as fit the token budget, and records which client received
// each one (fact_uses).
//
// Ranking: each index gives a score from 0 to 1 (src/search/fts.ts). Their
// weighted sum is the relevance. A card with no relevance is never returned;
// for the others, small boosts for recency, use and kind can reorder cards
// of similar relevance. RECALL_PARAMS holds every weight; the eval lock
// records it, and weights are tuned only on tune splits.
//
// The whole recall is one write transaction, so the cards returned and the
// uses recorded are the same set, even with another process writing.

import { codePointsOver } from "../core/code-points.js";
import { err, ok, type Result } from "../core/result.js";
import {
  queryTerms,
  searchShortTerms,
  searchTrigramIndex,
  searchWordsIndex,
  type ScoredId,
  type SearchFilter,
} from "../search/fts.js";
import type { SearchSegmenter } from "../search/segment.js";
import type { Database, TransactionError } from "../store/db.js";
import { aiActor, isoTime, type IsoTime, type UseChannel, type UseTool } from "./types.js";
import {
  layerProjectId,
  visibleFactsByIds,
  type AiVisibleFact,
  type SessionLayer,
} from "./visible.js";

/** Every parameter that shapes a ranking. Frozen: a change is a new eval lock. */
export const RECALL_PARAMS = {
  version: 1,
  weights: { words: 0.6, trigram: 0.3, shortThai: 0.1 },
  boosts: {
    /** Added at most for a card confirmed or first seen just now. */
    recency: 0.1,
    /** Days for the recency boost to halve. */
    recencyHalfLifeDays: 90,
    /** Added at most for a card used `useSaturation` times or more. */
    use: 0.05,
    useSaturation: 20,
    kind: { rule: 0.1, preference: 0.05, fact: 0, event: 0 },
  },
  charsPerToken: 4,
  /** Characters a renderer adds around each card (id, kind, label, layout). */
  cardOverheadChars: 48,
  defaultBudgetTokens: 1000,
  maxBudgetTokens: 8000,
  maxQueryChars: 1000,
  defaultMaxCards: 20,
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface RecallContext {
  readonly database: Database;
  readonly nowMs: () => number;
  readonly segmenter: SearchSegmenter;
}

export interface RecallRequest {
  readonly query: string;
  /** chars/4 tokens; RECALL_PARAMS.defaultBudgetTokens when left out. */
  readonly budgetTokens?: number;
  /**
   * The session's layer: Me, or Me and its project. Recall never returns a
   * card outside it, whatever `scope` says.
   */
  readonly layer: SessionLayer;
  /** A topic: cards in this scope or `global`; every scope of the layer when left out. */
  readonly scope?: string;
  /** The AI client that receives the cards, for example `claude-code`. */
  readonly client: string;
  readonly channel: UseChannel;
  /** At most this many cards; RECALL_PARAMS.defaultMaxCards when left out. */
  readonly maxCards?: number;
}

export interface RecalledFact {
  readonly fact: AiVisibleFact;
  /** The ranking score: relevance times (1 + boosts). */
  readonly score: number;
  /** The card's cost against the budget (cardTokens). */
  readonly tokens: number;
}

export interface Recalled {
  /** Best first. */
  readonly facts: readonly RecalledFact[];
  readonly budgetTokens: number;
  readonly usedTokens: number;
  /**
   * Matching cards left out because they did not fit the budget or the card
   * limit. A lower bound: each index returns at most SEARCH_LIMITS.maxCandidates rows.
   */
  readonly omitted: number;
}

export type RecallError =
  | { readonly kind: "invalid-query"; readonly reason: "empty" | "too-long" }
  | { readonly kind: "invalid-budget" }
  | { readonly kind: "invalid-max-cards" }
  /** The client name is not a plain name (see aiActor). */
  | { readonly kind: "invalid-client" }
  | { readonly kind: "store"; readonly error: TransactionError };

export function recall(
  context: RecallContext,
  request: RecallRequest,
): Result<Recalled, RecallError> {
  const checked = checkRequest(request);
  if (checked.kind === "error") return checked;
  const { budgetTokens, maxCards } = checked.value;
  const { database } = context;
  const { layer } = request;
  const filter: SearchFilter = { layer, scope: request.scope ?? null };
  const written = database.writeTransaction(() => {
    const nowMs = context.nowMs();
    const ranked = rank(
      database,
      layer,
      relevanceOf(database, request.query, context.segmenter, filter),
      nowMs,
    );
    const packed = pack(ranked, budgetTokens, maxCards);
    recordFactUses(
      database,
      packed.facts.map(({ fact }) => fact.id),
      { client: request.client, channel: request.channel, layer, tool: "recall" },
      isoTime(nowMs),
    );
    return packed;
  });
  if (written.kind === "error") return err({ kind: "store", error: written.error });
  return ok({ ...written.value, budgetTokens });
}

/** What a card costs against the budget: its text and the renderer's overhead, chars/4. */
export function cardTokens(fact: AiVisibleFact): number {
  return Math.ceil(
    (fact.text.length + RECALL_PARAMS.cardOverheadChars) / RECALL_PARAMS.charsPerToken,
  );
}

function checkRequest(
  request: RecallRequest,
): Result<{ readonly budgetTokens: number; readonly maxCards: number }, RecallError> {
  if (request.query.trim() === "") return err({ kind: "invalid-query", reason: "empty" });
  // Code points, as the MCP schema counts maxLength.
  if (codePointsOver(request.query, RECALL_PARAMS.maxQueryChars)) {
    return err({ kind: "invalid-query", reason: "too-long" });
  }
  const budgetTokens = request.budgetTokens ?? RECALL_PARAMS.defaultBudgetTokens;
  if (
    !Number.isSafeInteger(budgetTokens) ||
    budgetTokens < 1 ||
    budgetTokens > RECALL_PARAMS.maxBudgetTokens
  ) {
    return err({ kind: "invalid-budget" });
  }
  const maxCards = request.maxCards ?? RECALL_PARAMS.defaultMaxCards;
  if (!Number.isSafeInteger(maxCards) || maxCards < 1) return err({ kind: "invalid-max-cards" });
  if (aiActor(request.client) === undefined) return err({ kind: "invalid-client" });
  return ok({ budgetTokens, maxCards });
}

/** Relevance per card id: the weighted sum of the index scores, above 0 only. */
function relevanceOf(
  database: Database,
  query: string,
  segmenter: SearchSegmenter,
  filter: SearchFilter,
): ReadonlyMap<string, number> {
  const terms = queryTerms(query, segmenter);
  const { weights } = RECALL_PARAMS;
  const relevance = new Map<string, number>();
  const add = (scored: readonly ScoredId[], weight: number): void => {
    for (const { factId, score } of scored) {
      relevance.set(factId, (relevance.get(factId) ?? 0) + weight * score);
    }
  };
  add(searchWordsIndex(database, terms.words, filter), weights.words);
  add(searchTrigramIndex(database, terms.trigrams, filter), weights.trigram);
  add(searchShortTerms(database, terms.shortThai, filter), weights.shortThai);
  return relevance;
}

interface Ranked {
  readonly fact: AiVisibleFact;
  readonly score: number;
}

function rank(
  database: Database,
  layer: SessionLayer,
  relevance: ReadonlyMap<string, number>,
  nowMs: number,
): readonly Ranked[] {
  const facts = visibleFactsByIds(
    database,
    layer,
    [...relevance].filter(([, value]) => value > 0).map(([factId]) => factId),
  );
  const uses = usesInLayer(
    database,
    layer,
    facts.map((fact) => fact.id),
  );
  return facts
    .map((fact) => ({
      fact,
      score: (relevance.get(fact.id) ?? 0) * (1 + boost(fact, uses.get(fact.id) ?? 0, nowMs)),
    }))
    .sort(
      (left, right) => right.score - left.score || (left.fact.id < right.fact.id ? 1 : -1), // newer first on a tie
    );
}

/**
 * How often each card was sent to a session of `layer`: in a project, to
 * sessions in that project; in Me only, to sessions in no project. A Me
 * card is sent to sessions in every project, secret ones too, so its total
 * use count (`facts.use_count`) would let another project's searches move
 * this session's order. Counting only this layer's uses keeps them out.
 */
function usesInLayer(
  database: Database,
  layer: SessionLayer,
  factIds: readonly string[],
): ReadonlyMap<string, number> {
  if (factIds.length === 0) return new Map();
  const rows = database.all(
    `SELECT fact_id, count(*) AS uses FROM fact_uses
     WHERE fact_id IN (SELECT value FROM json_each(?)) AND session_project_id IS ?
     GROUP BY fact_id`,
    [JSON.stringify(factIds), layerProjectId(layer)],
  );
  const uses = new Map<string, number>();
  for (const row of rows) {
    if (typeof row.fact_id !== "string" || typeof row.uses !== "number") {
      throw new Error("a fact_uses count does not match the schema");
    }
    uses.set(row.fact_id, row.uses);
  }
  return uses;
}

function boost(fact: AiVisibleFact, uses: number, nowMs: number): number {
  const { boosts } = RECALL_PARAMS;
  const seenAt = Date.parse(fact.lastConfirmedAt ?? fact.firstSeenAt);
  const ageDays = Math.max(0, (nowMs - seenAt) / DAY_MS);
  const recency = boosts.recency * 0.5 ** (ageDays / boosts.recencyHalfLifeDays);
  const use = boosts.use * (Math.min(uses, boosts.useSaturation) / boosts.useSaturation);
  return recency + use + boosts.kind[fact.kind];
}

/**
 * Takes cards best first while they fit. A card that does not fit is
 * skipped, not the end of the list, so one long card cannot crowd out every
 * shorter one below it.
 */
function pack(
  ranked: readonly Ranked[],
  budgetTokens: number,
  maxCards: number,
): Omit<Recalled, "budgetTokens"> {
  const facts: RecalledFact[] = [];
  let usedTokens = 0;
  for (const { fact, score } of ranked) {
    if (facts.length >= maxCards) break;
    const tokens = cardTokens(fact);
    if (usedTokens + tokens > budgetTokens) continue;
    facts.push({ fact, score, tokens });
    usedTokens += tokens;
  }
  return { facts, usedTokens, omitted: ranked.length - facts.length };
}

/** Who received cards, through which channel, and in which layer the session was. */
export interface UseRecipient {
  readonly client: string;
  readonly channel: UseChannel;
  readonly layer: SessionLayer;
  /** Which tool sent the cards, for `lomet privacy` (migration 7). */
  readonly tool?: UseTool;
}

/**
 * Records that `recipient` received each card: a fact_uses row, and the
 * card's use count and last use. The row keeps the card's project and the
 * session's project (null: Me, or a session in no known project), so the
 * user can later see what was sent where (migration 6). Call it inside the
 * caller's write transaction (recall here, brain_expand in
 * src/memory/brain.ts, the SessionStart hook in hook-store.ts).
 */
export function recordFactUses(
  database: Database,
  factIds: readonly string[],
  recipient: UseRecipient,
  at: IsoTime,
): void {
  const sessionProjectId = layerProjectId(recipient.layer);
  for (const factId of factIds) {
    database.run(
      `INSERT INTO fact_uses (fact_id, client, channel, used_at, card_project_id,
         session_project_id, tool)
       VALUES (?, ?, ?, ?, (SELECT project_id FROM facts WHERE id = ?), ?, ?)`,
      [
        factId,
        recipient.client,
        recipient.channel,
        at,
        factId,
        sessionProjectId,
        recipient.tool ?? null,
      ],
    );
    // A use is not a change the AI could see, so it adds no version and
    // leaves updated_at alone (docs/memory-design.md section 2).
    database.run("UPDATE facts SET use_count = use_count + 1, last_used_at = ? WHERE id = ?", [
      at,
      factId,
    ]);
  }
}
