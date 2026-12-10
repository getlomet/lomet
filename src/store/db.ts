// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The only module that imports node:sqlite (docs/memory-design.md A1, A4,
// A15). Every process opens brain.db itself: WAL, busy_timeout 5000 (less
// for the Claude Code hooks), foreign keys on, secure_delete on (A14), and
// every write inside BEGIN IMMEDIATE. SQLite errors become values at the transaction boundary.
//
// node:sqlite is loaded only by the literal import() in loadSqlite, never
// by a static import. Node 22 prints its ExperimentalWarning when the
// module loads, and a static import would load it while the ESM graph is
// evaluated, before cli/main can install the filter for that warning.

import type * as NodeSqlite from "node:sqlite";
import { err, ok, type Result } from "../core/result.js";
import { BRAIN_DB_FILE, VIEW_HMAC_KEY_FILE } from "../fs/data-dir.js";
import type { DataFs, DataFsError } from "../fs/data-fs.js";
import { migrate, type MigrateError } from "./migrations.js";

/** How long one statement waits for another connection's lock by default. */
export const DEFAULT_BUSY_TIMEOUT_MS = 5000;

/** The longest single pause between two tries of the WAL switch. */
const WAL_SWITCH_MAX_PAUSE_MS = 50;

/** SQLITE_BUSY; the low byte of an extended result code is the primary code. */
const SQLITE_BUSY = 5;

/** Blocks the thread for `ms`; openDatabase is synchronous, like the rest of the store. */
export type PauseSync = (ms: number) => void;

const pauseSync: PauseSync = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

type DatabaseSync = NodeSqlite.DatabaseSync;

/** The loaded node:sqlite binding. Only loadSqlite makes one. */
export interface Sqlite {
  readonly DatabaseSync: typeof NodeSqlite.DatabaseSync;
}

/** This Node has no node:sqlite (older than the 22.16 floor in engines). */
export interface SqliteUnavailable {
  readonly kind: "sqlite-unavailable";
  readonly cause: unknown;
}

/**
 * Loads node:sqlite. cli/main must install its warning filter before the
 * first call. `importSqlite` exists for tests; the default is the one
 * literal import() of the module in src.
 */
export async function loadSqlite(
  importSqlite: () => Promise<Sqlite> = () => import("node:sqlite"),
): Promise<Result<Sqlite, SqliteUnavailable>> {
  try {
    const module = await importSqlite();
    return ok({ DatabaseSync: module.DatabaseSync });
  } catch (error) {
    return err({ kind: "sqlite-unavailable", cause: error });
  }
}

/** This node:sqlite has no FTS5, or no FTS5 trigram tokenizer or secure-delete. */
export interface FullTextSearchUnavailable {
  readonly kind: "fts5-unavailable";
  readonly cause: unknown;
}

/**
 * Whether this node:sqlite has the full-text search the schema needs
 * (migrations.ts): FTS5 with the trigram tokenizer and secure-delete. Node
 * 22.16 and later have them; Node 22.13 to 22.15 have node:sqlite without
 * FTS5, and a Node embedded in another app, such as Claude Desktop's, may
 * lack them too. The migration would then fail with words about the memory
 * folder instead. Tried on a throwaway in-memory database.
 */
export function checkFullTextSearch(sqlite: Sqlite): Result<void, FullTextSearchUnavailable> {
  let database: DatabaseSync | undefined;
  try {
    database = new sqlite.DatabaseSync(":memory:");
    database.exec(
      [
        "CREATE VIRTUAL TABLE probe USING fts5 (text, tokenize = 'trigram');",
        "INSERT INTO probe (probe, rank) VALUES ('secure-delete', 1);",
      ].join("\n"),
    );
    return ok(undefined);
  } catch (error) {
    return err({ kind: "fts5-unavailable", cause: error });
  } finally {
    database?.close();
  }
}

export type SqlValue = null | number | bigint | string | Uint8Array;
export type SqlRow = Readonly<Record<string, SqlValue>>;

