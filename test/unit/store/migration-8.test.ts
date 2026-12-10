// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Migration 8: ops.confirmed_by, the mark of a change confirmed with a typed
// code (docs/memory-design.md section 10). A plain column with its own
// CHECK; no table is rebuilt, so a version 7 database keeps every op and
// rowid, and its ops carry no mark.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, type Database } from "../../../src/store/db.js";
import { MIGRATIONS, userVersion } from "../../../src/store/migrations.js";
import { sqlite } from "./sqlite.js";

const AT = "2026-12-08T01:00:00.000Z";
const opened: Database[] = [];
const folders: string[] = [];

afterEach(() => {
  for (const database of opened.splice(0)) database.close();
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
});

function openAt(
  target: { readonly kind: "memory" } | { readonly kind: "file"; readonly path: string },
): Database {
  const outcome = openDatabase(sqlite, target);
  if (outcome.kind !== "ok") throw new Error(JSON.stringify(outcome));
  opened.push(outcome.value);
  return outcome.value;
}

function insertOp(database: Database, id: string, confirmedBy: string | null): string {
  const outcome = database.writeTransaction(() =>
    database.run(
      "INSERT INTO ops (id, at, actor, type, fact_id, confirmed_by) VALUES (?, ?, 'user', 'pin', NULL, ?)",
      [id, AT, confirmedBy],
    ),
  );
  if (outcome.kind === "ok") return "ok";
  return outcome.error.kind === "sqlite-error" ? outcome.error.message : "rollback failed";
}

describe("migration 8 on a fresh database", () => {
  it("is the latest migration", () => {
    expect(MIGRATIONS.at(-1)?.version).toBe(8);
    expect(userVersion(openAt({ kind: "memory" }))).toBe(8);
  });

  it("takes an op marked typed-code or unmarked, and refuses any other mark", () => {
    const database = openAt({ kind: "memory" });

    expect(insertOp(database, "o1", "typed-code")).toBe("ok");
    expect(insertOp(database, "o2", null)).toBe("ok");
    expect(insertOp(database, "o3", "flag")).toContain("CHECK constraint failed");
    expect(database.all("SELECT id, confirmed_by FROM ops ORDER BY id")).toEqual([
      { id: "o1", confirmed_by: "typed-code" },
      { id: "o2", confirmed_by: null },
    ]);
  });
});

describe("migration 8 on a version 7 database", () => {
  it("keeps every op and rowid, and leaves the old ops unmarked", () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "lomet-migration-8-"));
    folders.push(folder);
    const dbPath = path.join(folder, "brain.db");
    const raw = new sqlite.DatabaseSync(dbPath);
    for (const migration of MIGRATIONS.slice(0, 7)) raw.exec(migration.sql);
    raw.exec("PRAGMA user_version = 7");
    raw.exec(
      `INSERT INTO ops (rowid, id, at, actor, type, fact_id) VALUES
         (5, 'o1', '${AT}', 'user', 'approve', NULL),
         (9, 'o2', '${AT}', 'ai:claude-code', 'pause', NULL)`,
    );
    raw.close();

    const database = openAt({ kind: "file", path: dbPath });

    expect(userVersion(database)).toBe(8);
    expect(
      database.all(
        "SELECT rowid AS kept_rowid, id, actor, type, confirmed_by FROM ops ORDER BY rowid",
      ),
    ).toEqual([
      { kept_rowid: 5, id: "o1", actor: "user", type: "approve", confirmed_by: null },
      { kept_rowid: 9, id: "o2", actor: "ai:claude-code", type: "pause", confirmed_by: null },
    ]);
  });
});
