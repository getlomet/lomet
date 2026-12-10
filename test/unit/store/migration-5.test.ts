// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Migration 5 rebuilds `ops` so it takes the `attest` op type
// (`lomet delete --finish --confirm-checked`). Migrations are append-only: a fresh database
// starts at the latest version, a database at version 4 upgrades with every
// op row, rowid, `undoes` link, index and delete tombstone kept, and opening
// an up-to-date database again changes nothing. Migration 6 (the two layers,
// migration-6.test.ts) rebuilds `ops` once more the same way, so these tests
// run through both.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { OP_TYPES } from "../../../src/memory/types.js";
import { openDatabase, type Database } from "../../../src/store/db.js";
import { migrate, MIGRATIONS, userVersion } from "../../../src/store/migrations.js";
import { sqlite } from "./sqlite.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-m5-")));
const opened: Database[] = [];
let counter = 0;

afterEach(() => {
  for (const database of opened.splice(0)) database.close();
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const AT = "2026-11-26T03:00:00.000Z";
/** Migrations 6 (the two layers) and 7 (lessons) came after this one. */
const LATEST = 8;

function freshFile(): string {
  counter++;
  return path.join(base, `brain-${String(counter)}.db`);
}

function open(dbPath: string | undefined): Database {
  const outcome = openDatabase(
    sqlite,
    dbPath === undefined ? { kind: "memory" } : { kind: "file", path: dbPath },
  );
  if (outcome.kind !== "ok") throw new Error(`openDatabase failed: ${JSON.stringify(outcome)}`);
  opened.push(outcome.value);
  return outcome.value;
}

interface RawDatabase {
  exec(sql: string): void;
}

/** A database built by running only migrations 1 to 4, as that release left it. */
function databaseAtVersion4(seed: (raw: RawDatabase) => void): string {
  const dbPath = freshFile();
  const raw = new sqlite.DatabaseSync(dbPath);
  raw.exec("PRAGMA foreign_keys = ON");
  for (const migration of MIGRATIONS.slice(0, 4)) raw.exec(migration.sql);
  raw.exec("PRAGMA user_version = 4");
  seed(raw);
  raw.close();
  return dbPath;
}

/**
 * Ops of every kind version 4 knows: a remember with a version row that
 * points at it, an edit, an undo of the edit (self-reference), and the
 * tombstone a permanent delete leaves (its card is gone). The ops are
 * inserted out of id order, so the rowid order is not the id order.
 */
function seedVersion4(raw: RawDatabase): void {
  raw.exec(`INSERT INTO episodes (id, created_at, origin, actor, content)
            VALUES ('e1', '${AT}', 'user_typed', 'user', 'we use pnpm')`);
  raw.exec(`INSERT INTO facts (id, kind, text, status, origin, trust, confidence,
              first_seen_at, episode_id, created_at, updated_at)
            VALUES ('f1', 'fact', 'We use pnpm', 'current', 'user_typed', 0.95, 0.95,
              '${AT}', 'e1', '${AT}', '${AT}')`);
  raw.exec(`INSERT INTO ops (id, at, actor, type, fact_id, before_json, after_json, undoes) VALUES
            ('o3', '${AT}', 'user', 'remember', 'f1', NULL, '{"id":"f1"}', NULL),
            ('o1', '${AT}', 'ai:claude-code', 'edit', 'f1', '{"a":1}', '{"a":2}', NULL),
            ('o2', '${AT}', 'user', 'undo', 'f1', '{"a":2}', '{"a":1}', 'o1'),
            ('o0', '${AT}', 'user', 'delete', 'gone', NULL, NULL, NULL)`);
  raw.exec(`INSERT INTO fact_versions (fact_id, version, text, kind, status, label, pinned,
              changed_at, op_id)
            VALUES ('f1', 1, 'We use pnpm', 'fact', 'current', NULL, 0, '${AT}', 'o3')`);
  raw.exec(
    `INSERT INTO ask_log (fact_id, asked_on, asked_at) VALUES ('f1', '2026-11-26', '${AT}')`,
  );
}

type AllRows = (sql: string) => readonly unknown[];

/** Every row the rebuild must keep, ops with their rowids. */
function dataOf(all: AllRows): Readonly<Record<string, unknown>> {
  const data: Record<string, unknown> = {};
  // Migration 8 adds ops.confirmed_by (migration-8.test.ts checks it is
  // NULL); the ops are compared by the columns they had at version 4.
  data.ops = all("SELECT rowid, * FROM ops ORDER BY rowid").map((row) =>
    typeof row === "object" && row !== null
      ? Object.fromEntries(Object.entries(row).filter(([column]) => column !== "confirmed_by"))
      : row,
  );
  for (const table of ["episodes", "fact_versions", "ask_log", "meta"]) {
    data[table] = all(`SELECT * FROM ${table} ORDER BY rowid`);
  }
  // Migration 6 adds facts.project_id (migration-6.test.ts checks it is
  // NULL); the cards are compared by the columns they had at version 4.
  data.facts = all("SELECT * FROM facts ORDER BY rowid").map((row) =>
    typeof row === "object" && row !== null
      ? Object.fromEntries(Object.entries(row).filter(([column]) => column !== "project_id"))
      : row,
  );
  return data;
}

/** The ops indexes and the tables in the schema, with no leftover copy. */
function opsSchema(database: Database): readonly string[] {
  return database
    .all(
      `SELECT type, name FROM sqlite_schema
       WHERE tbl_name = 'ops' OR name LIKE 'ops%' ORDER BY type, name`,
    )
    .map((row) => `${String(row.type)} ${String(row.name)}`);
}

function opsSql(database: Database): string {
  return String(database.get("SELECT sql FROM sqlite_schema WHERE name = 'ops'")?.sql);
}

function insertAttest(database: Database, id: string): "ok" | "error" {
  return database.writeTransaction(() =>
    database.run(
      `INSERT INTO ops (id, at, actor, type, fact_id, before_json, after_json)
       VALUES (?, ?, 'user', 'attest', NULL, NULL, ?)`,
      [id, AT, JSON.stringify({ path: "export/lomet-wiki/mine/pin.md" })],
    ),
  ).kind;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

describe("migration 5", () => {
  it("comes after the ask-back log, in version order", () => {
    expect(MIGRATIONS.map((migration) => migration.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(MIGRATIONS[4]?.sql).toContain("'attest'");
  });

  it("leaves migration 4 exactly as it shipped", () => {
    expect(sha256(MIGRATIONS[3]?.sql ?? "")).toBe(
      sha256(`
CREATE TABLE ask_log (
  fact_id TEXT PRIMARY KEY REFERENCES facts (id) ON DELETE CASCADE,
  asked_on TEXT NOT NULL
    CHECK (asked_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  asked_at TEXT NOT NULL
) STRICT;

CREATE INDEX ask_log_by_day ON ask_log (asked_on);
`),
    );
  });

  it("starts a fresh database at the latest version with the attest type", () => {
    const database = open(undefined);

    expect(userVersion(database)).toBe(LATEST);
    expect(opsSql(database)).toContain("'delete', 'attest'");
    expect(opsSql(database)).toMatch(/\) STRICT$/u);
    expect(opsSchema(database)).toEqual([
      "index ops_by_fact",
      "index ops_by_time",
      "index sqlite_autoindex_ops_1",
      "table ops",
    ]);
  });

  it("upgrades a version 4 database with every op, rowid and link intact", () => {
    const dbPath = databaseAtVersion4(seedVersion4);
    const raw = new sqlite.DatabaseSync(dbPath);
    const before = dataOf((sql) => raw.prepare(sql).all());
    raw.close();
    expect(before.ops).toHaveLength(4);

    const database = open(dbPath);

    expect(userVersion(database)).toBe(LATEST);
    expect(dataOf((sql) => database.all(sql))).toEqual(before);
    expect(opsSchema(database)).toEqual([
      "index ops_by_fact",
      "index ops_by_time",
      "index sqlite_autoindex_ops_1",
      "table ops",
    ]);
    expect(database.all("PRAGMA foreign_key_check")).toEqual([]);
  });

  it("keeps the self-reference and the version rows' link after the rebuild", () => {
    const database = open(databaseAtVersion4(seedVersion4));
    const write = (sql: string): "ok" | "error" =>
      database.writeTransaction(() => database.run(sql)).kind;

    // undoes must still name an op, and a version row must still name its op.
    expect(
      write(
        `INSERT INTO ops (id, at, actor, type, undoes) VALUES ('o9', '${AT}', 'user', 'undo', 'nope')`,
      ),
    ).toBe("error");
    expect(
      write(`INSERT INTO fact_versions (fact_id, version, text, kind, status, label, pinned,
               changed_at, op_id)
             VALUES ('f1', 2, 'x', 'fact', 'current', NULL, 0, '${AT}', 'nope')`),
    ).toBe("error");
    expect(write("DELETE FROM ops WHERE id = 'o3'")).toBe("error");
  });

  it("is a no-op on a database already at the latest version", () => {
    const dbPath = freshFile();
    const first = open(dbPath);
    expect(insertAttest(first, "a1")).toBe("ok");
    const before = dataOf((sql) => first.all(sql));
    const sqlBefore = opsSql(first);

    const again = migrate(first);

    expect(again).toEqual({ kind: "ok", value: { from: LATEST, to: LATEST } });
    first.close();
    opened.splice(opened.indexOf(first), 1);
    const reopened = open(dbPath);
    expect(userVersion(reopened)).toBe(LATEST);
    expect(dataOf((sql) => reopened.all(sql))).toEqual(before);
    expect(opsSql(reopened)).toBe(sqlBefore);
  });

  it("accepts an attest row, and every type the code knows, after the upgrade", () => {
    const database = open(databaseAtVersion4(seedVersion4));

    expect(insertAttest(database, "a1")).toBe("ok");
    for (const type of OP_TYPES) {
      const written = database.writeTransaction(() =>
        database.run("INSERT INTO ops (id, at, actor, type) VALUES (?, ?, 'user', ?)", [
          `t-${type}`,
          AT,
          type,
        ]),
      );
      expect(written.kind, type).toBe("ok");
    }
    const unknown = database.writeTransaction(() =>
      database.run("INSERT INTO ops (id, at, actor, type) VALUES ('x', ?, 'user', 'attested')", [
        AT,
      ]),
    );
    expect(unknown.kind).toBe("error");
  });

  it("keeps an undo whose row comes before the op it undoes", () => {
    const dbPath = databaseAtVersion4((raw) => {
      seedVersion4(raw);
      // Rows written in this order are possible with ops from two
      // processes; the self-reference holds only at commit.
      raw.exec("BEGIN");
      raw.exec("PRAGMA defer_foreign_keys = ON");
      raw.exec(
        `INSERT INTO ops (id, at, actor, type, undoes) VALUES ('u0', '${AT}', 'user', 'undo', 'o9')`,
      );
      raw.exec(`INSERT INTO ops (id, at, actor, type) VALUES ('o9', '${AT}', 'user', 'pin')`);
      raw.exec("COMMIT");
    });

    const database = open(dbPath);

    expect(userVersion(database)).toBe(LATEST);
    expect(
      database.all("SELECT id, undoes FROM ops WHERE id IN ('u0', 'o9') ORDER BY rowid"),
    ).toEqual([
      { id: "u0", undoes: "o9" },
      { id: "o9", undoes: null },
    ]);
    expect(database.all("PRAGMA foreign_key_check")).toEqual([]);
  });

  it("rolls the whole rebuild back when a later step fails", () => {
    const database = open(databaseAtVersion4(seedVersion4));
    expect(insertAttest(database, "a1")).toBe("ok");
    const before = dataOf((sql) => database.all(sql));
    const sqlBefore = opsSql(database);
    // The rebuild once more, as a next version, with a statement that fails
    // after ops was dropped and copied back.
    const failing = [
      ...MIGRATIONS,
      {
        version: LATEST + 1,
        sql: `${MIGRATIONS[4]?.sql ?? ""}\nINSERT INTO no_such_table VALUES (1);`,
      },
    ];

    const outcome = migrate(database, failing);

    expect(outcome).toMatchObject({ kind: "error", error: { kind: "migration-failed" } });
    expect(userVersion(database)).toBe(LATEST);
    expect(dataOf((sql) => database.all(sql))).toEqual(before);
    expect(opsSql(database)).toBe(sqlBefore);
    expect(opsSchema(database)).toEqual([
      "index ops_by_fact",
      "index ops_by_time",
      "index sqlite_autoindex_ops_1",
      "table ops",
    ]);
  });

  it("refuses an attest row on a version 4 database", () => {
    const dbPath = databaseAtVersion4(seedVersion4);
    const raw = new sqlite.DatabaseSync(dbPath);

    expect(() => {
      raw.exec(`INSERT INTO ops (id, at, actor, type) VALUES ('a1', '${AT}', 'user', 'attest')`);
    }).toThrow(/CHECK constraint failed/u);
    raw.close();
  });
});
