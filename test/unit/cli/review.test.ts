// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet review` through runCli with an injected terminal
// (docs/memory-design.md section 10). The
// keys a, e, k, d, s and u are lines typed at the prompt, in order; the
// same keys at a real terminal are in test/e2e/lessons-pty.test.ts.

import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFact } from "../../../src/memory/fact-row.js";
import { pendingLessonIds, proposeLesson } from "../../../src/memory/lessons.js";
import { edit } from "../../../src/memory/lifecycle.js";
import { createProject } from "../../../src/memory/projects.js";
import { remember, type WriteContext } from "../../../src/memory/remember.js";
import { typed, value } from "../memory/write-context.js";
import { cardCli, type CardCli } from "./card-cli.js";

let cli: CardCli;
let context: WriteContext;
let projectA: string;
let projectB: string;
let a1: string;
let b1: string;

beforeEach(() => {
  cli = cardCli();
  // The first run makes brain.db; the library then writes as an AI client would.
  cli.ok(["list"]);
  context = cli.libraryContext();
  const project = (name: string): string => {
    const folder = path.join(cli.home, name);
    fs.mkdirSync(folder);
    return value(createProject(context, { name, secret: false, privateWords: ["Somchai"], folder }))
      .id;
  };
  projectA = project("MV Client A");
  projectB = project("Reel Coffee Shop");
  a1 = value(
    remember(
      context,
      typed("Cut to the beat on the first downbeat of the Client A chorus", {
        projectId: projectA,
      }),
    ),
  ).factId;
  b1 = value(
    remember(context, typed("Hit the first downbeat of the walk-in", { projectId: projectB })),
  ).factId;
});

afterEach(() => {
  cli.close();
});

function propose(
  text: string,
  sourceId = a1,
  projectId = projectA,
  leftOut = ["client names"],
): void {
  value(
    proposeLesson(context, {
      text,
      sourceIds: [sourceId],
      leftOut,
      kind: "rule",
      actor: "ai:claude-code",
      layer: { kind: "project", projectId },
    }),
  );
}

function lessons(): readonly string[] {
  return pendingLessonIds(context.database);
}

/** A lesson under the 600-character cap that wraps to more than the 6 lines review once cut it to. */
const LONG_LESSON = Array.from(
  { length: 8 },
  (_, index) =>
    `Step ${String(index + 1)}: check the audio levels and the colour before every export.`,
).join(" ");

const LONG_LESSON_LINES = [
  '   "Step 1: check the audio levels and the colour before every export. Step 2:',
  "   check the audio levels and the colour before every export. Step 3: check the",
  "   audio levels and the colour before every export. Step 4: check the audio",
  "   levels and the colour before every export. Step 5: check the audio levels and",
  "   the colour before every export. Step 6: check the audio levels and the colour",
  "   before every export. Step 7: check the audio levels and the colour before",
  "   every export. Step 8: check the audio levels and the colour before every",
  '   export."',
];

const KEYS = [
  "   [a] approve  [e] edit  [k] keep in project only",
  "   [d] discard  [s] skip  [u] undo",
];

