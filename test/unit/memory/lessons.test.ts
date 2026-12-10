// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Lessons into Me (docs/memory-design.md section 10): an AI proposes, Lomet
// checks, only a person approves; making a project secret clears every
// lesson's link to it.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import { readFact } from "../../../src/memory/fact-row.js";
import {
  approveLesson,
  containsPrivateWord,
  countPendingLessons,
  declineLesson,
  editLessonText,
  LESSON_TEXT_MAX_CHARS,
  lessonsInMe,
  lessonTextProblem,
  makeProjectNotSecret,
  makeProjectSecret,
  pendingLessonIds,
  planMakeSecret,
  proposeLesson,
  readLessonForReview,
  type ProposeLessonInput,
} from "../../../src/memory/lessons.js";
import { pause, resume } from "../../../src/memory/lifecycle.js";
import { undo } from "../../../src/memory/ops.js";
import { createProject, findProjectById } from "../../../src/memory/projects.js";
import { findSensitive } from "../../../src/memory/redact.js";
import { remember } from "../../../src/memory/remember.js";
import { decideTrust } from "../../../src/memory/trust.js";
import { FACT_KINDS } from "../../../src/memory/types.js";
import { ME_ONLY, type SessionLayer } from "../../../src/memory/visible.js";
import {
  BEFORE_CODE_UNDO,
  openTestStore,
  typed,
  value,
  type TestStore,
  LIBRARY_UNDO,
} from "./write-context.js";

let store: TestStore;
let projectA: string;
let projectB: string;
let secret: string;
let a1: string;
let a2: string;
let b1: string;
let s1: string;
let me1: string;

beforeEach(() => {
  store = openTestStore();
  const project = (name: string, words: readonly string[], isSecret = false): string =>
    value(
      createProject(store.context, {
        name,
        secret: isSecret,
        privateWords: words,
        folder: `/work/${name}`,
      }),
    ).id;
  projectA = project("MV Client A", ["Somchai", "ABC Studio"]);
  projectB = project("Reel Coffee Shop", ["Latte Lab"]);
  secret = project("Wedding B", [], true);
  const card = (text: string, projectId: string | null): string =>
    value(remember(store.context, typed(text, { projectId }))).factId;
  a1 = card("Cut to the beat on the first downbeat of the Client A chorus", projectA);
  a2 = card("Somchai wants previews by Friday", projectA);
  b1 = card("Hit the first downbeat of the walk-in at Latte Lab", projectB);
  s1 = card("The wedding cut starts on the vows", secret);
  me1 = card("I edit in Resolve", null);
});

afterEach(() => {
  store.close();
});

const inA: () => SessionLayer = () => ({ kind: "project", projectId: projectA });

function propose(overrides: Partial<ProposeLessonInput> = {}): ReturnType<typeof proposeLesson> {
  return proposeLesson(store.context, {
    text: "Cut to the beat on the first downbeat, not the intro.",
    sourceIds: [a1],
    leftOut: ["client names"],
    kind: "rule",
    actor: "ai:claude-code",
    layer: inA(),
    ...overrides,
  });
}

function onlyLesson(): string {
  const [id] = pendingLessonIds(store.database);
  if (id === undefined) throw new Error("no lesson waits");
  return id;
}

/** The newest op on a card. */
function lastOpOf(factId: string): string {
  const opId = store.database.get("SELECT id FROM ops WHERE fact_id = ? ORDER BY rowid DESC", [
    factId,
  ])?.id;
  if (typeof opId !== "string") throw new Error("no op");
  return opId;
}

