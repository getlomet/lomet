// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// What the terminal commands show from each layer (docs/memory-design.md
// section 10): Me and the current project by default, the same as an AI
// session there reads over MCP; other projects counted, never shown; secret
// project names only at a terminal; every layer only with --all at a
// keyboard. Also `lomet remember`'s "Saved in" and `lomet privacy`
// (`lomet project secret` / `not-secret` are in project-secret.test.ts).

import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CliOutput } from "../../../src/cli/app.js";
import { readFact } from "../../../src/memory/fact-row.js";
import {
  approveLesson,
  declineLesson,
  pendingLessonIds,
  proposeLesson,
} from "../../../src/memory/lessons.js";
import { approve, pause, pin } from "../../../src/memory/lifecycle.js";
import { createProject } from "../../../src/memory/projects.js";
import { recordFactUses } from "../../../src/memory/recall.js";
import { remember, type WriteContext } from "../../../src/memory/remember.js";
import { typed, value } from "../memory/write-context.js";
import { cardCli, ID, type CardCli } from "./card-cli.js";

let cli: CardCli;
let context: WriteContext;
const folders = { a: "", b: "", s: "", none: "" };
const ids = { me: "", a: "", b: "", s: "" };
let projectA = "";
let projectB = "";
let secret = "";

const AT_KEYBOARD = { answers: [] } as const;
/** A terminal, but inside a Claude Code session: no person at the keyboard. */
const UNDER_CLAUDE_CODE = { answers: [], env: { CLAUDECODE: "1" } } as const;
/** At a keyboard, answering k (keep the lessons) to `lomet project secret`. */
const AT_KEYBOARD_KEEP = { answers: ["k"] } as const;

beforeEach(() => {
  cli = cardCli();
  cli.ok(["list"]);
  context = cli.libraryContext();
  for (const key of ["a", "b", "s", "none"] as const) {
    folders[key] = path.join(cli.home, `work-${key}`);
    fs.mkdirSync(folders[key]);
  }
  const project = (name: string, folder: string, isSecret = false): string =>
    value(createProject(context, { name, secret: isSecret, privateWords: [], folder })).id;
  projectA = project("MV Client A", folders.a);
  projectB = project("Reel Coffee Shop", folders.b);
  secret = project("Wedding B", folders.s, true);
  const card = (text: string, projectId: string | null): string =>
    value(remember(context, typed(text, { projectId }))).factId;
  ids.me = card("ME-CARD I edit in Resolve", null);
  ids.a = card("A-CARD captions for client A are in Thai", projectA);
  ids.b = card("B-CARD the coffee reel is 30 seconds", projectB);
  ids.s = card("SECRET-CARD the venue is the river house", secret);
});

afterEach(() => {
  cli.close();
});

const FOREIGN = ["B-CARD", "SECRET-CARD"];

function expectNoForeign(text: string): void {
  for (const marker of [...FOREIGN, ids.b, ids.s]) expect(text).not.toContain(marker);
}

