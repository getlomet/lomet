// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet project secret` and `lomet project not-secret` (docs/memory-design.md
// section 10), compared word for word. The checks that ask nothing (no name, no such
// project, already so) need no terminal; then a person at the keyboard is
// needed, and asked. A kept lesson's project shows only on `lomet privacy`
// at a terminal, never in a pipe.

import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFact } from "../../../src/memory/fact-row.js";
import { approveLesson, pendingLessonIds, proposeLesson } from "../../../src/memory/lessons.js";
import { createProject, findProjectById } from "../../../src/memory/projects.js";
import { remember, type WriteContext } from "../../../src/memory/remember.js";
import { typed, value } from "../memory/write-context.js";
import { cardCli, SHOWN_CODE, type CardCli } from "./card-cli.js";

let cli: CardCli;
let context: WriteContext;
const folders = { a: "", b: "", s: "", none: "" };
let projectA = "";
let projectB = "";
let secret = "";
let sourceA = "";

const AT_KEYBOARD = { answers: [] } as const;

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
  sourceA = value(
    remember(context, typed("A-CARD cut on the downbeat of the chorus", { projectId: projectA })),
  ).factId;
});

afterEach(() => {
  cli.close();
});

function lines(...text: readonly string[]): string {
  return `${text.join("\n")}\n`;
}

/** A lesson from MV Client A, waiting for Me; its id. */
function waitingFromA(text: string): string {
  const before = new Set(pendingLessonIds(context.database));
  value(
    proposeLesson(context, {
      text,
      sourceIds: [sourceA],
      leftOut: [],
      kind: "rule",
      actor: "ai:claude-code",
      layer: { kind: "project", projectId: projectA },
    }),
  );
  const id = pendingLessonIds(context.database).find((pending) => !before.has(pending));
  if (id === undefined) throw new Error("no new lesson");
  return id;
}

/** A lesson from MV Client A, approved into Me; its id. */
function inMeFromA(text: string): string {
  const id = waitingFromA(text);
  value(approveLesson(context, id));
  return id;
}

function isSecret(projectId: string): boolean | undefined {
  return findProjectById(context.database, projectId)?.secret;
}

function derivedEdgesIntoA(): unknown {
  return context.database.get(
    `SELECT count(*) AS n FROM edges e JOIN facts f ON f.id = e.to_id
     WHERE e.type = 'derived_from' AND f.project_id = ?`,
    [projectA],
  )?.n;
}

function keptRows(): readonly unknown[] {
  return context.database.all("SELECT fact_id, project_id FROM lessons_kept_from ORDER BY fact_id");
}

