// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import {
  countPending,
  isKnownCardText,
  recentOps,
} from "../../../src/memory/markdown-view-store.js";
import { listVisibleFacts, ME_ONLY } from "../../../src/memory/visible.js";
import { FACT_STATUSES } from "../../../src/memory/types.js";
import { addOp, addVersion, insertCard, openMemoryDatabase, seededIds } from "./seed-cards.js";

describe("markdown view store reads", () => {
  it("lists only current cards as visible", () => {
    const database = openMemoryDatabase();
    const ids = seededIds();
    for (const status of FACT_STATUSES) insertCard(database, ids, { text: status, status });
    expect(listVisibleFacts(database, ME_ONLY).map((card) => card.text)).toEqual(["current"]);
    expect(countPending(database)).toBe(1);
  });

  it("reads the op log newest first without its payloads", () => {
    const database = openMemoryDatabase();
    const ids = seededIds();
    const id = insertCard(database, ids, { text: "a" });
    addOp(
      database,
      ids,
      { factId: id, type: "edit", actor: "user" },
      "payload",
      "2026-11-01T00:00:00.000Z",
    );
    addOp(
      database,
      ids,
      { factId: null, type: "delete", actor: "system" },
      null,
      "2026-11-02T00:00:00.000Z",
    );
    expect(recentOps(database)).toEqual([
      {
        at: "2026-11-02T00:00:00.000Z",
        actor: "system",
        type: "delete",
        factId: null,
        codeTyped: false,
      },
      { at: "2026-11-01T00:00:00.000Z", actor: "user", type: "edit", factId: id, codeTyped: false },
    ]);
    expect(recentOps(database, 1)).toHaveLength(1);
  });

  it("knows the current and earlier texts of a card by its block id", () => {
    const database = openMemoryDatabase();
    const ids = seededIds();
    const id = insertCard(database, ids, { text: "uses  pnpm\n" });
    addVersion(database, ids, id, "uses yarn");
    const blockId = `f-${id.slice(-12).toLowerCase()}`;
    expect(isKnownCardText(database, blockId, "uses  pnpm")).toBe(true);
    expect(isKnownCardText(database, blockId, "uses yarn")).toBe(true);
    expect(isKnownCardText(database, blockId, "uses bun")).toBe(false);
    expect(isKnownCardText(database, "f-000000000000", "uses yarn")).toBe(false);
  });
});
