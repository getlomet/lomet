// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet review`: the lessons waiting for Me, one at a time, at a terminal
// (docs/memory-design.md section 10). Only a person at the keyboard gets
// here (cli/terminal-gate.ts); there is no flag that approves without a key
// pressed, and no "approve all". The first `a` of a run asks for the
// confirm code, once for the run; a wrong code stops the review.
//
// Keys: a approve, e edit,
// k keep in project only, d discard, s skip, u undo. Each key is a line
// typed at the `> ` prompt, so answers typed ahead are taken in order. a, k
// and d are ops by the user (approve, reject), and u undoes the last of them
// with the same undo as `lomet undo`, an approval included.
//
// Lines printed after a key go out with the next question, so they show
// before it; the end of input stops the review with what was decided kept.

import { err, ok, type Result } from "../core/result.js";
import {
  approveLesson,
  declineLesson,
  editLessonText,
  pendingLessonIds,
  readLessonForReview,
  sourceProjects,
  type LessonDecisionError,
  type LessonForReview,
} from "../memory/lessons.js";
import type { Changed } from "../memory/lifecycle.js";
import { undo } from "../memory/ops.js";
import type { WriteContext } from "../memory/remember.js";
import {
  confirmRefusalLines,
  lessonTextProblemLines,
  reviewCardLines,
  reviewEditPrompt,
  reviewFeedbackLines,
  reviewNeedsKeyboardLines,
  reviewSummaryLines,
  toolErrorLines,
  type ReviewTally,
} from "../messages.js";
import type { CliOutput } from "./app.js";
import { readStore, withSweptStore, type StoreRequest } from "./ask.js";
import {
  confirmWithTypedCode,
  personAtKeyboard,
  type ConfirmedBy,
  type ConfirmRefusal,
} from "./terminal-gate.js";
import type { ToolError } from "./tool-error.js";
import type { UserPlace } from "./user-layer.js";

export interface ReviewInput extends StoreRequest {
  readonly place: UserPlace;
}

type Ask = (prompt: string) => string | undefined;

export function runReview(input: ReviewInput): CliOutput {
  const { environment } = input.place;
  const ask = personAtKeyboard(environment);
  if (ask === undefined) {
    return { stdout: "", stderr: text(reviewNeedsKeyboardLines()), exitCode: 1 };
  }
  const reviewed = withSweptStore(input, (context, _timeZone, randomBytes) =>
    review(context, ask, () => confirmWithTypedCode(environment, randomBytes, { kind: "review" })),
  );
  if (reviewed.kind === "error") {
    return { stdout: "", stderr: text(toolErrorLines(reviewed.error)), exitCode: 2 };
  }
  const { lines, refusal } = reviewed.value;
  if (refusal !== undefined) {
    return {
      stdout: text(lines),
      stderr: text(confirmRefusalLines(refusal, { kind: "review" })),
      exitCode: 1,
    };
  }
  return { stdout: text(lines), stderr: "", exitCode: 0 };
}

/** What a review run leaves: the lines still to print, and the code refusal that stopped it. */
interface Reviewed {
  readonly lines: readonly string[];
  readonly refusal?: ConfirmRefusal;
}

/** What the last a, k or d did, so u can undo it. */
interface LastDecision {
  readonly index: number;
  readonly opId: string;
  readonly decision: "saved" | "kept" | "discarded";
}

/**
 * Runs the queue; returns the lines still to print when it ends. The first
 * `a` of the run asks for the confirm code (`confirm`), once; a code not
 * typed, or wrong, stops the run with what was decided kept.
 */