describe("lomet project secret: what it says without asking", () => {
  it("needs a name, with or without a terminal", () => {
    const refused = {
      stdout: "",
      stderr: lines("A project needs a name.", '   Give it a name: lomet project secret "<name>"'),
      exitCode: 1,
    };
    expect(cli.run(["project", "secret"])).toEqual(refused);
    expect(cli.run(["project", "secret", "  "], AT_KEYBOARD)).toEqual(refused);
    expect(cli.run(["project", "not-secret"]).stderr).toBe(
      lines("A project needs a name.", '   Give it a name: lomet project not-secret "<name>"'),
    );
  });

  it("says there is no such project, naming projects only at a terminal", () => {
    expect(cli.run(["project", "secret", "mv client"])).toEqual({
      stdout: "",
      stderr: lines(
        'There\'s no project called "mv client".',
        "   See your projects: lomet project list",
      ),
      exitCode: 1,
    });
    expect(cli.run(["project", "secret", "mv client"], AT_KEYBOARD).stderr).toBe(
      lines(
        'There\'s no project called "mv client".',
        "   Your projects: MV Client A, Reel Coffee Shop, Wedding B",
      ),
    );
  });

  it("answers a secret project's name in a pipe exactly as a name that is no project", () => {
    for (const command of ["secret", "not-secret"]) {
      const named = cli.run(["project", command, "Wedding B"]);
      const unknown = cli.run(["project", command, "Nope"]);
      expect({ ...named, stderr: named.stderr.replace('"Wedding B"', '"Nope"') }, command).toEqual(
        unknown,
      );
      expect(named.exitCode).toBe(1);
    }
    expect(isSecret(secret)).toBe(true);
  });

  it("says a project is already secret only to a person at the keyboard", () => {
    expect(cli.run(["project", "secret", "wedding b"], AT_KEYBOARD)).toEqual({
      stdout: "",
      stderr: lines(
        "Wedding B is already secret. Nothing changed.",
        "   See what AI sees now: lomet now",
      ),
      exitCode: 1,
    });
    // CLAUDECODE=1 under a terminal is no person at the keyboard: a name that is no project.
    expect(
      cli.run(["project", "secret", "Wedding B"], { answers: [], env: { CLAUDECODE: "1" } }),
    ).toEqual(cli.run(["project", "secret", "Wedding B"]));
    expect(cli.run(["project", "secret", "Wedding B"]).stderr).toContain(
      `There's no project called "Wedding B"`,
    );
  });

  it("says a project is not secret, in a pipe too", () => {
    expect(cli.run(["project", "not-secret", "MV Client A"])).toEqual({
      stdout: "",
      stderr: lines(
        "MV Client A is not secret. Nothing changed.",
        "   See what AI sees now: lomet now",
      ),
      exitCode: 1,
    });
  });

  it("refuses to ask without a person at the keyboard, and changes nothing", () => {
    const secretRefused = lines(
      "lomet project secret asks questions, but this isn't an interactive",
      "   terminal. Run it in a terminal:",
      '   lomet project secret "MV Client A"',
    );
    expect(cli.run(["project", "secret", "mv client a"])).toEqual({
      stdout: "",
      stderr: secretRefused,
      exitCode: 1,
    });
    for (const env of [{ CLAUDECODE: "1" }, { CLAUDE_CODE_CHILD_SESSION: "1" }]) {
      const asked: string[] = [];
      expect(
        cli.run(["project", "secret", "MV Client A"], { answers: ["y"], asked, env }).stderr,
      ).toBe(secretRefused);
      expect(asked).toEqual([]);
    }
    // A secret project is not named without a person at the keyboard, so it
    // answers as a name that is no project before any question.
    expect(
      cli.run(["project", "not-secret", "Wedding B"], {
        answers: ["Wedding B"],
        env: { CLAUDECODE: "1" },
      }).stderr,
    ).toContain(`There's no project called "Wedding B"`);
    expect(isSecret(projectA)).toBe(false);
    expect(isSecret(secret)).toBe(true);
  });

  it("shows a placeholder in the command for a name a shell would act on", () => {
    value(
      createProject(context, { name: 'Say "hi"', secret: false, privateWords: [], folder: null }),
    );
    expect(cli.run(["project", "secret", 'Say "hi"']).stderr).toBe(
      lines(
        "lomet project secret asks questions, but this isn't an interactive",
        "   terminal. Run it in a terminal:",
        '   lomet project secret "<name>"',
      ),
    );
  });
});

