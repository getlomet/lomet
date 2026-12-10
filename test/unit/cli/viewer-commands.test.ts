// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet view`, `lomet where`, `lomet changes` and `lomet doctor`
// through runCli, in process, on a brain.db in a temp LOMET_HOME. The
// clock is injected; output is compared as exact strings. Doctor finishing
// a delete that is not finished is checked on the bytes of brain.db, -wal
// and -shm and of the markdown view.

import { createHash, createHmac } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ME_ONLY } from "../../../src/memory/visible.js";
import { runCli, type CliInput } from "../../../src/cli/app.js";
import { parseCommandLine } from "../../../src/cli/args.js";
import type { MemoryRuntime } from "../../../src/cli/ask.js";
import { atLeastFloor, doctorReport, runDoctor } from "../../../src/cli/doctor.js";
import type { UserPlace } from "../../../src/cli/user-layer.js";
import { VIEW_SHOWN_ITEMS } from "../../../src/cli/view.js";
import { DEFAULT_MEMORY_CONFIG } from "../../../src/config/memory-config.js";
import { ok, err } from "../../../src/core/result.js";
import { createUlidFactory } from "../../../src/core/ulid.js";
import { VIEW_HMAC_KEY_FILE } from "../../../src/fs/data-dir.js";
import { openDataFs, type DataFs } from "../../../src/fs/data-fs.js";
import { approve, pause, pin } from "../../../src/memory/lifecycle.js";
import { refreshMarkdownView, rewriteViewForDelete } from "../../../src/memory/markdown-view.js";
import { createProject } from "../../../src/memory/projects.js";
import {
  confirmDelete,
  issueDeleteCode,
  nextQuestion,
  planDelete,
  type DeleteContext,
  type Deleted,
  type ViewRewrite,
} from "../../../src/memory/purge.js";
import { remember } from "../../../src/memory/remember.js";
import { isoTime } from "../../../src/memory/types.js";
import { viewKeySource } from "../../../src/memory/view-key.js";
import {
  HELP_CHANGES,
  HELP_DOCTOR,
  HELP_VIEW,
  HELP_WHERE,
  helpText,
  toolErrorLines,
} from "../../../src/messages.js";
import { openBrainDatabase, openDatabase, type Database } from "../../../src/store/db.js";
import { inferred, openTestStore, typed, value } from "../memory/write-context.js";
import { icuSegmenter, noThaiSegmenter } from "../search/test-segmenter.js";
import { sqlite } from "../store/sqlite.js";

const NOW = new Date("2026-11-26T09:00:00.000Z");
const NOW_MS = NOW.getTime();
const DAY_MS = 24 * 60 * 60 * 1000;
const NODE_VERSION = "24.0.0";
const SECRET = "Zebra-Quokka-7Hx9-PineappleVault-Q4";

const SQLITE_VERSION = ((): string => {
  const store = openTestStore();
  try {
    return String(store.database.get("SELECT sqlite_version() AS v")?.v);
  } finally {
    store.close();
  }
})();

const homes: string[] = [];
const readers: Database[] = [];

afterEach(() => {
  for (const reader of readers.splice(0)) reader.close();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
});

function newHome(): string {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-m15-")));
  homes.push(home);
  return path.join(home, ".lomet");
}

let seed = 0;
const randomBytes = (length: number): Uint8Array =>
  Uint8Array.from({ length }, (_, index) => (seed++ + index) % 256);

const memory: MemoryRuntime = {
  sqlite,
  timeZone: "Asia/Bangkok",
  randomBytes,
  segmenter: icuSegmenter,
};

function input(
  dataDir: string,
  argv: readonly string[],
  overrides: Partial<CliInput> = {},
): CliInput {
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
      platform: process.platform,
    },
    memory,
    nodeVersion: NODE_VERSION,
    ...overrides,
  };
}

/** Where a doctor called directly runs: in a pipe, next to the data dir. */
function pipePlace(dataDir: string): UserPlace {
  const { environment, cwd } = input(dataDir, ["doctor"]);
  return { environment, cwd };
}

function run(
  dataDir: string,
  argv: readonly string[],
  overrides: Partial<CliInput> = {},
): ReturnType<typeof runCli> {
  return runCli(input(dataDir, argv, overrides));
}

interface Seeded {
  readonly context: DeleteContext;
  readonly dataFs: DataFs;
}

/** Opens brain.db in `dataDir` with the clock at `atMs`, runs `seedWith`, closes it. */
function seedStore<T>(dataDir: string, atMs: number, seedWith: (seeded: Seeded) => T): T {
  const dataFs = value(openDataFs(dataDir, process.platform));
  const database = value(openBrainDatabase(sqlite, dataFs));
  try {
    const nowMs = (): number => atMs;
    return seedWith({
      context: {
        database,
        nowMs,
        newId: createUlidFactory({ nowMs, randomBytes }),
        segmenter: icuSegmenter,
        randomBytes,
      },
      dataFs,
    });
  } finally {
    database.close();
  }
}

function query(dataDir: string, sql: string): string {
  return seedStore(dataDir, NOW_MS, ({ context }) => String(context.database.get(sql)?.v));
}

function hookRun(seeded: Seeded, at: string, source: string, errorCode: string | null): void {
  value(
    seeded.context.database.writeTransaction(() =>
      seeded.context.database.run(
        "INSERT INTO hook_runs (id, at, source, outcome, error_code) VALUES (?, ?, ?, ?, ?)",
        [seeded.context.newId(), at, source, errorCode === null ? "ok" : "error", errorCode],
      ),
    ),
  );
}

function pinnedRule(seeded: Seeded, text: string): string {
  const factId = value(remember(seeded.context, typed(text, { kind: "rule" }))).factId;
  value(approve(seeded.context, factId));
  value(pin(seeded.context, factId));
  return factId;
}

const NO_HOOKS = [
  "warn  No Lomet hook has run yet, so no pinned rules were sent",
  "      at session start or after compaction.",
  "      To connect Claude Code, run `lomet install claude-code`.",
];

function doctorText(dataDir: string, findings: readonly string[], summary: string): string {
  return `${["Lomet doctor", `Data folder: ${dataDir}`, "", ...findings, "", summary].join("\n")}\n`;
}

function baseFindings(dataDir: string): readonly string[] {
  return [
    `ok    Node ${NODE_VERSION}.`,
    `ok    SQLite ${SQLITE_VERSION}, with full-text and trigram search.`,
    "ok    ICU test-icu splits Thai text into words for search.",
    "ok    Memory schema version 8, the latest.",
    `ok    ${path.join(dataDir, "config.toml")}: the markdown view is on.`,
    `      Markdown view: ${path.join(dataDir, "export", "lomet-wiki")}`,
  ];
}

// ---------------------------------------------------------------- where

