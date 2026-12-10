// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Migration 2 (docs/memory-design.md section 2): the correction columns and
// delete_codes.plan_json, and the triggers that keep a correction's link to
// the card and version it corrects.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestStore, type TestStore } from "../memory/write-context.js";

let store: TestStore;

beforeEach(() => {
  store = openTestStore();
  store.write(
    "INSERT INTO episodes (id, created_at, origin, actor, content) VALUES ('e1', ?, 'user_typed', 'user', 'x')",
    [store.isoNow()],
  );
  insertFact("f1", null, null);
});

afterEach(() => {
  store.close();
});

function insertFact(
  id: string,
  correctsId: string | null,
  correctsVersion: number | null,
): boolean {
  const outcome = store.database.writeTransaction(() =>
    store.database.run(
      `INSERT INTO facts (id, kind, text, status, origin, trust, confidence, first_seen_at,
         episode_id, corrects_id, corrects_version, created_at, updated_at)
       VALUES (?, 'fact', 'x', 'current', 'user_typed', 0.95, 0.95, '', 'e1', ?, ?, '', '')`,
      [id, correctsId, correctsVersion],
    ),
  );
  return outcome.kind === "ok";
}

function columns(table: string): readonly string[] {
  return store.database.all(`PRAGMA table_info(${table})`).map((row) => String(row.name));
}

function update(sql: string): boolean {
  return store.database.writeTransaction(() => store.database.run(sql)).kind === "ok";
}

describe("migration 2", () => {
  it("adds corrects_id and corrects_version to facts and plan_json to delete_codes", () => {
    expect(columns("facts")).toEqual(expect.arrayContaining(["corrects_id", "corrects_version"]));
    expect(columns("delete_codes")).toContain("plan_json");
  });

  it("refuses a correction link without its version, or a version without a link", () => {
    expect(insertFact("f2", "f1", null)).toBe(false);
    expect(insertFact("f3", null, 1)).toBe(false);
    expect(insertFact("f4", "f1", 0)).toBe(false);
    expect(insertFact("f5", "f1", 1)).toBe(true);
  });

  it("refuses a correction link that names a card that does not exist", () => {
    expect(insertFact("f2", "missing", 1)).toBe(false);
  });

  it("never changes the version or the target of a correction", () => {
    insertFact("f2", null, null);
    insertFact("f3", "f1", 1);
    expect(update("UPDATE facts SET corrects_version = 2 WHERE id = 'f3'")).toBe(false);
    expect(update("UPDATE facts SET corrects_id = 'f2' WHERE id = 'f3'")).toBe(false);
    expect(update("UPDATE facts SET status = 'pending' WHERE id = 'f3'")).toBe(true);
  });

  it("never turns a card into a correction after it was written", () => {
    insertFact("f2", null, null);
    expect(
      update("UPDATE facts SET corrects_id = 'f1', corrects_version = 1 WHERE id = 'f2'"),
    ).toBe(false);
    expect(update("UPDATE facts SET corrects_id = 'f1' WHERE id = 'f2'")).toBe(false);
  });

  it("clears the link but keeps the version when the original is purged", () => {
    insertFact("f2", "f1", 1);
    const purged = store.database.writeTransaction(() => {
      store.database.run("INSERT INTO purge_gate (token) VALUES (1)");
      store.database.run("DELETE FROM facts WHERE id = 'f1'");
      store.database.run("DELETE FROM purge_gate");
    });
    expect(purged.kind).toBe("ok");
    expect(
      store.database.get("SELECT corrects_id, corrects_version FROM facts WHERE id = 'f2'"),
    ).toEqual({ corrects_id: null, corrects_version: 1 });
  });
});
