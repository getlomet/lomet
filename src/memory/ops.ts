// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The op log and undo (docs/memory-design.md section 2). Every change to a
// card writes one op holding the card's state before and after: one
// snapshot, or a pair for an op that puts one card in place of
// another (`{ "superseded", "by" }`). Undo reads them back. It puts back only
// the fields the op changed, and only while the card still holds what the op
// left there, so an undo never overwrites a later change. Undo is itself an
// op, and an undo cannot be undone.
//
// A `remember` op has no state before: the card did not exist. Originals are
// never deleted, so its undo hides the card as `rejected` instead.
//
// Undo puts back fields one by one, so it can leave a card in a state it
// never had: old text under a later approval, say. An undo that raises trust
// is therefore an approval (docs/memory-design.md section 10), made only by
// a person at the keyboard with the confirm code, in every layer: one that
// makes a card current, changes the text or kind of an approved card that
// is current or paused, pins or unpins a card, or reaches back past a later
// approval of the card. The cancel of a waiting lesson when its project was
// made secret is never undone. Any undo that changes a card in Me needs a
// person at the keyboard too: a Me card reaches every project.

import { err, ok, type Result } from "../core/result.js";
import type { Database, TransactionError } from "../store/db.js";
import { deleteSearchRows, writeSearchRows } from "../search/fts.js";
import {
  factSnapshot,
  factVersion,
  insertOp,
  parseSnapshot,
  readFact,
  snapshotOf,
  swapPayload,
  updateConfirmation,
  updateVersioned,
  type FactSnapshot,
} from "./fact-row.js";
import { isLesson } from "./lessons.js";
import type { WriteContext } from "./remember.js";
import { isApproved } from "./trust.js";
import { isOpType, isoTime, parseActor } from "./types.js";
import type { Actor, Fact, FactKind, FactStatus, IsoTime, OpType } from "./types.js";

/** Op types `lomet undo` refuses as not undoable. An `undo` is refused apart, as `undo-of-undo`. */
const NOT_UNDOABLE_OP_TYPES = ["delete", "attest", "project_create", "project_update"] as const;
export type NotUndoableOpType = (typeof NOT_UNDOABLE_OP_TYPES)[number];

function notUndoableType(type: OpType): NotUndoableOpType | undefined {
  return NOT_UNDOABLE_OP_TYPES.find((candidate) => candidate === type);
}

/** Whether an op of this type can ever be undone: not an undo, a delete, an attest or a project op. */
export function isUndoableOpType(type: OpType): boolean {
  return type !== "undo" && notUndoableType(type) === undefined;
}

export type UndoError =
  | { readonly kind: "op-not-found" }
  | { readonly kind: "undo-of-undo" }
  /**
   * A permanent delete cannot be undone; its op is a tombstone. Nor can an
   * `attest`: the file's record, the HMACs Lomet checked it with, is gone
   * and scrubbed, and the delete may be finished, so there is nothing true to
   * put back (docs/memory-design.md section 8.4). Nor can a project op: a
   * project's cards and folder hang on it, and undo restores cards only (section 9).
   */
  | { readonly kind: "not-undoable"; readonly type: NotUndoableOpType }
  | { readonly kind: "already-undone"; readonly undoneBy: string }
  /** A permanent delete emptied this op's payload (section 8.1). */
  | { readonly kind: "content-deleted" }
  /** The card changed after this op in a field the op set; nothing was written. */
  | { readonly kind: "card-changed"; readonly factId: string }
  /**
   * The remembered card replaced another and still does. Hiding it alone
   * would leave the card it replaced superseded with nothing in its place,
   * so the swap op (`swapOpId`) must be undone first.
   */
  | { readonly kind: "undo-swap-first"; readonly swapOpId: string }
  /**
   * The op cancelled a waiting lesson when a project it came from was made
   * secret. That cancel is for good, as turning the project back is.
   */
  | { readonly kind: "lesson-cancelled" }
  /**
   * The undo raises trust (see the top of this file), which is an approval:
   * only a person at the keyboard makes it (`raiseTrust: "refused"`), and
   * `lomet undo` asks for the confirm code first. `lesson`: it would put a
   * lesson in Me. `cards`: each card as the undo would leave it, with its
   * version now, to show above the code.
   */
  | {
      readonly kind: "raises-trust";
      readonly lesson: boolean;
      readonly cards: readonly UndoCardAfter[];
    }
  /**
   * The undo would change `factId`, a card in Me, without a person at the
   * keyboard (`meCards: "refused"`).
   */
  | { readonly kind: "me-card-needs-keyboard"; readonly factId: string }
  | { readonly kind: "store"; readonly error: TransactionError };