describe("lomet where", () => {
  it("where prints the data path and that the memory stays on this machine", () => {
    const dataDir = newHome();
    expect(run(dataDir, ["where"])).toEqual({
      stdout: [
        "Stored on this machine only.",
        "Lomet sends nothing over the network.",
        "An AI tool sends the cards it is given to its own service.",
        `Data folder: ${dataDir}`,
        `Database: ${path.join(dataDir, "brain.db")}`,
        `Markdown view: ${path.join(dataDir, "export", "lomet-wiki")}`,
        `Backups folder: ${path.join(dataDir, "backups")}`,
        "",
        "Cards sent to an AI tool: 0",
        "  No AI tool has been sent a card yet.",
        "Cards never sent to an AI tool: 0",
        "",
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });
  });

  it("lists which AI client was sent each card", () => {
    const dataDir = newHome();
    const pnpm = seedStore(dataDir, NOW_MS - DAY_MS, ({ context }) => {
      const sent = value(remember(context, typed("The team uses pnpm"))).factId;
      value(remember(context, typed("Never sent")));
      value(
        context.database.writeTransaction(() => {
          for (const [channel, at] of [
            ["mcp", "2026-11-26T07:00:00.000Z"],
            ["mcp", "2026-11-26T08:00:00.000Z"],
            ["hook", "2026-11-26T06:00:00.000Z"],
          ] as const) {
            context.database.run(
              "INSERT INTO fact_uses (fact_id, client, channel, used_at) VALUES (?, 'claude-code', ?, ?)",
              [sent, channel, at],
            );
          }
        }),
      );
      return sent;
    });
    expect(run(dataDir, ["where"]).stdout.split("\n").slice(8)).toEqual([
      "Cards sent to an AI tool: 1",
      `  ${pnpm}  fact, in use: The team uses pnpm`,
      "    claude-code over MCP: 2 times, last 2026-11-26 08:00 UTC",
      "    claude-code through the hook: 1 time, last 2026-11-26 06:00 UTC",
      "Cards never sent to an AI tool: 1",
      "",
    ]);
  });

  it("says the markdown view is off when config.toml turns it off", () => {
    const dataDir = newHome();
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "config.toml"), "[view]\nenabled = false\n");
    expect(run(dataDir, ["where"]).stdout.split("\n")[5]).toBe("Markdown view: off");
  });

  it("still prints the page when config.toml cannot be used", () => {
    const dataDir = newHome();
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "config.toml"), "[view]\nenabled = 3\n");
    const output = run(dataDir, ["where"]);
    expect([output.exitCode, output.stdout.split("\n")[5]]).toEqual([
      0,
      "Markdown view: unknown, config.toml could not be used. Run `lomet doctor`.",
    ]);
  });

  it("prints the same text under NO_COLOR on a TTY as when piped", () => {
    const dataDir = newHome();
    const piped = run(dataDir, ["where"]);
    const tty = run(dataDir, ["where"], {
      environment: {
        env: { LOMET_HOME: dataDir, NO_COLOR: "1" },
        isTTY: true,
        columns: 80,
        platform: process.platform,
      },
    });
    expect(tty).toEqual(piped);
  });
});

// ---------------------------------------------------------------- view

