// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Which cards a user command in the terminal shows (docs/memory-design.md
// section 10). An AI with a shell can run `lomet list` as easily as the
// user, so by default the terminal shows what an AI session in the same
// place reads over MCP: Me, plus the current project's cards. Every layer is
// shown only with `--all` at a terminal (cli/terminal-gate.ts).
//
// A lesson is a Me card, but one that is not current (waiting, turned down,
// removed) may hold another project's words, and MCP never shows it. So it
// is in reach only for a person at the keyboard; `lomet review` is the place
// to read the waiting ones.
//
// Nothing here is AI-facing: these reads are for the user's terminal, and
// they show cards of every status. visible.ts stays the AI's only door.

import type { Database, SqlValue } from "../store/db.js";
import { isLesson } from "./lessons.js";
import type { Fact } from "./types.js";
import { isInLayer, layerCondition, type LayerCondition, type SessionLayer } from "./visible.js";

export type CardReach =
  /** Me and the session's project: the default. */
  | {
      readonly kind: "layer";
      readonly layer: SessionLayer;
      /** Lessons that are not current: "shown" only to a person at the keyboard. */
      readonly lessonsNotInMe: "shown" | "hidden";
      /**
       * Other secret projects' cards left out: "counted" (and named) only for
       * a person at the keyboard; otherwise they are not counted at all, so a
       * pipe cannot tell that a secret project exists.
       */
      readonly otherSecretProjects: "counted" | "not-counted";
    }
  /** Every layer: `--all` at a terminal, and the existing callers that predate layers. */
  | { readonly kind: "every-layer" };

export const EVERY_LAYER: CardReach = { kind: "every-layer" };

/**
 * A SQL condition on a `facts` row, by default the table `facts` itself, or
 * the one aliased `table` (such as `f`).
 */
export function reachCondition(reach: CardReach, table = "facts"): LayerCondition {
  if (reach.kind === "every-layer") return { sql: "1", params: [] };
  const condition = layerCondition(reach.layer);
  const inLayer = condition.sql.replaceAll("project_id", `${table}.project_id`);
  if (reach.lessonsNotInMe === "shown") return { sql: inLayer, params: condition.params };
  return {
    sql: `(${inLayer}) AND (${table}.status = 'current'
      OR NOT EXISTS (SELECT 1 FROM lessons WHERE lessons.fact_id = ${table}.id))`,
    params: condition.params,
  };
}

export function isInReach(
  database: Database,
  card: Pick<Fact, "id" | "projectId" | "status">,
  reach: CardReach,
): boolean {
  if (reach.kind === "every-layer") return true;
  if (!isInLayer(card, reach.layer)) return false;
  return (
    reach.lessonsNotInMe === "shown" || card.status === "current" || !isLesson(database, card.id)
  );
}

/** Cards a command left out because they belong to other projects. */
export interface HiddenCards {
  readonly cards: number;
  /** How many projects those cards are in. */
  readonly projects: number;
  /** Of those projects, the secret ones, by name. */
  readonly secretNames: readonly string[];
}

/**
 * The cards outside `reach` that match `where` (conditions on the `facts`
 * columns, joined with AND), counted by project. Nothing is hidden with
 * every layer in reach. A lesson left out is a Me card, so it is not
 * counted: the count names projects only. Secret projects are counted only
 * when the reach says so.
 */
export function hiddenCards(
  database: Database,
  reach: CardReach,
  where: readonly string[] = [],
  params: readonly SqlValue[] = [],
): HiddenCards {
  if (reach.kind === "every-layer") return { cards: 0, projects: 0, secretNames: [] };
  const inReach = reachCondition(reach, "f");
  const secretCondition = reach.otherSecretProjects === "counted" ? "" : " AND p.secret = 0";
  const rows = database.all(
    `SELECT p.name, p.secret, count(*) AS cards
     FROM facts f JOIN projects p ON p.id = f.project_id
     WHERE NOT (${inReach.sql})${secretCondition}${where.map((condition) => ` AND (${condition})`).join("")}
     GROUP BY p.id ORDER BY p.name COLLATE NOCASE, p.id`,
    [...inReach.params, ...params],
  );
  let cards = 0;
  const secretNames: string[] = [];
  for (const row of rows) {
    if (typeof row.cards !== "number" || typeof row.name !== "string") {
      throw new Error("a hidden card count does not match the schema");
    }
    cards += row.cards;
    if (row.secret === 1) secretNames.push(row.name);
  }
  return { cards, projects: rows.length, secretNames };
}