function review(
  context: WriteContext,
  ask: Ask,
  confirm: () => Result<ConfirmedBy, ConfirmRefusal>,
): Result<Reviewed, ToolError> {
  const queue = readStore(context, () => pendingLessonIds(context.database));
  if (queue.kind === "error") return queue;
  const ids = queue.value;
  if (ids.length === 0) return ok({ lines: reviewSummaryLines(emptyTally()) });
  const tally: Mutable<ReviewTally> = emptyTally();
  let index = 0;
  let last: LastDecision | undefined;
  // Set once the code is typed; approvals then carry the mark.
  let approving: WriteContext | undefined;
  // Lines that go out before the next question.
  let lead: readonly string[] = [];
  for (;;) {
    const id = ids[index];
    if (id === undefined) {
      // Past the last card: one more question, so the last decision can still be undone.
      if (last === undefined) break;
      const answer = ask(promptText([...lead, ...reviewFeedbackLines({ kind: "finish" })]));
      lead = [];
      if (answer?.trim().toLowerCase() !== "u") break;
      const undone = undoLast(context, approving, last, tally);
      if (undone.kind === "error") return undone;
      lead = undone.value.lines;
      index = undone.value.index ?? index;
      last = undefined;
      continue;
    }
    const read = readStore(context, () => readLessonForReview(context.database, id));
    if (read.kind === "error") return read;
    const lesson = read.value;
    // Decided elsewhere meanwhile (another terminal, `lomet reject`): pass over it.
    if (lesson?.fact.status !== "pending") {
      index++;
      continue;
    }
    const answer = ask(
      promptText([
        ...lead,
        ...(lead.length === 0 ? [] : [""]),
        ...reviewCardLines(lesson, index + 1, ids.length),
      ]),
    );
    if (answer === undefined) return ok({ lines: reviewFeedbackLines({ kind: "stopped" }) });
    const key = answer.trim().toLowerCase();
    if (key === "a" && approving === undefined) {
      const confirmed = confirm();
      if (confirmed.kind === "error") {
        return ok({ lines: summaryAfter([], tally), refusal: confirmed.error });
      }
      approving = { ...context, confirmedBy: confirmed.value };
    }
    if (key === "a" || key === "k" || key === "d") {
      const decision = key === "a" ? "saved" : key === "k" ? "kept" : "discarded";
      const decided = decide(key === "a" ? (approving ?? context) : context, lesson, decision);
      if (decided.kind === "failed") return decided.failure;
      if (decided.kind === "refused") {
        lead = decided.lines;
        continue;
      }
      tally[decision]++;
      last = { index, opId: decided.opId, decision };
      lead = reviewFeedbackLines(
        decision === "kept"
          ? {
              kind: "kept",
              projectNames: sourceProjects(lesson).map((source) => source.projectName),
            }
          : { kind: decision },
      );
      index++;
    } else if (key === "s") {
      tally.skipped++;
      last = undefined;
      lead = reviewFeedbackLines({ kind: "skipped" });
      index++;
    } else if (key === "e") {
      const edited = editLesson(context, ask, lesson);
      if (edited.kind === "error") return edited;
      lead = edited.value;
    } else if (key === "u") {
      if (last === undefined) {
        lead = reviewFeedbackLines({ kind: "nothing-to-undo" });
        continue;
      }
      const undone = undoLast(context, approving, last, tally);
      if (undone.kind === "error") return undone;
      lead = undone.value.lines;
      index = undone.value.index ?? index;
      last = undefined;
    } else {
      lead = reviewFeedbackLines({ kind: "not-a-key" });
    }
  }
  return ok({ lines: summaryAfter(lead, tally) });
}

/** The lines left to print, a blank line, and the summary. */
function summaryAfter(lead: readonly string[], tally: ReviewTally): readonly string[] {
  return [...lead, ...(lead.length === 0 ? [] : [""]), ...reviewSummaryLines(tally)];
}

type Decided =
  | { readonly kind: "done"; readonly opId: string }
  /** Nothing changed; `lines` say why, and the same card is asked again. */
  | { readonly kind: "refused"; readonly lines: readonly string[] }
  | { readonly kind: "failed"; readonly failure: Result<never, ToolError> };

