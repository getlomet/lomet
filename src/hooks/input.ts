// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The JSON that Claude Code writes to a hook's stdin (docs/claude-code-hooks.md).
// Untrusted input: capped at 1 MiB, decoded as strict UTF-8, parsed with
// JSON.parse, and checked by hand. Only the fields Lomet uses are read and
// checked. Other fields are never read, so a field that Claude Code adds
// later does not stop the hook from sending the user's rules.

import { hasControlCharacters } from "../core/sanitize.js";
import { err, ok, type Result } from "../core/result.js";
import { HOOK_SOURCES, type HookSource } from "../memory/types.js";

/** The same cap as one MCP message (docs/memory-design.md section 5). */
export const HOOK_INPUT_MAX_BYTES = 1024 * 1024;

const SESSION_ID_MAX_LENGTH = 256;
/** Longer than any path an OS takes (PATH_MAX is 4096 on Linux). */
const CWD_MAX_LENGTH = 8192;

/** What cli/main read from stdin. */
export type HookStdin =
  { readonly kind: "bytes"; readonly bytes: Uint8Array } | { readonly kind: "unreadable" };

export type HookInputError =
  "input-unreadable" | "input-too-large" | "input-not-json" | "input-invalid";

export interface SessionStartInput {
  readonly sessionId: string;
  readonly source: HookSource;
  /**
   * The session's working folder as Claude Code sent it, or undefined when
   * the field is missing or is not a plain path. It picks the session's
   * project (docs/memory-design.md section 9); without it the session reads
   * Me only, so a bad `cwd` never stops the rules.
   */
  readonly cwd: string | undefined;
}

export interface UserPromptInput {
  readonly sessionId: string;
  readonly prompt: string;
  /**
   * The working folder, as for SessionStart. It picks the project the
   * prompt is kept under, so the prompt vouches for quotes in that layer
   * only; without it the prompt is kept under Me.
   */
  readonly cwd: string | undefined;
}

export function parseSessionStartInput(
  stdin: HookStdin,
): Result<SessionStartInput, HookInputError> {
  const fields = readObject(stdin, "SessionStart");
  if (fields.kind === "error") return fields;
  const sessionId = sessionIdOf(fields.value);
  const source = own(fields.value, "source");
  if (sessionId === undefined || !isHookSource(source)) return err("input-invalid");
  return ok({ sessionId, source, cwd: cwdOf(fields.value) });
}

function cwdOf(fields: Fields): string | undefined {
  const cwd = own(fields, "cwd");
  if (typeof cwd !== "string" || cwd === "" || cwd.length > CWD_MAX_LENGTH) return undefined;
  return hasControlCharacters(cwd) ? undefined : cwd;
}

export function parseUserPromptInput(stdin: HookStdin): Result<UserPromptInput, HookInputError> {
  const fields = readObject(stdin, "UserPromptSubmit");
  if (fields.kind === "error") return fields;
  const sessionId = sessionIdOf(fields.value);
  const prompt = own(fields.value, "prompt");
  if (sessionId === undefined || typeof prompt !== "string") return err("input-invalid");
  return ok({ sessionId, prompt, cwd: cwdOf(fields.value) });
}

type Fields = Readonly<Record<string, unknown>>;

function readObject(
  stdin: HookStdin,
  eventName: "SessionStart" | "UserPromptSubmit",
): Result<Fields, HookInputError> {
  if (stdin.kind === "unreadable") return err("input-unreadable");
  if (stdin.bytes.length > HOOK_INPUT_MAX_BYTES) return err("input-too-large");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(stdin.bytes);
  } catch (error) {
    if (error instanceof TypeError) return err("input-not-json");
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return err("input-not-json");
    throw error;
  }
  if (!isFields(parsed)) return err("input-invalid");
  if (own(parsed, "hook_event_name") !== eventName) return err("input-invalid");
  return ok(parsed);
}

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// JSON.parse makes "__proto__" an own key, so only own keys are read.
function own(fields: Fields, key: string): unknown {
  return Object.hasOwn(fields, key) ? fields[key] : undefined;
}

function sessionIdOf(fields: Fields): string | undefined {
  const sessionId = own(fields, "session_id");
  if (typeof sessionId !== "string") return undefined;
  if (sessionId === "" || sessionId.length > SESSION_ID_MAX_LENGTH) return undefined;
  return hasControlCharacters(sessionId) ? undefined : sessionId;
}

function isHookSource(value: unknown): value is HookSource {
  return HOOK_SOURCES.some((source) => source === value);
}
