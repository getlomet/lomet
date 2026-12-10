// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The ask-back box: at most 3 questions per local
// day by the injected clock and time zone, overflow held without repeat
// reminders, markdown edits never counted, and answers that go through the
// lifecycle.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  answerAskItem,
  applyAskAnswer,
  DAILY_QUESTION_CAP,
  localDay,
  openAskBox,
  usableTimeZone,
  readAskItem,
  type AskBox,
  type AskItemRead,
} from "../../../src/memory/ask-back.js";
import { approve, edit, pause, pin, reject } from "../../../src/memory/lifecycle.js";
import { queueMarkdownEdits, type QueueClock } from "../../../src/memory/markdown-view-store.js";
import { undo } from "../../../src/memory/ops.js";
import { ME_ONLY, readAiVisibleFact } from "../../../src/memory/visible.js";
import { confirmDelete, issueDeleteCode, planDelete } from "../../../src/memory/purge.js";
import { correct, remember, type CorrectInput } from "../../../src/memory/remember.js";
import { PENDING_ARCHIVE_MS, sweep } from "../../../src/memory/sweep.js";
import { ok } from "../../../src/core/result.js";
import { icuSegmenter } from "../search/test-segmenter.js";
import {
  DAY_MS,
  HOUR_MS,
  inferred,
  openTestStore,
  typed,
  value,
  type TestStore,
  LIBRARY_UNDO,
} from "./write-context.js";

const BANGKOK = "Asia/Bangkok";

let store: TestStore;

beforeEach(() => {
  store = openTestStore();
});

afterEach(() => {
  store.close();
});

/** A pending card an AI inferred; each one is a second newer than the last. */
function pendingCard(text: string): string {
  store.advance(1000);
  return value(remember(store.context, inferred(text))).factId;
}

function pendingCards(count: number): readonly string[] {
  return Array.from({ length: count }, (_, index) => pendingCard(`pending card ${String(index)}`));
}

function markdownEdit(text: string): string {
  store.advance(1000);
  const outcome = store.database.writeTransaction(() =>
    queueMarkdownEdits(
      store.database,
      [{ kind: "add", page: "topics/global.md", factKind: "fact", scope: "global", text }],
      queueClock(),
    ),
  );
  expect(value(outcome)).toBe(1);
  const row = store.database.get(
    "SELECT id FROM facts WHERE origin = 'markdown_edit' AND text = ?",
    [text],
  );
  if (typeof row?.id !== "string") throw new Error("markdown edit not queued");
  return row.id;
}

function queueClock(): QueueClock {
  return { now: () => store.isoNow(), newId: store.context.newId, segmenter: icuSegmenter };
}

/** The user rewrites the current card `target` in the markdown view; returns the change's id. */
function markdownChange(target: string, text: string): string {
  store.advance(1000);
  const card = readAiVisibleFact(store.database, ME_ONLY, target);
  if (card === undefined) throw new Error("target not visible");
  value(
    store.database.writeTransaction(() =>
      queueMarkdownEdits(
        store.database,
        [{ kind: "change", page: "topics/global.md", target: card, text }],
        queueClock(),
      ),
    ),
  );
  const row = store.database.get(
    "SELECT id FROM facts WHERE origin = 'markdown_edit' AND text = ?",
    [text],
  );
  if (typeof row?.id !== "string") throw new Error("markdown change not queued");
  return row.id;
}

function read(factId: string): AskItemRead {
  return value(readAskItem(store.context, factId));
}

function opCount(): number {
  return store.count("SELECT count(*) AS n FROM ops");
}

function aiCorrection(factId: string, text: string): CorrectInput {
  return {
    factId,
    text,
    origin: "user_stated",
    actor: "ai:claude-code",
    quote: "a quote no prompt holds",
    sourceRef: null,
    layer: ME_ONLY,
  };
}

function open(timeZone = BANGKOK): AskBox {
  return value(openAskBox(store.context, timeZone));
}

function ids(items: AskBox["questions"]): readonly string[] {
  return items.map((item) => item.factId);
}

