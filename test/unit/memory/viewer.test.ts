// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// What `lomet view` and `lomet where` read, and the unwindowed
// auto-edit list behind `lomet changes`.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ME_ONLY } from "../../../src/memory/visible.js";
import { approve, pause, pin, reject } from "../../../src/memory/lifecycle.js";
import { autoEditItems, morningCard } from "../../../src/memory/morning.js";
import { remember } from "../../../src/memory/remember.js";
import { readViewerScreen } from "../../../src/memory/viewer.js";
import { sentCards } from "../../../src/memory/where.js";
import { DAY_MS, inferred, openTestStore, typed, value, type TestStore } from "./write-context.js";

let store: TestStore;

beforeEach(() => {
  store = openTestStore();
});

afterEach(() => {
  store.close();
});

function use(factId: string, client: string, channel: string, usedAt: string): void {
  store.write("INSERT INTO fact_uses (fact_id, client, channel, used_at) VALUES (?, ?, ?, ?)", [
    factId,
    client,
    channel,
    usedAt,
  ]);
}

describe("readViewerScreen", () => {
  it("keeps the pending queue apart from the cards in use", () => {
    const inUse = value(remember(store.context, typed("The team uses pnpm"))).factId;
    const guess = value(remember(store.context, inferred("The user likes tabs"))).factId;
    const rule = value(remember(store.context, typed("Never push to main", { kind: "rule" })));
    const screen = readViewerScreen(store.database);
    expect([screen.inUse.map((card) => card.id), screen.waiting.map((card) => card.id)]).toEqual([
      [inUse],
      [guess, rule.factId],
    ]);
  });

  it("lists pinned cards first, then the newest", () => {
    const older = value(remember(store.context, typed("The team uses pnpm"))).factId;
    const rule = value(remember(store.context, typed("Never push to main", { kind: "rule" })));
    value(approve(store.context, rule.factId));
    value(pin(store.context, rule.factId));
    const newer = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    expect(readViewerScreen(store.database).inUse.map((card) => card.id)).toEqual([
      rule.factId,
      newer,
      older,
    ]);
  });

  it("lists paused cards and counts the cards no longer in use", () => {
    const paused = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    value(pause(store.context, { factId: paused, actor: "user" }));
    const turnedDown = value(remember(store.context, inferred("The user likes tabs"))).factId;
    value(reject(store.context, turnedDown));
    const screen = readViewerScreen(store.database);
    expect([screen.paused.map((card) => card.id), screen.notInUse]).toEqual([
      [paused],
      { rejected: 1, superseded: 0, archived: 0 },
    ]);
  });

  it("shows a delete that is not finished", () => {
    store.write("INSERT INTO meta (key, value) VALUES ('purge_pending', ?)", [
      JSON.stringify({ at: store.isoNow(), ops: ["op1"], checkpoint: true, view: false }),
    ]);
    expect(readViewerScreen(store.database).pendingPurge).toEqual({
      at: store.isoNow(),
      ops: ["op1"],
      checkpoint: true,
      view: false,
      edited: [],
    });
  });
});

describe("sentCards", () => {
  it("lists which AI client was sent each card, most recently sent first", () => {
    const pnpm = value(remember(store.context, typed("The team uses pnpm"))).factId;
    const friday = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    value(remember(store.context, typed("Never sent anywhere")));
    use(pnpm, "claude-code", "mcp", "2026-11-26T01:00:00.000Z");
    use(pnpm, "claude-code", "mcp", "2026-11-26T02:00:00.000Z");
    use(pnpm, "claude-code", "hook", "2026-11-26T01:30:00.000Z");
    use(friday, "cursor", "mcp", "2026-11-26T03:00:00.000Z");
    expect(sentCards(store.database)).toEqual({
      cards: [
        {
          factId: friday,
          kind: "fact",
          status: "current",
          text: "We deploy on Fridays",
          sends: [
            { client: "cursor", channel: "mcp", times: 1, lastAt: "2026-11-26T03:00:00.000Z" },
          ],
          lastAt: "2026-11-26T03:00:00.000Z",
        },
        {
          factId: pnpm,
          kind: "fact",
          status: "current",
          text: "The team uses pnpm",
          sends: [
            { client: "claude-code", channel: "mcp", times: 2, lastAt: "2026-11-26T02:00:00.000Z" },
            {
              client: "claude-code",
              channel: "hook",
              times: 1,
              lastAt: "2026-11-26T01:30:00.000Z",
            },
          ],
          lastAt: "2026-11-26T02:00:00.000Z",
        },
      ],
      neverSent: 1,
    });
  });

  it("lists nothing and counts every card as never sent in a store without uses", () => {
    value(remember(store.context, typed("The team uses pnpm")));
    expect(sentCards(store.database)).toEqual({ cards: [], neverSent: 1 });
  });
});

describe("autoEditItems", () => {
  it("lists every change by Lomet or an AI client without a window, newest first", () => {
    const old = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    const oldPause = value(
      pause(store.context, { factId: old, actor: "ai:claude-code", layer: ME_ONLY }),
    );
    store.advance(3 * DAY_MS);
    const saved = value(remember(store.context, inferred("The user likes tabs"))).factId;
    const savedOp = store.database.get("SELECT id FROM ops WHERE fact_id = ?", [saved])?.id;
    const items = autoEditItems(store.database);
    expect([
      items.map((item) => item.opId),
      morningCard(store.database, Date.parse(store.isoNow())).items.map((item) => item.opId),
    ]).toEqual([[savedOp, oldPause.opId], [savedOp]]);
  });
});
