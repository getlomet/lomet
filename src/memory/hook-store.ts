// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// What the Claude Code hooks read from and write to the store
// (docs/memory-design.md A11, sections 2 and 5). src/hooks never imports
// src/store, so cli/hook wires these functions into the hooks.
//
// - The SessionStart hook reads approved pinned rules through the AI-visible
//   producer and records one hook_runs row per run, with the uses of the
//   rules it sent.
// - The UserPromptSubmit hook records the prompt for quote checks (A8),
//   under the project it was typed in (NULL for Me).
// - Both prune recent_prompts older than 24 hours in the same transaction.
// - Obvious secrets are redacted from a prompt before it is kept (section 5).

import type { UlidFactory } from "../core/ulid.js";
import type { Result } from "../core/result.js";
import type { Database, TransactionError } from "../store/db.js";
import { recordFactUses } from "./recall.js";
import { redactSecrets } from "./redact.js";
import { QUOTE_WINDOW_MS } from "./remember.js";
import { isoTime, type HookOutcome, type HookSource, type IsoTime } from "./types.js";
import {
  layerCondition,
  layerProjectId,
  visibleFactsByIds,
  type AiVisibleFact,
  type SessionLayer,
} from "./visible.js";

/** The AI client that runs these hooks; fact_uses names it. */
const HOOK_CLIENT = "claude-code";

export interface HookStoreContext {
  readonly database: Database;
  readonly nowMs: () => number;
  readonly newId: UlidFactory;
}

/**
 * Pinned rules the user approved, in the session's layer, oldest first. An
 * approved rule is a current rule (section 3). A label means the user has
 * not vouched for the text, so a labelled card is left out even when it is
 * current.
 */
export function pinnedRules(database: Database, layer: SessionLayer): readonly AiVisibleFact[] {
  // The ids are picked in SQL, in the layer, so the hook does not load every
  // card; the cards themselves come from the AI-visible producer, which
  // applies the layer again.
  const inLayer = layerCondition(layer);
  const ruleIds = database
    .all(
      `SELECT id FROM facts
       WHERE status = 'current' AND kind = 'rule' AND pinned = 1 AND label IS NULL
         AND ${inLayer.sql}
       ORDER BY id`,
      inLayer.params,
    )
    .map((row) => {
      if (typeof row.id !== "string") throw new Error("facts.id is not text");
      return row.id;
    });
  return visibleFactsByIds(database, layer, ruleIds);
}

/**
 * How many approved pinned rules there are in every layer, for the user's
 * own pages (`lomet usage`, `lomet doctor`). A count only; it reads no card.
 */
export function countPinnedRules(database: Database): number {
  const count = database.get(
    `SELECT count(*) AS n FROM facts
     WHERE status = 'current' AND kind = 'rule' AND pinned = 1 AND label IS NULL`,
  )?.n;
  if (typeof count !== "number") throw new Error("count(*) returned no number");
  return count;
}

export type HookRunRecord =
  | {
      readonly outcome: Extract<HookOutcome, "ok">;
      readonly source: HookSource;
      /** The session's layer, kept with each use of a rule sent. */
      readonly layer: SessionLayer;
      /** The ids of the rules sent, in the order sent. */
      readonly sentIds: readonly string[];
      readonly leftOut: number;
    }
  | {
      readonly outcome: Extract<HookOutcome, "error">;
      readonly source: HookSource;
      /** A fixed code, never card text. */
      readonly errorCode: string;
    };

/** What a render of the rules reports back for the hook_runs row. */
export interface RulesSent {
  readonly sentIds: readonly string[];
  readonly leftOut: number;
}

/**
 * In one write transaction: works out the session's layer with `resolveLayer`,
 * reads the approved pinned rules of that layer, renders them with `render`,
 * and records the ok run and the use of each rule sent. So a card paused,
 * edited or purged by another process is either sent and recorded, or
 * neither; a failed record means nothing is sent.
 */
