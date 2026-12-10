// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The ask-back box. It is the one place
// where Lomet asks the user for an answer: cards that are unclear, AI
// corrections of a card the user has, new rules, and other pending cards.
//
// - At most 3 questions per local day, by the injected clock and time zone.
//   A question asked today counts for the whole day, even once answered.
// - The rest wait silently. A card is asked about once and never again
//   (ask_log has one row per card), so a skipped question is not a reminder
//   the next day. It stays in the box, where the user can still answer it.
// - Changes made in the markdown view are in the box too, but never count
//   toward the cap and are never logged as asked: they are meant as the
//   user's own, though Lomet cannot tell who made them.
//
// Nothing here is AI-facing. Pending text reaches only the user's terminal,
// like `lomet view`. The current card a correction or a markdown change
// would replace is read only as an AiVisibleFact, through visible.ts.
//
// An answer is read first (`readAskItem`) and applied after
// (`applyAskAnswer`). A yes re-checks, inside the transaction that applies
// it, that the card is still the version that was read, and that the card it
// replaces still exists, is current and is the version the edit was made
// against: for a correction its `corrects_version`, for a markdown change
// the version the card had when the view sync read the edit.
// Otherwise it is refused with a typed reason and nothing is written, the
// way a stale correction is. A correction is
// swapped in by swapInCorrection; a markdown change by the same kind of swap
// here, in one op that one undo reverses.

import { err, ok, type Result } from "../core/result.js";
import type { TransactionError } from "../store/db.js";
import {
  factVersion,
  insertOp,
  readFact,
  swapPayload,
  updateConfirmation,
  updateVersioned,
} from "./fact-row.js";
import { isLesson } from "./lessons.js";
import { approveInTransaction, reject, type LifecycleError } from "./lifecycle.js";
import { EVERY_LAYER, isInReach, reachCondition, type CardReach } from "./reach.js";
import type { CorrectionStaleReason, WriteContext } from "./remember.js";
import { CONFIDENCE_APPROVED } from "./trust.js";
import { isoTime, type Fact, type FactStatus, type IsoTime, type Origin } from "./types.js";
import { layerOfCard, readAiVisibleFact } from "./visible.js";

/** Questions per local day. */
export const DAILY_QUESTION_CAP = 3;

/** Statuses of the cards in the box. Archived cards are never asked about. */
const OPEN_STATUSES: readonly FactStatus[] = ["unclear", "pending"];

/**
 * What the box asks about a card, in the order the box asks. A markdown edit
 * adds a new card; a markdown change rewrites a card the user has (the view sync
 * links it to that card with an `about` edge).
 */
export type QuestionKind =
  "unclear" | "correction" | "rule" | "pending" | "markdown-edit" | "markdown-change";

const QUESTION_ORDER: readonly QuestionKind[] = [
  "unclear",
  "correction",
  "rule",
  "pending",
  "markdown-edit",
  "markdown-change",
];

/** The user's own markdown-view edits: listed, never counted, never logged. */
export function isMarkdownEdit(question: QuestionKind): boolean {
  return question === "markdown-edit" || question === "markdown-change";
}

export interface BoxItem {
  readonly factId: string;
  readonly question: QuestionKind;
  readonly text: string;
  readonly origin: Origin;
  /** Where tool, web, file, agent and markdown-view content came from. */
  readonly sourceRef: string | null;
  /**
   * For a correction or a markdown change: the current card it would
   * replace. Null when that card is gone, no longer current, or edited since
   * the correction or the edit was made, so a yes would be refused as stale.
   */
  readonly replaces: { readonly factId: string; readonly text: string } | null;
  readonly createdAt: IsoTime;
}

export interface AskBox {
  /** The local day, `YYYY-MM-DD`. */
  readonly today: string;
  readonly cap: number;
  /** Today's questions that are still open, in the box's order. */
  readonly questions: readonly BoxItem[];
  /** Questions asked today, answered ones included. Never more than the cap. */
  readonly askedToday: number;
  /** Open cards that count toward the cap and are not today's questions. */
  readonly waiting: readonly BoxItem[];
  /** The user's own markdown-view edits waiting for a confirm; never counted. */
  readonly edits: readonly BoxItem[];
}

