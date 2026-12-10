// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Permanent delete (A14, docs/memory-design.md section 8), the one exception
// to "originals are never deleted".
//
// 1. `planDelete` lists every place that holds the card's text. The places
//    that always go with a card are in the plan at once. The optional ones
//    (a shared episode, each card in the supersede chain, the recent
//    prompts) are asked about one at a time: the caller asks `nextQuestion`,
//    adds the answer and plans again, until nothing is left to ask.
// 2. `issueDeleteCode` stores a 6-character code, valid for 10 minutes, with
//    the plan it was issued for (ids and answers, never content).
// 3. `confirmDelete` builds the plan again from the stored answers and,
//    when it is still the same plan, deletes it in one transaction. Then it
//    rewrites the markdown view and checkpoints the WAL. Until both are done
//    the delete is not finished, `purge_pending` in meta says which steps are
//    left, and `finishPendingPurge` (run again by `lomet doctor`) retries. A
//    view that is turned off counts as rewritten only when it has nothing to
//    clean (`offViewStepDone`). A file the user edited that still holds the
//    text keeps the view step left while a line recorded for it by HMAC is
//    still there, or while Lomet cannot check it, until the file is gone
//    (`EditedViewFile`, edited-files.ts): Lomet does not change the user's
//    edits, and after the commit it no longer knows the text to look for.

import { createHash } from "node:crypto";
import { err, ok, type Result } from "../core/result.js";
import type { CheckpointError, Database, TransactionError } from "../store/db.js";
import { deleteSearchRows } from "../search/fts.js";
import {
  asRecorded,
  editedFilesJson,
  hashesEqual,
  mergeChecks,
  mergeEditedFiles,
  parseEditedFiles,
  withoutTextSeen,
  type EditedFileCheck,
  type EditedViewFile,
} from "./edited-files.js";
import { newTypedCode, normalizedTypedCode } from "../core/typed-code.js";
import { factsCiting, insertOp, readFact } from "./fact-row.js";
import { attestedPathsAfter } from "./ops.js";
import { QUOTE_WINDOW_MS, type WriteContext } from "./remember.js";
import { quoteMatchesPrompt } from "./trust.js";
import { isoTime } from "./types.js";
import type { Fact, FactKind, FactStatus, IsoTime } from "./types.js";

export const DELETE_CODE_TTL_MS = 10 * 60 * 1000;
const DELETE_CODE_LENGTH = 6;

/** Wrong codes allowed for one issued code; the last one removes it (section 8.6). */
export const DELETE_CODE_MAX_WRONG = 5;
// The count lives in plan_json, so no migration is needed. A new code writes
// a plan without it, and the confirm deletes the row, so both clear it.
const WRONG_TRIES_FIELD = "wrongTries";

/** The meta key for a delete whose checkpoint or view rewrite is not done. */
const PURGE_PENDING_KEY = "purge_pending";

/** A write context with the random source for delete codes. */
export interface DeleteContext extends WriteContext {
  readonly randomBytes: (length: number) => Uint8Array;
}

/** A card as the delete screen shows it to the user (never to the AI). */
export interface PlanCard {
  readonly id: string;
  readonly kind: FactKind;
  readonly status: FactStatus;
  readonly text: string;
  readonly pinned: boolean;
}

export type OptionalPlace =
  /** The episode is cited by cards outside the plan; yes adds them all. */
  | {
      readonly kind: "shared-episode";
      readonly ref: string;
      readonly episodeId: string;
      readonly citedBy: readonly PlanCard[];
    }
  /** A predecessor or successor of a card in the plan; yes adds it. */
  | { readonly kind: "chain-card"; readonly ref: string; readonly card: PlanCard }
  /** Every row of recent_prompts; yes deletes them all. */
  | {
      readonly kind: "recent-prompts";
      readonly ref: typeof PROMPTS_REF;
      readonly count: number;
      /** Rows holding the text of a card or the quote of an episode in the plan. */
      readonly matching: number;
      /** When the newest row ages out (24 hours after it was recorded). */
      readonly lastAgesOutAt: IsoTime;
    };

const PROMPTS_REF = "prompts";

export interface AskedPlace {
  readonly place: OptionalPlace;
  /** Undefined until the user answers; an unanswered place counts as no. */
  readonly answer: boolean | undefined;
}

export interface DeletePlan {
  readonly rootId: string;
  /** The card asked for first, then the others in the order they joined. */
  readonly cards: readonly PlanCard[];
  /** Episodes that no card outside the plan cites; they are deleted. */
  readonly episodeIds: readonly string[];
  /** Shared episodes the user kept; they still hold their text. */
  readonly keptEpisodeIds: readonly string[];
  /** In the order of section 8.1: shared episodes, the chain, recent prompts. */
  readonly places: readonly AskedPlace[];
  readonly deletesRecentPrompts: boolean;
}

/** Answers by place reference (`OptionalPlace.ref`). */
export type DeleteAnswers = ReadonlyMap<string, boolean>;

