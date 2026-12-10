// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Strict parsing of the JSON Claude Code writes to a hook's stdin
// (docs/memory-design.md section 5).

import { describe, expect, it } from "vitest";
import {
  HOOK_INPUT_MAX_BYTES,
  parseSessionStartInput,
  parseUserPromptInput,
  type HookStdin,
} from "../../../src/hooks/input.js";

function stdin(text: string): HookStdin {
  return { kind: "bytes", bytes: new TextEncoder().encode(text) };
}

function sessionStart(fields: Record<string, unknown>): HookStdin {
  return stdin(JSON.stringify({ hook_event_name: "SessionStart", session_id: "s1", ...fields }));
}

function userPrompt(fields: Record<string, unknown>): HookStdin {
  return stdin(
    JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "s1", ...fields }),
  );
}

describe("parseSessionStartInput", () => {
  it.each(["startup", "resume", "clear", "compact"])("reads source %s", (source) => {
    expect(parseSessionStartInput(sessionStart({ source }))).toEqual({
      kind: "ok",
      value: { sessionId: "s1", source },
    });
  });

  it("ignores fields it does not use, so new Claude Code fields do not break it", () => {
    const parsed = parseSessionStartInput(
      sessionStart({ source: "compact", transcript_path: "/t.jsonl", model: {} }),
    );
    expect(parsed).toEqual({
      kind: "ok",
      value: { sessionId: "s1", source: "compact", cwd: undefined },
    });
  });

  it("reads the session's working folder, which picks its project", () => {
    const parsed = parseSessionStartInput(sessionStart({ source: "startup", cwd: "/work/mv" }));
    expect(parsed).toEqual({
      kind: "ok",
      value: { sessionId: "s1", source: "startup", cwd: "/work/mv" },
    });
  });

  it.each([
    ["a number", 7],
    ["an empty string", ""],
    ["a path with a control character", "/work/\u001b[2Jmv"],
    ["a path longer than any real one", `/${"a".repeat(9000)}`],
  ])("treats %s as no working folder, and still sends the rules", (_name, cwd) => {
    const parsed = parseSessionStartInput(sessionStart({ source: "startup", cwd }));
    expect(parsed).toEqual({
      kind: "ok",
      value: { sessionId: "s1", source: "startup", cwd: undefined },
    });
  });

  it("rejects a source Claude Code does not document", () => {
    expect(parseSessionStartInput(sessionStart({ source: "later" }))).toEqual({
      kind: "error",
      error: "input-invalid",
    });
  });

  it("rejects the input of another event", () => {
    expect(parseSessionStartInput(userPrompt({ source: "compact", prompt: "hi" }))).toEqual({
      kind: "error",
      error: "input-invalid",
    });
  });

  it.each([
    ["missing", {}],
    ["a number", { session_id: 7 }],
    ["empty", { session_id: "" }],
    ["longer than 256 characters", { session_id: "a".repeat(257) }],
    ["holding a control character", { session_id: "s\u001b[2J" }],
  ])("rejects a session id that is %s", (_name, fields) => {
    const text = JSON.stringify({ hook_event_name: "SessionStart", source: "compact", ...fields });
    expect(parseSessionStartInput(stdin(text))).toEqual({ kind: "error", error: "input-invalid" });
  });

  it.each([
    ["an array", "[]"],
    ["null", "null"],
    ["a string", '"SessionStart"'],
  ])("rejects JSON that is %s", (_name, text) => {
    expect(parseSessionStartInput(stdin(text))).toEqual({ kind: "error", error: "input-invalid" });
  });

  it.each([
    ["empty", ""],
    ["cut short", '{"session_id":"s1",'],
    ["JSON with a trailing comma", '{"session_id":"s1",}'],
    ["not JSON", "source=compact"],
  ])("reports input that is %s as not JSON", (_name, text) => {
    expect(parseSessionStartInput(stdin(text))).toEqual({ kind: "error", error: "input-not-json" });
  });

  it("reports bytes that are not UTF-8 as not JSON", () => {
    const bytes = Uint8Array.from([0x7b, 0xff, 0xfe, 0x7d]);
    expect(parseSessionStartInput({ kind: "bytes", bytes })).toEqual({
      kind: "error",
      error: "input-not-json",
    });
  });

  it("reads only own keys, never one inherited through __proto__", () => {
    const text =
      '{"__proto__":{"hook_event_name":"SessionStart","source":"compact"},"session_id":"s1"}';
    expect(parseSessionStartInput(stdin(text))).toEqual({ kind: "error", error: "input-invalid" });
  });

  it("rejects input over 1 MiB before decoding it", () => {
    const bytes = new Uint8Array(HOOK_INPUT_MAX_BYTES + 1).fill(0x20);
    expect(parseSessionStartInput({ kind: "bytes", bytes })).toEqual({
      kind: "error",
      error: "input-too-large",
    });
  });

  it("accepts input of exactly 1 MiB", () => {
    const json = JSON.stringify({
      hook_event_name: "SessionStart",
      session_id: "s1",
      source: "compact",
    });
    const padded = json + " ".repeat(HOOK_INPUT_MAX_BYTES - json.length);
    expect(parseSessionStartInput(stdin(padded)).kind).toBe("ok");
  });

  it("reports stdin it could not read", () => {
    expect(parseSessionStartInput({ kind: "unreadable" })).toEqual({
      kind: "error",
      error: "input-unreadable",
    });
  });
});

describe("parseUserPromptInput", () => {
  it("reads the session id and the prompt as given", () => {
    expect(parseUserPromptInput(userPrompt({ prompt: "  we use pnpm\r\n" }))).toEqual({
      kind: "ok",
      value: { sessionId: "s1", prompt: "  we use pnpm\r\n" },
    });
  });

  it("rejects a prompt that is not a string", () => {
    expect(parseUserPromptInput(userPrompt({ prompt: ["we use pnpm"] }))).toEqual({
      kind: "error",
      error: "input-invalid",
    });
  });

  it("rejects the input of another event", () => {
    expect(parseUserPromptInput(sessionStart({ source: "compact", prompt: "hi" }))).toEqual({
      kind: "error",
      error: "input-invalid",
    });
  });
});
