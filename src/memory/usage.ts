// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The usage page. Two kinds of numbers that must
// never mix:
//
// - Measured: counted from brain.db on this machine. Cards by status,
//   recalls and cards sent per AI client (`fact_uses`), and hook runs per
//   source (`hook_runs`).
// - From the test set: the Gate 1 eval results document that
//   `npm run eval:run -- --out <file>` writes. It scores retrieval on
//   LongMemEval-cleaned, not the user's own use, and the page says so.
//
// A recall is counted as one distinct `used_at` per client: the server stamps
// every card one recall returns with the same time. A recall that returned no
// card leaves no row and is not counted. Uses of a permanently deleted card
// go with it (ON DELETE CASCADE), so the counts drop after a delete.

import type { Database } from "../store/db.js";
import { countPinnedRules } from "./hook-store.js";
import {
  FACT_STATUSES,
  HOOK_SOURCES,
  USE_CHANNELS,
  type FactStatus,
  type HookSource,
  type IsoTime,
  type UseChannel,
} from "./types.js";

export interface ClientUse {
  /** As the AI client stored it; the renderer strips control characters. */
  readonly client: string;
  readonly channel: UseChannel;
  /** Distinct times this client was sent cards on this channel. */
  readonly sends: number;
  /** Cards sent, counting a card once per send. */
  readonly cardsSent: number;
  readonly lastUsedAt: IsoTime;
}

export type LastHookRun =
  | { readonly outcome: "ok"; readonly at: IsoTime }
  | { readonly outcome: "error"; readonly at: IsoTime; readonly errorCode: string };

export interface HookSourceRuns {
  readonly source: HookSource;
  readonly ok: number;
  readonly failed: number;
  /** Null when this source never ran. */
  readonly last: LastHookRun | null;
}

export interface MeasuredUsage {
  /** Every status, zero included, in FACT_STATUSES order. */
  readonly cardsByStatus: Readonly<Record<FactStatus, number>>;
  /** Current pinned rules without a label: what the hook re-sends after compaction. */
  readonly pinnedRules: number;
  /** By client name, then channel in USE_CHANNELS order. */
  readonly clients: readonly ClientUse[];
  /** One entry per source, in HOOK_SOURCES order. */
  readonly hookRuns: readonly HookSourceRuns[];
}

export function measureUsage(database: Database): MeasuredUsage {
  const cardsByStatus: Record<FactStatus, number> = {
    current: 0,
    unclear: 0,
    pending: 0,
    paused: 0,
    rejected: 0,
    superseded: 0,
    archived: 0,
  };
  for (const row of database.all("SELECT status, COUNT(*) AS n FROM facts GROUP BY status")) {
    const status = FACT_STATUSES.find((candidate) => candidate === row.status);
    if (status === undefined) throw new Error("facts row has a status outside the schema");
    cardsByStatus[status] = count(row.n);
  }
  return {
    cardsByStatus,
    // The rules the hook sends before its size limit, counted over every
    // layer: a session gets those of Me and of its own project. A labelled
    // rule is current but never sent.
    pinnedRules: countPinnedRules(database),
    clients: clientUses(database),
    hookRuns: hookRuns(database),
  };
}

function clientUses(database: Database): readonly ClientUse[] {
  const uses = database
    .all(
      `SELECT client, channel, COUNT(DISTINCT used_at) AS sends, COUNT(*) AS cards,
         MAX(used_at) AS last_used_at
       FROM fact_uses GROUP BY client, channel`,
    )
    .map((row): ClientUse => {
      const channel = USE_CHANNELS.find((candidate) => candidate === row.channel);
      if (channel === undefined) throw new Error("fact_uses row has a channel outside the schema");
      return {
        client: text(row.client),
        channel,
        sends: count(row.sends),
        cardsSent: count(row.cards),
        lastUsedAt: text(row.last_used_at),
      };
    });
  // Sorted here, not in SQL: SQLite collation and the channel order are not ours.
  return uses.sort(
    (first, second) =>
      compareText(first.client, second.client) ||
      USE_CHANNELS.indexOf(first.channel) - USE_CHANNELS.indexOf(second.channel),
  );
}

/** Runs per hook source, in HOOK_SOURCES order; `lomet view` and `lomet doctor` show them too. */
export function hookRuns(database: Database): readonly HookSourceRuns[] {
  return HOOK_SOURCES.map((source): HookSourceRuns => {
    const totals = database.get(
      `SELECT COALESCE(SUM(outcome = 'ok'), 0) AS ok, COALESCE(SUM(outcome = 'error'), 0) AS failed
       FROM hook_runs WHERE source = ?`,
      [source],
    );
    const lastRow = database.get(
      "SELECT at, outcome, error_code FROM hook_runs WHERE source = ? ORDER BY at DESC, id DESC LIMIT 1",
      [source],
    );
    return {
      source,
      ok: count(totals?.ok),
      failed: count(totals?.failed),
      last: lastRow === undefined ? null : lastRun(lastRow),
    };
  });
}