describe("the daily cap", () => {
  it("shows at most three questions per day", () => {
    const cards = pendingCards(5);

    const box = open();

    expect(DAILY_QUESTION_CAP).toBe(3);
    expect(ids(box.questions)).toEqual(cards.slice(0, 3));
    expect(box.askedToday).toBe(3);
    expect(ids(box.waiting)).toEqual(cards.slice(3));
    expect(store.count("SELECT count(*) AS n FROM ask_log")).toBe(3);
  });

  it("does not count markdown edits toward the cap", () => {
    const edits = [markdownEdit("We ship on Tuesdays"), markdownEdit("Use tabs in Go files")];
    const cards = pendingCards(4);

    const box = open();

    expect(ids(box.edits)).toEqual(edits);
    expect(ids(box.questions)).toEqual(cards.slice(0, 3));
    expect(box.askedToday).toBe(3);
    expect(ids(box.waiting)).toEqual(cards.slice(3));
    expect(
      store.count(
        "SELECT count(*) AS n FROM ask_log JOIN facts ON facts.id = ask_log.fact_id WHERE origin = 'markdown_edit'",
      ),
    ).toBe(0);
  });

  it("holds overflow without repeating reminders", () => {
    const cards = pendingCards(5);

    const first = open();
    store.advance(HOUR_MS);
    const sameDay = open();
    store.advance(DAY_MS);
    const nextDay = open();
    store.advance(DAY_MS);
    const dayAfter = open();

    // The same day shows the same three, and asks nothing new.
    expect(ids(sameDay.questions)).toEqual(ids(first.questions));
    expect(sameDay.askedToday).toBe(3);
    // The next day asks only the two held back, never the first three again.
    expect(ids(nextDay.questions)).toEqual(cards.slice(3));
    expect(nextDay.askedToday).toBe(2);
    expect(ids(nextDay.waiting)).toEqual(cards.slice(0, 3));
    // Then nothing is asked, and all five still wait in the box.
    expect(dayAfter.questions).toEqual([]);
    expect(dayAfter.askedToday).toBe(0);
    expect(ids(dayAfter.waiting)).toEqual(cards);
    expect(store.count("SELECT count(*) AS n FROM ask_log")).toBe(5);
  });

  it("counts a question answered today toward today's cap", () => {
    const cards = pendingCards(5);
    const [first] = open().questions;
    if (first === undefined) throw new Error("no question");
    value(answerAskItem(store.context, first.factId, "no"));

    const reopened = open();

    expect(reopened.askedToday).toBe(3);
    expect(ids(reopened.questions)).toEqual(cards.slice(1, 3));
    expect(ids(reopened.waiting)).toEqual(cards.slice(3));
  });

  it("fills free slots later the same day with new cards", () => {
    pendingCard("first card");
    expect(open().askedToday).toBe(1);
    const later = pendingCards(3);

    const reopened = open();

    expect(reopened.askedToday).toBe(3);
    expect(ids(reopened.questions).slice(1)).toEqual(later.slice(0, 2));
    expect(ids(reopened.waiting)).toEqual(later.slice(2));
  });

  it("counts the cap by the local day of the time zone, not the UTC day", () => {
    const cards = pendingCards(5);
    expect(ids(open(BANGKOK).questions)).toEqual(cards.slice(0, 3));
    // 2026-11-26T17:30Z: still the 26th in UTC, already the 27th in Bangkok.
    store.advance(14 * HOUR_MS + 30 * 60 * 1000);

    expect(open("UTC").questions.length).toBe(3);
    expect(open("UTC").askedToday).toBe(3);
    expect(ids(open(BANGKOK).questions)).toEqual(cards.slice(3));
  });

  it("refuses a time zone Intl does not know and asks nothing", () => {
    pendingCards(1);

    expect(openAskBox(store.context, "Not/AZone")).toEqual({
      kind: "error",
      error: { kind: "invalid-time-zone", timeZone: "Not/AZone" },
    });
    expect(store.count("SELECT count(*) AS n FROM ask_log")).toBe(0);
  });

  it("never asks about an archived card", () => {
    pendingCard("old pending card");
    store.advance(PENDING_ARCHIVE_MS + DAY_MS);
    value(sweep(store.context));

    const box = open();

    expect(box.questions).toEqual([]);
    expect(box.waiting).toEqual([]);
  });

  it("shows nothing and logs nothing when the box is empty", () => {
    value(remember(store.context, typed("We use pnpm")));

    expect(open()).toEqual({
      today: "2026-11-26",
      cap: 3,
      questions: [],
      askedToday: 0,
      waiting: [],
      edits: [],
    });
  });
});