/** The plan for deleting `rootId` with these answers, or undefined when there is no such card. */
export function planDelete(
  database: Database,
  rootId: string,
  answers: DeleteAnswers = new Map(),
): DeletePlan | undefined {
  const root = readFact(database, rootId);
  if (root === undefined) return undefined;
  const inPlan = new Map<string, Fact>([[root.id, root]]);
  const discovered = new Map<string, Discovered>();
  // Each yes can bring in cards with places of their own, so walk until the
  // plan stops growing.
  let grew = true;
  while (grew) {
    grew = false;
    for (const card of [...inPlan.values()]) {
      // Not a question: a markdown edit of the card that never took effect
      // goes with it, so a later yes cannot bring its text back (section 8.1).
      for (const linked of unappliedMarkdownEdits(database, card.id)) {
        if (inPlan.has(linked.id)) continue;
        inPlan.set(linked.id, linked);
        grew = true;
      }
      const outside = factsCiting(database, card.episodeId).filter((fact) => !inPlan.has(fact.id));
      if (outside.length > 0) {
        const ref = `episode:${card.episodeId}`;
        if (!discovered.has(ref)) {
          discovered.set(ref, {
            kind: "shared-episode",
            episodeId: card.episodeId,
            citedBy: outside,
          });
        }
        if (answers.get(ref) === true) {
          for (const fact of outside) inPlan.set(fact.id, fact);
          grew = true;
        }
      }
      for (const neighbour of chainNeighbours(database, card)) {
        if (inPlan.has(neighbour.id)) continue;
        const ref = `card:${neighbour.id}`;
        if (!discovered.has(ref)) discovered.set(ref, { kind: "chain-card", card: neighbour });
        if (answers.get(ref) === true) {
          inPlan.set(neighbour.id, neighbour);
          grew = true;
        }
      }
    }
  }

  const cards = [...inPlan.values()];
  const citedOutside = (episodeId: string): readonly Fact[] =>
    factsCiting(database, episodeId).filter((fact) => !inPlan.has(fact.id));
  const allEpisodeIds = [...new Set(cards.map((card) => card.episodeId))];
  const keptEpisodeIds = allEpisodeIds.filter((episodeId) => citedOutside(episodeId).length > 0);
  const episodeIds = allEpisodeIds.filter((episodeId) => !keptEpisodeIds.includes(episodeId));

  const places: AskedPlace[] = [];
  for (const [ref, found] of discovered) {
    const answer = answers.get(ref);
    if (found.kind === "shared-episode") {
      const outside = citedOutside(found.episodeId);
      // A place that a later yes made moot is no longer a question, unless
      // it was answered yes itself: then it stays, as the record of that yes.
      if (outside.length === 0 && answer !== true) continue;
      places.push({
        place: {
          kind: "shared-episode",
          ref,
          episodeId: found.episodeId,
          citedBy: (outside.length > 0 ? outside : found.citedBy).map(planCard),
        },
        answer,
      });
    } else {
      if (inPlan.has(found.card.id) && answer !== true) continue;
      places.push({ place: { kind: "chain-card", ref, card: planCard(found.card) }, answer });
    }
  }
  places.sort((left, right) => PLACE_ORDER[left.place.kind] - PLACE_ORDER[right.place.kind]);

  const prompts = recentPromptsPlace(database, cards, allEpisodeIds);
  if (prompts !== undefined) places.push({ place: prompts, answer: answers.get(PROMPTS_REF) });
  return {
    rootId,
    cards: cards.map(planCard),
    episodeIds,
    keptEpisodeIds,
    places,
    deletesRecentPrompts: prompts !== undefined && answers.get(PROMPTS_REF) === true,
  };
}

/** The next optional place to ask about, in order, or undefined when all are answered. */
export function nextQuestion(plan: DeletePlan): OptionalPlace | undefined {
  return plan.places.find((asked) => asked.answer === undefined)?.place;
}

export interface IssuedCode {
  readonly code: string;
  readonly expiresAt: IsoTime;
  /** The final plan: every optional place answered, unanswered ones as no. */
  readonly plan: DeletePlan;
}

export type IssueError =
  { readonly kind: "not-found" } | { readonly kind: "store"; readonly error: TransactionError };

/**
 * Issues the confirm code for deleting `rootId` with these answers. A new
 * code replaces an earlier one for the same card.
 */
export function issueDeleteCode(
  context: DeleteContext,
  rootId: string,
  answers: DeleteAnswers,
): Result<IssuedCode, IssueError> {
  const { database } = context;
  const written = database.writeTransaction((): Result<IssuedCode, IssueError> => {
    const asked = planDelete(database, rootId, answers);
    if (asked === undefined) return err({ kind: "not-found" });
    const finalAnswers = new Map(
      asked.places.map(({ place, answer }) => [place.ref, answer ?? false]),
    );
    // Prompts arrive all the time while Claude Code runs. With an answer
    // always stored, one recorded after the code was issued never refuses
    // the confirm: it is kept when the answer is no (section 8.2).
    if (!finalAnswers.has(PROMPTS_REF)) finalAnswers.set(PROMPTS_REF, false);
    const plan = planDelete(database, rootId, finalAnswers);
    if (plan === undefined) throw new Error("the card went away inside one transaction");
    const code = newTypedCode(context.randomBytes, DELETE_CODE_LENGTH);
    const expiresAt = isoTime(context.nowMs() + DELETE_CODE_TTL_MS);
    database.run(
      `INSERT OR REPLACE INTO delete_codes (fact_id, code_hash, expires_at, plan_json)
       VALUES (?, ?, ?, ?)`,
      [rootId, codeHash(code), expiresAt, storedPlanJson(database, plan, finalAnswers)],
    );
    return ok({ code, expiresAt, plan });
  });
  if (written.kind === "error") return err({ kind: "store", error: written.error });
  return written.value;
}

/**
 * A view rewrite's error when the view is turned off, so Lomet did not
 * rewrite it. A class, so `finishSteps` can tell it apart from any other
 * error a rewrite returns (the error of `ViewRewrite` is unknown).
 */
export class ViewOff {
  readonly kind = "view-off";
  /** Anything is in the view folder on disk, such as pages written while it was on. */
  readonly filesOnDisk: boolean;
  /**
   * Files under the view folder or an earlier view.path that this run
   * found may still hold deleted text; a page as Lomet wrote it is marked
   * `page`. They are searched while the delete still knows its text,
   * since a later run does not. The files an earlier run recorded are not
   * read while the view is off, so they are not here.
   */
  readonly edited: readonly EditedFileCheck[];

  constructor(filesOnDisk: boolean, edited: readonly EditedFileCheck[] = []) {
    this.filesOnDisk = filesOnDisk;
    this.edited = edited;
  }
}

export type { EditedFileCheck, EditedViewFile } from "./edited-files.js";

/**
 * A view rewrite's error when the view is on but not clean: a page Lomet
 * could not write, read or record (`writeFailed`), or files the user edited
 * that still hold deleted text or that Lomet cannot check (`edited`), or
 * both.
 */
export class ViewNotClean {
  readonly kind = "view-not-clean";
  readonly writeFailed: boolean;
  readonly edited: readonly EditedFileCheck[];

  constructor(writeFailed: boolean, edited: readonly EditedFileCheck[]) {
    this.writeFailed = writeFailed;
    this.edited = edited;
  }
}

/**
 * Rewrites the markdown view after a delete. `edited` are the files an
 * earlier run found still holding deleted text; the rewrite checks them again
 * and returns `err(new ViewNotClean(...))` for those that may still hold it.
 * A view that is turned off is not rewritten and returns
 * `err(new ViewOff(...))`, never ok: whether the step is then done is
 * decided here (`offViewStepDone`), not by the caller.
 */
export type ViewRewrite = (edited: readonly EditedViewFile[]) => Result<void, unknown>;

