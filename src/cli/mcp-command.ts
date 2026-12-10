// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet mcp`: opens the memory, tidies it, and
// serves the MCP tools over stdio until stdin closes.
//
// Every process that opens the store runs the sweep (archive pending items
// older than 30 days, prune prompts older than 24 hours, clear a stray
// purge_gate row) and syncs the search indexes with this Node's
// segmenter and ICU before it serves anything; cli/open-memory.ts does
// both, for the card commands too. After each change an AI
// client makes, the markdown view is written again.
//
// A write whose rollback fails leaves the connection closed (store/db.ts).
// The server then answers the request in flight with an internal error,
// writes the storeClosed lines to stderr and exits 2. Nothing restarts it:
// the user reconnects it in the client or starts a new session.
//
// No `process` here: cli/main passes the streams, the clock, the random
// source and what this Node offers for Thai.

import {
  MCP_START_FAILED_LINES,
  MCP_STDERR_TEXT,
  projectEnvUnknownLines,
  toolErrorLines,
} from "../messages.js";
import type { MemoryConfig } from "../config/memory-config.js";
import type { Result } from "../core/result.js";
import type { DataFs } from "../fs/data-fs.js";
import { createMcpServer, serveStdio, type McpStdio } from "../mcp/server.js";
import { createBrain, type BrainSession } from "../memory/brain.js";
import { sessionLayer, type CurrentProject } from "../memory/current-project.js";
import { ME_ONLY } from "../memory/visible.js";
import { refreshMarkdownView } from "../memory/markdown-view.js";
import type { WriteContext } from "../memory/remember.js";
import { isoTime } from "../memory/types.js";
import type { Environment } from "../output/env.js";
import { createSearchSegmenter, type SegmenterSource } from "../search/segment.js";
import {
  checkFullTextSearch,
  loadSqlite,
  type Database,
  type FullTextSearchUnavailable,
  type OpenBrainError,
  type Sqlite,
  type SqliteUnavailable,
  type TransactionError,
} from "../store/db.js";
import { VERSION } from "../version.js";
import { envPathError, type CliOutput } from "./app.js";
import { openMemory, type OpenMemoryError } from "./open-memory.js";
import { resolveSessionProject } from "./session-project.js";
import type { ToolError } from "./tool-error.js";

export interface McpCommandInput {
  readonly environment: Environment;
  /**
   * The folder the server was started in (`process.cwd()`). With
   * LOMET_PROJECT it picks the session's project (memory-design section 9).
   */
  readonly cwd: string;
  readonly stdio: McpStdio;
  /** Writes to stderr while serving. Never given card text. */
  readonly writeStderr: (text: string) => void;
  /** The clock, in milliseconds since the epoch. */
  readonly nowMs: () => number;
  /** Random bytes for ids. */
  readonly randomBytes: (length: number) => Uint8Array;
  /** Intl.Segmenter and process.versions.icu (src/search/segment.ts). */
  readonly segmenterSource: SegmenterSource;
  /**
   * `--me-only`: the session reads and writes Me only, whatever LOMET_PROJECT
   * and `cwd` say. The Claude Desktop extension passes it: Desktop does not
   * tell Lomet which folder is open, and its working folder may lie inside a
   * project's folder (one made in the home folder, say).
   */
  readonly meOnly?: boolean;
  /** store/db's loadSqlite; tests may stand in a failing one. */
  readonly loadSqlite?: () => Promise<Result<Sqlite, SqliteUnavailable>>;
  /** store/db's checkFullTextSearch; tests may stand in a failing one. */
  readonly checkFullTextSearch?: (sqlite: Sqlite) => Result<void, FullTextSearchUnavailable>;
}

function failed(error: ToolError): CliOutput {
  return { stdout: "", stderr: `${toolErrorLines(error).join("\n")}\n`, exitCode: 2 };
}

/** This Node lacks what the memory needs; LOMET_DEBUG=1 adds the cause. */
function cannotStart(
  problem: SqliteUnavailable | FullTextSearchUnavailable,
  debug: boolean,
): CliOutput {
  const lines: string[] = [...MCP_START_FAILED_LINES[problem.kind]];
  if (debug) {
    const { cause } = problem;
    lines.push(cause instanceof Error ? (cause.stack ?? cause.message) : String(cause));
  }
  return { stdout: "", stderr: `${lines.join("\n")}\n`, exitCode: 2 };
}