describe("lomet review", () => {
  it("shows one lesson in its full layout", () => {
    propose("Cut to the beat on the first downbeat, not the intro.", a1, projectA, [
      "client names",
      "file paths",
    ]);
    const asked: string[] = [];

    cli.run(["review"], { answers: [], asked });

    expect(asked[0]).toBe(
      [
        "New lesson for Me  (1 of 1)",
        "",
        '   "Cut to the beat on the first downbeat, not the intro."',
        "",
        "   Learned from: MV Client A",
        "   Left out: client names, file paths",
        "   Original in MV Client A:",
        '   "Cut to the beat on the first downbeat of the Client A chorus"',
        "",
        ...KEYS,
        "> ",
      ].join("\n"),
    );
  });

  it("shows a lesson learned in two projects, and one already in Me", () => {
    propose("Hit the first downbeat, not the intro.");
    propose("Hit the first downbeat, not the intro.", b1, projectB, ["shop names"]);
    const asked: string[] = [];
    cli.run(["review"], { answers: [], asked });
    expect(asked[0]).toContain(
      [
        "   Learned from: MV Client A, Reel Coffee Shop  (2 projects)",
        "   Left out: client names, shop names",
        "   Original in MV Client A:",
        '   "Cut to the beat on the first downbeat of the Client A chorus"',
        "   Original in Reel Coffee Shop:",
        '   "Hit the first downbeat of the walk-in"',
      ].join("\n"),
    );

    cli.run(["review"], { answers: ["a", ""] });
    propose("Hit the first downbeat, not the intro.", a1);
    const again: string[] = [];
    cli.run(["review"], { answers: [], asked: again });
    expect(again[0]).toContain(
      "\n\n   This lesson is already in Me. A new source was added.\n   Learned from: MV Client A, Reel Coffee Shop  (2 projects)\n",
    );
  });

  it("approves, and u undoes the approval", () => {
    propose("Send a short preview before the full cut.");
    const [id = ""] = lessons();
    const asked: string[] = [];

    const output = cli.run(["review"], { answers: ["a", "u", "a", ""], asked });

    expect(asked[1]).toBe(
      [
        "Saved in Me. The AI can see it in every project.",
        "   Undo: press u",
        "   Press Enter to finish, or u to undo.",
        "> ",
      ].join("\n"),
    );
    expect(
      asked[2]?.startsWith("Undone. This lesson is waiting again.\n\nNew lesson for Me  (1 of 1)"),
    ).toBe(true);
    expect(output).toEqual({
      stdout: "Reviewed 1 lesson: 1 saved in Me.\n   See what AI sees now: lomet now\n",
      stderr: "",
      exitCode: 0,
    });
    expect(readFact(cli.openDatabase(), id)?.status).toBe("current");
    expect(
      cli
        .openDatabase()
        .all(
          "SELECT type, actor FROM ops WHERE fact_id = ? AND type <> 'remember' ORDER BY rowid",
          [id],
        ),
    ).toEqual([
      { type: "approve", actor: "user" },
      { type: "undo", actor: "user" },
      { type: "approve", actor: "user" },
    ]);
  });

  it("takes e, k, d, s and u, and sums up what was decided", () => {
    propose("Lesson one holds anywhere.");
    propose("Lesson two holds anywhere.");
    propose("Lesson three holds anywhere.");
    const [first = "", second = "", third = ""] = lessons();
    const asked: string[] = [];

    const output = cli.run(["review"], {
      answers: ["z", "u", "e", "Edited lesson one", "a", "u", "k", "d", "s"],
      asked,
    });

    expect(
      asked[1]?.startsWith(
        "That's not a key. Use a, e, k, d, s, or u.\n\nNew lesson for Me  (1 of 3)",
      ),
    ).toBe(true);
    expect(asked[2]?.startsWith("There's nothing to undo yet.\n\n")).toBe(true);
    expect(asked[3]).toBe(
      "\nEdit this lesson\n   It still needs your approval before it goes to Me.\n> ",
    );
    expect(asked[4]).toContain(
      'Edited. This lesson is not in Me yet.\n\nNew lesson for Me  (1 of 3)\n\n   "Edited lesson one"',
    );
    expect(
      asked[5]?.startsWith(
        "Saved in Me. The AI can see it in every project.\n   Undo: press u\n\nNew lesson for Me  (2 of 3)",
      ),
    ).toBe(true);
    expect(
      asked[6]?.startsWith("Undone. This lesson is waiting again.\n\nNew lesson for Me  (1 of 3)"),
    ).toBe(true);
    expect(
      asked[7]?.startsWith(
        "Kept in MV Client A only. It was not added to Me.\n   Undo: press u\n\nNew lesson for Me  (2 of 3)",
      ),
    ).toBe(true);
    expect(
      asked[8]?.startsWith(
        "Discarded. This lesson was not added to Me.\n   Undo: press u\n\nNew lesson for Me  (3 of 3)",
      ),
    ).toBe(true);
    expect(output.stdout).toBe(
      [
        "Skipped. You can review it later.",
        "",
        "Reviewed 2 lessons: 1 kept in a project, 1 discarded.",
        "   1 skipped. Review it later: lomet review",
        "   See what AI sees now: lomet now",
        "",
      ].join("\n"),
    );
    const database = cli.openDatabase();
    expect(readFact(database, first)).toMatchObject({
      status: "rejected",
      text: "Edited lesson one",
    });
    expect(readFact(database, second)?.status).toBe("rejected");
    expect(readFact(database, third)?.status).toBe("pending");
    expect(database.all("SELECT fact_id, decision FROM lessons ORDER BY fact_id")).toEqual([
      { fact_id: first, decision: "kept" },
      { fact_id: second, decision: null },
      { fact_id: third, decision: null },
    ]);
  });

  it("will not save an edit with a private word, and stops an empty edit", () => {
    propose("Send a short preview first.");
    const [id = ""] = lessons();
    const asked: string[] = [];

    cli.run(["review"], { answers: ["e", "Ask Somchai first", "e", "", "s"], asked });

    expect(
      asked[2]?.startsWith(
        "This lesson still has a private word, so it can't go to Me.\n   Edit it again, or keep it in this project only.\n\nNew lesson for Me",
      ),
    ).toBe(true);
    expect(asked[4]?.startsWith("Stopped. Nothing changed.\n\nNew lesson for Me")).toBe(true);
    expect(readFact(cli.openDatabase(), id)?.text).toBe("Send a short preview first.");
  });

  it("shows a long lesson in full, every line of it", () => {
    propose(LONG_LESSON);
    const asked: string[] = [];

    cli.run(["review"], { answers: [], asked });

    expect(asked[0]).toBe(
      [
        "New lesson for Me  (1 of 1)",
        "",
        ...LONG_LESSON_LINES,
        "",
        "   Learned from: MV Client A",
        "   Left out: client names",
        "   Original in MV Client A:",
        '   "Cut to the beat on the first downbeat of the Client A chorus"',
        "",
        ...KEYS,
        "> ",
      ].join("\n"),
    );
  });

  it("will not save an edit longer than one screen", () => {
    propose("Send a short preview first.");
    const [id = ""] = lessons();
    const asked: string[] = [];

    cli.run(["review"], { answers: ["e", "x".repeat(601), "s"], asked });

    expect(
      asked[2]?.startsWith(
        "This lesson is longer than 600 characters, so it can't go to Me.\n   Edit it shorter, or keep it in this project only.\n\nNew lesson for Me",
      ),
    ).toBe(true);
    expect(readFact(cli.openDatabase(), id)?.text).toBe("Send a short preview first.");
  });

  it("does not approve a lesson that changed after it was shown, and shows it again", () => {
    propose("Send a short preview first.");
    const [id = ""] = lessons();
    const asked: string[] = [];

    // While the first card waits for its key, the text changes underneath it.
    const output = cli.run(["review"], {
      answers: ["a", "s"],
      asked,
      whileAsked: (index) => {
        if (index === 0) value(edit(context, { factId: id, text: "Send the full cut first." }));
      },
    });

    expect(output.exitCode).toBe(0);
    expect(asked[1]).toContain(
      [
        "This lesson changed after it was shown, so it was not saved.",
        "   Read it again before you decide.",
        "",
        "New lesson for Me  (1 of 1)",
        "",
        '   "Send the full cut first."',
      ].join("\n"),
    );
    expect(readFact(cli.openDatabase(), id)?.status).toBe("pending");
  });

  it("says all were skipped", () => {
    propose("Lesson one holds anywhere.");
    expect(cli.run(["review"], { answers: ["s"] }).stdout).toBe(
      "Skipped. You can review it later.\n\nReviewed no lessons: 1 skipped. Review it later: lomet review\n   See what AI sees now: lomet now\n",
    );
  });

  it("stops at the end of input and keeps what was decided", () => {
    propose("Lesson one holds anywhere.");
    propose("Lesson two holds anywhere.");
    const asked: string[] = [];
    expect(cli.run(["review"], { answers: ["d"], asked })).toEqual({
      stdout: "Stopped. Nothing more was changed.\n   To review the rest, run: lomet review\n",
      stderr: "",
      exitCode: 0,
    });
    // The decision's line went out with the question that got the end of
    // input, so it shows before the Stopped lines, once.
    expect(asked[1]?.startsWith("Discarded. This lesson was not added to Me.\n")).toBe(true);
    expect(lessons()).toHaveLength(1);
  });

  it("says nothing waits", () => {
    expect(cli.run(["review"], { answers: [] }).stdout).toBe(
      "No lessons waiting for Me.\n   See what AI sees now: lomet now\n",
    );
  });

  it("refuses without a person at the keyboard, and decides nothing", () => {
    propose("Lesson one holds anywhere.");
    const refused = {
      stdout: "",
      stderr:
        "lomet review needs you at the keyboard. Nothing was reviewed.\n   Run it in a terminal.\n",
      exitCode: 1,
    };
    expect(cli.run(["review"])).toEqual(refused);
    expect(cli.run(["review"], { answers: ["a"], env: { CLAUDECODE: "1" } })).toEqual(refused);
    expect(
      cli.run(["review"], { answers: ["a"], env: { CLAUDE_CODE_CHILD_SESSION: "1" } }),
    ).toEqual(refused);
    expect(cli.run(["review"], { answers: ["a"], stdinTTY: false })).toEqual(refused);
    expect(lessons()).toHaveLength(1);
  });
});

