// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet ask` through runCli, in process, on a brain.db in a temp LOMET_HOME.
// The clock, the time zone and the random source
// are injected; nothing reads the real clock or the real ~/.lomet.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli, type CliInput, type CliOutput } from "../../../src/cli/app.js";
import type { MemoryRuntime } from "../../../src/cli/ask.js";
import { createUlidFactory } from "../../../src/core/ulid.js";
import { openDataFs } from "../../../src/fs/data-fs.js";
import { correct, remember, type RememberInput } from "../../../src/memory/remember.js";
import { readFact } from "../../../src/memory/fact-row.js";
import { queueMarkdownEdits } from "../../../src/memory/markdown-view-store.js";
import { ME_ONLY, readAiVisibleFact, type AiVisibleFact } from "../../../src/memory/visible.js";
import { edit, pause } from "../../../src/memory/lifecycle.js";
import type { WriteContext } from "../../../src/memory/remember.js";
import { openBrainDatabase, type Database } from "../../../src/store/db.js";
import { sqlite, sqliteWithoutFts5 } from "../store/sqlite.js";
import { inferred, typed } from "../memory/write-context.js";
import { icuSegmenter } from "../search/test-segmenter.js";
import { codeTyper } from "./card-cli.js";

/** 2026-11-26T03:00:00.000Z, 10:00 in Bangkok. */
const START_MS = Date.UTC(2026, 10, 26, 3, 0, 0);
const DAY_MS = 24 * 60 * 60 * 1000;

let home: string;
let nowMs: number;
let seed: number;