export async function runMcpCommand(input: McpCommandInput): Promise<CliOutput> {
  const debug = input.environment.env.LOMET_DEBUG === "1";
  // Checked before the memory is opened, so a Node without them gets words
  // about Node, not about the memory folder (a migration would fail there).
  const loaded = await (input.loadSqlite ?? loadSqlite)();
  if (loaded.kind === "error") return cannotStart(loaded.error, debug);
  const fullText = (input.checkFullTextSearch ?? checkFullTextSearch)(loaded.value);
  if (fullText.kind === "error") return cannotStart(fullText.error, debug);
  const opened = openMemory({
    environment: input.environment,
    sqlite: loaded.value,
    nowMs: input.nowMs,
    randomBytes: input.randomBytes,
    segmenter: createSearchSegmenter(input.segmenterSource),
  });
  if (opened.kind === "error") return failed(openError(opened.error));
  const { dataDir, dataFs, config } = opened.value;
  const watched = watchRollbacks(opened.value.context.database);
  const context: WriteContext = { ...opened.value.context, database: watched.database };

  const reportInternal = (line: string, error: unknown): void => {
    const detail = error instanceof Error ? (error.stack ?? error.message) : JSON.stringify(error);
    input.writeStderr(debug ? `${line}\n${detail}\n` : `${line}\n`);
  };
  /** The storeClosed lines on stderr, then exit 2. The user must reconnect the server. */
  const storeClosed = (): CliOutput => {
    reportInternal(MCP_STDERR_TEXT.storeClosed, watched.rollbackFailure());
    return { stdout: "", stderr: "", exitCode: 2 };
  };
  try {
    const refreshView = (): void => {
      refreshViewOrWarn(context, dataFs, config, (error) => {
        // A closed connection gets its own line when the server stops.
        if (watched.rollbackFailure() === undefined) {
          reportInternal(MCP_STDERR_TEXT.viewNotUpdated, error);
        }
      });
    };
    // The sweep may have archived cards, so the view is brought up to date first.
    refreshView();
    // Its write may have closed the connection already: then nothing is served.
    if (watched.rollbackFailure() !== undefined) return storeClosed();
    // The session's project is asked again on every call, so a project made
    // while the server runs counts from the next call.
    const place = {
      env: input.environment.env,
      platform: input.environment.platform,
      cwd: input.cwd,
    };
    const meOnly = input.meOnly === true;
    if (!meOnly) {
      const atStart = resolveSessionProject(context.database, place);
      if (atStart.kind === "unknown" && atStart.unknownEnvName !== null) {
        // To stderr only: stdout carries the protocol.
        input.writeStderr(`${projectEnvUnknownLines(atStart.unknownEnvName).join("\n")}\n`);
      }
    }
    const server = createMcpServer({
      brain: createBrain({
        ...context,
        currentSession: (): BrainSession =>
          meOnly
            ? { kind: "layer", layer: ME_ONLY }
            : brainSession(resolveSessionProject(context.database, place)),
        afterWrite: refreshView,
      }),
      dataDir,
      version: VERSION,
      onInternalError: (error) => {
        reportInternal(MCP_STDERR_TEXT.internal, error);
      },
      storeClosed: () => watched.rollbackFailure() !== undefined,
    });
    await serveStdio(server, input.stdio);
  } finally {
    context.database.close();
  }
  return watched.rollbackFailure() === undefined
    ? { stdout: "", stderr: "", exitCode: 0 }
    : storeClosed();
}

type RollbackFailed = Extract<TransactionError, { readonly kind: "rollback-failed" }>;

interface WatchedDatabase {
  readonly database: Database;
  /** The first rollback that failed, or undefined while none has. */
  rollbackFailure(): RollbackFailed | undefined;
}

/**
 * A LOMET_PROJECT that names no project reads Me only and saves nothing
 * (section 9). A folder in no project is no such signal: it reads and
 * writes Me.
 */
function brainSession(current: CurrentProject): BrainSession {
  if (current.kind === "unknown" && current.unknownEnvName !== null) {
    return { kind: "project-variable-unknown", name: current.unknownEnvName };
  }
  return { kind: "layer", layer: sessionLayer(current) };
}

/**
 * The store with its write transactions watched for a rollback that failed.
 * store/db.ts then closes the connection, and `lomet mcp` keeps one
 * connection for the whole session, so every later call would fail. Every
 * write goes through writeTransaction, the tools' and the markdown view's
 * alike, so this is the one place to see it.
 */
function watchRollbacks(database: Database): WatchedDatabase {
  let failure: RollbackFailed | undefined;
  return {
    database: {
      exec: (sql) => {
        database.exec(sql);
      },
      run: (sql, params) => database.run(sql, params),
      get: (sql, params) => database.get(sql, params),
      all: (sql, params) => database.all(sql, params),
      writeTransaction: (work) => {
        const outcome = database.writeTransaction(work);
        if (outcome.kind === "error" && outcome.error.kind === "rollback-failed") {
          failure ??= outcome.error;
        }
        return outcome;
      },
      checkpointTruncate: () => database.checkpointTruncate(),
      close: () => {
        database.close();
      },
    },
    rollbackFailure: () => failure,
  };
}

function openError(error: OpenMemoryError): ToolError {
  switch (error.kind) {
    case "data-dir-path":
      return envPathError(error.error);
    case "config":
      return error.error;
    case "sqlite-unavailable":
      return { code: "sqlite-unavailable" };
    // runMcpCommand checks FTS5 before it opens the memory, so this is a
    // second line of defence only.
    case "fts5-unavailable":
      return { code: "fts5-unavailable" };
    case "data-fs":
    case "tidy":
      return { code: "memory-open-failed", path: error.dataDir, reason: "failed" };
    case "database":
      return {
        code: "memory-open-failed",
        path: error.dataDir,
        reason: openFailureReason(error.error),
      };
  }
}

function openFailureReason(error: OpenBrainError): "newer-schema" | "wal-unavailable" | "failed" {
  switch (error.kind) {
    case "newer-schema":
    case "wal-unavailable":
      return error.kind;
    case "open-failed":
    case "migration-failed":
    case "data-fs":
      return "failed";
  }
}

/**
 * Writes the markdown view again. The change it follows is already
 * committed, so a failure here never turns the tool call into an error; the
 * user sees a line on stderr and the next change tries again.
 */
function refreshViewOrWarn(
  context: WriteContext,
  dataFs: DataFs,
  config: MemoryConfig,
  warn: (cause: unknown) => void,
): void {
  let outcome: ReturnType<typeof refreshMarkdownView>;
  try {
    outcome = refreshMarkdownView({
      database: context.database,
      dataFs,
      config: config.view,
      now: () => isoTime(context.nowMs()),
      newId: context.newId,
      segmenter: context.segmenter,
    });
  } catch (error) {
    // A SQLite read error thrown from the view's store reads.
    warn(error);
    return;
  }
  if (outcome.kind === "disabled") return;
  const { failures, storeErrors } = outcome.report;
  if (failures.length > 0 || storeErrors.length > 0) warn({ failures, storeErrors });
}
