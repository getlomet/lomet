// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet mcp` inside a stand-in for Claude Desktop's built-in Node.js host
// (desktop-node-host.mjs): process.stdin's methods are bound to another
// stream and stdout goes to the parent as messages. Before the server read
// stdin through data events (src/cli/event-chunks.ts) it never saw a
// message there and Desktop timed out after 120 s.

import { fork, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { timeBudgetMs } from "../support/time-budget.js";
import { builtCliPath } from "./cli-path.js";

const HOST = path.resolve("test/e2e/desktop-node-host.mjs");
const REPLY_WAIT_MS = timeBudgetMs(10_000);

interface Reply {
  readonly id: unknown;
  readonly result?: {
    readonly protocolVersion?: string;
    readonly tools?: readonly {
      readonly name: string;
      readonly annotations?: { readonly readOnlyHint?: boolean };
    }[];
    readonly content?: readonly { readonly text: string }[];
  };
}

interface Host {
  /** Sends one message to the server, as Desktop does: one line per message. */
  send(message: unknown): void;
  /** The server's reply to request `id`; fails after REPLY_WAIT_MS. */
  reply(id: number): Promise<Reply>;
  /** Everything the host wrote to stderr so far. */
  stderr(): string;
}

let running: ChildProcess | undefined;
let home: string | undefined;

afterEach(async () => {
  const child = running;
  running = undefined;
  if (child?.exitCode === null && child.signalCode === null) {
    // Wait for the host (and the server in it) to exit: on Windows an open
    // brain.db cannot be deleted.
    const exited = new Promise<void>((resolve) =>
      child.once("exit", () => {
        resolve();
      }),
    );
    child.kill();
    await exited;
  }
  if (home !== undefined) {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  home = undefined;
});

function startHost(
  args: readonly string[],
  prepare?: (dataDir: string) => void,
  hostArgs: readonly string[] = [],
): Host {
  home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-desktop-host-")));
  prepare?.(home);
  const systemRoot = process.env.SystemRoot;
  const child = fork(HOST, [...hostArgs, builtCliPath(), ...args], {
    env:
      systemRoot === undefined
        ? { LOMET_HOME: home }
        : { LOMET_HOME: home, SystemRoot: systemRoot },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  running = child;
  let stdout = "";
  let stderr = "";
  const replies: Reply[] = [];
  const waiting = new Set<() => void>();
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  child.on("message", (message: unknown) => {
    if (typeof message !== "object" || message === null || !("content" in message)) return;
    if (typeof message.content !== "string") return;
    stdout += message.content;
    const lines = stdout.split("\n");
    stdout = lines.pop() ?? "";
    for (const line of lines) {
      if (line !== "") replies.push(JSON.parse(line) as Reply);
    }
    for (const wake of waiting) wake();
  });
  return {
    stderr: () => stderr,
    send: (message) => {
      child.send({ type: "stdin", data: JSON.stringify(message) });
    },
    reply: (id) =>
      new Promise((resolve, reject) => {
        const check = (): void => {
          const found = replies.find((reply) => reply.id === id);
          if (found === undefined) return;
          waiting.delete(check);
          clearTimeout(timer);
          resolve(found);
        };
        const timer = setTimeout(() => {
          waiting.delete(check);
          reject(
            new Error(
              `no reply to id ${String(id)} in ${String(REPLY_WAIT_MS)} ms; stderr: ${stderr}`,
            ),
          );
        }, REPLY_WAIT_MS);
        waiting.add(check);
        check();
      }),
  };
}

describe("lomet mcp under Claude Desktop's built-in Node.js host", () => {
  it("answers initialize, tools/list and a tool call sent through the host", async () => {
    const host = startHost(["mcp", "--me-only"]);
    host.send({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "claude-ai", version: "0.1.0" },
      },
    });
    expect((await host.reply(0)).result?.protocolVersion).toBe("2025-06-18");

    host.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    host.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const tools = (await host.reply(1)).result?.tools;
    expect(tools).toHaveLength(6);
    expect(tools?.find((tool) => tool.name === "brain_recall")?.annotations?.readOnlyHint).toBe(
      true,
    );

    host.send({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "brain_recall", arguments: { query: "coffee" } },
    });
    expect((await host.reply(2)).result?.content?.[0]?.text).toBe("No memory cards match.");
  });

  it("exits with code 2 when the server cannot start, though the host keeps the loop alive", async () => {
    const host = startHost(["mcp", "--me-only"], writeBadConfig);
    const exitCode = await hostExit();
    expect({ exitCode, namesTheFile: host.stderr().includes("config.toml") }).toEqual({
      exitCode: 2,
      namesTheFile: true,
    });
  });

  it("still exits with code 2 when the host never calls the write callback", async () => {
    const host = startHost(["mcp", "--me-only"], writeBadConfig, ["--drop-write-callback"]);
    const exitCode = await hostExit();
    expect({ exitCode, namesTheFile: host.stderr().includes("config.toml") }).toEqual({
      exitCode: 2,
      namesTheFile: true,
    });
  });
});

function writeBadConfig(dataDir: string): void {
  fs.writeFileSync(path.join(dataDir, "config.toml"), "[nope]\n");
}

/** The running host's exit code; fails after REPLY_WAIT_MS. */
function hostExit(): Promise<number | null> {
  const child = running;
  if (child === undefined) throw new Error("the host did not start");
  return new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`the host did not exit in ${String(REPLY_WAIT_MS)} ms`));
    }, REPLY_WAIT_MS);
    // "close" waits for stderr to end, so a check after it sees all of it.
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}