describe("proposing a lesson", () => {
  it("keeps it as a pending Me card, with its sources, what was left out and who proposed it", () => {
    expect(value(propose())).toEqual({ kind: "new" });
    const id = onlyLesson();
    const lesson = readLessonForReview(store.database, id);

    expect(lesson?.fact).toMatchObject({
      status: "pending",
      projectId: null,
      kind: "rule",
      origin: "ai_inferred",
    });
    expect(lesson?.leftOut).toEqual(["client names"]);
    expect(lesson?.sources.map((source) => [source.cardId, source.projectName])).toEqual([
      [a1, "MV Client A"],
    ]);
    expect(
      store.database.get("SELECT proposed_by FROM lessons WHERE fact_id = ?", [id])?.proposed_by,
    ).toBe("ai:claude-code");
    expect(
      store.database.get("SELECT actor, type FROM ops WHERE fact_id = ? ORDER BY rowid", [id]),
    ).toEqual({ actor: "ai:claude-code", type: "remember" });
  });

  it("is pending whatever the kind; no trust rule makes a lesson current", () => {
    for (const [index, kind] of FACT_KINDS.entries()) {
      value(propose({ kind, text: `Lesson number ${String(index)} holds anywhere` }));
    }
    expect(
      store.count(
        "SELECT count(*) AS n FROM facts f JOIN lessons l ON l.fact_id = f.id WHERE status = 'current'",
      ),
    ).toBe(0);
    expect(countPendingLessons(store.database)).toBe(FACT_KINDS.length);
    expect(
      decideTrust({
        origin: "user_stated",
        kind: "fact",
        quoteMatch: "quote-and-text",
        instructionLike: false,
        corrects: null,
        lesson: true,
      }).status,
    ).toBe("pending");
  });

  it("refuses from a session in no project, and writes nothing", () => {
    expect(propose({ layer: ME_ONLY })).toEqual({ kind: "error", error: { kind: "no-project" } });
    expect(countPendingLessons(store.database)).toBe(0);
  });

  it("refuses from a secret project", () => {
    expect(propose({ layer: { kind: "project", projectId: secret }, sourceIds: [s1] })).toEqual({
      kind: "error",
      error: { kind: "secret-project" },
    });
    expect(countPendingLessons(store.database)).toBe(0);
  });

  it("treats a source that is not a current card of this project as missing", () => {
    for (const sourceId of [b1, s1, me1, "01ZZZZZZZZZZZZZZZZZZZZZZZZ"]) {
      expect(propose({ sourceIds: [a1, sourceId] }), sourceId).toEqual({
        kind: "error",
        error: { kind: "not-found" },
      });
    }
    expect(propose({ sourceIds: [] })).toEqual({ kind: "error", error: { kind: "not-found" } });
    expect(countPendingLessons(store.database)).toBe(0);
  });

  it("refuses a lesson with a private word of the project, whatever the case", () => {
    for (const text of [
      "Ask somchai before the cut",
      "Previews for ABC STUDIO go out early",
      "Mv client a likes it fast",
    ]) {
      expect(propose({ text }), text).toEqual({ kind: "error", error: { kind: "private-word" } });
    }
    expect(countPendingLessons(store.database)).toBe(0);
  });

  it("refuses a key or a file path, and says which", () => {
    expect(propose({ text: "Use the key sk-abcdefghijklmnopqrstuvwxyz123" })).toEqual({
      kind: "error",
      error: { kind: "sensitive", found: "secret" },
    });
    expect(propose({ text: "Keep exports in /Users/me/Exports for now" })).toEqual({
      kind: "error",
      error: { kind: "sensitive", found: "path" },
    });
  });

  it("adds the sources of the same lesson to the one waiting, from another project too", () => {
    value(propose());
    expect(
      value(
        propose({
          text: "  cut to the BEAT on the first downbeat, not the intro. ",
          sourceIds: [b1],
          leftOut: ["Client names", "shop names"],
          layer: { kind: "project", projectId: projectB },
        }),
      ),
    ).toEqual({ kind: "added-source" });

    const lesson = readLessonForReview(store.database, onlyLesson());
    expect(countPendingLessons(store.database)).toBe(1);
    expect(lesson?.sources.map((source) => source.projectName)).toEqual([
      "MV Client A",
      "Reel Coffee Shop",
    ]);
    expect(lesson?.leftOut).toEqual(["client names", "shop names"]);
  });

  it("does not propose again a lesson the user discarded, but may one kept in a project", () => {
    value(propose());
    value(declineLesson(store.context, onlyLesson(), "discarded"));
    expect(propose()).toEqual({ kind: "error", error: { kind: "discarded-before" } });

    value(propose({ text: "Send a short preview first" }));
    value(declineLesson(store.context, onlyLesson(), "kept"));
    expect(value(propose({ text: "Send a short preview first" }))).toEqual({ kind: "new" });
  });

  it("refuses a lesson longer than one screen, counted in code points", () => {
    const longest = `${"🎬".repeat(10)}${"a".repeat(LESSON_TEXT_MAX_CHARS - 10)}`;
    expect(propose({ text: `${longest}a` })).toEqual({
      kind: "error",
      error: { kind: "too-long", maxChars: 600 },
    });
    expect(countPendingLessons(store.database)).toBe(0);
    expect(value(propose({ text: longest }))).toEqual({ kind: "new" });
  });

  it("refuses a lesson discarded once, even when a later one with the text was cancelled", () => {
    value(propose());
    const inMe = onlyLesson();
    value(approveLesson(store.context, inMe));
    // The same text from B waits to replace the one in Me, carrying A's source too.
    value(propose({ sourceIds: [b1], layer: { kind: "project", projectId: projectB } }));
    // A made secret, its lessons removed: the one in Me is discarded, the waiting one cancelled.
    value(makeProjectSecret(store.context, projectA, "remove", [inMe]));
    expect(countPendingLessons(store.database)).toBe(0);

    expect(propose({ sourceIds: [b1], layer: { kind: "project", projectId: projectB } })).toEqual({
      kind: "error",
      error: { kind: "discarded-before" },
    });
  });

  it("waits again for a lesson already in Me that gains a source, and keeps every source on approval", () => {
    value(propose());
    const first = onlyLesson();
    value(approveLesson(store.context, first));

    value(propose({ sourceIds: [b1], layer: { kind: "project", projectId: projectB } }));
    const second = onlyLesson();
    expect(second).not.toBe(first);
    const waiting = readLessonForReview(store.database, second);
    expect(waiting?.alreadyInMe).toBe(true);
    expect(waiting?.sources.map((source) => source.cardId)).toEqual([a1, b1]);
    // The lesson in Me is unchanged until the user approves.
    expect(readFact(store.database, first)?.status).toBe("current");

    const approved = value(approveLesson(store.context, second));
    expect(readFact(store.database, first)?.status).toBe("superseded");
    expect(readFact(store.database, second)?.status).toBe("current");
    expect(lessonsInMe(store.database).byProject.map((source) => source.name)).toEqual([
      "MV Client A",
      "Reel Coffee Shop",
    ]);

    // The undo puts the first lesson back in Me: an approval, so only after the code.
    expect(undo(store.context, approved.opId, BEFORE_CODE_UNDO)).toMatchObject({
      kind: "error",
      error: { kind: "raises-trust", lesson: true },
    });
    value(undo(store.context, approved.opId, LIBRARY_UNDO));
    expect(readFact(store.database, first)?.status).toBe("current");
    expect(readFact(store.database, second)?.status).toBe("pending");
  });
});

