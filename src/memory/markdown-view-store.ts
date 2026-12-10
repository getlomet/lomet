// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The store reads and writes the markdown view needs, kept apart from the
// core store files. Nothing here returns
// hidden card text: the op log is read without its payloads, and earlier
// texts are only compared, never handed out.

import type { Database, SqlRow } from "../store/db.js";
import type { UlidFactory } from "../core/ulid.js";
import { writeSearchRows } from "../search/fts.js";
import type { SearchSegmenter } from "../search/segment.js";
import { displayText } from "../view/markdown/line.js";
import type { EditProposal } from "../view/markdown/edits.js";
import { pipeRememberCondition } from "./added-by-ai.js";
import { factSnapshot, insertOp, readFact } from "./fact-row.js";
import { OP_TYPES, type Actor, type ChangeActor, type IsoTime, type OpType } from "./types.js";

/** How many recent ops log.md looks at. */
const LOG_WINDOW = 200;

/** Trust of a user edit found in the markdown view (memory-design section 3). */
export const MARKDOWN_EDIT_TRUST = 0.6;

export interface OpSummary {
  readonly at: IsoTime;
  /** `pipe` for the remember of a card `lomet remember` saved with no person at the keyboard. */
  readonly actor: ChangeActor;
  readonly type: OpType;
  readonly factId: string | null;
  /** The user typed the confirm code for this change (migration 8). */
  readonly codeTyped: boolean;
}

/** Pending Me cards. The view is Me only, so a project's pending cards are not counted in it. */
export function countPending(database: Database): number {
  const row = database.get(
    "SELECT count(*) AS pending FROM facts WHERE status = 'pending' AND project_id IS NULL",
  );
  return integer(row?.pending);
}

/**
 * The newest ops, newest first, without their before and after payloads.
 * Only ops that name no card, or name a Me card that still exists, are
 * kept: the view is Me only (section 9), and its log does not count what
 * happens inside a project either. A card deleted for good names no layer
 * any more, so its ops and its tombstone are left out too; otherwise
 * deleting a project card would change the Me log. Project ops name no
 * card but are left out here too, so they never take a slot in the window.
 */
export function recentOps(database: Database, limit: number = LOG_WINDOW): readonly OpSummary[] {
  return database
    .all(
      `SELECT at, actor, type, fact_id, confirmed_by, ${pipeRememberCondition("ops")} AS from_pipe FROM ops
       WHERE type NOT IN ('project_create', 'project_update')
         AND (fact_id IS NULL OR EXISTS (
           SELECT 1 FROM facts f WHERE f.id = ops.fact_id AND f.project_id IS NULL
         ))
       ORDER BY at DESC, id DESC LIMIT ?`,
      [limit],
    )
    .map(opSummary);
}

export function exportHashes(database: Database): ReadonlyMap<string, string> {
  const hashes = new Map<string, string>();
  for (const row of database.all("SELECT path, sha256 FROM export_files")) {
    const { path, sha256 } = row;
    if (typeof path !== "string" || typeof sha256 !== "string") throw schemaMismatch();
    hashes.set(path, sha256);
  }
  return hashes;
}

/** Statements for one write transaction; the caller runs them inside it. */
export function recordExportHashes(
  database: Database,
  records: readonly { readonly path: string; readonly sha256: string }[],
  writtenAt: IsoTime,
): void {
  for (const record of records) {
    database.run(
      `INSERT INTO export_files (path, sha256, written_at) VALUES (?, ?, ?)
       ON CONFLICT (path) DO UPDATE SET sha256 = excluded.sha256, written_at = excluded.written_at`,
      [record.path, record.sha256, writtenAt],
    );
  }
}

/**
 * Every view root (`view.path`) Lomet has written pages to is kept in meta,
 * one key each. Pages left in a root the view was moved away from still
 * hold card text, so a delete searches them too (markdown-view.ts).
 */
const VIEW_ROOT_KEY_PREFIX = "view_root:";

/** Statements for one write transaction: notes that pages were written under `root`. */
export function recordViewRoot(database: Database, root: string, writtenAt: IsoTime): void {
  database.run("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)", [
    `${VIEW_ROOT_KEY_PREFIX}${root}`,
    writtenAt,
  ]);
}

/** The view roots Lomet has written pages to, the current one included. */
export function viewRoots(database: Database): readonly string[] {
  const prefix = VIEW_ROOT_KEY_PREFIX;
  return database
    .all("SELECT key FROM meta WHERE substr(key, 1, ?) = ? ORDER BY key", [prefix.length, prefix])
    .flatMap((row) => (typeof row.key === "string" ? [row.key.slice(prefix.length)] : []));
}

/**
 * SQLite's `PRAGMA data_version`: it changes when another connection (another
 * process) commits, and not for this connection's own commits. The view
 * compares it before and after a render to tell whether the render is stale.
 */
export function storeChangeCounter(database: Database): number {
  const version = database.get("PRAGMA data_version")?.data_version;
  if (typeof version !== "number") throw schemaMismatch();
  return version;
}

/**
 * The size in bytes of the largest page Lomet has written to the view. The
 * view reads its pages with a cap no lower than this, so a page Lomet wrote
 * can always be read back, compared and rewritten, however many cards it
 * holds.
 */
const VIEW_PAGE_MAX_BYTES_KEY = "view_page_max_bytes";

export function largestViewPageBytes(database: Database): number {
  const stored = database.get("SELECT value FROM meta WHERE key = ?", [VIEW_PAGE_MAX_BYTES_KEY]);
  const bytes = Number(stored?.value);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : 0;
}

