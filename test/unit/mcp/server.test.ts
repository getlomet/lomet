// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { afterEach, describe, expect, it } from "vitest";
import { MAX_MESSAGE_BYTES } from "../../../src/mcp/jsonrpc.js";
import {
  DEFAULT_CLIENT_NAME,
  SUPPORTED_PROTOCOL_VERSIONS,
  serveStdio,
  type McpStdio,
} from "../../../src/mcp/server.js";
import { remember } from "../../../src/memory/remember.js";
import {
  MCP_ARGUMENT_DESCRIPTIONS,
  MCP_TOOL_DESCRIPTIONS,
  mcpInstructions,
} from "../../../src/messages.js";
import { typed, value } from "../memory/write-context.js";
import {
  DATA_DIR,
  isToolError,
  openHarness,
  parseReply,
  rpcErrorCode,
  savedId,
  toolText,
  type Harness,
} from "./harness.js";

let harness: Harness;
afterEach(() => {
  harness.close();
});

function initialize(protocolVersion: unknown, clientName: unknown = "claude-code"): unknown {
  return harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion, capabilities: {}, clientInfo: { name: clientName, version: "1" } },
  });
}

function chunks(...parts: readonly (string | Uint8Array)[]): AsyncIterable<Uint8Array> {
  const encoder = new TextEncoder();
  return {
    async *[Symbol.asyncIterator]() {
      for (const part of parts) {
        await Promise.resolve();
        yield typeof part === "string" ? encoder.encode(part) : part;
      }
    },
  };
}

async function serve(...parts: readonly (string | Uint8Array)[]): Promise<readonly unknown[]> {
  const written: string[] = [];
  const stdio: McpStdio = { input: chunks(...parts), write: (text) => written.push(text) };
  await serveStdio(harness.server, stdio);
  return written.map(parseReply);
}

describe("initialize", () => {
  it("answers initialize with a supported protocol version and instructions", () => {
    harness = openHarness();
    expect(initialize("2025-06-18")).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "lomet", version: "9.9.9" },
        instructions: mcpInstructions(DATA_DIR),
      },
    });
  });

  it("shows the data folder in the instructions", () => {
    expect(mcpInstructions(DATA_DIR)).toContain(`in ${DATA_DIR}`);
  });

  it("tells the AI to save what the user said or wrote as user_stated, with a quote", () => {
    const lines = mcpInstructions(DATA_DIR).split("\n");
    expect(lines).toContain(
      "When the user asks you to keep something they said or wrote, such as a note, call brain_remember with origin user_stated and their own words in quote. If it is something you concluded or found, use ai_inferred or its source (tool, web, file, agent); it waits for their approval.",
    );
    expect(MCP_ARGUMENT_DESCRIPTIONS.origin).toContain(
      "user_stated: the user said or wrote it in this conversation, such as a note they ask you to keep.",
    );
    expect(MCP_ARGUMENT_DESCRIPTIONS.origin).toContain("Default: ai_inferred.");
  });

  it("tells the AI that what it concluded or found is ai_inferred or its source, not user_stated", () => {
    expect(mcpInstructions(DATA_DIR)).toContain(
      "If it is something you concluded or found, use ai_inferred or its source (tool, web, file, agent)",
    );
    expect(MCP_TOOL_DESCRIPTIONS.brain_remember).toContain(
      "Use origin user_stated only for what the user said or wrote; for what you concluded or found, use ai_inferred or its source.",
    );
  });

  it("still tells the AI that rules and cards from inference or other sources wait", () => {
    expect(mcpInstructions(DATA_DIR).split("\n")).toContain(
      "Rules, and cards from your own inference, tools, files, the web or other agents, wait for the user's approval. You do not see them until the user approves them.",
    );
  });

  it("offers its newest version when the client asks for one it does not know", () => {
    harness = openHarness();
    expect(initialize("1999-01-01")).toMatchObject({
      result: { protocolVersion: SUPPORTED_PROTOCOL_VERSIONS[0] },
    });
  });

  it("accepts every version it lists", () => {
    harness = openHarness();
    for (const version of SUPPORTED_PROTOCOL_VERSIONS) {
      expect(initialize(version)).toMatchObject({ result: { protocolVersion: version } });
    }
  });

  it("refuses initialize without a protocol version", () => {
    harness = openHarness();
    expect(rpcErrorCode(initialize(undefined))).toBe(-32602);
  });

  it("refuses initialize whose params are not an object", () => {
    harness = openHarness();
    expect(
      rpcErrorCode(harness.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: [1] })),
    ).toBe(-32602);
  });

  it("takes the client name from clientInfo for the op log", () => {
    harness = openHarness();
    initialize("2025-06-18", "claude-code");
    expect(harness.server.clientName()).toBe("claude-code");
    const id = savedId(
      harness.call("brain_remember", { text: "Uses tabs", origin: "user_stated" }),
    );
    expect(
      harness.store.count("SELECT count(*) AS n FROM ops WHERE fact_id = ? AND actor = ?", [
        id,
        "ai:claude-code",
      ]),
    ).toBe(1);
  });

  it("uses a fixed client name when clientInfo has no plain name", () => {
    harness = openHarness();
    initialize("2025-06-18", "evil name\u001b[31m");
    expect(harness.server.clientName()).toBe(DEFAULT_CLIENT_NAME);
    initialize("2025-06-18", 42);
    expect(harness.server.clientName()).toBe(DEFAULT_CLIENT_NAME);
  });

  it("serves tools before initialize under the fixed client name", () => {
    harness = openHarness();
    expect(isToolError(harness.call("brain_recall", { query: "anything" }))).toBe(false);
    expect(harness.server.clientName()).toBe(DEFAULT_CLIENT_NAME);
  });
});