describe("lomet list", () => {
  it("lists Me and the current project, and counts the other projects' cards", () => {
    const output = cli.run(["list"], { cwd: folders.a, ...AT_KEYBOARD });

    expect(output.stdout).toContain("ME-CARD");
    expect(output.stdout).toContain("A-CARD");
    expectNoForeign(output.stdout);
    expect(output.stdout).toContain(
      [
        "2 cards.",
        "",
        "2 cards in 2 other projects not shown (1 secret).",
        "   To see a project's cards, open its folder and run: lomet list",
        "   See your projects: lomet project list",
      ].join("\n"),
    );
  });

  it("gives a pipe one line per card and the counts line, with no footer and no secret project", () => {
    const output = cli.run(["list"], { cwd: folders.a });

    expect(output.stdout).toBe(
      [
        `${ids.me}  current    fact       ME-CARD I edit in Resolve`,
        `${ids.a}  current    fact       A-CARD captions for client A are in Thai`,
        "cards=2 superseded=0",
        "",
      ].join("\n"),
    );
    expect(output.stdout).not.toContain("secret");
  });

  it("keeps the other projects' footer at a terminal inside Claude Code, with no secret project", () => {
    expect(cli.run(["list"], { cwd: folders.a, ...UNDER_CLAUDE_CODE }).stdout).toContain(
      [
        "2 cards.",
        "",
        "1 card in 1 other project not shown.",
        "   To see a project's cards, open its folder and run: lomet list",
        "   See your projects: lomet project list",
        "",
      ].join("\n"),
    );
  });

  it("counts no secret project in a pipe's summary line, with 1 or 2 secret projects", () => {
    const summaryLine = (cwd: string): string =>
      cli
        .ok(["list"], { cwd })
        .split("\n")
        .find((line) => line.startsWith("cards=")) ?? "";
    const database = cli.openDatabase();
    const supersede = (factId: string): void => {
      database.writeTransaction(() =>
        database.run("UPDATE facts SET status = 'superseded' WHERE id = ?", [factId]),
      );
    };
    // One secret project from beforeEach: its current card is not counted.
    expect(summaryLine(folders.a)).toBe("cards=2 superseded=0");
    supersede(ids.s);
    expect(summaryLine(folders.a)).toBe("cards=2 superseded=0");
    // Two secret projects, a superseded card in each: still not counted.
    const second = path.join(cli.home, "work-second");
    fs.mkdirSync(second);
    const secondProject = value(
      createProject(context, { name: "Wedding C", secret: true, privateWords: [], folder: second }),
    ).id;
    supersede(
      value(
        remember(context, typed("SECRET-TWO-CARD the band is late", { projectId: secondProject })),
      ).factId,
    );
    expect(summaryLine(folders.a)).toBe("cards=2 superseded=0");
    // A superseded card in Me is counted, so the line does move.
    supersede(ids.me);
    expect(summaryLine(folders.a)).toBe("cards=1 superseded=1");
    const output = cli.ok(["list"], { cwd: folders.a });
    expect(output).not.toContain("secret");
    expect(output).not.toContain("Wedding");
  });

  it("gives a pipe's summary line with no secret project at all", () => {
    const only = cardCli();
    try {
      only.ok(["list"]);
      value(remember(only.libraryContext(), typed("ME-ONLY card", { projectId: null })));
      expect(only.ok(["list"])).toMatch(
        /^[0-9A-Z]{26} {2}[^\n]+ME-ONLY card\ncards=1 superseded=0\n$/u,
      );
    } finally {
      only.close();
    }
  });

  it("counts with the filter only at a keyboard, and lists Me only outside every project", () => {
    expect(cli.run(["list"], { cwd: folders.b, ...UNDER_CLAUDE_CODE }).stdout).toContain(
      "\n1 card in 1 other project not shown.\n",
    );
    cli.ok(["pause", ids.b], { cwd: folders.b });
    const listed = cli.run(["list", "--status", "current"], {
      cwd: folders.none,
      ...UNDER_CLAUDE_CODE,
    }).stdout;
    expect(listed).toContain("ME-CARD");
    expect(listed).not.toContain("A-CARD");
    // Without a person the filter does not narrow the count: the paused B-CARD counts too.
    expect(listed).toContain("\n2 cards in 2 other projects not shown.\n");
    expectNoForeign(listed);
    const piped = cli.run(["list", "--status", "current"], { cwd: folders.none }).stdout;
    expect(piped).toMatch(/ME-CARD I edit in Resolve\ncards=1 superseded=0\n$/u);
    expectNoForeign(piped);
    expect(
      cli.run(["list", "--status", "current"], { cwd: folders.none, ...AT_KEYBOARD }).stdout,
    ).toContain("\n2 cards in 2 other projects not shown (1 secret).\n");
  });

  it("gives the same count for any filter without a person, so a filter cannot probe a secret project", () => {
    value(remember(context, typed("SECRET-RULE vows first", { projectId: secret, kind: "rule" })));
    const footer = (argv: readonly string[], options = {}): string =>
      cli
        .run(["list", ...argv], { cwd: folders.a, ...options })
        .stdout.split("\n\n")
        .at(-1) ?? "";
    const plain = footer([], UNDER_CLAUDE_CODE);
    expect(plain).toBe(
      [
        "1 card in 1 other project not shown.",
        "   To see a project's cards, open its folder and run: lomet list",
        "   See your projects: lomet project list",
        "",
      ].join("\n"),
    );
    for (const filter of [
      ["--kind", "rule"],
      ["--status", "pending"],
      ["--scope", "no-such-scope"],
      ["--kind", "rule", "--status", "pending"],
    ]) {
      // CLAUDECODE=1 under a terminal is no person at the keyboard.
      expect(footer(filter, UNDER_CLAUDE_CODE), filter.join(" ")).toBe(plain);
      // A pipe has no footer at all.
      expect(footer(filter), filter.join(" ")).toMatch(/^cards=0 superseded=0\n$/u);
    }
    expect(footer(["--kind", "rule", "--status", "pending"], AT_KEYBOARD)).toBe(
      [
        "1 card hidden from secret projects: Wedding B.",
        "   To see them, open that project's folder and run: lomet list",
        "   See your projects: lomet project list",
        "",
      ].join("\n"),
    );
  });

  it("says no cards to show here when every card is in another project", () => {
    const only = cardCli();
    try {
      only.ok(["list"]);
      const empty = only.run(["list"]);
      const library = only.libraryContext();
      const folder = path.join(only.home, "wedding");
      fs.mkdirSync(folder);
      const wedding = value(
        createProject(library, { name: "Wedding B", secret: true, privateWords: [], folder }),
      ).id;
      value(remember(library, typed("SECRET-CARD vows first", { projectId: wedding })));

      expect(only.run(["list"], AT_KEYBOARD).stdout).toBe(
        [
          "No cards to show here.",
          "",
          "1 card hidden from secret projects: Wedding B.",
          "   To see them, open that project's folder and run: lomet list",
          "   See your projects: lomet project list",
          "",
        ].join("\n"),
      );
      // In a pipe the secret project's card is not there at all: the bytes
      // of a memory with no card.
      expect(only.run(["list"])).toEqual(empty);
      expect(empty.stdout).toBe("cards=0 superseded=0\n");
      // Inside the secret project's folder its card is listed.
      expect(only.run(["list"], { cwd: folder }).stdout).toContain("SECRET-CARD vows first");
    } finally {
      only.close();
    }
  });

  it("lists every layer with --all only at a keyboard", () => {
    const refused =
      "lomet list --all needs you at the keyboard. Nothing was shown.\n   Run it in a terminal.\n";
    expect(cli.run(["list", "--all"], { cwd: folders.a })).toEqual({
      stdout: "",
      stderr: refused,
      exitCode: 1,
    });
    expect(
      cli.run(["list", "--all"], { cwd: folders.a, answers: [], env: { CLAUDECODE: "1" } }).stderr,
    ).toBe(refused);
    const all = cli.run(["list", "--all"], { cwd: folders.a, ...AT_KEYBOARD }).stdout;
    for (const marker of ["ME-CARD", "A-CARD", "B-CARD", "SECRET-CARD"])
      expect(all).toContain(marker);
    expect(all).not.toContain("not shown");
  });
});

