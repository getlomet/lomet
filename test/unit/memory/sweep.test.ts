// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The sweep on open (docs/memory-design.md sections 2 and 3).

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listAutoEdits, undo } from "../../../src/memory/ops.js";
import { remember } from "../../../src/memory/remember.js";
import { PENDING_ARCHIVE_MS, PURGE_GATE_CLEARED_KEY, sweep } from "../../../src/memory/sweep.js";
import {
  DAY_MS,
  HOUR_MS,
  inferred,
  openTestStore,
  recordPrompt,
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

function pendingCard(text: string): string {
  return value(remember(store.context, inferred(text))).factId;
}

describe("sweep", () => {
  it("archives pending items after 30 days without deleting them", () => {
    const oldId = pendingCard("The user likes tea");
    store.advance(DAY_MS);
    const youngId = pendingCard("The user likes coffee");
    const currentId = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    store.advance(PENDING_ARCHIVE_MS);

    const swept = value(sweep(store.context));

    expect(swept.archivedIds).toEqual([oldId]);
    expect([oldId, youngId, currentId].map((id) => store.fact(id).status)).toEqual([
      "archived",
      "pending",
      "current",
    ]);
    expect(store.fact(oldId).text).toBe("The user likes tea");
    expect(store.count("SELECT count(*) AS n FROM episodes")).toBe(3);
  });

  it("keeps a pending item that is exactly 30 days old", () => {
    const factId = pendingCard("The user likes tea");
    store.advance(PENDING_ARCHIVE_MS);
    expect(value(sweep(store.context)).archivedIds).toEqual([]);
    expect(store.fact(factId).status).toBe("pending");
  });

  it("writes each archive as a system op, and an undone archive gets a fresh 30 days", () => {
    const factId = pendingCard("The user likes tea");
    store.advance(PENDING_ARCHIVE_MS + 1);
    value(sweep(store.context));
    const [archive] = listAutoEdits(store.database);
    expect(archive).toMatchObject({ actor: "system", type: "archive", factId, undoable: true });

    value(undo(store.context, archive?.opId ?? "", LIBRARY_UNDO));
    store.advance(HOUR_MS);
    expect(value(sweep(store.context)).archivedIds).toEqual([]);
    expect(store.fact(factId).status).toBe("pending");
  });

  it("prunes recent prompts older than 24 hours on open", () => {
    recordPrompt(store, "an old prompt");
    store.advance(2 * HOUR_MS);
    recordPrompt(store, "a newer prompt");
    store.advance(23 * HOUR_MS);

    expect(value(sweep(store.context)).promptsPruned).toBe(1);
    expect(store.database.all("SELECT text FROM recent_prompts")).toEqual([
      { text: "a newer prompt" },
    ]);
  });

  it("clears a purge_gate row left open and records when, for doctor", () => {
    store.write("INSERT INTO purge_gate (token) VALUES (1)");
    store.advance(HOUR_MS);

    expect(value(sweep(store.context)).purgeGateCleared).toBe(true);

    expect(store.count("SELECT count(*) AS n FROM purge_gate")).toBe(0);
    expect(
      store.database.get("SELECT value FROM meta WHERE key = ?", [PURGE_GATE_CLEARED_KEY]),
    ).toEqual({ value: store.isoNow() });
    // The delete guard is armed again.
    const factId = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    const refused = store.database.writeTransaction(() =>
      store.database.run("DELETE FROM facts WHERE id = ?", [factId]),
    );
    expect(refused).toMatchObject({ kind: "error", error: { kind: "sqlite-error" } });
  });

  it("reports nothing and writes nothing on a clean store", () => {
    expect(value(sweep(store.context))).toEqual({
      archivedIds: [],
      promptsPruned: 0,
      purgeGateCleared: false,
    });
    expect(store.count("SELECT count(*) AS n FROM meta")).toBe(0);
    expect(store.count("SELECT count(*) AS n FROM ops")).toBe(0);
  });

  it("returns a store error when the transaction cannot start", () => {
    store.database.exec("BEGIN");
    const outcome = sweep(store.context);
    store.database.exec("ROLLBACK");
    expect(outcome).toMatchObject({ kind: "error", error: { kind: "sqlite-error" } });
  });
});
