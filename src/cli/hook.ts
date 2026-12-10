// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet hook session-start` and `lomet hook user-prompt`: wires the data
// dir, the store and the clock into src/hooks, which never imports src/store
// (docs/memory-design.md section 4). Whatever happens, the exit code is 0,
// so a Lomet failure never blocks a Claude Code session; the hook shows it
// to the user as a systemMessage instead (A11).

import { err, ok, type Result } from "../core/result.js";
import { createUlidFactory } from "../core/ulid.js";
import { resolveDataDir } from "../fs/data-dir.js";
import { openDataFs, type DataFs } from "../fs/data-fs.js";
import type { HookStdin } from "../hooks/input.js";
import {
  failureLogLine,
  type HookDeps,
  type HookErrorCode,
  type HookFailureEntry,
  type HookOutput,
} from "../hooks/output.js";
import * as sessionStart from "../hooks/session-start.js";
import * as userPrompt from "../hooks/user-prompt.js";
import {
  recordHookRun,
  recordPrompt,
  sendPinnedRules,
  type HookStoreContext,
} from "../memory/hook-store.js";
import { sessionLayer } from "../memory/current-project.js";
import { projectEnvUnknownLines } from "../messages.js";
import {
  checkFullTextSearch,
  openBrainDatabase,
  type Sqlite,
  type SqliteUnavailable,
} from "../store/db.js";
import type { CliOutput } from "./app.js";
import { resolveSessionProject } from "./session-project.js";

export type HookEvent = "session-start" | "user-prompt";

/** Written only when no hook_runs row can record a failure (A2, A11). */
export const HOOK_ERRORS_LOG = "hook-errors.log";

/**
 * How long each hook statement waits for another connection's lock. A
 * session-start run waits for the write lock at most four times (the WAL
 * switch on a fresh database, a pending migration, the rules transaction,
 * the error run after it fails); user-prompt at most three. A read during
 * WAL recovery or a truncating checkpoint could add one more. That is 10 s
 * at worst, below the 15 s `timeout` that `lomet install` writes
 * (HOOK_TIMEOUT_SECONDS), so a busy database ends in a visible failure
 * message and exit 0, not in Claude Code killing the hook. With the
 * default 5 s it could have been 25 s.
 */
export const HOOK_BUSY_TIMEOUT_MS = 2000;

export interface HookCommandInput {
  readonly event: HookEvent;
  readonly stdin: HookStdin;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
  /** `os.homedir()`, or undefined when it is not known. */
  readonly homeDir: string | undefined;
  readonly sqlite: Result<Sqlite, SqliteUnavailable>;
  readonly nowMs: () => number;
  readonly randomBytes: (length: number) => Uint8Array;
  /** HOOK_BUSY_TIMEOUT_MS outside tests. */
  readonly busyTimeoutMs: number;
}

export function runHookCommand(input: HookCommandInput): CliOutput {
  let dataFs: Result<DataFs, HookErrorCode> = err("data-dir");
  try {
    dataFs = openHookDataFs(input);
    // Warnings go to stderr, which Claude Code shows with `claude --debug`
    // and never adds to the AI's context. The exit code stays 0.
    const warnings: string[] = [];
    const output = runEvent(input, dataFs, (lines) => warnings.push(...lines));
    const stderr = warnings.length === 0 ? "" : `${warnings.join("\n")}\n`;
    return { stdout: output.stdout, stderr, exitCode: 0 };
  } catch (error) {
    // A Lomet bug. The hook still exits 0 and tells the user; the cause goes
    // to stderr (shown by `claude --debug`) when LOMET_DEBUG=1.
    return hookCrashOutput(input.event, error, logAfterBug(input, dataFs), input.env);
  }
}

/**
 * The output for a Lomet bug in a hook: exit 0, the visible failure message,
 * and the cause on stderr (shown by `claude --debug`) when LOMET_DEBUG=1.
 * cli/main uses it too, for a throw before runHookCommand runs, because
 * exit 2 from UserPromptSubmit would block the user's prompt.
 */
export function hookCrashOutput(
  event: HookEvent,
  error: unknown,
  logged: boolean,
  env: Readonly<Record<string, string | undefined>>,
): CliOutput {
  const output =
    event === "session-start"
      ? sessionStart.failureOutput("internal", logged)
      : userPrompt.failureOutput("internal", logged);
  const stderr =
    env.LOMET_DEBUG === "1"
      ? `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`
      : "";
  return { stdout: output.stdout, stderr, exitCode: 0 };
}

// The same bug (a broken clock, say) can throw again while the log line is
// written. That must not escape, or the hook would exit 2; it becomes
// "not logged", which the systemMessage then says.
function logAfterBug(input: HookCommandInput, dataFs: Result<DataFs, HookErrorCode>): boolean {
  try {
    return logFailure(input, dataFs, { hook: input.event, source: null, code: "internal" });
  } catch {
    return false;
  }
}