export type AskBoxError =
  | { readonly kind: "invalid-time-zone"; readonly timeZone: string }
  | { readonly kind: "store"; readonly error: TransactionError };

/**
 * Opens the box: picks today's new questions, up to the cap, from the cards
 * never asked about, and logs them as asked today. One write transaction, so
 * two processes opening the box at once never ask more than the cap. With
 * `log` false (no person at the keyboard) the box shows the same questions
 * but logs none, so a script does not use up the day's questions.
 */
export function openAskBox(
  context: WriteContext,
  timeZone: string,
  reach: CardReach = EVERY_LAYER,
  log = true,
): Result<AskBox, AskBoxError> {
  const { database } = context;
  const nowMs = context.nowMs();
  const today = localDay(nowMs, timeZone);
  if (today === undefined) return err({ kind: "invalid-time-zone", timeZone });
  const written = database.writeTransaction((): AskBox => {
    const asked = askedDays(context);
    let askedToday = countAskedOn(context, today);
    const items = openItems(context, reach);
    for (const item of items) {
      if (askedToday >= DAILY_QUESTION_CAP) break;
      if (isMarkdownEdit(item.question) || asked.has(item.factId)) continue;
      if (log) {
        database.run("INSERT INTO ask_log (fact_id, asked_on, asked_at) VALUES (?, ?, ?)", [
          item.factId,
          today,
          isoTime(nowMs),
        ]);
      }
      asked.set(item.factId, today);
      askedToday++;
    }
    const counted = items.filter((item) => !isMarkdownEdit(item.question));
    return {
      today,
      cap: DAILY_QUESTION_CAP,
      questions: counted.filter((item) => asked.get(item.factId) === today),
      askedToday,
      waiting: counted.filter((item) => asked.get(item.factId) !== today),
      edits: items.filter((item) => isMarkdownEdit(item.question)),
    };
  });
  return written.kind === "ok" ? ok(written.value) : err({ kind: "store", error: written.error });
}

export type Answer = "yes" | "no";

export interface Answered {
  readonly factId: string;
  readonly answer: Answer;
  /** The op to undo the answer with. */
  readonly opId: string;
  /** For a yes to a correction or a markdown change: the card it replaced. */
  readonly replacedId: string | null;
}

export type AnswerError =
  /** No open card in the box has this id (missing, already answered, archived). */
  | { readonly kind: "not-in-box" }
  /** The card in the box was edited after it was read; nothing was written. */
  | { readonly kind: "card-changed" }
  /** The original of a correction changed; nothing was written (section 3). */
  | { readonly kind: "correction-stale"; readonly reason: CorrectionStaleReason }
  /**
   * The card a markdown change rewrites is gone, is no longer current, or
   * was edited after the change was read; nothing was written.
   */
  | { readonly kind: "change-stale"; readonly reason: CorrectionStaleReason }
  | { readonly kind: "store"; readonly error: TransactionError };

/** A card in the box as it was read, before an answer is applied to it. */
export interface AskItemRead {
  readonly factId: string;
  /** The card's version when it was read (fact-row.ts `factVersion`). */
  readonly version: number;
  /**
   * For a markdown change: the card it rewrites, and the version that card
   * had when the view sync read the edit, which is what the user rewrote.
   */
  readonly rewrites: { readonly factId: string; readonly version: number } | null;
}

/**
 * The user answers one card in the box. Yes approves it (`lomet approve`):
 * a correction or a markdown change replaces the card it rewrites, in one
 * transaction; any other card becomes current. No turns it down: it stays,
 * hidden, and can be undone. Any open card in the box can be answered,
 * asked today or not.
 */
export function answerAskItem(
  context: WriteContext,
  factId: string,
  answer: Answer,
  reach: CardReach = EVERY_LAYER,
): Result<Answered, AnswerError> {
  const read = readAskItem(context, factId, reach);
  if (read.kind === "error") return read;
  return applyAskAnswer(context, read.value, answer);
}

/**
 * Reads an open card in the box, with the versions a yes is checked against:
 * the card's version now, and for a markdown change, the version the card it
 * rewrites had when the edit was read from the view (`readVersion`).
 */