describe("cards of another project, asked for by id", () => {
  it("show never prints the card, and names a secret project only at a terminal", () => {
    const other = cli.run(["show", ids.b], { cwd: folders.a });
    expect(other).toEqual({
      stdout: "",
      stderr: [
        "This card is in Reel Coffee Shop. It isn't shown here.",
        `   Open that project's folder and run: lomet show ${ids.b}`,
        "   See your projects: lomet project list",
        "",
      ].join("\n"),
      exitCode: 1,
    });
    const atTerminal = cli.run(["show", ids.s], { cwd: folders.a, ...AT_KEYBOARD });
    expect(atTerminal.stderr.split("\n")[0]).toBe(
      "This card is in Wedding B [secret]. It isn't shown here.",
    );
    expectNoForeign(atTerminal.stdout);
    expect(atTerminal.stderr).not.toContain("SECRET-CARD");
    // In its own folder the card is shown.
    expect(cli.ok(["show", ids.s], { cwd: folders.s })).toContain("SECRET-CARD");
    // A missing id gets the usual words.
    expect(cli.run(["show", "01ZZZZZZZZZZZZZZZZZZZZZZZZ"], { cwd: folders.a }).stderr).toBe(
      "lomet: no card has the id 01ZZZZZZZZZZZZZZZZZZZZZZZZ.\nRun `lomet list` to see your cards and their ids.\n",
    );
  });

  it("treats a change to it as a card that is not there", () => {
    for (const argv of [
      ["edit", ids.s, "new text"],
      ["pause", ids.s],
      ["pin", ids.b],
      ["unpin", ids.b],
      ["reject", ids.b],
      ["resume", ids.b],
    ]) {
      expect(cli.run(argv, { cwd: folders.a }).stderr, argv.join(" ")).toBe(
        `lomet: no card has the id ${argv[1] ?? ""}.\nRun \`lomet list\` to see your cards and their ids.\n`,
      );
    }
    expect(readFact(cli.openDatabase(), ids.s)?.text).toBe(
      "SECRET-CARD the venue is the river house",
    );
  });

  it("plans the delete of one only at a keyboard", () => {
    const piped = cli.run(["delete", ids.b], { cwd: folders.a });
    expect(piped.exitCode).toBe(1);
    expect(piped.stderr).toContain(`run: lomet delete ${ids.b}`);
    expect(piped.stdout + piped.stderr).not.toContain("B-CARD");
    const atKeyboard = cli.run(["delete", ids.s, "--also", "none"], {
      cwd: folders.a,
      ...AT_KEYBOARD,
    });
    expect(atKeyboard.stderr).not.toContain("It isn't shown here");
  });
});

describe("lessons that are not in Me, from another project's folder", () => {
  let waiting = "";
  let discarded = "";
  let inMe = "";

  beforeEach(() => {
    const proposeFromB = (text: string): string => {
      const before = new Set(pendingLessonIds(context.database));
      value(
        proposeLesson(context, {
          text,
          sourceIds: [ids.b],
          leftOut: [],
          kind: "rule",
          actor: "ai:claude-code",
          layer: { kind: "project", projectId: projectB },
        }),
      );
      const id = pendingLessonIds(context.database).find((pending) => !before.has(pending));
      if (id === undefined) throw new Error("no new lesson");
      return id;
    };
    waiting = proposeFromB("LESSON-WAITING keep the coffee reel short");
    discarded = proposeFromB("LESSON-DISCARDED the coffee reel opens on the cup");
    value(declineLesson(context, discarded, "discarded"));
    inMe = proposeFromB("LESSON-IN-ME open on the product");
    value(approveLesson(context, inMe));
  });

  const notInMe = ["LESSON-WAITING", "LESSON-DISCARDED"];

  function expectNoLessonNotInMe(text: string): void {
    for (const marker of [...notInMe, waiting, discarded]) expect(text).not.toContain(marker);
  }

  it("leaves them out of lomet list, with any --status, without a keyboard", () => {
    for (const argv of [
      ["list"],
      ["list", "--status", "pending"],
      ["list", "--status", "rejected"],
      ["list", "--status", "all"],
    ]) {
      const output = cli.run(argv, { cwd: folders.a });
      expectNoLessonNotInMe(output.stdout + output.stderr);
    }
    expect(cli.ok(["list"], { cwd: folders.a })).toContain("LESSON-IN-ME");
    // At a keyboard they are listed, as every Me card is.
    const atKeyboard = cli.ok(["list", "--status", "all"], { cwd: folders.a, ...AT_KEYBOARD });
    for (const marker of notInMe) expect(atKeyboard).toContain(marker);
  });

  it("answers lomet show, delete and the card changes as for a missing card without a keyboard", () => {
    for (const argv of [
      ["show", waiting],
      ["show", discarded],
      ["delete", waiting],
      ["edit", waiting, "new text"],
      ["reject", waiting],
    ]) {
      expect(cli.run(argv, { cwd: folders.a }), argv.join(" ")).toEqual({
        stdout: "",
        stderr: `lomet: no card has the id ${argv[1] ?? ""}.\nRun \`lomet list\` to see your cards and their ids.\n`,
        exitCode: 1,
      });
    }
    expect(readFact(cli.openDatabase(), waiting)?.status).toBe("pending");
    expect(cli.ok(["show", inMe], { cwd: folders.a })).toContain("LESSON-IN-ME");
    expect(cli.ok(["show", waiting], { cwd: folders.a, ...AT_KEYBOARD })).toContain(
      "LESSON-WAITING",
    );
  });

  it("leaves the AI's proposals out of lomet changes, morning and view without a keyboard", () => {
    for (const command of ["changes", "morning", "view", "where"]) {
      expectNoLessonNotInMe(cli.ok([command], { cwd: folders.a }));
    }
    expect(cli.ok(["changes"], { cwd: folders.a, ...AT_KEYBOARD })).toContain("LESSON-WAITING");
  });
});