describe("the order of questions", () => {
  it("asks about unclear cards, then corrections, then rules, then other cards", () => {
    const plain = pendingCard("A plain pending card");
    const rule = value(
      remember(store.context, typed("Never push to main", { kind: "rule" })),
    ).factId;
    const original = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    value(edit(store.context, { factId: original, text: "We deploy on Fridays at noon" }));
    const correction = value(
      correct(store.context, aiCorrection(original, "We deploy on Thursdays")),
    ).factId;
    const unclear = pendingCard("Two sources disagree on this");
    store.write("UPDATE facts SET status = 'unclear' WHERE id = ?", [unclear]);

    const box = open();

    expect(box.questions.map((item) => [item.factId, item.question])).toEqual([
      [unclear, "unclear"],
      [correction, "correction"],
      [rule, "rule"],
    ]);
    expect(box.waiting.map((item) => [item.factId, item.question])).toEqual([[plain, "pending"]]);
    expect(box.questions[1]?.replaces).toEqual({
      factId: original,
      text: "We deploy on Fridays at noon",
    });
  });

  it("names no card to replace when the original was edited since the correction", () => {
    const original = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    const correction = value(
      correct(store.context, aiCorrection(original, "We deploy on Thursdays")),
    ).factId;
    value(edit(store.context, { factId: original, text: "We deploy on Fridays at noon" }));

    expect(open().questions[0]).toMatchObject({ factId: correction, replaces: null });
  });

  it("names no card to replace when the original is no longer current", () => {
    const original = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    const correction = value(
      correct(store.context, aiCorrection(original, "We deploy on Thursdays")),
    ).factId;
    value(pause(store.context, { factId: original, actor: "user" }));

    const [item] = open().questions;

    expect(item).toMatchObject({ factId: correction, question: "correction", replaces: null });
  });

  it("keeps the source of a card from a tool", () => {
    store.advance(1000);
    value(
      remember(
        store.context,
        inferred("The API limit is 100 requests", {
          origin: "tool",
          sourceRef: "https://example.test/limits",
        }),
      ),
    );

    expect(open().questions[0]).toMatchObject({
      origin: "tool",
      sourceRef: "https://example.test/limits",
    });
  });
});

