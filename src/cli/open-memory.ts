// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The one way the CLI opens the memory (docs/memory-design.md A2, A4), used
// by every memory command and `lomet mcp`: brain.db, then the open-time
// sweep (archive pending items older than 30 days, prune prompts older than
// 24 hours, clear a stray purge_gate row) and the search index sync with
// this Node's segmenter and ICU. openMemory also resolves the data dir and
// reads config.toml first. Each command turns the error into its own
// ToolError.

import * as path from "node:path";
import {
  DEFAULT_MEMORY_CONFIG,
  MAX_MEMORY_CONFIG_BYTES,
  MEMORY_CONFIG_FILE,
  parseMemoryConfig,
  type MemoryConfig,
} from "../config/memory-config.js";
import { err, ok, type Result } from "../core/result.js";
import { createUlidFactory } from "../core/ulid.js";
import { resolveDataDir, type DataDirError } from "../fs/data-dir.js";
import { openDataFs, readDataFile, type DataFs, type DataFsError } from "../fs/data-fs.js";
import type { WriteContext } from "../memory/remember.js";
import { sweep } from "../memory/sweep.js";
import type { Environment } from "../output/env.js";
import { syncSearchIndex } from "../search/fts.js";
import type { SearchSegmenter } from "../search/segment.js";
import {
  checkFullTextSearch,
  DEFAULT_BUSY_TIMEOUT_MS,
  openBrainDatabase,
  type OpenBrainError,
  type Sqlite,
  type TransactionError,
} from "../store/db.js";
import type { ToolError } from "./tool-error.js";

/** What opening brain.db needs from cli/main, which loads node:sqlite. */
export interface StoreRuntime {
  /** Undefined when this Node has no node:sqlite. */
  readonly sqlite: Sqlite | undefined;
  readonly nowMs: () => number;
  readonly randomBytes: (length: number) => Uint8Array;
  readonly segmenter: SearchSegmenter;
}

export interface OpenMemoryInputs extends StoreRuntime {
  readonly environment: Environment;
}

/** Where openSweptStore opens brain.db, for a command that resolved the data dir itself. */
export interface OpenStoreInputs extends StoreRuntime {
  /** Absolute data dir, already resolved from LOMET_HOME or the home dir. */
  readonly dataDir: string;
  readonly platform: string;
  /** How long a statement waits for another connection; the store default when left out. Tests shorten it. */
  readonly busyTimeoutMs?: number;
}

export interface OpenedStore {
  readonly dataFs: DataFs;
  /** Closed by the caller when the command ends. */
  readonly context: WriteContext;
}

export interface OpenedMemory extends OpenedStore {
  readonly dataDir: string;
  readonly config: MemoryConfig;
}

export type OpenStoreError =
  | { readonly kind: "sqlite-unavailable" }
  /** This node:sqlite has no FTS5 with trigrams and secure-delete. */
  | { readonly kind: "fts5-unavailable" }
  | { readonly kind: "data-fs"; readonly dataDir: string; readonly error: DataFsError }
  | { readonly kind: "database"; readonly dataDir: string; readonly error: OpenBrainError }
  /** The sweep or the search index sync failed; brain.db is closed again. */
  | { readonly kind: "tidy"; readonly dataDir: string; readonly error: TransactionError };

export type OpenMemoryError =
  | { readonly kind: "data-dir-path"; readonly error: DataDirError }
  /** config.toml could not be read or is not valid. */
  | { readonly kind: "config"; readonly error: ToolError }
  | OpenStoreError;

/**
 * The data dir, config.toml, then openSweptStore. `lomet mcp` and the card
 * commands open the memory through this.
 */
