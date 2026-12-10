// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Migration 4, the ask-back log, on top of migration 3. Migrations are append-only: a fresh database, one created at
// version 2 and one created at version 3 all reach the latest version (5
// since migration 5 rebuilt ops for the attest op), and a database at
// version 3 keeps every row it had.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { openDatabase, type Database } from "../../../src/store/db.js";
import { MIGRATIONS, userVersion } from "../../../src/store/migrations.js";
import { sqlite } from "./sqlite.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-m4-")));
const opened: Database[] = [];
let counter = 0;
/** Migrations 5 (the attest op), 6 (the two layers) and 7 (lessons) came after this one. */
const LATEST = 8;

afterEach(() => {
  for (const database of opened.splice(0)) database.close();
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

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

/** A database built by running only migrations 1 to `version`, as that release left it. */
function databaseAtVersion(version: number, seed: (raw: RawDatabase) => void): string {
  const dbPath = freshFile();
  const raw = new sqlite.DatabaseSync(dbPath);
  raw.exec("PRAGMA foreign_keys = ON");
  for (const migration of MIGRATIONS.slice(0, version)) raw.exec(migration.sql);
  raw.exec(`PRAGMA user_version = ${String(version)}`);
  seed(raw);
  raw.close();
  return dbPath;
}

interface RawDatabase {
  exec(sql: string): void;
}

function seedCards(raw: RawDatabase): void {
  raw.exec(`INSERT INTO episodes (id, created_at, origin, actor, content, quote)
            VALUES ('e1', '2026-11-26T03:00:00.000Z', 'user_typed', 'user', 'we use pnpm', NULL)`);
  for (const [id, status, text] of [
    ["f1", "current", "We use pnpm"],
    ["f2", "pending", "ใช้ pnpm กับทุกโปรเจกต์"],
  ] as const) {
    raw.exec(`INSERT INTO facts (id, kind, text, status, origin, trust, confidence,
                first_seen_at, episode_id, created_at, updated_at)
              VALUES ('${id}', 'fact', '${text}', '${status}', 'user_typed', 0.95, 0.95,
                '2026-11-26T03:00:00.000Z', 'e1', '2026-11-26T03:00:00.000Z',
                '2026-11-26T03:00:00.000Z')`);
  }
}

/** The version 3 schema at work: segmented index rows, a recorded index signature, an op and an edge. */
function seedVersion3(raw: RawDatabase): void {
  seedCards(raw);
  raw.exec("DELETE FROM facts_fts_words");
  raw.exec("DELETE FROM facts_fts_trigram");
  raw.exec(`INSERT INTO facts_fts_words (fact_id, text)
            VALUES ('f1', 'we use pnpm'), ('f2', 'ใช้ pnpm กับ ทุก โปรเจกต์')`);
  raw.exec(`INSERT INTO facts_fts_trigram (fact_id, text)
            VALUES ('f1', 'we use pnpm'), ('f2', 'ใช้ pnpm กับทุกโปรเจกต์')`);
  raw.exec(`INSERT INTO meta (key, value) VALUES ('search_index', 'v1;icu;test-icu')`);
  raw.exec(`INSERT INTO ops (id, at, actor, type, fact_id, before_json, after_json)
            VALUES ('o1', '2026-11-26T03:00:00.000Z', 'user', 'remember', 'f1', NULL, '{}')`);
  raw.exec(`INSERT INTO edges (from_id, to_id, type, created_at)
            VALUES ('f2', 'f1', 'about', '2026-11-26T03:00:00.000Z')`);
  raw.exec(`INSERT INTO fact_uses (fact_id, client, channel, used_at)
            VALUES ('f1', 'claude-code', 'mcp', '2026-11-26T03:00:00.000Z')`);
}

type AllRows = (sql: string) => readonly unknown[];

/** Every row of the tables migration 4 must not touch, for a before and after comparison. */
function dataOf(all: AllRows): Readonly<Record<string, unknown>> {
  const tables = [
    "episodes",
    "facts",
    "fact_versions",
    "fact_uses",
    "edges",
    "ops",
    "meta",
    "delete_codes",
    "recent_prompts",
  ];
  const data: Record<string, unknown> = {};
  // Migration 6 adds three columns, and migrations 7 and 8 one each
  // (migration-6.test.ts, migration-7.test.ts and migration-8.test.ts check
  // they are NULL); the rows are compared by the columns they had before.
  const addedLater = [
    "project_id",
    "card_project_id",
    "session_project_id",
    "tool",
    "confirmed_by",
  ];
  for (const table of tables) {
    data[table] = all(`SELECT * FROM ${table} ORDER BY rowid`).map((row) =>
      typeof row === "object" && row !== null
        ? Object.fromEntries(Object.entries(row).filter(([column]) => !addedLater.includes(column)))
        : row,
    );
  }
  data.words = all("SELECT fact_id, text FROM facts_fts_words ORDER BY rowid");
  data.trigrams = all("SELECT fact_id, text FROM facts_fts_trigram ORDER BY rowid");
  return data;
}

function schemaObjects(database: Database): readonly string[] {
  return database
    .all("SELECT type, name FROM sqlite_schema WHERE name IN ('ask_log', 'ai_visible_facts')")
    .map((row) => `${String(row.type)} ${String(row.name)}`)
    .sort();
}

function askLogColumns(database: Database): readonly string[] {
  return database.all("PRAGMA table_info(ask_log)").map((row) => String(row.name));
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

describe("migration 4", () => {
  it("comes after migration 3", () => {
    expect(MIGRATIONS.slice(0, 4).map((migration) => migration.version)).toEqual([1, 2, 3, 4]);
    expect(MIGRATIONS[2]?.sql).toContain("CREATE VIEW ai_visible_facts");
    expect(MIGRATIONS[3]?.sql).toContain("CREATE TABLE ask_log");
  });

  it("leaves migrations 1 to 3 exactly as they shipped", () => {
    // The SQL of each migration as it shipped. A shipped migration is never edited; a change is a new migration.
    expect(MIGRATIONS.slice(0, 3).map((migration) => sha256(migration.sql))).toEqual([
      "4a2637307365838ba8e4a29a6cefadf3289d09a12f355de2994981c468f56843",
      "478bc22b04eae9a1cf99ca088f1c8e80978c043ec344673823e31f74a25cdba3",
      "b64c4981a7a5ff78bc1882eb6ed5205f235864d579845c691bc5c9be0d628aeb",
    ]);
  });

  it("brings a fresh database to the latest version with ask_log and ai_visible_facts", () => {
    const database = open(undefined);

    expect(userVersion(database)).toBe(LATEST);
    expect(schemaObjects(database)).toEqual(["table ask_log", "view ai_visible_facts"]);
    expect(askLogColumns(database)).toEqual(["fact_id", "asked_on", "asked_at"]);
  });

  it("upgrades a database created at version 2 to the latest version", () => {
    const dbPath = databaseAtVersion(2, seedCards);

    const database = open(dbPath);

    expect(userVersion(database)).toBe(LATEST);
    expect(schemaObjects(database)).toEqual(["table ask_log", "view ai_visible_facts"]);
    expect(database.all("SELECT id FROM ai_visible_facts")).toEqual([{ id: "f1" }]);
    // Migration 3 copied the cards into the rebuilt words index.
    expect(database.all("SELECT fact_id FROM facts_fts_words ORDER BY fact_id")).toEqual([
      { fact_id: "f1" },
      { fact_id: "f2" },
    ]);
    expect(database.get("SELECT count(*) AS n FROM ask_log")).toEqual({ n: 0 });
  });

  it("upgrades a database at version 3 to the latest version with its data intact", () => {
    const dbPath = databaseAtVersion(3, seedVersion3);
    // The version 3 file as it is, read before any migration runs.
    const raw = new sqlite.DatabaseSync(dbPath);
    const before = dataOf((sql) => raw.prepare(sql).all());
    raw.close();
    expect(before.facts).toHaveLength(2);

    const database = open(dbPath);

    expect(userVersion(database)).toBe(LATEST);
    expect(schemaObjects(database)).toEqual(["table ask_log", "view ai_visible_facts"]);
    expect(dataOf((sql) => database.all(sql))).toEqual(before);
    expect(database.all("SELECT id FROM ai_visible_facts")).toEqual([{ id: "f1" }]);
  });

  it("logs a card asked about once, and only on a date", () => {
    const database = open(undefined);
    const insert = (factId: string, askedOn: string): string =>
      database.writeTransaction(() =>
        database.run("INSERT INTO ask_log (fact_id, asked_on, asked_at) VALUES (?, ?, 't')", [
          factId,
          askedOn,
        ]),
      ).kind;
    database.writeTransaction(() => {
      database.run(`INSERT INTO episodes (id, created_at, origin, actor, content)
                    VALUES ('e1', 't', 'user_typed', 'user', 'x')`);
      for (const factId of ["f1", "f2"]) {
        database.run(
          `INSERT INTO facts (id, kind, text, status, origin, trust, confidence,
             first_seen_at, episode_id, created_at, updated_at)
           VALUES (?, 'fact', 'x', 'pending', 'user_typed', 0.5, 0.5, 't', 'e1', 't', 't')`,
          [factId],
        );
      }
    });

    expect(insert("f1", "2026-11-26")).toBe("ok");
    expect(insert("f1", "2026-11-27")).toBe("error");
    expect(insert("f2", "26/11/2026")).toBe("error");
    expect(insert("missing", "2026-11-26")).toBe("error");
  });
});