/** A card as an undo would leave it, and its version before the undo. */
export interface UndoCardAfter {
  readonly factId: string;
  readonly version: number;
  readonly kind: FactKind;
  readonly status: FactStatus;
  readonly pinned: boolean;
  readonly text: string;
}

export interface UndoOptions {
  /**
   * Whether this undo may raise trust (see the top of this file): "allowed"
   * only with a person at the keyboard who typed the confirm code.
   */
  readonly raiseTrust: "allowed" | "refused";
  /** Whether this undo may change a card in Me: "allowed" only with a person at the keyboard. */
  readonly meCards: "allowed" | "refused";
  /**
   * The version of each card when the person was shown the undo
   * (`raises-trust`). A card with another version now is `card-changed`.
   */
  readonly shownVersions?: ReadonlyMap<string, number>;
}

export interface Undone {
  /** The new `undo` op. */
  readonly opId: string;
  readonly undoneOpId: string;
  readonly factIds: readonly string[];
}

/** Undoes one op, as the user in the CLI. One write transaction. */
export function undo(
  context: WriteContext,
  opId: string,
  // Whether a person is at the keyboard is the CLI's to say
  // (cli/terminal-gate.ts). No default: a caller that forgot would let a
  // pipe change a card in Me.
  options: UndoOptions,
): Result<Undone, UndoError> {
  const { database } = context;
  const written = database.writeTransaction((): Result<Undone, UndoError> => {
    const op = readOp(database, opId);
    if (op === undefined) return err({ kind: "op-not-found" });
    if (op.type === "undo") return err({ kind: "undo-of-undo" });
    const notUndoable = notUndoableType(op.type);
    if (notUndoable !== undefined) return err({ kind: "not-undoable", type: notUndoable });
    const undoneBy = database.get("SELECT id FROM ops WHERE undoes = ?", [op.id])?.id;
    if (typeof undoneBy === "string") return err({ kind: "already-undone", undoneBy });
    if (op.type === "reject" && lessonDecision(database, op.factId) === "cancelled") {
      return err({ kind: "lesson-cancelled" });
    }
    const after = op.after;
    if (after === null) return err({ kind: "content-deleted" });

    const payload = parsePayload({ ...op, after });
    if (op.type === "remember" && op.factId !== null) {
      const swapOpId = liveSwapBy(database, op.factId);
      if (swapOpId !== undefined) return err({ kind: "undo-swap-first", swapOpId });
    }
    const steps: RestoreStep[] = [];
    for (const change of payload.changes) {
      const current = readFact(database, change.after.id);
      const step = current === undefined ? undefined : restoreStep(op.type, change, current);
      if (step === undefined) return err({ kind: "card-changed", factId: change.after.id });
      steps.push(step);
    }
    const { shownVersions } = options;
    if (shownVersions !== undefined) {
      const moved = steps.find(
        (step) => shownVersions.get(step.current.id) !== factVersion(database, step.current.id),
      );
      if (moved !== undefined) return err({ kind: "card-changed", factId: moved.current.id });
    }
    const raising = steps.filter(raisesTrust);
    const needsCode =
      options.raiseTrust === "refused" &&
      (raising.length > 0 || approvedSince(database, op.id, steps));
    const lesson = raising.some((step) => isLesson(database, step.current.id));
    const needsCodeError = (): UndoError => ({
      kind: "raises-trust",
      lesson,
      cards: steps.map((step) => cardAfter(database, step)),
    });
    // A lesson put in Me is named before a card in Me, in its own words.
    if (needsCode && lesson) return err(needsCodeError());
    const meCard = steps.find((step) => step.current.projectId === null);
    if (meCard !== undefined && options.meCards === "refused") {
      return err({ kind: "me-card-needs-keyboard", factId: meCard.current.id });
    }
    if (needsCode) return err(needsCodeError());

    const at = isoTime(context.nowMs());
    const undoOpId = context.newId();
    const [first, second] = steps;
    if (first === undefined) throw new Error("an op payload names no card");
    insertOp(database, {
      id: undoOpId,
      at,
      actor: "user",
      type: "undo",
      factId: op.factId,
      before:
        second === undefined
          ? factSnapshot(first.current)
          : swapPayload(first.current, second.current),
      after:
        second === undefined
          ? factSnapshot(first.target)
          : swapPayload(first.target, second.target),
      undoes: op.id,
      confirmedBy: context.confirmedBy,
    });
    for (const step of steps) applyStep(context, step, undoOpId, at);
    if (payload.kind === "swap") {
      // The swap added this edge; the state before it had none.
      database.run("DELETE FROM edges WHERE from_id = ? AND to_id = ? AND type = 'supersedes'", [
        payload.byId,
        payload.supersededId,
      ]);
    }
    return ok({ opId: undoOpId, undoneOpId: op.id, factIds: steps.map((step) => step.current.id) });
  });
  if (written.kind === "error") return err({ kind: "store", error: written.error });
  return written.value;
}