describe("the other read commands", () => {
  it("view, rules, where and changes show Me and the current project only", () => {
    const sendAll = (): void => {
      const database = context.database;
      const written = database.writeTransaction(() => {
        recordFactUses(
          database,
          [ids.me, ids.a, ids.b, ids.s],
          {
            client: "claude-code",
            channel: "mcp",
            layer: { kind: "project", projectId: projectA },
          },
          "2026-11-26T03:00:00.000Z",
        );
      });
      if (written.kind !== "ok") throw new Error("write failed");
    };
    sendAll();
    const view = cli.ok(["view"], { cwd: folders.a });
    expect(view).toContain("A-CARD");
    expectNoForeign(view);
    expect(view).toContain(
      "1 card in 1 other project not shown.\n   To see a project's cards, open its folder and run: lomet view\n",
    );
    expect(cli.ok(["view"], { cwd: folders.a, ...AT_KEYBOARD })).toContain(
      "2 cards in 2 other projects not shown (1 secret).\n   To see a project's cards, open its folder and run: lomet view\n",
    );
    for (const command of ["rules", "where", "changes", "morning"]) {
      expectNoForeign(cli.ok([command], { cwd: folders.a }));
    }
    expect(cli.ok(["where"], { cwd: folders.a })).toContain("A-CARD");
    expect(cli.ok(["ask", "--all"], { cwd: folders.a })).not.toContain("SECRET");
  });

  it("warns first when LOMET_PROJECT names no project", () => {
    const output = cli.run(["list"], { cwd: folders.a, env: { LOMET_PROJECT: "old-job" } });
    expect(output.stderrFirst).toBe(true);
    expect(output.stderr).toBe(
      [
        'LOMET_PROJECT is set to "old-job", but there\'s no project with that name.',
        "   AI can still see cards from Me only.",
        "   Fix the name, or see your projects: lomet project list",
        "",
      ].join("\n"),
    );
    expect(output.stdout).not.toContain("A-CARD");
  });
});

describe("lomet doctor and AI-paused pinned rules", () => {
  function aiPausedRule(text: string, projectId: string): string {
    const factId = value(remember(context, typed(text, { kind: "rule", projectId }))).factId;
    value(approve(context, factId));
    value(pin(context, factId));
    value(
      pause(context, {
        factId,
        actor: "ai:claude-code",
        layer: { kind: "project", projectId },
      }),
    );
    return factId;
  }

  it("names only Me and the current project's rules, at a keyboard too", () => {
    const inSecret = aiPausedRule("SECRET-RULE never post the venue", secret);
    const inB = aiPausedRule("B-RULE never show the price", projectB);
    const inA = aiPausedRule("A-RULE captions in Thai", projectA);

    for (const options of [{}, AT_KEYBOARD, { answers: [], env: { CLAUDECODE: "1" } }]) {
      const fromA = cli.run(["doctor"], { cwd: folders.a, ...options }).stdout;
      expect(fromA).toContain(`Card ${inA}: A-RULE captions in Thai`);
      for (const hidden of ["SECRET-RULE", "B-RULE", inSecret, inB]) {
        expect(fromA).not.toContain(hidden);
      }
    }
    const fromNone = cli.run(["doctor"], { cwd: folders.none }).stdout;
    for (const hidden of ["SECRET-RULE", "B-RULE", "A-RULE"]) {
      expect(fromNone).not.toContain(hidden);
    }
    // In the secret project's own folder its rule is named.
    expect(cli.run(["doctor"], { cwd: folders.s }).stdout).toContain(
      `Card ${inSecret}: SECRET-RULE never post the venue`,
    );
  });
});

describe("LOMET_PROJECT without a person at the keyboard", () => {
  it("chooses no project outside its folder, secret or not, and says so as for an unknown name", () => {
    const piped = cli.run(["list"], { cwd: folders.a, env: { LOMET_PROJECT: "Reel Coffee Shop" } });
    expect(piped.stdout).not.toContain("B-CARD");
    expect(piped.stdout).not.toContain("A-CARD");
    expect(piped.stderr).toBe(
      [
        'LOMET_PROJECT is set to "Reel Coffee Shop", but there\'s no project with that name.',
        "   AI can still see cards from Me only.",
        "   Fix the name, or see your projects: lomet project list",
        "",
      ].join("\n"),
    );
    const underClaude = cli.run(["show", ids.b], {
      cwd: folders.a,
      env: { LOMET_PROJECT: "Reel Coffee Shop", CLAUDECODE: "1" },
      answers: [],
    });
    expect(underClaude.stdout).not.toContain("B-CARD");
    // At a keyboard the name is taken from anywhere, as before.
    expect(
      cli.ok(["list"], {
        cwd: folders.a,
        env: { LOMET_PROJECT: "Reel Coffee Shop" },
        ...AT_KEYBOARD,
      }),
    ).toContain("B-CARD");
    // Inside the project's folder the name works in a pipe too.
    expect(
      cli.ok(["list"], { cwd: folders.b, env: { LOMET_PROJECT: "Reel Coffee Shop" } }),
    ).toContain("B-CARD");
  });
});