export type ConfirmError =
  /** No code was issued for this card, or the card is gone. */
  | { readonly kind: "no-code" }
  | { readonly kind: "code-mismatch" }
  /**
   * A wrong code that used up the last try (section 8.6): the pending code
   * is removed, and only a newly issued code can confirm the delete.
   */
  | { readonly kind: "code-locked" }
  | { readonly kind: "code-expired" }
  /** The places changed since the code was issued; nothing was deleted. */
  | { readonly kind: "plan-changed" }
  | { readonly kind: "store"; readonly error: TransactionError };

export interface Deleted {
  readonly cardIds: readonly string[];
  readonly episodeIds: readonly string[];
  readonly keptEpisodeIds: readonly string[];
  readonly recentPromptsDeleted: number;
  /** Recent prompts left in place (answer no); they may hold the text until they age out. */
  readonly recentPromptsKept: number;
  /** One tombstone op per card. */
  readonly tombstoneOpIds: readonly string[];
  /** Only `finished` means the text is gone from disk; anything else is reported as not finished. */
  readonly finish: FinishOutcome;
}

/**
 * Whether `code` is the pending delete code of `rootId` and has not expired.
 * Reads only and counts nothing: the CLI asks this before it shows the
 * second, fresh code (section 8.6), so a wrong or old delete code is not
 * followed by that prompt. confirmDelete checks the code again in its
 * transaction and counts a wrong one.
 */
export function deleteCodeMatches(context: WriteContext, rootId: string, code: string): boolean {
  const row = context.database.get(
    "SELECT code_hash, expires_at FROM delete_codes WHERE fact_id = ?",
    [rootId],
  );
  return (
    row !== undefined &&
    typeof row.code_hash === "string" &&
    hashesEqual(codeHash(code), row.code_hash) &&
    typeof row.expires_at === "string" &&
    context.nowMs() <= Date.parse(row.expires_at)
  );
}

export function confirmDelete(
  context: WriteContext,
  rootId: string,
  code: string,
  rewriteView: ViewRewrite,
): Result<Deleted, ConfirmError> {
  const { database } = context;
  const written = database.writeTransaction((): Result<Purged, ConfirmError> => {
    const row = database.get(
      "SELECT code_hash, expires_at, plan_json FROM delete_codes WHERE fact_id = ?",
      [rootId],
    );
    if (row === undefined) return err({ kind: "no-code" });
    if (typeof row.code_hash !== "string" || !hashesEqual(codeHash(code), row.code_hash)) {
      // Returning an error does not roll back: writeTransaction commits
      // whatever work returns, so the count of wrong tries is kept.
      return err(recordWrongCode(database, rootId, row.plan_json));
    }
    const nowMs = context.nowMs();
    if (typeof row.expires_at !== "string" || nowMs > Date.parse(row.expires_at)) {
      return err({ kind: "code-expired" });
    }
    const stored = parseStoredPlan(row.plan_json);
    if (stored === undefined) return err({ kind: "plan-changed" });
    const plan = planDelete(database, rootId, stored.answers);
    if (plan === undefined || !samePlan(database, plan, stored))
      return err({ kind: "plan-changed" });
    return ok(purge(context, plan, isoTime(nowMs)));
  });
  if (written.kind === "error") return err({ kind: "store", error: written.error });
  if (written.value.kind === "error") return written.value;
  const { deleted, at, earlierViewStepLeft } = written.value.value;
  const finish = finishSteps(
    database,
    rewriteView,
    { at, ops: deleted.tombstoneOpIds, viewStepOwn: !earlierViewStepLeft },
    context.nowMs(),
  );
  // finishSteps never says nothing-pending to a delete's own finisher.
  return ok({
    ...deleted,
    finish:
      finish.kind === "nothing-pending"
        ? { kind: "finished", tombstoneOpIds: deleted.tombstoneOpIds }
        : finish,
  });
}

/**
 * Counts a wrong code inside the confirm's transaction. The try that reaches
 * the limit deletes the pending code. So does any wrong try on a row whose
 * plan cannot be read: such a code can never confirm, and without a plan
 * there is nowhere to keep the count.
 */
function recordWrongCode(database: Database, rootId: string, planJson: unknown): ConfirmError {
  const plan = typeof planJson === "string" ? parseJson(planJson) : undefined;
  if (typeof plan !== "object" || plan === null || Array.isArray(plan)) {
    database.run("DELETE FROM delete_codes WHERE fact_id = ?", [rootId]);
    return { kind: "code-locked" };
  }
  const earlier: unknown = Reflect.get(plan, WRONG_TRIES_FIELD);
  const wrongTries =
    (typeof earlier === "number" && Number.isSafeInteger(earlier) && earlier > 0 ? earlier : 0) + 1;
  if (wrongTries >= DELETE_CODE_MAX_WRONG) {
    database.run("DELETE FROM delete_codes WHERE fact_id = ?", [rootId]);
    return { kind: "code-locked" };
  }
  database.run("UPDATE delete_codes SET plan_json = ? WHERE fact_id = ?", [
    JSON.stringify({ ...plan, [WRONG_TRIES_FIELD]: wrongTries }),
    rootId,
  ]);
  return { kind: "code-mismatch" };
}

export type PurgeStepFailure =
  | { readonly step: "view"; readonly cause: unknown }
  /**
   * The view is turned off, and old pages may still hold the text: Lomet
   * does not clean an off view, so it must be turned on again first.
   */
  | { readonly step: "view-off" }
  /** Files the user edited still hold the text; they are in the outcome's `edited`. */
  | { readonly step: "view-edited" }
  | { readonly step: "checkpoint"; readonly cause: CheckpointError }
  /** The steps ran, but recording what is left failed; doctor will run them again. */
  | { readonly step: "record"; readonly cause: TransactionError }
  /**
   * This run's own steps are done, but another delete or finisher changed
   * the record while they ran, and the record still has steps left. Doctor
   * runs them.
   */
  | { readonly step: "concurrent" };

export type FinishOutcome =
  | { readonly kind: "nothing-pending" }
  | { readonly kind: "finished"; readonly tombstoneOpIds: readonly string[] }
  | {
      readonly kind: "not-finished";
      readonly checkpointLeft: boolean;
      readonly viewLeft: boolean;
      readonly failures: readonly PurgeStepFailure[];
      /** Files the user edited that may still hold deleted text, as this run found them. */
      readonly edited: readonly EditedFileCheck[];
    };

/**
 * Runs the steps a committed delete still needs: the view rewrite, then the
 * WAL checkpoint (which runs even when the rewrite failed). `lomet doctor`
 * calls it. Never call it inside a write transaction.
 *
 * A view step found here was left by an earlier run, so with the view off it
 * stays left (`offViewStepDone`).
 */