/** An op not made by the user: a change Lomet or an AI client made on its own. */
export interface AutoEdit {
  readonly opId: string;
  readonly at: IsoTime;
  readonly actor: Exclude<Actor, "user">;
  readonly type: OpType;
  readonly factId: string | null;
  /** The undo op that reversed this one, or null. */
  readonly undoneBy: string | null;
  readonly undoable: boolean;
}

/**
 * Ops made by Lomet (`system`: dedupe supersedes, archives) or by an AI
 * client (`ai:<client>`), newest first, each with its undo id, by actor
 * only. `lomet changes` and the morning card read `autoEditItems`
 * (morning.ts), which also lists a card a pipe saved.
 */
export function listAutoEdits(database: Database, limit = 200): readonly AutoEdit[] {
  return database
    .all(
      `SELECT o.id, o.at, o.actor, o.type, o.fact_id, o.after_json IS NOT NULL AS has_payload,
         (SELECT u.id FROM ops u WHERE u.undoes = o.id) AS undone_by
       FROM ops o WHERE o.actor <> 'user' ORDER BY o.at DESC, o.id DESC LIMIT ?`,
      [limit],
    )
    .map((row) => {
      const actor = parseActor(row.actor);
      const type = row.type;
      if (actor === undefined || actor === "user" || !isOpType(type)) {
        throw new Error("ops row has an actor or type outside the schema");
      }
      const undoneBy = typeof row.undone_by === "string" ? row.undone_by : null;
      return {
        opId: text(row.id),
        at: text(row.at),
        actor,
        type,
        factId: typeof row.fact_id === "string" ? row.fact_id : null,
        undoneBy,
        undoable: isUndoableOpType(type) && row.has_payload === 1 && undoneBy === null,
      };
    });
}

/**
 * Why an attest op no longer holds a path. A later card delete is the only
 * production write that empties `after_json` (purge.ts sets it to NULL when
 * the payload names the card's id, and a path can hold an id). Any other
 * missing or unreadable payload is unexpected.
 */
export type MissingAttestedPath = "removed-by-delete" | "not-kept";

/** A file the user confirmed after a delete (an `attest` op). */
export interface AttestedFile {
  readonly opId: string;
  readonly at: IsoTime;
  /**
   * The data-dir POSIX path, as the op stores it. Never text from the file.
   * `null` when the op no longer holds a path; then `missingPath` says why.
   */
  readonly path: string | null;
  /** Set only when `path` is `null`. */
  readonly missingPath?: MissingAttestedPath;
}

/**
 * Every `attest` op, newest first, for `lomet changes`. The op keeps the
 * path after the delete's record is gone, so the user can see which file
 * they confirmed. Reads only. An op whose path is gone is still listed,
 * without it, so `lomet changes` never fails on it.
 */
export function listAttestedFiles(database: Database): readonly AttestedFile[] {
  return database
    .all(
      `SELECT id, at, after_json FROM ops WHERE type = 'attest'
       ORDER BY at DESC, rowid DESC`,
    )
    .map((row) => {
      const path = attestedPath(row.after_json);
      if (path !== undefined) return { opId: text(row.id), at: text(row.at), path };
      // NULL is the card-purge write. Anything else was not written by Lomet.
      const missingPath: MissingAttestedPath =
        row.after_json === null ? "removed-by-delete" : "not-kept";
      return { opId: text(row.id), at: text(row.at), path: null, missingPath };
    });
}

/**
 * The paths of the attest ops whose rowid is above `rowidMark`: the files
 * the user confirmed after a reader saw `rowidMark` as the last op
 * (purge.ts's finishSteps). A rowid freed by a delete may be used again, so
 * an op can be missed here, never counted when it came first.
 */
export function attestedPathsAfter(database: Database, rowidMark: number): ReadonlySet<string> {
  const paths = new Set<string>();
  const rows = database.all("SELECT after_json FROM ops WHERE type = 'attest' AND rowid > ?", [
    rowidMark,
  ]);
  for (const row of rows) {
    const path = attestedPath(row.after_json);
    if (path !== undefined) paths.add(path);
  }
  return paths;
}