function decide(
  context: WriteContext,
  lesson: LessonForReview,
  decision: "saved" | "kept" | "discarded",
): Decided {
  const factId = lesson.fact.id;
  const outcome: Result<Changed, LessonDecisionError> =
    decision === "saved"
      ? // The version shown: a change made since (an edit, an undo) is not approved unseen.
        approveLesson(context, factId, lesson.version)
      : declineLesson(context, factId, decision === "kept" ? "kept" : "discarded");
  if (outcome.kind === "ok") return { kind: "done", opId: outcome.value.opId };
  return refusalOf(outcome.error);
}

function refusalOf(error: LessonDecisionError): Decided {
  switch (error.kind) {
    case "private-word":
    case "sensitive":
    case "too-long":
      return { kind: "refused", lines: lessonTextProblemLines(error) };
    case "changed-since-shown":
      return { kind: "refused", lines: reviewFeedbackLines({ kind: "changed-since-shown" }) };
    case "correction-stale":
      return { kind: "refused", lines: reviewFeedbackLines({ kind: "in-me-changed" }) };
    case "no-source":
      return { kind: "refused", lines: reviewFeedbackLines({ kind: "no-source" }) };
    case "not-found":
    case "empty-text":
    case "no-change":
      return { kind: "refused", lines: reviewFeedbackLines({ kind: "unchanged" }) };
    case "store":
      return { kind: "failed", failure: err({ code: "store-failed", cause: error.error }) };
  }
}

/** e: one line of new text, checked as an approval checks it; the lesson stays waiting. */
function editLesson(
  context: WriteContext,
  ask: Ask,
  lesson: LessonForReview,
): Result<readonly string[], ToolError> {
  const typed = ask(reviewEditPrompt());
  if (typed === undefined || typed.trim() === "") {
    return ok(reviewFeedbackLines({ kind: "edit-stopped" }));
  }
  const edited = editLessonText(context, lesson.fact.id, typed);
  if (edited.kind === "ok") return ok(reviewFeedbackLines({ kind: "edited" }));
  const refused = refusalOf(edited.error);
  if (refused.kind === "failed") return refused.failure;
  if (edited.error.kind === "no-change" || edited.error.kind === "empty-text") {
    return ok(reviewFeedbackLines({ kind: "edit-stopped" }));
  }
  return ok(refused.kind === "refused" ? refused.lines : []);
}

/**
 * u: undoes the last a, k or d with `lomet undo`'s undo, and goes back to
 * that card. `approving` is set once the code was typed in this run.
 */
function undoLast(
  context: WriteContext,
  approving: WriteContext | undefined,
  last: LastDecision,
  tally: Mutable<ReviewTally>,
): Result<{ readonly lines: readonly string[]; readonly index: number | undefined }, ToolError> {
  // Review runs only with a person at the keyboard. An undo that raises
  // trust (putting back a lesson that an `a` replaced in Me) is made only
  // after the code typed in this run, and carries its mark; without it, u
  // says it can't, and `lomet undo` asks for the code.
  let undone = undo(context, last.opId, { raiseTrust: "refused", meCards: "allowed" });
  if (approving !== undefined && undone.kind === "error" && undone.error.kind === "raises-trust") {
    undone = undo(approving, last.opId, { raiseTrust: "allowed", meCards: "allowed" });
  }
  if (undone.kind === "ok") {
    tally[last.decision]--;
    return ok({ lines: reviewFeedbackLines({ kind: "undone" }), index: last.index });
  }
  if (undone.error.kind === "store") {
    return err({ code: "store-failed", cause: undone.error.error });
  }
  return ok({
    lines: reviewFeedbackLines({ kind: "cannot-undo", opId: last.opId }),
    index: undefined,
  });
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

function emptyTally(): Mutable<ReviewTally> {
  return { saved: 0, kept: 0, discarded: 0, skipped: 0 };
}

function promptText(lines: readonly string[]): string {
  return [...lines, "> "].join("\n");
}

function text(lines: readonly string[]): string {
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}
