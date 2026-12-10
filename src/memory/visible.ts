// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The AI-visible choke point (docs/memory-design.md sections 4 and 9). This
// module is the only producer of AiVisibleFact, and it reads cards only from
// the SQL view ai_visible_layers (migration 6: status = 'current' and nothing
// else, every layer). Every AI-facing renderer (MCP results, hook output, the markdown
// view) accepts only AiVisibleFact, so a card of any other status cannot
// reach one.
//
// The layer is part of every read (migration 6). A session sees Me, plus the
// cards of its own project when it is in one. Each producer here takes a
// SessionLayer and puts it in the SQL, and there is no producer without one,
// so no AI-facing code can read the cards of every project. A secret
// project needs no extra rule: no project's cards are read outside it.
//
// The older view ai_visible_facts holds current Me cards only since
// migration 6, so a `lomet mcp` of an older build that is still running
// after the upgrade reads no project's card. This module does not read it.
//
// The brand is keyed by a unique symbol that is declared here and never
// exported, so no other module can write an object literal of this type.
// Elsewhere one could only be claimed (an assertion, a type guard, an
// overload, a declare), which the lomet/no-forged-ai-visible lint rule bans
// outside this file (scripts/eslint/no-forged-ai-visible.mjs). The rule finds
// the brand by this symbol's name, so rename both together.

import type { Database } from "../store/db.js";
import { FACT_COLUMNS, factFromRow } from "./fact-row.js";
import type { Fact } from "./types.js";

declare const aiVisibleBrand: unique symbol;

/** A card the AI may see. Every AI-facing renderer accepts only this type. */
export type AiVisibleFact = Fact & {
  readonly status: "current";
  readonly [aiVisibleBrand]: true;
};

/**
 * What one AI session may read: Me alone, or Me and one project. There is
 * no value for "every project".
 */
export type SessionLayer =
  { readonly kind: "me-only" } | { readonly kind: "project"; readonly projectId: string };

export const ME_ONLY: SessionLayer = { kind: "me-only" };

/** The project a session writes its new cards to, or null for Me. */
export function layerProjectId(layer: SessionLayer): string | null {
  return layer.kind === "project" ? layer.projectId : null;
}

/** The layer a card is read in with its own neighbours: Me, or Me and its project. */
export function layerOfCard(card: Pick<Fact, "projectId">): SessionLayer {
  return card.projectId === null ? ME_ONLY : { kind: "project", projectId: card.projectId };
}

/** Whether a session in `layer` may read a card of this project (null: Me). */
export function isInLayer(card: Pick<Fact, "projectId">, layer: SessionLayer): boolean {
  return card.projectId === null || card.projectId === layerProjectId(layer);
}

/** A SQL condition on `project_id`, and its parameters. */
export interface LayerCondition {
  readonly sql: string;
  readonly params: readonly string[];
}

/**
 * The condition every read of the AI-visible view carries. It is never
 * empty, so a query built with it cannot return another project's card.
 */
export function layerCondition(layer: SessionLayer): LayerCondition {
  return layer.kind === "project"
    ? { sql: "(project_id IS NULL OR project_id = ?)", params: [layer.projectId] }
    : { sql: "project_id IS NULL", params: [] };
}

/**
 * The SQL view of AI-visible cards. Search (src/search/fts.ts) filters by it
 * so hidden cards never take a place in a ranked list; only this module turns
 * its rows into cards. The view holds every layer: read it only with
 * layerCondition.
 */
export const AI_VISIBLE_VIEW = "ai_visible_layers";

/** Every AI-visible card of the layer, oldest first. */
export function listVisibleFacts(
  database: Database,
  layer: SessionLayer,
): readonly AiVisibleFact[] {
  const condition = layerCondition(layer);
  return database
    .all(
      `SELECT ${FACT_COLUMNS} FROM ${AI_VISIBLE_VIEW} WHERE ${condition.sql} ORDER BY id`,
      condition.params,
    )
    .map((row) => aiVisible(factFromRow(row), layer));
}

/**
 * The AI-visible cards among `factIds`, in the order given. An id that is
 * missing, hidden or in another layer is left out; the caller cannot tell
 * which.
 */
export function visibleFactsByIds(
  database: Database,
  layer: SessionLayer,
  factIds: readonly string[],
): readonly AiVisibleFact[] {
  if (factIds.length === 0) return [];
  const condition = layerCondition(layer);
  const byId = new Map<string, AiVisibleFact>();
  const rows = database.all(
    `SELECT ${FACT_COLUMNS} FROM ${AI_VISIBLE_VIEW}
     WHERE id IN (SELECT value FROM json_each(?)) AND ${condition.sql}`,
    [JSON.stringify(factIds), ...condition.params],
  );
  for (const row of rows) {
    const fact = aiVisible(factFromRow(row), layer);
    byId.set(fact.id, fact);
  }
  return factIds.flatMap((factId) => byId.get(factId) ?? []);
}

function aiVisible(fact: Fact, layer: SessionLayer): AiVisibleFact {
  // The view holds only current cards and the query names the layer;
  // checking both again here keeps the brand honest even if the view or a
  // query were ever written wrongly.
  if (fact.status !== "current") throw new Error("ai_visible_layers returned a hidden card");
  if (!isInLayer(fact, layer)) throw new Error("ai_visible_layers returned another layer's card");
  // The one place the brand is given: the card came from the view, is
  // current and is in the session's layer.
  return fact as AiVisibleFact;
}

/**
 * The card with this id when a session in `layer` may see it, otherwise
 * undefined, so a hidden card, a card of another layer and a missing card
 * look the same. Used by the ask-back box (ask-back.ts); it reads through
 * the AI-visible view like every other producer.
 */
export function readAiVisibleFact(
  database: Database,
  layer: SessionLayer,
  factId: string,
): AiVisibleFact | undefined {
  return visibleFactsByIds(database, layer, [factId])[0];
}

/** How many AI-visible cards a session in `layer` gets from each side. */
export interface VisibleCounts {
  /** Me cards. */
  readonly me: number;
  /** Cards of the session's project; 0 for a Me-only session. */
  readonly project: number;
}

/** Counts for `lomet now`, from the same view and condition as the cards. */
export function countVisibleFacts(database: Database, layer: SessionLayer): VisibleCounts {
  const condition = layerCondition(layer);
  const row = database.get(
    `SELECT COALESCE(SUM(project_id IS NULL), 0) AS me,
       COALESCE(SUM(project_id IS NOT NULL), 0) AS project
     FROM ${AI_VISIBLE_VIEW} WHERE ${condition.sql}`,
    condition.params,
  );
  const me = row?.me;
  const project = row?.project;
  if (typeof me !== "number" || typeof project !== "number") {
    throw new Error("the card counts are not numbers");
  }
  return { me, project };
}