/** A SQLite error, kept whole. Never shown to the AI (memory-design section 5). */
export interface SqliteFailure {
  readonly kind: "sqlite-error";
  /** The extended SQLite result code, for example 1811 for a trigger abort. */
  readonly errcode: number;
  readonly errstr: string;
  readonly message: string;
}

export type TransactionError =
  | SqliteFailure
  /** The rollback failed too; the connection is closed and must be reopened. */
  | {
      readonly kind: "rollback-failed";
      readonly cause: SqliteFailure;
      readonly rollback: SqliteFailure;
    };

export interface Database {
  /** Runs SQL without parameters or results: schema and pragmas. */
  exec(sql: string): void;
  /** Runs one statement and returns the number of changed rows. */
  run(sql: string, params?: readonly SqlValue[]): number;
  get(sql: string, params?: readonly SqlValue[]): SqlRow | undefined;
  all(sql: string, params?: readonly SqlValue[]): readonly SqlRow[];
  /**
   * Runs `work` inside BEGIN IMMEDIATE. Commits when it returns and rolls
   * back when it throws. A SQLite error (busy after the timeout, a
   * constraint, a trigger abort) comes back as a value; any other throw is a
   * bug and propagates after the rollback. `work` must be synchronous.
   * Transactions do not nest.
   */
  writeTransaction<T>(work: () => T): Result<T, TransactionError>;
  /**
   * Copies the whole WAL into the database file and truncates the WAL to
   * zero bytes, so content deleted by a committed transaction is no longer
   * in `brain.db-wal` (A14, memory-design section 8). Waits up to the busy
   * timeout for readers. Never call it inside a write transaction.
   */
  checkpointTruncate(): Result<void, CheckpointError>;
  /** Closes the connection; a second call does nothing. */
  close(): void;
}

export type CheckpointError =
  /**
   * Another connection kept reading, so the WAL could not be fully copied
   * or truncated. The WAL may still hold deleted content; retry later.
   */
  | {
      readonly kind: "checkpoint-busy";
      readonly walFrames: number;
      readonly checkpointedFrames: number;
    }
  | SqliteFailure;

export type DatabaseLocation =
  { readonly kind: "memory" } | { readonly kind: "file"; readonly path: string };

export type OpenError =
  | { readonly kind: "open-failed"; readonly failure: SqliteFailure }
  /** The file system refused WAL (some network file systems do). */
  | { readonly kind: "wal-unavailable"; readonly journalMode: string }
  | MigrateError;

/**
 * Opens, configures and migrates a database. `busyTimeoutMs` is how long
 * each statement waits for another connection's lock; the Claude Code hooks
 * pass a shorter one, so a busy database cannot run them into their timeout.
 * `pause` exists for tests; the default blocks the thread.
 */
export function openDatabase(
  binding: Sqlite,
  location: DatabaseLocation,
  busyTimeoutMs: number = DEFAULT_BUSY_TIMEOUT_MS,
  pause: PauseSync = pauseSync,
): Result<Database, OpenError> {
  // It goes into the PRAGMA text, so anything but a whole number is a bug.
  if (!Number.isSafeInteger(busyTimeoutMs) || busyTimeoutMs < 0)
    throw new RangeError(`busy timeout must be a whole number of ms: ${String(busyTimeoutMs)}`);
  let sqlite: DatabaseSync;
  try {
    sqlite = new binding.DatabaseSync(location.kind === "memory" ? ":memory:" : location.path, {
      enableForeignKeyConstraints: true,
    });
  } catch (error) {
    return err({ kind: "open-failed", failure: sqliteFailure(error) });
  }
  let journalMode: unknown;
  try {
    journalMode = switchToWal(sqlite, busyTimeoutMs, pause);
    sqlite.exec(`PRAGMA busy_timeout = ${String(busyTimeoutMs)}`);
    sqlite.exec("PRAGMA foreign_keys = ON");
    // secure_delete is per connection and off by default, so every open
    // sets it: any connection that deletes must zero what it frees (A14).
    sqlite.exec("PRAGMA secure_delete = ON");
  } catch (error) {
    // A file that is not a database fails here, on the first read.
    const failure = sqliteFailure(error);
    sqlite.close();
    return err({ kind: "open-failed", failure });
  }
  // SQLite keeps the old mode, without an error, when WAL is not possible.
  if (location.kind === "file" && journalMode !== "wal") {
    sqlite.close();
    return err({ kind: "wal-unavailable", journalMode: String(journalMode) });
  }
  const database = wrap(sqlite);
  let migrated: Result<unknown, MigrateError> | undefined;
  try {
    migrated = migrate(database);
  } finally {
    // A throw from migrate is a bug, but the handle and its lock still go.
    if (migrated?.kind !== "ok") database.close();
  }
  return migrated.kind === "ok" ? ok(database) : migrated;
}