describe("lomet view", () => {
  it("view shows the pending queue apart from current cards", () => {
    const dataDir = newHome();
    const ids = seedStore(dataDir, NOW_MS - DAY_MS, ({ context }) => [
      value(remember(context, typed("The team uses pnpm"))).factId,
      value(remember(context, inferred("The user likes tabs"))).factId,
      value(remember(context, typed("Never push to main", { kind: "rule" }))).factId,
    ]);
    const [inUse, guess, rule] = ids.map(String);
    expect(run(dataDir, ["view"])).toEqual({
      stdout: [
        "Lomet memory",
        `Data folder: ${dataDir}`,
        "Stored on this machine only.",
        "",
        "In use: 1",
        `  ${String(inUse)}  fact: The team uses pnpm`,
        "",
        "Waiting for you, not sent to the AI: 2",
        `  ${String(guess)}  fact, waiting for your approval, the AI inferred it: The user likes tabs`,
        `  ${String(rule)}  rule, waiting for your approval, you typed it: Never push to main`,
        "  Answer them with `lomet ask --all`.",
        "",
        "Set aside, not sent to the AI: 0",
        "  None.",
        "",
        "Not in use: 0 turned down, 0 replaced, 0 archived",
        "",
        "Hook runs:",
        "  at startup: not run yet",
        "  on resume: not run yet",
        "  after clear: not run yet",
        "  after compaction: not run yet",
        "",
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });
  });

  it("marks pinned and unconfirmed cards and lists set-aside ones", () => {
    const dataDir = newHome();
    const [rule, stated, paused] = seedStore(dataDir, NOW_MS - DAY_MS, (seeded) => {
      const ruleId = pinnedRule(seeded, "Never push to main");
      const statedId = value(
        remember(seeded.context, {
          ...typed("We deploy on Fridays"),
          origin: "user_stated",
          actor: "ai:claude-code",
          projectId: null,
        }),
      ).factId;
      const pausedId = value(remember(seeded.context, typed("Old note"))).factId;
      value(pause(seeded.context, { factId: pausedId, actor: "user" }));
      return [ruleId, statedId, pausedId] as const;
    });
    expect(run(dataDir, ["view"]).stdout.split("\n").slice(4, 14)).toEqual([
      "In use: 2",
      `  ${rule}  rule, pinned: Never push to main`,
      `  ${stated}  fact, unconfirmed: We deploy on Fridays`,
      "",
      "Waiting for you, not sent to the AI: 0",
      "  None.",
      "",
      "Set aside, not sent to the AI: 1",
      `  ${paused}  fact: Old note`,
      "",
    ]);
  });

  it("prints card text with control characters stripped", () => {
    const dataDir = newHome();
    const factId = seedStore(
      dataDir,
      NOW_MS,
      ({ context }) =>
        value(remember(context, typed("\u001b[31mred\u001b[0m alert\u0007 here"))).factId,
    );
    expect(run(dataDir, ["view"]).stdout).toContain(`  ${factId}  fact: red alert here\n`);
  });

  it("shows the first 50 cards of a section and says how to see the rest", () => {
    const dataDir = newHome();
    seedStore(dataDir, NOW_MS, ({ context }) => {
      for (let index = 0; index <= VIEW_SHOWN_ITEMS; index++) {
        value(remember(context, typed(`Card number ${String(index)}`)));
      }
    });
    const shown = run(dataDir, ["view"]).stdout;
    const all = run(dataDir, ["view", "--all"]).stdout;
    expect([
      shown.includes("  1 more not shown. See them all with `lomet view --all`."),
      shown.split("\n").filter((line) => line.includes("fact: Card number")).length,
      all.includes("more not shown"),
      all.split("\n").filter((line) => line.includes("fact: Card number")).length,
    ]).toEqual([true, VIEW_SHOWN_ITEMS, false, VIEW_SHOWN_ITEMS + 1]);
  });

  it("says when a delete is not finished and when an AI client paused a pinned rule", () => {
    const dataDir = newHome();
    seedStore(dataDir, NOW_MS, (seeded) => {
      const rule = pinnedRule(seeded, "Never push to main");
      value(pause(seeded.context, { factId: rule, actor: "ai:claude-code", layer: ME_ONLY }));
      value(
        seeded.context.database.writeTransaction(() =>
          seeded.context.database.run("INSERT INTO meta (key, value) VALUES ('purge_pending', ?)", [
            JSON.stringify({ at: NOW.toISOString(), ops: [], checkpoint: true, view: false }),
          ]),
        ),
      );
    });
    expect(run(dataDir, ["view"]).stdout.split("\n").slice(3, 8)).toEqual([
      "",
      "A delete is not finished. Run `lomet doctor` to see what is left.",
      "An AI tool set aside 1 pinned rule.",
      "The AI does not get it until you put it back. See `lomet doctor`.",
      "",
    ]);
  });

  it("does not record a use of any card it shows", () => {
    const dataDir = newHome();
    seedStore(dataDir, NOW_MS, ({ context }) => {
      value(remember(context, typed("The team uses pnpm")));
    });
    run(dataDir, ["view"]);
    expect(query(dataDir, "SELECT count(*) AS v FROM fact_uses")).toBe("0");
  });
});

// ---------------------------------------------------------------- changes

describe("lomet changes", () => {
  it("changes lists system edits with undo ids", () => {
    const dataDir = newHome();
    const guess = seedStore(
      dataDir,
      NOW_MS - 31 * DAY_MS,
      ({ context }) => value(remember(context, inferred("The user likes tabs"))).factId,
    );
    // The open-time sweep archives the card, pending for more than 30 days.
    const output = run(dataDir, ["changes"]);
    const archiveOp = query(dataDir, "SELECT id AS v FROM ops WHERE type = 'archive'");
    const rememberOp = query(dataDir, "SELECT id AS v FROM ops WHERE type = 'remember'");
    expect(output).toEqual({
      stdout: [
        "Changes by Lomet or an AI tool: 2",
        "Changes you make yourself are not listed here.",
        "",
        "2026-11-26 09:00 UTC  Lomet archived a card.",
        `  Card ${guess}, now archived: The user likes tabs`,
        `  Undo: lomet undo ${archiveOp}`,
        "",
        "2026-10-26 09:00 UTC  AI tool claude-code saved a card.",
        `  Card ${guess}, now archived: The user likes tabs`,
        `  Undo: lomet undo ${rememberOp}`,
        "",
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });
  });

  it("says so when Lomet and AI clients changed nothing", () => {
    const dataDir = newHome();
    seedStore(dataDir, NOW_MS, ({ context }) => {
      value(remember(context, typed("The team uses pnpm")));
    });
    expect(run(dataDir, ["changes"]).stdout).toBe(
      "No changes by Lomet or an AI tool yet.\nChanges you make yourself are not listed here.\n",
    );
  });

  it("shows the first 50 changes and says how to see the rest", () => {
    const dataDir = newHome();
    seedStore(dataDir, NOW_MS, ({ context }) => {
      for (let index = 0; index <= VIEW_SHOWN_ITEMS; index++) {
        value(remember(context, inferred(`Guess number ${String(index)}`)));
      }
    });
    const shown = run(dataDir, ["changes"]).stdout.split("\n");
    const all = run(dataDir, ["changes", "--all"]).stdout.split("\n");
    expect([
      shown.at(-2),
      shown.filter((line) => line.startsWith("  Undo: lomet undo ")).length,
      all.filter((line) => line.startsWith("  Undo: lomet undo ")).length,
    ]).toEqual([
      "1 more not shown. See them all with `lomet changes --all`.",
      VIEW_SHOWN_ITEMS,
      VIEW_SHOWN_ITEMS + 1,
    ]);
  });
});

// ---------------------------------------------------------------- doctor

describe("lomet doctor", () => {
  it("doctor reports the last compact hook run and any failure", () => {
    const dataDir = newHome();
    seedStore(dataDir, NOW_MS, (seeded) => {
      hookRun(seeded, "2026-11-26T07:00:00.000Z", "compact", "db-rules");
      hookRun(seeded, "2026-11-26T08:00:00.000Z", "compact", null);
      hookRun(seeded, "2026-11-26T08:00:00.000Z", "startup", null);
    });
    expect(run(dataDir, ["doctor"])).toEqual({
      stdout: doctorText(
        dataDir,
        [
          ...baseFindings(dataDir),
          "ok    Hook at startup: the last run, 2026-11-26 08:00 UTC, worked.",
          "      1 worked, 0 failed.",
          "note  Hook on resume: not run yet.",
          "note  Hook after clear: not run yet.",
          "ok    Hook after compaction: the last run, 2026-11-26 08:00 UTC, worked.",
          "      1 worked, 1 failed.",
          "      Last failure 2026-11-26 07:00 UTC (db-rules).",
          "note  Recent prompts kept for the quote check: none.",
          "ok    No delete is waiting to finish.",
        ],
        "No problems found.",
      ),
      stderr: "",
      exitCode: 0,
    });
  });

  it("reports a failed last compact hook run as a problem", () => {
    const dataDir = newHome();
    seedStore(dataDir, NOW_MS, (seeded) => {
      hookRun(seeded, "2026-11-26T08:00:00.000Z", "compact", "db-rules");
    });
    const output = run(dataDir, ["doctor"]);
    const lines = output.stdout.split("\n");
    const hook = lines.findIndex((line) => line.startsWith("fail  Hook after compaction:"));
    // No pinned rules now, so no line says the session went without them.
    expect([output.exitCode, ...lines.slice(hook, hook + 3), lines.at(-2)]).toEqual([
      1,
      "fail  Hook after compaction: the last run, 2026-11-26 08:00 UTC,",
      "      failed (db-rules). 0 worked, 1 failed.",
      "note  Recent prompts kept for the quote check: none.",
      "Found 1 problem. See the lines marked fail.",
    ]);
  });

  it("says a session went without the pinned rules when a hook failed and rules are pinned", () => {
    const dataDir = newHome();
    seedStore(dataDir, NOW_MS, (seeded) => {
      pinnedRule(seeded, "Never push to main");
      hookRun(seeded, "2026-11-26T08:00:00.000Z", "startup", "db-rules");
      hookRun(seeded, "2026-11-26T08:00:00.000Z", "compact", "db-rules");
    });
    const stdout = run(dataDir, ["doctor"]).stdout;
    expect(stdout).toContain(
      [
        "\nfail  Hook at startup: the last run, 2026-11-26 08:00 UTC,",
        "      failed (db-rules). 0 worked, 1 failed.",
        "      That session started without your pinned rules.\n",
      ].join("\n"),
    );
    expect(stdout).toContain(
      [
        "\nfail  Hook after compaction: the last run, 2026-11-26 08:00 UTC,",
        "      failed (db-rules). 0 worked, 1 failed.",
        "      The AI went on after compaction without your pinned rules.\n",
      ].join("\n"),
    );
  });

  it("doctor warns when Thai segmentation is unavailable", () => {
    const dataDir = newHome();
    const output = run(dataDir, ["doctor"], { memory: { ...memory, segmenter: noThaiSegmenter } });
    expect(output).toEqual({
      stdout: doctorText(
        dataDir,
        [
          `ok    Node ${NODE_VERSION}.`,
          `ok    SQLite ${SQLITE_VERSION}, with full-text and trigram search.`,
          "warn  Thai word splitting is not available:",
          "      this Node's ICU small-icu has no Thai data.",
          "      Thai search uses the trigram index only and finds less.",
          "      Use a Node built with full ICU.",
          "ok    Memory schema version 8, the latest.",
          `ok    ${path.join(dataDir, "config.toml")}: the markdown view is on.`,
          `      Markdown view: ${path.join(dataDir, "export", "lomet-wiki")}`,
          ...NO_HOOKS,
          "note  Recent prompts kept for the quote check: none.",
          "ok    No delete is waiting to finish.",
        ],
        "No problems found. 2 warnings.",
      ),
      stderr: "",
      exitCode: 0,
    });
  });

  it("prints how many recent prompts are kept", () => {
    const dataDir = newHome();
    seedStore(dataDir, NOW_MS, ({ context }) => {
      value(
        context.database.writeTransaction(() => {
          for (const at of ["2026-11-26T08:00:00.000Z", "2026-11-26T08:30:00.000Z"]) {
            context.database.run(
              "INSERT INTO recent_prompts (id, at, session_id, text) VALUES (?, ?, 's1', 'hello')",
              [context.newId(), at],
            );
          }
        }),
      );
    });
    expect(run(dataDir, ["doctor"]).stdout).toContain(
      [
        "\nnote  Recent prompts kept for the quote check: 2.",
        "      The oldest is from 2026-11-26 08:00 UTC.",
        "      Each is removed 24 hours after it was recorded.\n",
      ].join("\n"),
    );
  });

  it("warns about a delete guard the sweep had to close", () => {
    const dataDir = newHome();
    seedStore(dataDir, NOW_MS - DAY_MS, ({ context }) => {
      value(
        context.database.writeTransaction(() =>
          context.database.run("INSERT INTO purge_gate (token) VALUES (1)"),
        ),
      );
    });
    expect(run(dataDir, ["doctor"]).stdout).toContain(
      [
        "warn  2026-11-26 09:00 UTC: Lomet found a delete guard left open and closed it.",
        "      This is a Lomet bug.",
        "      If it keeps happening, run `lomet doctor`.",
        "      For an internal error, LOMET_DEBUG=1 shows details.",
      ].join("\n"),
    );
  });

  /** Projects with folders next to the data dir; the folders of `gone` are removed after. */
  function seedProjects(
    dataDir: string,
    projects: readonly {
      readonly name: string;
      readonly secret: boolean;
      readonly gone: boolean;
    }[],
  ): void {
    const folders = projects.map(({ name }) => {
      const folder = path.join(path.dirname(dataDir), name.replaceAll(" ", "-"));
      fs.mkdirSync(folder);
      return folder;
    });
    seedStore(dataDir, NOW_MS, ({ context }) => {
      projects.forEach(({ name, secret }, index) => {
        value(
          createProject(context, { name, secret, privateWords: [], folder: folders[index] ?? "" }),
        );
      });
    });
    projects.forEach(({ gone }, index) => {
      if (gone) fs.rmdirSync(folders[index] ?? "");
    });
  }

  it("warns when a project's saved folder is missing, since an AI there saves to Me", () => {
    const dataDir = newHome();
    seedProjects(dataDir, [
      { name: "Client A", secret: false, gone: true },
      { name: "Client B", secret: false, gone: false },
    ]);
    const output = run(dataDir, ["doctor"]);
    expect(output.exitCode).toBe(0);
    expect(output.stdout).toContain(
      [
        'warn  The folder of project "Client A" is missing:',
        `      ${path.join(path.dirname(dataDir), "Client-A")}`,
        "      An AI session in a folder of no project saves its cards to Me.",
        '      Move the folder back, or set LOMET_PROJECT="Client A" when you work on it.',
        "",
        "No problems found. 2 warnings.",
      ].join("\n"),
    );
    expect(output.stdout).not.toContain("Client B");
  });

  it("leaves a secret project's missing folder out without a person at the keyboard", () => {
    const dataDir = newHome();
    seedProjects(dataDir, [{ name: "Wedding B", secret: true, gone: true }]);
    const output = run(dataDir, ["doctor"]);
    expect(output.stdout).not.toContain("Wedding");
    expect(output.stdout).not.toContain("folder of project");
  });

  it("names a secret project's missing folder at the keyboard, with what LOMET_PROJECT does", () => {
    const dataDir = newHome();
    seedProjects(dataDir, [{ name: "Wedding B", secret: true, gone: true }]);
    const atKeyboard = input(dataDir, ["doctor"]).environment;
    const output = run(dataDir, ["doctor"], {
      environment: { ...atKeyboard, isTTY: true, isStdinTTY: true, ask: () => undefined },
    });
    expect(output.stdout).toContain(
      [
        'warn  The folder of project "Wedding B" [secret] is missing:',
        `      ${path.join(path.dirname(dataDir), "Wedding-B")}`,
        "      An AI session in a folder of no project saves its cards to Me.",
        '      Move the folder back. Set LOMET_PROJECT="Wedding B" when you work on it,',
        "      so an AI outside its folder saves nothing.",
      ].join("\n"),
    );
  });

  it("lists pinned rules an AI client paused with their undo ids", () => {
    const dataDir = newHome();
    const [rule, opId] = seedStore(dataDir, NOW_MS - 60_000, (seeded) => {
      const ruleId = pinnedRule(seeded, "Never push to main");
      return [
        ruleId,
        value(pause(seeded.context, { factId: ruleId, actor: "ai:claude-code", layer: ME_ONLY }))
          .opId,
      ] as const;
    });
    const output = run(dataDir, ["doctor"]);
    expect([output.exitCode, output.stdout]).toEqual([
      0,
      expect.stringContaining(
        [
          "warn  An AI tool set aside 1 pinned rule.",
          "      The AI does not get it until you put it back.",
          `      Card ${rule}: Never push to main`,
          "      Set aside by claude-code 2026-11-26 08:59 UTC.",
          `      Undo: lomet undo ${opId}`,
        ].join("\n"),
      ),
    ]);
  });

  it("shows the line in hook-errors.log", () => {
    const dataDir = newHome();
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, "hook-errors.log"),
      "2026-11-26T08:00:00.000Z session-start compact db-open\r\n",
    );
    expect(run(dataDir, ["doctor"]).stdout).toContain(
      [
        "warn  The last hook failure Lomet could not record in the database:",
        "      2026-11-26T08:00:00.000Z session-start compact db-open",
      ].join("\n"),
    );
  });

  it("warns when hook-errors.log cannot be read", () => {
    const dataDir = newHome();
    fs.mkdirSync(path.join(dataDir, "hook-errors.log"), { recursive: true });
    expect(run(dataDir, ["doctor"]).stdout).toContain(
      `\nwarn  Lomet could not read ${path.join(dataDir, "hook-errors.log")}.\n`,
    );
  });

  it("fails on a Node older than the floor and notes an unknown one", () => {
    const dataDir = newHome();
    const old = run(dataDir, ["doctor"], { nodeVersion: "22.15.0" });
    const unknown = runDoctor({
      dataDir,
      platform: process.platform,
      memory,
      now: () => NOW,
      nodeVersion: undefined,
      place: pipePlace(dataDir),
    });
    expect([old.exitCode, old.stdout.split("\n")[3], unknown.stdout.split("\n")[3]]).toEqual([
      1,
      "fail  Node 22.15.0 is older than 22.16, which Lomet memory needs. Update Node.",
      "note  Lomet could not tell which Node this is.",
    ]);
  });

  it("reports a Node without node:sqlite and still checks the rest", () => {
    const dataDir = newHome();
    const output = run(dataDir, ["doctor"], { memory: { ...memory, sqlite: undefined } });
    expect(output).toEqual({
      stdout: doctorText(
        dataDir,
        [
          `ok    Node ${NODE_VERSION}.`,
          "fail  This Node has no node:sqlite, so Lomet memory cannot run.",
          "      Use Node.js 22.16 or newer.",
          "ok    ICU test-icu splits Thai text into words for search.",
          `ok    ${path.join(dataDir, "config.toml")}: the markdown view is on.`,
          `      Markdown view: ${path.join(dataDir, "export", "lomet-wiki")}`,
        ],
        "Found 1 problem. See the lines marked fail.",
      ),
      stderr: "",
      exitCode: 1,
    });
  });

  it("reports a node:sqlite without full-text search and still checks the rest", () => {
    const dataDir = newHome();
    // A stand-in whose databases fail like the SQLite of Node 22.13 to 22.15.
    class NoFts5 extends sqlite.DatabaseSync {
      override exec(): void {
        throw new Error("no such module: fts5");
      }
    }
    const output = run(dataDir, ["doctor"], {
      memory: { ...memory, sqlite: { DatabaseSync: NoFts5 } },
    });
    expect(output).toEqual({
      stdout: doctorText(
        dataDir,
        [
          `ok    Node ${NODE_VERSION}.`,
          "fail  This Node's SQLite has no full-text search, so Lomet memory cannot run.",
          "      Update to Node.js 22.16 or newer.",
          "ok    ICU test-icu splits Thai text into words for search.",
          `ok    ${path.join(dataDir, "config.toml")}: the markdown view is on.`,
          `      Markdown view: ${path.join(dataDir, "export", "lomet-wiki")}`,
        ],
        "Found 1 problem. See the lines marked fail.",
      ),
      stderr: "",
      exitCode: 1,
    });
  });

  it("reports a memory it cannot open as a problem", () => {
    const dataDir = newHome();
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, "brain.db"),
      "this is not a database, just text ".repeat(64),
    );
    const output = run(dataDir, ["doctor"]);
    expect([output.exitCode, output.stdout.split("\n").slice(5, 7)]).toEqual([
      1,
      [
        `fail  lomet: could not open your memory in ${dataDir}.`,
        "      Check that brain.db in this folder is a Lomet database and that you can read it.",
      ],
    ]);
  });

  it("reports a config.toml it cannot use as a problem", () => {
    const dataDir = newHome();
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "config.toml"), "[view]\nenabled = 3\n");
    const output = run(dataDir, ["doctor"]);
    const configLines = toolErrorLines({
      code: "memory-config",
      path: path.join(dataDir, "config.toml"),
      problems: [{ code: "wrong-type", key: "view.enabled", line: 2, expected: "boolean" }],
    });
    const [first = "", ...rest] = configLines;
    expect([output.exitCode, output.stdout]).toEqual([
      1,
      expect.stringContaining(
        [`fail  ${first}`, ...rest.map((line) => `      ${line}`)].join("\n"),
      ),
    ]);
  });

  it("fails to run without a home folder", () => {
    const output = runCli({
      ...input("/unused/.lomet", ["doctor"]),
      environment: { env: {}, isTTY: false, columns: undefined, platform: "linux" },
    });
    expect(output).toEqual({
      stdout: "",
      stderr: `${toolErrorLines({ code: "no-home-dir" }).join("\n")}\n`,
      exitCode: 2,
    });
  });
});

