// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet mcp` end to end. The bundle is built with
// the options scripts/build.mjs uses for dist/cli.js, into a temp directory
// of this run, so the test never writes to dist/. Each test gets its own
// LOMET_HOME.

import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cliBuildOptions } from "../../scripts/cli-build-options.mjs";
import { sqlite } from "../unit/store/sqlite.js";
import { markEsModuleFolder } from "./module-folder.js";

const outDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-mcp-e2e-")));
const cli = path.join(outDir, "cli.js");

beforeAll(async () => {
  markEsModuleFolder(outDir);
  await build({ ...cliBuildOptions(cli, "0.0.0-test"), metafile: false });
});

afterAll(() => {
  fs.rmSync(outDir, { recursive: true, force: true });
});

function newHome(): string {
  return fs.mkdtempSync(path.join(outDir, "home-"));
}

function childEnv(home: string): Record<string, string> {
  const systemRoot = process.env.SystemRoot;
  return systemRoot === undefined
    ? { LOMET_HOME: home }
    : { LOMET_HOME: home, SystemRoot: systemRoot };
}

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "claude-code", version: "2.0.0" },
  },
};
const initialized = { jsonrpc: "2.0", method: "notifications/initialized" };

function toolCall(id: number, name: string, args: Record<string, unknown>): unknown {
  return { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } };
}

function input(messages: readonly unknown[]): string {
  return messages.map((message) => `${JSON.stringify(message)}\n`).join("");
}

interface Reply {
  readonly id: unknown;
  readonly result?: {
    readonly content?: readonly { readonly text: string }[];
    readonly isError?: boolean;
    readonly protocolVersion?: string;
    readonly instructions?: string;
  };
  readonly error?: { readonly code: number };
}

function replies(stdout: string): readonly Reply[] {
  return stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Reply);
}

function textOf(reply: Reply | undefined): string {
  return reply?.result?.content?.[0]?.text ?? "";
}

function runServer(
  home: string,
  messages: readonly unknown[],
): Promise<{ stdout: string; stderr: string; status: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "mcp"], { env: childEnv(home) });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ stdout, stderr, status });
    });
    child.stdin.end(input(messages));
  });
}

describe("lomet mcp over stdio", () => {
  it("serves a handshake and a tool call through dist/cli.js mcp", () => {
    const home = newHome();
    const run = spawnSync(process.execPath, [cli, "mcp"], {
      env: childEnv(home),
      encoding: "utf8",
      input: input([
        initialize,
        initialized,
        toolCall(2, "brain_remember", {
          text: "The user prefers pnpm over npm",
          origin: "user_stated",
        }),
        toolCall(3, "brain_recall", { query: "pnpm" }),
      ]),
    });
    expect(run.status).toBe(0);
    // No ExperimentalWarning, and nothing else, on stderr (memory-design A1).
    expect(run.stderr).toBe("");
    const [hello, saved, recalled, ...rest] = replies(run.stdout);
    expect(rest).toEqual([]);
    expect(hello?.id).toBe(1);
    expect(hello?.result?.protocolVersion).toBe("2025-06-18");
    expect(hello?.result?.instructions).toContain(home);
    expect(saved?.result?.isError).toBe(false);
    expect(textOf(saved)).toMatch(
      /^Saved as card [0-9A-Z]{26} in Me, which every project shares\. It is marked unconfirmed/u,
    );
    expect(textOf(recalled)).toContain("The user prefers pnpm over npm");
  });

  it("writes the markdown view after a change", () => {
    const home = newHome();
    const run = spawnSync(process.execPath, [cli, "mcp"], {
      env: childEnv(home),
      encoding: "utf8",
      input: input([
        initialize,
        toolCall(2, "brain_remember", { text: "Deploys happen on Fridays", origin: "user_stated" }),
      ]),
    });
    expect(run.status).toBe(0);
    const topic = fs.readFileSync(path.join(home, "export/lomet-wiki/topics/global.md"), "utf8");
    expect(topic).toContain("Deploys happen on Fridays");
  });

  it("keeps every card when two servers write at once", async () => {
    const home = newHome();
    const writes = (prefix: string): unknown[] => [
      initialize,
      ...Array.from({ length: 40 }, (_, index) =>
        toolCall(index + 2, "brain_remember", {
          text: `${prefix} note number ${String(index)}`,
          origin: "user_stated",
        }),
      ),
    ];
    const [first, second] = await Promise.all([
      runServer(home, writes("alpha")),
      runServer(home, writes("beta")),
    ]);
    for (const run of [first, second]) {
      expect(run.status).toBe(0);
      expect(run.stderr).toBe("");
      const results = replies(run.stdout).slice(1);
      expect(results).toHaveLength(40);
      expect(results.every((reply) => reply.result?.isError === false)).toBe(true);
    }
    const database = new sqlite.DatabaseSync(path.join(home, "brain.db"));
    try {
      const row = database
        .prepare("SELECT count(*) AS n FROM facts WHERE status = 'current'")
        .get();
      expect(row?.n).toBe(80);
    } finally {
      database.close();
    }
  });

  it("starts every server when several open a new memory at once", async () => {
    // Each round is a new LOMET_HOME, so the servers make brain.db together
    // and race to switch it to WAL, as the servers of one session can.
    const failed: string[] = [];
    for (let round = 0; round < 10; round++) {
      const home = newHome();
      const runs = await Promise.all(
        Array.from({ length: 4 }, () => runServer(home, [initialize])),
      );
      for (const run of runs) {
        if (run.status !== 0 || run.stderr !== "")
          failed.push(`${String(run.status)} ${run.stderr}`);
      }
    }
    expect(failed).toEqual([]);
  });

  it("exits 2 with a message when LOMET_HOME is relative", () => {
    const run = spawnSync(process.execPath, [cli, "mcp"], {
      env: { LOMET_HOME: "relative/home" },
      encoding: "utf8",
      input: "",
    });
    expect(run.status).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("LOMET_HOME");
  });
});
