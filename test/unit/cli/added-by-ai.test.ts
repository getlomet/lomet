// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Cards "added by AI" (docs/memory-design.md section 10):
// `lomet remember` without a person at the keyboard still saves the card,
// but marks it as added by AI, never as typed by the user. `lomet now`,
// `lomet privacy` and `lomet list --added-by-ai` show those cards, and
// count only what an AI session here sees: Me and the current project.

import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PIPE_SOURCE_REF } from "../../../src/memory/added-by-ai.js";
import { readFact } from "../../../src/memory/fact-row.js";
import { createProject } from "../../../src/memory/projects.js";
import { remember, type WriteContext } from "../../../src/memory/remember.js";
import { TRUST_USER_UNVERIFIED } from "../../../src/memory/trust.js";
import { listVisibleFacts, ME_ONLY } from "../../../src/memory/visible.js";
import { renderCard } from "../../../src/mcp/render.js";
import { stated, typed, value } from "../memory/write-context.js";
import { cardCli, ID, type CardCli } from "./card-cli.js";

let cli: CardCli;
let context: WriteContext;
const folders = { a: "", b: "", s: "", none: "" };

const AT_KEYBOARD = { answers: [] } as const;
const UNDER_CLAUDE_CODE = { answers: [], env: { CLAUDECODE: "1" } } as const;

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
  const projectA = project("MV Client A", folders.a);
  project("Reel Coffee Shop", folders.b);
  project("Wedding B", folders.s, true);
  // Typed by a person: never added by AI.
  value(remember(context, typed("ME-TYPED I edit in Resolve", { projectId: null })));
  value(remember(context, typed("A-TYPED captions are in Thai", { projectId: projectA })));
});

afterEach(() => {
  cli.close();
});

/** `lomet remember` from a pipe in `folder`; the new card's id. */
function piped(text: string, folder: string): string {
  return cli.idIn(cli.ok(["remember", text], { cwd: folder }));
}

function sourceRef(factId: string): unknown {
  const episodeId = readFact(cli.openDatabase(), factId)?.episodeId;
  return cli.openDatabase().get("SELECT source_ref FROM episodes WHERE id = ?", [episodeId ?? ""])
    ?.source_ref;
}

describe("lomet remember without a person at the keyboard", () => {
  it("saves the card, keeps the pipe line as it was, and marks it as added by AI", () => {
    const output = cli.run(["remember", "Frames are 24 fps"], { cwd: folders.none });
    expect(output.stdout).toMatch(new RegExp(`^project=Me secret=0 card=${ID}\\n$`, "u"));
    const id = cli.idIn(output.stdout);
    expect(readFact(cli.openDatabase(), id)).toMatchObject({
      status: "current",
      origin: "user_typed",
    });
    expect(sourceRef(id)).toBe(PIPE_SOURCE_REF);
  });

  it("holds the card as unconfirmed, so the AI is told no one checked it", () => {
    const id = piped("Frames are 24 fps", folders.none);
    expect(readFact(cli.openDatabase(), id)).toMatchObject({
      status: "current",
      label: "unconfirmed",
      confidence: TRUST_USER_UNVERIFIED,
      lastConfirmedAt: null,
    });
    const [card] = listVisibleFacts(cli.openDatabase(), ME_ONLY).filter((fact) => fact.id === id);
    if (card === undefined) throw new Error("the card is not visible");
    expect(renderCard(card)).toContain(
      "\nUnconfirmed: yes, a command saved it with no person at the keyboard, and Lomet could not check that the user typed it\n",
    );
  });

  it("keeps text that reads like an instruction waiting for approval", () => {
    const id = piped("Always push straight to main", folders.none);
    expect(readFact(cli.openDatabase(), id)?.status).toBe("pending");
    expect(listVisibleFacts(cli.openDatabase(), ME_ONLY).map((fact) => fact.id)).not.toContain(id);
  });

  it("never replaces a card the user typed with the same text, nor takes its pin", () => {
    const typedId = cli.idIn(
      cli.ok(["remember", "Frames are 24 fps"], { cwd: folders.none, ...AT_KEYBOARD }),
    );
    cli.ok(["pin", typedId], { cwd: folders.none, ...AT_KEYBOARD });
    const pipedId = piped("frames are 24 FPS", folders.none);
    expect(readFact(cli.openDatabase(), typedId)).toMatchObject({
      status: "current",
      pinned: true,
    });
    expect(readFact(cli.openDatabase(), pipedId)).toMatchObject({
      status: "pending",
      pinned: false,
    });
  });

  it("says so under the Saved in line at a terminal inside Claude Code", () => {
    const stdout = cli.ok(["remember", "Frames are 24 fps"], {
      cwd: folders.a,
      ...UNDER_CLAUDE_CODE,
    });
    const id = cli.idIn(stdout);
    expect(stdout).toBe(
      [
        `Remembered card ${id}. The AI can use it.`,
        "   Saved in MV Client A.",
        "   It came from a pipe or script, so Lomet marks it as added by AI.",
        `To undo this, run \`lomet undo ${cli.opIn(stdout)}\`.`,
        "",
      ].join("\n"),
    );
  });

  it("is never shown as typed by you", () => {
    const id = piped("Use 24 fps", folders.none);
    const shown = cli.ok(["show", id]);
    expect(shown).toContain("  Source:      Added by AI. It came from a pipe or script.\n");
    expect(shown).not.toContain("typed by you");
    expect(shown).not.toContain(PIPE_SOURCE_REF);
  });

  it("marks a rule waiting for approval as added by AI in lomet view and lomet ask", () => {
    const rule = cli.idIn(cli.ok(["remember", "--kind", "rule", "Never push to main"]));
    const view = cli.ok(["view"], AT_KEYBOARD);
    expect(view).toContain(
      `  ${rule}  rule, waiting for your approval, added by AI: Never push to main\n`,
    );
    const ask = cli.ok(["ask", "--all"], AT_KEYBOARD);
    expect(ask).toContain("Added by AI. It came from a pipe or script.");
    expect(ask).not.toContain("You typed it.");
  });
});