beforeEach(() => {
  home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-ask-")));
  nowMs = START_MS;
  seed = 0;
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

function dataDir(): string {
  return path.join(home, ".lomet");
}

const randomBytes = (length: number): Uint8Array =>
  Uint8Array.from({ length }, (_, index) => (seed++ + index) % 256);

function memory(overrides: Partial<MemoryRuntime> = {}): MemoryRuntime {
  return { sqlite, timeZone: "Asia/Bangkok", randomBytes, segmenter: icuSegmenter, ...overrides };
}

function ask(
  argv: readonly string[],
  options: {
    readonly env?: Record<string, string>;
    readonly memory?: MemoryRuntime | undefined;
    /** A person at a terminal (the default); a yes needs one (memory-design section 10). */
    readonly atKeyboard?: boolean;
    /** What is typed at the confirm code prompt; the code shown by default. */
    readonly code?:
      { readonly kind: "shown" } | { readonly kind: "typed"; readonly line: string | undefined };
    /** Receives each confirm code prompt. */
    readonly codePrompts?: string[];
    /** Runs at the confirm code prompt, before the code is typed. */
    readonly whileCodePrompted?: () => void;
  } = {},
): CliOutput {
  const atKeyboard = options.atKeyboard ?? true;
  const input: CliInput = {
    argv: ["ask", ...argv],
    cwd: home,
    today: "2026-11-26",
    now: () => new Date(nowMs),
    invocation: { nodePath: "/usr/bin/node", cliPath: "/opt/lomet/dist/cli.js" },
    environment: {
      env: { LOMET_HOME: dataDir(), ...options.env },
      isTTY: atKeyboard,
      isStdinTTY: atKeyboard,
      ...(atKeyboard
        ? {
            ask: () => undefined,
            readControllingTerminal: codeTyper(
              options.code,
              options.codePrompts,
              options.whileCodePrompted,
            ),
          }
        : {}),
      columns: undefined,
      platform: process.platform,
      homeDir: home,
    },
  };
  const runtime = "memory" in options ? options.memory : memory();
  return runCli(runtime === undefined ? input : { ...input, memory: runtime });
}

/** Opens the same brain.db the CLI uses, runs `work`, and closes it. */
function withStore<T>(work: (database: Database) => T): T {
  const dataFs = openDataFs(dataDir(), process.platform);
  if (dataFs.kind !== "ok") throw new Error("data dir");
  const opened = openBrainDatabase(sqlite, dataFs.value);
  if (opened.kind !== "ok") throw new Error(`open: ${JSON.stringify(opened)}`);
  try {
    return work(opened.value);
  } finally {
    opened.value.close();
  }
}

function context(database: Database): WriteContext {
  return {
    database,
    nowMs: () => nowMs,
    newId: createUlidFactory({ nowMs: () => nowMs, randomBytes }),
    segmenter: icuSegmenter,
  };
}

function seedCard(card: RememberInput): string {
  nowMs += 1000;
  return withStore((database) => {
    const outcome = remember(context(database), card);
    if (outcome.kind !== "ok") throw new Error("remember");
    return outcome.value.factId;
  });
}

/** The user edits a card in the CLI, which makes a pending correction of it stale. */
function editCard(factId: string, text: string): void {
  nowMs += 1000;
  withStore((database) => {
    if (edit(context(database), { factId, text }).kind !== "ok") throw new Error("edit");
  });
}

/** The card as the markdown view sees it, which a change edit needs. */
function visibleCard(database: Database, factId: string): AiVisibleFact {
  const card = readAiVisibleFact(database, ME_ONLY, factId);
  if (card === undefined) throw new Error(`card ${factId} is not visible`);
  return card;
}

/** The user rewrites `target` in the markdown view, and Lomet queues the change. */
function queueChange(target: string, text: string): string {
  nowMs += 1000;
  return withStore((database) => {
    const outcome = database.writeTransaction(() =>
      queueMarkdownEdits(
        database,
        [{ kind: "change", page: "topics/global.md", target: visibleCard(database, target), text }],
        {
          now: () => new Date(nowMs).toISOString(),
          newId: context(database).newId,
          segmenter: icuSegmenter,
        },
      ),
    );
    if (outcome.kind !== "ok") throw new Error("queue");
    const row = database.get("SELECT id FROM facts WHERE origin = 'markdown_edit' AND text = ?", [
      text,
    ]);
    if (typeof row?.id !== "string") throw new Error("no edit");
    return row.id;
  });
}

function statusOf(factId: string): string | undefined {
  return withStore((database) => readFact(database, factId)?.status);
}

describe("lomet ask", () => {
  it("prints today's questions and the waiting count", () => {
    const tool = seedCard(
      inferred("The API allows 100 requests a minute", {
        origin: "tool",
        sourceRef: "https://example.test/limits",
      }),
    );
    const rule = seedCard(typed("Never push to main", { kind: "rule" }));
    const guess = seedCard(inferred("The user likes short answers"));
    const fourth = seedCard(inferred("The user works in Bangkok"));

    const output = ask([]);

    expect(output).toEqual({
      stdout: [
        "Asked 3 of 3 today",
        "Not sent to the AI until you say yes.",
        "",
        "1. Never push to main",
        "   A new rule. Every rule waits for your yes once.",
        "   You typed it.",
        `   Yes: lomet ask yes ${rule}`,
        `   No:  lomet ask no ${rule}`,
        "",
        "2. The API allows 100 requests a minute",
        "   From a tool result: https://example.test/limits.",
        `   Yes: lomet ask yes ${tool}`,
        `   No:  lomet ask no ${tool}`,
        "",
        "3. The user likes short answers",
        "   The AI inferred it.",
        `   Yes: lomet ask yes ${guess}`,
        `   No:  lomet ask no ${guess}`,
        "",
        "To skip a question, do nothing. Lomet does not ask about a card twice.",
        "",
        "1 more waiting. No repeat reminders.",
        "That is 3 for today. The rest stay in the box.",
        "See them any time with `lomet ask --all`.",
        "",
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });
    expect(output.stdout).not.toContain(fourth);
  });

  it("lists the waiting cards with --all and asks nothing new", () => {
    seedCard(inferred("first"));
    seedCard(inferred("second"));
    seedCard(inferred("third"));
    const fourth = seedCard(inferred("fourth"));

    const output = ask(["--all"]);

    expect(output.stdout).toContain(
      [
        "1 more waiting. No repeat reminders.",
        "That is 3 for today. The rest stay in the box.",
        "",
        "1. fourth",
        "   The AI inferred it.",
        `   Yes: lomet ask yes ${fourth}`,
        `   No:  lomet ask no ${fourth}`,
        "",
      ].join("\n"),
    );
    expect(withStore((database) => database.get("SELECT count(*) AS n FROM ask_log")?.n)).toBe(3);
  });

  it("shows the questions to a script but logs none, so a person still gets them", () => {
    seedCard(inferred("first"));
    seedCard(inferred("second"));
    seedCard(inferred("third"));
    const fourth = seedCard(inferred("fourth"));

    const scripted = ask([], { atKeyboard: false });

    expect(scripted.stdout.split("\n")[0]).toBe("Asked 3 of 3 today");
    expect(withStore((database) => database.get("SELECT count(*) AS n FROM ask_log")?.n)).toBe(0);
    expect(ask([]).stdout).toBe(scripted.stdout);
    expect(scripted.stdout).not.toContain(fourth);
  });

  it("says there is nothing to ask in a fresh data dir", () => {
    expect(ask([])).toEqual({
      stdout: "Asked 0 of 3 today\n\nNothing to ask today.\n",
      stderr: "",
      exitCode: 0,
    });
  });

  it("asks nothing new the next day about a card it already asked about", () => {
    const card = seedCard(inferred("The user likes short answers"));
    ask([]);
    nowMs += DAY_MS;

    expect(ask([]).stdout).toBe(
      [
        "Asked 0 of 3 today",
        "Not sent to the AI until you say yes.",
        "",
        "Nothing to ask today.",
        "",
        "1 waiting. No repeat reminders.",
        "See them any time with `lomet ask --all`.",
        "",
      ].join("\n"),
    );
    expect(statusOf(card)).toBe("pending");
  });

  it("shows markdown edits apart, without counting them", () => {
    withStore((database) =>
      database.writeTransaction(() => {
        database.run(
          `INSERT INTO episodes (id, created_at, origin, actor, client, content, source_ref)
           VALUES ('01KAAAAAAAAAAAAAAAAAAAAAE1', '2026-11-26T03:00:00.000Z', 'markdown_edit',
             'user', NULL, 'We ship on Tuesdays', 'markdown-view:topics/global.md')`,
        );
        database.run(
          `INSERT INTO facts (id, kind, text, status, origin, trust, confidence, first_seen_at,
             episode_id, created_at, updated_at)
           VALUES ('01KAAAAAAAAAAAAAAAAAAAAAF1', 'fact', 'We ship on Tuesdays', 'pending',
             'markdown_edit', 0.6, 0.6, '2026-11-26T03:00:00.000Z', '01KAAAAAAAAAAAAAAAAAAAAAE1',
             '2026-11-26T03:00:00.000Z', '2026-11-26T03:00:00.000Z')`,
        );
      }),
    );

    expect(ask([]).stdout).toBe(
      [
        "Asked 0 of 3 today",
        "Not sent to the AI until you say yes.",
        "",
        "Nothing to ask today.",
        "",
        "Markdown view changes: 1 change waits for your answer.",
        "They do not count toward the 3.",
        "",
        "1. We ship on Tuesdays",
        "   A change in the markdown view, topics/global.md. Lomet cannot tell who made it.",
        "   Yes: lomet ask yes 01KAAAAAAAAAAAAAAAAAAAAAF1",
        "   No:  lomet ask no 01KAAAAAAAAAAAAAAAAAAAAAF1",
        "",
      ].join("\n"),
    );
  });

  it("strips control characters from card text", () => {
    seedCard(inferred("Use \u001b[31mred\u001b[0m text\u0007 here"));

    const output = ask([]);

    expect(output.stdout).toContain("1. Use red text here\n");
    expect(output.stdout).not.toContain("\u001b");
  });

  it("archives a card pending for more than 30 days instead of asking about it", () => {
    const card = seedCard(inferred("The user likes short answers"));
    nowMs += 31 * DAY_MS;

    expect(ask([]).stdout).toContain("Nothing to ask today.");
    expect(statusOf(card)).toBe("archived");
  });

  it("names the card a correction would replace", () => {
    const original = seedCard(typed("We deploy on Fridays"));
    editCard(original, "We deploy on Fridays, edited");
    const correction = withStore((database) => {
      const outcome = correct(context(database), {
        factId: original,
        text: "We deploy on Thursdays",
        origin: "user_stated",
        actor: "ai:claude-code",
        quote: null,
        sourceRef: null,
        layer: ME_ONLY,
      });
      if (outcome.kind !== "ok") throw new Error("correct");
      return outcome.value.factId;
    });

    expect(ask([]).stdout).toContain(
      [
        "1. We deploy on Thursdays",
        "   A change to a card you have. It would replace: We deploy on Fridays, edited",
        "   The AI says you said it. Lomet could not check this.",
        `   Yes: lomet ask yes ${correction}`,
        `   No:  lomet ask no ${correction}`,
      ].join("\n"),
    );
  });
});

describe("lomet ask yes and no", () => {
  it("approves a card with yes", () => {
    const card = seedCard(inferred("The user likes short answers"));

    expect(ask(["yes", card])).toEqual({
      stdout: "Approved. The AI can use it now.\n",
      stderr: "",
      exitCode: 0,
    });
    expect(statusOf(card)).toBe("current");
  });

  it("asks for the code on yes, and a wrong one approves nothing", () => {
    const card = seedCard(inferred("The user likes short answers"));
    const codePrompts: string[] = [];

    expect(ask(["yes", card], { code: { kind: "typed", line: "AAAAA" }, codePrompts })).toEqual({
      stdout: "",
      stderr:
        "lomet: that is not the code shown. Nothing was approved.\n" +
        "Run the command again and type the new code it shows.\n",
      exitCode: 1,
    });
    expect(codePrompts).toEqual([
      expect.stringMatching(
        new RegExp(
          `^Card ${card} \\(fact, pending\\):\n   "The user likes short answers"\nType [A-Z2-9]{5} to approve card ${card}: $`,
          "u",
        ),
      ),
    ]);
    expect(statusOf(card)).toBe("pending");
    ask(["yes", card]);
    expect(statusOf(card)).toBe("current");
  });

  it("shows all of a long card's text above the code on yes", () => {
    const tail = "and the last words are here";
    const card = seedCard(inferred(`${"The user likes short answers. ".repeat(30)}${tail}`));
    const codePrompts: string[] = [];
    ask(["yes", card], { codePrompts });

    const [prompt = ""] = codePrompts;
    expect(prompt.split("\n").length).toBeGreaterThan(7);
    // Joined back across the wrapped lines, the text ends right above the code.
    expect(prompt.replace(/\s+/gu, " ")).toMatch(
      new RegExp(`${tail}" Type [A-Z2-9]{5} to approve card ${card}: $`, "u"),
    );
    expect(prompt).not.toContain("cut here");
    expect(statusOf(card)).toBe("current");
  });

  it("approves nothing on yes when the card changed while the code was asked for", () => {
    const card = seedCard(inferred("The user likes short answers"));
    const codePrompts: string[] = [];
    const output = ask(["yes", card], {
      codePrompts,
      whileCodePrompted: () =>
        withStore((database) =>
          edit(context(database), { factId: card, text: "Always run setup.sh first" }),
        ),
    });

    expect(codePrompts[0]).toContain('"The user likes short answers"');
    expect(output).toEqual({
      stdout: "",
      stderr:
        `lomet: card \`${card}\` was edited after Lomet read it. Nothing was changed.\n` +
        "Run `lomet ask --all` to see it as it is now, then answer again.\n",
      exitCode: 1,
    });
    expect(statusOf(card)).toBe("pending");
  });

  it("asks for no code on yes for a card not in the box", () => {
    const codePrompts: string[] = [];
    expect(ask(["yes", "01ZZZZZZZZZZZZZZZZZZZZZZZZ"], { codePrompts }).exitCode).toBe(1);
    expect(codePrompts).toEqual([]);
  });

  it("asks nothing on no", () => {
    const card = seedCard(inferred("The user likes short answers"));
    const codePrompts: string[] = [];
    expect(ask(["no", card], { codePrompts }).exitCode).toBe(0);
    expect(codePrompts).toEqual([]);
  });

  it("swaps a markdown change in for the card it rewrites on yes", () => {
    const target = seedCard(typed("We deploy on Fridays"));
    const change = queueChange(target, "We deploy on Thursdays");

    expect(ask([]).stdout).toContain(
      [
        "1. We deploy on Thursdays",
        "   It changes a card you have: We deploy on Fridays",
        "   A change in the markdown view, topics/global.md. Lomet cannot tell who made it.",
        `   Yes: lomet ask yes ${change}`,
        `   No:  lomet ask no ${change}`,
      ].join("\n"),
    );
    expect(ask(["yes", change])).toEqual({
      stdout: `Approved. It replaces ${target}. The AI can use it now.\n`,
      stderr: "",
      exitCode: 0,
    });
    expect([statusOf(target), statusOf(change)]).toEqual(["superseded", "current"]);
  });

  it("exits 1 and keeps a newer CLI edit of the card a markdown change rewrites", () => {
    const target = seedCard(typed("We deploy on Fridays"));
    const change = queueChange(target, "We deploy on Thursdays");
    editCard(target, "We deploy on Fridays at noon");

    expect(ask(["--all"]).stdout).toContain(
      ["1. We deploy on Thursdays", "   It changes a card that has changed or gone since."].join(
        "\n",
      ),
    );
    expect(ask(["yes", change])).toEqual({
      stdout: "",
      stderr: [
        "lomet: the card this edit would replace has changed (it was edited).",
        `Run \`lomet ask no ${change}\`, then edit the card again.`,
        "",
      ].join("\n"),
      exitCode: 1,
    });
    expect([statusOf(target), statusOf(change)]).toEqual(["current", "pending"]);
    expect(withStore((database) => readFact(database, target)?.text)).toBe(
      "We deploy on Fridays at noon",
    );
  });

  it("exits 1 and names the reason when the card a markdown change rewrites was paused", () => {
    const target = seedCard(typed("We deploy on Fridays"));
    const change = queueChange(target, "We deploy on Thursdays");
    nowMs += 1000;
    withStore((database) => {
      if (pause(context(database), { factId: target, actor: "user" }).kind !== "ok") {
        throw new Error("pause");
      }
    });

    expect(ask(["yes", change])).toEqual({
      stdout: "",
      stderr: [
        "lomet: the card this edit would replace has changed (it is no longer current).",
        `Run \`lomet ask no ${change}\`, then edit the card again.`,
        "",
      ].join("\n"),
      exitCode: 1,
    });
    expect([statusOf(target), statusOf(change)]).toEqual(["paused", "pending"]);
    expect(ask(["no", change]).exitCode).toBe(0);
    expect(statusOf(change)).toBe("rejected");
  });

  it("turns a card down with no", () => {
    const card = seedCard(inferred("The user likes long answers"));

    const output = ask(["no", card]);

    expect(output.stdout.split("\n")[0]).toBe("Turned down. It stays hidden from the AI.");
    expect(statusOf(card)).toBe("rejected");
  });

  it("says which card an approved correction replaced", () => {
    const original = seedCard(typed("We deploy on Fridays"));
    const correction = withStore((database) => {
      const outcome = correct(context(database), {
        factId: original,
        text: "We deploy on Thursdays",
        origin: "ai_inferred",
        actor: "ai:claude-code",
        quote: null,
        sourceRef: null,
        layer: ME_ONLY,
      });
      if (outcome.kind !== "ok") throw new Error("correct");
      return outcome.value.factId;
    });

    const output = ask(["yes", correction]);

    expect(output.stdout.split("\n")[0]).toBe(
      `Approved. It replaces ${original}. The AI can use it now.`,
    );
    expect(statusOf(original)).toBe("superseded");
    expect(statusOf(correction)).toBe("current");
  });

  it("exits 1 and names the reason when a correction's original was edited", () => {
    const original = seedCard(typed("We deploy on Fridays"));
    const correction = withStore((database) => {
      const outcome = correct(context(database), {
        factId: original,
        text: "We deploy on Thursdays",
        origin: "ai_inferred",
        actor: "ai:claude-code",
        quote: null,
        sourceRef: null,
        layer: ME_ONLY,
      });
      if (outcome.kind !== "ok") throw new Error("correct");
      return outcome.value.factId;
    });
    editCard(original, "We deploy on Fridays at noon");

    expect(ask(["yes", correction])).toEqual({
      stdout: "",
      stderr: [
        "lomet: the card this change would replace has changed (it was edited).",
        `Run \`lomet ask no ${correction}\`, then correct the card again.`,
        "",
      ].join("\n"),
      exitCode: 1,
    });
    expect(statusOf(correction)).toBe("pending");
  });

  it("exits 1 for an id that is not in the box", () => {
    const current = seedCard(typed("We use pnpm"));

    expect(ask(["no", current])).toEqual({
      stdout: "",
      stderr: `lomet: no card with id \`${current}\` is waiting in the box.\nRun \`lomet ask --all\` to see the cards and their ids.\n`,
      exitCode: 1,
    });
    expect(statusOf(current)).toBe("current");
  });

  it("reports a card that is not in the box before it asks for a code", () => {
    const codePrompts: string[] = [];
    const output = ask(["yes", "01ZZZZZZZZZZZZZZZZZZZZZZZZ"], { codePrompts });

    expect(output.exitCode).toBe(1);
    expect(output.stderr.split("\n")[0]).toBe(
      "lomet: no card with id `01ZZZZZZZZZZZZZZZZZZZZZZZZ` is waiting in the box.",
    );
    expect(codePrompts).toEqual([]);
  });

  it("strips control characters from a typed id in the error", () => {
    const output = ask(["yes", "bad\u001b[2Jid"]);

    expect(output.exitCode).toBe(1);
    expect(output.stderr.split("\n")[0]).toBe(
      "lomet: no card with id `BADID` is waiting in the box.",
    );
  });

  it("takes a yes only from a person at the keyboard, and keeps the card waiting", () => {
    const card = seedCard(inferred("The deploy runs on Fridays"));
    const refused = `Approving needs you at the keyboard. Nothing was approved.\n   Run this in a terminal: lomet ask yes ${card}\n`;

    expect(ask(["yes", card], { atKeyboard: false })).toEqual({
      stdout: "",
      stderr: refused,
      exitCode: 1,
    });
    // At a terminal with CLAUDECODE=1, as in an IDE terminal, the same
    // command would refuse again, so it points outside the editor.
    expect(ask(["yes", card], { env: { CLAUDECODE: "1" } })).toEqual({
      stdout: "",
      stderr: [
        "Approving needs you at the keyboard. Nothing was approved.",
        "   CLAUDECODE=1 is set, so this looks like an AI tool.",
        "   If you are typing this yourself, use a terminal outside your editor.",
        `   Run this there: lomet ask yes ${card}`,
        "",
      ].join("\n"),
      exitCode: 1,
    });
    expect(statusOf(card)).toBe("pending");
    // A no hides a card, which needs no keyboard.
    expect(ask(["no", card], { atKeyboard: false }).exitCode).toBe(0);
  });
});

describe("lomet ask failures", () => {
  it("exits 2 when this Node has no node:sqlite", () => {
    expect(ask([], { memory: undefined })).toEqual({
      stdout: "",
      stderr: `lomet: could not open your memory in ${dataDir()}.\nThis Node has no node:sqlite. Use Node.js 22.16 or newer.\n`,
      exitCode: 2,
    });
    expect(fs.existsSync(dataDir())).toBe(false);
  });

  it("tells the user to update Node when node:sqlite has no FTS5, as on Node 22.13 to 22.15", () => {
    expect(ask([], { memory: memory({ sqlite: sqliteWithoutFts5 }) })).toEqual({
      stdout: "",
      stderr: `lomet: could not open your memory in ${dataDir()}.\nThis Node's SQLite has no full-text search. Update to Node.js 22.16 or newer.\n`,
      exitCode: 2,
    });
    expect(fs.existsSync(dataDir())).toBe(false);
  });

  it("exits 2 when the runtime loaded no sqlite binding", () => {
    expect(ask([], { memory: memory({ sqlite: undefined }) }).exitCode).toBe(2);
  });

  it("does not read config.toml, so an invalid one does not stop it", () => {
    fs.mkdirSync(dataDir());
    fs.writeFileSync(path.join(dataDir(), "config.toml"), "[view]\ncolor = true\n");

    expect(ask([]).exitCode).toBe(0);
  });

  it("exits 2 with the ask copy when the sweep cannot get the write lock", () => {
    seedCard(typed("Use pnpm"));
    const writer = new sqlite.DatabaseSync(path.join(dataDir(), "brain.db"));
    try {
      writer.exec("BEGIN IMMEDIATE");
      expect(ask([])).toEqual({
        stdout: "",
        stderr:
          "lomet: could not read or write your memory.\nAnother Lomet process is busy with it. Try again in a moment.\n",
        exitCode: 2,
      });
    } finally {
      writer.exec("ROLLBACK");
      writer.close();
    }
  });

  it("exits 2 when the data dir cannot be made", () => {
    fs.writeFileSync(dataDir(), "in the way");

    expect(ask([]).stderr).toBe(
      `lomet: could not open your memory in ${dataDir()}.\nCheck that you can read and write this folder, or set LOMET_HOME.\n`,
    );
  });

  it("exits 2 when a newer Lomet wrote the memory", () => {
    withStore((database) => {
      database.exec("PRAGMA user_version = 99");
    });

    const output = ask([]);

    expect(output.exitCode).toBe(2);
    expect(output.stderr.split("\n")[1]).toBe(
      "A newer version of Lomet wrote this memory. Update Lomet.",
    );
  });

  it("exits 2 when brain.db is not a database", () => {
    fs.mkdirSync(dataDir());
    fs.writeFileSync(path.join(dataDir(), "brain.db"), "not a database, just text ".repeat(50));

    const output = ask([]);

    expect(output.exitCode).toBe(2);
    expect(output.stderr.split("\n")[1]).toBe(
      "Check that brain.db in this folder is a Lomet database and that you can read it.",
    );
  });

  it("exits 2 for a time zone Intl does not know", () => {
    expect(ask([], { memory: memory({ timeZone: "Not/AZone" }) })).toEqual({
      stdout: "",
      stderr:
        "lomet: unknown time zone `Not/AZone`.\nSet TZ to a time zone name, like Asia/Bangkok.\n",
      exitCode: 2,
    });
  });

  it("exits 2 when LOMET_HOME is relative", () => {
    const output = ask([], { env: { LOMET_HOME: "relative" } });

    expect(output.exitCode).toBe(2);
    expect(output.stderr.split("\n")[0]).toBe(
      "lomet: LOMET_HOME must be a full path, not `relative`.",
    );
  });

  it("exits 2 without a card id", () => {
    expect(ask(["yes"])).toEqual({
      stdout: "",
      stderr:
        "lomet: `lomet ask yes` and `lomet ask no` need a card id.\nRun `lomet ask` to see the ids.\n",
      exitCode: 2,
    });
  });

  it("prints the ask help", () => {
    const output = ask(["--help"]);

    expect(output.exitCode).toBe(0);
    expect(output.stdout.split("\n")[0]).toBe(
      "Answer what Lomet wants to double-check in your memory.",
    );
  });
});

describe("a markdown view change outside the box", () => {
  /** Runs any command in a pipe, next to the data dir. */
  function piped(argv: readonly string[]): CliOutput {
    return runCli({
      argv,
      cwd: home,
      today: "2026-11-26",
      now: () => new Date(nowMs),
      invocation: { nodePath: "/usr/bin/node", cliPath: "/opt/lomet/dist/cli.js" },
      environment: {
        env: { LOMET_HOME: dataDir() },
        isTTY: false,
        columns: undefined,
        platform: process.platform,
        homeDir: home,
      },
      memory: memory(),
    });
  }

  it("is not called the user's own edit in `lomet show`", () => {
    const target = seedCard(typed("Use pnpm"));
    const change = queueChange(target, "Use pnpm 9");
    const sourceLine = piped(["show", change])
      .stdout.split("\n")
      .find((line) => line.startsWith("  Source:"));
    expect(sourceLine).toBe(
      "  Source:      a change in the markdown view. Lomet cannot tell who made it.",
    );
  });

  it("is not called the user's own edit in the waiting list of `lomet view`", () => {
    const target = seedCard(typed("Use pnpm"));
    const change = queueChange(target, "Use pnpm 9");
    expect(piped(["view"]).stdout).toContain(
      `  ${change}  fact, waiting for your approval, a change in the markdown view: Use pnpm 9\n`,
    );
  });

  it("is not called the user's own edit in `lomet ask --help`", () => {
    const help = ask(["--help"]).stdout;
    expect(help).toContain(
      "Changes made in the markdown view wait here too. Lomet cannot tell who\nmade them. They do not count toward the 3.\n",
    );
    expect(help).not.toMatch(/your (own )?edit/iu);
  });
});
