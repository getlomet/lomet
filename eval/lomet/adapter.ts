// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Lomet side of Gate 1. Each question gets its
// own in-memory store. Every non-blank turn of its haystack becomes an
// episode and a card through the real write path (`remember`), and the
// question is asked through the real `recall`, which reads only the
// AI-visible view. Nothing here reads the store directly, so a card recall
// hides (a superseded duplicate, for example) can never be scored.
//
// Choices frozen in the lock (`lometFrozenConfig`), never tuned on
// LongMemEval (docs/eval/gate1.md):
// - A card holds the turn text only. Session ids and role labels stay out,
//   as in the baselines, because evidence sessions are named "answer_...".
// - Every turn is remembered as typed by the user (`user_typed`, kind
//   `fact`), so the trust gate makes it current. Gate 1 measures retrieval,
//   not the trust gate; an assistant turn stored as AI-inferred would be
//   pending and could never be found.
// - Cards are written oldest session first, with the session date as the
//   clock, so ids, recency and dedupe follow the dates. An unknown date
//   counts as the oldest, as in the baselines' tie order.
// - The query is asked at the question date (or the newest session date
//   when that is later, so no card is from the future), with the largest budget and
//   the card limit an MCP client gets (RECALL_PARAMS). A question longer
//   than the query limit is cut to it, as a client would have to.
// - Sessions rank by their best card. Sessions and turns no card reached
//   are not ranked at all, so they count as misses.

import { createUlidFactory } from "../../src/core/ulid.js";
import { RECALL_PARAMS, recall } from "../../src/memory/recall.js";
import { remember, type WriteContext } from "../../src/memory/remember.js";
import { ME_ONLY } from "../../src/memory/visible.js";
import { SEARCH_LIMITS, searchIndexSignature, syncSearchIndex } from "../../src/search/fts.js";
import type { SearchSegmenter } from "../../src/search/segment.js";
import { openDatabase, type Database, type Sqlite } from "../../src/store/db.js";
import { dateSortKey } from "../baseline/corpus.js";
import { turnId, type LmeQuestion, type LmeSession } from "../longmemeval/load.js";
import type { Retrieval, Retriever } from "../retriever.js";

export const LOMET_NAME = "lomet";

/** The AI client name the recalls are recorded under. */
export const EVAL_CLIENT = "lomet-eval";

/** Lomet's frozen Gate 1 settings, hashed into the lock. */
export interface LometFrozenConfig {
  readonly name: typeof LOMET_NAME;
  readonly version: 1;
  readonly unit: string;
  readonly cardOrigin: "user_typed";
  readonly cardKind: "fact";
  readonly clock: string;
  readonly budgetTokens: number;
  readonly maxCards: number;
  readonly queryMaxChars: number;
  readonly sessionRanking: string;
  readonly recall: typeof RECALL_PARAMS;
  readonly searchLimits: typeof SEARCH_LIMITS;
  /** The search index format, Thai support and ICU version (src/search/fts.ts). */
  readonly searchIndex: string;
}

export function lometFrozenConfig(segmenter: SearchSegmenter): LometFrozenConfig {
  return {
    name: LOMET_NAME,
    version: 1,
    unit: "one in-memory store per question; one card per non-blank turn, holding the turn text only",
    cardOrigin: "user_typed",
    cardKind: "fact",
    clock:
      "cards written oldest session first at the session date; recall at the question date or the newest session date, whichever is later; unknown dates count as the oldest",
    budgetTokens: RECALL_PARAMS.maxBudgetTokens,
    maxCards: RECALL_PARAMS.defaultMaxCards,
    queryMaxChars: RECALL_PARAMS.maxQueryChars,
    sessionRanking:
      "sessions and turns in the order of their best recalled card; anything not recalled is unranked",
    recall: RECALL_PARAMS,
    searchLimits: SEARCH_LIMITS,
    searchIndex: searchIndexSignature(segmenter),
  };
}

export interface LometAdapterOptions {
  readonly sqlite: Sqlite;
  readonly segmenter: SearchSegmenter;
  readonly config: LometFrozenConfig;
}

/** Milliseconds of a LongMemEval date read as UTC, or 0 (the oldest) when unknown. */
export function lmeDateMs(date: string | null): number {
  const key = date === null ? "" : dateSortKey(date);
  if (key === "") return 0;
  const part = (start: number, end: number): number => Number(key.slice(start, end));
  const ms = Date.UTC(part(0, 4), part(4, 6) - 1, part(6, 8), part(8, 10), part(10, 12));
  return Number.isSafeInteger(ms) && ms >= 0 ? ms : 0;
}

