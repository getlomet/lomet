// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// What the terminal viewer shows (`lomet view`, docs/memory-design.md
// A13): the cards in use, the pending queue apart from them, paused cards,
// counts of the cards no longer in use, hook health, a delete that is not
// finished, and pinned rules an AI client paused. This screen is for the
// user, so it reads every status; it never reaches an AI client, and it
// records no use of any card. Reads only; the caller has run the sweep.

import type { Database } from "../store/db.js";
import { isCardAddedFromPipe } from "./added-by-ai.js";
import { FACT_COLUMNS, factFromRow, readFact } from "./fact-row.js";
import { aiPausedPinnedRules, hookHealth, type AiPausedRule, type HookHealth } from "./health.js";
import { readPendingPurge, type PendingPurge } from "./purge.js";
import {
  EVERY_LAYER,
  hiddenCards,
  isInReach,
  reachCondition,
  type CardReach,
  type HiddenCards,
} from "./reach.js";
import type { Fact, FactStatus } from "./types.js";

export interface ViewerScreen {
  /** Current cards: pinned first, then newest first. */
  readonly inUse: readonly Fact[];
  /** Pending and unclear cards, oldest first: never sent to the AI until the user says yes. */
  readonly waiting: readonly Fact[];
  /** Ids of the waiting cards `lomet remember` saved from a pipe or a script (added by AI). */
  readonly waitingFromPipe: ReadonlySet<string>;
  /** Paused cards, newest first. */
  readonly paused: readonly Fact[];
  /** Cards no longer in use, counted only. */
  readonly notInUse: Readonly<Record<"rejected" | "superseded" | "archived", number>>;
  readonly hooks: readonly HookHealth[];
  /** A committed delete whose checkpoint or view rewrite is still to run. */
  readonly pendingPurge: PendingPurge | undefined;
  readonly aiPausedRules: readonly AiPausedRule[];
  /** Listed cards of other projects that were left out (section 10). */
  readonly elsewhere: HiddenCards;
}

/** The statuses `lomet view` lists card by card. */
const LISTED_STATUSES: readonly FactStatus[] = ["current", "pending", "unclear", "paused"];

/**
 * The screen for the cards in `reach` (docs/memory-design.md section 10: Me
 * and the current project). Every layer when no reach is given.
 */
export function readViewerScreen(database: Database, reach: CardReach = EVERY_LAYER): ViewerScreen {
  const waiting = cards(database, reach, ["pending", "unclear"], "id ASC");
  return {
    inUse: cards(database, reach, ["current"], "pinned DESC, id DESC"),
    waiting,
    waitingFromPipe: new Set(
      waiting
        .filter((card) => isCardAddedFromPipe(database, card.episodeId))
        .map((card) => card.id),
    ),
    paused: cards(database, reach, ["paused"], "id DESC"),
    notInUse: {
      rejected: countStatus(database, reach, "rejected"),
      superseded: countStatus(database, reach, "superseded"),
      archived: countStatus(database, reach, "archived"),
    },
    hooks: hookHealth(database),
    pendingPurge: readPendingPurge(database),
    aiPausedRules: aiPausedRulesInReach(database, reach),
    elsewhere: hiddenCards(
      database,
      reach,
      ["status IN (SELECT value FROM json_each(?))"],
      [JSON.stringify(LISTED_STATUSES)],
    ),
  };
}

/**
 * The pinned rules an AI client paused, of the cards in `reach`: `lomet
 * view` and `lomet doctor` print their text, so another project's stay out.
 */
export function aiPausedRulesInReach(
  database: Database,
  reach: CardReach,
): readonly AiPausedRule[] {
  return aiPausedPinnedRules(database).filter((rule) => {
    const card = readFact(database, rule.factId);
    if (card === undefined) throw new Error("a paused rule was read without its card");
    return isInReach(database, card, reach);
  });
}

type CardOrder = "pinned DESC, id DESC" | "id ASC" | "id DESC";

function cards(
  database: Database,
  reach: CardReach,
  statuses: readonly FactStatus[],
  order: CardOrder,
): Fact[] {
  const inReach = reachCondition(reach);
  return database
    .all(
      `SELECT ${FACT_COLUMNS} FROM facts
       WHERE status IN (SELECT value FROM json_each(?)) AND ${inReach.sql} ORDER BY ${order}`,
      [JSON.stringify(statuses), ...inReach.params],
    )
    .map(factFromRow);
}

function countStatus(database: Database, reach: CardReach, status: FactStatus): number {
  const inReach = reachCondition(reach);
  const count = database.get(
    `SELECT count(*) AS n FROM facts WHERE status = ? AND ${inReach.sql}`,
    [status, ...inReach.params],
  )?.n;
  if (typeof count !== "number") throw new Error("count(*) returned no number");
  return count;
}