export function openMemory(inputs: OpenMemoryInputs): Result<OpenedMemory, OpenMemoryError> {
  const { env, platform, homeDir } = inputs.environment;
  const resolved = resolveDataDir({ env, platform, homeDir });
  if (resolved.kind === "error") return err({ kind: "data-dir-path", error: resolved.error });
  const dataDir = resolved.value;

  const config = readMemoryConfig(dataDir, platform);
  if (config.kind === "error") return err({ kind: "config", error: config.error });
  const opened = openSweptStore({
    sqlite: inputs.sqlite,
    nowMs: inputs.nowMs,
    randomBytes: inputs.randomBytes,
    segmenter: inputs.segmenter,
    dataDir,
    platform,
  });
  if (opened.kind === "error") return opened;
  return ok({ ...opened.value, dataDir, config: config.value });
}

/**
 * The one place the CLI opens brain.db for a memory command: node:sqlite,
 * the data folder, brain.db, then the open-time sweep and the search index
 * sync. openMemory calls it, and so do the memory commands that read no
 * config.toml, through withSweptStore (cli/ask.ts). Only the hook
 * (cli/hook.ts) keeps its own open, which by design runs no sweep.
 */
export function openSweptStore(inputs: OpenStoreInputs): Result<OpenedStore, OpenStoreError> {
  const { dataDir, sqlite } = inputs;
  // Before openDataFs, which creates the data dir: a Node without
  // node:sqlite leaves no empty ~/.lomet behind.
  if (sqlite === undefined) return err({ kind: "sqlite-unavailable" });
  // Node 22.13 to 22.15 have node:sqlite without FTS5. Without this check the
  // migration, or the index sync of an existing memory, fails with SQLite's
  // "no such module: fts5" and words about the memory folder.
  if (checkFullTextSearch(sqlite).kind === "error") return err({ kind: "fts5-unavailable" });
  const dataFs = openDataFs(dataDir, inputs.platform);
  if (dataFs.kind === "error") return err({ kind: "data-fs", dataDir, error: dataFs.error });

  const database = openBrainDatabase(
    sqlite,
    dataFs.value,
    inputs.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS,
  );
  if (database.kind === "error") return err({ kind: "database", dataDir, error: database.error });

  const context: WriteContext = {
    database: database.value,
    nowMs: inputs.nowMs,
    newId: createUlidFactory({ nowMs: inputs.nowMs, randomBytes: inputs.randomBytes }),
    segmenter: inputs.segmenter,
  };
  const tidied = tidy(context);
  if (tidied.kind === "error") {
    context.database.close();
    return err({ kind: "tidy", dataDir, error: tidied.error });
  }
  return ok({ dataFs: dataFs.value, context });
}

function tidy(context: WriteContext): Result<void, TransactionError> {
  const swept = sweep(context);
  if (swept.kind === "error") return err(swept.error);
  const synced = syncSearchIndex(context.database, context.segmenter);
  if (synced.kind === "error") return err(synced.error);
  return ok(undefined);
}

/** Reads config.toml in the data dir; a missing file gives the defaults. `lomet doctor` and `lomet where` read it too. */
export function readMemoryConfig(
  dataDir: string,
  platform: string,
): Result<MemoryConfig, ToolError> {
  const read = readDataFile(dataDir, MEMORY_CONFIG_FILE, MAX_MEMORY_CONFIG_BYTES);
  const shownPath = (platform === "win32" ? path.win32 : path.posix).join(
    dataDir,
    MEMORY_CONFIG_FILE,
  );
  if (read.kind === "error") {
    const reason =
      read.error.kind === "too-large" || read.error.kind === "not-utf8"
        ? read.error.kind
        : read.error.kind === "not-a-file"
          ? "not-a-file"
          : "unreadable";
    return err({ code: "file-read-failed", path: shownPath, reason });
  }
  if (read.value.kind === "missing") return ok(DEFAULT_MEMORY_CONFIG);
  const parsed = parseMemoryConfig(read.value.text);
  if (parsed.kind === "error") {
    return err({ code: "memory-config", path: shownPath, problems: parsed.error });
  }
  return ok(parsed.value);
}
