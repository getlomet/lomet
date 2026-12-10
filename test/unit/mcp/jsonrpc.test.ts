// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import { hasControlCharacters } from "../../../src/core/sanitize.js";
import {
  createLineReader,
  errorLine,
  field,
  parseIncoming,
  resultLine,
  serialize,
  type Frame,
} from "../../../src/mcp/jsonrpc.js";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

function readAll(maxBytes: number, ...parts: readonly string[]): readonly Frame[] {
  const reader = createLineReader(maxBytes);
  return [...parts.flatMap((part) => reader.push(encode(part))), ...reader.end()];
}

describe("createLineReader", () => {
  it("splits lines and drops blank ones", () => {
    expect(readAll(100, "a\n\n  \nb\r\nc")).toEqual([
      { kind: "line", text: "a" },
      { kind: "line", text: "b" },
      { kind: "line", text: "c" },
    ]);
  });

  it("reports a line over the cap once, as soon as it passes the cap", () => {
    const reader = createLineReader(4);
    expect(reader.push(encode("abc"))).toEqual([]);
    expect(reader.push(encode("de"))).toEqual([{ kind: "too-large" }]);
    expect(reader.push(encode("fghij"))).toEqual([]);
    expect(reader.push(encode("k\nok\n"))).toEqual([{ kind: "line", text: "ok" }]);
  });

  it("counts the cap in bytes, not characters", () => {
    // Two Thai characters are six UTF-8 bytes.
    expect(readAll(5, "ชอ\n")).toEqual([{ kind: "too-large" }]);
    expect(readAll(6, "ชอ\n")).toEqual([{ kind: "line", text: "ชอ" }]);
  });

  it("drops the rest of an over-long last line when the input ends", () => {
    expect(readAll(2, "abcdef")).toEqual([{ kind: "too-large" }]);
  });

  it("reports bytes that are not UTF-8", () => {
    const reader = createLineReader(10);
    expect(reader.push(Uint8Array.from([0xc3, 0x28, 0x0a]))).toEqual([{ kind: "not-utf8" }]);
  });

  it("keeps memory bounded on a 100000-byte line with no newline", () => {
    const reader = createLineReader(1000);
    const started = performance.now();
    for (let index = 0; index < 100; index++) reader.push(encode("x".repeat(1000)));
    expect(reader.end()).toEqual([]);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});

describe("parseIncoming", () => {
  it("parses a request, a notification and a reply", () => {
    expect(parseIncoming('{"jsonrpc":"2.0","id":1,"method":"ping"}')).toEqual({
      kind: "request",
      id: 1,
      method: "ping",
      params: {},
    });
    expect(parseIncoming('{"jsonrpc":"2.0","method":"notifications/initialized"}')).toEqual({
      kind: "notification",
      method: "notifications/initialized",
    });
    expect(parseIncoming('{"jsonrpc":"2.0","id":"a","result":{}}')).toEqual({ kind: "response" });
  });

  it("refuses text that is not JSON", () => {
    expect(parseIncoming("{")).toEqual({ kind: "invalid", id: null, error: "parse-error" });
  });

  it("refuses a batch, a bare value and a wrong version", () => {
    for (const line of ["[]", '[{"jsonrpc":"2.0","id":1,"method":"ping"}]', "7", "null"]) {
      expect(parseIncoming(line)).toEqual({ kind: "invalid", id: null, error: "invalid-request" });
    }
    expect(parseIncoming('{"jsonrpc":"1.0","id":3,"method":"ping"}')).toEqual({
      kind: "invalid",
      id: 3,
      error: "invalid-request",
    });
  });

  it("refuses a request whose id is null or not a string or number", () => {
    for (const id of ["null", "true", "{}", "[1]"]) {
      expect(parseIncoming(`{"jsonrpc":"2.0","id":${id},"method":"ping"}`)).toEqual({
        kind: "invalid",
        id: null,
        error: "invalid-request",
      });
    }
  });

  it("refuses a message with no method", () => {
    expect(parseIncoming('{"jsonrpc":"2.0","id":2}')).toEqual({
      kind: "invalid",
      id: 2,
      error: "invalid-request",
    });
  });

  it("marks params that are not an object", () => {
    expect(parseIncoming('{"jsonrpc":"2.0","id":1,"method":"x","params":[1]}')).toMatchObject({
      params: null,
    });
  });

  it("reads fields only from the object itself", () => {
    const parsed = parseIncoming(
      '{"jsonrpc":"2.0","id":1,"method":"x","params":{"__proto__":{"name":"p"}}}',
    );
    expect(parsed.kind).toBe("request");
    if (parsed.kind !== "request" || parsed.params === null) return;
    expect(field(parsed.params, "name")).toBeUndefined();
    expect(field(parsed.params, "toString")).toBeUndefined();
  });
});

describe("serialize", () => {
  it("writes one line, with line breaks and control characters escaped", () => {
    const line = serialize({ text: "a\nb\u001b[31m " });
    expect(line.endsWith("\n")).toBe(true);
    expect(hasControlCharacters(line.slice(0, -1))).toBe(false);
  });

  it("builds results and errors with the JSON-RPC codes", () => {
    expect(resultLine(1, {})).toBe('{"jsonrpc":"2.0","id":1,"result":{}}\n');
    expect(errorLine(null, "parse-error")).toBe(
      '{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error: the message is not valid JSON."}}\n',
    );
    expect(JSON.parse(errorLine("x", "method-not-found"))).toMatchObject({
      error: { code: -32601 },
    });
    expect(JSON.parse(errorLine("x", "internal"))).toMatchObject({ error: { code: -32603 } });
  });
});
