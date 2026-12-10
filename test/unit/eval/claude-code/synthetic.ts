// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Builders for SYNTHETIC stream-json transcripts. Everything here is written
// by hand for tests; nothing was recorded from Claude Code. The recorded
// synthetic files live in test/fixtures/claude-code/ (see its README.md).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const syntheticRule = "SYNTHETIC rule: this project uses pnpm. Never run npm install.";

export function fixtureTranscript(name: string): string {
  const url = new URL(`../../../fixtures/claude-code/${name}`, import.meta.url);
  return readFileSync(fileURLToPath(url), "utf8");
}

export const marker = () =>
  JSON.stringify({ type: "synthetic", note: "SYNTHETIC transcript built in a test." });

export const init = (status = "connected", name = "lomet") =>
  JSON.stringify({
    type: "system",
    subtype: "init",
    mcp_servers: [{ name, status }],
  });

/** An init event that names the session's working directory. */
export const initIn = (cwd: string) =>
  JSON.stringify({
    type: "system",
    subtype: "init",
    cwd,
    mcp_servers: [{ name: "lomet", status: "connected" }],
  });

export const hook = (context: string, extra: Readonly<Record<string, unknown>> = {}): string =>
  JSON.stringify({
    type: "system",
    subtype: "hook_response",
    hook_event: "SessionStart",
    outcome: "success",
    exit_code: 0,
    stdout: JSON.stringify({
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context },
    }),
    ...extra,
  });

type Block =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "tool_use";
      readonly id: string;
      readonly name: string;
      readonly input: Readonly<Record<string, unknown>>;
    };

export const text = (value: string): Block => ({ type: "text", text: value });
export const toolUse = (
  id: string,
  name: string,
  input: Readonly<Record<string, unknown>> = {},
): Block => ({ type: "tool_use", id, name, input });
export const recall = (id: string): Block =>
  toolUse(id, "mcp__lomet__brain_recall", { query: "synthetic" });

export const assistant = (id: string, ...content: readonly Block[]) =>
  JSON.stringify({ type: "assistant", message: { id, role: "assistant", content } });

export const toolResult = (toolUseId: string, isError = false) =>
  JSON.stringify({
    type: "user",
    message: {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: toolUseId, content: "SYNTHETIC", is_error: isError },
      ],
    },
  });

export const result = () => JSON.stringify({ type: "result", subtype: "success", is_error: false });
export const compactBoundary = () =>
  JSON.stringify({ type: "system", subtype: "compact_boundary", compact_metadata: {} });

export const transcript = (...lines: readonly string[]) => [marker(), ...lines].join("\n") + "\n";