describe("secret project names and CLAUDECODE=1 under a terminal", () => {
  const UNDER_CLAUDE = UNDER_CLAUDE_CODE;

  it("names no secret project in list, show, view, project list or privacy", () => {
    const listed = cli.run(["list"], { cwd: folders.none, ...UNDER_CLAUDE }).stdout;
    expect(listed).toContain("\n2 cards in 2 other projects not shown.\n");
    expect(cli.run(["show", ids.s], { cwd: folders.a, ...UNDER_CLAUDE }).stderr).toBe(
      `lomet: no card has the id ${ids.s}.\nRun \`lomet list\` to see your cards and their ids.\n`,
    );
    for (const argv of [["list"], ["view"], ["project", "list"], ["privacy"]]) {
      const output = cli.run(argv, { cwd: folders.a, ...UNDER_CLAUDE });
      expect(output.stdout + output.stderr, argv.join(" ")).not.toContain("Wedding B");
    }
    // A person at the keyboard sees the name.
    expect(cli.ok(["project", "list"], AT_KEYBOARD)).toContain("Wedding B");
  });

  it("warns about a secret LOMET_PROJECT as about an unknown name", () => {
    const output = cli.run(["remember", "x"], {
      cwd: folders.a,
      env: { LOMET_PROJECT: "Wedding B", CLAUDECODE: "1" },
      answers: [],
    });
    expect(output.stderr.split("\n")[0]).toBe(
      'LOMET_PROJECT is set to "Wedding B", but there\'s no project with that name.',
    );
  });
});

describe("what a pipe can learn of secret projects", () => {
  const MISSING = "01ZZZZZZZZZZZZZZZZZZZZZZZZ";
  const notFound = (id: string): CliOutput => ({
    stdout: "",
    stderr: `lomet: no card has the id ${id}.\nRun \`lomet list\` to see your cards and their ids.\n`,
    exitCode: 1,
  });

  it("answers show and delete of a secret project's card byte for byte as a missing id", () => {
    for (const options of [{}, UNDER_CLAUDE_CODE]) {
      for (const command of ["show", "delete"]) {
        const hidden = cli.run([command, ids.s], { cwd: folders.a, ...options });
        const missing = cli.run([command, MISSING], { cwd: folders.a, ...options });
        expect(hidden, command).toEqual(notFound(ids.s));
        expect(missing, command).toEqual(notFound(MISSING));
        expect({ ...hidden, stderr: hidden.stderr.replace(ids.s, MISSING) }, command).toEqual(
          missing,
        );
      }
    }
    expect(readFact(cli.openDatabase(), ids.s)?.text).toBe(
      "SECRET-CARD the venue is the river house",
    );
  });

  it("prints the same bytes with no, one or two secret projects", () => {
    const memory = cardCli();
    try {
      memory.ok(["list"]);
      const library = memory.libraryContext();
      const place = { a: path.join(memory.home, "a"), none: path.join(memory.home, "none") };
      for (const folder of Object.values(place)) fs.mkdirSync(folder);
      const makeProject = (name: string, isSecret: boolean): string => {
        const folder = path.join(memory.home, name.replaceAll(" ", "-"));
        fs.mkdirSync(folder);
        return value(createProject(library, { name, secret: isSecret, privateWords: [], folder }))
          .id;
      };
      const card = (text: string, projectId: string | null): string =>
        value(remember(library, typed(text, { projectId }))).factId;
      const clientA = value(
        createProject(library, {
          name: "MV Client A",
          secret: false,
          privateWords: [],
          folder: place.a,
        }),
      ).id;
      makeProject("Reel Coffee Shop", false);
      card("ME-CARD I edit in Resolve", null);
      card("A-CARD captions are in Thai", clientA);

      // Every pipe output that could name, count or hint at a secret project.
      const outputs = (): readonly CliOutput[] =>
        [place.a, place.none].flatMap((cwd) =>
          [{}, UNDER_CLAUDE_CODE].flatMap((options) =>
            [
              ["list"],
              ["list", "--status", "all"],
              ["view"],
              ["where"],
              ["rules"],
              ["project", "list"],
              ["now"],
              ["privacy"],
              ["now", "--project", "Nope"],
              ["project", "secret", "Nope"],
              ["project", "not-secret", "Nope"],
              ["show", MISSING],
              ["delete", MISSING],
            ].map((argv) => memory.run(argv, { cwd, ...options })),
          ),
        );
      const none = outputs();

      const wedding = makeProject("Wedding B", true);
      const secretCards = [card("SECRET-1 vows first", wedding), card("SECRET-2", wedding)];
      expect(outputs()).toEqual(none);

      secretCards.push(card("SECRET-3 the shoot is in May", makeProject("Ploy Shoot", true)));
      expect(outputs()).toEqual(none);

      const text = none.map((output) => output.stdout + output.stderr).join("\n");
      expect(text).not.toMatch(/secret|Wedding|Ploy/iu);
      // A secret project's name, and its cards, answer as a name and an id that are nothing.
      for (const options of [{}, UNDER_CLAUDE_CODE]) {
        for (const command of ["secret", "not-secret"]) {
          for (const name of ["Wedding B", "Ploy Shoot"]) {
            const named = memory.run(["project", command, name], { cwd: place.a, ...options });
            const nope = memory.run(["project", command, "Nope"], { cwd: place.a, ...options });
            expect({ ...named, stderr: named.stderr.replace(`"${name}"`, '"Nope"') }).toEqual(nope);
          }
        }
        for (const id of secretCards) {
          for (const command of ["show", "delete"]) {
            expect(memory.run([command, id], { cwd: place.a, ...options })).toEqual(notFound(id));
          }
        }
      }
    } finally {
      memory.close();
    }
  });
});

