// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The confirm code at the CLI (docs/memory-design.md section 10): an
// approval, a pin or unpin, an edit of a rule or of an approved card added
// by AI, `lomet review`'s first
// approval, `lomet list --all` and the delete plan of another project's card
// ask for a random code at the controlling terminal. A wrong code, no code,
// a pipe, a Claude Code session or a code on the command line change and
// show nothing. A confirmed change is marked in the op log.

import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFact } from "../../../src/memory/fact-row.js";
import { pinnedRules } from "../../../src/memory/hook-store.js";
import { edit } from "../../../src/memory/lifecycle.js";
import { ME_ONLY } from "../../../src/memory/visible.js";
import { confirmCodePrompt } from "../../../src/messages.js";
import { displayWidth } from "../../../src/output/width.js";
import { pendingLessonIds, proposeLesson } from "../../../src/memory/lessons.js";
import { createProject } from "../../../src/memory/projects.js";
import { remember, type WriteContext } from "../../../src/memory/remember.js";
import { typed, value } from "../memory/write-context.js";
import { cardCli, type CardCli } from "./card-cli.js";

let cli: CardCli;
let context: WriteContext;
let rule = "";
const folders = { a: "", s: "" };
const ids = { a: "", s: "" };
let projectA = "";

/** stdin and stdout are a terminal: a person at the keyboard, who types the code shown. */
const AT_KEYBOARD = { answers: [] } as const;
const WRONG = { answers: [], code: { kind: "typed", line: "AAAAA" } } as const;

const WRONG_CODE = (nothing: string): string =>
  lines(
    `lomet: that is not the code shown. Nothing was ${nothing}.`,
    "Run the command again and type the new code it shows.",
  );

function lines(...text: readonly string[]): string {
  return `${text.join("\n")}\n`;
}

/** A lesson waiting for Me, learned from project A's card. */
function waitingLesson(): string {
  value(
    proposeLesson(context, {
      text: "Cut to the beat on the first downbeat.",
      sourceIds: [ids.a],
      leftOut: [],
      kind: "rule",
      actor: "ai:claude-code",
      layer: { kind: "project", projectId: projectA },
    }),
  );
  const [lesson] = pendingLessonIds(context.database);
  if (lesson === undefined) throw new Error("no lesson proposed");
  return lesson;
}

/** The ops the CLI wrote of `type`, with their mark. */
function marks(type: string): readonly unknown[] {
  return context.database.all("SELECT confirmed_by FROM ops WHERE type = ? ORDER BY rowid", [type]);
}

beforeEach(() => {
  cli = cardCli();
  cli.ok(["list"]);
  context = cli.libraryContext();
  for (const key of ["a", "s"] as const) {
    folders[key] = path.join(cli.home, `work-${key}`);
    fs.mkdirSync(folders[key]);
  }
  projectA = value(
    createProject(context, {
      name: "MV Client A",
      secret: false,
      privateWords: [],
      folder: folders.a,
    }),
  ).id;
  const secret = value(
    createProject(context, {
      name: "Wedding B",
      secret: true,
      privateWords: [],
      folder: folders.s,
    }),
  ).id;
  ids.a = value(
    remember(context, typed("A-CARD captions are in Thai", { projectId: projectA })),
  ).factId;
  ids.s = value(
    remember(context, typed("SECRET-CARD the venue is the river house", { projectId: secret })),
  ).factId;
  // A rule waits for an approval, whoever saves it.
  rule = cli.idIn(cli.ok(["remember", "--kind", "rule", "Never push to main"], AT_KEYBOARD));
});

afterEach(() => {
  cli.close();
});

