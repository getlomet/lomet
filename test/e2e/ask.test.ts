// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet ask` through a real bundle of src/cli/main.ts. main loads
// node:sqlite with its literal import() and reads the time zone, so this is
// the one place those run. The bundle is built into its own temp dir, never
// into dist/, and LOMET_HOME points into another temp dir.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cliBuildOptions } from "../../scripts/cli-build-options.mjs";
import { POSIX, runAtTerminal } from "./pty.js";

const outDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-ask-e2e-")));
const bundle = path.join(outDir, "cli.mjs");
const homes: string[] = [];

beforeAll(async () => {
  // The options scripts/build.mjs uses, so the bundle behaves like dist/cli.js.
  await build({ ...cliBuildOptions(bundle, "0.0.0-test"), metafile: false });
});

afterAll(() => {
  for (const home of homes) fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(outDir, { recursive: true, force: true });
});

function newHome(): string {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-ask-home-")));
  homes.push(home);
  return home;
}

function runAsk(
  home: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): { readonly stdout: string; readonly stderr: string; readonly status: number | null } {
  const systemRoot = process.env.SystemRoot;
  const outcome = spawnSync(process.execPath, [bundle, "ask", ...args], {
    cwd: home,
    encoding: "utf8",
    env: {
      LANG: "en_US.UTF-8",
      HOME: home,
      USERPROFILE: home,
      LOMET_HOME: path.join(home, ".lomet"),
      TZ: "Asia/Bangkok",
      ...(systemRoot === undefined ? {} : { SystemRoot: systemRoot }),
      ...env,
    },
  });
  return { stdout: outcome.stdout, stderr: outcome.stderr, status: outcome.status };
}

interface McpReply {
  readonly id: unknown;
  readonly result?: { readonly content?: readonly { readonly text: string }[] };
}

/** One `lomet mcp` session: initialize, then each tool call in turn; returns the call texts. */
function runMcpCalls(
  home: string,
  calls: readonly { readonly name: string; readonly args: Record<string, unknown> }[],
): { readonly texts: readonly string[]; readonly stderr: string; readonly status: number | null } {
  const systemRoot = process.env.SystemRoot;
  const messages = [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "claude-code", version: "2.0.0" },
      },
    },
    ...calls.map((call, index) => ({
      jsonrpc: "2.0",
      id: index + 2,
      method: "tools/call",
      params: { name: call.name, arguments: call.args },
    })),
  ];
  const outcome = spawnSync(process.execPath, [bundle, "mcp"], {
    cwd: home,
    encoding: "utf8",
    input: messages.map((message) => `${JSON.stringify(message)}\n`).join(""),
    env: {
      HOME: home,
      USERPROFILE: home,
      LOMET_HOME: path.join(home, ".lomet"),
      ...(systemRoot === undefined ? {} : { SystemRoot: systemRoot }),
    },
  });
  const replies = outcome.stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as McpReply)
    .slice(1);
  return {
    texts: replies.map((reply) => reply.result?.content?.[0]?.text ?? ""),
    stderr: outcome.stderr,
    status: outcome.status,
  };
}

describe("lomet ask (e2e)", () => {
  it("opens a new memory, asks nothing and prints no warning", () => {
    const home = newHome();

    const run = runAsk(home, []);

    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("Asked 0 of 3 today\n\nNothing to ask today.\n");
    expect(fs.existsSync(path.join(home, ".lomet", "brain.db"))).toBe(true);
  });

  it("refuses an answer for a card that is not in the box with exit 1", () => {
    const run = runAsk(newHome(), ["no", "01KAAAAAAAAAAAAAAAAAAAAAAA"]);

    expect(run.status).toBe(1);
    expect(run.stderr.split("\n")[0]).toBe(
      "lomet: no card with id `01KAAAAAAAAAAAAAAAAAAAAAAA` is waiting in the box.",
    );
  });

  it("asks about a card lomet mcp saved for review, and a yes lets lomet mcp recall it", () => {
    const home = newHome();
    const text = "The staging server runs on port 8443";

    const saved = runMcpCalls(home, [
      { name: "brain_remember", args: { text, origin: "web", source_ref: "https://example.test" } },
      { name: "brain_recall", args: { query: "staging port" } },
    ]);
    expect(saved.status).toBe(0);
    expect(saved.stderr).toBe("");
    expect(saved.texts[0]).toMatch(/^Saved in Me for the user to review\./u);
    expect(saved.texts[1]).toBe("No memory cards match.");

    const box = runAsk(home, []);
    expect(box.status).toBe(0);
    expect(box.stdout).toContain(`1. ${text}\n`);
    const factId = /lomet ask yes ([0-9A-Z]{26})/u.exec(box.stdout)?.[1];
    expect(factId).toBeDefined();

    // A yes is an approval: refused in a pipe, taken at a terminal (section 10).
    const piped = runAsk(home, ["yes", factId ?? ""]);
    expect(piped.status).toBe(1);
    expect(piped.stderr).toBe(
      `Approving needs you at the keyboard. Nothing was approved.\n   Run this in a terminal: lomet ask yes ${factId ?? ""}\n`,
    );
    if (!POSIX) return;
    const answered = runAtTerminal(["ask", "yes", factId ?? ""], {
      cwd: home,
      env: { HOME: home, USERPROFILE: home, LOMET_HOME: path.join(home, ".lomet") },
      code: "shown",
    });
    expect(answered.status).toBe(0);
    expect(answered.output).toMatch(
      new RegExp(
        `^Card ${factId ?? ""} \\(fact, pending\\):\\n   "${text}"\\nType ([A-Z2-9]{5}) to approve card ${factId ?? ""}: \\1\\nApproved\\. The AI can use it now\\.\\n$`,
        "u",
      ),
    );

    const recalled = runMcpCalls(home, [{ name: "brain_recall", args: { query: "staging port" } }]);
    expect(recalled.status).toBe(0);
    expect(recalled.texts[0]).toContain(`${factId ?? ""} (fact): ${text}`);
  });

  it("still opens the box when TZ names a zone Intl does not know", () => {
    // Node falls back to UTC for an unknown TZ, so the box still opens.
    const run = runAsk(newHome(), [], { TZ: "Not/AZone" });

    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });
});
