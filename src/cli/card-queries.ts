// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Read-only queries behind the card commands. The
// CLI shows the user cards of every status, of Me and the current project
// (or of every layer with `--all`, docs/memory-design.md section 10); none of
// this output goes to the AI over MCP (section 4).

import { addedByAiCondition } from "../memory/added-by-ai.js";
import { readFact } from "../memory/fact-row.js";
import { hiddenCards, reachCondition, type CardReach, type HiddenCards } from "../memory/reach.js";
import { isOpType, isOrigin, parseActor, type Fact, type OpType } from "../memory/types.js";
import type { Database, SqlValue } from "../store/db.js";
import type { ListFilter } from "./card-args.js";
import type { CardSource } from "./card-report.js";

/** Statuses `lomet list` leaves out unless asked: the history of a card. */
const HISTORY_STATUSES = ["superseded", "rejected", "archived"] as const;
const HISTORY_SQL = `status IN (${HISTORY_STATUSES.map((status) => `'${status}'`).join(", ")})`;

export interface ListedCards {
  readonly cards: readonly Fact[];
  /** Cards the default filter left out because they are history. */
  readonly hiddenCount: number;
  /** Superseded cards in reach that match the filter, whatever its status: the pipe's summary. */
  readonly supersededCount: number;
  /**
   * Cards of other projects that were left out (section 10): those that
   * match the filter, or with "unfiltered" those the default list shows.
   */
  readonly elsewhere: HiddenCards;
}

/**
 * The cards in `reach` that match the filter (section 10: Me and the current
 * project by default). `elsewhereCount` "unfiltered" counts other projects'
 * cards as if no filter was given, so a filter cannot probe what they hold.
 */
export function listCards(
  database: Database,
  filter: ListFilter,
  reach: CardReach,
  elsewhereCount: "matching" | "unfiltered",
): ListedCards {
  const where: string[] = [];
  const params: SqlValue[] = [];
  if (filter.kind !== undefined) {
    where.push("kind = ?");
    params.push(filter.kind);
  }
  if (filter.scope !== undefined) {
    where.push("scope = ?");
    params.push(filter.scope);
  }
  if (filter.addedByAi) where.push(addedByAiCondition());
  const inReach = reachCondition(reach);
  const shared = [...where, inReach.sql];
  const sharedParams = [...params, ...inReach.params];
  if (filter.status === undefined) where.push(`NOT ${HISTORY_SQL}`);
  else if (filter.status !== "all") {
    where.push("status = ?");
    params.push(filter.status);
  }
  const elsewhere =
    elsewhereCount === "matching"
      ? hiddenCards(database, reach, where, params)
      : hiddenCards(database, reach, [`NOT ${HISTORY_SQL}`]);
  const cards = factsWhere(database, [...where, inReach.sql], [...params, ...inReach.params]);
  const hiddenCount =
    filter.status === undefined ? count(database, [...shared, HISTORY_SQL], sharedParams) : 0;
  const supersededCount = count(database, [...shared, "status = 'superseded'"], sharedParams);
  return { cards, hiddenCount, supersededCount, elsewhere };
}

export interface Rules {
  readonly approved: readonly Fact[];
  readonly pending: readonly Fact[];
}

/** Current rules in `reach`, pinned first, and the rules waiting for approval. */
export function listRules(database: Database, reach: CardReach): Rules {
  const inReach = reachCondition(reach);
  const approved = factsWhere(
    database,
    ["kind = 'rule'", "status = 'current'", inReach.sql],
    inReach.params,
  );
  return {
    approved: [
      ...approved.filter((rule) => rule.pinned),
      ...approved.filter((rule) => !rule.pinned),
    ],
    pending: factsWhere(
      database,
      ["kind = 'rule'", "status = 'pending'", inReach.sql],
      inReach.params,
    ),
  };
}

/** The episode behind a card, without its content. */
export function cardSource(database: Database, card: Fact): CardSource {
  const row = database.get("SELECT origin, actor, quote, source_ref FROM episodes WHERE id = ?", [
    card.episodeId,
  ]);
  const actor = parseActor(row?.actor);
  const origin = row?.origin;
  const quote = row?.quote ?? null;
  const sourceRef = row?.source_ref ?? null;
  if (
    actor === undefined ||
    !isOrigin(origin) ||
    (quote !== null && typeof quote !== "string") ||
    (sourceRef !== null && typeof sourceRef !== "string")
  ) {
    // episode_id is a required foreign key and the columns have CHECKs.
    throw new Error("a card has no episode, or the episode does not match the schema");
  }
  return { origin, actor, quote, sourceRef };
}