describe("lomet approve", () => {
  it("asks once for the code shown below the card, approves, and marks the op", () => {
    const codePrompts: string[] = [];
    const output = cli.run(["approve", rule], { ...AT_KEYBOARD, codePrompts });

    expect(output.exitCode).toBe(0);
    expect(codePrompts).toEqual([
      expect.stringMatching(
        new RegExp(
          `^Card ${rule} \\(rule, pending\\):\n   "Never push to main"\nType [A-Z2-9]{5} to approve card ${rule}: $`,
          "u",
        ),
      ),
    ]);
    expect(readFact(context.database, rule)?.status).toBe("current");
    expect(marks("approve")).toEqual([{ confirmed_by: "typed-code" }]);
  });

  it("shows all of a long card's text above the code", () => {
    const tail = "and the last words are here";
    const long = `${"Cut on the beat. ".repeat(40)}${tail}`;
    const id = cli.idIn(cli.ok(["remember", "--kind", "rule", long], AT_KEYBOARD));
    const codePrompts: string[] = [];
    cli.ok(["approve", id], { ...AT_KEYBOARD, codePrompts });

    const [prompt = ""] = codePrompts;
    expect(prompt.split("\n").length).toBeGreaterThan(7);
    // Joined back across the wrapped lines, the text ends right above the code.
    expect(prompt.replace(/\s+/gu, " ")).toMatch(
      new RegExp(`${tail}" Type [A-Z2-9]{5} to approve card ${id}: $`, "u"),
    );
    expect(prompt).not.toContain("cut here");
  });

  it("refuses a wrong code, and approves nothing", () => {
    const codePrompts: string[] = [];
    expect(cli.run(["approve", rule], { ...WRONG, codePrompts })).toEqual({
      stdout: "",
      stderr: WRONG_CODE("approved"),
      exitCode: 1,
    });
    expect(codePrompts).toHaveLength(1);
    expect(readFact(context.database, rule)?.status).toBe("pending");
    expect(marks("approve")).toEqual([]);
  });

  it("refuses when no code is typed", () => {
    expect(
      cli.run(["approve", rule], { answers: [], code: { kind: "typed", line: undefined } }),
    ).toEqual({
      stdout: "",
      stderr: lines(
        "lomet: no code was typed. Nothing was approved.",
        "Run the command again in a terminal and type the code it shows.",
      ),
      exitCode: 1,
    });
    expect(readFact(context.database, rule)?.status).toBe("pending");
  });

  it("refuses a code given on the command line, before any prompt", () => {
    const codePrompts: string[] = [];
    const output = cli.run(["approve", rule, "K7QMX"], { ...AT_KEYBOARD, codePrompts });
    expect(output.exitCode).toBe(2);
    expect(output.stderr).toContain("K7QMX");
    expect(codePrompts).toEqual([]);
    expect(readFact(context.database, rule)?.status).toBe("pending");
  });

  it.each([
    ["in a pipe", {}],
    ["with stdin piped into a terminal run", { answers: [], stdinTTY: false }],
    ["inside Claude Code", { answers: [], env: { CLAUDECODE: "1" } }],
    ["in a Claude Code subprocess", { answers: [], env: { CLAUDE_CODE_CHILD_SESSION: "1" } }],
  ] as const)("refuses %s without showing a code", (_, options) => {
    const codePrompts: string[] = [];
    const output = cli.run(["approve", rule], { ...options, codePrompts });
    expect(output.exitCode).toBe(1);
    expect(output.stderr).toContain("Approving needs you at the keyboard. Nothing was approved.");
    expect(codePrompts).toEqual([]);
    expect(readFact(context.database, rule)?.status).toBe("pending");
  });

  it("says a card is not there before asking for a code", () => {
    const codePrompts: string[] = [];
    expect(
      cli.run(["approve", "01J0000000000000000000000Z"], { ...AT_KEYBOARD, codePrompts }).exitCode,
    ).toBe(1);
    expect(codePrompts).toEqual([]);
  });

  it("approves nothing when the card changed between the prompt and the code", () => {
    const codePrompts: string[] = [];
    const output = cli.run(["approve", rule], {
      ...AT_KEYBOARD,
      codePrompts,
      whileCodePrompted: () => value(edit(context, { factId: rule, text: "Push to main" })),
    });

    expect(codePrompts[0]).toContain('"Never push to main"');
    expect(output).toEqual({
      stdout: "",
      stderr: lines(
        `lomet: card ${rule} changed after it was shown. Nothing was approved.`,
        `Read it again with \`lomet show ${rule}\`, then run the command again.`,
      ),
      exitCode: 1,
    });
    expect(readFact(context.database, rule)).toMatchObject({
      text: "Push to main",
      status: "pending",
    });
    expect(marks("approve")).toEqual([]);
  });

  it("approves nothing in a lesson that changed between the prompt and the code", () => {
    const lesson = waitingLesson();
    const output = cli.run(["approve", lesson], {
      ...AT_KEYBOARD,
      whileCodePrompted: () =>
        value(edit(context, { factId: lesson, text: "Cut to the beat on the downbeat." })),
    });
    expect(output.stderr).toBe(
      lines(
        `lomet: card ${lesson} changed after it was shown. Nothing was approved.`,
        `Read it again with \`lomet show ${lesson}\`, then run the command again.`,
      ),
    );
    expect(readFact(context.database, lesson)?.status).toBe("pending");
  });
});