export type OpenBrainError = OpenError | { readonly kind: "data-fs"; readonly error: DataFsError };

/**
 * Opens `brain.db` in the data dir. data-fs creates it with mode 0600
 * before SQLite opens it, because SQLite would create it 0644 and give the
 * WAL and shared-memory files the same mode. A WAL or shared-memory file
 * left over from a crash keeps its own mode, so it is narrowed too, and so
 * is the view HMAC key.
 */
export function openBrainDatabase(
  binding: Sqlite,
  dataFs: DataFs,
  busyTimeoutMs: number = DEFAULT_BUSY_TIMEOUT_MS,
): Result<Database, OpenBrainError> {
  const prepared = dataFs.ensurePrivateFile(BRAIN_DB_FILE);
  if (prepared.kind === "error") return err({ kind: "data-fs", error: prepared.error });
  for (const suffix of ["-wal", "-shm"]) {
    const narrowed = dataFs.narrowIfPresent(`${BRAIN_DB_FILE}${suffix}`);
    if (narrowed.kind === "error") return err({ kind: "data-fs", error: narrowed.error });
  }
  // The view HMAC key (memory-design section 5) is created 0600; one widened
  // by hand is narrowed back here. A key file Lomet cannot narrow is no
  // reason to refuse the memory, so its error does not stop the open: a
  // link or a folder is never used as a key (view-key.ts), and a regular file
  // Lomet cannot chmod (another user's) is still used, while doctor, which
  // reads the mode itself, warns and gives the chmod step.
  dataFs.narrowIfPresent(VIEW_HMAC_KEY_FILE);
  return openDatabase(binding, { kind: "file", path: prepared.value }, busyTimeoutMs);
}

/**
 * Sets journal_mode = WAL and returns the mode SQLite reports. Lomet makes
 * brain.db as an empty file, so the first opens of a new data dir find it in
 * the rollback-journal mode, and the switch must write to it. When two
 * processes switch at once, each holds a read lock the other's write needs;
 * SQLite then answers SQLITE_BUSY at once, without calling the busy handler,
 * to avoid a deadlock. The busy_timeout would never be used, and the second
 * `lomet mcp` of a session would fail to start. So the switch runs with no
 * busy handler and this loop does the waiting: it tries again after short
 * pauses until they add up to `busyTimeoutMs`, the same budget the busy
 * handler would have had. Once the other process has switched, the file is
 * in WAL mode and the next try needs no write. Any other error, or busy
 * after the whole budget, goes to the caller.
 */
function switchToWal(sqlite: DatabaseSync, busyTimeoutMs: number, pause: PauseSync): unknown {
  sqlite.exec("PRAGMA busy_timeout = 0");
  let waitedMs = 0;
  for (let pauseMs = 1; ; pauseMs = Math.min(pauseMs * 2, WAL_SWITCH_MAX_PAUSE_MS)) {
    try {
      return sqlite.prepare("PRAGMA journal_mode = WAL").get()?.journal_mode;
    } catch (error) {
      if (!isSqliteError(error) || (error.errcode & 0xff) !== SQLITE_BUSY) throw error;
      if (waitedMs >= busyTimeoutMs) throw error;
    }
    const thisPauseMs = Math.min(pauseMs, busyTimeoutMs - waitedMs);
    pause(thisPauseMs);
    waitedMs += thisPauseMs;
  }
}