export function finishPendingPurge(
  database: Database,
  rewriteView: ViewRewrite,
  nowMs: number,
): FinishOutcome {
  return finishSteps(database, rewriteView, undefined, nowMs);
}

export type ConfirmCheckedError =
  /** No delete waits on this file: it is not in `purge_pending`'s edited list. */
  | { readonly kind: "not-waiting" }
  /**
   * The file's entry, or the record's list of deleted cards, is not the one
   * the user checked and was asked about: another delete joined its record
   * while the prompt waited, so the file may now hold a text Lomet can
   * check, or one the user was not told about. Nothing was written.
   */
  | { readonly kind: "changed" }
  /** Checked again under the write lock, the file holds the text now. Nothing was written. */
  | { readonly kind: "still-has-text" }
  /** Checked again under the write lock, the file is clean or gone now. Nothing was written. */
  | { readonly kind: "now-clean" }
  | { readonly kind: "store"; readonly error: TransactionError };

/** What the CLI read, checked and showed the user before the prompt. */
export interface CheckedFile {
  /** The file's entry in the record's edited list. */
  readonly file: EditedViewFile;
  /** The record's tombstone op ids, one per deleted card that waits. */
  readonly ops: readonly string[];
}

/** One recorded file as the next finish step would find it (markdown-view.ts's checkRecordedFile). */
export type RecordedFileCheck = (file: EditedViewFile) => "text" | "unknown" | "clean";

export interface ConfirmedChecked {
  /** The `attest` op. */
  readonly opId: string;
  /** The finish steps run right after, as `lomet doctor` runs them. */
  readonly finish: FinishOutcome;
  /**
   * A checkpoint left now may still have deleted text to scrub, not only the
   * confirmed file's HMACs: the record had its checkpoint step left before
   * the confirm, or another delete joined it after the confirm committed.
   */
  readonly logMayHoldText: boolean;
}

/**
 * The user, at a terminal, confirmed that a file a delete waits on no longer
 * holds the deleted text (`lomet delete --finish --confirm-checked`,
 * docs/memory-design.md section 8.4). The CLI asks for the confirmation; this is
 * never reachable over MCP or from a hook.
 *
 * `checked` is the entry and the record's op list as the CLI read, checked
 * and showed them. In one write transaction this reads the record again and
 * goes on only while that entry is still there exactly as it was and no
 * other deleted card joined the record (an unverifiable entry stays the
 * same bytes when the joining delete recorded the file with no HMACs).
 * Under the same write lock the file is checked again with `checkNow`, as
 * before the prompt: text found, or the file clean or gone, refuses.
 * Only then does it drop that entry (its `path` is a data-dir POSIX path)
 * from the edited files, and write an `attest` op whose after_json holds
 * that path and nothing else: no text, no HMAC, no file content. The record
 * is written with the checkpoint step left, so the finish steps checkpoint
 * the WAL and the record's earlier images, which held the file's HMACs, are
 * scrubbed (as for the last file, in finishSteps). Then the finish steps
 * run: the delete is finished only when nothing else is left, and other
 * files stay listed.
 */
export function confirmCheckedFile(
  context: WriteContext,
  checked: CheckedFile,
  checkNow: RecordedFileCheck,
  rewriteView: ViewRewrite,
): Result<ConfirmedChecked, ConfirmCheckedError> {
  const { database } = context;
  const filePath = checked.file.path;
  // Compared without the "text" cache value: a doctor run while the
  // prompt waits may set or drop it, which does not change what the entry
  // holds. The check under the lock below still uses it.
  const entryJson = (file: EditedViewFile): string =>
    JSON.stringify(editedFilesJson([withoutTextSeen(file)]));
  const checkedJson = entryJson(checked.file);
  const checkedOps = JSON.stringify(checked.ops);
  const written = database.writeTransaction((): Result<Confirmed, ConfirmCheckedError> => {
    const stored = readStored(database);
    const current = stored?.edited.find((file) => file.path === filePath);
    if (stored === undefined || current === undefined) return err({ kind: "not-waiting" });
    if (entryJson(current) !== checkedJson || JSON.stringify(stored.ops) !== checkedOps) {
      return err({ kind: "changed" });
    }
    // The file may have changed while the prompt waited. The check reads
    // only the file and the key (safe-fs, data-fs), with the key as it is.
    switch (checkNow(current)) {
      case "text":
        return err({ kind: "still-has-text" });
      case "clean":
        return err({ kind: "now-clean" });
      case "unknown":
        break;
    }
    const opId = context.newId();
    insertOp(database, {
      id: opId,
      at: isoTime(context.nowMs()),
      actor: "user",
      type: "attest",
      factId: null,
      before: null,
      after: JSON.stringify({ path: filePath }),
      undoes: null,
    });
    writeRecord(database, {
      at: stored.at,
      ops: stored.ops,
      checkpoint: true,
      view: stored.view,
      edited: stored.edited.filter((file) => file.path !== filePath),
      searches: stored.searches,
    });
    return ok({ opId, checkpointWasLeft: stored.checkpoint, ops: stored.ops });
  });
  if (written.kind === "error") return err({ kind: "store", error: written.error });
  if (written.value.kind === "error") return written.value;
  const { opId, checkpointWasLeft, ops } = written.value.value;
  const finish = finishPendingPurge(database, rewriteView, context.nowMs());
  const seen = new Set(ops);
  const joined = readPendingPurge(database)?.ops.some((op) => !seen.has(op)) === true;
  return ok({ opId, finish, logMayHoldText: checkpointWasLeft || joined });
}

/** What the confirm's transaction wrote, and the record it found. */
interface Confirmed {
  readonly opId: string;
  readonly checkpointWasLeft: boolean;
  readonly ops: readonly string[];
}

/**
 * How long a committed delete's own search of the view counts as still to
 * come. Its finisher runs right after the commit and takes seconds; a
 * marker older than this was left by a process that stopped, and is handled
 * as before markers (doctor runs the view step without the texts).
 */
export const OWN_SEARCH_WINDOW_MS = 10 * 60 * 1000;

/** The delete whose confirm runs the steps right after its commit. */
interface OwnDelete {
  readonly at: IsoTime;
  readonly ops: readonly string[];
  /** No earlier delete had left its view step: the view step is this delete's own. */
  readonly viewStepOwn: boolean;
}