describe("answering", () => {
  it("makes a pending card current on yes", () => {
    const card = pendingCard("We use pnpm");

    const answered = value(answerAskItem(store.context, card, "yes"));

    expect(answered).toMatchObject({ factId: card, answer: "yes", replacedId: null });
    expect(store.fact(card)).toMatchObject({ status: "current", confidence: 0.95 });
  });

  it("turns a card down on no and keeps it, hidden", () => {
    const card = pendingCard("We use yarn");

    const answered = value(answerAskItem(store.context, card, "no"));

    expect(answered.answer).toBe("no");
    expect(store.fact(card).status).toBe("rejected");
    expect(
      store.count("SELECT count(*) AS n FROM ops WHERE id = ? AND type = 'reject'", [
        answered.opId,
      ]),
    ).toBe(1);
  });

  it("makes an unclear card current on yes", () => {
    const card = pendingCard("Two sources disagree on this");
    store.write("UPDATE facts SET status = 'unclear' WHERE id = ?", [card]);

    value(answerAskItem(store.context, card, "yes"));

    expect(store.fact(card).status).toBe("current");
  });

  it("swaps a correction in for its original in one step on yes", () => {
    const original = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    const correction = value(
      correct(store.context, aiCorrection(original, "We deploy on Thursdays")),
    ).factId;

    const answered = value(answerAskItem(store.context, correction, "yes"));

    expect(answered.replacedId).toBe(original);
    expect(store.fact(correction).status).toBe("current");
    expect(store.fact(original).status).toBe("superseded");
    expect(store.count("SELECT count(*) AS n FROM ops WHERE id = ?", [answered.opId])).toBe(1);
  });

  it("refuses the second of two corrections of the same card with a typed error", () => {
    const original = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    const first = value(correct(store.context, aiCorrection(original, "Thursdays"))).factId;
    const second = value(correct(store.context, aiCorrection(original, "Mondays"))).factId;
    value(answerAskItem(store.context, first, "yes"));

    expect(answerAskItem(store.context, second, "yes")).toEqual({
      kind: "error",
      error: { kind: "correction-stale", reason: "not-current" },
    });
    expect(store.fact(second).status).toBe("pending");
    expect(
      store.count("SELECT count(*) AS n FROM facts WHERE status = 'current' AND id IN (?, ?, ?)", [
        original,
        first,
        second,
      ]),
    ).toBe(1);
  });

  it("refuses a correction whose original was edited, and writes nothing", () => {
    const original = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    const correction = value(correct(store.context, aiCorrection(original, "Thursdays"))).factId;
    value(edit(store.context, { factId: original, text: "We deploy on Fridays at noon" }));
    const opsBefore = store.count("SELECT count(*) AS n FROM ops");

    expect(answerAskItem(store.context, correction, "yes")).toEqual({
      kind: "error",
      error: { kind: "correction-stale", reason: "edited" },
    });
    expect(store.count("SELECT count(*) AS n FROM ops")).toBe(opsBefore);
  });

  it.each([
    ["a missing card", "01JZZZZZZZZZZZZZZZZZZZZZZZ"],
    ["a current card", "current"],
    ["an answered card", "answered"],
  ])("refuses %s as not in the box", (_, which) => {
    const current = value(remember(store.context, typed("We use pnpm"))).factId;
    const answered = pendingCard("We use bun");
    value(answerAskItem(store.context, answered, "no"));
    const factId = which === "current" ? current : which === "answered" ? answered : which;
    const opsBefore = store.count("SELECT count(*) AS n FROM ops");

    expect(answerAskItem(store.context, factId, "yes")).toEqual({
      kind: "error",
      error: { kind: "not-in-box" },
    });
    expect(store.count("SELECT count(*) AS n FROM ops")).toBe(opsBefore);
  });

  it("does not leave the original current when a markdown change is approved", () => {
    const target = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    const change = markdownChange(target, "We deploy on Thursdays");
    const [item] = open().edits;

    expect(item).toMatchObject({
      factId: change,
      question: "markdown-change",
      replaces: { factId: target, text: "We deploy on Fridays" },
    });
    const answered = value(answerAskItem(store.context, change, "yes"));

    expect(answered.replacedId).toBe(target);
    expect([store.fact(target).status, store.fact(change).status]).toEqual([
      "superseded",
      "current",
    ]);
    expect(store.fact(change).confidence).toBe(0.95);
    expect(
      store.count(
        "SELECT count(*) AS n FROM edges WHERE from_id = ? AND to_id = ? AND type = 'supersedes'",
        [change, target],
      ),
    ).toBe(1);
    expect(store.count("SELECT count(*) AS n FROM ops WHERE id = ?", [answered.opId])).toBe(1);
  });

  it("carries the pin of the card a markdown change replaces", () => {
    const target = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    value(pin(store.context, target));
    const change = markdownChange(target, "We deploy on Thursdays");

    value(answerAskItem(store.context, change, "yes"));

    expect([store.fact(target).pinned, store.fact(change).pinned]).toEqual([true, true]);
  });

  it("puts both cards back when the yes to a markdown change is undone", () => {
    const target = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    const change = markdownChange(target, "We deploy on Thursdays");
    const answered = value(answerAskItem(store.context, change, "yes"));

    value(undo(store.context, answered.opId, LIBRARY_UNDO));

    expect([store.fact(target).status, store.fact(change).status]).toEqual(["current", "pending"]);
    expect(store.count("SELECT count(*) AS n FROM edges WHERE type = 'supersedes'")).toBe(0);
  });

  it("answers a card waiting beyond today's questions", () => {
    const cards = pendingCards(4);
    open();
    const overflow = cards[3];
    if (overflow === undefined) throw new Error("no fourth card");

    value(answerAskItem(store.context, overflow, "yes"));

    expect(store.fact(overflow).status).toBe("current");
    expect(open().waiting).toEqual([]);
  });

  it("reports a store failure as a value", () => {
    const card = pendingCard("We use pnpm");
    const failing = {
      ...store.context,
      database: {
        ...store.database,
        writeTransaction: () =>
          ({
            kind: "error",
            error: { kind: "sqlite-error", errcode: 5, errstr: "busy", message: "busy" },
          }) as const,
      },
    };

    expect(answerAskItem(failing, card, "no")).toMatchObject({
      kind: "error",
      error: { kind: "store" },
    });
    expect(openAskBox(failing, BANGKOK)).toMatchObject({
      kind: "error",
      error: { kind: "store" },
    });
  });
});

