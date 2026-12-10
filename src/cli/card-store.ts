// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Opens the memory for one card command through cli/open-memory.ts (the
// data dir, config.toml, brain.db, the sweep and the search index sync that
// run on every open), and maps its errors to the card commands' copy. Also
// rewrites the markdown view after a write commits.

import * as path from "node:path";
import { err, ok, type Result } from "../core/result.js";
import { MEMORY_CONFIG_FILE, type ViewConfig } from "../config/memory-config.js";
import type { DataFs } from "../fs/data-fs.js";
import {
  checkRecordedFile,
  refreshMarkdownView,
  rewriteViewForDelete,
  viewFolderHoldsFiles,
  type MarkdownViewDeps,
} from "../memory/markdown-view.js";
import type { DeleteContext, EditedViewFile, ViewNotClean, ViewOff } from "../memory/purge.js";
import type { WriteContext } from "../memory/remember.js";
import { isoTime } from "../memory/types.js";
import { viewKeySource } from "../memory/view-key.js";
import type { Database, OpenBrainError, TransactionError } from "../store/db.js";
import type { ViewProblem } from "./card-report.js";
import { openMemory, type OpenMemoryError, type OpenMemoryInputs } from "./open-memory.js";
import type { StoreProblem, ToolError } from "./tool-error.js";

/** The folder A2 names for backups; Lomet never deletes what is in it. */
export const BACKUPS_DIR = "backups";

export type CardStoreInputs = OpenMemoryInputs;

export type ViewRefreshOutcome =
  | { readonly kind: "ok" }
  /** The view is turned off, so nothing was written; `filesOnDisk` as in purge.ts's ViewOff. */
  | { readonly kind: "view-off"; readonly filesOnDisk: boolean }
  | { readonly kind: "failed"; readonly problem: ViewProblem };

export interface CardSession {
  readonly dataDir: string;
  readonly database: Database;
  readonly context: DeleteContext;
  /** Rewrites the markdown view after a commit. */
  refreshView(): ViewRefreshOutcome;
  /**
   * The view step of a delete: rewrites the view without `deletedTexts`,
   * and says whether a page could not be written or a file the user edited
   * may still hold the text (markdown-view.ts's rewriteViewForDelete). The
   * view HMAC key is created in the data dir on first need.
   */
  rewriteViewAfterDelete(
    deletedTexts: readonly string[],
    earlier: readonly EditedViewFile[],
  ): Result<void, ViewOff | ViewNotClean>;
  /**
   * One file a delete waits on, as the next finish step would find it
   * (markdown-view.ts's checkRecordedFile). Never creates the view key.
   */
  checkRecordedFile(file: EditedViewFile): "text" | "unknown" | "clean";
  close(): void;
}

export function openCardStore(inputs: CardStoreInputs): Result<CardSession, ToolError> {
  const opened = openMemory(inputs);
  if (opened.kind === "error") return err(openError(opened.error));
  const { dataDir, dataFs, config, context: writeContext } = opened.value;
  const { database } = writeContext;
  const context: DeleteContext = { ...writeContext, randomBytes: inputs.randomBytes };
  return ok({
    dataDir,
    database,
    context,
    refreshView: () => refreshView({ context, dataFs, config: config.view }),
    rewriteViewAfterDelete: (deletedTexts, earlier) =>
      rewriteViewForDelete(
        viewDeps({ context, dataFs, config: config.view }),
        deletedTexts,
        earlier,
        viewKeySource(dataFs, inputs.randomBytes),
      ),
    checkRecordedFile: (file) => checkRecordedFile({ dataFs }, file, viewKeySource(dataFs)),
    close: () => {
      database.close();
    },
  });
}

function openError(error: OpenMemoryError): ToolError {
  switch (error.kind) {
    case "data-dir-path":
      return error.error.kind === "no-home-dir"
        ? { code: "no-home-dir" }
        : { code: "relative-env-path", variable: "LOMET_HOME", value: error.error.value };
    case "config":
      return error.error;
    case "sqlite-unavailable":
      return { code: "sqlite-unavailable" };
    case "fts5-unavailable":
      return { code: "fts5-unavailable" };
    case "data-fs":
      return { code: "store-unavailable", path: error.dataDir, problem: "data-dir" };
    case "database":
      return { code: "store-unavailable", path: error.dataDir, problem: openProblem(error.error) };
    case "tidy":
      return storeError(error.dataDir, error.error);
  }
}

/** A store error after the open, for a command that could not run. */
export function storeError(dataDir: string, error: TransactionError): ToolError {
  return { code: "store-unavailable", path: dataDir, problem: transactionProblem(error) };
}

export function backupsPath(session: Pick<CardSession, "dataDir">): string {
  return path.join(session.dataDir, BACKUPS_DIR);
}

/** config.toml in the data dir (LOMET_HOME, or ~/.lomet), for copy that names it. */
export function configPath(session: Pick<CardSession, "dataDir">): string {
  return path.join(session.dataDir, MEMORY_CONFIG_FILE);
}

/** A POSIX path relative to the data dir, as a path on this OS, for copy that names it. */
export function dataPath(session: Pick<CardSession, "dataDir">, relative: string): string {
  return path.join(session.dataDir, ...relative.split("/"));
}

interface ViewDeps {
  readonly context: WriteContext;
  readonly dataFs: DataFs;
  readonly config: ViewConfig;
}

function viewDeps(deps: ViewDeps): MarkdownViewDeps {
  const { context } = deps;
  return {
    database: context.database,
    dataFs: deps.dataFs,
    config: deps.config,
    now: () => isoTime(context.nowMs()),
    newId: context.newId,
    segmenter: context.segmenter,
  };
}

function refreshView(deps: ViewDeps): ViewRefreshOutcome {
  const outcome = refreshMarkdownView(viewDeps(deps));
  if (outcome.kind === "disabled") {
    return { kind: "view-off", filesOnDisk: viewFolderHoldsFiles(deps) };
  }
  const { failures, storeErrors } = outcome.report;
  if (failures.length === 0 && storeErrors.length === 0) return { kind: "ok" };
  return {
    kind: "failed",
    problem: { failures: failures.length, storeErrors: storeErrors.length },
  };
}

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

function transactionProblem(error: TransactionError): StoreProblem {
  if (error.kind === "rollback-failed") return "failed";
  // The low byte of an extended result code is the primary code.
  const primary = error.errcode & 0xff;
  return primary === SQLITE_BUSY || primary === SQLITE_LOCKED ? "busy" : "failed";
}

function openProblem(error: OpenBrainError): StoreProblem {
  switch (error.kind) {
    case "data-fs":
      return "data-dir";
    case "open-failed":
      // Busy past the timeout (the WAL switch of a new file) is a lock, not
      // a damaged file; anything else may be a file that is no database.
      return transactionProblem(error.failure) === "busy" ? "busy" : "open-failed";
    case "wal-unavailable":
      return "wal-unavailable";
    case "newer-schema":
      return "newer-schema";
    case "migration-failed":
      return transactionProblem(error.failure);
  }
}