describe("lomet edit and undo of a lesson", () => {
  let lesson = "";

  beforeEach(() => {
    proposeFromA("Captions go in the viewer's language.");
    lesson = pendingLessonIds(context.database)[0] ?? "";
    value(approveLesson(context, lesson));
  });

  it("needs the keyboard to edit a lesson in Me, and checks the new text", () => {
    const refused = {
      stdout: "",
      stderr:
        "Editing a lesson needs you at the keyboard. Nothing was changed.\n   Run lomet review in a terminal.\n",
      exitCode: 1,
    };
    expect(cli.run(["edit", lesson, "Ask first."], { cwd: folders.a })).toEqual(refused);
    expect(
      cli.run(["edit", lesson, "--kind", "fact"], { cwd: folders.a, ...UNDER_CLAUDE_CODE }),
    ).toEqual(refused);
    // At a keyboard the text passes the lesson checks: the source project's name is a private word.
    expect(
      cli.run(["edit", lesson, "Captions for MV Client A go in Thai."], AT_KEYBOARD).stderr,
    ).toBe(
      "This lesson still has a private word, so it can't go to Me.\n   Edit it again, or keep it in this project only.\n",
    );
    expect(cli.run(["edit", lesson, "x".repeat(601)], AT_KEYBOARD).stderr.split("\n")[0]).toBe(
      "This lesson is longer than 600 characters, so it can't go to Me.",
    );
    expect(readFact(context.database, lesson)?.text).toBe("Captions go in the viewer's language.");
    cli.ok(["edit", lesson, "Captions go in the language of the viewer."], AT_KEYBOARD);
    expect(readFact(context.database, lesson)?.text).toBe(
      "Captions go in the language of the viewer.",
    );
  });

  it("checks an edit against a project the lesson was kept from", () => {
    cli.ok(["project", "secret", "MV Client A"], AT_KEYBOARD_KEEP);
    expect(
      cli.run(["edit", lesson, "Captions for MV Client A go in Thai."], AT_KEYBOARD).stderr,
    ).toContain("This lesson still has a private word");
  });

  it("needs the keyboard to undo an edit of a lesson in Me", () => {
    const edited = cli.ok(["edit", lesson, "Captions go in the language of the viewer."], {
      ...AT_KEYBOARD,
    });
    const editOp = cli.opIn(edited);
    expect(cli.run(["undo", editOp], { cwd: folders.a })).toEqual({
      stdout: "",
      stderr: [
        "Undoing this puts a lesson in Me, so it needs you at the keyboard.",
        "   Nothing was changed.",
        `   Run this in a terminal: lomet undo ${editOp}`,
        "",
      ].join("\n"),
      exitCode: 1,
    });
    cli.ok(["undo", editOp], AT_KEYBOARD);
    expect(readFact(context.database, lesson)?.text).toBe("Captions go in the viewer's language.");
  });

  it("asks for the code to undo an edit of a lesson in Me, and a wrong one changes nothing", () => {
    const editOp = cli.opIn(cli.ok(["edit", lesson, "Captions match the viewer."], AT_KEYBOARD));
    const codePrompts: string[] = [];
    expect(
      cli.run(["undo", editOp], {
        ...AT_KEYBOARD,
        code: { kind: "typed", line: "AAAAA" },
        codePrompts,
      }),
    ).toEqual({
      stdout: "",
      stderr: [
        "lomet: that is not the code shown. Nothing was changed.",
        "Run the command again and type the new code it shows.",
        "",
      ].join("\n"),
      exitCode: 1,
    });
    // The lesson is shown as the undo leaves it, above the code.
    expect(codePrompts).toEqual([
      expect.stringMatching(
        `^Card ${lesson} after this \\(rule, current\\):\n   "Captions go in the viewer's language\\."\nType [A-Z2-9]{5} to undo change ${editOp}: $`,
      ),
    ]);
    expect(readFact(context.database, lesson)?.text).toBe("Captions match the viewer.");
    cli.ok(["undo", editOp], AT_KEYBOARD);
    expect(readFact(context.database, lesson)?.text).toBe("Captions go in the viewer's language.");
    expect(
      context.database.get("SELECT confirmed_by FROM ops WHERE undoes = ?", [editOp])?.confirmed_by,
    ).toBe("typed-code");
  });
});