describe("lomet approve and reject of a lesson", () => {
  it("says no more about a lesson than about any card without a keyboard", () => {
    propose("Lesson one holds anywhere.");
    const [id = ""] = lessons();
    expect(cli.run(["approve", id], { answers: [], env: { CLAUDECODE: "1" } })).toEqual({
      stdout: "",
      stderr: [
        "Approving needs you at the keyboard. Nothing was approved.",
        "   CLAUDECODE=1 is set, so this looks like an AI tool.",
        "   If you are typing this yourself, use a terminal outside your editor.",
        `   Run this there: lomet approve ${id}`,
        "",
      ].join("\n"),
      exitCode: 1,
    });
    expect(cli.run(["approve", id], { answers: [], stdinTTY: false }).stderr).toBe(
      `Approving needs you at the keyboard. Nothing was approved.\n   Run this in a terminal: lomet approve ${id}\n`,
    );
    // At a keyboard the lesson is in reach, and the queue is where it is approved.
    expect(cli.run(["review"], { answers: ["s"] }).stdout).toContain("1 skipped");
  });

  it("checks the private words at a keyboard, and reject discards", () => {
    propose("Lesson one holds anywhere.");
    const [id = ""] = lessons();
    // An edit written past the CLI's own check (an older Lomet, the library) is caught at approval.
    value(edit(context, { factId: id, text: "Ask Somchai first" }));
    expect(cli.run(["approve", id], { answers: [] }).stderr).toBe(
      "This lesson still has a private word, so it can't go to Me.\n   Edit it again, or keep it in this project only.\n",
    );
    cli.ok(["reject", id], { answers: [] });
    expect(readFact(cli.openDatabase(), id)?.status).toBe("rejected");
  });

  it("refuses to approve a lesson with no source card left", () => {
    propose("Lesson one holds anywhere.");
    const [id = ""] = lessons();
    // What a permanent delete of the source card leaves: the edge goes with the card.
    context.database.run("DELETE FROM edges WHERE from_id = ? AND type = 'derived_from'", [id]);

    expect(cli.run(["approve", id], { answers: [] })).toEqual({
      stdout: "",
      stderr: `lomet: lesson ${id} has no source card left, so it can't go to Me.\n   Nothing was approved.\n   Discard it: lomet reject ${id}\n`,
      exitCode: 1,
    });
    const asked: string[] = [];
    cli.run(["review"], { answers: ["a", "d"], asked });
    expect(
      asked[1]?.startsWith(
        "This lesson has no source card left, so it can't go to Me.\n   Discard it, or keep it in the project only.\n\nNew lesson for Me",
      ),
    ).toBe(true);
    expect(readFact(cli.openDatabase(), id)?.status).toBe("rejected");
  });
});

