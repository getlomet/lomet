// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Reads cards from the store and writes their history. The column lists are
// checked by CHECK constraints in the schema; this is where rows become typed
// values, so each field is validated here.

import type { Database, SqlRow, SqlValue } from "../store/db.js";
import { isFactKind, isFactLabel, isFactStatus, isOrigin } from "./types.js";
import type { Actor, ConfirmedBy, Fact, IsoTime, OpType } from "./types.js";

/** One row of the op log (docs/memory-design.md section 2). */
export interface OpRecord {
  readonly id: string;
  readonly at: IsoTime;
  readonly actor: Actor;
  readonly type: OpType;
  readonly factId: string | null;
  readonly before: string | null;
  readonly after: string | null;
  readonly undoes: string | null;
  /** Set when the user typed the confirm code for this change (migration 8). */
  readonly confirmedBy?: ConfirmedBy | undefined;
}

/** Writes one op. Version rows reference it, so it goes in before the change. */
export function insertOp(database: Database, op: OpRecord): void {
  database.run(
    `INSERT INTO ops (id, at, actor, type, fact_id, before_json, after_json, undoes, confirmed_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      op.id,
      op.at,
      op.actor,
      op.type,
      op.factId,
      op.before,
      op.after,
      op.undoes,
      op.confirmedBy ?? null,
    ],
  );
}

/** Every column of a card, as factFromRow reads them. */
export const FACT_COLUMNS = `id, kind, text, status, label, origin, trust, confidence, first_seen_at,
  last_confirmed_at, last_used_at, use_count, pinned, scope, project_id, episode_id, corrects_id,
  corrects_version, created_at, updated_at`;

export function readFact(database: Database, factId: string): Fact | undefined {
  const row = database.get(`SELECT ${FACT_COLUMNS} FROM facts WHERE id = ?`, [factId]);
  return row === undefined ? undefined : factFromRow(row);
}

/** Every card with this status, kind and scope in one layer (null: Me), oldest first. */
export function factsWith(
  database: Database,
  where: {
    readonly status: Fact["status"];
    readonly kind: Fact["kind"];
    readonly scope: string;
    readonly projectId: string | null;
  },
): readonly Fact[] {
  return database
    .all(
      `SELECT ${FACT_COLUMNS} FROM facts
       WHERE status = ? AND kind = ? AND scope = ? AND project_id IS ? ORDER BY id`,
      [where.status, where.kind, where.scope, where.projectId],
    )
    .map(factFromRow);
}

/**
 * A card's version: the number of its earlier states plus one
 * (docs/memory-design.md section 2). Only a change to text, kind, status,
 * label or pinned adds an earlier state.
 */
export function factVersion(database: Database, factId: string): number {
  const count = database.get("SELECT count(*) AS n FROM fact_versions WHERE fact_id = ?", [
    factId,
  ])?.n;
  if (typeof count !== "number") throw new Error("count(*) returned no number");
  return count + 1;
}

/** The columns of a card that a version keeps. */
export type VersionedState = Pick<Fact, "text" | "kind" | "status" | "label" | "pinned">;

/**
 * Changes the versioned columns of a card. When any of them changes, the
 * state before goes into fact_versions under `opId` first, so the version
 * moves only on a change the AI could see. Returns whether anything changed.
 */
export function updateVersioned(
  database: Database,
  before: Fact,
  change: Partial<VersionedState>,
  opId: string,
  at: IsoTime,
): boolean {
  const after: VersionedState = {
    text: change.text ?? before.text,
    kind: change.kind ?? before.kind,
    status: change.status ?? before.status,
    label: change.label === undefined ? before.label : change.label,
    pinned: change.pinned ?? before.pinned,
  };
  const changed =
    after.text !== before.text ||
    after.kind !== before.kind ||
    after.status !== before.status ||
    after.label !== before.label ||
    after.pinned !== before.pinned;
  if (!changed) return false;
  database.run(
    `INSERT INTO fact_versions (fact_id, version, text, kind, status, label, pinned, changed_at, op_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      before.id,
      factVersion(database, before.id),
      before.text,
      before.kind,
      before.status,
      before.label,
      before.pinned ? 1 : 0,
      at,
      opId,
    ],
  );
  database.run(
    "UPDATE facts SET text = ?, kind = ?, status = ?, label = ?, pinned = ?, updated_at = ? WHERE id = ?",
    [after.text, after.kind, after.status, after.label, after.pinned ? 1 : 0, at, before.id],
  );
  return true;
}

/** The confirm columns, which add no version (docs/memory-design.md section 2). */
export interface Confirmation {
  readonly confidence: number;
  readonly lastConfirmedAt: IsoTime | null;
  readonly label: Fact["label"];
}

/**
 * Sets the confirm columns without a version. A confirm clears the
 * `unconfirmed` label too, and that is part of the confirm, so a pending
 * correction of the card does not become stale (section 3).
 */
export function updateConfirmation(
  database: Database,
  factId: string,
  confirmation: Confirmation,
  at: IsoTime,
): void {
  database.run(
    "UPDATE facts SET confidence = ?, last_confirmed_at = ?, label = ?, updated_at = ? WHERE id = ?",
    [confirmation.confidence, confirmation.lastConfirmedAt, confirmation.label, at, factId],
  );
}

/** Every card that cites the episode, oldest first. */
export function factsCiting(database: Database, episodeId: string): readonly Fact[] {
  return database
    .all(`SELECT ${FACT_COLUMNS} FROM facts WHERE episode_id = ? ORDER BY id`, [episodeId])
    .map(factFromRow);
}

