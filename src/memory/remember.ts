// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The write path for new cards (docs/memory-design.md sections 2 and 3):
// `remember` (lomet remember, brain_remember) and `correct` (brain_correct).
// Each call is one write transaction. It keeps the input, cleaned as the card
// text is (cardText), as an episode, runs the trust gate, writes the card, both search rows and a
// `remember` op, and, when the new card corrects a current card and is
// current itself, swaps it in.
//
// The swap (`swapInCorrection`) is shared with `lomet approve` (lifecycle.ts). It
// reads the original again inside the caller's transaction and refuses with
// `correction-stale` when the original was deleted, is no longer current, or
// is at another version, so an approved card is never replaced by text that
// did not see its latest state.

import { codePointsOver } from "../core/code-points.js";
import { err, ok, type Result } from "../core/result.js";
import { stripControlCharacters, stripInvisibleCharacters } from "../core/sanitize.js";
import type { UlidFactory } from "../core/ulid.js";
import type { Database, TransactionError } from "../store/db.js";
import { isAddedFromPipe } from "./added-by-ai.js";
import { findCurrentDuplicate } from "./dedupe.js";
import {
  factSnapshot,
  factVersion,
  insertOp,
  readFact,
  swapPayload,
  updateConfirmation,
  updateVersioned,
} from "./fact-row.js";
import { writeSearchRows } from "../search/fts.js";
import type { SearchSegmenter } from "../search/segment.js";
import { isInstructionLike } from "./instruction-like.js";
import {
  CONFIDENCE_APPROVED,
  decideTrust,
  isApproved,
  matchQuote,
  TRUST_USER,
  type QuoteMatch,
} from "./trust.js";
import { aiActor, isoTime } from "./types.js";
import type { Actor, ConfirmedBy, Fact, FactKind, FactLabel, IsoTime, Origin } from "./types.js";
import { isInLayer, layerProjectId, type SessionLayer } from "./visible.js";

export const DEFAULT_SCOPE = "global";

/** How long a recorded prompt can verify a quote (A8). */
export const QUOTE_WINDOW_MS = 24 * 60 * 60 * 1000;

const LINE_BREAK = /\r\n?/g;

// A scope names a topic page and a filter. An AI sets it and every recall
// line shows it to the AI, so it is a short plain name: letters (with their marks, so
// Thai works), digits, `-`, `_`, `.` and `/`, in words joined by single
// spaces. No `,`, `(`, `)` or `:`, so it cannot pose as a tag such as
// `pinned` or `rule`, or end a recall line's tag list early. Each word ends
// at a space, which no word holds, so the pattern runs in linear time.
const SCOPE_PATTERN = /^[\p{L}\p{M}\p{Nd}_./-]+(?: [\p{L}\p{M}\p{Nd}_./-]+)*$/u;

// Variation selectors are marks and the Hangul fillers are letters, but they
// draw nothing, so text could hide in them; a scope holds none.
const DRAWS_NOTHING = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u;

/** The most code points a scope may have. */
export const SCOPE_MAX_CHARS = 64;

/**
 * Whether `scope` is a name the write path accepts now. A card stored
 * before this rule may hold another scope; it keeps it, and AI-facing
 * output does not show it (src/mcp/render.ts).
 */
export function isScopeName(scope: string): boolean {
  return (
    !codePointsOver(scope, SCOPE_MAX_CHARS) &&
    SCOPE_PATTERN.test(scope) &&
    !DRAWS_NOTHING.test(scope)
  );
}

/** The store and the injected clock and id source for one write. */
export interface WriteContext {
  readonly database: Database;
  readonly nowMs: () => number;
  readonly newId: UlidFactory;
  /** Splits card text into search words for the words index (src/search/segment.ts). */
  readonly segmenter: SearchSegmenter;
  /**
   * Set by the CLI only after the user typed the confirm code
   * (cli/terminal-gate.ts); the ops of the change carry it.
   */
  readonly confirmedBy?: ConfirmedBy;
}

