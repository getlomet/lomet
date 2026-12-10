// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// A temp LOMET_HOME with a real brain.db for the hook tests. Cards are
// seeded through the write path, then moved to the state a test needs
// with plain SQL, not through the lifecycle functions. The clock and the
// random source are injected; nothing reads the real clock.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  HOOK_BUSY_TIMEOUT_MS,
  runHookCommand,
  type HookCommandInput,
  type HookEvent,
} from "../../../src/cli/hook.js";
import type { CliOutput } from "../../../src/cli/app.js";
import { createUlidFactory } from "../../../src/core/ulid.js";
import { openDataFs } from "../../../src/fs/data-fs.js";
import type { HookStdin } from "../../../src/hooks/input.js";
import { remember, type RememberInput } from "../../../src/memory/remember.js";
import { openBrainDatabase, type Database, type SqlValue } from "../../../src/store/db.js";
import { sqlite, sqliteWithoutFts5 } from "../store/sqlite.js";
import { icuSegmenter } from "../search/test-segmenter.js";

/** 2026-11-26T03:00:00.000Z */
export const START_MS = Date.UTC(2026, 10, 26, 3, 0, 0);
export const HOUR_MS = 60 * 60 * 1000;

/** Runs the hook as on Node 22.13 to 22.15: node:sqlite without FTS5. */
export const withoutFts5: Partial<HookCommandInput> = {
  sqlite: { kind: "ok", value: sqliteWithoutFts5 },
};

export type CardState =
  | "approved-pinned-rule"
  | "approved-unpinned-rule"
  | "pending-rule"
  | "paused-pinned-rule"
  | "rejected-pinned-rule"
  | "archived-pinned-rule"
  | "superseded-pinned-rule"
  | "unclear-pinned-rule"
  | "unconfirmed-pinned-rule"
  | "pinned-fact"
  | "pending-fact";

export interface HookHome {
  readonly dataDir: string;
  advance(ms: number): void;
  isoNow(): string;
  /** Seeds one card in the given state and returns its id; a Me card unless a project is given. */
  card(text: string, state: CardState, projectId?: string | null): string;
  /** Runs SQL on the database in its own write transaction. */
  write(sql: string, params?: readonly SqlValue[]): void;
  rows(sql: string, params?: readonly SqlValue[]): readonly Record<string, SqlValue>[];
  run(
    event: HookEvent,
    stdin: HookStdin | string,
    overrides?: Partial<HookCommandInput>,
  ): CliOutput;
  errorLog(): string | undefined;
  /** Runs `work` while a second connection holds the database's write lock. */
  whileLocked<T>(work: () => T): T;
  remove(): void;
}

export function sessionStartJson(
  source: string,
  sessionId = "session-1",
  cwd: unknown = "/repo",
): string {
  return JSON.stringify({
    session_id: sessionId,
    transcript_path: "/tmp/transcript.jsonl",
    cwd,
    hook_event_name: "SessionStart",
    source,
  });
}

export function userPromptJson(
  prompt: string,
  sessionId = "session-1",
  cwd: unknown = "/repo",
): string {
  return JSON.stringify({
    session_id: sessionId,
    transcript_path: "/tmp/transcript.jsonl",
    cwd,
    permission_mode: "default",
    hook_event_name: "UserPromptSubmit",
    prompt,
  });
}

