// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Reads the `claude -p --output-format stream-json --verbose
// --include-hook-events` transcript of one recorded run into the few events
// the scorer needs. Unknown event types and content blocks are kept as
// "other" or dropped, so a newer Claude Code adding fields does not break it.

import { isJsonObject, type JsonObject } from "./tasks.js";

// The recipe registers the MCP server under this name (run.mjs mcp config).
export const lometServerName = "lomet";
export const recallToolName = `mcp__${lometServerName}__brain_recall`;

export type StreamEvent =
  | {
      readonly type: "init";
      readonly mcpServers: readonly { name: string; status: string }[];
      /** The session's working directory; null when the init message has none. */
      readonly cwd: string | null;
    }
  | {
      readonly type: "hook-response";
      readonly hookEvent: string;
      readonly ok: boolean;
      readonly additionalContext: string | null;
    }
  | { readonly type: "compact-boundary" }
  | { readonly type: "text"; readonly messageKey: string; readonly text: string }
  | {
      readonly type: "tool-use";
      readonly messageKey: string;
      readonly toolUseId: string;
      readonly name: string;
      readonly input: JsonObject;
    }
  | { readonly type: "tool-result"; readonly toolUseId: string; readonly isError: boolean }
  | { readonly type: "result"; readonly isError: boolean }
  | { readonly type: "other" };

export type TranscriptParse =
  | { readonly kind: "ok"; readonly events: readonly StreamEvent[] }
  | { readonly kind: "unreadable"; readonly line: number };

function hookContext(fields: JsonObject): string | null {
  // Claude Code reports the hook's raw stdout; the Lomet hook prints one JSON
  // object with hookSpecificOutput.additionalContext.
  for (const key of ["stdout", "output"]) {
    const raw = fields[key];
    if (typeof raw !== "string" || raw.trim() === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue; // Not JSON: the hook printed plain text, which is no context for us.
    }
    if (isJsonObject(parsed) && isJsonObject(parsed.hookSpecificOutput)) {
      const context = parsed.hookSpecificOutput.additionalContext;
      if (typeof context === "string") return context;
    }
  }
  return null;
}

function systemEvent(fields: JsonObject): StreamEvent {
  switch (fields.subtype) {
    case "init": {
      const servers = Array.isArray(fields.mcp_servers) ? fields.mcp_servers : [];
      return {
        type: "init",
        mcpServers: servers.flatMap((server: unknown) =>
          isJsonObject(server) &&
          typeof server.name === "string" &&
          typeof server.status === "string"
            ? [{ name: server.name, status: server.status }]
            : [],
        ),
        cwd: typeof fields.cwd === "string" && fields.cwd !== "" ? fields.cwd : null,
      };
    }
    case "hook_response": {
      const outcomeOk = fields.outcome === undefined || fields.outcome === "success";
      const exitOk = fields.exit_code === undefined || fields.exit_code === 0;
      return {
        type: "hook-response",
        hookEvent: typeof fields.hook_event === "string" ? fields.hook_event : "",
        ok: outcomeOk && exitOk,
        additionalContext: hookContext(fields),
      };
    }
    case "compact_boundary":
      return { type: "compact-boundary" };
    default:
      return { type: "other" };
  }
}

function assistantEvents(fields: JsonObject, lineIndex: number): StreamEvent[] {
  const message = fields.message;
  if (!isJsonObject(message) || !Array.isArray(message.content)) return [{ type: "other" }];
  // Claude Code may split one API message over several lines; they share an id.
  const messageKey = typeof message.id === "string" ? message.id : `line-${String(lineIndex)}`;
  return message.content.flatMap((block: unknown): StreamEvent[] => {
    if (!isJsonObject(block)) return [];
    if (block.type === "text" && typeof block.text === "string") {
      return [{ type: "text", messageKey, text: block.text }];
    }
    if (
      block.type === "tool_use" &&
      typeof block.id === "string" &&
      typeof block.name === "string"
    ) {
      return [
        {
          type: "tool-use",
          messageKey,
          toolUseId: block.id,
          name: block.name,
          input: isJsonObject(block.input) ? block.input : {},
        },
      ];
    }
    return [];
  });
}

function userEvents(fields: JsonObject): StreamEvent[] {
  const message = fields.message;
  if (!isJsonObject(message) || !Array.isArray(message.content)) return [{ type: "other" }];
  return message.content.flatMap((block: unknown): StreamEvent[] =>
    isJsonObject(block) && block.type === "tool_result" && typeof block.tool_use_id === "string"
      ? [{ type: "tool-result", toolUseId: block.tool_use_id, isError: block.is_error === true }]
      : [],
  );
}

/** Parses newline-delimited stream-json. Blank lines are skipped; CRLF is fine. */
export function parseTranscript(text: string): TranscriptParse {
  const events: StreamEvent[] = [];
  const lines = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { kind: "unreadable", line: index + 1 };
    }
    if (!isJsonObject(parsed)) return { kind: "unreadable", line: index + 1 };
    switch (parsed.type) {
      case "system":
        events.push(systemEvent(parsed));
        break;
      case "assistant":
        events.push(...assistantEvents(parsed, index));
        break;
      case "user":
        events.push(...userEvents(parsed));
        break;
      case "result":
        events.push({ type: "result", isError: parsed.is_error === true });
        break;
      default:
        events.push({ type: "other" });
    }
  }
  return { kind: "ok", events };
}