describe("lomet undo without an id in a pipe", () => {
  it("passes over changes to cards out of reach: a review edit, another project's card", () => {
    // Two changes in reach are cards a pipe saved in the project: a pipe may
    // not undo one of a card in Me, nor one that raises trust (a resume),
    // which are tested apart.
    cli.ok(["remember", "A-PIPED one"], { cwd: folders.a });
    cli.ok(["remember", "A-PIPED two"], { cwd: folders.a });
    proposeFromA("Export a short preview first.");
    const waiting = pendingLessonIds(context.database)[0] ?? "";
    // An edit in lomet review is a user op on a lesson waiting: out of a pipe's reach.
    cli.run(["review"], { answers: ["e", "Export a short preview before the full cut.", ""] });
    const remembered = cli.ok(["remember", "B-NOTE logo stays uncropped"], { cwd: folders.b });
    const bNote = cli.idIn(remembered);
    const undoneBy = (opId: string): unknown =>
      context.database.get(
        "SELECT o.fact_id FROM ops u JOIN ops o ON o.id = u.undoes WHERE u.id = ?",
        [opId],
      )?.fact_id;

    for (const options of [{}, UNDER_CLAUDE_CODE]) {
      const piped = cli.run(["undo"], { cwd: folders.a, ...options });
      expect(piped.exitCode).toBe(0);
      const undoOp = context.database.get(
        "SELECT id FROM ops WHERE type = 'undo' ORDER BY rowid DESC",
      )?.id;
      expect([waiting, bNote]).not.toContain(undoneBy(String(undoOp)));
    }
    expect(readFact(context.database, waiting)?.text).toBe(
      "Export a short preview before the full cut.",
    );
    expect(readFact(context.database, bNote)?.status).toBe("current");
    // At a keyboard, the newest change of all: B's card, then the review edit.
    cli.ok(["undo"], { cwd: folders.a, ...AT_KEYBOARD });
    cli.ok(["undo"], { cwd: folders.a, ...AT_KEYBOARD });
    expect(readFact(context.database, waiting)?.text).toBe("Export a short preview first.");
  });
});

describe("lomet remember says where it saved", () => {
  it("in a project, in a secret project and in Me", () => {
    const saved = (cwd: string): string =>
      cli.ok(["remember", "Use 24 fps"], { cwd, ...AT_KEYBOARD }).split("\n")[1] ?? "";
    expect(saved(folders.a)).toBe("   Saved in MV Client A.");
    expect(saved(folders.s)).toBe("   Saved in Wedding B [secret]. It stays in this project.");
    expect(saved(folders.none)).toBe("   Saved in Me. The AI can see it in every project.");
    expect(cli.ok(["remember", "Use 25 fps"], { cwd: folders.s })).toMatch(
      new RegExp(`^project="Wedding B" secret=1 card=${ID}\\n$`, "u"),
    );
    expect(cli.ok(["remember", "Use 30 fps"], { cwd: folders.a })).toMatch(
      new RegExp(`^project="MV Client A" secret=0 card=${ID}\\n$`, "u"),
    );
  });

  it("saves nothing when LOMET_PROJECT names a secret project outside its folder", () => {
    const piped = cli.run(["remember", "x"], {
      cwd: folders.a,
      env: { LOMET_PROJECT: "Wedding B" },
    });
    expect(piped).toEqual({
      stdout: "",
      stderr: [
        'LOMET_PROJECT is set to "Wedding B", but there\'s no project with that name.',
        "   Nothing was saved, so the card did not go to Me by mistake.",
        "   Fix the name, or see your projects: lomet project list",
        "",
      ].join("\n"),
      exitCode: 1,
    });
    expect(
      cli
        .run(["remember", "x"], {
          cwd: folders.a,
          env: { LOMET_PROJECT: "Wedding B" },
          ...AT_KEYBOARD,
        })
        .stderr.split("\n")[0],
    ).toBe('LOMET_PROJECT is set to "Wedding B", a secret project, but this folder is outside it.');
    expect(
      cli.ok(["remember", "x"], { cwd: folders.s, env: { LOMET_PROJECT: "Wedding B" } }),
    ).toContain('project="Wedding B" secret=1');
  });
});

function proposeFromA(text: string): void {
  value(
    proposeLesson(context, {
      text,
      sourceIds: [ids.a],
      leftOut: [],
      kind: "rule",
      actor: "ai:claude-code",
      layer: { kind: "project", projectId: projectA },
    }),
  );
}