/**
 * The view rewrite and the checkpoint run outside any transaction (the
 * checkpoint cannot run inside one, and the rewrite has transactions of its
 * own), so another process can change the record between the read here and
 * the write after the steps. The write therefore reads the record again
 * inside its BEGIN IMMEDIATE transaction:
 * - unchanged: what this run left replaces it;
 * - changed (a delete committed, or another finisher wrote): what this run
 *   left joins what is there now, so neither loses a step or a file, and
 *   the outcome is not finished while anything is left.
 * A delete's own finisher (`own`) always runs its view step, even when the
 * record is already gone: another finisher only searched for the texts it
 * knew, never for this delete's. Each delete leaves a marker in `searches`
 * that only its own finisher removes; while another delete's marker is
 * fresh, a finisher keeps the view step and is not finished (`concurrent`).
 *
 * A file the user confirmed (confirmCheckedFile) after this run read the
 * record is not joined back from this run's copy,
 * so it does not wait again while `lomet changes` says it was confirmed.
 * That holds only for a finisher with no delete of its own (doctor's): it
 * re-checks recorded entries and searches for no new text, so its copy of
 * the file is the one the user confirmed, or an older one. A file this run
 * found holding the text stays, and so does the file in what is there now,
 * which a later delete may have recorded again.
 */
function finishSteps(
  database: Database,
  rewriteView: ViewRewrite,
  own: OwnDelete | undefined,
  nowMs: number,
): FinishOutcome {
  const { raw, opsMark } = readPendingWithOpsMark(database);
  let pending: ParsedPending;
  if (raw !== undefined) pending = parsePendingPurge(raw);
  else if (own !== undefined) {
    // Another finisher removed the record this delete wrote. It ran the
    // checkpoint after this commit, but searched only for its own texts.
    pending = {
      at: own.at,
      ops: own.ops,
      checkpoint: false,
      view: true,
      edited: [],
      legacyHashes: false,
      searches: [],
    };
  } else return { kind: "nothing-pending" };
  const failures: PurgeStepFailure[] = [];
  // A delete's own finisher always searches for its texts, even when another
  // finisher already did the view step without them.
  let viewLeft = pending.view || own !== undefined;
  // As recorded unless the rewrite checked them again.
  let edited: readonly EditedFileCheck[] = pending.edited.map(asRecorded);
  if (viewLeft) {
    const rewritten = rewriteView(pending.edited);
    if (rewritten.kind === "ok") {
      viewLeft = false;
      edited = [];
    } else if (rewritten.error instanceof ViewNotClean) {
      const { writeFailed } = rewritten.error;
      edited = rewritten.error.edited;
      if (writeFailed) failures.push({ step: "view", cause: rewritten.error });
      if (edited.length > 0) failures.push({ step: "view-edited" });
      // Neither: nothing is left after all.
      if (!writeFailed && edited.length === 0) viewLeft = false;
    } else if (!(rewritten.error instanceof ViewOff)) {
      failures.push({ step: "view", cause: rewritten.error });
    } else if (offViewStepDone(database, own?.viewStepOwn === true, rewritten.error)) {
      // Nothing is in the view folder, so no edited file is either.
      viewLeft = false;
      edited = [];
    } else {
      edited = mergeChecks(edited, rewritten.error.edited);
      failures.push({ step: "view-off" });
    }
  }
  let checkpointLeft = pending.checkpoint;
  if (checkpointLeft) {
    const checkpointed = database.checkpointTruncate();
    if (checkpointed.kind === "ok") checkpointLeft = false;
    else failures.push({ step: "checkpoint", cause: checkpointed.error });
  }
  // Removing the key after the checkpoint leaves one WAL frame of the meta
  // table, which holds ids and flags only, never deleted text. Edited file
  // fingerprints are handled below.
  const left: PendingPurge | undefined =
    !viewLeft && !checkpointLeft
      ? undefined
      : {
          at: pending.at,
          ops: pending.ops,
          checkpoint: checkpointLeft,
          view: viewLeft,
          edited: viewLeft ? edited.map((check) => check.file) : [],
        };
  const ownSearch = own?.ops[0];
  // The view step is left only for files this run found, not for a failed
  // write or an off view.
  const viewLeftForFiles =
    viewLeft && !failures.some((failure) => failure.step === "view" || failure.step === "view-off");
  const recorded = database.writeTransaction((): Recorded => {
    const current = pendingValue(database);
    const unchanged = current === raw;
    const theirs = unchanged || current === undefined ? undefined : parsePendingPurge(current);
    const before = unchanged ? pending : theirs;
    // A confirm changes the record, so an unchanged one had none since the read.
    const ours =
      unchanged || own !== undefined
        ? left
        : withoutConfirmedSince(
            left,
            edited,
            attestedPathsAfter(database, opsMark),
            viewLeftForFiles,
          );
    // Changed and nothing of this run's left: what is there now stays.
    const base =
      unchanged || theirs === undefined
        ? ours
        : ours === undefined
          ? theirs
          : joinedPending(theirs, ours);
    // Every other delete's own search still to come keeps the view step.
    const searches = (before?.searches ?? []).filter(
      (search) => search.id !== ownSearch && nowMs - Date.parse(search.at) < OWN_SEARCH_WINDOW_MS,
    );
    // A marker keeps the record, not the view flag: once its own finisher
    // removes it, nothing this run did not leave stays behind.
    const after: StoredPending | undefined =
      searches.length > 0
        ? {
            ...(base ?? {
              at: pending.at,
              ops: pending.ops,
              checkpoint: false,
              view: false,
              edited: [],
            }),
            searches,
          }
        : base === undefined || (!base.view && !base.checkpoint)
          ? undefined
          : { ...base, searches: [] };
    const wrote = !(current === undefined && after === undefined) && storedJson(after) !== current;
    if (wrote) writeRecord(database, after);
    return { before, after, wrote, ours };
  });
  if (recorded.kind === "error") {
    failures.push({ step: "record", cause: recorded.error });
    return { kind: "not-finished", checkpointLeft, viewLeft, failures, edited };
  }
  const { before, after, wrote, ours } = recorded.value;
  if (ours !== left) {
    // Files the user confirmed meanwhile are not this run's to report.
    const kept = new Set(ours?.edited.map((file) => file.path));
    edited = edited.filter((check) => kept.has(check.file.path));
    viewLeft = ours?.view === true;
    if (edited.length === 0) {
      const at = failures.findIndex((failure) => failure.step === "view-edited");
      if (at !== -1) failures.splice(at, 1);
    }
  }
  // Steps are left, but not this run's: another delete's, or ones another
  // finisher recorded.
  if (after !== undefined && ours === undefined) failures.push({ step: "concurrent" });
  const droppedLast =
    before !== undefined && before.edited.length > 0 && (after?.edited.length ?? 0) === 0;
  // A legacy hash is gone from the record once it is written again.
  const droppedLegacyHash = wrote && before?.legacyHashes === true;
  if (droppedLast || droppedLegacyHash) {
    // The record held file paths and HMACs, or a legacy hash. Older page
    // images of it stay in the WAL, and in brain.db, until a checkpoint
    // after this write.
    const scrubbed = database.checkpointTruncate();
    if (scrubbed.kind === "error") {
      failures.push({ step: "checkpoint", cause: scrubbed.error });
      checkpointLeft = true;
      const kept = database.writeTransaction(() => {
        const stored = readStored(database);
        writeRecord(database, {
          ...(stored ?? {
            at: pending.at,
            ops: pending.ops,
            view: false,
            edited: [],
            searches: [],
          }),
          checkpoint: true,
        });
      });
      if (kept.kind === "error") failures.push({ step: "record", cause: kept.error });
    }
  }
  if (failures.length === 0) return { kind: "finished", tombstoneOpIds: pending.ops };
  return { kind: "not-finished", checkpointLeft, viewLeft, failures, edited };
}