describe("methods", () => {
  it("lists exactly six tools with input schemas", () => {
    harness = openHarness();
    const reply = harness.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(reply).toMatchObject({ id: 2, result: { tools: expect.any(Array) as unknown } });
    const { result } = reply as { result: { tools: readonly Record<string, unknown>[] } };
    expect(result.tools.map((tool) => tool.name)).toEqual([
      "brain_remember",
      "brain_recall",
      "brain_expand",
      "brain_correct",
      "brain_forget",
      "brain_propose_lesson",
    ]);
    for (const tool of result.tools) {
      expect(typeof tool.description).toBe("string");
      expect(tool.inputSchema).toMatchObject({
        type: "object",
        properties: expect.any(Object) as unknown,
        required: expect.any(Array) as unknown,
        additionalProperties: false,
      });
    }
  });

  it("answers ping with an empty result", () => {
    harness = openHarness();
    expect(harness.send({ jsonrpc: "2.0", id: "p", method: "ping" })).toEqual({
      jsonrpc: "2.0",
      id: "p",
      result: {},
    });
  });

  it("does not answer notifications", () => {
    harness = openHarness();
    expect(harness.send({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();
    expect(
      harness.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { id: 1 } }),
    ).toBeUndefined();
  });

  it("drops a reply the client sends", () => {
    harness = openHarness();
    expect(harness.send({ jsonrpc: "2.0", id: 5, result: {} })).toBeUndefined();
  });

  it("answers an unknown method with method not found", () => {
    harness = openHarness();
    expect(rpcErrorCode(harness.send({ jsonrpc: "2.0", id: 3, method: "resources/list" }))).toBe(
      -32601,
    );
  });

  it("answers an unknown tool with invalid params", () => {
    harness = openHarness();
    expect(rpcErrorCode(harness.call("brain_delete", { id: "x" }))).toBe(-32602);
  });

  it("answers tools/call without a tool name with invalid params", () => {
    harness = openHarness();
    expect(
      rpcErrorCode(harness.send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: {} })),
    ).toBe(-32602);
    expect(
      rpcErrorCode(harness.send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: "x" })),
    ).toBe(-32602);
  });

  it("answers a bug while handling a request with an internal error and keeps serving", () => {
    harness = openHarness({
      brain: (brain) => ({
        ...brain,
        recall: () => {
          throw new Error("boom with card text");
        },
      }),
    });
    const reply = harness.call("brain_recall", { query: "x" });
    expect(reply).toEqual({
      jsonrpc: "2.0",
      id: 100,
      error: { code: -32603, message: "Internal error." },
    });
    expect(harness.internalErrors()).toHaveLength(1);
    expect(harness.send({ jsonrpc: "2.0", id: 9, method: "ping" })).toMatchObject({ id: 9 });
  });
});