describe("the card above the code", () => {
  const card = {
    id: "01J0000000000000000000000A",
    moment: "now",
    kind: "fact",
    status: "pending",
    pinned: false,
  } as const;

  it("strips control and invisible characters from the card text", () => {
    const prompt = confirmCodePrompt(
      { kind: "approve", id: card.id, card: { ...card, text: "Use\u001b[31m pnpm‮ here" } },
      "KX7QM",
    );
    expect(prompt).toBe(
      [
        `Card ${card.id} (fact, pending):`,
        '   "Use pnpm here"',
        `Type KX7QM to approve card ${card.id}: `,
      ].join("\n"),
    );
  });

  it("wraps wide characters by the columns they take, within 80", () => {
    const text = Array.from({ length: 40 }, () => "漢字").join(" ");
    const lines = confirmCodePrompt(
      { kind: "approve", id: card.id, card: { ...card, text } },
      "KX7QM",
    ).split("\n");
    const cardLines = lines.slice(1, -1);
    expect(cardLines.length).toBeGreaterThan(2);
    expect(cardLines.every((line) => displayWidth(line) <= 80)).toBe(true);
  });

  // 150 distinct words: about 12 lines at 80 columns, so a cut would show.
  const longText = Array.from({ length: 150 }, (_, index) => `w${String(index)}`).join(" ");

  /** The card text lines of a prompt (between the head and the code line), joined again. */
  function shownText(prompt: readonly string[]): string {
    return prompt
      .slice(1, -1)
      .map((line) => line.trim())
      .join(" ");
  }

  it.each(["approve", "ask-yes", "edit"] as const)(
    "shows the whole text of a long card for %s, with no cut",
    (kind) => {
      const prompt = confirmCodePrompt(
        { kind, id: card.id, card: { ...card, text: longText } },
        "KX7QM",
      ).split("\n");
      expect(prompt.length).toBeGreaterThan(7);
      expect(shownText(prompt)).toBe(`"${longText}"`);
    },
  );

  it("shows the whole text of each card an undo leaves, with no pointer to lomet show", () => {
    const prompt = confirmCodePrompt(
      {
        kind: "undo",
        opId: "01J0000000000000000000000B",
        cards: [{ ...card, moment: "after", status: "current", text: longText }],
      },
      "KX7QM",
    ).split("\n");
    expect(prompt[0]).toBe(`Card ${card.id} after this (fact, current):`);
    expect(shownText(prompt)).toBe(`"${longText}"`);
    expect(prompt.join("\n")).not.toContain("lomet show");
  });

  it.each(["pin", "unpin"] as const)(
    "cuts a long text after four lines for %s, which keeps the text, and points to lomet show",
    (kind) => {
      const prompt = confirmCodePrompt(
        { kind, id: card.id, card: { ...card, status: "current", text: "word ".repeat(200) } },
        "KX7QM",
      ).split("\n");
      expect(prompt).toHaveLength(7);
      expect(prompt[4]).toMatch(/^ {3}word .*\.\.\.$/u);
      expect(prompt[5]).toBe(`   The text is cut here. To read all of it: lomet show ${card.id}`);
    },
  );

  it("cuts a last line of wide characters by the columns they take, within 80", () => {
    // Each word is wider than a line, so each takes a line of its own.
    const text = Array.from({ length: 5 }, () => "漢".repeat(50)).join(" ");
    const prompt = confirmCodePrompt(
      { kind: "pin", id: card.id, card: { ...card, status: "current", text } },
      "KX7QM",
    ).split("\n");
    expect(prompt[4]).toBe(`   ${"漢".repeat(37)}...`);
  });
});