/** Where a new card came from. */
export interface CardSource {
  readonly origin: Origin;
  /** `user` for the CLI, `ai:<client>` for an MCP client. */
  readonly actor: Actor;
  /** The user's words the card rests on, as the AI quoted them. */
  readonly quote: string | null;
  /** Where tool, web, file and agent content came from (a URL, a path). */
  readonly sourceRef: string | null;
}

export interface RememberInput extends CardSource {
  readonly text: string;
  readonly kind: FactKind;
  readonly scope?: string;
  /**
   * The layer the card is written to: a project's id, or null for Me. An AI
   * client's cards go to its session's project (section 9). Required, so
   * that no caller writes to Me without saying so.
   */
  readonly projectId: string | null;
}

export interface CorrectInput extends CardSource {
  /** The card to correct. Only a current card the session's layer holds can be corrected. */
  readonly factId: string;
  readonly text: string;
  /** The corrected card's kind; the original's kind when left out. */
  readonly kind?: FactKind;
  /** The session's layer. A card outside it is `not-found`. */
  readonly layer: SessionLayer;
}

export interface Corrected extends Remembered {
  /**
   * True when a session in a project corrected a Me card. Nothing a project
   * session writes goes to Me, and a card is replaced only by a card of its
   * own layer, so the new card is saved in the project beside the Me card,
   * which stays as it is (section 9).
   */
  readonly keptMeCard: boolean;
}

export interface Remembered {
  readonly factId: string;
  readonly episodeId: string;
  readonly status: "current" | "pending";
  readonly label: FactLabel | null;
  /** The current card the new one replaced, or null. */
  readonly supersededId: string | null;
}

export type RememberError =
  | { readonly kind: "empty-text" }
  /** An AI client name Lomet does not accept (see aiActor). */
  | { readonly kind: "invalid-actor" }
  /** Only the user in the CLI may claim `user_typed`. */
  | { readonly kind: "origin-not-allowed"; readonly origin: Origin }
  /**
   * Not a scope name (isScopeName): empty, over 64 characters, or another
   * character. Or, from anyone but a person at the keyboard, a scope that
   * reads like an instruction (isInstructionLike).
   */
  | { readonly kind: "invalid-scope" }
  | { readonly kind: "store"; readonly error: TransactionError };

/**
 * The card to correct is missing, not current or in another layer. All give
 * this one error, so a caller over MCP cannot tell a hidden card or another
 * project's card from a missing one.
 */
export type CorrectError = RememberError | { readonly kind: "not-found" };

export function remember(
  context: WriteContext,
  input: RememberInput,
): Result<Remembered, RememberError> {
  const checked = checkInput(input);
  if (checked !== undefined) return err(checked);
  const scope = input.scope ?? DEFAULT_SCOPE;
  if (!isScopeName(scope)) return err({ kind: "invalid-scope" });
  // The same check as card text, for a scope of more than one word. Text
  // that reads like an instruction waits for approval, but the approval
  // screens show the text, not the scope, so such a scope is refused
  // instead. A one-word scope (`deploy`, `git-commit`) is a topic name: the
  // word list, made for sentences, would refuse ordinary ones and lose the
  // whole card. A slug such as `run-this-now` passes; it is a label of at
  // most 64 plain characters, shown next to a card whose text is checked.
  // As for text, a person at the keyboard is not held to it.
  if (!typedAtKeyboard(input) && scope.includes(" ") && isInstructionLike(scope)) {
    return err({ kind: "invalid-scope" });
  }
  const written = context.database.writeTransaction(() => {
    // Only a card of the same layer is a duplicate: one in another layer is
    // not the session's to replace, and naming it would reveal it.
    const duplicate = findCurrentDuplicate(context.database, {
      text: cardText(input.text),
      kind: input.kind,
      scope,
      projectId: input.projectId,
    });
    // A dedupe supersede is Lomet's doing, so its op is a system op.
    return writeCard(context, { ...input, scope }, duplicate ?? null, "system");
  });
  if (written.kind === "error") return err({ kind: "store", error: written.error });
  return ok(written.value);
}

