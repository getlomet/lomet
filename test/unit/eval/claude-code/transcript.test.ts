// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// All transcripts here are SYNTHETIC (written by hand, see synthetic.ts).

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../../support/time-budget.js";
import { parseTranscript } from "../../../../eval/claude-code/transcript.js";
import {
  assistant,
  hook,
  init,
  initIn,
  marker,
  recall,
  result,
  text,
  toolResult,
} from "./synthetic.js";

describe("parseTranscript", () => {
  it("reads CRLF lines and skips blank lines", () => {
    const parsed = parseTranscript([init(), "", result()].join("\r\n"));
    expect(parsed).toEqual({
      kind: "ok",
      events: [
        { type: "init", mcpServers: [{ name: "lomet", status: "connected" }], cwd: null },
        { type: "result", isError: false },
      ],
    });
  });

  it("reads the working directory from the init event", () => {
    const parsed = parseTranscript(initIn("/tmp/lomet-m10-a/workspace"));
    expect(parsed).toMatchObject({ events: [{ type: "init", cwd: "/tmp/lomet-m10-a/workspace" }] });
  });

  it("reports the 1-based line of a line that is not JSON", () => {
    expect(parseTranscript([init(), "{oops", result()].join("\n"))).toEqual({
      kind: "unreadable",
      line: 2,
    });
  });

  it("reports a JSON line that is not an object", () => {
    expect(parseTranscript(`${init()}\n[1]\n`)).toEqual({ kind: "unreadable", line: 2 });
  });

  it("keeps unknown events as other and drops unknown content blocks", () => {
    const thinking = JSON.stringify({
      type: "assistant",
      message: { id: "m1", content: [{ type: "thinking", thinking: "x" }, 7] },
    });
    const parsed = parseTranscript(
      [marker(), thinking, JSON.stringify({ type: "system", subtype: "status" })].join("\n"),
    );
    expect(parsed).toEqual({ kind: "ok", events: [{ type: "other" }, { type: "other" }] });
  });

  it("reads text, tool calls, tool results and hook context", () => {
    const parsed = parseTranscript(
      [hook("ctx"), assistant("m1", text("hi"), recall("t1")), toolResult("t1", true)].join("\n"),
    );
    expect(parsed).toEqual({
      kind: "ok",
      events: [
        { type: "hook-response", hookEvent: "SessionStart", ok: true, additionalContext: "ctx" },
        { type: "text", messageKey: "m1", text: "hi" },
        {
          type: "tool-use",
          messageKey: "m1",
          toolUseId: "t1",
          name: "mcp__lomet__brain_recall",
          input: { query: "synthetic" },
        },
        { type: "tool-result", toolUseId: "t1", isError: true },
      ],
    });
  });

  it("tolerates missing message ids, inputs and malformed server lists", () => {
    const noId = JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "tool_use", id: "t", name: "Bash" }] },
    });
    const badInit = JSON.stringify({
      type: "system",
      subtype: "init",
      mcp_servers: [1, { name: 2 }],
    });
    const badUser = JSON.stringify({ type: "user", message: { content: "plain text" } });
    const badAssistant = JSON.stringify({ type: "assistant" });
    const parsed = parseTranscript([noId, badInit, badUser, badAssistant].join("\n"));
    expect(parsed).toEqual({
      kind: "ok",
      events: [
        { type: "tool-use", messageKey: "line-0", toolUseId: "t", name: "Bash", input: {} },
        { type: "init", mcpServers: [], cwd: null },
        { type: "other" },
        { type: "other" },
      ],
    });
  });

  it("reads hook output with no additional context as null", () => {
    const parsed = parseTranscript(hook("x", { stdout: '{"continue":true}', hook_event: 3 }));
    expect(parsed).toEqual({
      kind: "ok",
      events: [{ type: "hook-response", hookEvent: "", ok: true, additionalContext: null }],
    });
  });

  it("parses a 1 MB line quickly", () => {
    const big = assistant("m1", text("x".repeat(1_000_000)));
    const started = performance.now();
    expect(parseTranscript(big).kind).toBe("ok");
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});
