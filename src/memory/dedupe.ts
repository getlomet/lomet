// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Exact-duplicate detection for the write path (docs/memory-design.md
// section 3). A new card whose text equals a current card's text, once
// folded (case, white space, Unicode compatibility forms, invisible
// characters), with the same kind and scope in the same layer, is a
// correction of that card:
// it records the card and its version, and supersedes it when the new card
// is current.
//
// Only current cards are candidates. They are the cards the AI can already
// see, so naming one in a result reveals nothing, and a pending, paused or
// rejected card is never matched, echoed or revived by a new remember.

import type { Database } from "../store/db.js";
import { factsWith } from "./fact-row.js";
import { comparableText } from "./normalize.js";
import type { Fact, FactKind } from "./types.js";

export interface DuplicateQuery {
  readonly text: string;
  readonly kind: FactKind;
  readonly scope: string;
  /** The layer the new card is written to (null: Me). Only its cards are candidates. */
  readonly projectId: string | null;
}

/** The newest current card that duplicates the text, if any. */
export function findCurrentDuplicate(database: Database, query: DuplicateQuery): Fact | undefined {
  const wanted = comparableText(query.text);
  // Ids are ULIDs, so the last match is the newest. A scan is enough for the
  // card counts of one person's memory.
  return factsWith(database, {
    status: "current",
    kind: query.kind,
    scope: query.scope,
    projectId: query.projectId,
  })
    .filter((fact) => comparableText(fact.text) === wanted)
    .at(-1);
}