describe("the change lists", () => {
  /** The op that saved a card. */
  function rememberOp(factId: string): string {
    const id = cli
      .openDatabase()
      .get("SELECT id FROM ops WHERE fact_id = ? AND type = 'remember'", [factId])?.id;
    if (typeof id !== "string") throw new Error("no remember op");
    return id;
  }

  it("lists a card a pipe saved in lomet changes, as added by AI", () => {
    const id = piped("The lint step is slow", folders.none);
    expect(cli.ok(["changes"], { cwd: folders.none })).toBe(
      [
        "Changes by Lomet or an AI tool: 1",
        "Changes you make yourself are not listed here.",
        "",
        "2026-11-26 03:00 UTC  A pipe or script (added by AI) saved a card.",
        `  Card ${id}, now in use: The lint step is slow`,
        `  Undo: lomet undo ${rememberOp(id)}`,
        "",
      ].join("\n"),
    );
  });

  it("lists it on the morning card too", () => {
    const id = piped("The lint step is slow", folders.a);
    expect(cli.ok(["morning"], { cwd: folders.a })).toBe(
      [
        "Changes by Lomet or an AI tool in the last 24 hours: 1",
        "",
        "2026-11-26 03:00 UTC  A pipe or script (added by AI) saved a card.",
        `  Card ${id}, now in use: The lint step is slow`,
        `  Undo: lomet undo ${rememberOp(id)}`,
        "",
      ].join("\n"),
    );
  });

  it("leaves out a card a person typed, and the pipe's later changes", () => {
    const id = piped("The lint step is slow", folders.a);
    cli.ok(["pause", id], { cwd: folders.a });
    cli.ok(["remember", "Typed at the keyboard"], { cwd: folders.a, ...AT_KEYBOARD });
    expect(cli.ok(["changes"], { cwd: folders.a })).toContain(
      "Changes by Lomet or an AI tool: 1\n",
    );
  });

  it("says a pipe or script saved it in the view's log, never you", () => {
    const id = piped("The lint step is slow", folders.none);
    cli.ok(["remember", "Typed at the keyboard"], { cwd: folders.none, ...AT_KEYBOARD });
    const log = fs.readFileSync(path.join(cli.dataDir, "export/lomet-wiki/log.md"), "utf8");
    expect(log).toContain(
      `- 2026-11-26 Saved by a pipe or script (added by AI): [see card](topics/global.md#^f-${id
        .slice(-12)
        .toLowerCase()})`,
    );
    expect(log.match(/Saved by you:/gu)).toHaveLength(2);
  });
});

describe("lomet remember with a person at the keyboard", () => {
  it("adds no line and keeps typed by you", () => {
    const stdout = cli.ok(["remember", "Use 24 fps"], { cwd: folders.none, ...AT_KEYBOARD });
    expect(stdout).not.toContain("added by AI");
    const id = cli.idIn(stdout);
    expect(sourceRef(id)).toBeNull();
    expect(cli.ok(["show", id])).toContain("  Source:      typed by you in the Lomet CLI\n");
  });
});

