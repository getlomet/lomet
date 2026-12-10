// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet mcp` in process, on a temp LOMET_HOME, with an injected clock and
// stdin and stdout stand-ins.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMcpCommand, type McpCommandInput } from "../../../src/cli/mcp-command.js";
import { err, ok } from "../../../src/core/result.js";
import { errorLine } from "../../../src/mcp/jsonrpc.js";
import { createProject } from "../../../src/memory/projects.js";
import { remember } from "../../../src/memory/remember.js";
import { MCP_START_FAILED_LINES, MCP_STDERR_TEXT } from "../../../src/messages.js";
import type { Sqlite } from "../../../src/store/db.js";
import {
  DAY_MS,
  inferred,
  openTestStore,
  START_MS,
  typed,
  value,
} from "../memory/write-context.js";
import { sqlite } from "../store/sqlite.js";

let home: string;
beforeEach(() => {
  home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-mcp-command-")));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

interface Run {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function run(
  messages: readonly unknown[],
  overrides: Partial<McpCommandInput> & { readonly env?: Record<string, string> } = {},
): Promise<Run> {
  const written: string[] = [];
  const stderr: string[] = [];
  const encoder = new TextEncoder();
  const { env, ...rest } = overrides;
  const output = await runMcpCommand({
    environment: {
      env: env ?? { LOMET_HOME: home },
      isTTY: false,
      columns: undefined,
      platform: process.platform,
    },
    // No project has this folder, so the session reads Me only.
    cwd: home,
    stdio: {
      input: (async function* () {
        for (const message of messages) {
          await Promise.resolve();
          yield encoder.encode(`${JSON.stringify(message)}\n`);
        }
      })(),
      write: (text) => written.push(text),
    },
    writeStderr: (text) => stderr.push(text),
    nowMs: () => START_MS,
    randomBytes: (length) => new Uint8Array(length).fill(7),
    segmenterSource: { segmenter: Intl.Segmenter, icuVersion: "command-icu" },
    ...rest,
  });
  return {
    exitCode: output.exitCode,
    stdout: written.join("") + output.stdout,
    stderr: stderr.join("") + output.stderr,
  };
}

const remembers = (text: string): unknown => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: "brain_remember", arguments: { text, origin: "user_stated" } },
});

function brainDb(): string {
  return path.join(home, "brain.db");
}

function metaValue(key: string): unknown {
  const database = new sqlite.DatabaseSync(brainDb());
  try {
    return database.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value;
  } finally {
    database.close();
  }
}

