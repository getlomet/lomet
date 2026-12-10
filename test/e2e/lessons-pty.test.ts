// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Lessons into Me end to end (docs/memory-design.md section 10), through
// the built CLI: a project made at a terminal, a lesson proposed by
// `lomet mcp` started in the project's folder, and `lomet review` at a
// real pseudo terminal (python3 pty, POSIX only) with the keys a, e, k, d, s
// and u typed ahead in one write. In a pipe, and with CLAUDECODE=1, review
// and approve refuse.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { builtCliPath } from "./cli-path.js";
import { runLomet } from "./helpers.js";
import { POSIX, runAtTerminal } from "./pty.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-e2e-lessons-")));
const home = path.join(base, "home");
const dataDir = path.join(home, ".lomet");
const folder = path.join(home, "Work", "mv-client-a");

function env(extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  return { LOMET_HOME: dataDir, HOME: home, USERPROFILE: home, ...extra };
}

/** One MCP session in `cwd`: initialize, then each tool call; the text of each reply. */
function mcp(cwd: string, calls: readonly { name: string; args: unknown }[]): readonly string[] {
  const lines = [
    {
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "claude-code", version: "1" },
      },
    },
    ...calls.map((call, index) => ({
      jsonrpc: "2.0",
      id: index + 1,
      method: "tools/call",
      params: { name: call.name, arguments: call.args },
    })),
  ];
  const systemRoot = process.env.SystemRoot;
  const result = spawnSync(process.execPath, [builtCliPath(), "mcp"], {
    cwd,
    env: { ...(systemRoot === undefined ? {} : { SystemRoot: systemRoot }), ...env() },
    encoding: "utf8",
    input: `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
  });
  return result.stdout
    .split("\n")
    .filter((line) => line !== "")
    .slice(1)
    .map((line) => {
      const reply = JSON.parse(line) as { result?: { content?: { text?: string }[] } };
      return reply.result?.content?.[0]?.text ?? "";
    });
}

function cardId(stdout: string): string {
  const id = /card=([0-9A-HJKMNP-TV-Z]{26})/u.exec(stdout)?.[1];
  if (id === undefined) throw new Error(`no card id in ${stdout}`);
  return id;
}

let source = "";

beforeAll(() => {
  fs.mkdirSync(folder, { recursive: true });
  if (POSIX) {
    const made = runAtTerminal(["project", "create", "MV Client A", "--private", "Somchai"], {
      cwd: folder,
      env: env(),
    });
    if (made.status !== 0) throw new Error(made.output);
  }
  source = cardId(
    runLomet(["remember", "Cut on the downbeat of the Client A chorus"], {
      cwd: folder,
      env: env(),
    }).stdout,
  );
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe.skipIf(!POSIX)("lessons into Me at a terminal", () => {
  it("proposes over MCP, refuses review in a pipe, and reviews every key at a terminal", () => {
    const texts = mcp(folder, [
      {
        name: "brain_propose_lesson",
        args: {
          text: "Lesson one holds anywhere.",
          source_ids: [source],
          left_out: ["client names"],
        },
      },
      {
        name: "brain_propose_lesson",
        args: { text: "Lesson two holds anywhere.", source_ids: [source] },
      },
      {
        name: "brain_propose_lesson",
        args: { text: "Lesson three holds anywhere.", source_ids: [source] },
      },
      { name: "brain_propose_lesson", args: { text: "Ask Somchai first.", source_ids: [source] } },
    ]);
    expect(texts.slice(0, 3)).toEqual(
      Array.from(
        { length: 3 },
        () =>
          "This lesson is waiting for the user to review. Nothing has been added to Me yet. Tell them to run lomet review.",
      ),
    );
    expect(texts[3]).toContain("it contains a private word from this project");
    expect(runLomet(["now"], { cwd: folder, env: env() }).stdout).toMatch(/ waiting=3\n$/u);

    const refused =
      "lomet review needs you at the keyboard. Nothing was reviewed.\n   Run it in a terminal.\n";
    expect(runLomet(["review"], { cwd: folder, env: env() })).toEqual({
      stdout: "",
      stderr: refused,
      status: 1,
    });
    const inAi = runAtTerminal(["review"], {
      cwd: folder,
      env: env({ CLAUDECODE: "1" }),
      input: "a\n",
    });
    expect(inAi.status).toBe(1);
    expect(inAi.output).toContain("lomet review needs you at the keyboard.");

    const run = runAtTerminal(["review"], {
      cwd: folder,
      env: env(),
      // The keys up to the first a are typed ahead; the rest after the code.
      input: "z\nu\ne\nEdited lesson one\na\n",
      after: "New lesson for Me",
      code: "shown",
      afterCode: "u\nk\nd\ns\n",
    });

    expect(run.helperStderr).not.toContain("TIMEOUT");
    expect(run.status).toBe(0);
    for (const line of [
      "New lesson for Me  (1 of 3)",
      "   Learned from: MV Client A",
      "   Left out: client names",
      "That's not a key. Use a, e, k, d, s, or u.",
      "There's nothing to undo yet.",
      "Edited. This lesson is not in Me yet.",
      "Saved in Me. The AI can see it in every project.",
      "Undone. This lesson is waiting again.",
      "Kept in MV Client A only. It was not added to Me.",
      "Discarded. This lesson was not added to Me.",
      "Skipped. You can review it later.",
      "Type ",
      " to approve lessons for Me: ",
      "Reviewed 2 lessons: 1 kept in a project, 1 discarded.",
      "   1 skipped. Review it later: lomet review",
    ]) {
      expect(run.output, line).toContain(line);
    }
    expect(runLomet(["now"], { cwd: folder, env: env() }).stdout).toMatch(/ waiting=1\n$/u);
  });

  it("approves nothing when the answers are typed ahead of the code, as a script would", () => {
    const run = runAtTerminal(["review"], {
      cwd: folder,
      env: env(),
      input: "a\nK7QMX\n",
      after: "New lesson for Me",
    });
    expect(run.helperStderr).not.toContain("TIMEOUT");
    expect(run.status).toBe(1);
    expect(run.output).toContain("lomet: that is not the code shown. Nothing was approved.");
    expect(runLomet(["now"], { cwd: folder, env: env() }).stdout).toMatch(/ waiting=1\n$/u);
  });

  it("approves the last lesson at a terminal, which only then reaches recall", () => {
    const run = runAtTerminal(["review"], {
      cwd: folder,
      env: env(),
      input: "a\n",
      after: "New lesson for Me",
      code: "shown",
      afterCode: "\n",
    });
    expect(run.status).toBe(0);
    expect(run.output).toContain("Reviewed 1 lesson: 1 saved in Me.");
    expect(mcp(folder, [{ name: "brain_recall", args: { query: "lesson three" } }])[0]).toContain(
      "Lesson three holds anywhere.",
    );
  });

  it("approves a pending card with lomet approve only at a terminal", () => {
    const rule = cardId(
      runLomet(["remember", "--kind", "rule", "Squash merges"], { cwd: folder, env: env() }).stdout,
    );
    expect(runLomet(["approve", rule], { cwd: folder, env: env() }).status).toBe(1);
    // Answers typed ahead, before the code is on the screen, cannot know it.
    const blind = runAtTerminal(["approve", rule], {
      cwd: folder,
      env: env(),
      code: { typed: "AAAAA" },
    });
    expect(blind.helperStderr).not.toContain("TIMEOUT");
    expect(blind.status).toBe(1);
    expect(blind.output).toContain("lomet: that is not the code shown. Nothing was approved.");
    const nothing = runAtTerminal(["approve", rule], {
      cwd: folder,
      env: env(),
      input: "\n",
      after: "Type ",
    });
    expect(nothing.status).toBe(1);
    expect(nothing.output).toContain("lomet: no code was typed. Nothing was approved.");
    const approved = runAtTerminal(["approve", rule], { cwd: folder, env: env(), code: "shown" });
    expect(approved.helperStderr).not.toContain("TIMEOUT");
    expect(approved.status).toBe(0);
    expect(approved.output).toMatch(new RegExp(`Type [A-Z2-9]{5} to approve card ${rule}: `, "u"));
    expect(approved.output).toContain(`Approved card ${rule}. The AI can use it now.`);
  });

  it("makes the project secret at a terminal, keeping its lesson in Me on k", () => {
    const piped = runLomet(["project", "secret", "MV Client A"], { cwd: folder, env: env() });
    expect(piped.status).toBe(1);
    expect(piped.stderr).toContain("lomet project secret asks questions");

    const run = runAtTerminal(["project", "secret", "MV Client A"], {
      cwd: folder,
      env: env(),
      input: "z\nk\n",
      after: "Make MV Client A secret?",
    });

    expect(run.helperStderr).not.toContain("TIMEOUT");
    expect(run.status).toBe(0);
    for (const line of [
      "   Me has 1 lesson learned from this project:",
      '   1. "Lesson three holds anywhere."',
      "   [r] remove it from Me   [k] keep it in Me   [c] cancel",
      "That's not a key. Use r, k, or c.",
      "Done. MV Client A is now secret.",
      "   1 lesson was kept in Me. It still shows this project\n   as where it came from.",
      "   Nothing more from it goes to Me, and AI in other projects\n   can't see it.",
    ]) {
      expect(run.output, line).toContain(line);
    }
    const privacy = runAtTerminal(["privacy"], { cwd: home, env: env() });
    expect(privacy.output).toContain("   MV Client A: 1  (you kept it when it was made secret)\n");
    expect(runLomet(["privacy"], { cwd: home, env: env() }).stdout).not.toContain("MV Client A");
    const recalled = mcp(home, [{ name: "brain_recall", args: { query: "lesson three" } }])[0];
    expect(recalled).toContain("Lesson three holds anywhere.");
    expect(recalled).not.toContain("MV Client A");
  });

  it("makes it not secret at a terminal only with the code, not the project's name", () => {
    const named = runAtTerminal(["project", "not-secret", "MV Client A"], {
      cwd: folder,
      env: env(),
      code: { typed: "MV Client A" },
    });
    expect(named.status).toBe(1);
    expect(named.output).toContain("lomet: that is not the code shown. Nothing was changed.");

    const run = runAtTerminal(["project", "not-secret", "MV Client A"], {
      cwd: folder,
      env: env(),
      code: "shown",
    });

    expect(run.helperStderr).not.toContain("TIMEOUT");
    expect(run.status).toBe(0);
    for (const line of [
      "Make MV Client A not secret?",
      "   Press Enter to cancel.",
      " to make MV Client A not secret: ",
      "Done. MV Client A is not secret anymore.",
      "   Lomet can suggest lessons from it for Me, after you approve them.",
    ]) {
      expect(run.output, line).toContain(line);
    }
    expect(runLomet(["now"], { cwd: folder, env: env() }).stdout).toContain(
      'project="MV Client A" source=folder',
    );
  });
});
