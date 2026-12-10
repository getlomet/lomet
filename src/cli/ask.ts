// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet ask`: the ask-back box in the terminal.
// It opens brain.db, runs the sweep (so a card pending for more than 30 days
// is archived, not asked about), then shows the box or takes one answer.
// The store is closed on every path. The other memory commands outside the
// card commands (`lomet morning`, `usage`, `view`, `where`, `changes`,
// `doctor`, `review`, `project`, `now` and `privacy`) open the store
// through the same withSweptStore, which uses the CLI's one opener in
// cli/open-memory.ts.

import { err, ok, type Result } from "../core/result.js";
import {
  answerAskItem,
  applyAskAnswer,
  openAskBox,
  readAskItem,
  type Answered,
  type AnswerError,
} from "../memory/ask-back.js";
import { readFact } from "../memory/fact-row.js";
import type { CardReach } from "../memory/reach.js";
import type { WriteContext } from "../memory/remember.js";
import { askAnsweredLines, askBoxLines, confirmRefusalLines, toolErrorLines } from "../messages.js";
import type { SearchSegmenter } from "../search/segment.js";
import type { OpenBrainError, Sqlite } from "../store/db.js";
import type { AskAction } from "./args.js";
import { openSweptStore, type OpenStoreError } from "./open-memory.js";
import {
  confirmWithTypedCode,
  inEditorTerminal,
  personAtKeyboard,
  type CardPreview,
  type ConfirmedBy,
  type ConfirmRefusal,
} from "./terminal-gate.js";
import type { StoreOpenReason, ToolError } from "./tool-error.js";
import { resolveUserView, type UserPlace } from "./user-layer.js";

/** What memory commands need from cli/main, which loads node:sqlite with a literal import(). */
export interface MemoryRuntime {
  /** Undefined when this Node has no node:sqlite. */
  readonly sqlite: Sqlite | undefined;
  /** The system's IANA time zone; it sets the local day for the cap. */
  readonly timeZone: string;
  /** Random bytes for ULIDs and for the delete and confirm codes. */
  readonly randomBytes: (length: number) => Uint8Array;
  /** Splits card text into search words, from this Node's ICU. */
  readonly segmenter: SearchSegmenter;
}

/** Where a memory command opens the store through withSweptStore. */
export interface StoreRequest {
  /** Absolute data dir, already resolved from LOMET_HOME or the home dir. */
  readonly dataDir: string;
  readonly platform: string;
  readonly memory: MemoryRuntime | undefined;
  readonly now: () => Date;
  /** How long a statement waits for another connection; the store default when left out. Tests shorten it. */
  readonly busyTimeoutMs?: number;
}

export interface AskInput extends StoreRequest {
  readonly action: AskAction;
  /** Where the command runs: the box holds Me and this place's project (section 10). */
  readonly place: UserPlace;
}

export interface AskOutput {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: 0 | 1 | 2;
  readonly stderrFirst?: boolean;
}

export function runAsk(input: AskInput): AskOutput {
  const { action } = input;
  // A yes is an approval: only a person at the keyboard gives it (section 10).
  if (
    action.kind === "answer" &&
    action.answer === "yes" &&
    personAtKeyboard(input.place.environment) === undefined
  ) {
    return errorOutput({
      code: "approve-needs-keyboard",
      id: action.factId,
      editorTerminal: inEditorTerminal(input.place.environment),
    });
  }
  const ran = withSweptStore(input, (context, timeZone, randomBytes) => {
    const view = resolveUserView(context.database, input.place.environment, input.place.cwd, {
      everyLayer: false,
      access: "read",
    });
    // Questions count as asked only when a person is there to read them.
    const someoneReads = personAtKeyboard(input.place.environment) !== undefined;
    const output =
      action.kind === "show"
        ? showBox(context, timeZone, action.all, view.reach, someoneReads)
        : action.answer === "yes"
          ? answerYes(context, action.factId, view.reach, (card) =>
              confirmWithTypedCode(input.place.environment, randomBytes, {
                kind: "ask-yes",
                id: card.id,
                card,
              }),
            )
          : answer(context, action.factId, "no", view.reach);
    if (view.warning.length === 0) return ok(output);
    return ok({
      ...output,
      stderr: `${view.warning.join("\n")}\n${output.stderr}`,
      stderrFirst: true,
    });
  });
  return ran.kind === "ok" ? ran.value : errorOutput(ran.error);
}

/**
 * Opens brain.db through cli/open-memory's openSweptStore (the open-time
 * sweep and the search index sync, as for `lomet mcp` and the card
 * commands), then runs `work` and closes the store on every path. `work`
 * also gets the runtime's random bytes, for a confirm code. A failure to
 * open, sweep or sync is a ToolError in the ask copy.
 */
export function withSweptStore<T>(
  request: StoreRequest,
  work: (
    context: WriteContext,
    timeZone: string,
    randomBytes: (length: number) => Uint8Array,
  ) => Result<T, ToolError>,
): Result<T, ToolError> {
  const { memory } = request;
  // No runtime means no node:sqlite either.
  if (memory === undefined) return err(openError(request.dataDir, { kind: "sqlite-unavailable" }));
  const opened = openSweptStore({
    dataDir: request.dataDir,
    platform: request.platform,
    sqlite: memory.sqlite,
    nowMs: () => request.now().getTime(),
    randomBytes: memory.randomBytes,
    segmenter: memory.segmenter,
    ...(request.busyTimeoutMs === undefined ? {} : { busyTimeoutMs: request.busyTimeoutMs }),
  });
  if (opened.kind === "error") return err(openError(request.dataDir, opened.error));
  const { context } = opened.value;
  try {
    return work(context, memory.timeZone, memory.randomBytes);
  } finally {
    context.database.close();
  }
}