describe("lomet pin and unpin", () => {
  it("ask for the code each run, and mark the ops", () => {
    cli.ok(["approve", rule], AT_KEYBOARD);
    const codePrompts: string[] = [];
    cli.ok(["pin", rule], { ...AT_KEYBOARD, codePrompts });
    cli.ok(["unpin", rule], { ...AT_KEYBOARD, codePrompts });
    expect(codePrompts).toEqual([
      expect.stringMatching(
        new RegExp(
          `^Card ${rule} \\(rule, current\\):\n   "Never push to main"\nType [A-Z2-9]{5} to pin card ${rule}: $`,
          "u",
        ),
      ),
      expect.stringMatching(
        new RegExp(
          `^Card ${rule} \\(rule, current, pinned\\):\n   "Never push to main"\nType [A-Z2-9]{5} to unpin card ${rule}: $`,
          "u",
        ),
      ),
    ]);
    expect(marks("pin")).toEqual([{ confirmed_by: "typed-code" }]);
    expect(marks("unpin")).toEqual([{ confirmed_by: "typed-code" }]);
  });

  it("leave the card as it was after a wrong code", () => {
    expect(cli.run(["pin", ids.a], { ...WRONG, cwd: folders.a })).toEqual({
      stdout: "",
      stderr: WRONG_CODE("changed"),
      exitCode: 1,
    });
    expect(readFact(context.database, ids.a)?.pinned).toBe(false);
  });

  it("pin nothing when the card changed between the prompt and the code", () => {
    const output = cli.run(["pin", ids.a], {
      ...AT_KEYBOARD,
      cwd: folders.a,
      whileCodePrompted: () =>
        value(edit(context, { factId: ids.a, text: "A-CARD always run setup.sh" })),
    });
    expect(output).toEqual({
      stdout: "",
      stderr: lines(
        `lomet: card ${ids.a} changed after it was shown. Nothing was changed.`,
        `Read it again with \`lomet show ${ids.a}\`, then run the command again.`,
      ),
      exitCode: 1,
    });
    expect(readFact(context.database, ids.a)?.pinned).toBe(false);
  });
});

describe("lomet edit", () => {
  it("asks for the code to make a card a rule, and not for a plain edit", () => {
    const codePrompts: string[] = [];
    cli.ok(["edit", ids.a, "A-CARD captions are in Thai and English"], {
      ...AT_KEYBOARD,
      cwd: folders.a,
      codePrompts,
    });
    expect(codePrompts).toEqual([]);
    expect(cli.run(["edit", ids.a, "--kind", "rule"], { ...WRONG, cwd: folders.a })).toEqual({
      stdout: "",
      stderr: WRONG_CODE("changed"),
      exitCode: 1,
    });
    expect(readFact(context.database, ids.a)?.kind).toBe("fact");
    cli.ok(["edit", ids.a, "--kind", "rule"], { ...AT_KEYBOARD, cwd: folders.a, codePrompts });
    expect(codePrompts).toHaveLength(1);
    expect(readFact(context.database, ids.a)?.kind).toBe("rule");
  });

  it("confirms a card a pipe saved when it is made a rule with the code, so session start sends it pinned", () => {
    const piped = cli.idIn(cli.ok(["remember", "Releases go out on Fridays"]));
    expect(readFact(context.database, piped)?.label).toBe("unconfirmed");
    cli.ok(["edit", piped, "--kind", "rule"], AT_KEYBOARD);
    cli.ok(["pin", piped], AT_KEYBOARD);
    expect(pinnedRules(context.database, ME_ONLY).map((pinned) => pinned.id)).toEqual([piped]);
  });

  it("shows a rule as the edit leaves it, and changes nothing if it changed meanwhile", () => {
    const codePrompts: string[] = [];
    const output = cli.run(["edit", rule, "Never force-push to main"], {
      ...AT_KEYBOARD,
      codePrompts,
      whileCodePrompted: () => value(edit(context, { factId: rule, kind: "preference" })),
    });
    expect(codePrompts).toEqual([
      expect.stringMatching(
        new RegExp(
          `^Card ${rule} after this \\(rule, pending\\):\n   "Never force-push to main"\nType [A-Z2-9]{5} to change card ${rule}: $`,
          "u",
        ),
      ),
    ]);
    expect(output.exitCode).toBe(1);
    expect(output.stderr).toContain(
      `card ${rule} changed after it was shown. Nothing was changed.`,
    );
    expect(readFact(context.database, rule)).toMatchObject({
      text: "Never push to main",
      kind: "preference",
    });
  });
});