/** The path in an attest op's after_json, `{"path": "<data-dir path>"}`. */
function attestedPath(afterJson: unknown): string | undefined {
  if (typeof afterJson !== "string") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(afterJson);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const path: unknown = Reflect.get(parsed, "path");
  return typeof path === "string" && path !== "" ? path : undefined;
}

/**
 * The op that made `factId` replace another card, while that still holds:
 * a `supersedes` edge from the card stands, and the op that added it was not
 * undone (undo removes the edge, so a standing edge means a live swap).
 */
function liveSwapBy(database: Database, factId: string): string | undefined {
  const edge = database.get(
    "SELECT to_id FROM edges WHERE from_id = ? AND type = 'supersedes' LIMIT 1",
    [factId],
  );
  if (edge === undefined) return undefined;
  const swapOpId = database.get(
    `SELECT id FROM ops
     WHERE type IN ('supersede', 'approve') AND fact_id = ? AND instr(after_json, ?) > 0
       AND NOT EXISTS (SELECT 1 FROM ops u WHERE u.undoes = ops.id)
     ORDER BY id DESC LIMIT 1`,
    [edge.to_id ?? null, factId],
  )?.id;
  if (typeof swapOpId !== "string") throw new Error("a supersedes edge has no live swap op");
  return swapOpId;
}

/** How a lesson was turned down (`lessons.decision`); null for a card that is no lesson or has none. */
function lessonDecision(database: Database, factId: string | null): string | null {
  if (factId === null) return null;
  const decision = database.get("SELECT decision FROM lessons WHERE fact_id = ?", [
    factId,
  ])?.decision;
  return typeof decision === "string" ? decision : null;
}

interface StoredOp {
  readonly id: string;
  readonly type: OpType;
  readonly factId: string | null;
  readonly before: string | null;
  readonly after: string | null;
}

function readOp(database: Database, opId: string): StoredOp | undefined {
  const row = database.get(
    "SELECT id, type, fact_id, before_json, after_json FROM ops WHERE id = ?",
    [opId],
  );
  if (row === undefined) return undefined;
  if (!isOpType(row.type)) throw new Error("ops row has a type outside the schema");
  return {
    id: text(row.id),
    type: row.type,
    factId: nullableText(row.fact_id),
    before: nullableText(row.before_json),
    after: nullableText(row.after_json),
  };
}

/** One card's state before and after an op; `before` is null for `remember`. */
interface CardChange {
  readonly before: FactSnapshot | null;
  readonly after: FactSnapshot;
}

type Payload =
  | { readonly kind: "card"; readonly changes: readonly [CardChange] }
  | {
      readonly kind: "swap";
      readonly changes: readonly [CardChange, CardChange];
      readonly supersededId: string;
      readonly byId: string;
    };

function parsePayload(op: StoredOp & { readonly after: string }): Payload {
  const after = parseJson(op.after);
  const before = op.before === null ? null : parseJson(op.before);
  const afterPair = swapSides(after);
  if (afterPair !== undefined) {
    const beforePair = swapSides(before);
    if (beforePair === undefined) throw new Error(`op ${op.id} has a pair after and none before`);
    return {
      kind: "swap",
      changes: [
        { before: beforePair.superseded, after: afterPair.superseded },
        { before: beforePair.by, after: afterPair.by },
      ],
      supersededId: afterPair.superseded.id,
      byId: afterPair.by.id,
    };
  }
  const afterCard = parseSnapshot(after);
  const beforeCard = before === null ? null : parseSnapshot(before);
  if (afterCard === undefined || beforeCard === undefined) {
    throw new Error(`op ${op.id} has a payload that is not a card snapshot`);
  }
  if (beforeCard !== null && beforeCard.id !== afterCard.id) {
    throw new Error(`op ${op.id} names two cards in a one-card payload`);
  }
  return { kind: "card", changes: [{ before: beforeCard, after: afterCard }] };
}

function swapSides(
  value: unknown,
): { readonly superseded: FactSnapshot; readonly by: FactSnapshot } | undefined {
  if (typeof value !== "object" || value === null || !Object.hasOwn(value, "superseded")) {
    return undefined;
  }
  const superseded = parseSnapshot(Reflect.get(value, "superseded"));
  const by = parseSnapshot(Reflect.get(value, "by"));
  return superseded === undefined || by === undefined ? undefined : { superseded, by };
}

function parseJson(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch (error) {
    // Lomet writes every payload with JSON.stringify, so this is a corrupt row.
    throw new Error("an op payload is not JSON", { cause: error });
  }
}

/** The fields an undo can put back. Use counts and dates of use never change by op. */
const RESTORED_FIELDS = [
  "text",
  "kind",
  "status",
  "label",
  "pinned",
  "confidence",
  "lastConfirmedAt",
] as const;
type RestoredField = (typeof RESTORED_FIELDS)[number];

