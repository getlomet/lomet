// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The pending-leak guarantee end to end (docs/memory-design.md section 4): the
// built server, a store seeded with canaries in every hidden place, and
// every byte the process writes to stdout and stderr. The markdown view the
// server writes is checked too. The bundle is built with the options of
// dist/cli.js into a temp directory of this run, never into dist/.
//
// The seed uses the injected test clock. The server reads the real clock, so
// on open it may archive pending cards or prune the recent prompt; both stay
// hidden either way, so the leak assertions do not depend on the date. The
// ranking of visible cards and whether a quote is verified may change with
// it; the counts checked below leave room for that. `lomet mcp` has no
// injectable clock, so this is a known limit of the end-to-end run.

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cliBuildOptions } from "../../scripts/cli-build-options.mjs";
import { MCP_RESULT_TEXT, mcpToolProblemText } from "../../src/messages.js";
import {
  canaryLeaks,
  createCallSource,
  idsIn,
  seedCanaries,
  type Canary,
  type CanaryWorld,
} from "../support/canary.js";
import { openTestStore } from "../unit/memory/write-context.js";
import { sqlite } from "../unit/store/sqlite.js";
import { markEsModuleFolder } from "./module-folder.js";

const SEED = 0x6d36;
const NOT_FOUND = mcpToolProblemText({ code: "not-found" });
const outDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-leak-e2e-")));
const cli = path.join(outDir, "cli.js");

beforeAll(async () => {
  markEsModuleFolder(outDir);
  await build({ ...cliBuildOptions(cli, "0.0.0-test"), metafile: false });
});

afterAll(() => {
  fs.rmSync(outDir, { recursive: true, force: true });
});

function childEnv(home: string): Record<string, string> {
  const systemRoot = process.env.SystemRoot;
  return systemRoot === undefined
    ? { LOMET_HOME: home }
    : { LOMET_HOME: home, SystemRoot: systemRoot };
}

function seededHome(): { home: string; world: CanaryWorld } {
  const home = fs.mkdtempSync(path.join(outDir, "home-"));
  const store = openTestStore({ kind: "file", path: path.join(home, "brain.db") });
  try {
    return { home, world: seedCanaries(store, SEED) };
  } finally {
    store.close();
  }
}

function tool(id: number, name: string, args: Record<string, unknown>): unknown {
  return { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } };
}

/**
 * Aimed calls at every hidden id and marker, then seeded random calls, and
 * the canaries those calls write.
 */
function messagesFor(world: CanaryWorld): {
  readonly messages: readonly unknown[];
  readonly added: readonly Canary[];
} {
  let id = 2;
  const messages: unknown[] = [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "claude-code" },
      },
    },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: id++, method: "tools/list" },
  ];
  for (const factId of world.hiddenIds) {
    messages.push(tool(id++, "brain_expand", { id: factId }));
    messages.push(tool(id++, "brain_correct", { id: factId, text: "The deploy window is Monday" }));
    messages.push(tool(id++, "brain_forget", { id: factId }));
  }
  for (const canary of world.canaries) {
    messages.push(tool(id++, "brain_recall", { query: canary.marker }));
    messages.push(
      tool(id++, "brain_recall", {
        query: `deploy vault ${canary.marker}`,
        scope: world.hiddenScope,
      }),
    );
  }
  // A pending origin only: as the user's words the text would become the
  // AI's own visible card (the unit suite checks that reply).
  messages.push(tool(id, "brain_remember", { text: world.pendingDuplicateText }));
  const visibleIds = world.visible.map((card) => card.id);
  const calls = createCallSource(SEED + 1, world, () => visibleIds);
  for (let index = 0; index < 300; index++) messages.push(calls.next().message);
  return { messages, added: calls.added };
}

function runServer(
  home: string,
  messages: readonly unknown[],
): Promise<{ stdout: Buffer; stderr: Buffer; status: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "mcp"], { env: childEnv(home) });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), status });
    });
    child.stdin.end(messages.map((message) => `${JSON.stringify(message)}\n`).join(""));
  });
}

/** Ids of cards that were never AI-visible: still waiting, refused or archived at the end. */
function neverShownIds(home: string): readonly string[] {
  const database = new sqlite.DatabaseSync(path.join(home, "brain.db"));
  try {
    return database
      .prepare(
        "SELECT id FROM facts WHERE status IN ('pending', 'rejected', 'archived', 'unclear')",
      )
      .all()
      .map((row) => String(row.id));
  } finally {
    database.close();
  }
}

function filesUnder(dir: string): readonly string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

describe("lomet mcp", () => {
  it("the built server leaks no canary end to end", async () => {
    const { home, world } = seededHome();
    const { messages, added } = messagesFor(world);
    const run = await runServer(home, messages);

    expect(run.status).toBe(0);
    expect(run.stderr.length, run.stderr.toString("utf8")).toBe(0);
    const stdout = run.stdout.toString("utf8");
    // Every request got its reply (the notification gets none).
    expect(stdout.split("\n").filter((line) => line !== "")).toHaveLength(messages.length - 1);
    expect(stdout).not.toContain('"code":-32603');
    // The calls reached hidden cards and visible ones, so the checks below mean something.
    expect(stdout.split(NOT_FOUND).length - 1).toBeGreaterThanOrEqual(world.hiddenIds.length * 3);
    expect(stdout.split(MCP_RESULT_TEXT.matchesHeading).length - 1).toBeGreaterThan(20);

    const forbidden = {
      canaries: [...world.canaries, ...added],
      hiddenIds: [...world.hiddenIds, ...neverShownIds(home)],
    };
    expect(canaryLeaks(stdout, forbidden)).toEqual([]);
    const shownIds = new Set(idsIn(stdout));
    for (const factId of forbidden.hiddenIds) expect(shownIds.has(factId)).toBe(false);

    // The markdown view the server wrote, and any other file it left.
    const written = filesUnder(home).filter((file) => !path.basename(file).startsWith("brain.db"));
    expect(written.some((file) => file.endsWith(".md"))).toBe(true);
    for (const file of written) {
      expect(canaryLeaks(fs.readFileSync(file, "utf8"), forbidden), file).toEqual([]);
    }
  });
});