describe("lomet project secret at a terminal", () => {
  it("lists every lesson in Me from the project and keeps them on k", () => {
    const first = inMeFromA("Cut to the beat on the first downbeat, not the intro.");
    const second = inMeFromA("Send a 15 second preview before the full cut.");
    const waiting = waitingFromA("Label every export with the date.");
    const asked: string[] = [];

    const output = cli.run(["project", "secret", "MV Client A"], { answers: ["k"], asked });

    expect(asked).toEqual([
      [
        "Make MV Client A secret?",
        "   Me has 2 lessons learned from this project:",
        '   1. "Cut to the beat on the first downbeat, not the intro."',
        '   2. "Send a 15 second preview before the full cut."',
        "   1 lesson waiting for Me from this project will be canceled.",
        "   [r] remove them from Me   [k] keep them in Me   [c] cancel",
        "> ",
      ].join("\n"),
    ]);
    expect(output).toEqual({
      stdout: lines(
        "",
        "Done. MV Client A is now secret.",
        "   2 lessons were kept in Me. They still show this project",
        "   as where they came from.",
        "   1 lesson waiting for Me from this project was canceled.",
        "   Nothing more from it goes to Me, and AI in other projects",
        "   can't see it.",
        "   See what AI sees now: lomet now",
      ),
      stderr: "",
      exitCode: 0,
    });
    expect(isSecret(projectA)).toBe(true);
    expect(readFact(context.database, first)?.status).toBe("current");
    expect(readFact(context.database, second)?.status).toBe("current");
    expect(readFact(context.database, waiting)?.status).toBe("rejected");
    expect(derivedEdgesIntoA()).toBe(0);
    expect(keptRows()).toEqual(
      [first, second].sort().map((id) => ({ fact_id: id, project_id: projectA })),
    );
  });

  it("says it and its for one lesson kept, with no cancelled line when none waited", () => {
    inMeFromA("Cut to the beat on the first downbeat, not the intro.");
    const asked: string[] = [];

    const output = cli.ok(["project", "secret", "MV Client A"], { answers: ["K"], asked });

    expect(asked[0]).toBe(
      [
        "Make MV Client A secret?",
        "   Me has 1 lesson learned from this project:",
        '   1. "Cut to the beat on the first downbeat, not the intro."',
        "   [r] remove it from Me   [k] keep it in Me   [c] cancel",
        "> ",
      ].join("\n"),
    );
    expect(output).toBe(
      lines(
        "",
        "Done. MV Client A is now secret.",
        "   1 lesson was kept in Me. It still shows this project",
        "   as where it came from.",
        "   Nothing more from it goes to Me, and AI in other projects",
        "   can't see it.",
        "   See what AI sees now: lomet now",
      ),
    );
  });

  it("removes the lessons in Me on r, as undoable rejects, and cancels two waiting", () => {
    const lesson = inMeFromA("Cut to the beat on the first downbeat, not the intro.");
    waitingFromA("Label every export with the date.");
    waitingFromA("Keep the intro under five seconds.");
    const asked: string[] = [];

    const output = cli.ok(["project", "secret", "MV Client A"], { answers: ["r"], asked });

    expect(asked[0]).toContain(
      "\n   2 lessons waiting for Me from this project will be canceled.\n",
    );
    expect(output).toBe(
      lines(
        "",
        "Done. MV Client A is now secret.",
        "   1 lesson was removed from Me.",
        "   2 lessons waiting for Me from this project were canceled.",
        "   Nothing from it goes to Me, and AI in other projects can't see it.",
        "   See what AI sees now: lomet now",
      ),
    );
    expect(readFact(context.database, lesson)?.status).toBe("rejected");
    expect(pendingLessonIds(context.database)).toEqual([]);
    // The origin stays recorded, so a removal undone later still shows it.
    expect(keptRows()).toEqual([{ fact_id: lesson, project_id: projectA }]);
    expect(
      context.database.get("SELECT actor, type FROM ops WHERE fact_id = ? ORDER BY rowid DESC", [
        lesson,
      ]),
    ).toEqual({ actor: "user", type: "reject" });
  });

  it("undoes a removal on r only at a keyboard, where the lesson goes back to Me", () => {
    const lesson = inMeFromA("Cut to the beat on the first downbeat, not the intro.");
    cli.ok(["project", "secret", "MV Client A"], { answers: ["r"] });
    const removal = context.database.get(
      "SELECT id FROM ops WHERE fact_id = ? ORDER BY rowid DESC",
      [lesson],
    )?.id;

    for (const notAtKeyboard of [{}, { env: { CLAUDECODE: "1" }, answers: [] }]) {
      // Without an id, a pipe passes over a change to a lesson out of its reach.
      expect(cli.run(["undo"], notAtKeyboard).stderr).toContain(
        "lomet: there is no change of yours left to undo.",
      );
      expect(cli.run(["undo", String(removal)], notAtKeyboard)).toEqual({
        stdout: "",
        stderr: lines(
          "Undoing this puts a lesson in Me, so it needs you at the keyboard.",
          "   Nothing was changed.",
          `   Run this in a terminal: lomet undo ${String(removal)}`,
        ),
        exitCode: 1,
      });
    }
    expect(readFact(context.database, lesson)?.status).toBe("rejected");

    cli.ok(["undo"], AT_KEYBOARD);
    expect(readFact(context.database, lesson)?.status).toBe("current");
  });

  it("never undoes the cancel of a waiting lesson, and lomet undo passes over it", () => {
    const saved = /card=(\S+)/u.exec(cli.ok(["remember", "I edit in Resolve"]))?.[1] ?? "";
    const waiting = waitingFromA("Label every export with the date.");
    cli.ok(["project", "secret", "MV Client A"], { answers: ["y"] });
    const cancel = context.database.get(
      "SELECT id FROM ops WHERE fact_id = ? ORDER BY rowid DESC",
      [waiting],
    )?.id;

    expect(cli.run(["undo", String(cancel)], AT_KEYBOARD)).toEqual({
      stdout: "",
      stderr: lines(
        `lomet: change ${String(cancel)} canceled a lesson when its project was made secret,`,
        "   so it cannot be undone. Nothing was changed.",
        "   See what AI sees now: lomet now",
      ),
      exitCode: 1,
    });
    // Without an id, the newest change that can be undone is the card saved
    // before. It is in Me, so it is undone at the keyboard.
    cli.ok(["undo"], AT_KEYBOARD);
    expect(readFact(context.database, saved)?.status).toBe("rejected");
    expect(readFact(context.database, waiting)?.status).toBe("rejected");
  });

  it("says plural removed lessons", () => {
    inMeFromA("Cut to the beat on the first downbeat, not the intro.");
    inMeFromA("Send a 15 second preview before the full cut.");
    expect(cli.ok(["project", "secret", "MV Client A"], { answers: ["remove"] })).toContain(
      "\n   2 lessons were removed from Me.\n",
    );
  });

  it("explains a secret project and asks y or c when no lesson in Me came from it", () => {
    const asked: string[] = [];

    const output = cli.ok(["project", "secret", "Reel Coffee Shop"], { answers: ["y"], asked });

    expect(asked).toEqual([
      [
        "Make Reel Coffee Shop secret?",
        "   A secret project keeps everything inside it. It never sends",
        "   lessons to Me, and AI in other projects can't see it.",
        "   [y] yes, secret   [c] cancel",
        "> ",
      ].join("\n"),
    ]);
    expect(output).toBe(
      lines(
        "",
        "Done. Reel Coffee Shop is now secret.",
        "   Nothing from it goes to Me, and AI in other projects can't see it.",
        "   See what AI sees now: lomet now",
      ),
    );
    expect(isSecret(projectB)).toBe(true);
    expect(
      context.database.all("SELECT actor, type FROM ops WHERE type = 'project_update'"),
    ).toEqual([{ actor: "user", type: "project_update" }]);
  });

  it("cancels the one lesson waiting on y, and says so before and after", () => {
    waitingFromA("Label every export with the date.");
    const asked: string[] = [];

    const output = cli.ok(["project", "secret", "MV Client A"], { answers: ["yes"], asked });

    expect(asked[0]).toBe(
      [
        "Make MV Client A secret?",
        "   A secret project keeps everything inside it. It never sends",
        "   lessons to Me, and AI in other projects can't see it.",
        "   1 lesson waiting for Me from this project will be canceled.",
        "   [y] yes, secret   [c] cancel",
        "> ",
      ].join("\n"),
    );
    expect(output).toBe(
      lines(
        "",
        "Done. MV Client A is now secret.",
        "   1 lesson waiting for Me from this project was canceled.",
        "   Nothing from it goes to Me, and AI in other projects can't see it.",
        "   See what AI sees now: lomet now",
      ),
    );
    expect(pendingLessonIds(context.database)).toEqual([]);
  });

  it.each([
    ["c", ["c"]],
    ["cancel", ["cancel"]],
    ["the end of input", []],
    ["the end of input after a wrong key", ["x"]],
  ] as const)("stops on %s and changes nothing", (_, answers) => {
    const lesson = inMeFromA("Cut to the beat on the first downbeat, not the intro.");
    const waiting = waitingFromA("Label every export with the date.");

    expect(cli.run(["project", "secret", "MV Client A"], { answers: [...answers] })).toEqual({
      stdout: "",
      stderr: lines(
        "Stopped. Nothing changed.",
        '   To start again, run: lomet project secret "MV Client A"',
      ),
      exitCode: 1,
    });
    expect(isSecret(projectA)).toBe(false);
    expect(readFact(context.database, lesson)?.status).toBe("current");
    expect(readFact(context.database, waiting)?.status).toBe("pending");
    expect(derivedEdgesIntoA()).toBe(2);
    expect(keptRows()).toEqual([]);
    expect(context.database.all("SELECT 1 FROM ops WHERE type = 'project_update'")).toEqual([]);
  });

  it("says r, k or c after a key that is none of them, and asks again", () => {
    inMeFromA("Cut to the beat on the first downbeat, not the intro.");
    const asked: string[] = [];

    const output = cli.run(["project", "secret", "MV Client A"], {
      answers: ["y", "", "k"],
      asked,
    });

    const again = [
      "That's not a key. Use r, k, or c.",
      "   [r] remove it from Me   [k] keep it in Me   [c] cancel",
      "> ",
    ].join("\n");
    expect(asked.slice(1)).toEqual([again, again]);
    expect(output.exitCode).toBe(0);
    expect(isSecret(projectA)).toBe(true);
    expect(keptRows()).toHaveLength(1);
  });

  it("says y or c after a key that is not one of them, and asks again", () => {
    const asked: string[] = [];

    const output = cli.run(["project", "secret", "Reel Coffee Shop"], {
      answers: ["k", "y"],
      asked,
    });

    expect(asked[1]).toBe(
      ["That's not a key. Use y or c.", "   [y] yes, secret   [c] cancel", "> "].join("\n"),
    );
    expect(output.exitCode).toBe(0);
    expect(isSecret(projectB)).toBe(true);
  });

  it("shows a long lesson whole, wrapped at 80 columns with a 3-space indent", () => {
    inMeFromA(
      "Cut to the beat on the first downbeat of every chorus, never on the intro, and keep the cut on the vocal entry.\nCheck it twice.",
    );
    const asked: string[] = [];
    cli.run(["project", "secret", "MV Client A"], { answers: ["c"], asked });
    expect(asked[0]).toContain(
      [
        '   1. "Cut to the beat on the first downbeat of every chorus, never on the',
        '   intro, and keep the cut on the vocal entry. Check it twice."',
      ].join("\n"),
    );
    for (const line of (asked[0] ?? "").split("\n")) expect(line.length).toBeLessThanOrEqual(80);
  });
});