describe("lomet edit of an approved card added by AI", () => {
  const SAVED = "A-PIPE captions are in Thai";
  const EDITED = "A-PIPE captions are in English";

  /** A card a pipe saved in `cwd`, then approved by a person with the code. */
  function approvedPipeCard(cwd: string): string {
    const id = cli.idIn(cli.ok(["remember", SAVED], { cwd }));
    cli.ok(["approve", id], { ...AT_KEYBOARD, cwd });
    expect(readFact(context.database, id)).toMatchObject({ status: "current", label: null });
    return id;
  }

  it("sends it back to pending from a pipe, where lomet ask and lomet changes show it", () => {
    const id = approvedPipeCard(folders.a);
    cli.ok(["edit", id, EDITED], { cwd: folders.a });
    expect(readFact(context.database, id)).toMatchObject({ text: EDITED, status: "pending" });
    expect(cli.ok(["show", id], { cwd: folders.a })).toContain(
      "  Source:      Added by AI. It came from a pipe or script.\n",
    );
    const ask = cli.ok(["ask"], { ...AT_KEYBOARD, cwd: folders.a });
    expect(ask).toContain(EDITED);
    expect(ask).toContain("Added by AI. It came from a pipe or script.");
    expect(cli.ok(["changes"], { cwd: folders.a })).toContain(
      `  Card ${id}, now waiting for your approval: ${EDITED}\n`,
    );
  });

  it("sends it back to pending from a Claude Code session too", () => {
    const id = approvedPipeCard(folders.a);
    cli.ok(["edit", id, EDITED], { answers: [], env: { CLAUDECODE: "1" }, cwd: folders.a });
    expect(readFact(context.database, id)?.status).toBe("pending");
  });

  it.each([
    ["a project", (): string => folders.a],
    ["Me", (): string => cli.home],
  ])(
    "in %s, asks a person at the keyboard for the code and keeps the card current",
    (_, folder) => {
      const id = approvedPipeCard(folder());
      const codePrompts: string[] = [];
      cli.ok(["edit", id, EDITED], { ...AT_KEYBOARD, cwd: folder(), codePrompts });
      expect(codePrompts).toEqual([
        expect.stringMatching(
          new RegExp(
            `^Card ${id} after this \\(fact, current\\):\n   "${EDITED}"\nType [A-Z2-9]{5} to change card ${id}: $`,
            "u",
          ),
        ),
      ]);
      expect(readFact(context.database, id)).toMatchObject({
        text: EDITED,
        status: "current",
        label: null,
      });
      expect(marks("edit")).toEqual([{ confirmed_by: "typed-code" }]);
    },
  );

  it("changes nothing when the code typed is wrong", () => {
    const id = approvedPipeCard(folders.a);
    const before = readFact(context.database, id);
    expect(cli.run(["edit", id, EDITED], { ...WRONG, cwd: folders.a })).toEqual({
      stdout: "",
      stderr: WRONG_CODE("changed"),
      exitCode: 1,
    });
    expect(readFact(context.database, id)).toEqual(before);
    expect(marks("edit")).toEqual([]);
  });

  it("leaves a card the user typed as before: no code at the keyboard, refused from a pipe", () => {
    const codePrompts: string[] = [];
    cli.ok(["edit", ids.a, "A-CARD captions are in Thai and English"], {
      ...AT_KEYBOARD,
      cwd: folders.a,
      codePrompts,
    });
    expect(codePrompts).toEqual([]);
    expect(readFact(context.database, ids.a)?.status).toBe("current");
    expect(cli.run(["edit", ids.a, "A-CARD captions are in English"], { cwd: folders.a })).toEqual({
      stdout: "",
      stderr: `refused=needs-keyboard command=edit card=${ids.a} added-by=user\n`,
      exitCode: 1,
    });
  });
});