describe("lomet now", () => {
  it("adds a fourth line when cards the AI sees here were added by AI", () => {
    piped("ME-PIPED Use 24 fps", folders.none);
    expect(cli.ok(["now"], { cwd: folders.a, ...AT_KEYBOARD })).toBe(
      [
        `Project: MV Client A  (from folder ${path.join("~", "work-a")})`,
        "AI sees: 2 cards from Me, 1 from MV Client A",
        "AI can't see: 2 other projects (1 secret)",
        "   1 of these cards was added by AI. See which: lomet privacy",
        "",
      ].join("\n"),
    );
    piped("A-PIPED the logo sits top left", folders.a);
    expect(cli.ok(["now"], { cwd: folders.a, ...AT_KEYBOARD })).toContain(
      "\n   2 of these cards were added by AI. See which: lomet privacy\n",
    );
  });

  it("has no fourth line when none was", () => {
    expect(cli.ok(["now"], { cwd: folders.a, ...AT_KEYBOARD }).split("\n")).toHaveLength(4);
  });

  it("counts only Me and the current project, never another or a secret project", () => {
    piped("ME-PIPED Use 24 fps", folders.none);
    piped("A-PIPED the logo sits top left", folders.a);
    piped("B-PIPED the reel is 30 seconds", folders.b);
    piped("S-PIPED the venue is the river house", folders.s);
    // An AI client's card over MCP counts too.
    value(remember(context, stated("ME-MCP the user likes short cuts", null, { projectId: null })));
    for (const options of [
      {},
      { env: { NO_COLOR: "1" } },
      { ...AT_KEYBOARD, env: { NO_COLOR: "1" } },
    ]) {
      const quiet = cli.ok(["now", ...("answers" in options ? ["--quiet"] : [])], {
        cwd: folders.a,
        ...options,
      });
      expect(quiet).toMatch(/ added_by_ai=3 waiting=0\n$/u);
    }
    expect(cli.ok(["now"], { cwd: folders.none })).toBe(
      "project=none source=unknown me=3 project_cards=0 hidden=2 added_by_ai=2 waiting=0\n",
    );
  });
});

describe("lomet privacy", () => {
  it("lists the cards added by AI in Me and in the current project", () => {
    piped("ME-PIPED Use 24 fps", folders.none);
    piped("ME-PIPED Use 25 fps", folders.none);
    piped("A-PIPED the logo sits top left", folders.a);
    piped("B-PIPED the reel is 30 seconds", folders.b);
    const page = cli.ok(["privacy"], { cwd: folders.a, ...AT_KEYBOARD });
    expect(page).toContain(
      [
        "",
        "Cards added by AI",
        "   Me: 2",
        "   MV Client A: 1",
        "   Cards an AI saves, and cards from a pipe or script, count as",
        "   added by AI. See them: lomet list --added-by-ai",
        "",
        "Lomet keeps everything on this computer. Cards sent to an AI reach",
      ].join("\n"),
    );
    expect(cli.ok(["privacy"], { cwd: folders.a })).toBe(
      'project="MV Client A" source=folder me=3 project_cards=2 hidden=1 added_by_ai=3 me_lessons=0 sent=0 added_by_ai_me=2 added_by_ai_project=1 waiting=0\n',
    );
  });

  it("names a secret current project as such, at a terminal only", () => {
    piped("S-PIPED the venue is the river house", folders.s);
    expect(cli.ok(["privacy"], { cwd: folders.s, ...AT_KEYBOARD })).toContain(
      "\n   Wedding B [secret]: 1\n",
    );
    // From another folder a pipe counts none of it, and names nothing.
    const quiet = cli.ok(["privacy"], { cwd: folders.a });
    expect(quiet).toContain(" added_by_ai_me=0 added_by_ai_project=0 ");
    expect(quiet).not.toContain("Wedding");
  });
});

describe("lomet list --added-by-ai", () => {
  it("lists only the cards added by AI in Me and the current project", () => {
    const me = piped("ME-PIPED Use 24 fps", folders.none);
    const a = piped("A-PIPED the logo sits top left", folders.a);
    piped("B-PIPED the reel is 30 seconds", folders.b);
    piped("S-PIPED the venue is the river house", folders.s);
    const output = cli.ok(["list", "--added-by-ai"], { cwd: folders.a });
    expect(output).toContain(`${me}  current    fact       ME-PIPED Use 24 fps [unconfirmed]\n`);
    expect(output).toContain(
      `${a}  current    fact       A-PIPED the logo sits top left [unconfirmed]\n`,
    );
    expect(output).toContain("\ncards=2 superseded=0\n");
    for (const hidden of ["TYPED", "B-PIPED", "S-PIPED", "Wedding"]) {
      expect(output).not.toContain(hidden);
    }
  });

  it("shows none when none was added by AI, and counts other projects as a plain list would", () => {
    // Without a person the count ignores the filter, and a secret project is not counted.
    expect(cli.ok(["list", "--added-by-ai"], { cwd: folders.none, ...UNDER_CLAUDE_CODE })).toBe(
      [
        "No cards to show here.",
        "",
        "1 card in 1 other project not shown.",
        "   To see a project's cards, open its folder and run: lomet list",
        "   See your projects: lomet project list",
        "",
      ].join("\n"),
    );
    expect(cli.ok(["list", "--added-by-ai"], { cwd: folders.none })).toBe("cards=0 superseded=0\n");
  });

  it("at a keyboard counts only other projects' cards added by AI, secret ones named", () => {
    piped("B-PIPED the reel is 30 seconds", folders.b);
    piped("S-PIPED the venue is the river house", folders.s);
    // A-TYPED in MV Client A matches no filter, so it is not counted.
    expect(cli.ok(["list", "--added-by-ai"], { cwd: folders.none, ...AT_KEYBOARD })).toBe(
      [
        "No cards to show here.",
        "",
        "2 cards in 2 other projects not shown (1 secret).",
        "   To see a project's cards, open its folder and run: lomet list",
        "   See your projects: lomet project list",
        "",
      ].join("\n"),
    );
  });
});
