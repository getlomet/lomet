// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Card lifecycle (docs/memory-design.md sections 2
// to 4): edit, pause, resume, approve, reject, pin, unpin and supersede. Each
// call is one write transaction that writes one op with the card's state
// before and after, so `undo` (ops.ts) can reverse it.
//
// Only the user in the CLI makes a hidden card visible or vouches for one.
// The one change an AI client may make is pause (`brain_forget`), which hides
// a card and is listed with its undo id (memory-design section 5).

import { err, ok, type Result } from "../core/result.js";
import type { TransactionError } from "../store/db.js";
import { deleteSearchRows, writeSearchRows } from "../search/fts.js";
import {
  factSnapshot,
  factVersion,
  insertOp,
  readFact,
  swapPayload,
  updateConfirmation,
  updateVersioned,
  type Confirmation,
  type VersionedState,
} from "./fact-row.js";
import {
  cardText,
  hasVisibleText,
  swapInCorrection,
  type CorrectionStaleReason,
  type WriteContext,
} from "./remember.js";
import { isInstructionLike } from "./instruction-like.js";
import { CONFIDENCE_APPROVED, isApproved } from "./trust.js";
import { aiActor, isoTime } from "./types.js";
import type { Actor, Fact, FactKind, FactStatus, IsoTime, OpType } from "./types.js";
import { layerProjectId, type SessionLayer } from "./visible.js";

export interface Changed {
  readonly factId: string;
  readonly opId: string;
}

export type LifecycleError =
  /**
   * No such card. An AI client also gets this for a card it cannot see, so
   * a hidden card and a missing one look the same (section 4).
   */
  | { readonly kind: "not-found" }
  | { readonly kind: "wrong-status"; readonly status: FactStatus }
  /** The card already is what the change asks for; no op was written. */
  | { readonly kind: "no-change" }
  | { readonly kind: "empty-text" }
  | { readonly kind: "invalid-actor" }
  /** A card cannot supersede itself. */
  | { readonly kind: "same-card" }
  /** A card is replaced only by a card of its own layer (Me, or one project). */
  | { readonly kind: "different-layers" }
  /** The original of a correction changed; nothing was written (section 3). */
  | { readonly kind: "correction-stale"; readonly reason: CorrectionStaleReason }
  /**
   * The card has another version than the one shown to the person who
   * confirmed the change (`shownVersion`); nothing was written.
   */
  | { readonly kind: "changed-since-shown" }
  | { readonly kind: "store"; readonly error: TransactionError };

/** New text, a new kind, or both. */
export type EditRequest = {
  readonly factId: string;
  /**
   * Made with no person at the keyboard (a pipe, a script, an AI's shell).
   * The card then waits for `lomet approve` when the new text reads like an
   * instruction, as it does when a pipe saves it (trust.ts), and when the
   * card was approved (trust.ts `isApproved`): an approval covers the words
   * the person read, not a pipe's new ones. So an edit cannot turn a harmless
   * card into a current order, nor keep an approval for words nobody approved.
   */
  readonly withoutKeyboard?: true;
  /**
   * The card's version shown above the confirm code; another version now
   * refuses. Set only after the code, so the edit also confirms a current
   * or paused card (label cleared, confidence 0.95), as an approval does.
   */
  readonly shownVersion?: number;
} & (
  | { readonly text: string }
  | { readonly kind: FactKind }
  | { readonly text: string; readonly kind: FactKind }
);

/**
 * The user changes a card's text or kind. The state before goes into
 * fact_versions and the card keeps its episode, so the original input stays.
 * A pending correction of the card becomes stale (`edited`).
 */
export function edit(context: WriteContext, request: EditRequest): Result<Changed, LifecycleError> {
  return inTransaction(context, () => editInTransaction(context, request));
}