/** What the finisher's write saw and left, inside its transaction. */
interface Recorded {
  /** The record in the store when the finisher's write began. */
  readonly before: ParsedPending | undefined;
  readonly after: StoredPending | undefined;
  /** The finisher wrote or removed the record. */
  readonly wrote: boolean;
  /** What this run left, as it joined it; `left` itself unless files were confirmed meanwhile. */
  readonly ours: PendingPurge | undefined;
}

/**
 * The pending record and the last ops rowid, read in one statement, so one
 * snapshot: an attest op above the mark committed after the record was read.
 */
function readPendingWithOpsMark(database: Database): {
  readonly raw: string | undefined;
  readonly opsMark: number;
} {
  const row = database.get(
    `SELECT (SELECT value FROM meta WHERE key = ?) AS value,
            (SELECT coalesce(max(rowid), 0) FROM ops) AS mark`,
    [PURGE_PENDING_KEY],
  );
  const value = row?.value;
  return {
    raw: value === undefined || value === null ? undefined : String(value),
    opsMark: Number(row?.mark ?? 0),
  };
}

/**
 * What this run left, without the files in `confirmed` that it did not find
 * holding the text. With no file left and the view step left only for
 * files, the view step is done too.
 */
function withoutConfirmedSince(
  left: PendingPurge | undefined,
  checks: readonly EditedFileCheck[],
  confirmed: ReadonlySet<string>,
  viewLeftForFiles: boolean,
): PendingPurge | undefined {
  if (left === undefined || confirmed.size === 0) return left;
  const foundText = new Set(
    checks.filter((check) => check.found === "text").map((check) => check.file.path),
  );
  const kept = left.edited.filter((file) => foundText.has(file.path) || !confirmed.has(file.path));
  if (kept.length === left.edited.length) return left;
  const view = kept.length > 0 || !viewLeftForFiles;
  if (!view && !left.checkpoint) return undefined;
  return { ...left, view, edited: view ? kept : [] };
}

function storedJson(pending: StoredPending | undefined): string | undefined {
  return pending === undefined ? undefined : pendingJson(pending);
}

/** Every step and file either record has left, so neither loses one. */
function joinedPending(theirs: PendingPurge, ours: PendingPurge): PendingPurge {
  const view = theirs.view || ours.view;
  return {
    at: theirs.at === "" ? ours.at : theirs.at,
    ops: [...new Set([...theirs.ops, ...ours.ops])],
    checkpoint: theirs.checkpoint || ours.checkpoint,
    view,
    edited: view ? mergeEditedFiles(theirs.edited, ours.edited) : [],
  };
}

/** Writes the pending record, or removes it when undefined. Inside a write transaction. */
function writeRecord(database: Database, pending: StoredPending | undefined): void {
  if (pending === undefined) {
    database.run("DELETE FROM meta WHERE key = ?", [PURGE_PENDING_KEY]);
  } else {
    database.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", [
      PURGE_PENDING_KEY,
      pendingJson(pending),
    ]);
  }
}

/**
 * Whether the view step of a delete counts as done while the view is turned
 * off (section 8.4). Lomet does not rewrite or clean an off view, so the
 * step is done only when there is nothing to clean:
 * - the step is the delete's own, not one an earlier rewrite failed to do;
 * - the view never recorded a page (no `export_files` row; rows are never
 *   removed, so this also covers a folder the view was moved away from);
 * - nothing is in the view folder on disk (a page written whose hash
 *   could not be recorded, or files the user put in mine/);
 * - and the search found no file that may hold the text (`off.edited`).
 * Otherwise old pages may still hold deleted text, and the delete stays not
 * finished until the view is on again and `lomet doctor` rewrites it. Used
 * by the confirm and by doctor, whose steps are never its own.
 */
function offViewStepDone(database: Database, ownViewStep: boolean, off: ViewOff): boolean {
  if (!ownViewStep || off.filesOnDisk || off.edited.length > 0) return false;
  return database.get("SELECT 1 AS found FROM export_files LIMIT 1") === undefined;
}

/** A delete that committed but is not finished on disk (section 8.4). */
export interface PendingPurge {
  readonly at: IsoTime;
  readonly ops: readonly string[];
  readonly checkpoint: boolean;
  readonly view: boolean;
  /** Only while `view` is left; stored only when not empty. */
  readonly edited: readonly EditedViewFile[];
}

/**
 * A committed delete whose own finisher has not yet searched the view for
 * its texts: `id` is its first tombstone op, `at` the time of its purge.
 */
interface OwnSearch {
  readonly id: string;
  readonly at: IsoTime;
}

/** The record as stored: the public fields and the own-search markers. */
interface StoredPending extends PendingPurge {
  /** Stored only when not empty. */
  readonly searches: readonly OwnSearch[];
}

/** A record as read, with whether it still held a legacy SHA-256 of a file. */
interface ParsedPending extends StoredPending {
  readonly legacyHashes: boolean;
}

export function readPendingPurge(database: Database): PendingPurge | undefined {
  const stored = readStored(database);
  if (stored === undefined) return undefined;
  const { at, ops, checkpoint, view, edited } = stored;
  return { at, ops, checkpoint, view, edited };
}

function readStored(database: Database): ParsedPending | undefined {
  const raw = pendingValue(database);
  return raw === undefined ? undefined : parsePendingPurge(raw);
}