describe("runMcpCommand", () => {
  it("serves until stdin closes, then exits 0 with nothing more to print", async () => {
    const outcome = await run([remembers("Likes rye bread")]);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.stderr).toBe("");
    expect(outcome.stdout).toMatch(
      /^\{"jsonrpc":"2\.0","id":1,"result":\{"content":\[\{"type":"text","text":"Saved as card /u,
    );
    // Windows has no POSIX modes: chmod there only sets the read-only bit.
    if (process.platform !== "win32") expect(fs.statSync(brainDb()).mode & 0o777).toBe(0o600);
  });

  it("archives pending items older than 30 days when it opens", async () => {
    const store = openTestStore({ kind: "file", path: brainDb() });
    const { factId } = value(remember(store.context, inferred("Old guess")));
    store.close();
    await run([], { nowMs: () => START_MS + 31 * DAY_MS });
    const database = new sqlite.DatabaseSync(brainDb());
    try {
      expect(database.prepare("SELECT status FROM facts WHERE id = ?").get(factId)?.status).toBe(
        "archived",
      );
    } finally {
      database.close();
    }
  });

  it("builds the search indexes with this Node's segmenter when it opens", async () => {
    await run([]);
    expect(String(metaValue("search_index"))).toContain('"icu":"command-icu"');
  });

  it("writes the markdown view when it opens and after each change", async () => {
    await run([remembers("Walks the dog at seven")]);
    const topic = path.join(home, "export/lomet-wiki/topics/global.md");
    expect(fs.readFileSync(topic, "utf8")).toContain("Walks the dog at seven");
  });

  it("writes no markdown view when view.enabled is false", async () => {
    fs.writeFileSync(path.join(home, "config.toml"), "[view]\nenabled = false\n");
    expect((await run([remembers("Hidden from files")])).exitCode).toBe(0);
    expect(fs.existsSync(path.join(home, "export"))).toBe(false);
  });

  it("saves the card and says on stderr when the markdown view cannot be written", async () => {
    // A file where the view folder should be makes every page write fail.
    fs.writeFileSync(path.join(home, "export"), "not a folder");
    const outcome = await run([remembers("Secret-ish card text")]);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toContain("Saved as card ");
    expect(outcome.stderr).toBe(`${MCP_STDERR_TEXT.viewNotUpdated}\n`.repeat(2));
    expect(outcome.stderr).not.toContain("Secret-ish");
  });

  it("adds the failure detail on stderr only under LOMET_DEBUG=1", async () => {
    fs.writeFileSync(path.join(home, "export"), "not a folder");
    const outcome = await run([], { env: { LOMET_HOME: home, LOMET_DEBUG: "1" } });
    expect(outcome.stderr.startsWith(`${MCP_STDERR_TEXT.viewNotUpdated}\n{"failures":`)).toBe(true);
  });

  it("refuses a database made by a newer Lomet", async () => {
    const database = new sqlite.DatabaseSync(brainDb());
    database.exec("PRAGMA user_version = 999");
    database.close();
    const outcome = await run([]);
    expect(outcome).toEqual({
      exitCode: 2,
      stdout: "",
      stderr: `lomet: the memory in ${home} was written by a newer version of Lomet.\nUpdate Lomet, then try again.\n`,
    });
  });

  it("refuses a brain.db that is not a database", async () => {
    fs.writeFileSync(brainDb(), "this is not sqlite ".repeat(100));
    const outcome = await run([]);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.stderr).toBe(
      `lomet: could not open the memory in ${home}.\nCheck that you can use that folder. If another Lomet process is busy, try again.\n`,
    );
  });

  it("refuses a data folder that is a file", async () => {
    const file = path.join(home, "plain-file");
    fs.writeFileSync(file, "x");
    const outcome = await run([], { env: { LOMET_HOME: file } });
    expect(outcome.exitCode).toBe(2);
    expect(outcome.stderr).toContain(`could not open the memory in ${file}.`);
  });

  it("refuses an invalid config.toml", async () => {
    fs.writeFileSync(path.join(home, "config.toml"), "[nope]\n");
    const outcome = await run([]);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.stderr).toContain(path.join(home, "config.toml"));
    expect(fs.existsSync(brainDb())).toBe(false);
  });

  it("refuses a config.toml that is not a file", async () => {
    fs.mkdirSync(path.join(home, "config.toml"));
    const outcome = await run([]);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.stderr).toContain("config.toml");
  });

  it("says which Node it needs when node:sqlite is missing", async () => {
    const outcome = await run([], {
      loadSqlite: () =>
        Promise.resolve(err({ kind: "sqlite-unavailable", cause: new Error("no module") })),
    });
    expect(outcome).toEqual({
      exitCode: 2,
      stdout: "",
      stderr: [
        "Lomet could not start. This Node.js does not include node:sqlite,",
        "   which Lomet needs (Node.js 22.16 or newer).",
        '   If you are in Claude Desktop, try turning off "Use built-in',
        '   Node.js for MCP" in Settings > Extensions > Advanced, and install',
        "   Node.js 22.16 or newer on this computer.",
        "",
      ].join("\n"),
    });
    expect(fs.existsSync(brainDb())).toBe(false);
  });

  it("keeps the start-failure lines within 80 columns, indented 3, with no note to verify a label", () => {
    for (const lines of Object.values(MCP_START_FAILED_LINES)) {
      for (const [index, line] of lines.entries()) {
        expect(line.length).toBeLessThanOrEqual(80);
        expect(line.startsWith("   ")).toBe(index > 0);
        expect(line).not.toMatch(/\[|verify/iu);
      }
    }
  });

  it("says what it needs, before opening the memory, when this SQLite has no FTS5", async () => {
    const outcome = await run([], {
      checkFullTextSearch: () => err({ kind: "fts5-unavailable", cause: new Error("no fts5") }),
    });
    expect(outcome).toEqual({
      exitCode: 2,
      stdout: "",
      stderr: [
        "Lomet could not start. The SQLite in this Node.js has no full-text",
        "   search (FTS5 with trigrams), which Lomet needs (Node.js 22.16 or newer).",
        '   If you are in Claude Desktop, try turning off "Use built-in',
        '   Node.js for MCP" in Settings > Extensions > Advanced, and install',
        "   Node.js 22.16 or newer on this computer.",
        "",
      ].join("\n"),
    });
    expect(fs.existsSync(brainDb())).toBe(false);
  });

  it("adds the cause with LOMET_DEBUG=1", async () => {
    const outcome = await run([], {
      env: { LOMET_HOME: home, LOMET_DEBUG: "1" },
      checkFullTextSearch: () => err({ kind: "fts5-unavailable", cause: "no such module: fts5" }),
    });
    expect(
      outcome.stderr.endsWith("Node.js 22.16 or newer on this computer.\nno such module: fts5\n"),
    ).toBe(true);
  });

  describe("with --me-only", () => {
    const recall = {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "brain_recall", arguments: { query: "bread" } },
    };

    function projectHoldingHome(): string {
      const store = openTestStore({ kind: "file", path: brainDb() });
      try {
        const project = value(
          createProject(store.context, {
            name: "Bakery",
            secret: false,
            privateWords: [],
            folder: home,
          }),
        );
        value(remember(store.context, typed("Me card: likes bread", { projectId: null })));
        value(
          remember(
            store.context,
            typed("Bakery card: bread ships Monday", { projectId: project.id }),
          ),
        );
        return project.id;
      } finally {
        store.close();
      }
    }

    it("reads Me only from a folder inside a project", async () => {
      projectHoldingHome();
      const outcome = await run([recall], { meOnly: true });
      expect(outcome.stdout).toContain("Me card: likes bread");
      expect(outcome.stdout).not.toContain("bread ships Monday");
    });

    it("ignores LOMET_PROJECT, with no warning", async () => {
      projectHoldingHome();
      const outcome = await run([recall], {
        meOnly: true,
        env: { LOMET_HOME: home, LOMET_PROJECT: "Bakery" },
      });
      expect(outcome.stderr).toBe("");
      expect(outcome.stdout).not.toContain("bread ships Monday");
    });

    it("saves new cards in Me", async () => {
      projectHoldingHome();
      await run([remembers("Likes rye bread")], { meOnly: true });
      const database = new sqlite.DatabaseSync(brainDb());
      try {
        expect(
          database.prepare("SELECT project_id FROM facts WHERE text = ?").get("Likes rye bread")
            ?.project_id,
        ).toBeNull();
      } finally {
        database.close();
      }
    });
  });

  describe("when a write's rollback fails", () => {
    /**
     * Which of the next COMMIT and ROLLBACK fail; each fails once. With
     * `onlyIn`, only in a transaction that ran a statement containing it.
     */
    interface Failing {
      commit: boolean;
      rollback: boolean;
      onlyIn?: string;
    }

    /** The markdown view's write: it records the pages it wrote. */
    const VIEW_WRITE = "INSERT INTO export_files";

    /**
     * node:sqlite with COMMIT and ROLLBACK made to fail on demand. The
     * failure is a real SQLite error, from a statement that cannot run.
     */
    function failingBinding(failing: Failing): Sqlite {
      class FailingDatabase extends sqlite.DatabaseSync {
        private ranTarget = false;

        override prepare(sql: string): ReturnType<InstanceType<Sqlite["DatabaseSync"]>["prepare"]> {
          if (failing.onlyIn !== undefined && sql.includes(failing.onlyIn)) this.ranTarget = true;
          return super.prepare(sql);
        }

        override exec(sql: string): void {
          if (sql === "BEGIN IMMEDIATE") this.ranTarget = false;
          const due = failing.onlyIn === undefined || this.ranTarget;
          const fails =
            due &&
            ((sql === "COMMIT" && failing.commit) || (sql === "ROLLBACK" && failing.rollback));
          if (!fails) {
            super.exec(sql);
            return;
          }
          if (sql === "COMMIT") failing.commit = false;
          else failing.rollback = false;
          super.exec("SELECT * FROM lomet_test_no_such_table");
        }
      }
      return { DatabaseSync: FailingDatabase };
    }

    /**
     * Serves `messages`. The failures are armed after start-up, before the
     * first message, or before start-up with `armAtStart`.
     */
    async function serveFailing(
      failing: Failing,
      messages: readonly unknown[],
      options: { readonly armAtStart?: boolean; readonly debug?: boolean } = {},
    ): Promise<Run> {
      const armed: Failing = { commit: false, rollback: false };
      if (options.armAtStart === true) Object.assign(armed, failing);
      const written: string[] = [];
      const stderr: string[] = [];
      const encoder = new TextEncoder();
      const output = await runMcpCommand({
        environment: {
          env:
            options.debug === true ? { LOMET_HOME: home, LOMET_DEBUG: "1" } : { LOMET_HOME: home },
          isTTY: false,
          columns: undefined,
          platform: process.platform,
        },
        cwd: home,
        stdio: {
          input: (async function* () {
            Object.assign(armed, failing);
            for (const message of messages) {
              await Promise.resolve();
              yield encoder.encode(`${JSON.stringify(message)}\n`);
            }
          })(),
          write: (text) => written.push(text),
        },
        writeStderr: (text) => stderr.push(text),
        nowMs: () => START_MS,
        randomBytes: (length) => new Uint8Array(length).fill(7),
        segmenterSource: { segmenter: Intl.Segmenter, icuVersion: "command-icu" },
        loadSqlite: () => Promise.resolve(ok(failingBinding(armed))),
      });
      return {
        exitCode: output.exitCode,
        stdout: written.join("") + output.stdout,
        stderr: stderr.join("") + output.stderr,
      };
    }

    const ping = { jsonrpc: "2.0", id: 2, method: "ping" };

    it("answers the call with an internal error, says so on stderr and exits 2", async () => {
      const outcome = await serveFailing({ commit: true, rollback: true }, [
        remembers("Lost in a closed connection"),
        ping,
      ]);
      expect(outcome).toEqual({
        exitCode: 2,
        stdout: errorLine(1, "internal"),
        stderr: `${MCP_STDERR_TEXT.storeClosed}\n`,
      });
    });

    it("tells the user, within 80 columns, that the server stopped and how to reconnect it", async () => {
      const outcome = await serveFailing({ commit: true, rollback: true }, [remembers("Lost")]);
      expect(outcome.stderr).toBe(
        [
          "lomet mcp: a memory change failed and could not be undone.",
          "The server stopped.",
          "To keep using Lomet, reconnect it in your AI tool.",
          "In Claude Code, run /mcp, or start a new session.",
          "",
        ].join("\n"),
      );
    });

    it("keeps nothing of the write the connection could not finish", async () => {
      await serveFailing({ commit: true, rollback: true }, [remembers("Never committed")]);
      const database = new sqlite.DatabaseSync(brainDb());
      try {
        expect(database.prepare("SELECT count(*) AS n FROM facts").get()?.n).toBe(0);
      } finally {
        database.close();
      }
    });

    it("adds the cause after the line only under LOMET_DEBUG=1", async () => {
      const outcome = await serveFailing(
        { commit: true, rollback: true },
        [remembers("Debug me")],
        { debug: true },
      );
      expect(
        outcome.stderr.startsWith(`${MCP_STDERR_TEXT.storeClosed}\n{"kind":"rollback-failed"`),
      ).toBe(true);
    });

    it("serves nothing when the view rewrite at start-up closes the connection", async () => {
      const outcome = await serveFailing(
        { commit: true, rollback: true, onlyIn: VIEW_WRITE },
        [ping],
        { armAtStart: true },
      );
      expect(outcome).toEqual({
        exitCode: 2,
        stdout: "",
        stderr: `${MCP_STDERR_TEXT.storeClosed}\n`,
      });
    });

    it("stops with one stderr line when the view rewrite after a change closes it", async () => {
      const outcome = await serveFailing({ commit: true, rollback: true, onlyIn: VIEW_WRITE }, [
        remembers("Saved before the view failed"),
        ping,
      ]);
      expect(outcome).toEqual({
        exitCode: 2,
        stdout: errorLine(1, "internal"),
        stderr: `${MCP_STDERR_TEXT.storeClosed}\n`,
      });
    });

    it("keeps the change committed before the view rewrite closed the connection", async () => {
      await serveFailing({ commit: true, rollback: true, onlyIn: VIEW_WRITE }, [
        remembers("Saved before the view failed"),
      ]);
      const database = new sqlite.DatabaseSync(brainDb());
      try {
        expect(database.prepare("SELECT text FROM facts").get()?.text).toBe(
          "Saved before the view failed",
        );
      } finally {
        database.close();
      }
    });

    it("keeps serving after a write that fails and rolls back", async () => {
      const outcome = await serveFailing({ commit: true, rollback: false }, [
        remembers("Rolled back cleanly"),
        ping,
      ]);
      const replies = outcome.stdout.split("\n").filter((line) => line !== "");
      expect([outcome.exitCode, outcome.stderr, replies.length, replies[1]]).toEqual([
        0,
        "",
        2,
        '{"jsonrpc":"2.0","id":2,"result":{}}',
      ]);
      expect(replies[0]).toMatch(/^\{"jsonrpc":"2\.0","id":1,"result":\{.*"isError":true/u);
    });
  });

  it("refuses a relative LOMET_HOME", async () => {
    const outcome = await run([], { env: { LOMET_HOME: "relative" } });
    expect(outcome.exitCode).toBe(2);
    expect(outcome.stderr).toContain("LOMET_HOME");
  });
});
