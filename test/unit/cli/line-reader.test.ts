// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { createLineReader, type ChunkRead } from "../../../src/cli/line-reader.js";

/** A terminal that hands out these reads in order (null: a failed read), then the end of input. */
function terminal(...reads: readonly (string | null)[]): {
  readonly readChunk: () => ChunkRead;
  readonly readsLeft: () => number;
} {
  const left = [...reads];
  return {
    readChunk: () => {
      if (left.length === 0) return { kind: "end" };
      const next = left.shift();
      if (next === undefined || next === null) return { kind: "failed" };
      return { kind: "bytes", bytes: new TextEncoder().encode(next) };
    },
    readsLeft: () => left.length,
  };
}

describe("createLineReader", () => {
  it("answers every question in order when all answers arrive in one write", () => {
    const nextLine = createLineReader(terminal("Wedding B\ny\nAcme, Globex\n").readChunk, 4096);

    expect([nextLine(), nextLine(), nextLine()]).toEqual(["Wedding B", "y", "Acme, Globex"]);
    expect(nextLine()).toBeUndefined();
  });

  it("does not read again while a typed-ahead line is waiting", () => {
    const input = terminal("first\nsecond\n", "third\n");
    const nextLine = createLineReader(input.readChunk, 4096);

    expect(nextLine()).toBe("first");
    expect(nextLine()).toBe("second");
    expect(input.readsLeft()).toBe(1);
    expect(nextLine()).toBe("third");
  });

  it("joins a line split across reads and drops a final CR", () => {
    const nextLine = createLineReader(terminal("Wed", "ding\r\n").readChunk, 4096);

    expect(nextLine()).toBe("Wedding");
  });

  it("cuts a long line at the cap without turning the rest into the next answer", () => {
    const nextLine = createLineReader(terminal(`${"a".repeat(10)}\nnext\n`).readChunk, 4);

    expect([nextLine(), nextLine()]).toEqual(["aaaa", "next"]);
  });

  it("gives a last line with no newline, then the end of input", () => {
    const nextLine = createLineReader(terminal("yes").readChunk, 4096);

    expect([nextLine(), nextLine()]).toEqual(["yes", undefined]);
  });

  it("ends the input at a failed read", () => {
    const nextLine = createLineReader(terminal("par", null, "more\n").readChunk, 4096);

    expect([nextLine(), nextLine()]).toEqual([undefined, undefined]);
  });
});