export function readAskItem(
  context: WriteContext,
  factId: string,
  reach: CardReach = EVERY_LAYER,
): Result<AskItemRead, { readonly kind: "not-in-box" }> {
  const { database } = context;
  const fact = readFact(database, factId);
  if (
    fact === undefined ||
    !OPEN_STATUSES.includes(fact.status) ||
    !isInReach(database, fact, reach) ||
    isLesson(database, fact.id)
  ) {
    return err({ kind: "not-in-box" });
  }
  const link = aboutLink(context, fact);
  return ok({
    factId,
    version: factVersion(database, factId),
    rewrites: link === null ? null : { factId: link.targetId, version: readVersion(context, link) },
  });
}

/**
 * Applies an answer to a card read by `readAskItem`. A yes runs in one write
 * transaction that first checks the card and the card it replaces against
 * `read`, so nothing is written when either changed in between.
 */
export function applyAskAnswer(
  context: WriteContext,
  read: AskItemRead,
  answer: Answer,
): Result<Answered, AnswerError> {
  const { factId } = read;
  if (answer === "no") {
    const rejected = reject(context, factId);
    if (rejected.kind === "error") return err(answerError(rejected.error));
    return ok({ factId, answer, opId: rejected.value.opId, replacedId: null });
  }
  const written = context.database.writeTransaction(() => applyYes(context, read));
  if (written.kind === "error") return err({ kind: "store", error: written.error });
  if (written.value.kind === "error") return written.value;
  const { opId, replacedId } = written.value.value;
  return ok({ factId, answer, opId, replacedId });
}

interface AppliedYes {
  readonly opId: string;
  readonly replacedId: string | null;
}

/** Runs inside the yes's write transaction. It checks everything before it writes. */
function applyYes(context: WriteContext, read: AskItemRead): Result<AppliedYes, AnswerError> {
  const { database } = context;
  const fact = readFact(database, read.factId);
  // Another process answered the card, or deleted it, since it was read.
  if (fact === undefined || !OPEN_STATUSES.includes(fact.status)) {
    return err({ kind: "not-in-box" });
  }
  if (factVersion(database, fact.id) !== read.version) return err({ kind: "card-changed" });
  if (read.rewrites !== null) return swapInMarkdownChange(context, fact, read.rewrites);
  const approved = approveInTransaction(context, fact.id, { openOnly: true });
  if (approved.kind === "error") return err(answerError(approved.error));
  const replacedId = fact.correctsVersion !== null ? fact.correctsId : null;
  return ok({ opId: approved.value.opId, replacedId });
}

/**
 * Makes a markdown change current and the card it rewrites superseded, in
 * one `approve` op with both cards in its payload, like the swap of a
 * correction (remember.ts `swapInCorrection`), so one undo reverses it. The
 * card it rewrites must still exist, be current, and be the version that was
 * read; otherwise nothing is written.
 */
function swapInMarkdownChange(
  context: WriteContext,
  change: Fact,
  rewrites: NonNullable<AskItemRead["rewrites"]>,
): Result<AppliedYes, AnswerError> {
  const { database } = context;
  // The card it rewrites is read in the change's own layer: a card is
  // replaced only by a card of its layer (section 9).
  const target = readAiVisibleFact(database, layerOfCard(change), rewrites.factId);
  if (target === undefined) {
    return err({
      kind: "change-stale",
      reason: cardExists(context, rewrites.factId) ? "not-current" : "deleted",
    });
  }
  if (factVersion(database, target.id) !== rewrites.version) {
    return err({ kind: "change-stale", reason: "edited" });
  }
  const at = isoTime(context.nowMs());
  const opId = context.newId();
  const supersededAfter: Fact = { ...target, status: "superseded" };
  const changeAfter: Fact = {
    ...change,
    status: "current",
    pinned: target.pinned,
    confidence: CONFIDENCE_APPROVED,
    lastConfirmedAt: at,
    label: null,
  };
  insertOp(database, {
    id: opId,
    at,
    actor: "user",
    type: "approve",
    factId: target.id,
    before: swapPayload(target, change),
    after: swapPayload(supersededAfter, changeAfter),
    undoes: null,
    confirmedBy: context.confirmedBy,
  });
  updateVersioned(database, target, { status: "superseded" }, opId, at);
  updateVersioned(database, change, { status: "current", pinned: target.pinned }, opId, at);
  updateConfirmation(
    database,
    change.id,
    { confidence: CONFIDENCE_APPROVED, lastConfirmedAt: at, label: null },
    at,
  );
  database.run(
    "INSERT INTO edges (from_id, to_id, type, created_at) VALUES (?, ?, 'supersedes', ?)",
    [change.id, target.id, at],
  );
  return ok({ opId, replacedId: target.id });
}