/**
 * Runs a read in one transaction, so it sees one state of the store and a
 * SQLite error (busy after the timeout) comes back as a value. It takes the
 * write lock for that moment; the reads are short.
 */
export function readStore<T>(context: WriteContext, read: () => T): Result<T, ToolError> {
  const outcome = context.database.writeTransaction(read);
  return outcome.kind === "ok"
    ? ok(outcome.value)
    : err({ code: "store-failed", cause: outcome.error });
}

function showBox(
  context: WriteContext,
  timeZone: string,
  all: boolean,
  reach: CardReach,
  log: boolean,
): AskOutput {
  const opened = openAskBox(context, timeZone, reach, log);
  if (opened.kind === "error") {
    return errorOutput(
      opened.error.kind === "invalid-time-zone"
        ? { code: "invalid-time-zone", timeZone }
        : { code: "store-failed", cause: opened.error.error },
    );
  }
  return textOutput(askBoxLines(opened.value, { all }));
}

function answer(
  context: WriteContext,
  factId: string,
  choice: "yes" | "no",
  reach: CardReach,
): AskOutput {
  return answeredOutput(factId, answerAskItem(context, factId, choice, reach));
}

/**
 * A yes is an approval (section 10): the card is read with its version,
 * shown above the confirm code, and approved only while it still has that
 * version (`card-changed` otherwise). A card not in the box is said so
 * before any code. The code is asked outside any transaction.
 */
function answerYes(
  context: WriteContext,
  factId: string,
  reach: CardReach,
  confirm: (card: CardPreview) => Result<ConfirmedBy, ConfirmRefusal>,
): AskOutput {
  const read = readStore(context, () => {
    const item = readAskItem(context, factId, reach);
    const card = readFact(context.database, factId);
    return item.kind === "ok" && card !== undefined ? { item: item.value, card } : undefined;
  });
  if (read.kind === "error") return errorOutput(read.error);
  if (read.value === undefined) return errorOutput({ code: "not-in-box", id: factId });
  const { item, card } = read.value;
  const preview: CardPreview = {
    id: card.id,
    moment: "now",
    kind: card.kind,
    status: card.status,
    pinned: card.pinned,
    text: card.text,
  };
  const confirmed = confirm(preview);
  if (confirmed.kind === "error") {
    const lines = confirmRefusalLines(confirmed.error, {
      kind: "ask-yes",
      id: card.id,
      card: preview,
    });
    return { stdout: "", stderr: `${lines.join("\n")}\n`, exitCode: 1 };
  }
  const confirmedContext: WriteContext = { ...context, confirmedBy: confirmed.value };
  return answeredOutput(factId, applyAskAnswer(confirmedContext, item, "yes"));
}

function answeredOutput(factId: string, answered: Result<Answered, AnswerError>): AskOutput {
  if (answered.kind === "ok") return textOutput(askAnsweredLines(answered.value));
  switch (answered.error.kind) {
    case "not-in-box":
      return errorOutput({ code: "not-in-box", id: factId });
    case "correction-stale":
      return errorOutput({ code: "correction-stale", id: factId, reason: answered.error.reason });
    case "card-changed":
      return errorOutput({ code: "card-changed", id: factId });
    case "change-stale":
      return errorOutput({ code: "change-stale", id: factId, reason: answered.error.reason });
    case "store":
      return errorOutput({ code: "store-failed", cause: answered.error.error });
  }
}

/** The ask copy for an open that failed; the sweep and index sync fail as `store-failed`. */
function openError(dataDir: string, error: OpenStoreError): ToolError {
  const failed = (reason: StoreOpenReason): ToolError => ({
    code: "store-open-failed",
    path: dataDir,
    reason,
  });
  switch (error.kind) {
    case "sqlite-unavailable":
    case "fts5-unavailable":
      return failed(error.kind);
    case "data-fs":
      return failed("data-dir-failed");
    case "database":
      return failed(openReason(error.error));
    case "tidy":
      return { code: "store-failed", cause: error.error };
  }
}

function openReason(error: OpenBrainError): StoreOpenReason {
  switch (error.kind) {
    case "data-fs":
      return "data-dir-failed";
    case "open-failed":
    case "wal-unavailable":
    case "newer-schema":
    case "migration-failed":
      return error.kind;
  }
}

function textOutput(lines: readonly string[]): AskOutput {
  return { stdout: `${lines.join("\n")}\n`, stderr: "", exitCode: 0 };
}

function errorOutput(error: ToolError): AskOutput {
  // A refused answer is not a tool failure: the box ran, the answer was not taken.
  const exitCode =
    error.code === "not-in-box" ||
    error.code === "approve-needs-keyboard" ||
    error.code === "card-changed" ||
    error.code === "correction-stale" ||
    error.code === "change-stale"
      ? 1
      : 2;
  return { stdout: "", stderr: `${toolErrorLines(error).join("\n")}\n`, exitCode };
}