describe("deciding a lesson", () => {
  it("approves with one op that undo reverses", () => {
    value(propose());
    const id = onlyLesson();
    const approved = value(approveLesson(store.context, id));
    expect(readFact(store.database, id)).toMatchObject({ status: "current", confidence: 0.95 });

    value(undo(store.context, approved.opId, LIBRARY_UNDO));
    expect(readFact(store.database, id)?.status).toBe("pending");
  });

  it("refuses to approve a lesson with no source card left", () => {
    value(propose());
    const id = onlyLesson();
    // What a permanent delete of the source card leaves: the edge goes with the card.
    store.database.run("DELETE FROM edges WHERE from_id = ? AND type = 'derived_from'", [id]);

    expect(approveLesson(store.context, id)).toEqual({
      kind: "error",
      error: { kind: "no-source" },
    });
    expect(readFact(store.database, id)?.status).toBe("pending");
  });

  it("checks an edit against the private words of every source project", () => {
    value(propose());
    value(propose({ sourceIds: [b1], layer: { kind: "project", projectId: projectB } }));
    const id = onlyLesson();

    expect(editLessonText(store.context, id, "Ask Latte Lab first")).toEqual({
      kind: "error",
      error: { kind: "private-word" },
    });
    expect(editLessonText(store.context, id, "  ")).toEqual({
      kind: "error",
      error: { kind: "empty-text" },
    });
    value(editLessonText(store.context, id, "Hit the first downbeat, not the intro"));
    expect(readFact(store.database, id)).toMatchObject({
      status: "pending",
      text: "Hit the first downbeat, not the intro",
    });
  });

  it("checks the text again on approval, after an edit made elsewhere", () => {
    value(propose());
    const id = onlyLesson();
    store.write("UPDATE facts SET text = 'Ask Somchai first' WHERE id = ?", [id]);

    expect(approveLesson(store.context, id)).toEqual({
      kind: "error",
      error: { kind: "private-word" },
    });
    expect(readFact(store.database, id)?.status).toBe("pending");
  });

  it("refuses a decision on a card that is no waiting lesson", () => {
    expect(approveLesson(store.context, me1)).toEqual({
      kind: "error",
      error: { kind: "not-found" },
    });
    expect(declineLesson(store.context, a1, "kept")).toEqual({
      kind: "error",
      error: { kind: "not-found" },
    });
  });
});