/** Statements for one write transaction: keeps the larger of the stored size and `bytes`. */
export function recordViewPageBytes(database: Database, bytes: number): void {
  if (bytes <= largestViewPageBytes(database)) return;
  database.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", [
    VIEW_PAGE_MAX_BYTES_KEY,
    String(bytes),
  ]);
}

/**
 * True when `text` (display form) is the current or an earlier text of a
 * card whose id ends with the block id's suffix.
 */
export function isKnownCardText(database: Database, blockId: string, text: string): boolean {
  const suffix = blockId.slice(blockId.indexOf("-") + 1);
  const from = -suffix.length;
  const rows = database.all(
    `SELECT f.text AS text FROM facts f WHERE lower(substr(f.id, ?)) = ?
     UNION ALL
     SELECT v.text AS text FROM fact_versions v JOIN facts f ON f.id = v.fact_id
     WHERE lower(substr(f.id, ?)) = ?`,
    [from, suffix, from, suffix],
  );
  return rows.some((row) => typeof row.text === "string" && displayText(row.text) === text);
}

/** True when a card whose id ends with the block id's suffix is in the store. */
export function isExistingCard(database: Database, blockId: string): boolean {
  const suffix = blockId.slice(blockId.indexOf("-") + 1);
  const row = database.get("SELECT 1 AS found FROM facts WHERE lower(substr(id, ?)) = ? LIMIT 1", [
    -suffix.length,
    suffix,
  ]);
  return row !== undefined;
}

function sourceRefFor(pagePath: string): string {
  return `markdown-view:${pagePath}`;
}

export interface QueueClock {
  readonly now: () => IsoTime;
  readonly newId: UlidFactory;
  readonly segmenter: SearchSegmenter;
}

/**
 * Stores each proposal as a pending `markdown_edit` card with its own
 * episode, an op by the user (who wrote the edit; it is not an auto-edit),
 * and search rows. A proposal already stored from
 * the same page with the same text is skipped, so a page the user changed is
 * not queued again on every sync. A change proposal is linked to its card
 * with an `about` edge and replaces nothing: approving it is the user's step.
 * Returns how many were stored. Run inside one write transaction.
 */
export function queueMarkdownEdits(
  database: Database,
  proposals: readonly EditProposal[],
  clock: QueueClock,
): number {
  let queued = 0;
  for (const proposal of proposals) {
    const sourceRef = sourceRefFor(proposal.page);
    const already = database.get(
      `SELECT 1 AS found FROM episodes
       WHERE origin = 'markdown_edit' AND source_ref = ? AND content = ? LIMIT 1`,
      [sourceRef, proposal.text],
    );
    if (already !== undefined) continue;
    const at = clock.now();
    const episodeId = clock.newId();
    const factId = clock.newId();
    const opId = clock.newId();
    const kind = proposal.kind === "change" ? proposal.target.kind : proposal.factKind;
    const scope = proposal.kind === "change" ? proposal.target.scope : proposal.scope;
    const about = proposal.kind === "change" ? proposal.target.id : null;
    database.run(
      `INSERT INTO episodes (id, created_at, origin, actor, client, content, quote, source_ref)
       VALUES (?, ?, 'markdown_edit', 'user', NULL, ?, NULL, ?)`,
      [episodeId, at, proposal.text, sourceRef],
    );
    database.run(
      `INSERT INTO facts (id, kind, text, status, label, origin, trust, confidence,
         first_seen_at, last_confirmed_at, last_used_at, use_count, pinned, scope,
         episode_id, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', NULL, 'markdown_edit', ?, ?, ?, NULL, NULL, 0, 0, ?, ?, ?, ?)`,
      [
        factId,
        kind,
        proposal.text,
        MARKDOWN_EDIT_TRUST,
        MARKDOWN_EDIT_TRUST,
        at,
        scope,
        episodeId,
        at,
        at,
      ],
    );
    const created = readFact(database, factId);
    if (created === undefined) throw new Error("the new card was not written");
    insertOp(database, {
      id: opId,
      at,
      actor: "user",
      type: "remember",
      factId,
      before: null,
      after: factSnapshot(created),
      undoes: null,
    });
    if (about !== null) {
      database.run(
        "INSERT INTO edges (from_id, to_id, type, created_at) VALUES (?, ?, 'about', ?)",
        [factId, about, at],
      );
    }
    // Pending cards are never recalled; the rows keep the indexes complete
    // for when the user approves one.
    writeSearchRows(database, clock.segmenter, factId, proposal.text);
    queued++;
  }
  return queued;
}

function opSummary(row: SqlRow): OpSummary {
  const { at, actor, type } = row;
  const factId = row.fact_id;
  const opType = OP_TYPES.find((candidate) => candidate === type);
  if (
    typeof at !== "string" ||
    typeof actor !== "string" ||
    !isActor(actor) ||
    opType === undefined ||
    (factId !== null && typeof factId !== "string") ||
    (row.confirmed_by !== null && row.confirmed_by !== "typed-code")
  ) {
    throw schemaMismatch();
  }
  const fromPipe = actor === "user" && row.from_pipe === 1;
  return {
    at,
    actor: fromPipe ? "pipe" : actor,
    type: opType,
    factId,
    codeTyped: row.confirmed_by === "typed-code",
  };
}

function isActor(actor: string): actor is Actor {
  return actor === "user" || actor === "system" || (actor.startsWith("ai:") && actor.length > 3);
}

function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw schemaMismatch();
  return value;
}

// The CHECK constraints of migration 1 make a mismatch a bug, not an input.
function schemaMismatch(): Error {
  return new Error("store row does not match the schema");
}