describe("lomet project not-secret at a terminal", () => {
  const prompt = (code: string): string =>
    [
      "Make Wedding B not secret?",
      "   After this, Lomet can suggest lessons from it for Me,",
      '   and they will show "Wedding B" as where they came from.',
      "   Press Enter to cancel.",
      `Type ${code} to make Wedding B not secret: `,
    ].join("\n");
  const STOPPED = lines(
    "Stopped. Nothing changed.",
    '   To start again, run: lomet project not-secret "Wedding B"',
  );

  it("asks for the code once, and makes it not secret, marked in the log", () => {
    const codePrompts: string[] = [];

    const output = cli.run(["project", "not-secret", "Wedding B"], { ...AT_KEYBOARD, codePrompts });

    const code = SHOWN_CODE.exec(codePrompts[0] ?? "")?.[1] ?? "";
    expect(codePrompts).toEqual([prompt(code)]);
    expect(output).toEqual({
      stdout: lines(
        "",
        "Done. Wedding B is not secret anymore.",
        "   Lomet can suggest lessons from it for Me, after you approve them.",
        "   See what AI sees now: lomet now",
      ),
      stderr: "",
      exitCode: 0,
    });
    expect(isSecret(secret)).toBe(false);
    expect(
      context.database.all(
        "SELECT actor, type, confirmed_by FROM ops WHERE type = 'project_update'",
      ),
    ).toEqual([{ actor: "user", type: "project_update", confirmed_by: "typed-code" }]);
  });

  it.each([
    ["an empty line", "  "],
    ["the end of input", undefined],
  ] as const)("stops on %s and changes nothing", (_, line) => {
    expect(
      cli.run(["project", "not-secret", "Wedding B"], {
        ...AT_KEYBOARD,
        code: { kind: "typed", line },
      }),
    ).toEqual({ stdout: "", stderr: STOPPED, exitCode: 1 });
    expect(isSecret(secret)).toBe(true);
  });

  it("refuses the project's name, or a wrong code, without asking again", () => {
    for (const line of ["Wedding B", "AAAAA"]) {
      const codePrompts: string[] = [];
      expect(
        cli.run(["project", "not-secret", "Wedding B"], {
          ...AT_KEYBOARD,
          code: { kind: "typed", line },
          codePrompts,
        }),
      ).toEqual({
        stdout: "",
        stderr: lines(
          "lomet: that is not the code shown. Nothing was changed.",
          "Run the command again and type the new code it shows.",
        ),
        exitCode: 1,
      });
      expect(codePrompts).toHaveLength(1);
    }
    expect(isSecret(secret)).toBe(true);
    expect(context.database.all("SELECT id FROM ops WHERE type = 'project_update'")).toEqual([]);
  });
});