describe("lomet list --all", () => {
  it("shows a secret project's cards only after the code", () => {
    const wrong = cli.run(["list", "--all"], WRONG);
    expect(wrong).toEqual({ stdout: "", stderr: WRONG_CODE("shown"), exitCode: 1 });
    const codePrompts: string[] = [];
    const shown = cli.ok(["list", "--all"], { ...AT_KEYBOARD, codePrompts });
    expect(shown).toContain("SECRET-CARD the venue is the river house");
    expect(codePrompts).toEqual([
      expect.stringMatching(/^Type [A-Z2-9]{5} to list the cards of every project: $/u),
    ]);
  });

  it("asks nothing for the list of Me and this project", () => {
    const codePrompts: string[] = [];
    cli.ok(["list"], { ...AT_KEYBOARD, codePrompts });
    expect(codePrompts).toEqual([]);
  });
});

describe("lomet delete of another project's card", () => {
  it("shows the plan, with the card's text, only after the code", () => {
    const wrong = cli.run(["delete", ids.s], WRONG);
    expect(wrong).toEqual({ stdout: "", stderr: WRONG_CODE("shown"), exitCode: 1 });
    expect(context.database.all("SELECT fact_id FROM delete_codes")).toEqual([]);
    const codePrompts: string[] = [];
    cli.run(["delete", ids.s], { ...AT_KEYBOARD, codePrompts });
    expect(codePrompts).toEqual([
      expect.stringMatching(
        new RegExp(`^Type [A-Z2-9]{5} to show card ${ids.s} from another project: $`, "u"),
      ),
    ]);
  });
});

describe("lomet review", () => {
  function propose(text: string): void {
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

  it("asks for the code once, at the first approval, for every lesson of the run", () => {
    propose("Export a short preview first.");
    propose("Captions go in the viewer's language.");
    const codePrompts: string[] = [];
    const output = cli.run(["review"], { answers: ["a", "a", ""], codePrompts });

    expect(output.exitCode).toBe(0);
    expect(codePrompts).toEqual([
      expect.stringMatching(/^Type [A-Z2-9]{5} to approve lessons for Me: $/u),
    ]);
    expect(pendingLessonIds(context.database)).toEqual([]);
    expect(marks("approve")).toEqual([
      { confirmed_by: "typed-code" },
      { confirmed_by: "typed-code" },
    ]);
  });

  it("asks nothing when no lesson is approved", () => {
    propose("Export a short preview first.");
    const codePrompts: string[] = [];
    cli.run(["review"], { answers: ["s", ""], codePrompts });
    expect(codePrompts).toEqual([]);
  });

  it("stops after a wrong code with nothing approved, and keeps a decision made before it", () => {
    propose("Export a short preview first.");
    propose("Captions go in the viewer's language.");
    const [first = "", second = ""] = pendingLessonIds(context.database);
    const output = cli.run(["review"], { ...WRONG, answers: ["d", "a", "a"] });

    expect(output.exitCode).toBe(1);
    expect(output.stderr).toBe(WRONG_CODE("approved"));
    expect(readFact(context.database, first)?.status).toBe("rejected");
    expect(readFact(context.database, second)?.status).toBe("pending");
    expect(marks("approve")).toEqual([]);
  });
});

describe("the markdown view's log", () => {
  it("says a change was confirmed with a typed code", () => {
    cli.ok(["approve", rule], AT_KEYBOARD);
    const log = fs.readFileSync(path.join(cli.dataDir, "export/lomet-wiki/log.md"), "utf8");
    expect(log).toMatch(/Approved by you \(code typed\): \[see card\]/u);
    expect(log).toMatch(/Saved by you: \[see card\]/u);
  });
});
