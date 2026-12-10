// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The morning card: changes Lomet or an AI client
// made in the last 24 hours, with undo ids, from the injected clock.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ME_ONLY } from "../../../src/memory/visible.js";
import { ok } from "../../../src/core/result.js";
import { approve, edit, pause, pin } from "../../../src/memory/lifecycle.js";
import { MORNING_WINDOW_MS, morningCard } from "../../../src/memory/morning.js";
import { undo } from "../../../src/memory/ops.js";
import { confirmDelete, issueDeleteCode } from "../../../src/memory/purge.js";
import { remember } from "../../../src/memory/remember.js";
import { sweep } from "../../../src/memory/sweep.js";
import { morningCardLines } from "../../../src/messages.js";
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

let store: TestStore;

beforeEach(() => {
  store = openTestStore();
});

afterEach(() => {
  store.close();
});

function card(): ReturnType<typeof morningCard> {
  return morningCard(store.database, store.context.nowMs());
}

function lastOpId(type: string): string {
  const id = store.database.get("SELECT id FROM ops WHERE type = ? ORDER BY id DESC LIMIT 1", [
    type,
  ])?.id;
  if (typeof id !== "string") throw new Error(`no ${type} op`);
  return id;
}

function aiPause(factId: string): string {
  return value(pause(store.context, { factId, actor: "ai:claude-code", layer: ME_ONLY })).opId;
}

describe("morningCard", () => {
  it("morning card lists last-day auto-edits with undo ids", () => {
    const stale = value(remember(store.context, inferred("Maybe the team uses Bun"))).factId;
    const kept = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    store.advance(31 * DAY_MS);
    value(sweep(store.context));
    const archiveOpId = lastOpId("archive");
    store.advance(HOUR_MS);
    const pauseOpId = aiPause(kept);
    store.advance(HOUR_MS);
    const saved = {
      factId: value(remember(store.context, inferred("The user likes tabs"))).factId,
      opId: lastOpId("remember"),
    };
    store.advance(HOUR_MS);

    expect(card().items).toEqual([
      {
        opId: saved.opId,
        at: "2026-12-27T05:00:00.000Z",
        actor: "ai:claude-code",
        type: "remember",
        card: {
          kind: "card",
          factId: saved.factId,
          text: "The user likes tabs",
          cardKind: "fact",
          status: "pending",
          pinned: false,
        },
        undo: { kind: "undo-id", opId: saved.opId },
      },
      {
        opId: pauseOpId,
        at: "2026-12-27T04:00:00.000Z",
        actor: "ai:claude-code",
        type: "pause",
        card: {
          kind: "card",
          factId: kept,
          text: "We deploy on Fridays",
          cardKind: "fact",
          status: "paused",
          pinned: false,
        },
        undo: { kind: "undo-id", opId: pauseOpId },
      },
      {
        opId: archiveOpId,
        at: "2026-12-27T03:00:00.000Z",
        actor: "system",
        type: "archive",
        card: {
          kind: "card",
          factId: stale,
          text: "Maybe the team uses Bun",
          cardKind: "fact",
          status: "archived",
          pinned: false,
        },
        undo: { kind: "undo-id", opId: archiveOpId },
      },
    ]);
  });

  it("morning card is empty and quiet when nothing changed", () => {
    const factId = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    value(edit(store.context, { factId, text: "We deploy on Thursdays" }));
    value(pin(store.context, factId));
    const quiet = card();
    expect(quiet.items).toEqual([]);
    expect(morningCardLines(quiet, 20)).toEqual([]);
  });

  it("leaves out changes the user made", () => {
    const factId = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    const pauseOpId = aiPause(factId);
    value(undo(store.context, pauseOpId, LIBRARY_UNDO));
    expect(card().items.map((item) => item.opId)).toEqual([pauseOpId]);
  });

  it("leaves out a change made exactly 24 hours ago and keeps one made just after", () => {
    const first = value(remember(store.context, typed("First"))).factId;
    const second = value(remember(store.context, typed("Second"))).factId;
    aiPause(first);
    store.advance(1);
    const recentOpId = aiPause(second);
    store.advance(MORNING_WINDOW_MS - 1);
    expect(card().items.map((item) => item.opId)).toEqual([recentOpId]);
  });

  it("leaves out a change stamped after now", () => {
    const factId = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    store.advance(HOUR_MS);
    aiPause(factId);
    store.advance(-HOUR_MS);
    expect(card().items).toEqual([]);
  });

  it("lists the newest change first, by time and then by op id", () => {
    const first = value(remember(store.context, typed("First"))).factId;
    const second = value(remember(store.context, typed("Second"))).factId;
    const earlier = aiPause(first);
    const later = aiPause(second);
    expect(card().items.map((item) => item.opId)).toEqual([later, earlier]);
  });

  it("says a change was undone instead of giving its undo id", () => {
    const factId = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    const pauseOpId = aiPause(factId);
    const undoOpId = value(undo(store.context, pauseOpId, LIBRARY_UNDO)).opId;
    expect(card().items[0]?.undo).toEqual({ kind: "undone", undoneBy: undoOpId });
  });

  it("shows a deleted card by id only, with no undo, and never its text", () => {
    const factId = value(remember(store.context, typed("The vault code is 4417"))).factId;
    aiPause(factId);
    const issued = value(issueDeleteCode(store.deleteContext, factId, new Map()));
    value(confirmDelete(store.context, factId, issued.code, () => ok(undefined)));
    const quietCard = card();
    expect(quietCard.items.map((item) => [item.card, item.undo])).toEqual([
      [{ kind: "deleted", factId }, { kind: "not-undoable" }],
    ]);
    expect(morningCardLines(quietCard, 20).join("\n")).not.toContain("4417");
  });

  it("marks an op that names no card", () => {
    store.write(
      "INSERT INTO ops (id, at, actor, type, fact_id, before_json, after_json) VALUES ('OP1', ?, 'system', 'archive', NULL, NULL, NULL)",
      [store.isoNow()],
    );
    expect(card().items).toEqual([
      {
        opId: "OP1",
        at: store.isoNow(),
        actor: "system",
        type: "archive",
        card: { kind: "none" },
        undo: { kind: "not-undoable" },
      },
    ]);
  });

  it("reports a pinned rule an AI paused as pinned", () => {
    const factId = value(
      remember(store.context, typed("Never push to main", { kind: "rule" })),
    ).factId;
    value(approve(store.context, factId));
    value(pin(store.context, factId));
    aiPause(factId);
    expect(card().items[0]?.card).toMatchObject({ cardKind: "rule", pinned: true });
  });
});