describe("a yes re-checks what was read, inside the transaction that applies it", () => {
  function setUpChange(): { readonly target: string; readonly change: string } {
    const target = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    return { target, change: markdownChange(target, "We deploy on Thursdays") };
  }

  it("refuses a markdown change whose card was edited between read and apply", () => {
    const { target, change } = setUpChange();
    const before = read(change);
    value(edit(store.context, { factId: target, text: "We deploy on Fridays at noon" }));
    const opsBefore = opCount();

    expect(applyAskAnswer(store.context, before, "yes")).toEqual({
      kind: "error",
      error: { kind: "change-stale", reason: "edited" },
    });
    expect(opCount()).toBe(opsBefore);
    expect([store.fact(target).status, store.fact(change).status]).toEqual(["current", "pending"]);
    expect(store.fact(target).text).toBe("We deploy on Fridays at noon");
  });

  it("refuses a markdown change whose card was paused between read and apply", () => {
    const { target, change } = setUpChange();
    const before = read(change);
    value(pause(store.context, { factId: target, actor: "ai:claude-code", layer: ME_ONLY }));
    const opsBefore = opCount();

    expect(applyAskAnswer(store.context, before, "yes")).toEqual({
      kind: "error",
      error: { kind: "change-stale", reason: "not-current" },
    });
    expect(opCount()).toBe(opsBefore);
    expect([store.fact(target).status, store.fact(change).status]).toEqual(["paused", "pending"]);
  });

  it("refuses a markdown change whose card was edited after the view sync read the edit", () => {
    const { target, change } = setUpChange();
    store.advance(60_000);
    value(edit(store.context, { factId: target, text: "We deploy on Fridays at noon" }));
    const opsBefore = opCount();

    expect(open().edits).toMatchObject([{ factId: change, replaces: null }]);
    expect(answerAskItem(store.context, change, "yes")).toEqual({
      kind: "error",
      error: { kind: "change-stale", reason: "edited" },
    });
    expect(opCount()).toBe(opsBefore);
    expect(store.fact(target).text).toBe("We deploy on Fridays at noon");
  });

  it("counts an edit in the same millisecond as the queueing as after it", () => {
    const target = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    const change = markdownChange(target, "We deploy on Thursdays");
    value(edit(store.context, { factId: target, text: "We deploy on Fridays at noon" }));

    expect(answerAskItem(store.context, change, "yes")).toEqual({
      kind: "error",
      error: { kind: "change-stale", reason: "edited" },
    });
  });

  it("takes a markdown change whose card was edited before the view sync read the edit", () => {
    const target = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    store.advance(1000);
    value(edit(store.context, { factId: target, text: "We deploy on Fridays at noon" }));
    const change = markdownChange(target, "We deploy on Thursdays at noon");

    expect(open().edits).toMatchObject([
      { factId: change, replaces: { factId: target, text: "We deploy on Fridays at noon" } },
    ]);
    expect(value(answerAskItem(store.context, change, "yes")).replacedId).toBe(target);
    expect(store.fact(change).status).toBe("current");
  });

  it("refuses, as a guard, a read whose rewritten card id no longer exists", () => {
    // A permanent delete takes the change with its card, so only a read
    // taken by hand can name a card that is gone; the guard still holds.
    const { change } = setUpChange();
    const before = read(change);
    const opsBefore = opCount();

    expect(
      applyAskAnswer(
        store.context,
        { ...before, rewrites: { factId: "01JZZZZZZZZZZZZZZZZZZZZZZZ", version: 1 } },
        "yes",
      ),
    ).toEqual({ kind: "error", error: { kind: "change-stale", reason: "deleted" } });
    expect(opCount()).toBe(opsBefore);
    expect(store.fact(change).status).toBe("pending");
  });

  it("refuses a card that was edited between read and apply", () => {
    const card = pendingCard("The user likes short answers");
    const before = read(card);
    value(edit(store.context, { factId: card, text: "The user likes long answers" }));
    const opsBefore = opCount();

    expect(applyAskAnswer(store.context, before, "yes")).toEqual({
      kind: "error",
      error: { kind: "card-changed" },
    });
    expect(opCount()).toBe(opsBefore);
    expect(store.fact(card).status).toBe("pending");
  });

  it("refuses a correction whose original was paused between read and apply", () => {
    const original = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    const correction = value(correct(store.context, aiCorrection(original, "Thursdays"))).factId;
    const before = read(correction);
    value(pause(store.context, { factId: original, actor: "user" }));
    const opsBefore = opCount();

    expect(applyAskAnswer(store.context, before, "yes")).toEqual({
      kind: "error",
      error: { kind: "correction-stale", reason: "not-current" },
    });
    expect(opCount()).toBe(opsBefore);
    expect(store.fact(correction).status).toBe("pending");
  });

  it("refuses a card answered by another process between read and apply", () => {
    const card = pendingCard("The user likes short answers");
    const before = read(card);
    value(reject(store.context, card));

    expect(applyAskAnswer(store.context, before, "yes")).toEqual({
      kind: "error",
      error: { kind: "not-in-box" },
    });
    expect(store.fact(card).status).toBe("rejected");
  });

  it("refuses to read a card that is not in the box", () => {
    const current = value(remember(store.context, typed("We use pnpm"))).factId;

    expect(readAskItem(store.context, current)).toEqual({
      kind: "error",
      error: { kind: "not-in-box" },
    });
  });
});