describe("lomet doctor and the data folder's mode", () => {
  const onWindows = process.platform === "win32";

  /** A data dir that existed before Lomet ran, with `mode`. */
  function existingHome(mode: number): string {
    const dataDir = newHome();
    fs.mkdirSync(dataDir);
    fs.chmodSync(dataDir, mode);
    return dataDir;
  }

  function modeOf(dataDir: string): number {
    return fs.statSync(dataDir).mode & 0o777;
  }

  const REST = [
    ...NO_HOOKS,
    "note  Recent prompts kept for the quote check: none.",
    "ok    No delete is waiting to finish.",
  ];

  it.skipIf(onWindows)("says nothing about a folder only its owner can use", () => {
    const dataDir = existingHome(0o700);
    expect(run(dataDir, ["doctor"])).toEqual({
      stdout: doctorText(
        dataDir,
        [...baseFindings(dataDir), ...REST],
        "No problems found. 1 warning.",
      ),
      stderr: "",
      exitCode: 0,
    });
  });

  it.skipIf(onWindows)("warns when group and others can read the folder", () => {
    const dataDir = existingHome(0o755);
    // The first four lines come before the warn; the config line (two lines) after it.
    const base = baseFindings(dataDir);
    expect(run(dataDir, ["doctor"])).toEqual({
      stdout: doctorText(
        dataDir,
        [
          ...base.slice(0, 4),
          "warn  Other users on this machine can open the data folder (mode 0755).",
          "      Lomet does not change folders that already existed.",
          `      To make it private, run \`chmod 700 ${dataDir}\`.`,
          ...base.slice(4),
          ...REST,
        ],
        "No problems found. 2 warnings.",
      ),
      stderr: "",
      exitCode: 0,
    });
  });

  it.skipIf(onWindows).each([
    [0o750, "0750"],
    [0o755, "0755"],
    [0o777, "0777"],
    [0o707, "0707"],
  ])("warns about mode %o and never changes it", (mode, shown) => {
    const dataDir = existingHome(mode);
    const output = run(dataDir, ["doctor"]);
    expect([output.exitCode, output.stdout, modeOf(dataDir)]).toEqual([
      0,
      expect.stringContaining(
        `\nwarn  Other users on this machine can open the data folder (mode ${shown}).\n`,
      ),
      mode,
    ]);
  });

  /** A data dir named `name`, inside a fresh temp home, that existed with mode 0755. */
  function namedHome(name: string): string {
    const dataDir = path.join(path.dirname(newHome()), name);
    fs.mkdirSync(dataDir);
    fs.chmodSync(dataDir, 0o755);
    return dataDir;
  }

  it.skipIf(onWindows)("quotes a folder path with spaces and quotes for the shell", () => {
    const dataDir = namedHome("my 'memory' $HOME");
    const quoted = `'${dataDir.replaceAll("'", `'\\''`)}'`;
    expect(run(dataDir, ["doctor"]).stdout).toContain(
      `\n      To make it private, run \`chmod 700 ${quoted}\`.\n`,
    );
  });

  it.skipIf(onWindows)("names no path when the folder path cannot be quoted safely", () => {
    const dataDir = namedHome("line\nbreak");
    expect(run(dataDir, ["doctor"]).stdout).toContain(
      "\n      Lomet does not change folders that already existed.\n      To make it private, run `chmod 700` on it.\n",
    );
  });

  it("skips the check on Windows, where mode bits mean nothing", () => {
    const dataDir = existingHome(0o777);
    const report = doctorReport({
      dataDir,
      platform: "win32",
      memory,
      now: () => NOW,
      nodeVersion: NODE_VERSION,
      place: pipePlace(dataDir),
    });
    const subjects = report.findings.map((finding) => finding.subject);
    expect(subjects.filter((subject) => subject.startsWith("data-dir-"))).toEqual([]);
  });

  /** A private data dir holding a view HMAC key file with `mode`. */
  function homeWithKey(mode: number): { readonly dataDir: string; readonly keyPath: string } {
    const dataDir = existingHome(0o700);
    const keyPath = path.join(dataDir, VIEW_HMAC_KEY_FILE);
    fs.writeFileSync(keyPath, "ab".repeat(32));
    fs.chmodSync(keyPath, mode);
    return { dataDir, keyPath };
  }

  it.skipIf(onWindows)("warns when others could open the key file, and makes it private", () => {
    const { dataDir, keyPath } = homeWithKey(0o644);
    const base = baseFindings(dataDir);
    expect(run(dataDir, ["doctor"])).toEqual({
      stdout: doctorText(
        dataDir,
        [
          ...base.slice(0, 4),
          "warn  Other users on this machine could open the view check key (mode 0644):",
          `      ${keyPath}`,
          "      Lomet made it private.",
          ...base.slice(4),
          ...REST,
        ],
        "No problems found. 2 warnings.",
      ),
      stderr: "",
      exitCode: 0,
    });
    expect(modeOf(keyPath)).toBe(0o600);
    expect(run(dataDir, ["doctor"]).stdout).not.toContain("view check key");
  });

  it.skipIf(onWindows)("says how to make the key file private when the memory cannot open", () => {
    const { dataDir, keyPath } = homeWithKey(0o640);
    // No node:sqlite, so the store never opens and nothing narrows the key.
    const request = {
      dataDir,
      platform: process.platform,
      memory: undefined,
      now: () => NOW,
      nodeVersion: NODE_VERSION,
      place: pipePlace(dataDir),
    };
    const report = doctorReport(request);
    expect(report.findings.filter((finding) => finding.subject === "view-key-open")).toEqual([
      {
        level: "warn",
        subject: "view-key-open",
        mode: 0o640,
        path: keyPath,
        shellPath: keyPath,
        narrowed: false,
      },
    ]);
    expect(runDoctor(request).stdout).toContain(
      `\n      To make it private, run \`chmod 600 ${keyPath}\`.\n`,
    );
    expect(modeOf(keyPath)).toBe(0o640);
  });

  it.skipIf(onWindows)("says nothing about a key file only its owner can open", () => {
    const { dataDir } = homeWithKey(0o600);
    expect(run(dataDir, ["doctor"]).stdout).not.toContain("view check key");
  });

  it.skipIf(onWindows || process.getuid?.() === 0)(
    "warns when it cannot read the folder's mode",
    () => {
      const dataDir = newHome();
      const locked = path.dirname(dataDir);
      fs.mkdirSync(dataDir);
      fs.chmodSync(locked, 0o000);
      try {
        expect(run(dataDir, ["doctor"]).stdout).toContain(
          `\nwarn  Lomet could not read ${dataDir}.\n`,
        );
      } finally {
        fs.chmodSync(locked, 0o700);
      }
    },
  );
});

