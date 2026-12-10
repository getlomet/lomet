// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The morning card (docs/memory-design.md section
// 2): the changes the user did not make in the last 24 hours, by the injected
// clock, each with its undo id. They are the ops of Lomet (`system`: dedupe
// supersedes, archives) and of AI clients (`ai:<client>`), the same set as the
// auto-edit list in ops.ts, cut to a time window.
//
// The card text comes from the card as it is now, never from an op payload.
// A permanently deleted card has no row left, so its text cannot reach the
// card (memory-design section 8); the item says only that it was deleted.

import type { Database } from "../store/db.js";
import { pipeRememberCondition } from "./added-by-ai.js";
import { isUndoableOpType } from "./ops.js";
import { EVERY_LAYER, reachCondition, type CardReach } from "./reach.js";
import { isFactKind, isFactStatus, isOpType, isoTime, parseActor } from "./types.js";
import type { ChangeActor, FactKind, FactStatus, IsoTime, OpType } from "./types.js";

export const MORNING_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The card an op names, as it is now. */
export type MorningCardState =
  | { readonly kind: "none" }
  | { readonly kind: "deleted"; readonly factId: string }
  | {
      readonly kind: "card";
      readonly factId: string;
      readonly text: string;
      readonly cardKind: FactKind;
      readonly status: FactStatus;
      readonly pinned: boolean;
    };

export type MorningUndo =
  | { readonly kind: "undo-id"; readonly opId: string }
  | { readonly kind: "undone"; readonly undoneBy: string }
  /** A delete tombstone, or an op whose payload a permanent delete emptied. */
  | { readonly kind: "not-undoable" };

export interface MorningItem {
  readonly opId: string;
  readonly at: IsoTime;
  /** Never `user`: the user's own changes are not listed; a pipe's remember is. */
  readonly actor: Exclude<ChangeActor, "user">;
  readonly type: OpType;
  readonly card: MorningCardState;
  readonly undo: MorningUndo;
}

export interface MorningCard {
  /** The window is `since` < op time <= `until`. */
  readonly since: IsoTime;
  readonly until: IsoTime;
  /** Newest first. Empty when nothing changed: the card then stays quiet. */
  readonly items: readonly MorningItem[];
}

/** The morning card at `nowMs`. Reads only; the caller has run the sweep. */
export function morningCard(
  database: Database,
  nowMs: number,
  reach: CardReach = EVERY_LAYER,
): MorningCard {
  const since = isoTime(nowMs - MORNING_WINDOW_MS);
  const until = isoTime(nowMs);
  return { since, until, items: autoEditItems(database, { since, until }, reach) };
}

/** Ops with `since` < op time <= `until`. */
export interface ChangeWindow {
  readonly since: IsoTime;
  readonly until: IsoTime;
}

/**
 * Every change Lomet or an AI client made, newest first, each with the card
 * as it is now and its undo id; only those inside `window` when one is
 * given. `lomet changes` lists them all and the morning card the last
 * 24 hours, so both read one query. Reads only.
 */
export function autoEditItems(
  database: Database,
  window?: ChangeWindow,
  reach: CardReach = EVERY_LAYER,
): readonly MorningItem[] {
  const windowSql = window === undefined ? "" : " AND o.at > ? AND o.at <= ?";
  // An op whose card is gone, or that names none, says nothing of another
  // project, so it stays; an op on a card outside `reach` is left out.
  const inReach = reachCondition(reach, "f");
  // A card a pipe saved is the user's op in the log but added by AI, so it
  // is listed with the changes an AI client made.
  const fromPipe = pipeRememberCondition("o");
  return database
    .all(
      `SELECT o.id, o.at, o.actor, o.type, o.fact_id, o.after_json IS NOT NULL AS has_payload,
         (SELECT u.id FROM ops u WHERE u.undoes = o.id) AS undone_by,
         ${fromPipe} AS from_pipe,
         f.id AS card_id, f.text, f.kind, f.status, f.pinned
       FROM ops o LEFT JOIN facts f ON f.id = o.fact_id
       WHERE (o.actor <> 'user' OR ${fromPipe})${windowSql} AND (f.id IS NULL OR ${inReach.sql})
       ORDER BY o.at DESC, o.id DESC`,
      [...(window === undefined ? [] : [window.since, window.until]), ...inReach.params],
    )
    .map((row): MorningItem => {
      const parsed = parseActor(row.actor);
      const actor = parsed === "user" && row.from_pipe === 1 ? "pipe" : parsed;
      const type = row.type;
      if (actor === undefined || actor === "user" || !isOpType(type)) {
        throw new Error("ops row has an actor or type outside the schema");
      }
      const opId = text(row.id);
      const undoneBy = typeof row.undone_by === "string" ? row.undone_by : null;
      return {
        opId,
        at: text(row.at),
        actor,
        type,
        card: cardState(row.fact_id, row),
        undo:
          undoneBy !== null
            ? { kind: "undone", undoneBy }
            : !isUndoableOpType(type) || row.has_payload !== 1
              ? { kind: "not-undoable" }
              : { kind: "undo-id", opId },
      };
    });
}

function cardState(factId: unknown, row: Readonly<Record<string, unknown>>): MorningCardState {
  if (factId === null) return { kind: "none" };
  const id = text(factId);
  if (row.card_id === null) return { kind: "deleted", factId: id };
  const { kind, status } = row;
  if (!isFactKind(kind) || !isFactStatus(status)) {
    throw new Error("facts row has a kind or status outside the schema");
  }
  return {
    kind: "card",
    factId: id,
    text: text(row.text),
    cardKind: kind,
    status,
    pinned: row.pinned === 1,
  };
}

function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("a text column is not text");
  return value;
}