describe("a lesson kept when its project was made secret", () => {
  it("shows its project on lomet privacy at a terminal, and nowhere in a pipe", () => {
    const first = inMeFromA("Cut to the beat on the first downbeat, not the intro.");
    inMeFromA("Send a 15 second preview before the full cut.");
    cli.ok(["project", "secret", "MV Client A"], { answers: ["k"] });

    const page = cli.ok(["privacy"], { cwd: folders.none, ...AT_KEYBOARD });
    expect(page).toContain(
      lines(
        "Lessons in Me: 2, learned from 1 project",
        "   MV Client A: 2  (you kept them when it was made secret)",
      ),
    );

    const piped = [
      cli.ok(["privacy"], { cwd: folders.none }),
      cli.ok(["privacy", "--quiet"], { cwd: folders.none, ...AT_KEYBOARD }),
      cli.ok(["show", first], { cwd: folders.none }),
      cli.ok(["list"], { cwd: folders.none }),
      cli.ok(["view"], { cwd: folders.none }),
      cli.ok(["now"], { cwd: folders.none }),
    ];
    expect(piped[0]).toBe(
      "project=none source=unknown me=2 project_cards=0 hidden=1 added_by_ai=2 me_lessons=2 sent=0 added_by_ai_me=2 added_by_ai_project=0 waiting=0\n",
    );
    expect(piped[2]).toContain("Cut to the beat on the first downbeat");
    for (const output of piped) {
      expect(output).not.toContain("MV Client A");
      expect(output).not.toContain(projectA);
    }
  });

  it("says it for one kept lesson, and drops the note once the project is not secret", () => {
    inMeFromA("Cut to the beat on the first downbeat, not the intro.");
    cli.ok(["project", "secret", "MV Client A"], { answers: ["k"] });
    expect(cli.ok(["privacy"], { cwd: folders.none, ...AT_KEYBOARD })).toContain(
      "\n   MV Client A: 1  (you kept it when it was made secret)\n",
    );

    cli.ok(["project", "not-secret", "MV Client A"], { answers: ["MV Client A"] });

    expect(cli.ok(["privacy"], { cwd: folders.none, ...AT_KEYBOARD })).toContain(
      "\n   MV Client A: 1\n",
    );
  });
});