/** The first `max` code points of a query. */
export function cutQuery(query: string, max: number): string {
  const chars = Array.from(query);
  return chars.length <= max ? query : chars.slice(0, max).join("");
}

interface CardOrigin {
  readonly sessionId: string;
  readonly turnId: string;
}

// Oldest first; within one date, haystack order.
function sessionsOldestFirst(question: LmeQuestion): readonly LmeSession[] {
  return question.sessions
    .map((session, index) => ({ session, index, ms: lmeDateMs(session.date) }))
    .sort((left, right) => left.ms - right.ms || left.index - right.index)
    .map(({ session }) => session);
}

/** Writes every non-blank turn as a card and returns where each card came from. */
function ingest(
  question: LmeQuestion,
  context: WriteContext,
  setClock: (ms: number) => void,
  config: LometFrozenConfig,
): ReadonlyMap<string, CardOrigin> {
  const origins = new Map<string, CardOrigin>();
  for (const session of sessionsOldestFirst(question)) {
    setClock(lmeDateMs(session.date));
    session.turns.forEach((turn, turnIndex) => {
      const written = remember(context, {
        text: turn.content,
        kind: config.cardKind,
        origin: config.cardOrigin,
        actor: "user",
        quote: null,
        sourceRef: null,
        // The eval store has no projects: every card is a Me card.
        projectId: null,
      });
      if (written.kind === "error") {
        // A blank turn has nothing to remember; any other refusal is a bug
        // in the harness, not a result.
        if (written.error.kind === "empty-text") return;
        throw new Error(`lomet adapter: remember failed: ${JSON.stringify(written.error)}`);
      }
      origins.set(written.value.factId, {
        sessionId: session.id,
        turnId: turnId(session.id, turnIndex),
      });
    });
  }
  return origins;
}

const EMPTY_RETRIEVAL: Retrieval = { sessionIds: [], turnIds: [], contextChars: 0 };

function retrieveFrom(
  question: LmeQuestion,
  database: Database,
  options: LometAdapterOptions,
): Retrieval {
  const { config, segmenter } = options;
  let clockMs = 0;
  // A fixed random part: ids then depend on the clock and the write order only.
  const newId = createUlidFactory({
    nowMs: () => clockMs,
    randomBytes: (length) => new Uint8Array(length),
  });
  const context: WriteContext = { database, nowMs: () => clockMs, newId, segmenter };
  const synced = syncSearchIndex(database, segmenter);
  if (synced.kind === "error") {
    throw new Error(`lomet adapter: search index sync failed: ${JSON.stringify(synced.error)}`);
  }
  const origins = ingest(question, context, (ms) => (clockMs = ms), config);
  clockMs = Math.max(
    lmeDateMs(question.questionDate),
    ...question.sessions.map((session) => lmeDateMs(session.date)),
  );
  const recalled = recall(context, {
    query: cutQuery(question.question, config.queryMaxChars),
    client: EVAL_CLIENT,
    channel: "mcp",
    layer: ME_ONLY,
    budgetTokens: config.budgetTokens,
    maxCards: config.maxCards,
  });
  if (recalled.kind === "error") {
    // A blank question finds nothing, as it would for a client.
    if (recalled.error.kind === "invalid-query") return EMPTY_RETRIEVAL;
    throw new Error(`lomet adapter: recall failed: ${JSON.stringify(recalled.error)}`);
  }
  const sessionIds = new Set<string>();
  const turnIds: string[] = [];
  let contextChars = 0;
  for (const { fact } of recalled.value.facts) {
    const origin = origins.get(fact.id);
    if (origin === undefined) throw new Error("lomet adapter: recall returned an unknown card");
    sessionIds.add(origin.sessionId);
    turnIds.push(origin.turnId);
    contextChars += fact.text.length + config.recall.cardOverheadChars;
  }
  return { sessionIds: [...sessionIds], turnIds, contextChars };
}

/** The Lomet retriever: one fresh in-memory store per question, closed after it. */
export function createLometRetriever(options: LometAdapterOptions): Retriever {
  return {
    name: LOMET_NAME,
    retrieve(question) {
      const opened = openDatabase(options.sqlite, { kind: "memory" });
      if (opened.kind === "error") {
        throw new Error(`lomet adapter: could not open a store: ${JSON.stringify(opened.error)}`);
      }
      try {
        return retrieveFrom(question, opened.value, options);
      } finally {
        opened.value.close();
      }
    },
  };
}
