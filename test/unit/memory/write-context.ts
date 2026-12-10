// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// A fresh store with an injected clock, id source and random source, for the
// write-path and lifecycle tests. Nothing here reads the real clock.

import type { Result } from "../../../src/core/result.js";
import { createUlidFactory } from "../../../src/core/ulid.js";
import { readFact } from "../../../src/memory/fact-row.js";
import type { UndoOptions } from "../../../src/memory/ops.js";
import type { DeleteContext } from "../../../src/memory/purge.js";
import type { RememberInput, WriteContext } from "../../../src/memory/remember.js";
import type { Fact } from "../../../src/memory/types.js";
import {
  openDatabase,
  type Database,
  type DatabaseLocation,
  type SqlValue,
} from "../../../src/store/db.js";
import { icuSegmenter } from "../search/test-segmenter.js";
import { sqlite } from "../store/sqlite.js";

/** 2026-11-26T03:00:00.000Z */
export const START_MS = Date.UTC(2026, 10, 26, 3, 0, 0);
export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/**
 * `undo` options for library tests: a card in Me may change, and an undo may
 * raise trust, as at the keyboard after the confirm code.
 */
export const LIBRARY_UNDO: UndoOptions = { raiseTrust: "allowed", meCards: "allowed" };

/** `undo` options at the keyboard before the confirm code: trust may not rise. */
export const BEFORE_CODE_UNDO: UndoOptions = { raiseTrust: "refused", meCards: "allowed" };

export interface TestStore {
  readonly context: WriteContext;
  /** The same store, with a seeded random source for delete codes. */
  readonly deleteContext: DeleteContext;
  readonly database: Database;
  /** Moves the injected clock forward. */
  advance(ms: number): void;
  isoNow(): string;
  fact(factId: string): Fact;
  /** Runs SQL in its own write transaction and fails the test on an error. */
  write(sql: string, params?: readonly SqlValue[]): void;
  count(sql: string, params?: readonly SqlValue[]): number;
  close(): void;
}

export function openTestStore(location: DatabaseLocation = { kind: "memory" }): TestStore {
  const opened = openDatabase(sqlite, location);
  if (opened.kind !== "ok") throw new Error(`openDatabase failed: ${JSON.stringify(opened)}`);
  const database = opened.value;
  let nowMs = START_MS;
  let randomSeed = 0;
  const randomBytes = (length: number): Uint8Array =>
    Uint8Array.from({ length }, (_, index) => (randomSeed++ + index) % 256);
  const newId = createUlidFactory({ nowMs: () => nowMs, randomBytes });
  const context: WriteContext = { database, nowMs: () => nowMs, newId, segmenter: icuSegmenter };
  return {
    context,
    deleteContext: { ...context, randomBytes },
    database,
    advance: (ms) => {
      nowMs += ms;
    },
    isoNow: () => new Date(nowMs).toISOString(),
    fact: (factId) => {
      const fact = readFact(database, factId);
      if (fact === undefined) throw new Error(`no card ${factId}`);
      return fact;
    },
    write: (sql, params = []) => {
      const outcome = database.writeTransaction(() => database.run(sql, params));
      if (outcome.kind !== "ok") throw new Error(`write failed: ${JSON.stringify(outcome)}`);
    },
    count: (sql, params = []) => {
      const value = database.get(sql, params)?.n;
      if (typeof value !== "number") throw new Error("count query must select n");
      return value;
    },
    close: () => {
      database.close();
    },
  };
}

/** The value of an ok outcome; fails the test with the outcome otherwise. */
export function value<T>(outcome: Result<T, unknown>): T {
  if (outcome.kind !== "ok") throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
  return outcome.value;
}

/** A prompt the UserPromptSubmit hook recorded now. */
/** A prompt the user typed in a session of this project (null: Me). */
export function recordPrompt(
  store: TestStore,
  text: string,
  projectId: string | null = null,
): void {
  store.write(
    "INSERT INTO recent_prompts (id, at, session_id, text, project_id) VALUES (?, ?, 's1', ?, ?)",
    [store.context.newId(), store.isoNow(), text, projectId],
  );
}

/** A card the user typed in the CLI. */
export function typed(text: string, overrides: Partial<RememberInput> = {}): RememberInput {
  return {
    text,
    kind: "fact",
    origin: "user_typed",
    actor: "user",
    quote: null,
    sourceRef: null,
    projectId: null,
    ...overrides,
  };
}

/** A card Claude Code sent over MCP as the user's own words. */
export function stated(
  text: string,
  quote: string | null,
  overrides: Partial<RememberInput> = {},
): RememberInput {
  return {
    text,
    kind: "fact",
    origin: "user_stated",
    actor: "ai:claude-code",
    quote,
    sourceRef: null,
    projectId: null,
    ...overrides,
  };
}

/** A card an AI inferred; it waits as pending. */
export function inferred(text: string, overrides: Partial<RememberInput> = {}): RememberInput {
  return stated(text, null, { origin: "ai_inferred", ...overrides });
}