function pendingValue(database: Database): string | undefined {
  const value = database.get("SELECT value FROM meta WHERE key = ?", [PURGE_PENDING_KEY])?.value;
  return value === undefined ? undefined : String(value);
}

/**
 * Both steps act on everything (the whole view, the whole WAL), so a value
 * Lomet cannot read is taken as both steps left: running them covers every
 * delete it was about. Only its op ids are lost. Throwing instead would
 * stop every later delete from committing.
 */
function parsePendingPurge(raw: string): ParsedPending {
  const parsed = parseJson(raw);
  if (typeof parsed === "object" && parsed !== null) {
    const at: unknown = Reflect.get(parsed, "at");
    const ops: unknown = Reflect.get(parsed, "ops");
    const checkpoint: unknown = Reflect.get(parsed, "checkpoint");
    const view: unknown = Reflect.get(parsed, "view");
    if (
      typeof at === "string" &&
      isStringArray(ops) &&
      typeof checkpoint === "boolean" &&
      typeof view === "boolean"
    ) {
      // A malformed list loses only the files: the view step still runs,
      // but doctor can no longer tell that they hold the text.
      const files = view ? parseEditedFiles(Reflect.get(parsed, "edited")) : undefined;
      return {
        at,
        ops,
        checkpoint,
        view,
        edited: files?.files ?? [],
        legacyHashes: files?.legacyHashes ?? false,
        searches: parseSearches(Reflect.get(parsed, "searches")),
      };
    }
  }
  return {
    at: "",
    ops: [],
    checkpoint: true,
    view: true,
    edited: [],
    legacyHashes: false,
    searches: [],
  };
}

/** The own-search markers; a malformed entry is left out. */
function parseSearches(value: unknown): readonly OwnSearch[] {
  if (!Array.isArray(value)) return [];
  const searches: OwnSearch[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const id: unknown = Reflect.get(item, "id");
    const at: unknown = Reflect.get(item, "at");
    if (typeof id === "string" && typeof at === "string" && !Number.isNaN(Date.parse(at))) {
      searches.push({ id, at: isoTime(Date.parse(at)) });
    }
  }
  return searches;
}

/** The parsed value, or undefined when the text is not JSON (a corrupt row). */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

type Discovered =
  | {
      readonly kind: "shared-episode";
      readonly episodeId: string;
      readonly citedBy: readonly Fact[];
    }
  | { readonly kind: "chain-card"; readonly card: Fact };

const PLACE_ORDER: Readonly<Record<OptionalPlace["kind"], number>> = {
  "shared-episode": 0,
  "chain-card": 1,
  "recent-prompts": 2,
};

function planCard(fact: Fact): PlanCard {
  return {
    id: fact.id,
    kind: fact.kind,
    status: fact.status,
    text: fact.text,
    pinned: fact.pinned,
  };
}

/**
 * Statuses of a markdown edit that never took effect: waiting for an answer,
 * turned down, or archived unanswered. An undo can make a turned-down or
 * archived one pending again, so each of them could still be approved.
 */
const UNAPPLIED_EDIT_STATUSES: readonly FactStatus[] = [
  "pending",
  "unclear",
  "rejected",
  "archived",
];

/**
 * The user's markdown edits of this card (the view sync links each to it
 * with an `about` edge) that never took effect, by id. They hold the user's
 * rewrite
 * of the card's text. An approved one is a card of its own, so it is asked
 * about as part of the chain instead (chainNeighbours).
 */
function unappliedMarkdownEdits(database: Database, factId: string): readonly Fact[] {
  const placeholders = UNAPPLIED_EDIT_STATUSES.map(() => "?").join(", ");
  return database
    .all(
      `SELECT f.id FROM edges e JOIN facts f ON f.id = e.from_id
       WHERE e.to_id = ? AND e.type = 'about' AND f.origin = 'markdown_edit'
         AND f.status IN (${placeholders})
       ORDER BY f.id`,
      [factId, ...UNAPPLIED_EDIT_STATUSES],
    )
    .map((row) => (typeof row.id === "string" ? readFact(database, row.id) : undefined))
    .filter((fact) => fact !== undefined);
}

/**
 * Cards one `supersedes` edge, correction link or `about` edge away, either
 * way, by id. A markdown edit that never took effect is already in the plan
 * by then, so an `about` edge asks only about an approved edit (which
 * `lomet approve` may have made current without a swap) or, when the edit
 * is deleted, about the card it rewrote.
 */
function chainNeighbours(database: Database, card: Fact): readonly Fact[] {
  const ids = new Set<string>();
  const rows = database.all(
    `SELECT from_id AS id FROM edges WHERE to_id = ? AND type IN ('supersedes', 'about')
     UNION SELECT to_id FROM edges WHERE from_id = ? AND type IN ('supersedes', 'about')
     UNION SELECT id FROM facts WHERE corrects_id = ?`,
    [card.id, card.id, card.id],
  );
  for (const row of rows) if (typeof row.id === "string") ids.add(row.id);
  if (card.correctsId !== null) ids.add(card.correctsId);
  ids.delete(card.id);
  return [...ids]
    .sort()
    .map((id) => readFact(database, id))
    .filter((fact) => fact !== undefined);
}

function recentPromptsPlace(
  database: Database,
  cards: readonly Fact[],
  episodeIds: readonly string[],
): OptionalPlace | undefined {
  const prompts = database.all("SELECT at, text FROM recent_prompts ORDER BY at");
  const last = prompts.at(-1);
  if (last === undefined || typeof last.at !== "string") return undefined;
  const quotes = episodeIds
    .map((episodeId) => database.get("SELECT quote FROM episodes WHERE id = ?", [episodeId])?.quote)
    .filter((quote) => typeof quote === "string");
  const needles = [...cards.map((card) => card.text), ...quotes];
  const matching = prompts.filter(
    (prompt) =>
      typeof prompt.text === "string" &&
      needles.some((needle) => quoteMatchesPrompt(needle, String(prompt.text))),
  ).length;
  return {
    kind: "recent-prompts",
    ref: PROMPTS_REF,
    count: prompts.length,
    matching,
    lastAgesOutAt: isoTime(Date.parse(last.at) + QUOTE_WINDOW_MS),
  };
}

/** Ids and answers only, never content (section 8.2). */
interface StoredPlan {
  readonly cards: readonly string[];
  readonly episodes: readonly string[];
  readonly answers: DeleteAnswers;
}

