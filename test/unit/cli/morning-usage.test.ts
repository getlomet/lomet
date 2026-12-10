// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet morning` and `lomet usage` through runCli, in process, on a brain.db
// in a temp LOMET_HOME. The clock is injected.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ME_ONLY } from "../../../src/memory/visible.js";
import { runCli, type CliInput } from "../../../src/cli/app.js";
import { parseCommandLine } from "../../../src/cli/args.js";
import type { MemoryRuntime } from "../../../src/cli/ask.js";
import { CARD_COMMAND_NAMES } from "../../../src/cli/card-args.js";
import { MORNING_SHOWN_ITEMS } from "../../../src/cli/morning.js";
import { createUlidFactory } from "../../../src/core/ulid.js";
import { openDataFs } from "../../../src/fs/data-fs.js";
import { pause } from "../../../src/memory/lifecycle.js";
import type { MorningCard, MorningItem } from "../../../src/memory/morning.js";
import { remember, type WriteContext } from "../../../src/memory/remember.js";
import {
  HELP_MORNING,
  HELP_USAGE,
  REPORT_HINT,
  helpText,
  morningCardLines,
  toolErrorLines,
  usagePageLines,
} from "../../../src/messages.js";
import { openBrainDatabase, type Database } from "../../../src/store/db.js";
import { sqlite } from "../store/sqlite.js";
import { inferred, typed, value } from "../memory/write-context.js";
import { icuSegmenter } from "../search/test-segmenter.js";
import { createSearchSegmenter } from "../../../src/search/segment.js";

const NOW = new Date("2026-11-26T09:00:00.000Z");
const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
});

function newHome(): string {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-m17-")));
  homes.push(home);
  return path.join(home, ".lomet");
}

let seed = 0;
const memory: MemoryRuntime = {
  sqlite,
  timeZone: "Asia/Bangkok",
  randomBytes: (length) => Uint8Array.from({ length }, (_, index) => (seed++ + index) % 256),
  segmenter: icuSegmenter,
};

/** Input without the memory runtime, as main passes it for other commands. */
function inputWithoutRuntime(dataDir: string, argv: readonly string[]): CliInput {
  return {
    argv,
    cwd: path.dirname(dataDir),
    today: "2026-11-26",
    now: () => NOW,
    invocation: { nodePath: "/usr/bin/node", cliPath: "/opt/lomet/dist/cli.js" },
    environment: {
      env: { LOMET_HOME: dataDir },
      isTTY: false,
      columns: undefined,
      // The data dir is a real temp dir, so it takes this OS's path rules.
      platform: process.platform,
    },
  };
}

function input(
  dataDir: string,
  argv: readonly string[],
  runtime: MemoryRuntime = memory,
): CliInput {
  return { ...inputWithoutRuntime(dataDir, argv), memory: runtime };
}

/** Opens brain.db in `dataDir` with the clock at `atMs`, runs `seedWith`, closes it. */
function seedStore(dataDir: string, atMs: number, seedWith: (context: WriteContext) => void): void {
  const dataFs = value(openDataFs(dataDir, process.platform));
  const database: Database = value(openBrainDatabase(sqlite, dataFs));
  try {
    const nowMs = (): number => atMs;
    seedWith({
      database,
      nowMs,
      newId: createUlidFactory({ nowMs, randomBytes: memory.randomBytes }),
      segmenter: icuSegmenter,
    });
  } finally {
    database.close();
  }
}

function opIds(dataDir: string): readonly string[] {
  const dataFs = value(openDataFs(dataDir, process.platform));
  const database = value(openBrainDatabase(sqlite, dataFs));
  try {
    return database
      .all("SELECT id FROM ops WHERE actor <> 'user' ORDER BY at DESC, id DESC")
      .map((row) => String(row.id));
  } finally {
    database.close();
  }
}

function searchIndexMeta(dataDir: string): string {
  const dataFs = value(openDataFs(dataDir, process.platform));
  const database = value(openBrainDatabase(sqlite, dataFs));
  try {
    return String(database.get("SELECT value FROM meta WHERE key = 'search_index'")?.value);
  } finally {
    database.close();
  }
}

describe("opening the store", () => {
  it.each([["morning"], ["usage"]])(
    "lomet %s rebuilds the search index with this Node's segmenter when it opens",
    (command) => {
      const dataDir = newHome();
      seedStore(dataDir, Date.parse("2026-11-26T08:00:00.000Z"), (context) => {
        value(remember(context, typed("We deploy on Fridays")));
      });
      const segmenter = createSearchSegmenter({
        segmenter: Intl.Segmenter,
        icuVersion: "command-icu",
      });
      const output = runCli(input(dataDir, [command], { ...memory, segmenter }));
      expect([output.exitCode, searchIndexMeta(dataDir)]).toEqual([
        0,
        expect.stringContaining('"icu":"command-icu"'),
      ]);
    },
  );
});