describe("making a project secret", () => {
  it("drops the lessons waiting from it and keeps those in Me without a link to it", () => {
    value(propose());
    value(approveLesson(store.context, onlyLesson()));
    value(propose({ text: "Send a short preview first", sourceIds: [a2] }));
    const project = findProjectById(store.database, projectA);
    if (project === undefined) throw new Error("no project");
    const plan = planMakeSecret(store.database, project);
    expect(plan.lessonsInMe).toHaveLength(1);
    expect(plan.waiting).toBe(1);

    const made = value(
      makeProjectSecret(
        store.context,
        projectA,
        "keep",
        plan.lessonsInMe.map((lesson) => lesson.id),
      ),
    );

    expect(made).toMatchObject({ removed: 0, kept: 1, cancelled: 1, project: { secret: true } });
    expect(countPendingLessons(store.database)).toBe(0);
    // The kept lesson still counts as learned from the project, now secret.
    expect(lessonsInMe(store.database)).toEqual({
      total: 1,
      byProject: [{ projectId: projectA, name: "MV Client A", secret: true, lessons: 1 }],
    });
    expect(
      store.count(
        `SELECT count(*) AS n FROM edges e JOIN facts f ON f.id = e.to_id
         WHERE e.type = 'derived_from' AND f.project_id = ?`,
        [projectA],
      ),
    ).toBe(0);
    expect(store.database.get("SELECT actor, type FROM ops WHERE type = 'project_update'")).toEqual(
      { actor: "user", type: "project_update" },
    );
    expect(findProjectById(store.database, projectA)?.privateTerms).toContain("Somchai");
  });

  it("keeps a paused lesson's origin, so it shows where it came from when resumed", () => {
    value(propose());
    const lesson = onlyLesson();
    value(approveLesson(store.context, lesson));
    value(pause(store.context, { factId: lesson, actor: "user" }));
    const project = findProjectById(store.database, projectA);
    if (project === undefined) throw new Error("no project");
    // A paused lesson is not in Me, so it is not asked about: it is kept.
    expect(planMakeSecret(store.database, project).lessonsInMe).toEqual([]);

    value(makeProjectSecret(store.context, projectA, "remove", []));

    expect(readFact(store.database, lesson)?.status).toBe("paused");
    expect(
      store.database.all("SELECT fact_id, project_id FROM lessons_kept_from WHERE fact_id = ?", [
        lesson,
      ]),
    ).toEqual([{ fact_id: lesson, project_id: projectA }]);
    value(resume(store.context, lesson));
    expect(lessonsInMe(store.database).byProject).toEqual([
      { projectId: projectA, name: "MV Client A", secret: true, lessons: 1 },
    ]);
  });

  it("gives no kept origin to a waiting lesson it cancels", () => {
    value(propose());
    const waiting = onlyLesson();
    value(makeProjectSecret(store.context, projectA, "keep", []));
    expect(
      store.count("SELECT count(*) AS n FROM lessons_kept_from WHERE fact_id = ?", [waiting]),
    ).toBe(0);
  });

  it("refuses an approval of a version other than the one shown", () => {
    value(propose());
    const lesson = onlyLesson();
    const shown = readLessonForReview(store.database, lesson)?.version ?? 0;
    value(editLessonText(store.context, lesson, "Cut on the first downbeat, never the intro."));
    expect(approveLesson(store.context, lesson, shown)).toEqual({
      kind: "error",
      error: { kind: "changed-since-shown" },
    });
    expect(readFact(store.database, lesson)?.status).toBe("pending");
    value(approveLesson(store.context, lesson, shown + 1));
    expect(readFact(store.database, lesson)?.status).toBe("current");
  });

  it("removes the lessons in Me when asked, and refuses when they changed meanwhile", () => {
    value(propose());
    const lesson = onlyLesson();
    value(approveLesson(store.context, lesson));

    expect(makeProjectSecret(store.context, projectA, "remove", [])).toEqual({
      kind: "error",
      error: { kind: "changed" },
    });
    expect(findProjectById(store.database, projectA)?.secret).toBe(false);

    expect(value(makeProjectSecret(store.context, projectA, "remove", [lesson]))).toMatchObject({
      removed: 1,
      kept: 0,
      cancelled: 0,
    });
    expect(readFact(store.database, lesson)?.status).toBe("rejected");
    // Its origin is kept, for an undo later; a removed lesson is not counted.
    expect(store.count("SELECT count(*) AS n FROM lessons_kept_from")).toBe(1);
    expect(lessonsInMe(store.database)).toEqual({ total: 0, byProject: [] });
    expect(makeProjectSecret(store.context, projectA, "keep", [])).toEqual({
      kind: "error",
      error: { kind: "no-change" },
    });
  });

  it("removes a lesson from Me with a reject op that undo reverses at a keyboard only", () => {
    value(propose());
    const lesson = onlyLesson();
    value(approveLesson(store.context, lesson));
    value(makeProjectSecret(store.context, projectA, "remove", [lesson]));
    const removal = lastOpOf(lesson);

    expect(undo(store.context, removal, BEFORE_CODE_UNDO)).toMatchObject({
      kind: "error",
      error: { kind: "raises-trust", lesson: true },
    });
    expect(readFact(store.database, lesson)?.status).toBe("rejected");
    value(undo(store.context, removal, LIBRARY_UNDO));

    expect(readFact(store.database, lesson)?.status).toBe("current");
    // Back in Me, it still says where it came from.
    expect(lessonsInMe(store.database)).toEqual({
      total: 1,
      byProject: [{ projectId: projectA, name: "MV Client A", secret: true, lessons: 1 }],
    });
  });

  it("never undoes the cancel of a waiting lesson, nor passes it to lomet undo", () => {
    value(propose());
    const lesson = onlyLesson();
    value(makeProjectSecret(store.context, projectA, "keep", []));
    const cancel = lastOpOf(lesson);

    for (const raiseTrust of ["refused", "allowed"] as const) {
      expect(undo(store.context, cancel, { raiseTrust, meCards: raiseTrust })).toEqual({
        kind: "error",
        error: { kind: "lesson-cancelled" },
      });
    }
    expect(readFact(store.database, lesson)?.status).toBe("rejected");
    // Cancelled, not discarded: another project may propose it again.
    value(makeProjectNotSecret(store.context, projectA));
    value(propose({ sourceIds: [b1], layer: { kind: "project", projectId: projectB } }));
    expect(pendingLessonIds(store.database)).toHaveLength(1);
  });

  it("asks again about a kept lesson when the project is made secret a second time", () => {
    value(propose());
    const lesson = onlyLesson();
    value(approveLesson(store.context, lesson));
    value(makeProjectSecret(store.context, projectA, "keep", [lesson]));
    value(makeProjectNotSecret(store.context, projectA));
    const project = findProjectById(store.database, projectA);
    if (project === undefined) throw new Error("no project");

    expect(planMakeSecret(store.database, project).lessonsInMe.map((fact) => fact.id)).toEqual([
      lesson,
    ]);
    expect(value(makeProjectSecret(store.context, projectA, "remove", [lesson])).removed).toBe(1);
    expect(readFact(store.database, lesson)?.status).toBe("rejected");
  });

  it("cancels every lesson waiting from it, two of them", () => {
    value(propose());
    value(propose({ text: "Send a short preview first", sourceIds: [a2] }));
    expect(value(makeProjectSecret(store.context, projectA, "keep", [])).cancelled).toBe(2);
    expect(countPendingLessons(store.database)).toBe(0);
  });

  it("keeps every project a kept lesson came from, and carries them to its replacement", () => {
    // The same lesson from A and from B, in Me.
    value(propose());
    value(propose({ sourceIds: [b1], layer: { kind: "project", projectId: projectB } }));
    const lesson = onlyLesson();
    value(approveLesson(store.context, lesson));
    value(makeProjectSecret(store.context, projectA, "keep", [lesson]));
    value(makeProjectSecret(store.context, projectB, "keep", [lesson]));
    expect(lessonsInMe(store.database).byProject.map((source) => source.name)).toEqual([
      "MV Client A",
      "Reel Coffee Shop",
    ]);

    // A not secret again proposes the lesson anew: the replacement keeps both origins.
    value(makeProjectNotSecret(store.context, projectA));
    value(propose());
    const [replacement = ""] = pendingLessonIds(store.database);
    value(approveLesson(store.context, replacement));

    expect(readFact(store.database, lesson)?.status).not.toBe("current");
    expect(lessonsInMe(store.database)).toEqual({
      total: 1,
      byProject: [
        { projectId: projectA, name: "MV Client A", secret: false, lessons: 1 },
        { projectId: projectB, name: "Reel Coffee Shop", secret: true, lessons: 1 },
      ],
    });
  });

  it("makes it not secret again, and then lessons may come from it", () => {
    value(makeProjectSecret(store.context, projectA, "keep", []));
    expect(propose()).toEqual({ kind: "error", error: { kind: "secret-project" } });
    expect(value(makeProjectNotSecret(store.context, projectA)).secret).toBe(false);
    expect(makeProjectNotSecret(store.context, projectA)).toEqual({
      kind: "error",
      error: { kind: "no-change" },
    });
    expect(value(propose())).toEqual({ kind: "new" });
  });
});

