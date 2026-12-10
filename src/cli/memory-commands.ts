// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The card commands: remember, list, show, edit,
// pause, resume, pin, unpin, approve, reject, delete (two steps, and
// `--finish --confirm-checked` for a file a delete waits on), undo and
// rules. Each opens the memory, runs one library call from src/memory, and
// turns the outcome into a report for messages.ts. Writes rewrite the
// markdown view after they commit.
//
// Exit codes: 0 done, 1 the change was refused or a delete is not finished
// (memory-design section 8.4), 2 the command could not run.

import * as path from "node:path";
import { err, ok, type Result } from "../core/result.js";
import { escapeHiddenCharacters } from "../core/sanitize.js";
import { isCardAddedByAi, PIPE_SOURCE_REF } from "../memory/added-by-ai.js";
import { readFact, factVersion } from "../memory/fact-row.js";
import {
  approveLesson,
  declineLesson,
  editLesson,
  isLesson,
  type LessonDecisionError,
  type LessonTextProblem,
} from "../memory/lessons.js";
import {
  approve,
  edit,
  pause,
  pin,
  reject,
  resume,
  unpin,
  type Changed,
  type EditRequest,
  type LifecycleError,
} from "../memory/lifecycle.js";
import { findProjectById } from "../memory/projects.js";
import { EVERY_LAYER, isInReach, type CardReach } from "../memory/reach.js";
import { undo, type UndoCardAfter } from "../memory/ops.js";
import {
  confirmCheckedFile,
  confirmDelete,
  deleteCodeMatches,
  DELETE_CODE_MAX_WRONG,
  issueDeleteCode,
  nextQuestion,
  planDelete,
  readPendingPurge,
  type EditedFileCheck,
  type EditedViewFile,
  type FinishOutcome,
} from "../memory/purge.js";
import { cardText, remember, type WriteContext } from "../memory/remember.js";
import { isApproved } from "../memory/trust.js";
import type { Database } from "../store/db.js";
import type { Fact, FactKind } from "../memory/types.js";
import {
  cardRefusalLines,
  cardReportLines,
  confirmCheckedPrompt,
  deleteCodePrompt,
  deleteHeaderLines,
  deleteNotFinishedLines,
  deletePlacesLines,
  deleteQuestionText,
  isYesAnswer,
  toolErrorLines,
  viewNotUpdatedLines,
} from "../messages.js";
import type { CliOutput } from "./app.js";
import type { Environment } from "../output/env.js";
import type { CardCommand } from "./card-args.js";
import {
  cardSource,
  currentMeCardTexts,
  listCards,
  listRules,
  newestUserUndoable,
  opType,
  rememberOpId,
  textsOfCards,
} from "./card-queries.js";
import type {
  CardRefusal,
  CardReport,
  ChangeName,
  LogHolds,
  MeCardCommand,
} from "./card-report.js";
import {
  backupsPath,
  configPath,
  dataPath,
  openCardStore,
  storeError,
  type CardSession,
  type CardStoreInputs,
  type ViewRefreshOutcome,
} from "./card-store.js";
import {
  confirmWithTypedCode,
  inEditorTerminal,
  personAtKeyboard,
  type CardPreview,
  type ConfirmAction,
  type ConfirmedBy,
} from "./terminal-gate.js";
import type { ToolError } from "./tool-error.js";
import { resolveUserProject, resolveUserView, type UserView } from "./user-layer.js";

type Outcome = (
  | {
      readonly kind: "report";
      readonly report: CardReport;
      /** Lines printed before the report (the delete screen without a terminal). */
      readonly lead: readonly string[];
      /** The markdown view rewrite after a write, when one ran. */
      readonly view: ViewRefreshOutcome | undefined;
    }
  | { readonly kind: "refused"; readonly refusal: CardRefusal }
  | { readonly kind: "failed"; readonly error: ToolError }
) & {
  /** stderr lines printed first: a LOMET_PROJECT Lomet could not use (section 10). */
  readonly warning?: readonly string[];
};

function report(
  value: CardReport,
  view?: ViewRefreshOutcome,
  lead: readonly string[] = [],
): Outcome {
  return { kind: "report", report: value, lead, view };
}

function refused(refusal: CardRefusal): Outcome {
  return { kind: "refused", refusal };
}

export interface CardCommandInputs extends CardStoreInputs {
  /** The working folder; `lomet remember` finds the current project from it. */
  readonly cwd: string;
}

export function runCardCommand(command: CardCommand, inputs: CardCommandInputs): CliOutput {
  if (command.name === "delete" && command.mode.kind === "confirm") {
    // The code is read before the memory opens, so a confirm refused here
    // (no terminal, a Claude Code session, nothing typed) writes nothing and
    // the pending code stays valid. A wrong code is counted later, by
    // confirmDelete.
    const typed = readDeleteCode(command.id, inputs.environment);
    if (typed.kind === "error") return output(refused(typed.error));
    const { id } = command;
    return withSession(inputs, (session) => runDeleteConfirm(session, inputs, id, typed.value));
  }
  if (command.name === "confirm-checked") {
    // Refused before the memory opens, like the delete code: in a Claude
    // Code session or without a terminal nothing is read or written.
    const reader = fileNameReader(inputs.environment);
    if (reader.kind === "error") return output(refused(reader.error));
    const typedPath = command.path;
    return withSession(inputs, (session) => runConfirmChecked(session, typedPath, reader.value));
  }
  return withSession(inputs, (session) => run(session, command, inputs));
}

function withSession(inputs: CardStoreInputs, apply: (session: CardSession) => Outcome): CliOutput {
  const opened = openCardStore(inputs);
  if (opened.kind === "error") return toolFailure(opened.error);
  const session = opened.value;
  let outcome: Outcome;
  try {
    outcome = apply(session);
  } finally {
    session.close();
  }
  return output(outcome);
}