describe("lomet morning", () => {
  it("morning card lists last-day auto-edits with undo ids", () => {
    const dataDir = newHome();
    let kept = "";
    let saved = "";
    seedStore(dataDir, Date.parse("2026-11-25T08:00:00.000Z"), (context) => {
      kept = value(remember(context, typed("We deploy on Fridays"))).factId;
      // Older than 24 hours at NOW: not on the card.
      value(remember(context, inferred("Too old to list")));
    });
    seedStore(dataDir, Date.parse("2026-11-26T02:15:00.000Z"), (context) => {
      value(pause(context, { factId: kept, actor: "ai:claude-code", layer: ME_ONLY }));
      saved = value(remember(context, inferred("The user likes \u001b[31mtabs"))).factId;
    });
    const [rememberOp, pauseOp] = opIds(dataDir);
    const output = runCli(input(dataDir, ["morning"]));
    expect(output).toEqual({
      stdout: [
        "Changes by Lomet or an AI tool in the last 24 hours: 2",
        "",
        "2026-11-26 02:15 UTC  AI tool claude-code saved a card.",
        `  Card ${saved}, now waiting for your approval: The user likes tabs`,
        `  Undo: lomet undo ${String(rememberOp)}`,
        "",
        "2026-11-26 02:15 UTC  AI tool claude-code set aside a card.",
        `  Card ${kept}, now set aside: We deploy on Fridays`,
        `  Undo: lomet undo ${String(pauseOp)}`,
        "",
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });
  });

  it("morning card is empty and quiet when nothing changed", () => {
    const dataDir = newHome();
    seedStore(dataDir, Date.parse("2026-11-26T08:00:00.000Z"), (context) => {
      value(remember(context, typed("We deploy on Fridays")));
    });
    expect(runCli(input(dataDir, ["morning"]))).toEqual({ stdout: "", stderr: "", exitCode: 0 });
  });

  it("lists Lomet's own archive of a card pending for more than 30 days, from the sweep on open", () => {
    const dataDir = newHome();
    seedStore(dataDir, Date.parse("2026-10-20T09:00:00.000Z"), (context) => {
      value(remember(context, inferred("Maybe the team uses Bun")));
    });
    const lines = runCli(input(dataDir, ["morning"])).stdout.split("\n");
    expect(lines.slice(0, 3)).toEqual([
      "Changes by Lomet or an AI tool in the last 24 hours: 1",
      "",
      "2026-11-26 09:00 UTC  Lomet archived a card.",
    ]);
  });

  it("shows every change with --all", () => {
    const dataDir = newHome();
    seedStore(dataDir, Date.parse("2026-11-26T08:00:00.000Z"), (context) => {
      for (let index = 0; index < 21; index++) {
        value(remember(context, inferred(`Card number ${String(index)}`)));
      }
    });
    const shown = runCli(input(dataDir, ["morning"])).stdout.split("\n");
    expect(shown.at(-2)).toBe("1 more not shown. See them all with `lomet morning --all`.");
    const all = runCli(input(dataDir, ["morning", "--all"])).stdout;
    expect(all.split("\n").filter((line) => line.startsWith("  Undo: lomet undo "))).toHaveLength(
      21,
    );
    expect(all).not.toContain("more not shown");
  });

  it("creates the data dir with an empty memory on first use", () => {
    const dataDir = newHome();
    expect(runCli(input(dataDir, ["morning"])).exitCode).toBe(0);
    expect(fs.existsSync(path.join(dataDir, "brain.db"))).toBe(true);
  });
});

describe("morningCardLines", () => {
  const base: MorningItem = {
    opId: "OP1",
    at: "2026-11-26T08:00:00.000Z",
    actor: "system",
    type: "archive",
    card: { kind: "none" },
    undo: { kind: "undo-id", opId: "OP1" },
  };
  const cardOf = (items: readonly MorningItem[]): MorningCard => ({
    since: "2026-11-25T09:00:00.000Z",
    until: "2026-11-26T09:00:00.000Z",
    items,
  });

  it("says a deleted card was deleted, an undone change was undone, and a tombstone cannot be undone", () => {
    expect(
      morningCardLines(
        cardOf([
          { ...base, card: { kind: "deleted", factId: "F1" }, undo: { kind: "not-undoable" } },
          { ...base, opId: "OP2", undo: { kind: "undone", undoneBy: "OP3" } },
        ]),
        20,
      ),
    ).toEqual([
      "Changes by Lomet or an AI tool in the last 24 hours: 2",
      "",
      "2026-11-26 08:00 UTC  Lomet archived a card.",
      "  Card F1 was deleted later.",
      "  This change cannot be undone.",
      "",
      "2026-11-26 08:00 UTC  Lomet archived a card.",
      "  You undid this change already.",
    ]);
  });

  it("warns when an AI paused a pinned rule", () => {
    const lines = morningCardLines(
      cardOf([
        {
          ...base,
          actor: "ai:claude-code",
          type: "pause",
          card: {
            kind: "card",
            factId: "F1",
            text: "Never push to main",
            cardKind: "rule",
            status: "paused",
            pinned: true,
          },
        },
      ]),
      20,
    );
    expect(lines.slice(2)).toEqual([
      "2026-11-26 08:00 UTC  AI tool claude-code set aside a card.",
      "  Card F1, now set aside: Never push to main",
      "  The AI does not get this pinned rule while it is set aside.",
      "  Undo: lomet undo OP1",
    ]);
  });
});

function writeEvalResults(dataDir: string, text: string): void {
  fs.mkdirSync(path.join(dataDir, "eval"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, "eval", "results.json"), text);
}

const EVAL_RESULTS = {
  kind: "lomet-eval-results",
  generatedAt: "2026-11-20T10:00:00.000Z",
  retrievalOnly: true,
  lock: { datasetSha256: "0123456789ab".padEnd(64, "f"), configSha256: "c", bundleSha256: "b" },
  baselines: { claim: "bm25", floor: "plain-files" },
  results: [
    {
      retriever: "plain-files",
      counts: { scored: 470 },
      means: { session: { recall5: 0.5 } },
    },
    { retriever: "bm25", counts: { scored: 470 }, means: { session: { recall5: 0.71234 } } },
    { retriever: "lomet", counts: { scored: 0 }, means: { session: null } },
  ],
};

describe("lomet usage", () => {
  it("usage separates measured counts from eval accuracy", () => {
    const dataDir = newHome();
    seedStore(dataDir, Date.parse("2026-11-26T08:00:00.000Z"), (context) => {
      const factId = value(remember(context, typed("We deploy on Fridays"))).factId;
      value(remember(context, inferred("The user likes tabs")));
      value(
        context.database.writeTransaction(() => {
          context.database.run(
            "INSERT INTO fact_uses (fact_id, client, channel, used_at) VALUES (?, 'claude-code', 'mcp', '2026-11-26T08:30:00.000Z')",
            [factId],
          );
          context.database.run(
            "INSERT INTO hook_runs (id, at, source, outcome, error_code) VALUES ('H1', '2026-11-26T08:40:00.000Z', 'compact', 'error', 'db-busy')",
          );
        }),
      );
    });
    writeEvalResults(dataDir, JSON.stringify(EVAL_RESULTS));
    const output = runCli(input(dataDir, ["usage"]));
    expect(output).toEqual({
      stdout: [
        "Lomet usage",
        `Data folder: ${dataDir}`,
        "",
        "Measured on this machine",
        "Cards: 1 in use, 1 waiting for your approval, 0 unclear, 0 set aside,",
        "       0 turned down, 0 replaced, 0 archived",
        "Pinned rules in use: 0",
        "AI tools:",
        "  claude-code over MCP: 1 recall, 1 card sent, last 2026-11-26 08:30 UTC",
        "Hook runs:",
        "  at startup: not run yet",
        "  on resume: not run yet",
        "  after clear: not run yet",
        "  after compaction: 0 worked, 1 failed,",
        "                    last 2026-11-26 08:40 UTC, failed (db-busy)",
        "",
        "From the test set, not from your use",
        "These numbers come from the LongMemEval-cleaned test set, retrieval only.",
        "They do not measure your own use.",
        "Run 2026-11-20 10:00 UTC, data sha256 0123456789ab.",
        "  plain-files (floor only): session Recall@5 50.0% over 470 questions",
        "  bm25 (baseline): session Recall@5 71.2% over 470 questions",
        "  lomet: no score over 0 questions",
        "",
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });
  });

  it("leaves out the test set section when there are no test set results", () => {
    const dataDir = newHome();
    const lines = runCli(input(dataDir, ["usage"])).stdout.split("\n");
    expect(lines.slice(7, 9)).toEqual(["AI tools:", "  No AI tool has been sent a card yet."]);
    expect(lines.filter((line) => line.includes("test set"))).toEqual([]);
  });

  it.each([
    ["{", "the file is not JSON"],
    ["{}", "the file is not a Lomet test set results file"],
  ])("still prints the measured counts when the results file is %j", (text, reason) => {
    const dataDir = newHome();
    writeEvalResults(dataDir, text);
    const output = runCli(input(dataDir, ["usage"]));
    expect([output.exitCode, output.stdout.split("\n").at(-2)]).toEqual([
      0,
      `Lomet could not use the test set results in ${path.join(dataDir, "eval", "results.json")}: ${reason}.`,
    ]);
  });

  it("says a results file that is not UTF-8 cannot be used", () => {
    const dataDir = newHome();
    fs.mkdirSync(path.join(dataDir, "eval"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "eval", "results.json"), Buffer.from([0xff, 0xfe]));
    expect(runCli(input(dataDir, ["usage"])).stdout).toContain(": the file is not UTF-8 text.");
  });

  it("says a results path that is a folder is not a file", () => {
    const dataDir = newHome();
    fs.mkdirSync(path.join(dataDir, "eval", "results.json"), { recursive: true });
    expect(runCli(input(dataDir, ["usage"])).stdout).toContain(": it is not a file.");
  });

  it("strips control characters from client names", () => {
    const dataDir = newHome();
    seedStore(dataDir, Date.parse("2026-11-26T08:00:00.000Z"), (context) => {
      const factId = value(remember(context, typed("We deploy on Fridays"))).factId;
      value(
        context.database.writeTransaction(() =>
          context.database.run(
            "INSERT INTO fact_uses (fact_id, client, channel, used_at) VALUES (?, ?, 'hook', '2026-11-26T08:30:00.000Z')",
            [factId, "evil\u001b[2Jclient"],
          ),
        ),
      );
    });
    expect(runCli(input(dataDir, ["usage"])).stdout).toContain(
      "  evilclient through the hook: 1 send, 1 card sent, last 2026-11-26 08:30 UTC",
    );
  });
});

describe("usagePageLines", () => {
  it("prints an unreadable results file as unreadable", () => {
    const lines = usagePageLines({
      dataDir: "/d",
      measured: {
        cardsByStatus: {
          current: 0,
          unclear: 0,
          pending: 0,
          paused: 0,
          rejected: 0,
          superseded: 0,
          archived: 0,
        },
        pinnedRules: 0,
        clients: [
          {
            client: "x",
            channel: "view",
            sends: 2,
            cardsSent: 2,
            lastUsedAt: "2026-11-26T08:00:00.000Z",
          },
        ],
        hookRuns: [
          {
            source: "compact",
            ok: 2,
            failed: 0,
            last: { outcome: "ok", at: "2026-11-26T08:00:00.000Z" },
          },
        ],
      },
      evalSection: { kind: "invalid", path: "/d/eval/results.json", problem: "unreadable" },
    });
    expect(lines.slice(7)).toEqual([
      "AI tools:",
      "  x in the view: 2 sends, 2 cards sent, last 2026-11-26 08:00 UTC",
      "Hook runs:",
      "  after compaction: 2 worked, 0 failed, last 2026-11-26 08:00 UTC, worked",
      "",
      "From the test set, not from your use",
      "Lomet could not use the test set results in /d/eval/results.json: the file could not be read.",
    ]);
  });
});

describe("memory command failures", () => {
  it("exits 2 when this Node has no node:sqlite", () => {
    const dataDir = newHome();
    const output = runCli(input(dataDir, ["usage"], { ...memory, sqlite: undefined }));
    expect(output).toEqual({
      stdout: "",
      stderr: `lomet: could not open your memory in ${dataDir}.\nThis Node has no node:sqlite. Use Node.js 22.16 or newer.\n`,
      exitCode: 2,
    });
  });

  it("exits 2 when the memory runtime was not loaded", () => {
    const dataDir = newHome();
    expect(runCli(inputWithoutRuntime(dataDir, ["morning"])).exitCode).toBe(2);
  });

  it("exits 2 when the data dir is a file", () => {
    const dataDir = newHome();
    fs.mkdirSync(path.dirname(dataDir), { recursive: true });
    fs.writeFileSync(dataDir, "");
    expect(runCli(input(dataDir, ["morning"])).stderr.split("\n")[1]).toBe(
      "Check that you can read and write this folder, or set LOMET_HOME.",
    );
  });

  it("exits 2 when brain.db is not a database", () => {
    const dataDir = newHome();
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "brain.db"), "not a database, just some text".repeat(40));
    expect(runCli(input(dataDir, ["usage"])).stderr.split("\n")[1]).toBe(
      "Check that brain.db in this folder is a Lomet database and that you can read it.",
    );
  });

  it("exits 2 when brain.db is from a newer Lomet", () => {
    const dataDir = newHome();
    seedStore(dataDir, NOW.getTime(), (context) => {
      context.database.exec("PRAGMA user_version = 999");
    });
    expect(runCli(input(dataDir, ["usage"])).stderr.split("\n")[1]).toBe(
      "A newer version of Lomet wrote this memory. Update Lomet.",
    );
  });

  it("exits 2 with a usage error for a relative LOMET_HOME", () => {
    const output = runCli({
      ...input("/x/.lomet", ["morning"]),
      environment: {
        env: { LOMET_HOME: "relative" },
        isTTY: false,
        columns: undefined,
        platform: "linux",
      },
    });
    expect(output.exitCode).toBe(2);
    expect(output.stderr).toContain("LOMET_HOME");
  });

  it("tells a busy store from another failure", () => {
    const busy = { kind: "sqlite-error", errcode: 5, errstr: "busy", message: "busy" } as const;
    expect(toolErrorLines({ code: "store-failed", cause: busy })).toEqual([
      "lomet: could not read or write your memory.",
      "Another Lomet process is busy with it. Try again in a moment.",
    ]);
    expect(
      toolErrorLines({
        code: "store-failed",
        cause: { kind: "rollback-failed", cause: { ...busy, errcode: 19 }, rollback: busy },
      })[1],
    ).toBe(`Try again. ${REPORT_HINT}`);
  });

  it.each([
    ["wal-unavailable", "Set LOMET_HOME to a local disk."],
    ["migration-failed", "Could not update the memory to this version."],
  ] as const)("gives an action for a store that failed to open: %s", (reason, action) => {
    expect(toolErrorLines({ code: "store-open-failed", path: "/d", reason })[1]).toContain(action);
  });
});