function cardExists(context: WriteContext, factId: string): boolean {
  return context.database.get("SELECT 1 AS found FROM facts WHERE id = ?", [factId]) !== undefined;
}

function answerError(error: LifecycleError): AnswerError {
  switch (error.kind) {
    case "correction-stale":
    case "store":
      return error;
    // Another process answered or changed the card after it was read here.
    case "not-found":
    case "wrong-status":
    case "no-change":
      return { kind: "not-in-box" };
    // applyYes checks the version itself, so approve gets none to check.
    case "changed-since-shown":
    case "empty-text":
    case "invalid-actor":
    case "same-card":
    case "different-layers":
      throw new Error(`answerAskItem: approve or reject returned ${error.kind}`);
  }
}

/**
 * The system time zone as Intl reports it, or UTC when Intl reports none or
 * one it cannot use. With TZ set to a name it does not know, Node on Linux
 * and macOS reports no zone and keeps UTC, but on Windows it reports
 * `Etc/Unknown`, which Intl then refuses. UTC is what both mean.
 */
export function usableTimeZone(reported: string | undefined): string {
  if (reported === undefined || localDay(0, reported) === undefined) return "UTC";
  return reported;
}

/**
 * The calendar day at `nowMs` in `timeZone` (an IANA name such as
 * `Asia/Bangkok`), as `YYYY-MM-DD`, or undefined when the zone is unknown.
 */
export function localDay(nowMs: number, timeZone: string): string | undefined {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      calendar: "gregory",
      numberingSystem: "latn",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch (error) {
    // Intl throws a RangeError for a zone it does not know; that is the
    // typed outcome. Anything else is a bug.
    if (error instanceof RangeError) return undefined;
    throw error;
  }
  const parts = new Map(format.formatToParts(nowMs).map((part) => [part.type, part.value]));
  const year = parts.get("year")?.padStart(4, "0");
  const month = parts.get("month");
  const day = parts.get("day");
  if (year === undefined || month === undefined || day === undefined) {
    throw new Error("Intl.DateTimeFormat gave no year, month or day");
  }
  return `${year}-${month}-${day}`;
}

function askedDays(context: WriteContext): Map<string, string> {
  const days = new Map<string, string>();
  for (const row of context.database.all("SELECT fact_id, asked_on FROM ask_log")) {
    const { fact_id: factId, asked_on: askedOn } = row;
    if (typeof factId !== "string" || typeof askedOn !== "string") {
      throw new Error("ask_log row without fact_id or asked_on");
    }
    days.set(factId, askedOn);
  }
  return days;
}

function countAskedOn(context: WriteContext, day: string): number {
  const count = context.database.get("SELECT count(*) AS n FROM ask_log WHERE asked_on = ?", [
    day,
  ])?.n;
  if (typeof count !== "number") throw new Error("count(*) returned no number");
  return count;
}

/** Every open card, in the order the box asks: by question kind, then oldest first. */
function openItems(context: WriteContext, reach: CardReach): readonly BoxItem[] {
  const { database } = context;
  const placeholders = OPEN_STATUSES.map(() => "?").join(", ");
  const items: BoxItem[] = [];
  const inReach = reachCondition(reach, "f");
  // A lesson waits in `lomet review`, which asks a person at the keyboard;
  // it is never a question here.
  const rows = database.all(
    `SELECT f.id, e.source_ref FROM facts f JOIN episodes e ON e.id = f.episode_id
     WHERE f.status IN (${placeholders}) AND ${inReach.sql}
       AND NOT EXISTS (SELECT 1 FROM lessons l WHERE l.fact_id = f.id)
     ORDER BY f.created_at, f.id`,
    [...OPEN_STATUSES, ...inReach.params],
  );
  for (const row of rows) {
    const { id, source_ref: sourceRef } = row;
    if (typeof id !== "string" || (sourceRef !== null && typeof sourceRef !== "string")) {
      throw new Error("open card row without an id");
    }
    const fact = readFact(database, id);
    if (fact === undefined) throw new Error(`card ${id} vanished inside a transaction`);
    const link = aboutLink(context, fact);
    items.push({
      factId: fact.id,
      question: questionKind(fact, link),
      text: fact.text,
      origin: fact.origin,
      sourceRef,
      replaces: link === null ? replacedCard(context, fact) : rewrittenCard(context, fact, link),
      createdAt: fact.createdAt,
    });
  }
  // Array.prototype.sort is stable, so oldest first holds within a kind.
  return items.sort(
    (left, right) => QUESTION_ORDER.indexOf(left.question) - QUESTION_ORDER.indexOf(right.question),
  );
}