describe("a store connection closed under the server", () => {
  /** A harness whose brain_recall closes the store, as a failed rollback does. */
  function closingHarness(): Harness {
    let closed = false;
    return openHarness({
      storeClosed: () => closed,
      brain: (brain) => ({
        ...brain,
        recall: (client, request) => {
          closed = true;
          return brain.recall(client, request);
        },
      }),
    });
  }

  it("answers the request in flight with an internal error and stops", () => {
    harness = closingHarness();
    const reply = harness.call("brain_recall", { query: "x" });
    expect([reply, harness.server.stopped(), harness.internalErrors()]).toEqual([
      { jsonrpc: "2.0", id: 100, error: { code: -32603, message: "Internal error." } },
      true,
      [],
    ]);
  });

  it("handles no frame after the stop, in the same chunk or later", async () => {
    harness = closingHarness();
    const recall = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "brain_recall", arguments: { query: "x" } },
    });
    const replies = await serve(
      `${recall}\n{"jsonrpc":"2.0","id":2,"method":"ping"}\n`,
      '{"jsonrpc":"2.0","id":3,"method":"ping"}\n',
    );
    expect(replies).toEqual([
      { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "Internal error." } },
    ]);
  });

  it("runs no request once the store is closed before it", () => {
    let recalls = 0;
    harness = openHarness({
      storeClosed: () => true,
      brain: (brain) => ({
        ...brain,
        recall: (client, request) => {
          recalls++;
          return brain.recall(client, request);
        },
      }),
    });
    expect([harness.call("brain_recall", { query: "x" }), recalls]).toEqual([
      { jsonrpc: "2.0", id: 100, error: { code: -32603, message: "Internal error." } },
      0,
    ]);
  });

  it("keeps serving while the store stays open", () => {
    harness = openHarness();
    harness.call("brain_recall", { query: "x" });
    expect(harness.server.stopped()).toBe(false);
  });
});

describe("tools over the server", () => {
  it("round-trips remember then recall", () => {
    harness = openHarness();
    initialize("2025-06-18");
    const saved = harness.call("brain_remember", {
      text: "The staging database is called orchid",
      kind: "fact",
      origin: "user_stated",
    });
    expect(isToolError(saved)).toBe(false);
    const id = savedId(saved);
    const recalled = toolText(harness.call("brain_recall", { query: "staging database" }));
    expect(recalled).toBe(
      [
        "Memory cards that match, best first:",
        `- ${id} (fact, unconfirmed): The staging database is called orchid`,
      ].join("\n"),
    );
  });

  it("returns a tool error instead of crashing on a bad id", () => {
    harness = openHarness();
    for (const name of ["brain_expand", "brain_forget"]) {
      for (const id of ["", "not-a-ulid", "01ZZZZZZZZZZZZZZZZZZZZZZZZ", "x".repeat(64)]) {
        const reply = harness.call(name, { id });
        expect(isToolError(reply)).toBe(true);
        expect(toolText(reply)).toBe(
          "No current card has that id. Call brain_recall to find card ids.",
        );
      }
      // A longer id is refused before it reaches the memory.
      const long = harness.call(name, { id: "x".repeat(5000) });
      expect({ error: isToolError(long), text: toolText(long) }).toEqual({
        error: true,
        text: "id is longer than 64 characters.",
      });
      expect(isToolError(harness.call(name, { id: 42 }))).toBe(true);
    }
    expect(isToolError(harness.call("brain_correct", { id: "not-a-ulid", text: "New text" }))).toBe(
      true,
    );
    expect(harness.send({ jsonrpc: "2.0", id: 9, method: "ping" })).toMatchObject({ id: 9 });
  });

  it("brain_forget pauses and never deletes", () => {
    harness = openHarness();
    const { factId } = value(remember(harness.store.context, typed("Prefers dark mode")));
    const reply = harness.call("brain_forget", { id: factId });
    expect(toolText(reply)).toBe(
      `Card ${factId} is paused and will not be used. Nothing was deleted, and the user can resume it.`,
    );
    const fact = harness.store.fact(factId);
    expect(fact.status).toBe("paused");
    expect(fact.text).toBe("Prefers dark mode");
    expect(harness.store.count("SELECT count(*) AS n FROM episodes")).toBe(1);
    expect(toolText(harness.call("brain_recall", { query: "dark mode" }))).toBe(
      "No memory cards match.",
    );
    // A second forget finds nothing the AI can see.
    expect(isToolError(harness.call("brain_forget", { id: factId }))).toBe(true);
  });

  it("brain_forget of a card already forgotten writes nothing, as its idempotent hint says", () => {
    harness = openHarness();
    const { factId } = value(remember(harness.store.context, typed("Prefers dark mode")));
    harness.call("brain_forget", { id: factId });
    const rows = (): readonly number[] =>
      ["ops", "fact_versions", "fact_uses", "episodes"].map((table) =>
        harness.store.count(`SELECT count(*) AS n FROM ${table}`),
      );
    const before = rows();
    harness.call("brain_forget", { id: factId });
    expect(rows()).toEqual(before);
    expect(harness.store.fact(factId).status).toBe("paused");
  });
});