export function sendPinnedRules<Rendered extends RulesSent>(
  context: HookStoreContext,
  source: HookSource,
  resolveLayer: (database: Database) => SessionLayer,
  render: (rules: readonly AiVisibleFact[]) => Rendered,
): Result<Rendered, TransactionError> {
  const { database } = context;
  return database.writeTransaction(() => {
    const layer = resolveLayer(database);
    const rendered = render(pinnedRules(database, layer));
    writeRun(context, {
      outcome: "ok",
      source,
      layer,
      sentIds: rendered.sentIds,
      leftOut: rendered.leftOut,
    });
    return rendered;
  });
}

/**
 * Writes one hook_runs row and, for an ok run, a hook use of each rule sent.
 * Prunes old prompts in the same transaction.
 */
export function recordHookRun(
  context: HookStoreContext,
  run: HookRunRecord,
): Result<void, TransactionError> {
  return context.database.writeTransaction(() => {
    writeRun(context, run);
  });
}

function writeRun(context: HookStoreContext, run: HookRunRecord): void {
  const { database } = context;
  const nowMs = context.nowMs();
  const at = isoTime(nowMs);
  prune(database, nowMs);
  if (run.outcome === "error") {
    database.run(
      "INSERT INTO hook_runs (id, at, source, outcome, error_code) VALUES (?, ?, ?, 'error', ?)",
      [context.newId(), at, run.source, run.errorCode],
    );
    return;
  }
  database.run(
    `INSERT INTO hook_runs (id, at, source, outcome, rules_sent, rules_left_out)
       VALUES (?, ?, ?, 'ok', ?, ?)`,
    [context.newId(), at, run.source, run.sentIds.length, run.leftOut],
  );
  recordFactUses(
    database,
    run.sentIds,
    { client: HOOK_CLIENT, channel: "hook", layer: run.layer, tool: "hook" },
    at,
  );
}

/**
 * Records a prompt for quote checks, with obvious secrets redacted, and
 * prunes old ones. `resolveLayer` gives the layer it was typed in; the
 * prompt is kept under that layer's project (NULL for Me), and the quote
 * check reads only the prompts of the card's own layer. `undefined` means
 * the layer is not known well enough to keep the prompt at all.
 */
export function recordPrompt(
  context: HookStoreContext,
  prompt: { readonly sessionId: string; readonly text: string },
  resolveLayer: (database: Database) => SessionLayer | undefined,
): Result<void, TransactionError> {
  const { database } = context;
  return database.writeTransaction(() => {
    const nowMs = context.nowMs();
    prune(database, nowMs);
    // A blank prompt can verify no quote, so it is not kept.
    if (prompt.text.trim() === "") return;
    const layer = resolveLayer(database);
    if (layer === undefined) return;
    database.run(
      "INSERT INTO recent_prompts (id, at, session_id, text, project_id) VALUES (?, ?, ?, ?, ?)",
      [
        context.newId(),
        isoTime(nowMs),
        prompt.sessionId,
        // node:sqlite in Node 22 cuts a bound string at its first NUL. The
        // quote check folds control characters away (comparableText), so
        // dropping NULs here matches exactly what it would have matched.
        redactSecrets(prompt.text).replaceAll("\u0000", ""),
        layerProjectId(layer),
      ],
    );
  });
}

/** What recent_prompts holds now, for `lomet doctor`. */
export interface RecentPromptsSummary {
  readonly count: number;
  /** When the oldest row was recorded; null when there are none. */
  readonly oldestAt: IsoTime | null;
}

export function recentPromptsSummary(database: Database): RecentPromptsSummary {
  const row = database.get("SELECT count(*) AS n, min(at) AS oldest FROM recent_prompts");
  const count = row?.n;
  const oldest = row?.oldest;
  if (typeof count !== "number") throw new Error("count(*) returned no number");
  return { count, oldestAt: typeof oldest === "string" ? oldest : null };
}

// The quote check accepts prompts with at >= now - 24 h, so the rest go.
function prune(database: Database, nowMs: number): void {
  database.run("DELETE FROM recent_prompts WHERE at < ?", [isoTime(nowMs - QUOTE_WINDOW_MS)]);
}