function questionKind(fact: Fact, link: AboutLink | null): QuestionKind {
  if (fact.origin === "markdown_edit") {
    return link === null ? "markdown-edit" : "markdown-change";
  }
  if (fact.status === "unclear") return "unclear";
  if (fact.correctsVersion !== null) return "correction";
  if (fact.kind === "rule") return "rule";
  return "pending";
}

/** A markdown change's link to the card it rewrites. */
interface AboutLink {
  readonly targetId: string;
  /** When the view sync read the edit and queued it (the edge's `created_at`). */
  readonly linkedAt: string;
}

/**
 * The card a markdown change rewrites (its `about` edge), or null for
 * any other card. A permanent delete of that card deletes the change with
 * it (purge.ts), so a change never outlives its card as a new card.
 */
function aboutLink(context: WriteContext, fact: Fact): AboutLink | null {
  if (fact.origin !== "markdown_edit") return null;
  const row = context.database.get(
    "SELECT to_id, created_at FROM edges WHERE from_id = ? AND type = 'about' LIMIT 1",
    [fact.id],
  );
  if (row === undefined) return null;
  const { to_id: targetId, created_at: linkedAt } = row;
  if (typeof targetId !== "string" || typeof linkedAt !== "string") {
    throw new Error("about edge without a target id or a time");
  }
  return { targetId, linkedAt };
}

/**
 * The version the rewritten card had when the edit was read from the view.
 * The view sync records no version with the edit, so it is counted from the
 * card's
 * earlier states: each fact_versions row is one change, at its `changed_at`.
 * A change in the same millisecond as the queueing is counted as after it,
 * so a doubt refuses the yes as `edited` rather than overwrite a newer edit.
 */
function readVersion(context: WriteContext, link: AboutLink): number {
  const count = context.database.get(
    "SELECT count(*) AS n FROM fact_versions WHERE fact_id = ? AND changed_at < ?",
    [link.targetId, link.linkedAt],
  )?.n;
  if (typeof count !== "number") throw new Error("count(*) returned no number");
  return count + 1;
}

/**
 * The card a markdown change rewrites, while a yes could still swap it:
 * current and at the version the edit was read against. Otherwise null,
 * because the yes would be refused as stale.
 */
function rewrittenCard(context: WriteContext, change: Fact, link: AboutLink): BoxItem["replaces"] {
  if (factVersion(context.database, link.targetId) !== readVersion(context, link)) return null;
  return currentCard(context, change, link.targetId);
}

/**
 * The original a correction would replace, while a yes could still swap it:
 * current and at the version the correction saw (section 3). Otherwise null,
 * because swapInCorrection would refuse it as stale.
 */
function replacedCard(context: WriteContext, fact: Fact): BoxItem["replaces"] {
  if (fact.correctsId === null || fact.correctsVersion === null) return null;
  if (factVersion(context.database, fact.correctsId) !== fact.correctsVersion) return null;
  return currentCard(context, fact, fact.correctsId);
}

/**
 * The card a yes to `waiting` would replace, read through the AI-visible
 * view in that card's own layer: only a current card of the layer qualifies.
 */
function currentCard(context: WriteContext, waiting: Fact, factId: string): BoxItem["replaces"] {
  const card = readAiVisibleFact(context.database, layerOfCard(waiting), factId);
  return card === undefined ? null : { factId: card.id, text: card.text };
}