describe("serveStdio", () => {
  it("rejects a message over 1 MiB with a JSON-RPC error and keeps serving", async () => {
    harness = openHarness();
    const big = `{"jsonrpc":"2.0","id":7,"method":"ping","params":{"pad":"${"a".repeat(MAX_MESSAGE_BYTES)}"}}`;
    const replies = await serve(
      big.slice(0, 600_000),
      big.slice(600_000),
      '\n{"jsonrpc":"2.0","id":8,"method":"ping"}\n',
    );
    expect(replies).toEqual([
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Message too large: the limit is 1 MiB per message." },
      },
      { jsonrpc: "2.0", id: 8, result: {} },
    ]);
  });

  it("accepts a message of exactly 1 MiB", async () => {
    harness = openHarness();
    const head = '{"jsonrpc":"2.0","id":7,"method":"ping","params":{"pad":"';
    const tail = '"}}';
    const exact = `${head}${"a".repeat(MAX_MESSAGE_BYTES - head.length - tail.length)}${tail}`;
    expect(await serve(`${exact}\n`)).toEqual([{ jsonrpc: "2.0", id: 7, result: {} }]);
  });

  it("joins a message split across chunks, even inside a UTF-8 character", async () => {
    harness = openHarness();
    const line = new TextEncoder().encode(
      '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"brain_remember","arguments":{"text":"ชอบกาแฟ","origin":"user_stated"}}}\n',
    );
    const cut = line.indexOf(0xe0) + 1;
    const replies = await serve(line.subarray(0, cut), line.subarray(cut));
    expect(toolText(replies[0])).toMatch(/^Saved as card /u);
  });

  it("answers each of several messages in one chunk, in order, with CRLF line ends", async () => {
    harness = openHarness();
    const replies = await serve(
      '{"jsonrpc":"2.0","id":1,"method":"ping"}\r\n\r\n{"jsonrpc":"2.0","id":2,"method":"ping"}\r\n',
    );
    expect(replies).toEqual([
      { jsonrpc: "2.0", id: 1, result: {} },
      { jsonrpc: "2.0", id: 2, result: {} },
    ]);
  });

  it("answers the last message when the input ends without a newline", async () => {
    harness = openHarness();
    expect(await serve('{"jsonrpc":"2.0","id":3,"method":"ping"}')).toEqual([
      { jsonrpc: "2.0", id: 3, result: {} },
    ]);
  });

  it("answers bytes that are not UTF-8 with a parse error and keeps serving", async () => {
    harness = openHarness();
    const replies = await serve(
      Uint8Array.from([0xff, 0xfe, 0x0a]),
      '{"jsonrpc":"2.0","id":4,"method":"ping"}\n',
    );
    expect(replies.map(rpcErrorCode)).toEqual([-32700, undefined]);
  });

  it("answers text that is not JSON with a parse error and keeps serving", async () => {
    harness = openHarness();
    const replies = await serve('not json\n{"jsonrpc":"2.0","id":4,"method":"ping"}\n');
    expect(replies).toEqual([
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: the message is not valid JSON." },
      },
      { jsonrpc: "2.0", id: 4, result: {} },
    ]);
  });
});