/**
 * The newest op the user made that undo can still reverse: not an undo, not
 * a delete or a file confirmed after one (`attest`), not a project op, not
 * undone already, with its payload, and not the cancel of a waiting lesson
 * when its project was made secret. As with a delete, `lomet undo` without an id passes over
 * an attest; `lomet undo <its id>` refuses it with a message. Changes made by Lomet
 * or an AI are undone by id (`lomet changes` lists them). Only ops on a
 * card in `reach` count (section 10).
 *
 * "Newest" is the order the ops were written in (rowid; ops are never
 * deleted). Op ids are ULIDs, monotonic only within one process, so two
 * processes in the same millisecond, or a clock that stepped back, could
 * order them the other way.
 */
export function newestUserUndoable(database: Database, reach: CardReach): string | undefined {
  const inReach = reachCondition(reach, "f");
  const reachSql =
    reach.kind === "every-layer"
      ? ""
      : `AND EXISTS (SELECT 1 FROM facts f WHERE f.id = o.fact_id AND (${inReach.sql}))`;
  const id = database.get(
    `SELECT o.id FROM ops o
     WHERE o.actor = 'user'
       AND o.type NOT IN ('undo', 'delete', 'attest', 'project_create', 'project_update')
       AND o.after_json IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM ops u WHERE u.undoes = o.id)
       AND NOT (o.type = 'reject' AND EXISTS (
         SELECT 1 FROM lessons l WHERE l.fact_id = o.fact_id AND l.decision = 'cancelled'
       ))
       ${reachSql}
     ORDER BY o.rowid DESC LIMIT 1`,
    reach.kind === "every-layer" ? [] : inReach.params,
  )?.id;
  return typeof id === "string" ? id : undefined;
}

export function opType(database: Database, opId: string): OpType | undefined {
  const type = database.get("SELECT type FROM ops WHERE id = ?", [opId])?.type;
  return isOpType(type) ? type : undefined;
}

/** The `remember` op that created the card. */
export function rememberOpId(database: Database, factId: string): string {
  const id = database.get("SELECT id FROM ops WHERE fact_id = ? AND type = 'remember'", [
    factId,
  ])?.id;
  if (typeof id !== "string") throw new Error("a new card has no remember op");
  return id;
}

/** Each card's text now and in every earlier version, for the view scrub after a delete. */
export function textsOfCards(
  database: Database,
  factIds: readonly string[],
): ReadonlyMap<string, readonly string[]> {
  const texts = new Map<string, readonly string[]>();
  for (const factId of factIds) {
    const card = readFact(database, factId);
    if (card === undefined) continue;
    const earlier = database
      .all("SELECT text FROM fact_versions WHERE fact_id = ?", [factId])
      .map((row) => row.text)
      .filter((text) => typeof text === "string");
    texts.set(factId, [...new Set([card.text, ...earlier])]);
  }
  return texts;
}

/**
 * The text of every current card in Me: what the markdown view shows. A
 * project card is not in the view, so it keeps no text there.
 */
export function currentMeCardTexts(database: Database): readonly string[] {
  return database
    .all("SELECT text FROM facts WHERE status = 'current' AND project_id IS NULL")
    .map((row) => row.text)
    .filter((text) => typeof text === "string");
}

function factsWhere(
  database: Database,
  where: readonly string[],
  params: readonly SqlValue[],
): readonly Fact[] {
  const clause = where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`;
  return database
    .all(`SELECT id FROM facts${clause} ORDER BY id`, params)
    .map((row) => (typeof row.id === "string" ? readFact(database, row.id) : undefined))
    .filter((fact) => fact !== undefined);
}

function count(database: Database, where: readonly string[], params: readonly SqlValue[]): number {
  const value = database.get(
    `SELECT count(*) AS n FROM facts WHERE ${where.join(" AND ")}`,
    params,
  )?.n;
  if (typeof value !== "number") throw new Error("count(*) returned no number");
  return value;
}