function openHookDataFs(input: HookCommandInput): Result<DataFs, HookErrorCode> {
  const dataDir = resolveDataDir({
    env: input.env,
    platform: input.platform,
    homeDir: input.homeDir,
  });
  if (dataDir.kind === "error") return err("data-dir");
  const opened = openDataFs(dataDir.value, input.platform);
  return opened.kind === "ok" ? opened : err("data-dir");
}

function runEvent(
  input: HookCommandInput,
  dataFs: Result<DataFs, HookErrorCode>,
  warn: (lines: readonly string[]) => void,
): HookOutput {
  const newId = createUlidFactory({ nowMs: input.nowMs, randomBytes: input.randomBytes });
  const openStore = (): Result<HookStoreContext, HookErrorCode> => {
    if (dataFs.kind === "error") return dataFs;
    if (input.sqlite.kind === "error") return err("sqlite-unavailable");
    // As in cli/open-memory: on Node 22.13 to 22.15 the migration would fail
    // as db-open, which does not tell the user to update Node.
    if (checkFullTextSearch(input.sqlite.value).kind === "error") return err("fts5-unavailable");
    const opened = openBrainDatabase(input.sqlite.value, dataFs.value, input.busyTimeoutMs);
    if (opened.kind === "error")
      return err(opened.error.kind === "data-fs" ? "data-dir" : "db-open");
    return ok({ database: opened.value, nowMs: input.nowMs, newId });
  };
  const log = (entry: HookFailureEntry): boolean => logFailure(input, dataFs, entry);
  if (input.event === "session-start") {
    const deps: HookDeps<sessionStart.SessionStartStore> = {
      openStore: () => {
        const context = openStore();
        if (context.kind === "error") return context;
        const { database } = context.value;
        return ok({
          sendRules: (session, render) => {
            // The session's project comes from LOMET_PROJECT, then from the
            // folder Claude Code runs in. Unknown means Me only.
            const seen: { unknownEnvName: string | null } = { unknownEnvName: null };
            const sent = sendPinnedRules(
              context.value,
              session.source,
              (store) => {
                const current = resolveSessionProject(store, {
                  env: input.env,
                  platform: input.platform,
                  cwd: hookFolder(input.env, session.cwd),
                });
                if (current.kind === "unknown") seen.unknownEnvName = current.unknownEnvName;
                return sessionLayer(current);
              },
              render,
            );
            if (sent.kind !== "ok") return err("db-rules");
            if (seen.unknownEnvName !== null) warn(projectEnvUnknownLines(seen.unknownEnvName));
            return sent;
          },
          recordFailure: (source, code) =>
            written(recordHookRun(context.value, { outcome: "error", source, errorCode: code })),
          close: () => {
            database.close();
          },
        });
      },
      logFailure: log,
    };
    return sessionStart.runSessionStart(input.stdin, deps);
  }
  const deps: HookDeps<userPrompt.UserPromptStore> = {
    openStore: () => {
      const context = openStore();
      if (context.kind === "error") return context;
      return ok({
        recordPrompt: (prompt) => {
          // The prompt is kept under the project it was typed in, found as
          // for SessionStart, so it vouches only for quotes in that layer.
          // Under a LOMET_PROJECT that names no project the prompt is not
          // kept: it may belong to a secret project and must not vouch for
          // Me cards from other sessions.
          return written(
            recordPrompt(
              context.value,
              { sessionId: prompt.sessionId, text: prompt.text },
              (store) => {
                const current = resolveSessionProject(store, {
                  env: input.env,
                  platform: input.platform,
                  cwd: hookFolder(input.env, prompt.cwd),
                });
                if (current.kind === "unknown" && current.unknownEnvName !== null) return undefined;
                return sessionLayer(current);
              },
            ),
          );
        },
        close: () => {
          context.value.database.close();
        },
      });
    },
    logFailure: log,
  };
  return userPrompt.runUserPrompt(input.stdin, deps);
}

/**
 * The folder a hook finds the session's project from (memory-design section
 * 10). Claude Code sets CLAUDE_PROJECT_DIR for hooks to the project root,
 * the folder it also starts `lomet mcp` in, so the hook and the MCP server
 * pick the same project even after the Bash tool's `cd`. The input's `cwd`
 * is the fallback when the variable is not set. The variable comes from
 * Claude Code's hooks documentation; it was not checked on a live session.
 */
export function hookFolder(
  env: Readonly<Record<string, string | undefined>>,
  inputCwd: string | undefined,
): string | undefined {
  const projectDir = env.CLAUDE_PROJECT_DIR;
  return projectDir === undefined || projectDir === "" ? inputCwd : projectDir;
}

function written(outcome: Result<void, unknown>): Result<void, HookErrorCode> {
  return outcome.kind === "ok" ? outcome : err("db-write");
}

// hook-errors.log keeps the latest failure only: data-fs writes whole files
// atomically and has no append.
function logFailure(
  input: HookCommandInput,
  dataFs: Result<DataFs, HookErrorCode>,
  entry: HookFailureEntry,
): boolean {
  if (dataFs.kind === "error") return false;
  const line = failureLogLine(new Date(input.nowMs()).toISOString(), entry);
  return dataFs.value.writeAtomic(HOOK_ERRORS_LOG, line).kind === "ok";
}