/** `edit` without its own transaction: run it inside the caller's write transaction. */
export function editInTransaction(
  context: WriteContext,
  request: EditRequest,
): Result<Changed, LifecycleError> {
  const newText = "text" in request ? cardText(request.text) : null;
  const newKind = "kind" in request ? request.kind : null;
  if (newText !== null && !hasVisibleText(newText)) return err({ kind: "empty-text" });
  return changeCardInTransaction(
    context,
    request.factId,
    "edit",
    "user",
    (fact) => {
      const text = newText ?? fact.text;
      const kind = newKind ?? fact.kind;
      const held =
        request.withoutKeyboard === true &&
        // A paused card would otherwise come back current on a `lomet resume`.
        (fact.status === "current" || fact.status === "paused") &&
        (text !== fact.text || kind !== fact.kind) &&
        (isApproved(fact) || (newText !== null && isInstructionLike(newText)));
      const versioned = { text, kind, ...(held ? { status: "pending" as const } : {}) };
      // The confirm code was typed below the card as the edit leaves it: that
      // is the user's approval, so the card is confirmed as `lomet approve`
      // would. Without this, a rule made from an unconfirmed card keeps its
      // label and the session start hook never sends it, even pinned.
      const confirms =
        !held &&
        request.shownVersion !== undefined &&
        (fact.status === "current" || fact.status === "paused") &&
        (text !== fact.text || kind !== fact.kind) &&
        (fact.label !== null || fact.confidence < CONFIDENCE_APPROVED);
      if (!confirms) return ok(versionedOnly(versioned));
      const at = isoTime(context.nowMs());
      return ok({
        versioned,
        confirmation: { confidence: CONFIDENCE_APPROVED, lastConfirmedAt: at, label: null },
      });
    },
    request.shownVersion,
  );
}

/** Lomet itself never pauses. */
export type PauseRequest =
  /** The user in the CLI, who may pause a card of any layer. */
  | { readonly factId: string; readonly actor: "user" }
  /**
   * An AI client (`brain_forget`), which may pause only a card of the layer
   * its session writes to: its project's cards in a project session, Me
   * cards in a Me-only one. Any other card is `not-found`, so a project
   * session cannot hide the Me cards every project shares (section 9).
   */
  | { readonly factId: string; readonly actor: `ai:${string}`; readonly layer: SessionLayer };

/** Hides a current card from the AI without deleting anything. */
export function pause(
  context: WriteContext,
  request: PauseRequest,
): Result<Changed, LifecycleError> {
  if (request.actor === "user") {
    return changeCard(context, request.factId, "pause", "user", (fact) =>
      fact.status === "current"
        ? ok(versionedOnly({ status: "paused" }))
        : err({ kind: "wrong-status", status: fact.status }),
    );
  }
  const { actor, layer } = request;
  if (aiActor(actor.slice("ai:".length)) === undefined) return err({ kind: "invalid-actor" });
  return changeCard(context, request.factId, "pause", actor, (fact) =>
    fact.status === "current" && fact.projectId === layerProjectId(layer)
      ? ok(versionedOnly({ status: "paused" }))
      : err({ kind: "not-found" }),
  );
}

/** Makes a paused card current again. */
export function resume(context: WriteContext, factId: string): Result<Changed, LifecycleError> {
  return changeCard(context, factId, "resume", "user", (fact) =>
    fact.status === "paused"
      ? ok(versionedOnly({ status: "current" }))
      : err({ kind: "wrong-status", status: fact.status }),
  );
}

export interface ApproveOptions {
  /**
   * Approve only a pending or unclear card, never confirm a current one. The
   * ask-back box sets it, so a card another process approved after the
   * box was read is refused inside this transaction, not confirmed again.
   */
  readonly openOnly?: boolean;
  /** The card's version shown above the confirm code; another version now refuses. */
  readonly shownVersion?: number;
}

/**
 * The user vouches for a card (`lomet approve`):
 * - a pending correction is swapped in for its original (section 3), or
 *   refused with `correction-stale` when the original changed;
 * - another pending card, or an unclear card, becomes current;
 * - a current card is confirmed, which clears the `unconfirmed` label.
 * Each sets confidence to 0.95 and the confirmed date to now, in one op.
 */
export function approve(
  context: WriteContext,
  factId: string,
  options: ApproveOptions = {},
): Result<Changed, LifecycleError> {
  return inTransaction(context, () => approveInTransaction(context, factId, options));
}

/**
 * `approve` without its own transaction: run it inside the caller's write
 * transaction. The ask-back box uses it to check, in the same
 * transaction, that the card is still the one the user read.
 */
