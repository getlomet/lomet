// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// An MCP server over a fresh in-memory store with the injected clock, for
// the server and tool tests. Replies are parsed back from the exact bytes
// the server would write.

import { createBrain, type Brain, type BrainSession } from "../../../src/memory/brain.js";
import { ME_ONLY, type SessionLayer } from "../../../src/memory/visible.js";
import { createMcpServer, type McpServer } from "../../../src/mcp/server.js";
import { openTestStore, type TestStore } from "../memory/write-context.js";

export const DATA_DIR = "/home/test/.lomet";

export interface Harness {
  readonly store: TestStore;
  readonly server: McpServer;
  readonly brain: Brain;
  /** How many times the brain asked for the markdown view to be written. */
  afterWrites(): number;
  internalErrors(): readonly unknown[];
  /** Sends one message as a line and returns the raw reply line, if any. */
  sendRaw(line: string): string | undefined;
  /** Sends one message and returns the parsed reply. */
  send(message: unknown): unknown;
  /** A tools/call; returns the parsed reply. */
  call(name: string, args?: unknown): unknown;
  close(): void;
}

export function openHarness(
  options: {
    readonly brain?: (brain: Brain) => Brain;
    /** The server's storeClosed; never closed when left out. */
    readonly storeClosed?: () => boolean;
    /** The session's layer, asked on every call; Me only when left out. */
    readonly layer?: () => SessionLayer;
    /** The whole session, asked on every call; takes the place of `layer` when given. */
    readonly session?: () => BrainSession;
  } = {},
): Harness {
  const store = openTestStore();
  let afterWrites = 0;
  const internalErrors: unknown[] = [];
  const realBrain = createBrain({
    ...store.context,
    currentSession: () =>
      options.session?.() ?? { kind: "layer", layer: options.layer?.() ?? ME_ONLY },
    afterWrite: () => {
      afterWrites++;
    },
  });
  const brain = options.brain === undefined ? realBrain : options.brain(realBrain);
  const server = createMcpServer({
    brain,
    dataDir: DATA_DIR,
    version: "9.9.9",
    onInternalError: (error) => internalErrors.push(error),
    storeClosed: options.storeClosed ?? (() => false),
  });
  let nextId = 100;
  const sendRaw = (line: string): string | undefined => server.handle({ kind: "line", text: line });
  const send = (message: unknown): unknown => {
    const reply = sendRaw(JSON.stringify(message));
    return reply === undefined ? undefined : parseReply(reply);
  };
  return {
    store,
    server,
    brain,
    afterWrites: () => afterWrites,
    internalErrors: () => internalErrors,
    sendRaw,
    send,
    call: (name, args) =>
      send({
        jsonrpc: "2.0",
        id: nextId++,
        method: "tools/call",
        params: args === undefined ? { name } : { name, arguments: args },
      }),
    close: () => {
      store.close();
    },
  };
}

export function parseReply(line: string): unknown {
  if (!line.endsWith("\n") || line.slice(0, -1).includes("\n")) {
    throw new Error("a reply must be exactly one line");
  }
  return JSON.parse(line);
}

function member(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** The text block of a tools/call result. */
export function toolText(reply: unknown): string {
  const content = member(member(reply, "result"), "content");
  const first: unknown = Array.isArray(content) ? content[0] : undefined;
  const text = member(first, "text");
  if (typeof text !== "string") throw new Error(`no tool text in ${JSON.stringify(reply)}`);
  return text;
}

export function isToolError(reply: unknown): boolean {
  return member(member(reply, "result"), "isError") === true;
}

export function rpcErrorCode(reply: unknown): unknown {
  return member(member(reply, "error"), "code");
}

/** The id from a "Saved as card <id> in ..." reply. */
export function savedId(reply: unknown): string {
  const match = /^Saved as card ([0-9A-Z]{26}) in /u.exec(toolText(reply));
  if (match?.[1] === undefined) throw new Error(`not a saved reply: ${toolText(reply)}`);
  return match[1];
}