export function createHookHome(): HookHome {
  const dataDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-hook-")));
  let nowMs = START_MS;
  let seed = 0;
  const randomBytes = (length: number): Uint8Array =>
    Uint8Array.from({ length }, (_, index) => (seed++ + index) % 256);
  const newId = createUlidFactory({ nowMs: () => nowMs, randomBytes });

  const withDatabase = <T>(work: (database: Database) => T): T => {
    const dataFs = openDataFs(dataDir, process.platform);
    if (dataFs.kind !== "ok") throw new Error(`openDataFs failed: ${JSON.stringify(dataFs)}`);
    const opened = openBrainDatabase(sqlite, dataFs.value);
    if (opened.kind !== "ok") throw new Error(`open failed: ${JSON.stringify(opened)}`);
    try {
      return work(opened.value);
    } finally {
      opened.value.close();
    }
  };
  const write = (sql: string, params: readonly SqlValue[] = []): void => {
    withDatabase((database) => {
      const outcome = database.writeTransaction(() => database.run(sql, params));
      if (outcome.kind !== "ok") throw new Error(`write failed: ${JSON.stringify(outcome)}`);
    });
  };

  return {
    dataDir,
    advance: (ms) => {
      nowMs += ms;
    },
    isoNow: () => new Date(nowMs).toISOString(),
    card: (text, state, projectId = null) => {
      const isRule = state.endsWith("rule");
      const input: RememberInput = {
        text,
        kind: isRule ? "rule" : "fact",
        origin: state === "pending-fact" ? "web" : "user_typed",
        actor: "user",
        quote: null,
        sourceRef: state === "pending-fact" ? "https://example.test" : null,
        projectId,
      };
      const factId = withDatabase((database) => {
        const outcome = remember(
          { database, nowMs: () => nowMs, newId, segmenter: icuSegmenter },
          input,
        );
        if (outcome.kind !== "ok") throw new Error(`remember failed: ${JSON.stringify(outcome)}`);
        return outcome.value.factId;
      });
      const update = STATE_SQL[state];
      if (update !== undefined) write(`UPDATE facts SET ${update} WHERE id = ?`, [factId]);
      return factId;
    },
    write,
    rows: (sql, params = []) => withDatabase((database) => database.all(sql, params)),
    run: (event, stdin, overrides = {}) =>
      runHookCommand({
        event,
        stdin:
          typeof stdin === "string"
            ? { kind: "bytes", bytes: new TextEncoder().encode(stdin) }
            : stdin,
        env: { LOMET_HOME: dataDir },
        platform: process.platform,
        homeDir: undefined,
        sqlite: { kind: "ok", value: sqlite },
        nowMs: () => nowMs,
        randomBytes,
        busyTimeoutMs: HOOK_BUSY_TIMEOUT_MS,
        ...overrides,
      }),
    errorLog: () => {
      const logPath = path.join(dataDir, "hook-errors.log");
      return fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : undefined;
    },
    whileLocked: (work) =>
      withDatabase((database) => {
        database.exec("BEGIN IMMEDIATE");
        try {
          return work();
        } finally {
          database.exec("ROLLBACK");
        }
      }),
    remove: () => {
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

// Rules typed by the user start pending (section 3); these move them on.
const APPROVED = "status = 'current', confidence = 0.95";
const STATE_SQL: Readonly<Record<CardState, string | undefined>> = {
  "approved-pinned-rule": `${APPROVED}, pinned = 1`,
  "approved-unpinned-rule": APPROVED,
  "pending-rule": "pinned = 1",
  "paused-pinned-rule": "status = 'paused', pinned = 1",
  "rejected-pinned-rule": "status = 'rejected', pinned = 1",
  "archived-pinned-rule": "status = 'archived', pinned = 1",
  "superseded-pinned-rule": "status = 'superseded', pinned = 1",
  "unclear-pinned-rule": "status = 'unclear', pinned = 1",
  "unconfirmed-pinned-rule": "status = 'current', pinned = 1, label = 'unconfirmed'",
  "pinned-fact": "pinned = 1",
  "pending-fact": "pinned = 1",
};

/** The hook's stdout as JSON, or undefined when it printed nothing. */
export function stdoutJson(output: CliOutput): HookJsonOut | undefined {
  if (output.stdout === "") return undefined;
  const parsed: unknown = JSON.parse(output.stdout);
  if (typeof parsed !== "object" || parsed === null) throw new Error("stdout is not an object");
  return parsed;
}

export interface HookJsonOut {
  readonly systemMessage?: string;
  readonly hookSpecificOutput?: {
    readonly hookEventName: string;
    readonly additionalContext: string;
  };
}