export function approveInTransaction(
  context: WriteContext,
  factId: string,
  options: ApproveOptions = {},
): Result<Changed, LifecycleError> {
  const { database } = context;
  const fact = readFact(database, factId);
  if (fact === undefined) return err({ kind: "not-found" });
  if (movedSinceShown(context, fact.id, options.shownVersion)) {
    return err({ kind: "changed-since-shown" });
  }
  if (options.openOnly === true && fact.status !== "pending" && fact.status !== "unclear") {
    return err({ kind: "wrong-status", status: fact.status });
  }
  const at = isoTime(context.nowMs());
  if (fact.status === "pending" && fact.correctsVersion !== null) {
    const opId = context.newId();
    const swapped = swapInCorrection(database, {
      correctionId: fact.id,
      actor: "user",
      at,
      opId,
      opType: "approve",
      confirmedBy: context.confirmedBy,
    });
    if (swapped.kind === "ok") return ok({ factId, opId });
    if (swapped.error.kind === "correction-stale") return err(swapped.error);
    // The card was read as a pending correction just now, and the actor is the user.
    throw new Error(`approve: unexpected swap refusal ${swapped.error.kind}`);
  }
  const confirmation: Confirmation = {
    confidence: CONFIDENCE_APPROVED,
    lastConfirmedAt: at,
    label: null,
  };
  // An unclear card waits in the ask-back box; a yes there makes it
  // current like a pending one. An unclear correction would need the swap,
  // so it is refused below rather than made current beside its original.
  if (fact.status === "pending" || (fact.status === "unclear" && fact.correctsVersion === null)) {
    return applyChange(context, fact, "approve", "user", at, {
      versioned: { status: "current" },
      confirmation,
    });
  }
  if (fact.status === "current") {
    return applyChange(context, fact, "approve", "user", at, { versioned: {}, confirmation });
  }
  return err({ kind: "wrong-status", status: fact.status });
}

/** The user turns down a pending card. It stays, hidden, and can be undone. */
export function reject(context: WriteContext, factId: string): Result<Changed, LifecycleError> {
  return inTransaction(context, () => rejectInTransaction(context, factId));
}

/**
 * `reject` without its own transaction: run it inside the caller's write
 * transaction. With `alsoCurrent`, a current card is turned down too: the
 * user removing a lesson from Me when its project is made secret
 * (lessons.ts). Undo puts it back as it was.
 */
export function rejectInTransaction(
  context: WriteContext,
  factId: string,
  options: { readonly alsoCurrent?: boolean } = {},
): Result<Changed, LifecycleError> {
  return changeCardInTransaction(context, factId, "reject", "user", (fact) =>
    fact.status === "pending" ||
    fact.status === "unclear" ||
    (options.alsoCurrent === true && fact.status === "current")
      ? ok(versionedOnly({ status: "rejected" }))
      : err({ kind: "wrong-status", status: fact.status }),
  );
}

/**
 * Pins a current card; a pinned rule is re-sent after compaction (A11).
 * `shownVersion`: the card's version shown above the confirm code.
 */
export function pin(
  context: WriteContext,
  factId: string,
  shownVersion?: number,
): Result<Changed, LifecycleError> {
  return changeCard(
    context,
    factId,
    "pin",
    "user",
    (fact) =>
      fact.status === "current"
        ? ok(versionedOnly({ pinned: true }))
        : err({ kind: "wrong-status", status: fact.status }),
    shownVersion,
  );
}

export function unpin(
  context: WriteContext,
  factId: string,
  shownVersion?: number,
): Result<Changed, LifecycleError> {
  return changeCard(
    context,
    factId,
    "unpin",
    "user",
    () => ok(versionedOnly({ pinned: false })),
    shownVersion,
  );
}

export interface SupersedeRequest {
  /** The card that is replaced; it becomes `superseded`. */
  readonly supersededId: string;
  /** The card that replaces it; it takes the replaced card's pin. */
  readonly byId: string;
}

/**
 * The user says one current card replaces another. Like the swap of a
 * correction, it adds a `supersedes` edge and writes one op on both cards.
 */