/** Pending cards not changed since `before`, oldest first. */
export function pendingSince(database: Database, before: IsoTime): readonly Fact[] {
  return database
    .all(
      `SELECT ${FACT_COLUMNS} FROM facts WHERE status = 'pending' AND updated_at < ? ORDER BY id`,
      [before],
    )
    .map(factFromRow);
}

/** A card as an op payload keeps it: everything undo needs to restore. */
export interface FactSnapshot {
  readonly id: string;
  readonly kind: Fact["kind"];
  readonly text: string;
  readonly status: Fact["status"];
  readonly label: Fact["label"];
  readonly pinned: boolean;
  readonly scope: string;
  readonly origin: Fact["origin"];
  readonly trust: number;
  readonly confidence: number;
  readonly lastConfirmedAt: IsoTime | null;
  readonly episodeId: string;
  readonly correctsId: string | null;
  readonly correctsVersion: number | null;
}

export function snapshotOf(fact: Fact | FactSnapshot): FactSnapshot {
  return {
    id: fact.id,
    kind: fact.kind,
    text: fact.text,
    status: fact.status,
    label: fact.label,
    pinned: fact.pinned,
    scope: fact.scope,
    origin: fact.origin,
    trust: fact.trust,
    confidence: fact.confidence,
    lastConfirmedAt: fact.lastConfirmedAt,
    episodeId: fact.episodeId,
    correctsId: fact.correctsId,
    correctsVersion: fact.correctsVersion,
  };
}

/**
 * The card as an op payload (before_json, after_json), as a JSON string.
 * The permanent delete empties these.
 */
export function factSnapshot(fact: Fact | FactSnapshot): string {
  return JSON.stringify(snapshotOf(fact));
}

/** The payload of an op on two cards, one replacing the other; undo reads it back (ops.ts). */
export function swapPayload(superseded: Fact | FactSnapshot, by: Fact | FactSnapshot): string {
  return `{"superseded":${factSnapshot(superseded)},"by":${factSnapshot(by)}}`;
}

/**
 * Reads a snapshot back from a parsed op payload, or undefined when the
 * value is not one. Op payloads come from the database, so every field is
 * checked here.
 */
export function parseSnapshot(value: unknown): FactSnapshot | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const field = (name: string): unknown =>
    Object.hasOwn(value, name) ? Reflect.get(value, name) : undefined;
  const id = field("id");
  const kind = field("kind");
  const text = field("text");
  const status = field("status");
  const label = field("label");
  const pinned = field("pinned");
  const scope = field("scope");
  const origin = field("origin");
  const trust = field("trust");
  const confidence = field("confidence");
  const lastConfirmedAt = field("lastConfirmedAt");
  const episodeId = field("episodeId");
  const correctsId = field("correctsId");
  const correctsVersion = field("correctsVersion");
  if (
    typeof id !== "string" ||
    !isFactKind(kind) ||
    typeof text !== "string" ||
    !isFactStatus(status) ||
    (label !== null && !isFactLabel(label)) ||
    typeof pinned !== "boolean" ||
    typeof scope !== "string" ||
    !isOrigin(origin) ||
    typeof trust !== "number" ||
    typeof confidence !== "number" ||
    (lastConfirmedAt !== null && typeof lastConfirmedAt !== "string") ||
    typeof episodeId !== "string" ||
    (correctsId !== null && typeof correctsId !== "string") ||
    (correctsVersion !== null && typeof correctsVersion !== "number")
  ) {
    return undefined;
  }
  return {
    id,
    kind,
    text,
    status,
    label,
    pinned,
    scope,
    origin,
    trust,
    confidence,
    lastConfirmedAt,
    episodeId,
    correctsId,
    correctsVersion,
  };
}

/** A row of facts (or of the AI-visible view, which has the same columns) as a typed card. */
export function factFromRow(row: SqlRow): Fact {
  const kind = row.kind;
  const status = row.status;
  const label = row.label;
  const origin = row.origin;
  const pinned = row.pinned;
  if (!isFactKind(kind) || !isFactStatus(status) || !isOrigin(origin)) {
    throw new Error("facts row has a kind, status or origin outside the schema");
  }
  if (label !== null && !isFactLabel(label)) {
    throw new Error("facts row has a label outside the schema");
  }
  if (pinned !== 0 && pinned !== 1) throw new Error("facts row has pinned outside 0 and 1");
  return {
    id: text(row, "id"),
    kind,
    text: text(row, "text"),
    status,
    label,
    origin,
    trust: number(row, "trust"),
    confidence: number(row, "confidence"),
    firstSeenAt: text(row, "first_seen_at"),
    lastConfirmedAt: nullableText(row, "last_confirmed_at"),
    lastUsedAt: nullableText(row, "last_used_at"),
    useCount: number(row, "use_count"),
    pinned: pinned === 1,
    scope: text(row, "scope"),
    projectId: nullableText(row, "project_id"),
    episodeId: text(row, "episode_id"),
    correctsId: nullableText(row, "corrects_id"),
    correctsVersion: nullableNumber(row, "corrects_version"),
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at"),
  };
}

function text(row: SqlRow, column: string): string {
  const value: SqlValue | undefined = row[column];
  if (typeof value !== "string") throw new Error(`facts.${column} is not text`);
  return value;
}

function nullableText(row: SqlRow, column: string): string | null {
  return row[column] === null ? null : text(row, column);
}

function number(row: SqlRow, column: string): number {
  const value: SqlValue | undefined = row[column];
  if (typeof value !== "number") throw new Error(`facts.${column} is not a number`);
  return value;
}

function nullableNumber(row: SqlRow, column: string): number | null {
  return row[column] === null ? null : number(row, column);
}
