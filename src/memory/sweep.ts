// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The sweep that runs when a process opens the store (docs/memory-design.md
// sections 2 and 3), with the injected clock, in one write transaction:
//
// - A row left in purge_gate would keep the delete triggers on episodes and
//   cards open for good. Only a purge transaction writes it and clears it
//   before commit, so a row seen here is a bug. It is cleared, and the time
//   goes in meta for `lomet doctor` to warn about.
// - Recent prompts older than 24 hours are pruned (A8).
// - A card pending for more than 30 days is archived: not used, not asked
//   about again, not deleted. Each archive is a `system` op, so it is listed
//   as an auto-edit with its undo id. The 30 days count from the card's last
//   change, so an undone archive gets a fresh 30 days.

import type { Result } from "../core/result.js";
import type { TransactionError } from "../store/db.js";
import { factSnapshot, insertOp, pendingSince, updateVersioned } from "./fact-row.js";
import { QUOTE_WINDOW_MS, type WriteContext } from "./remember.js";
import { isoTime } from "./types.js";

export const PENDING_ARCHIVE_MS = 30 * 24 * 60 * 60 * 1000;

/** The meta key that records when the sweep found purge_gate open. */
export const PURGE_GATE_CLEARED_KEY = "purge_gate_cleared_at";

export interface Swept {
  readonly archivedIds: readonly string[];
  readonly promptsPruned: number;
  readonly purgeGateCleared: boolean;
}

export function sweep(context: WriteContext): Result<Swept, TransactionError> {
  const { database } = context;
  return database.writeTransaction((): Swept => {
    const nowMs = context.nowMs();
    const at = isoTime(nowMs);
    const purgeGateCleared = database.run("DELETE FROM purge_gate") > 0;
    if (purgeGateCleared) {
      database.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", [
        PURGE_GATE_CLEARED_KEY,
        at,
      ]);
    }
    const promptsPruned = database.run("DELETE FROM recent_prompts WHERE at < ?", [
      isoTime(nowMs - QUOTE_WINDOW_MS),
    ]);
    const archivedIds: string[] = [];
    for (const fact of pendingSince(database, isoTime(nowMs - PENDING_ARCHIVE_MS))) {
      const opId = context.newId();
      insertOp(database, {
        id: opId,
        at,
        actor: "system",
        type: "archive",
        factId: fact.id,
        before: factSnapshot(fact),
        after: factSnapshot({ ...fact, status: "archived" }),
        undoes: null,
      });
      updateVersioned(database, fact, { status: "archived" }, opId, at);
      archivedIds.push(fact.id);
    }
    return { archivedIds, promptsPruned, purgeGateCleared };
  });
}
