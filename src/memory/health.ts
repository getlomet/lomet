// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// What `lomet view` and `lomet doctor` read to show the health of the memory
// (docs/memory-design.md A11 and section 5): hook
// runs per source with the last failure, pinned rules an AI client paused,
// and the stuck purge_gate the sweep cleared. Reads only. These screens are
// for the user in a terminal; none of this reaches an AI client.

import type { Database } from "../store/db.js";
import { PURGE_GATE_CLEARED_KEY } from "./sweep.js";
import { parseActor, type IsoTime } from "./types.js";
import { hookRuns, type HookSourceRuns } from "./usage.js";

export interface HookFailure {
  readonly at: IsoTime;
  /** A fixed hook error code, never card text. */
  readonly errorCode: string;
}

export interface HookHealth extends HookSourceRuns {
  /** The newest failed run of this source, also when a later run worked. */
  readonly lastFailure: HookFailure | null;
}

/** One entry per source, in HOOK_SOURCES order. */
export function hookHealth(database: Database): readonly HookHealth[] {
  return hookRuns(database).map((runs): HookHealth => {
    const row = database.get(
      `SELECT at, error_code FROM hook_runs WHERE source = ? AND outcome = 'error'
       ORDER BY at DESC, id DESC LIMIT 1`,
      [runs.source],
    );
    return {
      ...runs,
      lastFailure: row === undefined ? null : { at: text(row.at), errorCode: text(row.error_code) },
    };
  });
}

/** A pinned rule that is paused, and was last paused by an AI client (`brain_forget`). */
export interface AiPausedRule {
  readonly factId: string;
  readonly text: string;
  /** The AI client's name, as its actor names it. */
  readonly client: string;
  readonly pausedAt: IsoTime;
  /** The pause op, or null when it cannot be undone (its payload was emptied). */
  readonly undoOpId: string | null;
}

/**
 * Pinned rules an AI client paused, newest pause first. The hook does not
 * re-send them after compaction while they stay paused (memory-design
 * section 5), so the user is shown each with the undo id of the pause.
 */
export function aiPausedPinnedRules(database: Database): readonly AiPausedRule[] {
  return database
    .all(
      `SELECT f.id, f.text, o.id AS op_id, o.actor, o.at,
         o.after_json IS NOT NULL AS has_payload,
         EXISTS (SELECT 1 FROM ops u WHERE u.undoes = o.id) AS undone
       FROM facts f JOIN ops o ON o.id = (
         SELECT p.id FROM ops p WHERE p.fact_id = f.id AND p.type = 'pause'
         ORDER BY p.at DESC, p.id DESC LIMIT 1)
       WHERE f.status = 'paused' AND f.kind = 'rule' AND f.pinned = 1
       ORDER BY o.at DESC, f.id`,
    )
    .flatMap((row): AiPausedRule[] => {
      const actor = parseActor(row.actor);
      if (actor === undefined) throw new Error("ops row has an actor outside the schema");
      if (actor === "user" || actor === "system") return [];
      const opId = text(row.op_id);
      return [
        {
          factId: text(row.id),
          text: text(row.text),
          client: actor.slice("ai:".length),
          pausedAt: text(row.at),
          undoOpId: row.has_payload === 1 && row.undone !== 1 ? opId : null,
        },
      ];
    });
}

/**
 * When the open-time sweep last found purge_gate open and cleared it (a
 * Lomet bug), or null when it never did.
 */
export function purgeGateClearedAt(database: Database): IsoTime | null {
  const value = database.get("SELECT value FROM meta WHERE key = ?", [
    PURGE_GATE_CLEARED_KEY,
  ])?.value;
  return typeof value === "string" ? value : null;
}

/** The SQLite library version node:sqlite was built with. */
export function sqliteVersion(database: Database): string {
  return text(database.get("SELECT sqlite_version() AS version")?.version);
}

function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("a text column is not text");
  return value;
}