describe("lomet approve and reject of a lesson already decided", () => {
  it("confirms a lesson in Me, and refuses to reject a discarded one, as for any card", () => {
    propose("Lesson one holds anywhere.");
    const [id = ""] = lessons();
    cli.run(["review"], { answers: ["a", ""] });
    expect(cli.ok(["approve", id], { answers: [] }).split("\n")[0]).toBe(
      `Card ${id} is already approved. Nothing changed.`,
    );

    propose("Lesson two holds anywhere.");
    const [second = ""] = lessons();
    cli.ok(["reject", second], { answers: [] });
    expect(cli.run(["reject", second], { answers: [] }).stderr.split("\n")[0]).toBe(
      `lomet: cannot turn down card ${second} because it is rejected.`,
    );
  });
});

describe("lomet now with lessons waiting", () => {
  it("counts them at the end, and in the quiet line", () => {
    propose("Lesson one holds anywhere.");
    expect(cli.run(["now"], { answers: [] }).stdout).toContain(
      "\n   1 lesson waiting for Me. Review it: lomet review\n",
    );
    propose("Lesson two holds anywhere.");
    expect(cli.run(["now"], { answers: [] }).stdout).toContain(
      "\n   2 lessons waiting for Me. Review them: lomet review\n",
    );
    expect(cli.run(["now"]).stdout).toMatch(/ waiting=2\n$/u);
  });
});
