// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The stdio MCP server (docs/memory-design.md A5).
// Methods: initialize (protocol version negotiation; the result carries
// `instructions`), notifications/initialized, ping, tools/list and
// tools/call. Requests are answered one at a time, in order. A bad message
// gets a JSON-RPC error and the server keeps serving; a bug while handling
// one becomes an internal error for that request only. A store connection
// closed under the server (a failed rollback) is the one case that stops it.
//
// Streams come from cli/main through McpStdio; this module never touches
// `process`.

import { mcpInstructions } from "../messages.js";
import type { Brain } from "../memory/brain.js";
import { aiActor } from "../memory/types.js";
import {
  createLineReader,
  errorLine,
  field,
  isJsonObject,
  MAX_MESSAGE_BYTES,
  parseIncoming,
  resultLine,
  type Frame,
  type JsonObject,
  type RpcId,
} from "./jsonrpc.js";
import { callTool, isToolName, MCP_TOOLS } from "./tools.js";

/** Newest first. A client asking for another version gets the newest. */
export const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

/** The client name used for ops and uses when initialize gives no plain name. */
export const DEFAULT_CLIENT_NAME = "mcp-client";

export const SERVER_NAME = "lomet";

export interface McpServerDeps {
  readonly brain: Brain;
  /** Shown in `instructions`, so the user can see where the data is (A2). */
  readonly dataDir: string;
  readonly version: string;
  /**
   * Called with a throw from handling one message (a Lomet bug). cli/main
   * writes a fixed line to stderr; the cause never reaches stdout.
   */
  readonly onInternalError: (error: unknown) => void;
  /**
   * True once the memory's connection is closed under the server: a write
   * whose rollback failed closes it (store/db.ts), and every later call
   * would fail. The request in flight then gets an internal error and the
   * server stops; the user reconnects it from the client.
   */
  readonly storeClosed: () => boolean;
}

export interface McpServer {
  /** The reply to one frame as a line of text, or undefined when none is due. */
  handle(frame: Frame): string | undefined;
  /** The client name in use: from initialize, or DEFAULT_CLIENT_NAME. */
  clientName(): string;
  /** True when no further frame may be handled (see `storeClosed`). */
  stopped(): boolean;
}

export function createMcpServer(deps: McpServerDeps): McpServer {
  let client = DEFAULT_CLIENT_NAME;

  const initialize = (id: RpcId, params: JsonObject): string => {
    const requested = field(params, "protocolVersion");
    if (typeof requested !== "string") return errorLine(id, "invalid-params");
    const clientInfo = field(params, "clientInfo");
    const name = isJsonObject(clientInfo) ? field(clientInfo, "name") : undefined;
    client = typeof name === "string" && aiActor(name) !== undefined ? name : DEFAULT_CLIENT_NAME;
    const protocolVersion =
      SUPPORTED_PROTOCOL_VERSIONS.find((version) => version === requested) ??
      SUPPORTED_PROTOCOL_VERSIONS[0];
    return resultLine(id, {
      protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: deps.version },
      instructions: mcpInstructions(deps.dataDir),
    });
  };

  const callToolRequest = (id: RpcId, params: JsonObject): string => {
    const name = field(params, "name");
    if (typeof name !== "string") return errorLine(id, "invalid-params");
    if (!isToolName(name)) return errorLine(id, "unknown-tool");
    return resultLine(id, callTool(deps.brain, client, name, field(params, "arguments")));
  };

  const request = (id: RpcId, method: string, params: JsonObject | null): string => {
    switch (method) {
      case "ping":
        return resultLine(id, {});
      case "tools/list":
        return resultLine(id, { tools: MCP_TOOLS });
      case "initialize":
        return params === null ? errorLine(id, "invalid-params") : initialize(id, params);
      case "tools/call":
        return params === null ? errorLine(id, "invalid-params") : callToolRequest(id, params);
      default:
        return errorLine(id, "method-not-found");
    }
  };

  return {
    handle: (frame) => {
      switch (frame.kind) {
        case "too-large":
          return errorLine(null, "message-too-large");
        case "not-utf8":
          return errorLine(null, "parse-error");
        case "line":
          break;
      }
      const incoming = parseIncoming(frame.text);
      switch (incoming.kind) {
        case "invalid":
          return errorLine(incoming.id, incoming.error);
        // notifications/initialized, notifications/cancelled and the rest need
        // no reply; requests run to the end before the next is read, so
        // there is nothing to cancel.
        case "notification":
        case "response":
          return undefined;
        case "request": {
          // serveStdio stops at the first close; this guards any other caller.
          if (deps.storeClosed()) return errorLine(incoming.id, "internal");
          let reply: string;
          try {
            reply = request(incoming.id, incoming.method, incoming.params);
          } catch (error) {
            deps.onInternalError(error);
            return errorLine(incoming.id, "internal");
          }
          // The connection closed while this request ran; its result cannot
          // be trusted to describe what is stored.
          return deps.storeClosed() ? errorLine(incoming.id, "internal") : reply;
        }
      }
    },
    clientName: () => client,
    stopped: deps.storeClosed,
  };
}

/** The server's streams, from cli/main. */
export interface McpStdio {
  /** stdin: byte chunks until the client closes it. */
  readonly input: AsyncIterable<Uint8Array>;
  /** stdout: one call per reply line. */
  write(text: string): void;
}

/**
 * Serves until the input ends or the server stops. Frames after a stop,
 * in the same chunk or later, are not handled.
 */
export async function serveStdio(
  server: McpServer,
  stdio: McpStdio,
  maxMessageBytes: number = MAX_MESSAGE_BYTES,
): Promise<void> {
  const reader = createLineReader(maxMessageBytes);
  /** False once the server stopped. */
  const answer = (frames: readonly Frame[]): boolean => {
    for (const frame of frames) {
      const reply = server.handle(frame);
      if (reply !== undefined) stdio.write(reply);
      if (server.stopped()) return false;
    }
    return true;
  };
  for await (const chunk of stdio.input) {
    if (!answer(reader.push(chunk))) return;
  }
  answer(reader.end());
}