export function correct(
  context: WriteContext,
  input: CorrectInput,
): Result<Corrected, CorrectError> {
  const checked = checkInput(input);
  if (checked !== undefined) return err(checked);
  const written = context.database.writeTransaction((): Corrected | undefined => {
    const original = readFact(context.database, input.factId);
    if (original?.status !== "current" || !isInLayer(original, input.layer)) return undefined;
    const projectId = layerProjectId(input.layer);
    const card = { ...input, kind: input.kind ?? original.kind, scope: original.scope, projectId };
    const keptMeCard = original.projectId !== projectId;
    if (!keptMeCard) return { ...writeCard(context, card, original, input.actor), keptMeCard };
    // A Me card corrected from inside a project: the new card stays in the
    // project and corrects nothing in Me, so both are shown to that project.
    // It is a new card of the project, so, as in `remember`, it replaces a
    // card of the project with the same text: the Me card stays visible, and
    // correcting it again must not pile up copies.
    const duplicate = findCurrentDuplicate(context.database, {
      text: cardText(input.text),
      kind: card.kind,
      scope: card.scope,
      projectId,
    });
    return { ...writeCard(context, card, duplicate ?? null, "system"), keptMeCard };
  });
  if (written.kind === "error") return err({ kind: "store", error: written.error });
  if (written.value === undefined) return err({ kind: "not-found" });
  return ok(written.value);
}

export type CorrectionStaleReason = "deleted" | "not-current" | "edited";

export type SwapError =
  /** The card is missing, is not a correction, or is neither pending nor current. */
  | { readonly kind: "correction-unavailable" }
  /** Only the user may make a pending correction current. */
  | { readonly kind: "approval-needs-user" }
  /** The original changed since the correction was made; nothing was written. */
  | { readonly kind: "correction-stale"; readonly reason: CorrectionStaleReason };

export interface SwapRequest {
  readonly correctionId: string;
  readonly actor: Actor;
  readonly at: IsoTime;
  /** The id for the op this swap writes. */
  readonly opId: string;
  /**
   * `supersede` for the swap at creation. `approve` for `lomet approve`: the
   * swap is the user's approval, so it also confirms the correction, in the
   * same op. One op holds the whole approval, so one undo reverses it.
   */
  readonly opType: "supersede" | "approve";
  /** The user typed the confirm code for this approval (WriteContext.confirmedBy). */
  readonly confirmedBy?: ConfirmedBy | undefined;
}

export interface Swapped {
  readonly supersededId: string;
  readonly opId: string;
}

/**
 * Makes a correction current and its original superseded. Call it inside a
 * write transaction, which then holds the whole swap. It checks everything
 * before it writes anything, so on an error nothing was written and the
 * correction keeps its status. The reasons are checked in this order:
 * deleted, not-current, edited (docs/memory-design.md section 3).
 */
export function swapInCorrection(
  database: Database,
  request: SwapRequest,
): Result<Swapped, SwapError> {
  const correction = readFact(database, request.correctionId);
  if (
    correction === undefined ||
    correction.correctsVersion === null ||
    (correction.status !== "pending" && correction.status !== "current")
  ) {
    return err({ kind: "correction-unavailable" });
  }
  // Making a pending card current is approval, which only the user gives
  // (A6: never over MCP). The swap at creation works on a card the gate
  // already made current.
  if (correction.status === "pending" && request.actor !== "user") {
    return err({ kind: "approval-needs-user" });
  }
  const original =
    correction.correctsId === null ? undefined : readFact(database, correction.correctsId);
  if (original === undefined) return err({ kind: "correction-stale", reason: "deleted" });
  if (original.status !== "current")
    return err({ kind: "correction-stale", reason: "not-current" });
  if (factVersion(database, original.id) !== correction.correctsVersion) {
    return err({ kind: "correction-stale", reason: "edited" });
  }

  const approval = request.opType === "approve";
  const supersededAfter: Fact = { ...original, status: "superseded" };
  const correctionAfter: Fact = approval
    ? {
        ...correction,
        status: "current",
        pinned: original.pinned,
        confidence: CONFIDENCE_APPROVED,
        lastConfirmedAt: request.at,
        label: null,
      }
    : { ...correction, status: "current", pinned: original.pinned };
  insertOp(database, {
    id: request.opId,
    at: request.at,
    actor: request.actor,
    type: request.opType,
    factId: original.id,
    before: swapPayload(original, correction),
    after: swapPayload(supersededAfter, correctionAfter),
    undoes: null,
    confirmedBy: request.confirmedBy,
  });
  updateVersioned(database, original, { status: "superseded" }, request.opId, request.at);
  updateVersioned(
    database,
    correction,
    { status: "current", pinned: original.pinned },
    request.opId,
    request.at,
  );
  if (approval) {
    updateConfirmation(
      database,
      correction.id,
      {
        confidence: correctionAfter.confidence,
        lastConfirmedAt: correctionAfter.lastConfirmedAt,
        label: correctionAfter.label,
      },
      request.at,
    );
  }
  database.run(
    "INSERT INTO edges (from_id, to_id, type, created_at) VALUES (?, ?, 'supersedes', ?)",
    [correction.id, original.id, request.at],
  );
  return ok({ supersededId: original.id, opId: request.opId });
}