interface RestoreStep {
  readonly current: Fact;
  readonly target: FactSnapshot;
  /** The op was a confirm: its label change carries no version, so neither does its undo. */
  readonly confirmOnly: boolean;
}

function restoreStep(type: OpType, change: CardChange, current: Fact): RestoreStep | undefined {
  const { before, after } = change;
  if (before === null) {
    if (current.status !== after.status) return undefined;
    return {
      current,
      target: { ...snapshotOf(current), status: "rejected" },
      confirmOnly: false,
    };
  }
  const changed = RESTORED_FIELDS.filter((field) => before[field] !== after[field]);
  if (changed.some((field) => current[field] !== after[field])) return undefined;
  const pick = <K extends RestoredField>(field: K): FactSnapshot[K] =>
    changed.includes(field) ? before[field] : current[field];
  return {
    current,
    target: {
      ...snapshotOf(current),
      text: pick("text"),
      kind: pick("kind"),
      status: pick("status"),
      label: pick("label"),
      pinned: pick("pinned"),
      confidence: pick("confidence"),
      lastConfirmedAt: pick("lastConfirmedAt"),
    },
    confirmOnly: type === "approve" && before.status === after.status,
  };
}

/**
 * Whether a step raises trust: it pins or unpins the card, makes it current
 * where it was not, or gives other text or another kind to an approved card
 * (`isApproved`, the rule an edit uses) that is current or paused and stays
 * so. A paused card counts as current here: `lomet resume` makes it current
 * again with no code, so text put back while it is paused would otherwise
 * reach the AI unapproved. A card still marked unconfirmed and not pinned
 * is one a pipe may edit anyway, so putting back its text gives a pipe
 * nothing new.
 */
function raisesTrust(step: RestoreStep): boolean {
  const { current, target } = step;
  if (target.pinned !== current.pinned) return true;
  if (target.status === "current" && current.status !== "current") return true;
  if (!inUse(target.status) || !inUse(current.status)) return false;
  // A paused rule was approved to be current, as a current one was.
  const approved = isApproved({ ...target, status: "current" });
  return approved && (target.text !== current.text || target.kind !== current.kind);
}

/** Current, or paused: a card `lomet resume` makes current with no code. */
function inUse(status: FactStatus): boolean {
  return status === "current" || status === "paused";
}

/**
 * Whether the user approved one of the steps' cards after `opId`, by an
 * approve op not undone. Undoing past it would change what was approved.
 * The rowid orders ops: a new op never gets a rowid below one still there.
 * A swap names its second card only in the payload, so the payload is
 * searched for the id too.
 */
function approvedSince(database: Database, opId: string, steps: readonly RestoreStep[]): boolean {
  return steps.some(
    (step) =>
      database.get(
        `SELECT 1 AS found FROM ops a
         WHERE a.type = 'approve'
           AND a.rowid > (SELECT o.rowid FROM ops o WHERE o.id = ?)
           AND (a.fact_id = ? OR instr(a.after_json, ?) > 0)
           AND NOT EXISTS (SELECT 1 FROM ops u WHERE u.undoes = a.id)
         LIMIT 1`,
        [opId, step.current.id, step.current.id],
      ) !== undefined,
  );
}

function cardAfter(database: Database, step: RestoreStep): UndoCardAfter {
  const { current, target } = step;
  return {
    factId: current.id,
    version: factVersion(database, current.id),
    kind: target.kind,
    status: target.status,
    pinned: target.pinned,
    text: target.text,
  };
}

function applyStep(context: WriteContext, step: RestoreStep, opId: string, at: IsoTime): void {
  const { database } = context;
  const { current, target } = step;
  updateVersioned(
    database,
    current,
    {
      text: target.text,
      kind: target.kind,
      status: target.status,
      label: step.confirmOnly ? current.label : target.label,
      pinned: target.pinned,
    },
    opId,
    at,
  );
  if (
    target.confidence !== current.confidence ||
    target.lastConfirmedAt !== current.lastConfirmedAt ||
    target.label !== current.label
  ) {
    updateConfirmation(
      database,
      current.id,
      {
        confidence: target.confidence,
        lastConfirmedAt: target.lastConfirmedAt,
        label: target.label,
      },
      at,
    );
  }
  if (target.text !== current.text) {
    deleteSearchRows(database, current.id);
    writeSearchRows(database, context.segmenter, current.id, target.text);
  }
}

function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("ops row has a text column that is not text");
  return value;
}

function nullableText(value: unknown): string | null {
  return value === null ? null : text(value);
}