/**
 * Asks for the delete code at the terminal (memory-design section 8.6).
 * Only a person at a terminal can confirm: the code never comes
 * from argv or the environment, a Claude Code session is refused even with
 * a terminal, and so is any stdin that is not a terminal. A delete code
 * that matches is followed by a fresh code read from the controlling
 * terminal (the console on Windows), as `lomet approve` reads it
 * (runDeleteConfirm), so the gate of
 * that code applies here first: stdout must be a terminal too, and
 * CLAUDECODE=1 refuses.
 */
function readDeleteCode(id: string, environment: Environment): Result<string, CardRefusal> {
  const { env, isStdinTTY, readTerminalLine } = environment;
  if (env.CLAUDE_CODE_CHILD_SESSION === "1") return err({ kind: "confirm-in-ai-session", id });
  if (isStdinTTY !== true || readTerminalLine === undefined) {
    return err({ kind: "confirm-without-terminal", id, looksLikeAi: env.CLAUDECODE === "1" });
  }
  // The same test as `lomet approve`, so both say the same thing.
  if (inEditorTerminal(environment)) return err({ kind: "confirm-claudecode" });
  if (
    personAtKeyboard(environment) === undefined ||
    environment.readControllingTerminal === undefined
  ) {
    return err({ kind: "confirm-without-terminal", id, looksLikeAi: env.CLAUDECODE === "1" });
  }
  const typed = readTerminalLine(deleteCodePrompt(id))?.trim() ?? "";
  return typed === "" ? err({ kind: "code-not-typed", id }) : ok(typed);
}

/**
 * The terminal line reader for `lomet delete --finish --confirm-checked`,
 * with the same refusals as readDeleteCode: only a person at a terminal can
 * confirm a file. The file name is typed at the prompt; it never comes from
 * argv or the environment, and no flag skips the prompt.
 */
function fileNameReader(
  environment: Environment,
): Result<(prompt: string) => string | undefined, CardRefusal> {
  const { env, isStdinTTY, readTerminalLine } = environment;
  if (env.CLAUDE_CODE_CHILD_SESSION === "1") return err({ kind: "checked-in-ai-session" });
  if (isStdinTTY !== true || readTerminalLine === undefined) {
    return err({ kind: "checked-without-terminal", looksLikeAi: env.CLAUDECODE === "1" });
  }
  return ok(readTerminalLine);
}

/** What is left of a delete after a report, for the not-finished lines. */
interface DeleteLeftReport {
  readonly finish: FinishOutcome;
  readonly configPath: string;
  readonly editedFiles: readonly string[];
  readonly pageFiles: readonly string[];
  readonly uncheckedFiles: readonly string[];
  readonly logHolds: LogHolds;
}

function deleteLeft(report: CardReport): DeleteLeftReport | undefined {
  if (report.kind === "deleted") {
    return { ...report, finish: report.deleted.finish, logHolds: "text" };
  }
  if (report.kind === "checked") return report;
  return undefined;
}

function output(outcome: Outcome): CliOutput {
  const warning = outcome.warning ?? [];
  const printed = outputWithoutWarning(outcome);
  if (warning.length === 0) return printed;
  return { ...printed, stderr: text(warning) + printed.stderr, stderrFirst: true };
}

function outputWithoutWarning(outcome: Outcome): CliOutput {
  switch (outcome.kind) {
    case "failed":
      return toolFailure(outcome.error);
    case "refused":
      return { stdout: "", stderr: text(cardRefusalLines(outcome.refusal)), exitCode: 1 };
    case "report": {
      const stdout = text([...outcome.lead, ...cardReportLines(outcome.report)]);
      const stderrLines: string[] = [];
      let exitCode: 0 | 1 = 0;
      const left = deleteLeft(outcome.report);
      if (left?.finish.kind === "not-finished") {
        stderrLines.push(
          ...deleteNotFinishedLines(
            left.finish,
            left.configPath,
            left.editedFiles,
            left.uncheckedFiles,
            left.logHolds,
            left.pageFiles,
          ),
        );
        exitCode = 1;
      } else if (outcome.view?.kind === "failed") {
        stderrLines.push(...viewNotUpdatedLines(outcome.view.problem));
      }
      return { stdout, stderr: stderrLines.length === 0 ? "" : text(stderrLines), exitCode };
    }
  }
}

