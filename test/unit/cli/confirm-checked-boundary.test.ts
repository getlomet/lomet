// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// A file a delete waits on is confirmed only by a person typing its name in
// a terminal, so confirmCheckedFile must never
// be reachable over MCP or from a hook, and only it writes an attest op.
// Alongside delete-confirm-boundary.test.ts, which guards the delete code.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve("src");
const PURGE = "memory/purge.ts";
const RUNNER = "cli/memory-commands.ts";
/** Trees whose code an AI can drive. */
const AI_FACING = ["mcp/", "hooks/"];

function sourceFiles(): readonly string[] {
  return fs
    .readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts"))
    .map((name) => name.split(path.sep).join("/"));
}

function read(file: string): string {
  return fs.readFileSync(path.join(SRC, file), "utf8");
}

describe("the confirm-checked boundary", () => {
  it("calls confirmCheckedFile only from the CLI runner", () => {
    const callers = sourceFiles().filter(
      (file) => file !== PURGE && read(file).includes("confirmCheckedFile"),
    );
    expect(callers).toEqual([RUNNER]);
  });

  it("writes an attest op only in the purge code", () => {
    const writers = sourceFiles().filter((file) => read(file).includes('type: "attest"'));
    expect(writers).toEqual([PURGE]);
  });

  it("never names the attest op, the record or the confirm in MCP or hook modules", () => {
    const aiFacing = sourceFiles().filter((file) =>
      AI_FACING.some((tree) => file.startsWith(tree)),
    );
    expect(aiFacing.length).toBeGreaterThan(0);
    const leaks = aiFacing.filter((file) =>
      /attest|confirm-checked|confirmChecked|purge_pending|readPendingPurge/u.test(read(file)),
    );
    expect(leaks).toEqual([]);
  });
});