function wrap(sqlite: DatabaseSync): Database {
  // Lomet's own flag, not node:sqlite's isTransaction (there from Node
  // 22.16, the floor): it stays readable after close() and counts only the
  // transactions writeTransaction began.
  let inTransaction = false;
  let open = true;
  const close = (): void => {
    if (!open) return;
    open = false;
    sqlite.close();
  };
  const rollback = (): Result<void, SqliteFailure> => {
    // After some errors (SQLITE_FULL, SQLITE_IOERR, among others) SQLite has
    // rolled the transaction back itself, and a ROLLBACK would fail and close
    // a connection that is fine. Work that ended the transaction itself (a
    // COMMIT inside it, which is a programmer error) lands here too: its
    // error comes back as a plain one, though its writes were committed.
    if (!sqlite.isTransaction) return ok(undefined);
    try {
      sqlite.exec("ROLLBACK");
      return ok(undefined);
    } catch (error) {
      return err(sqliteFailure(error));
    }
  };
  const fail = (cause: SqliteFailure): Result<never, TransactionError> => {
    const rolledBack = rollback();
    if (rolledBack.kind === "ok") return err(cause);
    // The connection may still hold the write lock inside a transaction it
    // cannot end, so it is closed and the caller must reopen.
    close();
    return err({ kind: "rollback-failed", cause, rollback: rolledBack.error });
  };
  return {
    exec: (sql) => {
      sqlite.exec(sql);
    },
    run: (sql, params = []) => Number(sqlite.prepare(sql).run(...params).changes),
    get: (sql, params = []) => sqlite.prepare(sql).get(...params),
    all: (sql, params = []) => sqlite.prepare(sql).all(...params),
    writeTransaction: <T>(work: () => T): Result<T, TransactionError> => {
      if (inTransaction) throw new Error("write transactions do not nest");
      try {
        sqlite.exec("BEGIN IMMEDIATE");
      } catch (error) {
        return err(sqliteFailure(error));
      }
      inTransaction = true;
      try {
        const value = work();
        if (isThenable(value)) throw new TypeError("write transaction work must be synchronous");
        sqlite.exec("COMMIT");
        return ok(value);
      } catch (error) {
        if (!isSqliteError(error)) {
          // A bug: it propagates whole, and a connection that cannot roll
          // back is closed, as in fail().
          if (rollback().kind === "error") close();
          throw error;
        }
        return fail(sqliteFailure(error));
      } finally {
        inTransaction = false;
      }
    },
    checkpointTruncate: () => {
      if (inTransaction) throw new Error("checkpoint inside a write transaction");
      let row: SqlRow | undefined;
      try {
        row = sqlite.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
      } catch (error) {
        return err(sqliteFailure(error));
      }
      const busy = row?.busy;
      const walFrames = row?.log;
      const checkpointedFrames = row?.checkpointed;
      if (
        typeof busy !== "number" ||
        typeof walFrames !== "number" ||
        typeof checkpointedFrames !== "number"
      ) {
        throw new Error("PRAGMA wal_checkpoint returned no row");
      }
      // A finished TRUNCATE reports 0 frames left; an in-memory database,
      // which has no WAL, reports -1.
      if (busy !== 0 || walFrames > 0) {
        return err({ kind: "checkpoint-busy", walFrames, checkpointedFrames });
      }
      return ok(undefined);
    },
    close,
  };
}

interface NodeSqliteError extends Error {
  readonly code: "ERR_SQLITE_ERROR";
  readonly errcode: number;
  readonly errstr: string;
}

function isSqliteError(error: unknown): error is NodeSqliteError {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "ERR_SQLITE_ERROR" &&
    "errcode" in error &&
    typeof error.errcode === "number" &&
    "errstr" in error &&
    typeof error.errstr === "string"
  );
}

/** Converts a node:sqlite error; rethrows anything else, which is a bug. */
function sqliteFailure(error: unknown): SqliteFailure {
  if (!isSqliteError(error)) throw error;
  return {
    kind: "sqlite-error",
    errcode: error.errcode,
    errstr: error.errstr,
    message: error.message,
  };
}

function isThenable(value: unknown): boolean {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}