export interface NewCard extends CardSource {
  readonly text: string;
  readonly kind: FactKind;
  readonly scope: string;
  readonly projectId: string | null;
  /** A lesson proposed for Me: always pending (trust.ts). */
  readonly lesson?: boolean;
}

/**
 * Writes a new lesson card inside the caller's write transaction
 * (lessons.ts): the episode, the card, its search rows and its `remember`
 * op, through the same trust gate as every card. A lesson is always
 * pending, so a correction it makes is never swapped in here; that waits
 * for the user's approval.
 */
export function writeLessonCard(
  context: WriteContext,
  card: Omit<NewCard, "lesson">,
  corrects: Fact | null,
): Remembered {
  const checked = checkInput(card);
  if (checked !== undefined) throw new Error(`writeLessonCard: ${checked.kind}`);
  return writeCard(context, { ...card, lesson: true }, corrects, "system");
}

/** Runs inside the caller's write transaction. */
function writeCard(
  context: WriteContext,
  card: NewCard,
  corrects: Fact | null,
  supersedeActor: Actor,
): Remembered {
  const { database } = context;
  const nowMs = context.nowMs();
  const at = isoTime(nowMs);
  // One cleaned text for every check and every row: what the gate tested is
  // exactly what is stored and what can later reach the AI. Text hidden in
  // invisible characters (tag characters, variation selectors and other
  // format characters) or split by escape sequences never gets this far.
  const text = cardText(card.text);
  const quoteMatch: QuoteMatch =
    card.origin === "user_stated" && card.quote !== null
      ? matchQuote(
          card.quote,
          text,
          recentPromptTexts(database, isoTime(nowMs - QUOTE_WINDOW_MS), card.projectId),
          context.segmenter,
        )
      : "none";
  const decision = decideTrust({
    origin: card.origin,
    kind: card.kind,
    quoteMatch,
    instructionLike: isInstructionLike(text),
    corrects: corrects === null ? null : { kind: corrects.kind, approved: isApproved(corrects) },
    lesson: card.lesson === true,
    withoutKeyboard: isAddedFromPipe(card),
  });

  const episodeId = context.newId();
  // The quote and source are stored as every renderer shows them, without
  // control characters. node:sqlite in Node 22 also cuts a bound string at
  // its first NUL, so a raw one would be stored differently per Node.
  database.run(
    `INSERT INTO episodes (id, created_at, origin, actor, client, content, quote, source_ref)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      episodeId,
      at,
      card.origin,
      card.actor,
      clientOf(card.actor),
      text,
      card.quote === null ? null : stripControlCharacters(card.quote),
      card.sourceRef === null ? null : stripControlCharacters(card.sourceRef),
    ],
  );

  const factId = context.newId();
  // A correction that is current at once takes the original's pin in the
  // swap below; inserting it with that value already adds no version.
  const pinned = decision.status === "current" && corrects?.pinned === true;
  // A current card on the user's own word, as the gate decided (typed, or a
  // quote found in a recent prompt, with the text in it when that matters),
  // counts as confirmed now. A pending one, such as a rule the
  // user typed, is confirmed only when approved (lifecycle.ts).
  const confirmedByUser = decision.status === "current" && decision.trust >= TRUST_USER;
  database.run(
    `INSERT INTO facts (id, kind, text, status, label, origin, trust, confidence, first_seen_at,
       last_confirmed_at, pinned, scope, project_id, episode_id, corrects_id, corrects_version,
       created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      factId,
      card.kind,
      text,
      decision.status,
      decision.label,
      card.origin,
      decision.trust,
      decision.trust,
      at,
      confirmedByUser ? at : null,
      pinned ? 1 : 0,
      card.scope,
      card.projectId,
      episodeId,
      corrects?.id ?? null,
      corrects === null ? null : factVersion(database, corrects.id),
      at,
      at,
    ],
  );
  writeSearchRows(database, context.segmenter, factId, text);

  const created = readFact(database, factId);
  if (created === undefined) throw new Error("the new card was not written");
  insertOp(database, {
    id: context.newId(),
    at,
    actor: card.actor,
    type: "remember",
    factId,
    before: null,
    after: factSnapshot(created),
    undoes: null,
  });

  let supersededId: string | null = null;
  if (corrects !== null && decision.status === "current") {
    const swapped = swapInCorrection(database, {
      correctionId: factId,
      actor: supersedeActor,
      at,
      opId: context.newId(),
      opType: "supersede",
    });
    // The original was read as current in this same transaction.
    if (swapped.kind === "error") throw new Error(`swap failed: ${swapped.error.kind}`);
    supersededId = swapped.value.supersededId;
  }
  return {
    factId,
    episodeId,
    status: decision.status,
    label: decision.label,
    supersededId,
  };
}

