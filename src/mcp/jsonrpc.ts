// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// JSON-RPC 2.0 over stdio for the MCP server (docs/memory-design.md A5): one
// message per line, at most 1 MiB per message. The line reader never holds
// more than the cap: a longer message is reported as soon as it passes the
// cap, and the rest of it is skipped up to its newline, so the server answers
// with an error and keeps serving. The cap counts every byte before the
// newline, a CR of a CRLF line end included. Every byte the server sends goes through
// `serialize`, the one place a message becomes text.

import { MCP_RPC_ERROR_TEXT } from "../messages.js";

export const MAX_MESSAGE_BYTES = 1024 * 1024;

const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;

export type RpcId = string | number;

export type RpcErrorId =
  | "parse-error"
  | "invalid-request"
  | "message-too-large"
  | "method-not-found"
  | "invalid-params"
  | "unknown-tool"
  | "internal";

/** JSON-RPC 2.0 error codes; MCP reports an unknown tool as invalid params. */
const RPC_ERROR_CODES: Readonly<Record<RpcErrorId, number>> = {
  "parse-error": -32700,
  "invalid-request": -32600,
  "message-too-large": -32600,
  "method-not-found": -32601,
  "invalid-params": -32602,
  "unknown-tool": -32602,
  internal: -32603,
};

/** A parsed JSON object. Fields are read only through `field`, never the prototype. */
export type JsonObject = Readonly<Record<string, unknown>>;

export type Incoming =
  | {
      readonly kind: "request";
      readonly id: RpcId;
      readonly method: string;
      /** Null when params was sent but is not an object (MCP params are objects). */
      readonly params: JsonObject | null;
    }
  | { readonly kind: "notification"; readonly method: string }
  /** A reply from the client; this server sends no requests, so it is dropped. */
  | { readonly kind: "response" }
  | {
      readonly kind: "invalid";
      readonly id: RpcId | null;
      readonly error: "parse-error" | "invalid-request";
    };

export type Frame =
  | { readonly kind: "line"; readonly text: string }
  /** A message passed the cap; nothing of it is kept. */
  | { readonly kind: "too-large" }
  | { readonly kind: "not-utf8" };

export interface LineReader {
  /** The complete frames this chunk finishes, in order. */
  push(chunk: Uint8Array): readonly Frame[];
  /** The last line when the input ends without a newline. */
  end(): readonly Frame[];
}

export function createLineReader(maxBytes: number = MAX_MESSAGE_BYTES): LineReader {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let held: Uint8Array[] = [];
  let heldBytes = 0;
  // Inside a message that already passed the cap: drop bytes up to its newline.
  let skipping = false;

  const finish = (): Frame | undefined => {
    const bytes = concat(held, heldBytes);
    held = [];
    heldBytes = 0;
    const end = bytes.length > 0 && bytes[bytes.length - 1] === CARRIAGE_RETURN ? -1 : undefined;
    const body = end === undefined ? bytes : bytes.subarray(0, end);
    let text: string;
    try {
      text = decoder.decode(body);
    } catch {
      // TextDecoder with fatal set throws only a TypeError for invalid UTF-8.
      return { kind: "not-utf8" };
    }
    return text.trim() === "" ? undefined : { kind: "line", text };
  };

  const hold = (part: Uint8Array): Frame | undefined => {
    if (skipping || part.length === 0) return undefined;
    if (heldBytes + part.length > maxBytes) {
      held = [];
      heldBytes = 0;
      skipping = true;
      return { kind: "too-large" };
    }
    held.push(part);
    heldBytes += part.length;
    return undefined;
  };

  return {
    push: (chunk) => {
      const frames: Frame[] = [];
      let start = 0;
      while (start <= chunk.length) {
        const newline = chunk.indexOf(NEWLINE, start);
        const stop = newline === -1 ? chunk.length : newline;
        const over = hold(chunk.subarray(start, stop));
        if (over !== undefined) frames.push(over);
        if (newline === -1) break;
        if (skipping) skipping = false;
        else {
          const frame = finish();
          if (frame !== undefined) frames.push(frame);
        }
        start = newline + 1;
      }
      return frames;
    },
    end: () => {
      if (skipping) {
        skipping = false;
        return [];
      }
      const frame = finish();
      return frame === undefined ? [] : [frame];
    },
  };
}

function concat(parts: readonly Uint8Array[], total: number): Uint8Array {
  if (parts.length === 1 && parts[0] !== undefined) return parts[0];
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

/** An own field of a parsed object; never a value from the prototype chain. */
export function field(object: JsonObject, key: string): unknown {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRpcId(value: unknown): value is RpcId {
  return typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

/** Parses one line. Batches are refused: MCP since 2025-06-18 has none. */
export function parseIncoming(line: string): Incoming {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    // JSON.parse throws only a SyntaxError for text that is not JSON.
    return { kind: "invalid", id: null, error: "parse-error" };
  }
  if (!isJsonObject(parsed)) return { kind: "invalid", id: null, error: "invalid-request" };
  const hasId = Object.hasOwn(parsed, "id");
  const id = field(parsed, "id");
  const knownId = isRpcId(id) ? id : null;
  if (field(parsed, "jsonrpc") !== "2.0") {
    return { kind: "invalid", id: knownId, error: "invalid-request" };
  }
  const method = field(parsed, "method");
  if (
    method === undefined &&
    hasId &&
    (Object.hasOwn(parsed, "result") || Object.hasOwn(parsed, "error"))
  ) {
    return { kind: "response" };
  }
  if (typeof method !== "string") return { kind: "invalid", id: knownId, error: "invalid-request" };
  if (!hasId) return { kind: "notification", method };
  if (knownId === null) return { kind: "invalid", id: null, error: "invalid-request" };
  const params = field(parsed, "params");
  return {
    kind: "request",
    id: knownId,
    method,
    params: params === undefined ? {} : isJsonObject(params) ? params : null,
  };
}

/** A whole message as one line of text, newline included. */
export function serialize(message: unknown): string {
  return `${JSON.stringify(message)}\n`;
}

export function resultLine(id: RpcId, result: unknown): string {
  return serialize({ jsonrpc: "2.0", id, result });
}

export function errorLine(id: RpcId | null, errorId: RpcErrorId): string {
  return serialize({
    jsonrpc: "2.0",
    id,
    error: { code: RPC_ERROR_CODES[errorId], message: MCP_RPC_ERROR_TEXT[errorId] },
  });
}