function storedPlanJson(database: Database, plan: DeletePlan, answers: DeleteAnswers): string {
  // The prompt ids complete the record of the final plan that section 8.2
  // asks for. The confirm does not compare them: a yes deletes every row
  // there is then, and prompts come and go all the time.
  const prompts = plan.deletesRecentPrompts
    ? database.all("SELECT id FROM recent_prompts ORDER BY id").map((row) => String(row.id))
    : [];
  return JSON.stringify({
    cards: plan.cards.map((card) => card.id),
    episodes: plan.episodeIds,
    prompts,
    answers: Object.fromEntries(answers),
  });
}

function parseStoredPlan(value: unknown): StoredPlan | undefined {
  // A code from before migration 2 has no plan; it cannot be confirmed.
  if (typeof value !== "string") return undefined;
  // A corrupt plan refuses the confirm like a changed one: issuing a new
  // code writes a fresh plan.
  const parsed = parseJson(value);
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const cards: unknown = Reflect.get(parsed, "cards");
  const episodes: unknown = Reflect.get(parsed, "episodes");
  const answers: unknown = Reflect.get(parsed, "answers");
  if (
    !isStringArray(cards) ||
    !isStringArray(episodes) ||
    typeof answers !== "object" ||
    answers === null
  ) {
    return undefined;
  }
  const answerMap = new Map<string, boolean>();
  for (const [ref, answer] of Object.entries(answers)) {
    if (typeof answer !== "boolean") return undefined;
    answerMap.set(ref, answer);
  }
  return { cards, episodes, answers: answerMap };
}

/**
 * The plan built again is the stored one, minus places that are gone: no
 * new card or episode, no optional place without a stored answer, and no
 * stored card or episode left out while it still exists.
 */
function samePlan(database: Database, plan: DeletePlan, stored: StoredPlan): boolean {
  if (plan.places.some(({ place }) => !stored.answers.has(place.ref))) return false;
  const cardIds = new Set(plan.cards.map((card) => card.id));
  const episodeIds = new Set(plan.episodeIds);
  const storedCards = new Set(stored.cards);
  const storedEpisodes = new Set(stored.episodes);
  if ([...cardIds].some((id) => !storedCards.has(id))) return false;
  if ([...episodeIds].some((id) => !storedEpisodes.has(id))) return false;
  const cardStillThere = (id: string): boolean => readFact(database, id) !== undefined;
  const episodeStillThere = (id: string): boolean =>
    database.get("SELECT 1 AS found FROM episodes WHERE id = ?", [id]) !== undefined;
  return (
    stored.cards.every((id) => cardIds.has(id) || !cardStillThere(id)) &&
    stored.episodes.every((id) => episodeIds.has(id) || !episodeStillThere(id))
  );
}

interface Purged {
  readonly deleted: Omit<Deleted, "finish">;
  /** The time of the purge, as its record has it. */
  readonly at: IsoTime;
  /**
   * An earlier delete's view step was still left (or its record could not
   * be read) when this one committed: an earlier rewrite did not run or
   * failed, so the view step is not this delete's own.
   */
  readonly earlierViewStepLeft: boolean;
}

/** Runs inside the confirm's write transaction (section 8.3). */
function purge(context: WriteContext, plan: DeletePlan, at: IsoTime): Purged {
  const { database } = context;
  const cardIds = plan.cards.map((card) => card.id);
  database.run("INSERT INTO purge_gate (token) VALUES (1)");
  for (const factId of cardIds) {
    deleteSearchRows(database, factId);
    // The ops stay, with no content: those on the card, and those whose
    // payload names it, such as the supersede of a card that stays.
    database.run(
      `UPDATE ops SET before_json = NULL, after_json = NULL
       WHERE fact_id = ? OR instr(before_json, ?) > 0 OR instr(after_json, ?) > 0`,
      [factId, factId, factId],
    );
  }
  // Versions, uses, edges and codes cascade; a correction outside the plan
  // keeps its corrects_version and loses its corrects_id.
  for (const factId of cardIds) database.run("DELETE FROM facts WHERE id = ?", [factId]);
  for (const episodeId of plan.episodeIds) {
    database.run("DELETE FROM episodes WHERE id = ?", [episodeId]);
  }
  const recentPromptsDeleted = plan.deletesRecentPrompts
    ? database.run("DELETE FROM recent_prompts")
    : 0;
  const recentPromptsKept = plan.deletesRecentPrompts
    ? 0
    : countOf(database.get("SELECT count(*) AS n FROM recent_prompts")?.n);
  const tombstoneOpIds = cardIds.map((factId) => {
    const opId = context.newId();
    insertOp(database, {
      id: opId,
      at,
      actor: "user",
      type: "delete",
      factId,
      before: null,
      after: null,
      undoes: null,
      confirmedBy: context.confirmedBy,
    });
    return opId;
  });
  const earlier = readStored(database);
  const ownSearch = tombstoneOpIds[0];
  writeRecord(database, {
    at,
    ops: [...(earlier?.ops ?? []), ...tombstoneOpIds],
    checkpoint: true,
    view: true,
    // Files an earlier delete left: the rewrite after this commit checks them too.
    edited: earlier?.edited ?? [],
    // Only this delete knows its texts; until its finisher has searched the
    // view for them, no other finisher may count the view step done.
    searches: [
      ...(earlier?.searches ?? []),
      ...(ownSearch === undefined ? [] : [{ id: ownSearch, at }]),
    ],
  });
  database.run("DELETE FROM purge_gate");
  return {
    deleted: {
      cardIds,
      episodeIds: plan.episodeIds,
      keptEpisodeIds: plan.keptEpisodeIds,
      recentPromptsDeleted,
      recentPromptsKept,
      tombstoneOpIds,
    },
    at,
    earlierViewStepLeft: earlier?.view === true,
  };
}

function countOf(value: unknown): number {
  if (typeof value !== "number") throw new Error("count(*) returned no number");
  return value;
}

function pendingJson(pending: StoredPending): string {
  return JSON.stringify({
    at: pending.at,
    ops: pending.ops,
    checkpoint: pending.checkpoint,
    view: pending.view,
    ...(pending.edited.length === 0 ? {} : { edited: editedFilesJson(pending.edited) }),
    ...(pending.searches.length === 0
      ? {}
      : { searches: pending.searches.map(({ id, at }) => ({ id, at })) }),
  });
}

/** Codes are compared without case and outer spaces, as a person types them. */
function codeHash(code: string): string {
  return createHash("sha256").update(normalizedTypedCode(code), "utf8").digest("hex");
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}