describe("private words and sensitive text", () => {
  it("finds a word or a phrase only as whole words", () => {
    expect(containsPrivateWord("Ask Client A first", "client a")).toBe(true);
    expect(containsPrivateWord("Ask Client Alpha first", "Client A")).toBe(false);
    expect(containsPrivateWord("ABC Studio's cut", "abc studio")).toBe(true);
    expect(containsPrivateWord("Ｓｏｍｃｈａｉ is late", "Somchai")).toBe(true);
    expect(containsPrivateWord("anything", "")).toBe(false);
  });

  // The limits docs/security.md and `lomet project --help` state: the word
  // spelled the same, as a whole word, and nothing more.
  it("misses other spellings, joined words, spaced letters and look-alike letters", () => {
    expect(containsPrivateWord("Pay with AcmePay", "Acme")).toBe(false);
    expect(containsPrivateWord("Both Acmes agreed", "Acme")).toBe(false);
    expect(containsPrivateWord("Ask A c m e first", "Acme")).toBe(false);
    // Cyrillic А and е in place of the Latin letters.
    expect(containsPrivateWord("Ask Аcmе first", "Acme")).toBe(false);
  });

  it("finds a Thai word inside Thai text, which has no spaces", () => {
    expect(containsPrivateWord("ส่งงานให้ลูกค้าเอก่อน", "ลูกค้าเอ")).toBe(true);
  });

  it("names a private word before a secret", () => {
    expect(lessonTextProblem("Somchai sk-abcdefghijklmnopqrstuvwxyz", ["Somchai"])).toEqual({
      kind: "private-word",
    });
    expect(lessonTextProblem("Plain advice", ["Somchai"])).toBeUndefined();
  });

  it("finds file paths but not URLs, fractions or and/or", () => {
    for (const text of [
      "/Users/me/x",
      "see ./src/app",
      "in ~/Work",
      "C:\\Users\\me",
      "C:/Users/somchai/app/config.ts",
      "\\\\server\\share",
    ]) {
      expect(findSensitive(text), text).toBe("path");
    }
    for (const text of ["https://example.com/a/b", "1/2 of the time", "and/or", "/ alone"]) {
      expect(findSensitive(text), text).toBeUndefined();
    }
  });

  it("finds relative paths but not dates, ratios or 24/7", () => {
    for (const text of [
      "Fix src/app/page.tsx first",
      "Render Work/mv-client-a/final.mov",
      "the file Work/final.mov",
    ]) {
      expect(findSensitive(text), text).toBe("path");
    }
    for (const text of [
      "and/or",
      "either/or.",
      "support 24/7",
      "24/7/365",
      "due 12/05/2026",
      "add 1/2.5 cups",
      "TCP/IP.",
      "see https://example.com/a/b.html",
    ]) {
      expect(findSensitive(text), text).toBeUndefined();
    }
  });

  it("checks long hostile text in linear time", () => {
    const long = "a".repeat(200_000);
    const slashes = "/a".repeat(100_000);
    const started = performance.now();
    containsPrivateWord(long, "a".repeat(50) + "b");
    findSensitive(`/${long}`);
    findSensitive(slashes.replaceAll("/", " /"));
    findSensitive(`~/${long}`);
    findSensitive(`\\\\${long}`);
    findSensitive("C:/ ".repeat(50_000));
    // The relative-path patterns: long parts with no path after them.
    findSensitive(`${long}/${long}/1`);
    findSensitive(`${long}/${long}`);
    findSensitive("a/1 ".repeat(50_000));
    findSensitive("1/".repeat(100_000));
    findSensitive(`${"a.".repeat(100_000)}/b`);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(2000));
  });
});