describe("lomet doctor finishes a delete that is not finished", () => {
  function deleteCard(seeded: Seeded, factId: string, rewriteView: ViewRewrite): Deleted {
    const answers = new Map<string, boolean>();
    for (;;) {
      const planned = planDelete(seeded.context.database, factId, answers);
      const question = planned === undefined ? undefined : nextQuestion(planned);
      if (question === undefined) break;
      answers.set(question.ref, true);
    }
    const issued = value(issueDeleteCode(seeded.context, factId, answers));
    return value(confirmDelete(seeded.context, factId, issued.code, rewriteView));
  }

  function filesHolding(dir: string, needle: string): readonly string[] {
    const found: string[] = [];
    const forms = [needle, needle.toLowerCase()].map((form) => Buffer.from(form, "utf8"));
    const walk = (current: string): void => {
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (forms.some((form) => fs.readFileSync(full).includes(form))) {
          found.push(path.relative(dir, full).split(path.sep).join("/"));
        }
      }
    };
    walk(dir);
    return found.sort();
  }

  it("says the delete is not finished while another connection reads, and doctor finishes it", () => {
    const dataDir = newHome();
    const brainPath = path.join(dataDir, "brain.db");
    seedStore(dataDir, NOW_MS - 60_000, ({ context }) => {
      value(remember(context, typed("The team uses pnpm")));
      value(remember(context, typed(`The vault phrase is ${SECRET}`)));
      value(context.database.checkpointTruncate());
    });
    const reader = value(openDatabase(sqlite, { kind: "file", path: brainPath }));
    readers.push(reader);
    reader.exec("BEGIN");
    expect(reader.get("SELECT count(*) AS n FROM facts")).toEqual({ n: 2 });

    const deleted = seedStore(dataDir, NOW_MS - 30_000, ({ context, dataFs }) => {
      const rootId = String(
        context.database.get("SELECT id FROM facts WHERE text LIKE 'The vault%'")?.id,
      );
      context.database.exec("PRAGMA busy_timeout = 0");
      return deleteCard({ context, dataFs }, rootId, () => ok(undefined));
    });
    expect(deleted.finish.kind).toBe("not-finished");

    // Doctor while the other session still reads: not finished, exit 1.
    const busy = runDoctor({
      dataDir,
      platform: process.platform,
      memory,
      now: () => NOW,
      busyTimeoutMs: 50,
      nodeVersion: NODE_VERSION,
      place: pipePlace(dataDir),
    });
    expect([busy.exitCode, busy.stdout]).toEqual([
      1,
      expect.stringContaining(
        [
          "fail  A delete is still not finished. Still left:",
          "        - the database log may hold the text; memory is in use",
          "      To finish:",
          "        1. Close AI sessions and other programs that use Lomet",
          "        2. Run `lomet doctor` again",
        ].join("\n"),
      ),
    ]);
    // Until the checkpoint, old page images on disk still hold the text.
    expect(filesHolding(dataDir, SECRET)).not.toEqual([]);

    reader.exec("COMMIT");
    const finished = run(dataDir, ["doctor"]);
    expect([finished.exitCode, finished.stdout]).toEqual([
      0,
      expect.stringContaining(
        [
          "\nok    Finished an earlier delete.",
          "      Its text is gone from brain.db and the markdown view.",
          "      Copies of brain.db made before it may still hold the text.\n",
        ].join("\n"),
      ),
    ]);
    expect(filesHolding(dataDir, SECRET)).toEqual([]);
    expect(run(dataDir, ["doctor"]).stdout).toContain("\nok    No delete is waiting to finish.\n");
  });

  it("says the delete is not finished when the markdown rewrite fails, and doctor finishes it", () => {
    const dataDir = newHome();
    seedStore(dataDir, NOW_MS - 60_000, ({ context, dataFs }) => {
      value(remember(context, typed("The team uses pnpm")));
      value(remember(context, typed(`The vault phrase is ${SECRET}`)));
      refreshMarkdownView({
        database: context.database,
        dataFs,
        config: DEFAULT_MEMORY_CONFIG.view,
        now: () => isoTime(context.nowMs()),
        newId: context.newId,
        segmenter: context.segmenter,
      });
    });
    expect(filesHolding(path.join(dataDir, "export"), SECRET).length).toBeGreaterThan(0);

    const deleted = seedStore(dataDir, NOW_MS - 30_000, (seeded) => {
      const rootId = String(
        seeded.context.database.get("SELECT id FROM facts WHERE text LIKE 'The vault%'")?.id,
      );
      return deleteCard(seeded, rootId, () => err(new Error("disk full")));
    });
    expect(deleted.finish).toMatchObject({ kind: "not-finished", viewLeft: true });
    expect(run(dataDir, ["view"]).stdout).toContain(
      "\nA delete is not finished. Run `lomet doctor` to see what is left.\n",
    );

    const finished = run(dataDir, ["doctor"]);
    expect([finished.exitCode, finished.stdout]).toEqual([
      0,
      expect.stringContaining("\nok    Finished an earlier delete."),
    ]);
    expect(filesHolding(dataDir, SECRET)).toEqual([]);
  });

  it("keeps the delete not finished while config.toml cannot be used for the rewrite", () => {
    const dataDir = newHome();
    seedStore(dataDir, NOW_MS, ({ context }) => {
      value(
        context.database.writeTransaction(() =>
          context.database.run("INSERT INTO meta (key, value) VALUES ('purge_pending', ?)", [
            JSON.stringify({ at: NOW.toISOString(), ops: [], checkpoint: false, view: true }),
          ]),
        ),
      );
    });
    fs.writeFileSync(path.join(dataDir, "config.toml"), "[view]\nenabled = 3\n");
    const output = run(dataDir, ["doctor"]);
    expect([output.exitCode, output.stdout]).toEqual([
      1,
      expect.stringContaining(
        [
          "\nfail  A delete is still not finished. Still left:",
          "        - the markdown view could not be cleaned",
          "      To finish:",
          `        1. Fix ${path.join(dataDir, "config.toml")}; see the config line above`,
          "        2. Run `lomet doctor` again\n",
        ].join("\n"),
      ),
    ]);
  });

  it("keeps the delete not finished when the view was turned off after a failed rewrite", () => {
    const dataDir = newHome();
    seedStore(dataDir, NOW_MS - 60_000, ({ context, dataFs }) => {
      value(remember(context, typed(`The vault phrase is ${SECRET}`)));
      refreshMarkdownView({
        database: context.database,
        dataFs,
        config: DEFAULT_MEMORY_CONFIG.view,
        now: () => isoTime(context.nowMs()),
        newId: context.newId,
        segmenter: context.segmenter,
      });
    });
    const deleted = seedStore(dataDir, NOW_MS - 30_000, (seeded) => {
      const rootId = String(
        seeded.context.database.get("SELECT id FROM facts WHERE text LIKE 'The vault%'")?.id,
      );
      return deleteCard(seeded, rootId, () => err(new Error("disk full")));
    });
    expect(deleted.finish).toMatchObject({ kind: "not-finished", viewLeft: true });
    fs.writeFileSync(path.join(dataDir, "config.toml"), "[view]\nenabled = false\n");

    const output = run(dataDir, ["doctor"]);
    // The view is off: doctor says to turn it on first, in config.toml under LOMET_HOME.
    expect([output.exitCode, output.stdout]).toEqual([
      1,
      expect.stringContaining(
        [
          "\nfail  A delete is still not finished. Still left:",
          "        - old markdown pages may hold the text; the view is off",
          "      To finish:",
          `        1. Set view.enabled = true in ${path.join(dataDir, "config.toml")}`,
          "        2. Run `lomet doctor` again\n",
        ].join("\n"),
      ),
    ]);
    expect(output.stdout).not.toContain("Close AI sessions");
    // The old pages still hold the text, so the delete must not read as finished.
    expect(filesHolding(path.join(dataDir, "export"), SECRET).length).toBeGreaterThan(0);
  });

  /** The delete's real view step, as `lomet delete --confirm` runs it, with the card's text. */
  function deleteWithView(dataDir: string): Deleted {
    return seedStore(dataDir, NOW_MS - 30_000, (seeded) => {
      const { context, dataFs } = seeded;
      const rootId = String(
        context.database.get("SELECT id FROM facts WHERE text LIKE 'The vault%'")?.id,
      );
      return deleteCard(seeded, rootId, (earlier) =>
        rewriteViewForDelete(
          {
            database: context.database,
            dataFs,
            config: DEFAULT_MEMORY_CONFIG.view,
            now: () => isoTime(context.nowMs()),
            newId: context.newId,
            segmenter: context.segmenter,
          },
          [`The vault phrase is ${SECRET}`],
          earlier,
          viewKeySource(dataFs),
        ),
      );
    });
  }

  function seedVaultCard(dataDir: string): void {
    seedStore(dataDir, NOW_MS - 60_000, ({ context }) => {
      value(remember(context, typed("The team uses pnpm")));
      value(remember(context, typed(`The vault phrase is ${SECRET}`)));
    });
  }

  it("keeps the delete not finished while a file the user edited holds the text, until they change it", () => {
    const dataDir = newHome();
    seedVaultCard(dataDir);
    const notes = path.join(dataDir, "export", "lomet-wiki", "mine", "notes.md");
    fs.mkdirSync(path.dirname(notes), { recursive: true });
    fs.writeFileSync(notes, `# My notes\nThe vault phrase is ${SECRET}\n`);
    expect(deleteWithView(dataDir).finish).toMatchObject({
      kind: "not-finished",
      viewLeft: true,
      failures: [{ step: "view-edited" }],
    });

    // Doctor no longer knows the text, so it must not call the delete finished.
    const stillThere = run(dataDir, ["doctor"]);
    expect([stillThere.exitCode, stillThere.stdout]).toEqual([
      1,
      expect.stringContaining(
        [
          "\nfail  A delete is still not finished. Still left:",
          "        - a markdown file you edited still has the text;",
          "          Lomet does not change your edits",
          "      To finish:",
          `        1. Remove the text from ${notes} yourself`,
          "        2. Run `lomet doctor` again\n",
        ].join("\n"),
      ),
    ]);
    expect(stillThere.stdout).not.toContain("Check that Lomet can write");
    expect(fs.readFileSync(notes, "utf8")).toContain(SECRET);
    // The record holds the file's path and line HMACs, never the text, the
    // key or a plain hash of the file.
    const keyHex = fs.readFileSync(path.join(dataDir, VIEW_HMAC_KEY_FILE), "utf8");
    const hash = createHmac("sha256", Buffer.from(keyHex, "hex"))
      .update(`The vault phrase is ${SECRET}`, "utf8")
      .digest("hex");
    const fileSha = createHash("sha256")
      .update(`# My notes\nThe vault phrase is ${SECRET}\n`, "utf8")
      .digest("hex");
    const recordedPath = "export/lomet-wiki/mine/notes.md";
    const record = query(dataDir, "SELECT value AS v FROM meta WHERE key = 'purge_pending'");
    expect(record).toContain(hash);
    expect(record).not.toContain(fileSha);
    expect(record).not.toContain(keyHex);
    expect(stillThere.stdout).not.toContain(hash);

    // Other lines change, but the deleted line is still there: not finished.
    fs.writeFileSync(notes, `# My notes, edited\nnew line\nThe vault phrase is ${SECRET}\n`);
    expect(run(dataDir, ["doctor"]).exitCode).toBe(1);

    // The user removes the text; doctor then finishes the delete. Another
    // connection stays open, as an MCP server would, so closing doctor's own
    // connection does not checkpoint for it.
    const other = value(
      openDatabase(sqlite, { kind: "file", path: path.join(dataDir, "brain.db") }),
    );
    readers.push(other);
    fs.writeFileSync(notes, "# My notes\n");
    const finished = run(dataDir, ["doctor"]);
    expect([finished.exitCode, finished.stdout]).toEqual([
      0,
      expect.stringContaining("\nok    Finished an earlier delete."),
    ]);
    // No byte of brain.db, -wal or -shm keeps the text, the hash or the path.
    expect(filesHolding(dataDir, SECRET)).toEqual([]);
    expect(filesHolding(dataDir, hash)).toEqual([]);
    expect(filesHolding(dataDir, recordedPath)).toEqual([]);
  });

  it("tells the user to check a file by hand when the HMAC key is gone, and never finishes", () => {
    const dataDir = newHome();
    seedVaultCard(dataDir);
    const notes = path.join(dataDir, "export", "lomet-wiki", "mine", "notes.md");
    fs.mkdirSync(path.dirname(notes), { recursive: true });
    fs.writeFileSync(notes, `# My notes\nThe vault phrase is ${SECRET}\n`);
    deleteWithView(dataDir);
    fs.rmSync(path.join(dataDir, VIEW_HMAC_KEY_FILE));
    // The text is gone, but without the key Lomet cannot tell.
    fs.writeFileSync(notes, "# My notes\n");

    const output = run(dataDir, ["doctor"]);
    expect([output.exitCode, output.stdout]).toEqual([
      1,
      expect.stringContaining(
        [
          "\nfail  A delete is still not finished. Still left:",
          "        - a file you edited may still have the text;",
          "          Lomet cannot check it",
          "      To finish:",
          "        1. Check this file and remove the text if it is still there:",
          `           ${notes}`,
          "           Then run `lomet delete --finish --confirm-checked <path>`",
          "        2. Run `lomet doctor` again\n",
        ].join("\n"),
      ),
    ]);
    expect(output.stdout).not.toContain("Finished");
    // Doctor never makes a new key: it could not check the old fingerprints.
    expect(fs.existsSync(path.join(dataDir, VIEW_HMAC_KEY_FILE))).toBe(false);

    // Once the file is gone, the path is dropped and the delete finishes.
    fs.rmSync(notes);
    expect(run(dataDir, ["doctor"]).stdout).toContain("\nok    Finished an earlier delete.");
  });

  it("keeps the write advice in doctor when a page of the view cannot be written", () => {
    const dataDir = newHome();
    seedVaultCard(dataDir);
    const page = path.join(dataDir, "export", "lomet-wiki", "index.md");
    fs.mkdirSync(page, { recursive: true });
    expect(deleteWithView(dataDir).finish).toMatchObject({
      kind: "not-finished",
      viewLeft: true,
      failures: [{ step: "view" }],
      edited: [],
    });
    const output = run(dataDir, ["doctor"]);
    expect([output.exitCode, output.stdout]).toEqual([
      1,
      expect.stringContaining(
        [
          "\nfail  A delete is still not finished. Still left:",
          "        - the markdown view could not be cleaned",
          "      To finish:",
          "        1. Check that Lomet can write to the view folder",
          "        2. Run `lomet doctor` again\n",
        ].join("\n"),
      ),
    ]);
    expect(output.stdout).not.toContain("you edited");
  });
});