describe("parsing and help", () => {
  it("parses morning, morning --all and usage", () => {
    expect([
      parseCommandLine(["morning"]),
      parseCommandLine(["morning", "--all"]),
      parseCommandLine(["usage"]),
    ]).toEqual([
      { kind: "morning", all: false },
      { kind: "morning", all: true },
      { kind: "usage" },
    ]);
  });

  it("refuses an extra argument and a flag usage does not have", () => {
    expect([parseCommandLine(["morning", "today"]), parseCommandLine(["usage", "--all"])]).toEqual([
      { kind: "error", error: { code: "unexpected-argument", command: "morning", arg: "today" } },
      { kind: "error", error: { code: "unknown-flag", command: "usage", flag: "--all" } },
    ]);
  });

  it("keeps ask and mcp registered beside morning and usage", () => {
    expect([
      parseCommandLine(["ask"]),
      parseCommandLine(["mcp"]),
      parseCommandLine(["mcp", "today"]),
    ]).toEqual([
      { kind: "ask", action: { kind: "show", all: false } },
      { kind: "mcp", meOnly: false },
      { kind: "error", error: { code: "unexpected-argument", command: "mcp", arg: "today" } },
    ]);
  });

  it("lists every command in the lomet help", () => {
    const listed = helpText("lomet")
      .split("\n")
      .filter((line) => /^ {2}[a-z]+ {2,}/.test(line))
      .map((line) => line.trim().split(" ")[0]);
    expect(listed).toEqual([
      "check",
      "init",
      "install",
      "uninstall",
      "ask",
      "mcp",
      "morning",
      "usage",
      "view",
      "where",
      "changes",
      "doctor",
      "project",
      "now",
      "review",
      "privacy",
      ...CARD_COMMAND_NAMES,
    ]);
  });

  it("names in the morning help the number of changes shown without --all", () => {
    expect(HELP_MORNING).toContain(`not only the first ${String(MORNING_SHOWN_ITEMS)}\n`);
  });

  it("prints the help of each command", () => {
    expect([helpText("morning"), helpText("usage")]).toEqual([HELP_MORNING, HELP_USAGE]);
    expect(runCli(input(newHome(), ["usage", "--help"])).stdout).toContain("lomet usage");
  });

  it("keeps the new copy free of Tenu, dashes and emoji", () => {
    const copy = [
      HELP_MORNING,
      HELP_USAGE,
      ...toolErrorLines({ code: "store-open-failed", path: "/d", reason: "open-failed" }),
    ].join("\n");
    expect([
      copy.includes("Tenu"),
      /[–—]/.test(copy),
      /\p{Extended_Pictographic}/u.test(copy),
    ]).toEqual([false, false, false]);
  });
});