function checkInput(input: CardSource & { readonly text: string }): RememberError | undefined {
  if (!hasVisibleText(cardText(input.text))) return { kind: "empty-text" };
  if (input.actor.startsWith("ai:") && aiActor(input.actor.slice("ai:".length)) === undefined) {
    return { kind: "invalid-actor" };
  }
  if (input.origin === "user_typed" && input.actor !== "user") {
    return { kind: "origin-not-allowed", origin: input.origin };
  }
  return undefined;
}

/**
 * The text a card and its episode keep: LF line ends, and on each line no
 * control characters or ANSI escapes (a tab becomes a space) and no invisible
 * characters (stripInvisibleCharacters), then no outer white space. Each line
 * is cleaned the way the renderers clean it, in the same order, so the text
 * the gate tests is the text the AI is later shown: an escape sequence cannot
 * split a word for the gate and vanish for the AI. The
 * strips go before the trim, so they cannot shield outer spaces from it.
 */
export function cardText(text: string): string {
  return text
    .replace(LINE_BREAK, "\n")
    .split("\n")
    .map((line) => stripInvisibleCharacters(stripControlCharacters(line)))
    .join("\n")
    .trim();
}

// U+2800 (braille pattern blank) is a symbol that draws nothing.
const VISIBLE_CHARACTER = /(?!\u2800)[\p{L}\p{N}\p{S}\p{P}]/u;

/**
 * True when cleaned card text has at least one letter, digit, symbol or
 * punctuation mark that draws something. Text without one would be a card
 * the user cannot see, so it is refused as `empty-text`.
 */
export function hasVisibleText(cleanedText: string): boolean {
  return VISIBLE_CHARACTER.test(cleanedText);
}

/**
 * The recent prompts typed in the card's own layer (`projectId` null: Me).
 * A prompt typed in another project never vouches for a quote here, so the
 * quote check cannot tell a session what was typed in another project.
 */
function recentPromptTexts(
  database: Database,
  since: IsoTime,
  projectId: string | null,
): readonly string[] {
  return database
    .all("SELECT text FROM recent_prompts WHERE at >= ? AND project_id IS ?", [since, projectId])
    .flatMap((row) => (typeof row.text === "string" ? [row.text] : []));
}

/** `lomet remember` with a person at the keyboard: not an AI client, not a pipe. */
function typedAtKeyboard(source: CardSource): boolean {
  return source.origin === "user_typed" && !isAddedFromPipe(source);
}

function clientOf(actor: Actor): string | null {
  return actor.startsWith("ai:") ? actor.slice("ai:".length) : null;
}