// ---------------------------------------------------------------- parsing and help

describe("parsing view, where, changes and doctor", () => {
  it.each([["view"], ["where"], ["changes"]] as const)(
    "parses lomet %s with and without --all",
    (command) => {
      expect([parseCommandLine([command]), parseCommandLine([command, "--all"])]).toEqual([
        { kind: command, all: false },
        { kind: command, all: true },
      ]);
    },
  );

  it("parses lomet doctor and refuses --all on it", () => {
    expect([parseCommandLine(["doctor"]), parseCommandLine(["doctor", "--all"])]).toEqual([
      { kind: "doctor" },
      { kind: "error", error: { code: "unknown-flag", command: "doctor", flag: "--all" } },
    ]);
  });

  it.each([["view"], ["where"], ["changes"], ["doctor"]] as const)(
    "refuses an argument after lomet %s",
    (command) => {
      expect(parseCommandLine([command, "extra"])).toEqual({
        kind: "error",
        error: { code: "unexpected-argument", command, arg: "extra" },
      });
    },
  );

  it("prints each help page", () => {
    expect([helpText("view"), helpText("where"), helpText("changes"), helpText("doctor")]).toEqual([
      HELP_VIEW,
      HELP_WHERE,
      HELP_CHANGES,
      HELP_DOCTOR,
    ]);
    expect(run("/unused/.lomet", ["doctor", "--help"]).stdout).toBe(HELP_DOCTOR);
  });

  it("lists the new commands in the lomet help, which the unknown command error points to", () => {
    expect([
      helpText("lomet").includes("  doctor       Check that Lomet memory works on this machine"),
      toolErrorLines({ code: "unknown-command", name: "nope" }),
    ]).toEqual([true, ["lomet: unknown command `nope`.", "See `lomet --help`."]]);
  });

  it("fails to open the memory without the memory runtime", () => {
    const dataDir = newHome();
    const full = input(dataDir, ["view"]);
    // As main passes it to commands that need no memory: no runtime at all.
    const output = runCli({
      argv: full.argv,
      cwd: full.cwd,
      today: full.today,
      now: full.now,
      invocation: full.invocation,
      environment: full.environment,
    });
    expect([output.exitCode, output.stderr]).toEqual([
      2,
      `${toolErrorLines({ code: "store-open-failed", path: dataDir, reason: "sqlite-unavailable" }).join("\n")}\n`,
    ]);
  });
});

describe("atLeastFloor", () => {
  it.each([
    ["22.16.0", true],
    ["v24.22.1", true],
    ["23.0.0", true],
    ["22.15.9", false],
    ["22.13.0", false],
    ["21.99.99", false],
    ["22.16", false],
    ["not-a-version", false],
  ] as const)("reads %s as %s", (version, expected) => {
    expect(atLeastFloor(version)).toBe(expected);
  });
});