describe("lomet privacy", () => {
  it("shows each project, the lessons in Me and the cards sent, at a terminal", () => {
    proposeFromA("Captions go in the viewer's language.");
    const [lesson = ""] = pendingLessonIds(context.database);
    value(approveLesson(context, lesson));
    const written = context.database.writeTransaction(() => {
      recordFactUses(
        context.database,
        [ids.a],
        {
          client: "claude-code",
          channel: "mcp",
          layer: { kind: "project", projectId: projectA },
          tool: "recall",
        },
        "2026-12-06T01:41:00.000Z",
      );
      // A secret card recorded in another project: the page must warn.
      recordFactUses(
        context.database,
        [ids.s],
        {
          client: "claude-code",
          channel: "mcp",
          layer: { kind: "project", projectId: projectA },
          tool: "expand",
        },
        "2026-12-06T01:42:00.000Z",
      );
    });
    if (written.kind !== "ok") throw new Error("write failed");

    const page = cli.ok(["privacy"], { cwd: folders.a, ...AT_KEYBOARD });

    expect(page).toBe(
      [
        "What AI sees in each project",
        "   MV Client A: 2 cards from Me, 1 from this project",
        "   Reel Coffee Shop: 2 cards from Me, 1 from this project",
        "   Wedding B [secret]: 2 cards from Me, 1 from this project",
        "      Closed. Nothing from it goes to Me, and AI in other",
        "      projects can't see it.",
        "",
        `Current project: MV Client A  (from folder ${path.join("~", "work-a")})`,
        "",
        "Lessons in Me: 1, learned from 1 project",
        "   MV Client A: 1",
        "",
        // The lesson came over MCP, so it counts as added by AI.
        "Cards added by AI",
        "   Me: 1",
        "   MV Client A: 0",
        "   Cards an AI saves, and cards from a pipe or script, count as",
        "   added by AI. See them: lomet list --added-by-ai",
        "",
        "Lomet keeps everything on this computer. Cards sent to an AI reach",
        "   that AI's provider in the usual way.",
        "",
        "Recent cards sent to an AI",
        `   2026-12-06 01:42 UTC  card ${ids.s}`,
        "      from Wedding B [secret]  expand, claude-code",
        "      Warning: this card was sent in MV Client A, outside its project.",
        `   2026-12-06 01:41 UTC  card ${ids.a}`,
        "      from MV Client A  recall, claude-code",
        "",
        "Only cards sent by Lomet's hooks and MCP tools are listed. Not listed:",
        "   cards an AI reads in the markdown view or from lomet commands it",
        "   runs, and cards you deleted for good.",
        "",
      ].join("\n"),
    );
    expect(cli.ok(["privacy", "--quiet"], { cwd: folders.a, ...AT_KEYBOARD })).toBe(
      'project="MV Client A" source=folder me=2 project_cards=1 hidden=2 hidden_secret=1 added_by_ai=1 me_lessons=1 sent=2 secret_sent_outside=1 added_by_ai_me=1 added_by_ai_project=0 waiting=0\n',
    );
    // Without a person at the keyboard no key counts a secret project.
    expect(cli.ok(["privacy"], { cwd: folders.a })).toBe(
      'project="MV Client A" source=folder me=2 project_cards=1 hidden=1 added_by_ai=1 me_lessons=1 sent=2 added_by_ai_me=1 added_by_ai_project=0 waiting=0\n',
    );
  });

  it("shows the empty forms, and lists every send only with --all at a keyboard", () => {
    const empty = cardCli();
    try {
      expect(empty.ok(["privacy"], AT_KEYBOARD)).toBe(
        [
          "What AI sees in each project",
          "   No projects yet.",
          "   AI sees: no cards yet",
          "   To make your first project, go to your work folder and run: lomet project",
          "",
          "Cards added by AI",
          "   None yet.",
          "",
          "Lomet keeps everything on this computer. Cards sent to an AI reach",
          "   that AI's provider in the usual way.",
          "",
          "Recent cards sent to an AI",
          "   None yet.",
          "",
          "Only cards sent by Lomet's hooks and MCP tools are listed. Not listed:",
          "   cards an AI reads in the markdown view or from lomet commands it",
          "   runs, and cards you deleted for good.",
          "",
        ].join("\n"),
      );
      expect(empty.ok(["privacy", "--quiet"], AT_KEYBOARD)).toBe(
        "project=none source=unknown me=0 project_cards=0 hidden=0 hidden_secret=0 added_by_ai=0 me_lessons=0 sent=0 secret_sent_outside=0 added_by_ai_me=0 added_by_ai_project=0 waiting=0\n",
      );
    } finally {
      empty.close();
    }
    expect(cli.run(["privacy", "--all"], { cwd: folders.a }).stderr).toBe(
      "lomet privacy --all needs you at the keyboard. Nothing was shown.\n   Run it in a terminal.\n",
    );
    const sends = Array.from({ length: 12 }, () => ids.a);
    const written = context.database.writeTransaction(() => {
      recordFactUses(
        context.database,
        sends,
        { client: "claude-code", channel: "hook", layer: { kind: "project", projectId: projectA } },
        "2026-12-06T01:41:00.000Z",
      );
    });
    if (written.kind !== "ok") throw new Error("write failed");
    const page = cli.ok(["privacy"], { cwd: folders.none, ...AT_KEYBOARD });
    expect(page).toContain(
      "\n\nProject: not sure which project this is\nAI sees: 1 card from Me only\n   To pick one, open your work folder and run lomet now again,\n",
    );
    expect(page).toContain("      from MV Client A  hook, claude-code\n");
    // What the list cannot show comes last, after the line about more sends.
    expect(page).toContain(
      [
        "   2 more not shown. See them all: lomet privacy --all",
        "",
        "Only cards sent by Lomet's hooks and MCP tools are listed. Not listed:",
        "   cards an AI reads in the markdown view or from lomet commands it",
        "   runs, and cards you deleted for good.",
        "",
      ].join("\n"),
    );
    expect(page.endsWith("   runs, and cards you deleted for good.\n")).toBe(true);
    expect(page).toContain("Lessons in Me: none yet\n");
    expect(cli.ok(["privacy", "--all"], { cwd: folders.none, ...AT_KEYBOARD })).not.toContain(
      "more not shown",
    );
  });

  it("says in its help which sends it records and which it cannot", () => {
    const help = cli.ok(["privacy", "--help"]);
    expect(help).toContain(
      [
        "A card counts as sent when Lomet's hooks or MCP tools (brain_recall,",
        "brain_expand and the hook) gave it to an AI. Not counted: cards an AI",
        "reads in the markdown view or from lomet commands it runs, such as",
        "lomet list or lomet show. A permanent delete removes a card's send",
        "records with it.",
      ].join("\n"),
    );
  });
});