describe("permanent delete", () => {
  const SECRET_TEXT = "The vault phrase is Zebra-Quokka-7Hx9";

  function cardsHolding(text: string): number {
    return store.count("SELECT count(*) AS n FROM facts WHERE instr(text, ?) > 0", [text]);
  }

  function deleteCard(factId: string): void {
    const issued = value(issueDeleteCode(store.deleteContext, factId, new Map()));
    value(confirmDelete(store.context, factId, issued.code, () => ok(undefined)));
  }

  it("removes the card's ask log row with the card", () => {
    const card = pendingCard("a secret the user deletes");
    open();
    expect(store.count("SELECT count(*) AS n FROM ask_log WHERE fact_id = ?", [card])).toBe(1);

    deleteCard(card);

    expect(store.count("SELECT count(*) AS n FROM ask_log")).toBe(0);
  });

  it("puts a pending markdown change of the card in the delete plan, unasked", () => {
    const target = value(remember(store.context, typed(SECRET_TEXT))).factId;
    const change = markdownChange(target, `${SECRET_TEXT}, rotated`);

    const plan = planDelete(store.database, target);

    expect(plan?.cards.map((card) => card.id)).toEqual([target, change]);
    expect(plan?.places).toEqual([]);
  });

  it("deletes a pending markdown change with its card, so a yes cannot bring the text back", () => {
    const target = value(remember(store.context, typed(SECRET_TEXT))).factId;
    const change = markdownChange(target, `${SECRET_TEXT}, rotated`);
    const readBeforeDelete = read(change);

    deleteCard(target);

    expect(answerAskItem(store.context, change, "yes")).toEqual({
      kind: "error",
      error: { kind: "not-in-box" },
    });
    expect(applyAskAnswer(store.context, readBeforeDelete, "yes")).toEqual({
      kind: "error",
      error: { kind: "not-in-box" },
    });
    expect(cardsHolding("Zebra-Quokka")).toBe(0);
    expect(
      store.count("SELECT count(*) AS n FROM episodes WHERE instr(content, 'Zebra-Quokka') > 0"),
    ).toBe(0);
    expect(open().edits).toEqual([]);
  });

  it("deletes a turned-down markdown change too, so an undo cannot make it pending again", () => {
    const target = value(remember(store.context, typed(SECRET_TEXT))).factId;
    const change = markdownChange(target, `${SECRET_TEXT}, rotated`);
    const turnedDown = value(answerAskItem(store.context, change, "no"));

    deleteCard(target);

    expect(cardsHolding("Zebra-Quokka")).toBe(0);
    expect(undo(store.context, turnedDown.opId, LIBRARY_UNDO)).toMatchObject({ kind: "error" });
    expect(open().edits).toEqual([]);
  });

  it("asks about an approved markdown change instead of deleting it unasked", () => {
    const target = value(remember(store.context, typed(SECRET_TEXT))).factId;
    const change = markdownChange(target, "The vault phrase changed");
    value(answerAskItem(store.context, change, "yes"));

    const plan = planDelete(store.database, target);

    expect(plan?.cards.map((card) => card.id)).toEqual([target]);
    expect(plan?.places.map(({ place }) => place.ref)).toEqual([`card:${change}`]);
  });

  it("asks about a markdown change approved without a swap instead of deleting it unasked", () => {
    const target = value(remember(store.context, typed(SECRET_TEXT))).factId;
    const change = markdownChange(target, "The vault phrase changed");
    value(approve(store.context, change));

    const plan = planDelete(store.database, target);

    expect(store.fact(target).status).toBe("current");
    expect(plan?.cards.map((card) => card.id)).toEqual([target]);
    expect(plan?.places.map(({ place }) => place.ref)).toEqual([`card:${change}`]);
  });

  it("asks about the card a pending markdown change rewrites when the change is deleted", () => {
    const target = value(remember(store.context, typed(SECRET_TEXT))).factId;
    const change = markdownChange(target, `${SECRET_TEXT}, rotated`);

    const plan = planDelete(store.database, change);

    expect(plan?.cards.map((card) => card.id)).toEqual([change]);
    expect(plan?.places.map(({ place }) => place.ref)).toEqual([`card:${target}`]);
  });

  it("refuses the confirm when a markdown change of the card was queued after the code", () => {
    const target = value(remember(store.context, typed(SECRET_TEXT))).factId;
    const issued = value(issueDeleteCode(store.deleteContext, target, new Map()));
    const change = markdownChange(target, `${SECRET_TEXT}, rotated`);

    expect(confirmDelete(store.context, target, issued.code, () => ok(undefined))).toEqual({
      kind: "error",
      error: { kind: "plan-changed" },
    });
    expect([store.fact(target).status, store.fact(change).status]).toEqual(["current", "pending"]);
  });

  it("deletes the markdown changes of every card in the plan", () => {
    const original = value(remember(store.context, typed(SECRET_TEXT))).factId;
    const correction = value(
      correct(store.context, {
        factId: original,
        text: `${SECRET_TEXT} again`,
        origin: "user_typed",
        actor: "user",
        quote: null,
        sourceRef: null,
        layer: ME_ONLY,
      }),
    ).factId;
    const change = markdownChange(correction, `${SECRET_TEXT} again, rotated`);
    const answers = new Map([[`card:${original}`, true]]);
    const issued = value(issueDeleteCode(store.deleteContext, correction, answers));

    expect(issued.plan.cards.map((card) => card.id)).toEqual([correction, change, original]);
    value(confirmDelete(store.context, correction, issued.code, () => ok(undefined)));
    expect(cardsHolding("Zebra-Quokka")).toBe(0);
  });
});

describe("localDay", () => {
  it.each([
    [Date.UTC(2026, 10, 26, 16, 59), "Asia/Bangkok", "2026-11-26"],
    [Date.UTC(2026, 10, 26, 17, 0), "Asia/Bangkok", "2026-11-27"],
    [Date.UTC(2026, 10, 26, 3, 0), "America/Los_Angeles", "2026-11-25"],
    [Date.UTC(2026, 10, 26, 3, 0), "UTC", "2026-11-26"],
  ])("gives the calendar day at %i in %s", (ms, zone, day) => {
    expect(localDay(ms, zone)).toBe(day);
  });

  it("returns undefined for an unknown time zone", () => {
    expect(localDay(0, "Mars/Olympus")).toBeUndefined();
  });
});

describe("usableTimeZone", () => {
  it("keeps a zone Intl knows", () => {
    expect(usableTimeZone("Asia/Bangkok")).toBe("Asia/Bangkok");
  });

  it.each([["Etc/Unknown"], ["Mars/Olympus"], [undefined]])(
    "falls back to UTC for %s, as Windows reports an unknown TZ",
    (reported) => {
      expect(usableTimeZone(reported)).toBe("UTC");
    },
  );
});