export function supersede(
  context: WriteContext,
  request: SupersedeRequest,
): Result<Changed, LifecycleError> {
  if (request.supersededId === request.byId) return err({ kind: "same-card" });
  const { database } = context;
  return inTransaction(context, () => {
    const old = readFact(database, request.supersededId);
    const by = readFact(database, request.byId);
    if (old === undefined || by === undefined) return err({ kind: "not-found" });
    for (const card of [old, by]) {
      if (card.status !== "current") return err({ kind: "wrong-status", status: card.status });
    }
    // The edges trigger would refuse it too; this gives a typed outcome.
    if (old.projectId !== by.projectId) return err({ kind: "different-layers" });
    const at = isoTime(context.nowMs());
    const opId = context.newId();
    const pinned = by.pinned || old.pinned;
    insertOp(database, {
      id: opId,
      at,
      actor: "user",
      type: "supersede",
      factId: old.id,
      before: swapPayload(old, by),
      after: swapPayload({ ...old, status: "superseded" }, { ...by, pinned }),
      undoes: null,
    });
    updateVersioned(database, old, { status: "superseded" }, opId, at);
    updateVersioned(database, by, { pinned }, opId, at);
    database.run(
      "INSERT INTO edges (from_id, to_id, type, created_at) VALUES (?, ?, 'supersedes', ?)",
      [by.id, old.id, at],
    );
    return ok({ factId: old.id, opId });
  });
}

interface CardChangePlan {
  readonly versioned: Partial<VersionedState>;
  /** Set by a confirm or an approval; it adds no version. */
  readonly confirmation: Confirmation | null;
}

function versionedOnly(versioned: Partial<VersionedState>): CardChangePlan {
  return { versioned, confirmation: null };
}

function changeCard(
  context: WriteContext,
  factId: string,
  type: OpType,
  actor: Actor,
  decide: (fact: Fact) => Result<CardChangePlan, LifecycleError>,
  shownVersion?: number,
): Result<Changed, LifecycleError> {
  return inTransaction(context, () =>
    changeCardInTransaction(context, factId, type, actor, decide, shownVersion),
  );
}

function changeCardInTransaction(
  context: WriteContext,
  factId: string,
  type: OpType,
  actor: Actor,
  decide: (fact: Fact) => Result<CardChangePlan, LifecycleError>,
  shownVersion?: number,
): Result<Changed, LifecycleError> {
  const fact = readFact(context.database, factId);
  if (fact === undefined) return err({ kind: "not-found" });
  if (movedSinceShown(context, fact.id, shownVersion)) {
    return err({ kind: "changed-since-shown" });
  }
  const decided = decide(fact);
  if (decided.kind === "error") return decided;
  return applyChange(context, fact, type, actor, isoTime(context.nowMs()), decided.value);
}

/**
 * Whether the card has another version than the one shown above the confirm
 * code. Read inside the change's write transaction, so a change that lands
 * while the person types the code is caught.
 */
function movedSinceShown(
  context: WriteContext,
  factId: string,
  shownVersion: number | undefined,
): boolean {
  return shownVersion !== undefined && factVersion(context.database, factId) !== shownVersion;
}

/** Runs inside the caller's write transaction. */
function applyChange(
  context: WriteContext,
  fact: Fact,
  type: OpType,
  actor: Actor,
  at: IsoTime,
  plan: CardChangePlan,
): Result<Changed, LifecycleError> {
  const { database } = context;
  const after: Fact = { ...fact, ...plan.versioned, ...(plan.confirmation ?? {}) };
  if (factSnapshot(after) === factSnapshot(fact)) return err({ kind: "no-change" });
  const opId = context.newId();
  insertOp(database, {
    id: opId,
    at,
    actor,
    type,
    factId: fact.id,
    before: factSnapshot(fact),
    after: factSnapshot(after),
    undoes: null,
    confirmedBy: actor === "user" ? context.confirmedBy : undefined,
  });
  updateVersioned(database, fact, plan.versioned, opId, at);
  if (plan.confirmation !== null) {
    updateConfirmation(database, fact.id, plan.confirmation, at);
  }
  if (after.text !== fact.text) {
    deleteSearchRows(database, fact.id);
    writeSearchRows(database, context.segmenter, fact.id, after.text);
  }
  return ok({ factId: fact.id, opId });
}

function inTransaction<T>(
  context: WriteContext,
  work: () => Result<T, LifecycleError>,
): Result<T, LifecycleError> {
  const written = context.database.writeTransaction(work);
  if (written.kind === "error") return err({ kind: "store", error: written.error });
  return written.value;
}