function lastRun(row: Readonly<Record<string, unknown>>): LastHookRun {
  const at = text(row.at);
  if (row.outcome === "ok") return { outcome: "ok", at };
  if (row.outcome === "error") return { outcome: "error", at, errorCode: text(row.error_code) };
  throw new Error("hook_runs row has an outcome outside the schema");
}

// ---------------------------------------------------------------- test set

/** Where `lomet usage` looks for eval results, relative to the data dir. */
export const EVAL_RESULTS_FILE = "eval/results.json";
/** A results document holds one row per question per retriever; 16 MiB is ample. */
export const EVAL_RESULTS_MAX_BYTES = 16 * 1024 * 1024;

export interface EvalRetrieverScore {
  /** As the document names it; the renderer strips control characters. */
  readonly retriever: string;
  readonly role: "claim-baseline" | "floor" | "other";
  readonly scored: number;
  /** Mean session-level Recall@5, the primary metric of the eval (docs/eval/gate1.md), 0 to 1. */
  readonly sessionRecall5: number | null;
}

export interface EvalResults {
  readonly generatedAt: string;
  readonly datasetSha256: string;
  readonly scores: readonly EvalRetrieverScore[];
}

type EvalResultsProblem =
  { readonly kind: "not-json"; readonly cause: unknown } | { readonly kind: "wrong-shape" };

export type ParsedEvalResults =
  | { readonly kind: "ok"; readonly results: EvalResults }
  | { readonly kind: "invalid"; readonly problem: EvalResultsProblem };

const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Reads the fields the usage page shows from an eval results document
 * (`kind: "lomet-eval-results"`, eval/commands.ts). Anything else in the
 * document is ignored; a missing or mistyped shown field makes it invalid.
 */
export function parseEvalResults(json: string): ParsedEvalResults {
  let document: unknown;
  try {
    document = JSON.parse(json);
  } catch (error) {
    return { kind: "invalid", problem: { kind: "not-json", cause: error } };
  }
  const results = evalResults(document);
  return results === undefined
    ? { kind: "invalid", problem: { kind: "wrong-shape" } }
    : { kind: "ok", results };
}

function evalResults(document: unknown): EvalResults | undefined {
  if (!isRecord(document)) return undefined;
  if (document.kind !== "lomet-eval-results" || document.retrievalOnly !== true) return undefined;
  const { generatedAt, lock, baselines, results } = document;
  if (typeof generatedAt !== "string" || Number.isNaN(Date.parse(generatedAt))) return undefined;
  if (!isRecord(lock) || typeof lock.datasetSha256 !== "string") return undefined;
  if (!SHA256_HEX.test(lock.datasetSha256)) return undefined;
  if (!isRecord(baselines) || !Array.isArray(results)) return undefined;
  const { claim, floor } = baselines;
  if (typeof claim !== "string" || typeof floor !== "string") return undefined;
  const scores: EvalRetrieverScore[] = [];
  for (const summary of results) {
    const score = retrieverScore(summary, claim, floor);
    if (score === undefined) return undefined;
    scores.push(score);
  }
  return { generatedAt, datasetSha256: lock.datasetSha256, scores };
}

function retrieverScore(
  summary: unknown,
  claim: string,
  floor: string,
): EvalRetrieverScore | undefined {
  if (!isRecord(summary) || typeof summary.retriever !== "string") return undefined;
  const { counts, means } = summary;
  if (!isRecord(counts) || !isCount(counts.scored) || !isRecord(means)) return undefined;
  const session = means.session;
  let sessionRecall5: number | null = null;
  if (session !== null) {
    if (!isRecord(session) || !isShare(session.recall5)) return undefined;
    sessionRecall5 = session.recall5;
  }
  const retriever = summary.retriever;
  return {
    retriever,
    role: retriever === claim ? "claim-baseline" : retriever === floor ? "floor" : "other",
    scored: counts.scored,
    sessionRecall5,
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isShare(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 1;
}

function count(value: unknown): number {
  if (!isCount(value)) throw new Error("a count column is not a count");
  return value;
}

function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("a text column is not text");
  return value;
}

function compareText(first: string, second: string): number {
  return first < second ? -1 : first > second ? 1 : 0;
}