function text(lines: readonly string[]): string {
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

function toolFailure(error: ToolError): CliOutput {
  return { stdout: "", stderr: text(toolErrorLines(error)), exitCode: 2 };
}

function run(session: CardSession, command: CardCommand, inputs: CardCommandInputs): Outcome {
  if (command.name === "remember") {
    return runRemember(session, command.text, command.kind, command.scope, command.quiet, inputs);
  }
  if (command.name === "undo") return runUndo(session, command.opId, inputs);
  if (command.name === "confirm-checked") {
    throw new Error("runCardCommand reads the terminal and confirms a file before run");
  }
  const everyLayer = command.name === "list" && command.all;
  if (everyLayer) {
    // Every layer holds secret projects' card text: a person at the
    // keyboard, and the confirm code, before any of it is read.
    if (personAtKeyboard(inputs.environment) === undefined) {
      return refused({ kind: "all-needs-keyboard", command: "list" });
    }
    const confirmed = confirmCode(session, inputs, { kind: "list-all" });
    if (confirmed.kind === "error") return refused(confirmed.error);
  }
  // Every other card command shows or changes only Me and the current
  // project's cards, as an AI session here sees them (section 10).
  const view = resolveUserView(session.database, inputs.environment, inputs.cwd, {
    everyLayer,
    access: "read",
  });
  return { ...runInView(session, command, inputs, view), warning: view.warning };
}

function runInView(
  session: CardSession,
  command: Exclude<CardCommand, { name: "remember" | "undo" | "confirm-checked" }>,
  inputs: CardCommandInputs,
  view: UserView,
): Outcome {
  const { database } = session;
  const { reach } = view;
  switch (command.name) {
    case "list": {
      const atKeyboard = personAtKeyboard(inputs.environment) !== undefined;
      // Without a person at the keyboard the count of other projects' cards
      // ignores the filters, so they cannot probe a secret project's scopes,
      // kinds or statuses.
      const listed = listCards(
        database,
        command.filter,
        reach,
        atKeyboard ? "matching" : "unfiltered",
      );
      const { status, kind, scope, addedByAi } = command.filter;
      return report({
        kind: "list",
        cards: listed.cards,
        filtered: status !== undefined || kind !== undefined || scope !== undefined || addedByAi,
        hiddenCount: listed.hiddenCount,
        supersededCount: listed.supersededCount,
        piped: !inputs.environment.isTTY,
        elsewhere: listed.elsewhere,
      });
    }
    case "show": {
      const card = readFact(database, command.id);
      if (card === undefined) return refused({ kind: "card-not-found", id: command.id });
      if (!isInReach(database, card, reach)) {
        return refused(cardElsewhere(session, card, command.id, "show", inputs));
      }
      return report({
        kind: "show",
        card,
        source: cardSource(database, card),
        version: factVersion(database, card.id),
      });
    }
    case "rules":
      return report({ kind: "rules", ...listRules(database, reach) });
    case "edit": {
      const { id, text: newText, kind } = command;
      let request: EditRequest;
      if (newText !== undefined && kind !== undefined)
        request = { factId: id, text: newText, kind };
      else if (newText !== undefined) request = { factId: id, text: newText };
      else if (kind !== undefined) request = { factId: id, kind };
      else throw new Error("card-args lets edit through only with a text or a kind");
      const card = readFact(database, id);
      const inReach = card !== undefined && isInReach(database, card, reach);
      const atKeyboard = personAtKeyboard(inputs.environment) !== undefined;
      if (!isLesson(database, id)) {
        // A card in Me reaches every project, so only a person changes it.
        if (inReach && card.projectId === null && !atKeyboard) {
          return meCardNeedsKeyboard("edit", id, card.id, inputs.environment);
        }
        // Every rule waits for an approval, and a pinned rule reaches every
        // session start: without a person, no edit makes or changes one.
        const ruleEdit = inReach && (card.kind === "rule" || kind === "rule");
        if (ruleEdit && !atKeyboard) {
          return refused({
            kind: "rule-edit-needs-keyboard",
            id,
            oneLine: !inputs.environment.isTTY,
          });
        }
        // An edit keeps the card's episode, so it keeps the "added by AI"
        // mark or its absence: without a person, only a card already marked
        // may change, so a pipe's words never pass as the user's own.
        const addedByAi = inReach && isCardAddedByAi(database, card.id);
        if (inReach && !addedByAi && !atKeyboard) {
          return refused({
            kind: "own-card-edit-needs-keyboard",
            id,
            oneLine: !inputs.environment.isTTY,
          });
        }
        // An edit of a rule, or into one, stands in for an approval: it
        // needs the confirm code too, below the card as the edit leaves it.
        // So does an edit of an approved card added by AI, which keeps the
        // approval for the new words; from a pipe, such a card waits for
        // `lomet approve` again instead (lifecycle.ts, `withoutKeyboard`).
        const keepsApproval =
          addedByAi && (card.status === "current" || card.status === "paused") && isApproved(card);
        if (!ruleEdit && !(keepsApproval && atKeyboard)) {
          return runChange(session, reach, "edit", id, () =>
            edit(session.context, atKeyboard ? request : { ...request, withoutKeyboard: true }),
          );
        }
        const shown: ShownChange = { id, action: "edit", edited: afterEdit(request) };
        return withShownCard(session, inputs, reach, shown, (context, version) =>
          runChange(session, reach, "edit", id, () =>
            edit(context, { ...request, shownVersion: version }),
          ),
        );
      }
      // A lesson's text goes to every project, so only a person changes it,
      // and the new text passes the checks an approval makes.
      if (inReach && !atKeyboard) {
        return refused({ kind: "lesson-edit-needs-keyboard" });
      }
      if (!inReach) {
        return runChange(session, reach, "edit", id, () =>
          lessonChange(editLesson(session.context, request)),
        );
      }
      const shown: ShownChange = { id, action: "edit", edited: afterEdit(request) };
      return withShownCard(session, inputs, reach, shown, (context, version) =>
        runChange(session, reach, "edit", id, () =>
          lessonChange(editLesson(context, { ...request, shownVersion: version })),
        ),
      );
    }
    case "approve": {
      const lesson = isPendingLesson(database, command.id, reach);
      if (personAtKeyboard(inputs.environment) === undefined) {
        return refused({
          kind: "approve-needs-keyboard",
          id: command.id,
          command: "approve",
          lesson,
          editorTerminal: inEditorTerminal(inputs.environment),
        });
      }
      const { id } = command;
      const shown: ShownChange = { id, action: "approve", edited: null };
      return withShownCard(session, inputs, reach, shown, (context, version) =>
        runChange(session, reach, "approve", id, () =>
          lesson
            ? lessonChange(approveLesson(context, id, version))
            : approve(context, id, { shownVersion: version }),
        ),
      );
    }
    case "reject":
      // A waiting lesson turned down here is discarded, as `d` in review.
      return runChange(session, reach, "reject", command.id, () =>
        isPendingLesson(database, command.id, reach)
          ? lessonChange(declineLesson(session.context, command.id, "discarded"))
          : reject(session.context, command.id),
      );
    case "pause":
    case "resume": {
      // A card in Me reaches every project: pausing or resuming it changes
      // what every AI gets, so only a person does it.
      const card = readFact(database, command.id);
      if (
        card?.projectId === null &&
        isInReach(database, card, reach) &&
        personAtKeyboard(inputs.environment) === undefined
      ) {
        return meCardNeedsKeyboard(command.name, command.id, card.id, inputs.environment);
      }
      const change = CHANGES[command.name];
      return runChange(session, reach, command.name, command.id, () =>
        change(session.context, command.id),
      );
    }
    case "pin":
    case "unpin": {
      // A pinned rule is sent at every session start, so pinning or
      // unpinning any card needs a person at the keyboard and the confirm code.
      const card = readFact(database, command.id);
      if (card === undefined || !isInReach(database, card, reach)) {
        return refused({ kind: "card-not-found", id: command.id });
      }
      if (personAtKeyboard(inputs.environment) === undefined) {
        return card.projectId === null
          ? meCardNeedsKeyboard(command.name, command.id, card.id, inputs.environment)
          : refused({
              kind: "pin-needs-keyboard",
              command: command.name,
              id: command.id,
              oneLine: !inputs.environment.isTTY,
            });
      }
      const { name, id } = command;
      const change = name === "pin" ? pin : unpin;
      const shown: ShownChange = { id, action: name, edited: null };
      return withShownCard(session, inputs, reach, shown, (context, version) =>
        runChange(session, reach, name, id, () => change(context, id, version)),
      );
    }
    case "delete": {
      if (command.mode.kind === "confirm") {
        throw new Error("runCardCommand reads the delete code and confirms before run");
      }
      // A card of another project is deleted only by a person at the
      // keyboard: the plan shows its text.
      const card = readFact(database, command.id);
      if (
        card !== undefined &&
        !isInReach(database, card, reach) &&
        personAtKeyboard(inputs.environment) === undefined
      ) {
        return refused(cardElsewhere(session, card, command.id, "delete", inputs));
      }
      // A card in Me is deleted only by a person at the keyboard: refused
      // here, at the first step, before any code is issued.
      if (card?.projectId === null && personAtKeyboard(inputs.environment) === undefined) {
        return meCardNeedsKeyboard("delete", command.id, card.id, inputs.environment);
      }
      // The plan shows the card's text: another project's text (a secret
      // one's too) is shown only after the confirm code.
      const elsewhere = card !== undefined && !isInReach(database, card, reach);
      const { id, mode } = command;
      return withConfirmCode(
        session,
        inputs,
        elsewhere ? { kind: "show-elsewhere", id } : null,
        () => runDeletePlan(session, id, mode.also, inputs),
      );
    }
  }
}

/**
 * `lomet edit`, `delete`, `undo`, `pause`, `resume`, `pin` or `unpin` of a
 * card in Me without a person at the keyboard: nothing changes,
 * and a pipe gets one line.
 */
function meCardNeedsKeyboard(
  command: MeCardCommand,
  id: string,
  cardId: string,
  environment: Environment,
): Outcome {
  return refused({
    kind: "me-card-needs-keyboard",
    command,
    id,
    cardId,
    oneLine: !environment.isTTY,
  });
}

/** A lesson waiting for Me in `reach`; a decided lesson is approved or rejected as any card. */
function isPendingLesson(database: Database, factId: string, reach: CardReach): boolean {
  const card = readFact(database, factId);
  return (
    card?.status === "pending" && isInReach(database, card, reach) && isLesson(database, factId)
  );
}

/**
 * The refusal for a card of another project, asked for as `typedId`. A Me
 * card out of reach is a lesson not in Me, and a secret project's card
 * without a person at the keyboard: both get the bytes of a missing card,
 * as over MCP, so a pipe cannot tell either from an id that is no card.
 */
function cardElsewhere(
  session: CardSession,
  card: Fact,
  typedId: string,
  command: "show" | "delete",
  inputs: CardCommandInputs,
): CardRefusal {
  const notFound: CardRefusal = { kind: "card-not-found", id: typedId };
  if (card.projectId === null) return notFound;
  const project = findProjectById(session.database, card.projectId);
  if (project === undefined) throw new Error("a card's project is gone");
  if (project.secret && personAtKeyboard(inputs.environment) === undefined) return notFound;
  return {
    kind: "card-elsewhere",
    id: card.id,
    command,
    project: { name: project.name, secret: project.secret },
  };
}

/** A lesson decision as a card change; its own refusals become lifecycle ones or `lesson-text`. */
type ChangeOutcome = Result<
  { readonly factId: string; readonly opId: string },
  | LifecycleError
  | { readonly kind: "lesson-text"; readonly problem: LessonTextProblem }
  | { readonly kind: "lesson-no-source" }
>;

function lessonChange(outcome: Result<Changed, LessonDecisionError>): ChangeOutcome {
  if (outcome.kind === "ok") return outcome;
  const problem = outcome.error;
  switch (problem.kind) {
    case "private-word":
    case "sensitive":
    case "too-long":
      return err({ kind: "lesson-text", problem });
    case "no-source":
      return err({ kind: "lesson-no-source" });
    default:
      return err(problem);
  }
}

const CHANGES: Readonly<
  Record<
    "pause" | "resume",
    (
      context: WriteContext,
      id: string,
    ) => Result<{ readonly factId: string; readonly opId: string }, LifecycleError>
  >
> = {
  pause: (context, id) => pause(context, { factId: id, actor: "user" }),
  resume: (context, id) => resume(context, id),
};

/** What an edit changes, for the card shown above the code; null keeps a field. */
interface EditedFields {
  readonly text: string | null;
  readonly kind: FactKind | null;
}

function afterEdit(request: EditRequest): EditedFields {
  return {
    text: "text" in request ? cardText(request.text) : null,
    kind: "kind" in request ? request.kind : null,
  };
}

/** A card change confirmed with the code; `edited` is set for an edit. */
interface ShownChange {
  readonly id: string;
  readonly action: "approve" | "pin" | "unpin" | "edit";
  readonly edited: EditedFields | null;
}

/**
 * Reads the card and its version in one transaction, shows it above the
 * confirm code (as the edit leaves it, for an edit), and runs `apply` with
 * that version: the change refuses when the card has another one by then
 * (`changed-since-shown`). A card not in reach is said so before any code.
 */
function withShownCard(
  session: CardSession,
  inputs: CardCommandInputs,
  reach: CardReach,
  change: ShownChange,
  apply: (context: WriteContext, version: number) => Outcome,
): Outcome {
  const { database } = session;
  const read = database.writeTransaction(() => {
    const card = readFact(database, change.id);
    return card === undefined ? undefined : { card, version: factVersion(database, card.id) };
  });
  if (read.kind === "error") {
    return { kind: "failed", error: storeError(session.dataDir, read.error) };
  }
  const shown = read.value;
  if (shown === undefined || !isInReach(database, shown.card, reach)) {
    return refused({ kind: "card-not-found", id: change.id });
  }
  const { card, version } = shown;
  const { edited } = change;
  const preview: CardPreview = {
    id: card.id,
    moment: edited === null ? "now" : "after",
    kind: edited?.kind ?? card.kind,
    status: card.status,
    pinned: card.pinned,
    text: edited?.text ?? card.text,
  };
  return withConfirmCode(
    session,
    inputs,
    { kind: change.action, id: card.id, card: preview },
    (context) => apply(context, version),
  );
}

/**
 * Asks for the confirm code (cli/terminal-gate.ts). A code not typed, or
 * wrong, is the refusal; nothing is asked again.
 */
function confirmCode(
  session: CardSession,
  inputs: CardCommandInputs,
  action: ConfirmAction,
): Result<ConfirmedBy, CardRefusal> {
  const confirmed = confirmWithTypedCode(inputs.environment, session.context.randomBytes, action);
  return confirmed.kind === "ok"
    ? confirmed
    : err({ kind: "confirm-refused", refusal: confirmed.error, action });
}

/**
 * Runs `apply` after the confirm code for `action`, with a context whose
 * ops carry the mark; with no action, at once with the session's context.
 * The code is asked for outside any transaction, so no lock is held while
 * the person types.
 */
function withConfirmCode(
  session: CardSession,
  inputs: CardCommandInputs,
  action: ConfirmAction | null,
  apply: (context: WriteContext) => Outcome,
): Outcome {
  if (action === null) return apply(session.context);
  const confirmed = confirmCode(session, inputs, action);
  if (confirmed.kind === "error") return refused(confirmed.error);
  return apply({ ...session.context, confirmedBy: confirmed.value });
}

function runRemember(
  session: CardSession,
  cardText: string,
  kind: FactKind,
  scope: string | undefined,
  quiet: boolean,
  inputs: CardCommandInputs,
): Outcome {
  // The card goes to the current project, found as `lomet now` finds it:
  // LOMET_PROJECT, then the folder. A folder in no project writes to Me; a
  // LOMET_PROJECT that names no project, or a project it may not choose from
  // outside its folder, saves nothing.
  const current = resolveUserProject(session.database, inputs.environment, inputs.cwd);
  if (current.kind === "unknown" && current.unknownEnvName !== null) {
    return refused({
      kind: "project-variable-unknown",
      name: current.unknownEnvName,
      secret: current.secretOutsideFolder && personAtKeyboard(inputs.environment) !== undefined,
    });
  }
  // Without a person at the keyboard the card is still saved (an AI can save
  // the same card over MCP), but marked as added by AI, never as typed by
  // the user, and the trust gate holds it as unconfirmed (trust.ts).
  const addedByAi = personAtKeyboard(inputs.environment) === undefined;
  const remembered = remember(session.context, {
    text: cardText,
    kind,
    ...(scope === undefined ? {} : { scope }),
    origin: "user_typed",
    actor: "user",
    quote: null,
    sourceRef: addedByAi ? PIPE_SOURCE_REF : null,
    projectId: current.kind === "project" ? current.project.id : null,
  });
  if (remembered.kind === "error") {
    const problem = remembered.error;
    switch (problem.kind) {
      case "empty-text":
        return refused({ kind: "empty-text" });
      case "invalid-scope":
        return refused({ kind: "invalid-scope" });
      case "store":
        return { kind: "failed", error: storeError(session.dataDir, problem.error) };
      case "invalid-actor":
      case "origin-not-allowed":
        throw new Error(`the CLI user was refused: ${problem.kind}`);
    }
  }
  const { factId, status, supersededId } = remembered.value;
  return report(
    {
      kind: "remembered",
      factId,
      cardKind: kind,
      status,
      supersededId,
      opId: rememberOpId(session.database, factId),
      place:
        current.kind === "project"
          ? { kind: "project", name: current.project.name, secret: current.project.secret }
          : { kind: "me" },
      quiet: quiet || !inputs.environment.isTTY,
      addedByAi,
    },
    session.refreshView(),
  );
}

function runChange(
  session: CardSession,
  reach: CardReach,
  change: ChangeName,
  id: string,
  apply: () => ChangeOutcome,
): Outcome {
  const before = readFact(session.database, id);
  // A card of another project is not found here, as over MCP (section 10).
  if (before === undefined || !isInReach(session.database, before, reach)) {
    return refused({ kind: "card-not-found", id });
  }
  const changed = apply();
  if (changed.kind === "error") {
    const problem = changed.error;
    switch (problem.kind) {
      case "lesson-text":
        return refused(problem);
      case "lesson-no-source":
        return refused({ kind: "lesson-no-source", id });
      case "not-found":
        return refused({ kind: "card-not-found", id });
      case "wrong-status":
        return refused({ kind: "wrong-status", change, id, status: problem.status });
      case "no-change":
        return report({ kind: "unchanged", change, factId: id });
      case "empty-text":
        return refused({ kind: "empty-text" });
      case "correction-stale":
        return refused({ kind: "correction-stale", id, reason: problem.reason });
      case "changed-since-shown":
        return refused({ kind: "changed-since-shown", change, id });
      case "store":
        return { kind: "failed", error: storeError(session.dataDir, problem.error) };
      case "invalid-actor":
      case "same-card":
      case "different-layers":
        throw new Error(`a card command was refused as ${problem.kind}`);
    }
  }
  const swapped =
    change === "approve" && before.status === "pending" && before.correctsVersion !== null;
  return report(
    {
      kind: "changed",
      change,
      factId: changed.value.factId,
      opId: changed.value.opId,
      replacedId: swapped ? before.correctsId : null,
      statusBefore: before.status,
    },
    session.refreshView(),
  );
}

function runUndo(
  session: CardSession,
  typedOpId: string | undefined,
  inputs: CardCommandInputs,
): Outcome {
  if (typedOpId !== undefined || personAtKeyboard(inputs.environment) !== undefined) {
    return runUndoOf(
      session,
      typedOpId ?? newestUserUndoable(session.database, EVERY_LAYER),
      inputs,
    );
  }
  // Without a person at the keyboard, the newest change is looked for only
  // on cards in reach (Me and the current project, as over MCP), so a pipe
  // cannot undo another project's change, or an edit made in `lomet review`.
  const view = resolveUserView(session.database, inputs.environment, inputs.cwd, {
    everyLayer: false,
    access: "read",
  });
  return {
    ...runUndoOf(session, newestUserUndoable(session.database, view.reach), inputs),
    warning: view.warning,
  };
}

function runUndoOf(
  session: CardSession,
  opId: string | undefined,
  inputs: CardCommandInputs,
): Outcome {
  if (opId === undefined) return refused({ kind: "nothing-to-undo" });
  const undoneType = opType(session.database, opId);
  // An undo that raises trust is an approval (section 10, ops.ts), and any
  // change to a card in Me needs a person too; other undos need no terminal.
  const gate = personAtKeyboard(inputs.environment) === undefined ? "refused" : "allowed";
  let undone = undo(session.context, opId, { raiseTrust: "refused", meCards: gate });
  // At the keyboard it is tried again only after the confirm code, below
  // each card as the undo leaves it, and only while the cards are as shown.
  // The refused try wrote nothing.
  if (gate === "allowed" && undone.kind === "error" && undone.error.kind === "raises-trust") {
    const { cards } = undone.error;
    // The prompt shows the cards' text: another project's text (a secret
    // one's too) is shown only after its own code, as for `lomet delete`.
    const elsewhere = cardOutOfReach(session, inputs, cards);
    if (elsewhere !== undefined) {
      const shown = confirmCode(session, inputs, { kind: "show-elsewhere", id: elsewhere });
      if (shown.kind === "error") return refused(shown.error);
    }
    const confirmed = confirmCode(session, inputs, {
      kind: "undo",
      opId,
      cards: cards.map((card) => ({
        id: card.factId,
        moment: "after",
        kind: card.kind,
        status: card.status,
        pinned: card.pinned,
        text: card.text,
      })),
    });
    if (confirmed.kind === "error") return refused(confirmed.error);
    undone = undo({ ...session.context, confirmedBy: confirmed.value }, opId, {
      raiseTrust: "allowed",
      meCards: gate,
      shownVersions: new Map(cards.map((card) => [card.factId, card.version])),
    });
  }
  if (undone.kind === "error") {
    const problem = undone.error;
    switch (problem.kind) {
      case "op-not-found":
        return refused({ kind: "op-not-found", opId });
      case "undo-of-undo":
        return refused({ kind: "undo-of-undo", opId });
      case "not-undoable":
        return refused({ kind: "not-undoable", opId, type: problem.type });
      case "already-undone":
        return refused({ kind: "already-undone", opId, undoneBy: problem.undoneBy });
      case "content-deleted":
        return refused({ kind: "content-deleted", opId });
      case "card-changed":
        return refused({ kind: "card-changed", opId, factId: problem.factId });
      case "undo-swap-first":
        return refused({ kind: "undo-swap-first", opId, swapOpId: problem.swapOpId });
      case "lesson-cancelled":
        return refused({ kind: problem.kind, opId });
      case "raises-trust": {
        if (problem.lesson) return refused({ kind: "lesson-needs-keyboard", opId });
        const [first] = problem.cards;
        if (first === undefined) throw new Error("an undo names no card");
        return refused({
          kind: "undo-needs-keyboard",
          opId,
          cardId: first.factId,
          oneLine: !inputs.environment.isTTY,
        });
      }
      case "me-card-needs-keyboard":
        return meCardNeedsKeyboard("undo", opId, problem.factId, inputs.environment);
      case "store":
        return { kind: "failed", error: storeError(session.dataDir, problem.error) };
    }
  }
  if (undoneType === undefined) throw new Error("an op that undo reversed has no type");
  return report(
    {
      kind: "undone",
      opId: undone.value.opId,
      undoneOpId: undone.value.undoneOpId,
      undoneType,
      factIds: undone.value.factIds,
    },
    session.refreshView(),
  );
}

/** The id of the first of `cards` outside the current folder's reach (Me and its project), if any. */
function cardOutOfReach(
  session: CardSession,
  inputs: CardCommandInputs,
  cards: readonly UndoCardAfter[],
): string | undefined {
  const { database } = session;
  const { reach } = resolveUserView(database, inputs.environment, inputs.cwd, {
    everyLayer: false,
    access: "read",
  });
  return cards.find((shown) => {
    const card = readFact(database, shown.factId);
    return card !== undefined && !isInReach(database, card, reach);
  })?.factId;
}

function runDeletePlan(
  session: CardSession,
  id: string,
  also: readonly string[],
  inputs: CardStoreInputs,
): Outcome {
  const { database } = session;
  const first = planDelete(database, id);
  const root = first?.cards[0];
  if (first === undefined || root === undefined) return refused({ kind: "card-not-found", id });
  const header = deleteHeaderLines(root);
  const { environment } = inputs;
  const ask =
    environment.isTTY && environment.isStdinTTY === true && also.length === 0
      ? environment.ask
      : undefined;

  const answers = new Map<string, boolean>();
  let lead: readonly string[];
  if (ask !== undefined) {
    // One question per optional place, in order, default no (section 8.2).
    // Each yes can bring in places of its own, so plan again after each.
    let shown: readonly string[] = header;
    let question = nextQuestion(first);
    while (question !== undefined) {
      // The answer is typed on the question's last line.
      const answer = ask(`${[...shown, ...deleteQuestionText(question)].join("\n")} `);
      shown = [];
      answers.set(question.ref, isYesAnswer(answer));
      const plan = planDelete(database, id, answers);
      if (plan === undefined) return refused({ kind: "card-not-found", id });
      question = nextQuestion(plan);
    }
    lead = shown;
  } else {
    for (const ref of also) answers.set(ref, true);
    const plan = planDelete(database, id, answers);
    if (plan === undefined) return refused({ kind: "card-not-found", id });
    const known = new Set(plan.places.map((asked) => asked.place.ref));
    const unknown = also.find((ref) => !known.has(ref));
    if (unknown !== undefined) return refused({ kind: "unknown-place", id, ref: unknown });
    lead = [...header, ...deletePlacesLines(plan)];
  }

  // An optional place (a related card, a shared input) may hold a card in
  // Me; only a person at the keyboard deletes one.
  if (personAtKeyboard(environment) === undefined) {
    const meCard = planDelete(database, id, answers)?.cards.find(
      (card) => readFact(database, card.id)?.projectId === null,
    );
    if (meCard !== undefined) return meCardNeedsKeyboard("delete", id, meCard.id, environment);
  }
  const issued = issueDeleteCode(session.context, id, answers);
  if (issued.kind === "error") {
    return issued.error.kind === "not-found"
      ? refused({ kind: "card-not-found", id })
      : { kind: "failed", error: storeError(session.dataDir, issued.error.error) };
  }
  return report(
    {
      kind: "delete-plan",
      plan: issued.value.plan,
      code: issued.value.code,
      expiresAt: issued.value.expiresAt,
      backupsDir: backupsPath(session),
    },
    undefined,
    lead,
  );
}

function runDeleteConfirm(
  session: CardSession,
  inputs: CardCommandInputs,
  id: string,
  code: string,
): Outcome {
  const { database } = session;
  // The delete code was printed by an earlier run, so typing it proves
  // nothing about who types (section 8.6). Once it matches, a fresh code is
  // shown and read on the controlling terminal (the console on Windows), as
  // for `lomet approve`, outside any transaction, and the delete ops carry
  // its mark. A code that does not match goes straight to confirmDelete,
  // which counts it.
  let context = session.context;
  if (deleteCodeMatches(session.context, id, code)) {
    const person = confirmCode(session, inputs, { kind: "delete", id });
    if (person.kind === "error") return refused(person.error);
    context = { ...session.context, confirmedBy: person.value };
  }
  // The texts of every card the stored plan could hold, read before the
  // purge removes them. After the commit, the cards that are gone are the
  // ones the plan held; only their texts are scrubbed from the view, so a
  // card the user kept is not taken for deleted text.
  const texts = textsOfCards(database, everyCardThatMayGo(session, id));
  const rewriteView = (earlier: readonly EditedViewFile[]): Result<void, unknown> => {
    // A text that a current Me card still holds (one the user chose to keep,
    // or a card with the same words) stays in the view with that card, so
    // it is not scrubbed, and it does not hold the delete open. The cost: a
    // short deleted text inside a longer kept card is not looked for anywhere
    // in the view, mine/ included. It is still in Lomet through that card.
    const kept = currentMeCardTexts(database);
    const deletedTexts = [...texts]
      .filter(([factId]) => readFact(database, factId) === undefined)
      .flatMap(([, cardTexts]) => cardTexts)
      .filter((deletedText) => !kept.some((keptText) => keptText.includes(deletedText)));
    // A view that is off is not ok: purge.ts decides whether it has old
    // pages to clean.
    return session.rewriteViewAfterDelete(deletedTexts, earlier);
  };
  const confirmed = confirmDelete(context, id, code, rewriteView);
  if (confirmed.kind === "error") {
    const problem = confirmed.error;
    switch (problem.kind) {
      case "no-code":
        return refused({ kind: "no-code", id });
      case "code-mismatch":
        return refused({ kind: "code-mismatch", id });
      case "code-expired":
        return refused({ kind: "code-expired", id });
      case "code-locked":
        return refused({ kind: "code-locked", id, wrongTries: DELETE_CODE_MAX_WRONG });
      case "plan-changed":
        return refused({ kind: "plan-changed", id });
      case "store":
        return { kind: "failed", error: storeError(session.dataDir, problem.error) };
    }
  }
  return report({
    kind: "deleted",
    deleted: confirmed.value,
    configPath: configPath(session),
    ...filesLeft(session, confirmed.value.finish),
  });
}

/**
 * The files a delete still waits for, as OS paths: those that hold the
 * text, split into the user's own and pages Lomet wrote (edited-files.ts,
 * `page`), and those Lomet cannot check.
 */
function filesLeft(
  session: CardSession,
  finish: FinishOutcome,
): Pick<DeleteLeftReport, "editedFiles" | "pageFiles" | "uncheckedFiles"> {
  const edited = finish.kind === "not-finished" ? finish.edited : [];
  const paths = (keep: (check: EditedFileCheck) => boolean): readonly string[] =>
    edited.filter(keep).map((check) => dataPath(session, check.file.path));
  return {
    editedFiles: paths((check) => check.found === "text" && check.file.page !== true),
    pageFiles: paths((check) => check.found === "text" && check.file.page === true),
    uncheckedFiles: paths((check) => check.found === "unknown"),
  };
}

/** The cards in the plan when every optional place is answered yes. */
function everyCardThatMayGo(session: CardSession, id: string): readonly string[] {
  const answers = new Map<string, boolean>();
  let plan = planDelete(session.database, id, answers);
  let question = plan === undefined ? undefined : nextQuestion(plan);
  while (question !== undefined) {
    answers.set(question.ref, true);
    plan = planDelete(session.database, id, answers);
    question = plan === undefined ? undefined : nextQuestion(plan);
  }
  return plan?.cards.map((card) => card.id) ?? [];
}

/**
 * `lomet delete --finish --confirm-checked <path>` (docs/memory-design.md
 * section 8.4). The path must name a file a delete waits on that Lomet cannot check now; then the
 * user types the file's name, and only then is the file dropped from the
 * record, an `attest` op written and the finish steps run (purge.ts's
 * confirmCheckedFile). Every refusal changes nothing.
 */
function runConfirmChecked(
  session: CardSession,
  typedPath: string,
  readLine: (prompt: string) => string | undefined,
): Outcome {
  const record = readPendingPurge(session.database);
  const waiting = record?.edited ?? [];
  // Every deleted card the record waits on, as the prompt counts them; the
  // confirm goes on only while this list is the same.
  const ops = record?.ops ?? [];
  const found = waitingFile(session, waiting, typedPath);
  if (found.kind === "none") return refused({ kind: "checked-not-waiting", path: typedPath });
  if (found.kind === "several") return refused({ kind: "checked-ambiguous", path: typedPath });
  const { file } = found;
  const filePath = dataPath(session, file.path);
  switch (session.checkRecordedFile(file)) {
    case "text":
      return refused({ kind: "checked-still-has-text", path: filePath });
    case "clean":
      return refused({ kind: "checked-now-clean", path: filePath });
    case "unknown":
      break;
  }
  const fileName = path.posix.basename(file.path);
  const typed = readLine(confirmCheckedPrompt(filePath, fileName, ops.length))?.trim() ?? "";
  if (typed === "") return refused({ kind: "checked-name-not-typed" });
  // The name as shown (escaped) counts too: a name with an invisible
  // character cannot be typed as it is.
  if (typed !== fileName.trim() && typed !== escapeHiddenCharacters(fileName).trim()) {
    return refused({ kind: "checked-name-mismatch", name: fileName });
  }
  // The file is checked again inside the write transaction: it may
  // have changed while the prompt waited. The lock is never held across
  // the prompt.
  const confirmed = confirmCheckedFile(
    session.context,
    { file, ops },
    (current) => session.checkRecordedFile(current),
    (edited) => session.rewriteViewAfterDelete([], edited),
  );
  if (confirmed.kind === "error") {
    switch (confirmed.error.kind) {
      case "not-waiting":
        return refused({ kind: "checked-not-waiting", path: typedPath });
      case "changed":
        return refused({ kind: "checked-record-changed" });
      case "still-has-text":
        return refused({ kind: "checked-still-has-text", path: filePath });
      case "now-clean":
        return refused({ kind: "checked-now-clean", path: filePath });
      case "store":
        return { kind: "failed", error: storeError(session.dataDir, confirmed.error.error) };
    }
  }
  const { finish, opId, logMayHoldText } = confirmed.value;
  return report({
    kind: "checked",
    filePath,
    opId,
    finish,
    configPath: configPath(session),
    ...filesLeft(session, finish),
    logHolds: logMayHoldText ? "text" : "fingerprints",
  });
}

type WaitingFile =
  | { readonly kind: "one"; readonly file: EditedViewFile }
  | { readonly kind: "none" }
  | { readonly kind: "several" };

/**
 * The entry `typedPath` names. A path as written wins over one as shown
 * escaped: escapeHiddenCharacters leaves a backslash as it is, so a file
 * named with a literal `\\u{200B}` is shown like one with a real U+200B.
 * When the escaped form still names more than one entry, none is taken.
 */
function waitingFile(
  session: CardSession,
  waiting: readonly EditedViewFile[],
  typedPath: string,
): WaitingFile {
  for (const shown of [false, true]) {
    const matches = waiting.filter((candidate) =>
      namesOf(session, candidate.path, shown).includes(typedPath),
    );
    const [only, second] = matches;
    if (second !== undefined) return { kind: "several" };
    if (only !== undefined) return { kind: "one", file: only };
  }
  return { kind: "none" };
}

/**
 * Every way the user may write a file a delete waits on: the data-dir path
 * as stored, or the full path as `lomet doctor` (POSIX or Windows joins) or
 * the delete's own steps show it; with `shown`, each as shown with hidden
 * characters escaped.
 */
function namesOf(session: CardSession, relative: string, shown: boolean): readonly string[] {
  const segments = relative.split("/");
  const plain = [
    relative,
    dataPath(session, relative),
    path.posix.join(session.dataDir, ...segments),
    path.win32.join(session.dataDir, ...segments),
  ];
  return shown ? plain.map(escapeHiddenCharacters) : plain;
}
