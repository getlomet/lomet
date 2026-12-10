// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Cards "added by AI" (docs/memory-design.md section 10). Lomet knows how a
// card arrived, not who wrote its words, so the mark is about the route: a
// card an AI client saved over MCP (its
// episode's actor is `ai:<client>`), or one `lomet remember` saved with no
// person at the keyboard (a pipe, a script, an AI's shell). Cards a person
// typed at a keyboard are not marked.
//
// A remember from a pipe keeps the CLI's origin (`user_typed`); its
// episode's `source_ref`, always NULL for a card typed in the CLI, holds
// PIPE_SOURCE_REF instead. The trust gate holds such a card as unconfirmed
// (trust.ts, `withoutKeyboard`), so an AI sees it marked so and it never
// replaces an approved card at once. No migration: the episode row is
// append-only, so the mark never changes, even after an edit. Without a
// person at the keyboard only a card already marked may be edited
// (cli/memory-commands.ts), so an edit cannot hide a pipe's words either.
//
// For the user's terminal (`lomet now`, `lomet privacy`, `lomet list
// --added-by-ai`, `lomet show`, `lomet changes`, `lomet morning`). The one
// place it reaches a file an AI may read is the view's change log, which
// says a pipe or script saved a Me card rather than "you".

import type { Database } from "../store/db.js";
import type { Origin } from "./types.js";
import { layerCondition, type SessionLayer } from "./visible.js";

/** The episode `source_ref` of a card `lomet remember` saved without a person at the keyboard. */
export const PIPE_SOURCE_REF = "lomet-cli:no-keyboard";

/** True for a card `lomet remember` saved from a pipe or a script. */
export function isAddedFromPipe(source: {
  readonly origin: Origin;
  readonly sourceRef: string | null;
}): boolean {
  return source.origin === "user_typed" && source.sourceRef === PIPE_SOURCE_REF;
}

/** True for a card whose episode says `lomet remember` saved it from a pipe or a script. */
export function isCardAddedFromPipe(database: Database, episodeId: string): boolean {
  const row = database.get("SELECT origin, source_ref FROM episodes WHERE id = ?", [episodeId]);
  return row?.origin === "user_typed" && row.source_ref === PIPE_SOURCE_REF;
}

/** True for a card added by AI: saved over MCP, or by `lomet remember` from a pipe. */
export function isCardAddedByAi(database: Database, factId: string): boolean {
  return (
    database.get(`SELECT 1 AS hit FROM facts WHERE id = ? AND ${addedByAiCondition()}`, [factId])
      ?.hit === 1
  );
}

/**
 * A SQL condition on a `facts` row, aliased or not: the card was added by
 * AI. `episode_id` is unqualified so it names the outer row (episodes has no
 * such column). PIPE_SOURCE_REF is a constant with no quote in it.
 */
export function addedByAiCondition(): string {
  return `EXISTS (SELECT 1 FROM episodes e WHERE e.id = episode_id
    AND (e.actor GLOB 'ai:?*' OR (e.origin = 'user_typed' AND e.source_ref = '${PIPE_SOURCE_REF}')))`;
}

/**
 * A SQL condition on an `ops` row named `op` (a table name or alias): the
 * `remember` of a card `lomet remember` saved without a person at the
 * keyboard. Its actor is `user`, so the change lists would otherwise leave
 * it out as the user's own change. `op` is a constant from the caller.
 */
export function pipeRememberCondition(op: string): string {
  return `(${op}.type = 'remember' AND ${op}.actor = 'user' AND EXISTS (
    SELECT 1 FROM facts pf JOIN episodes pe ON pe.id = pf.episode_id
    WHERE pf.id = ${op}.fact_id AND pe.origin = 'user_typed' AND pe.source_ref = '${PIPE_SOURCE_REF}'))`;
}

/** Current cards added by AI in the layer an AI session there reads, by layer. */
export interface AddedByAiCounts {
  readonly me: number;
  readonly project: number;
}

/**
 * The cards an AI session in `layer` sees (current, Me and its project) that
 * were added by AI. Never counts another project, secret or not.
 */
export function countAddedByAi(database: Database, layer: SessionLayer): AddedByAiCounts {
  const condition = layerCondition(layer);
  const row = database.get(
    `SELECT COALESCE(SUM(project_id IS NULL), 0) AS me,
       COALESCE(SUM(project_id IS NOT NULL), 0) AS project
     FROM facts WHERE status = 'current' AND ${condition.sql} AND ${addedByAiCondition()}`,
    condition.params,
  );
  const me = row?.me;
  const project = row?.project;
  if (typeof me !== "number" || typeof project !== "number") {
    throw new Error("the added-by-AI counts are not numbers");
  }
  return { me, project };
}
