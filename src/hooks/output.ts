// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// What every Lomet hook shares: the fixed error codes, the failure log entry,
// and the JSON written to stdout. A hook always exits 0 and never blocks the
// session; a failure is shown to the user as `systemMessage`
// (docs/memory-design.md A11).

import type { Result } from "../core/result.js";
import type { HookSource } from "../memory/types.js";
import type { HookInputError } from "./input.js";

/** Fixed codes. They reach the user, hook_runs and hook-errors.log, never card text. */
export type HookErrorCode =
  | HookInputError
  /** The data dir could not be found or created. */
  | "data-dir"
  /** This Node has no node:sqlite. */
  | "sqlite-unavailable"
  /** This node:sqlite has no FTS5 with trigrams (Node 22.13 to 22.15). */
  | "fts5-unavailable"
  | "db-open"
  /** The rules could not be read, or their run could not be recorded; none were sent. */
  | "db-rules"
  /** A failed run or a prompt could not be written. */
  | "db-write"
  /** A Lomet bug; LOMET_DEBUG=1 prints the stack on stderr. */
  | "internal";

export type HookName = "session-start" | "user-prompt";

/** One line of hook-errors.log: a time, the hook, the source when known, a code. */
export interface HookFailureEntry {
  readonly hook: HookName;
  readonly source: HookSource | null;
  readonly code: HookErrorCode;
}

/** A store the hook opened; the hook closes it when the run ends. */
export interface OpenedStore {
  close(): void;
}

export interface HookDeps<Store extends OpenedStore> {
  readonly openStore: () => Result<Store, HookErrorCode>;
  /**
   * Writes the entry to hook-errors.log, for a failure that no hook_runs
   * row records. Returns whether the line was written.
   */
  readonly logFailure: (entry: HookFailureEntry) => boolean;
}

/** stdout for Claude Code. Empty when there is nothing to say. */
export interface HookOutput {
  readonly stdout: string;
}

export interface HookJson {
  readonly systemMessage?: string;
  readonly additionalContext?: string;
}

/**
 * The JSON object Claude Code reads from a hook's stdout on exit 0.
 * `additionalContext` goes to the AI under hookSpecificOutput; `systemMessage`
 * goes to the user.
 */
export function hookStdout(
  eventName: "SessionStart" | "UserPromptSubmit",
  json: HookJson,
): HookOutput {
  const document: Record<string, unknown> = {};
  if (json.systemMessage !== undefined) document.systemMessage = json.systemMessage;
  if (json.additionalContext !== undefined) {
    document.hookSpecificOutput = {
      hookEventName: eventName,
      additionalContext: json.additionalContext,
    };
  }
  if (Object.keys(document).length === 0) return { stdout: "" };
  return { stdout: `${JSON.stringify(document)}\n` };
}

/** The hook-errors.log line for an entry. Codes and names only. */
export function failureLogLine(at: string, entry: HookFailureEntry): string {
  return `${at} ${entry.hook} ${entry.source ?? "-"} ${entry.code}\n`;
}
