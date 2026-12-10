// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import { openDataFs } from "../../../src/fs/data-fs.js";
import {
  checkFullTextSearch,
  loadSqlite,
  openBrainDatabase,
  openDatabase,
  type Database,
  type DatabaseLocation,
} from "../../../src/store/db.js";
import { migrate, MIGRATIONS, userVersion } from "../../../src/store/migrations.js";
import { restrictedSyntaxMessages } from "../restricted-syntax.js";
import { sqlite } from "./sqlite.js";

// The schema version this code writes: the last migration.
const LATEST = MIGRATIONS.length;

/** A raw node:sqlite connection, outside the store's wrapper. */
type SqliteConnection = InstanceType<typeof sqlite.DatabaseSync>;

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-db-")));
const onWindows = process.platform === "win32";
let counter = 0;
const opened: Database[] = [];

afterAll(() => {
  for (const database of opened) database.close();
  fs.rmSync(base, { recursive: true, force: true });
});

function freshFile(): string {
  counter++;
  return path.join(base, `case-${String(counter)}.db`);
}

function open(location: DatabaseLocation = { kind: "memory" }): Database {
  const outcome = openDatabase(sqlite, location);
  if (outcome.kind !== "ok") throw new Error(`openDatabase failed: ${JSON.stringify(outcome)}`);
  opened.push(outcome.value);
  return outcome.value;
}

function openAndClose(location: DatabaseLocation): void {
  const outcome = openDatabase(sqlite, location);
  if (outcome.kind !== "ok") throw new Error(`openDatabase failed: ${JSON.stringify(outcome)}`);
  outcome.value.close();
}

function addEpisode(database: Database, id: string): void {
  const outcome = database.writeTransaction(() =>
    database.run(
      `INSERT INTO episodes (id, created_at, origin, actor, client, content)
       VALUES (?, '2026-11-26T03:00:00.000Z', 'user_typed', 'user', NULL, 'we use pnpm')`,
      [id],
    ),
  );
  if (outcome.kind !== "ok") throw new Error(`insert failed: ${JSON.stringify(outcome)}`);
}

function tableNames(database: Database): readonly string[] {
  return database
    .all(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE '%fts%' ORDER BY name",
    )
    .map((row) => String(row.name));
}

describe("openDatabase", () => {
  it("applies migration 1 to a fresh database", () => {
    const database = open();
    expect(userVersion(database)).toBe(LATEST);
    expect(tableNames(database)).toEqual([
      "ask_log",
      "delete_codes",
      "edges",
      "episodes",
      "export_files",
      "fact_uses",
      "fact_versions",
      "facts",
      "hook_runs",
      "lessons",
      "lessons_kept_from",
      "meta",
      "ops",
      "projects",
      "purge_gate",
      "recent_prompts",
    ]);
  });

  it("refuses a database with a newer schema version", () => {
    const file = freshFile();
    const database = open({ kind: "file", path: file });
    database.exec("PRAGMA user_version = 99");
    database.close();
    opened.pop();

    expect(openDatabase(sqlite, { kind: "file", path: file })).toEqual({
      kind: "error",
      error: { kind: "newer-schema", found: 99, supported: LATEST },
    });
  });

  it("has fts5 with the trigram tokenizer", () => {
    const database = open();
    database.writeTransaction(() => {
      database.run("INSERT INTO facts_fts_trigram (fact_id, text) VALUES ('f1', ?)", [
        "ใช้pnpmมากกว่าnpm",
      ]);
    });
    // Only a trigram index finds a substring in the middle of one token.
    const rows = database.all(
      "SELECT fact_id FROM facts_fts_trigram WHERE facts_fts_trigram MATCH ?",
      ["มากก"],
    );
    expect(rows.map((row) => row.fact_id)).toEqual(["f1"]);
  });

  it("indexes words with diacritics removed", () => {
    const database = open();
    database.writeTransaction(() => {
      database.run("INSERT INTO facts_fts_words (fact_id, text) VALUES ('f1', 'café crème')");
    });
    const rows = database.all("SELECT fact_id FROM facts_fts_words WHERE facts_fts_words MATCH ?", [
      "cafe",
    ]);
    expect(rows.map((row) => row.fact_id)).toEqual(["f1"]);
  });

  it("keeps the schema version when opened a second time", () => {
    const file = freshFile();
    openAndClose({ kind: "file", path: file });
    const database = open({ kind: "file", path: file });
    expect(userVersion(database)).toBe(LATEST);
    expect(migrate(database)).toEqual({ kind: "ok", value: { from: LATEST, to: LATEST } });
  });

  it("opens a file database with WAL, busy timeout, foreign keys and secure delete", () => {
    const database = open({ kind: "file", path: freshFile() });
    expect(database.get("PRAGMA journal_mode")).toEqual({ journal_mode: "wal" });
    expect(database.get("PRAGMA busy_timeout")).toEqual({ timeout: 5000 });
    expect(database.get("PRAGMA foreign_keys")).toEqual({ foreign_keys: 1 });
    expect(database.get("PRAGMA secure_delete")).toEqual({ secure_delete: 1 });
  });

  it("uses the busy timeout it is given", () => {
    const outcome = openDatabase(sqlite, { kind: "file", path: freshFile() }, 2000);
    if (outcome.kind !== "ok") throw new Error(`openDatabase failed: ${JSON.stringify(outcome)}`);
    opened.push(outcome.value);
    expect(outcome.value.get("PRAGMA busy_timeout")).toEqual({ timeout: 2000 });
  });

  describe("when another process is making the same new file", () => {
    // A connection inside a write on a new, still rollback-journal file is
    // what a second process sees while the first switches it to WAL: SQLite
    // answers the switch with SQLITE_BUSY at once, without its busy handler.
    function newFileHeldByWriter(): { readonly file: string; readonly holder: SqliteConnection } {
      const file = freshFile();
      fs.writeFileSync(file, "");
      const holder = new sqlite.DatabaseSync(file);
      holder.exec("BEGIN IMMEDIATE");
      return { file, holder };
    }

    it("opens once the other process has switched the file to WAL", () => {
      const { file, holder } = newFileHeldByWriter();
      const pauses: number[] = [];
      const outcome = openDatabase(sqlite, { kind: "file", path: file }, 5000, (ms) => {
        pauses.push(ms);
        if (pauses.length === 3) {
          holder.exec("COMMIT");
          holder.close();
        }
      });
      if (outcome.kind !== "ok") throw new Error(`openDatabase failed: ${JSON.stringify(outcome)}`);
      opened.push(outcome.value);
      expect({
        pauses,
        journalMode: outcome.value.get("PRAGMA journal_mode"),
        busyTimeout: outcome.value.get("PRAGMA busy_timeout"),
        version: userVersion(outcome.value),
      }).toEqual({
        pauses: [1, 2, 4],
        journalMode: { journal_mode: "wal" },
        busyTimeout: { timeout: 5000 },
        version: LATEST,
      });
    });

    it("reports busy when the switch waited the whole busy timeout", () => {
      const { file, holder } = newFileHeldByWriter();
      const pauses: number[] = [];
      try {
        const outcome = openDatabase(sqlite, { kind: "file", path: file }, 200, (ms) => {
          pauses.push(ms);
        });
        expect({ outcome, waitedMs: pauses.reduce((sum, ms) => sum + ms, 0) }).toMatchObject({
          outcome: {
            kind: "error",
            error: { kind: "open-failed", failure: { errcode: 5, errstr: "database is locked" } },
          },
          waitedMs: 200,
        });
      } finally {
        holder.exec("ROLLBACK");
        holder.close();
      }
    });

    it("does not wait at all with a busy timeout of 0", () => {
      const { file, holder } = newFileHeldByWriter();
      const pauses: number[] = [];
      try {
        const outcome = openDatabase(sqlite, { kind: "file", path: file }, 0, (ms) => {
          pauses.push(ms);
        });
        expect([outcome.kind, pauses]).toEqual(["error", []]);
      } finally {
        holder.exec("ROLLBACK");
        holder.close();
      }
    });
  });

  it.each([-1, 1.5, Number.NaN])("refuses a busy timeout of %s as a bug", (busyTimeoutMs) => {
    expect(() => openDatabase(sqlite, { kind: "memory" }, busyTimeoutMs)).toThrow(RangeError);
  });

  it("turns on secure delete on every connection, not only the first", () => {
    const file = freshFile();
    open({ kind: "file", path: file });
    const second = open({ kind: "file", path: file });
    expect(second.get("PRAGMA secure_delete")).toEqual({ secure_delete: 1 });
  });

  it("reports a file that is not a database", () => {
    const file = freshFile();
    fs.writeFileSync(file, "this is not a sqlite database, just some text ".repeat(20));
    expect(openDatabase(sqlite, { kind: "file", path: file })).toMatchObject({
      kind: "error",
      error: { kind: "open-failed", failure: { kind: "sqlite-error", errcode: 26 } },
    });
  });

  it("reports a path that cannot be opened", () => {
    const file = path.join(base, "missing-dir", "brain.db");
    expect(openDatabase(sqlite, { kind: "file", path: file })).toMatchObject({
      kind: "error",
      error: { kind: "open-failed", failure: { kind: "sqlite-error", errcode: 14 } },
    });
  });
});

describe("migrate", () => {
  it("rolls back a failing migration and leaves the version unchanged", () => {
    const database = open();
    const broken = [
      ...MIGRATIONS,
      { version: LATEST + 1, sql: "CREATE TABLE extra (x TEXT) STRICT; NOT SQL" },
    ];
    const outcome = migrate(database, broken);
    expect(outcome).toMatchObject({
      kind: "error",
      error: { kind: "migration-failed", failure: { kind: "sqlite-error" } },
    });
    expect(userVersion(database)).toBe(LATEST);
    expect(tableNames(database)).not.toContain("extra");
  });

  it("applies only the migrations above the recorded version", () => {
    const database = open();
    const next = [
      ...MIGRATIONS,
      { version: LATEST + 1, sql: "CREATE TABLE extra (x TEXT) STRICT" },
    ];
    expect(migrate(database, next)).toEqual({
      kind: "ok",
      value: { from: LATEST, to: LATEST + 1 },
    });
    expect(userVersion(database)).toBe(LATEST + 1);
    expect(tableNames(database)).toContain("extra");
  });

  it("lists migrations as versions 1, 2, 3 in order", () => {
    expect(MIGRATIONS.map((migration) => migration.version)).toEqual(
      MIGRATIONS.map((_, index) => index + 1),
    );
  });

  it("opens an up-to-date database while another connection holds the write lock", () => {
    const file = freshFile();
    const writer = open({ kind: "file", path: file });
    const outcome = writer.writeTransaction(() => {
      const started = performance.now();
      const reader = openDatabase(sqlite, { kind: "file", path: file });
      const elapsed = performance.now() - started;
      if (reader.kind === "ok") reader.value.close();
      return { kind: reader.kind, elapsed };
    });
    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") return;
    expect(outcome.value.kind).toBe("ok");
    expect(outcome.value.elapsed).toBeLessThan(timeBudgetMs(1000));
  });
});

describe("full-text indexes", () => {
  it("turns on fts5 secure-delete for both indexes", () => {
    const database = open();
    expect(database.get("SELECT v FROM facts_fts_words_config WHERE k = 'secure-delete'")).toEqual({
      v: 1,
    });
    expect(
      database.get("SELECT v FROM facts_fts_trigram_config WHERE k = 'secure-delete'"),
    ).toEqual({ v: 1 });
  });
});

describe("facts", () => {
  function addFact(database: Database): void {
    addEpisode(database, "e1");
    database.writeTransaction(() =>
      database.run(
        `INSERT INTO facts (id, kind, text, status, origin, trust, confidence, first_seen_at,
           episode_id, created_at, updated_at)
         VALUES ('f1', 'fact', 'we use pnpm', 'current', 'user_typed', 0.95, 0.95, ?, 'e1', ?, ?)`,
        ["2026-11-26T03:00:00.000Z", "2026-11-26T03:00:00.000Z", "2026-11-26T03:00:00.000Z"],
      ),
    );
  }

  it("aborts a delete of a card outside a purge", () => {
    const database = open();
    addFact(database);
    const outcome = database.writeTransaction(() => database.run("DELETE FROM facts"));
    expect(outcome).toMatchObject({
      kind: "error",
      error: { message: "cards are deleted only by a confirmed purge" },
    });
    expect(database.all("SELECT id FROM facts")).toEqual([{ id: "f1" }]);
  });

  it("deletes a card while the purge gate holds a row", () => {
    const database = open();
    addFact(database);
    const outcome = database.writeTransaction(() => {
      database.run("INSERT INTO purge_gate (token) VALUES (1)");
      const deleted = database.run("DELETE FROM facts WHERE id = 'f1'");
      database.run("DELETE FROM purge_gate");
      return deleted;
    });
    expect(outcome).toEqual({ kind: "ok", value: 1 });
  });
});

describe("episodes", () => {
  it("aborts any update to an episode", () => {
    const database = open();
    addEpisode(database, "e1");
    const outcome = database.writeTransaction(() =>
      database.run("UPDATE episodes SET content = 'we use npm' WHERE id = 'e1'"),
    );
    expect(outcome).toMatchObject({
      kind: "error",
      error: { kind: "sqlite-error", message: "episodes are append-only" },
    });
    expect(database.get("SELECT content FROM episodes WHERE id = 'e1'")).toEqual({
      content: "we use pnpm",
    });
  });

  it("aborts a delete of an episode outside a purge", () => {
    const database = open();
    addEpisode(database, "e1");
    const outcome = database.writeTransaction(() =>
      database.run("DELETE FROM episodes WHERE id = 'e1'"),
    );
    expect(outcome).toMatchObject({
      kind: "error",
      error: { message: "episodes are deleted only by a confirmed purge" },
    });
    expect(database.all("SELECT id FROM episodes")).toEqual([{ id: "e1" }]);
  });

  it("deletes an episode while the purge gate holds a row", () => {
    const database = open();
    addEpisode(database, "e1");
    const outcome = database.writeTransaction(() => {
      database.run("INSERT INTO purge_gate (token) VALUES (1)");
      const deleted = database.run("DELETE FROM episodes WHERE id = 'e1'");
      database.run("DELETE FROM purge_gate");
      return deleted;
    });
    expect(outcome).toEqual({ kind: "ok", value: 1 });
    expect(database.all("SELECT id FROM episodes")).toEqual([]);
  });
});

describe("writeTransaction", () => {
  it("commits when the work returns", () => {
    const database = open();
    const outcome = database.writeTransaction(() => {
      database.run("INSERT INTO meta (key, value) VALUES ('icu', '77.1')");
      return "done";
    });
    expect(outcome).toEqual({ kind: "ok", value: "done" });
    expect(database.get("SELECT value FROM meta WHERE key = 'icu'")).toEqual({ value: "77.1" });
  });

  it("rolls back every statement when one fails", () => {
    const database = open();
    const outcome = database.writeTransaction(() => {
      database.run("INSERT INTO meta (key, value) VALUES ('a', '1')");
      database.run("INSERT INTO meta (key, value) VALUES ('a', '2')");
    });
    expect(outcome).toMatchObject({ kind: "error", error: { errstr: "constraint failed" } });
    expect(database.all("SELECT key FROM meta")).toEqual([]);
  });

  it("rolls back and rethrows an error that is not from SQLite", () => {
    const database = open();
    expect(() =>
      database.writeTransaction(() => {
        database.run("INSERT INTO meta (key, value) VALUES ('a', '1')");
        throw new TypeError("bug");
      }),
    ).toThrow(TypeError);
    expect(database.all("SELECT key FROM meta")).toEqual([]);
    expect(database.writeTransaction(() => "again")).toEqual({ kind: "ok", value: "again" });
  });

  it("keeps the connection when SQLite already ended the transaction before the error", () => {
    const database = open();
    const outcome = database.writeTransaction(() => {
      // As SQLite does itself after SQLITE_FULL or SQLITE_IOERR: the
      // transaction is over when the error reaches the wrapper.
      database.exec("ROLLBACK");
      database.run("INSERT INTO meta (key, value) VALUES ('a', '1'), ('a', '2')");
    });
    expect(outcome).toMatchObject({ kind: "error", error: { errstr: "constraint failed" } });
    expect(database.writeTransaction(() => "again")).toEqual({ kind: "ok", value: "again" });
  });

  it("keeps the connection when a bug throws after the transaction ended", () => {
    const database = open();
    expect(() =>
      database.writeTransaction(() => {
        database.exec("ROLLBACK");
        throw new TypeError("bug");
      }),
    ).toThrow(TypeError);
    expect(database.get("SELECT 1 AS one")).toEqual({ one: 1 });
  });

  it("refuses async work and rolls it back", () => {
    const database = open();
    expect(() =>
      database.writeTransaction(() => {
        database.run("INSERT INTO meta (key, value) VALUES ('a', '1')");
        return Promise.resolve();
      }),
    ).toThrow("write transaction work must be synchronous");
    expect(database.all("SELECT key FROM meta")).toEqual([]);
  });

  it("refuses to nest", () => {
    const database = open();
    let nestedError: unknown;
    const outcome = database.writeTransaction(() => {
      try {
        database.writeTransaction(() => 1);
      } catch (error) {
        nestedError = error;
      }
    });
    expect(outcome.kind).toBe("ok");
    expect(nestedError).toEqual(new Error("write transactions do not nest"));
  });

  it("reports a busy database as a value", () => {
    const file = freshFile();
    const first = open({ kind: "file", path: file });
    const second = open({ kind: "file", path: file });
    second.exec("PRAGMA busy_timeout = 0");
    const outcome = first.writeTransaction(() => second.writeTransaction(() => "never"));
    expect(outcome).toMatchObject({
      kind: "ok",
      value: { kind: "error", error: { kind: "sqlite-error", errstr: "database is locked" } },
    });
  });

  it("returns the number of changed rows from run", () => {
    const database = open();
    const outcome = database.writeTransaction(() => {
      database.run("INSERT INTO meta (key, value) VALUES ('a', '1'), ('b', '2')");
      return database.run("UPDATE meta SET value = 'x'");
    });
    expect(outcome).toEqual({ kind: "ok", value: 2 });
  });
});

describe("loadSqlite", () => {
  it("loads node:sqlite through the literal import", async () => {
    const loaded = await loadSqlite();
    expect(loaded.kind).toBe("ok");
  });

  it("reports a Node without node:sqlite as a value", async () => {
    const cause = new Error("No such built-in module: node:sqlite");
    expect(await loadSqlite(() => Promise.reject(cause))).toEqual({
      kind: "error",
      error: { kind: "sqlite-unavailable", cause },
    });
  });
});

describe("checkFullTextSearch", () => {
  it("finds FTS5 with trigrams and secure-delete in this Node's SQLite", () => {
    expect(checkFullTextSearch(sqlite)).toEqual({ kind: "ok", value: undefined });
  });

  it("reports a SQLite without FTS5 as a value", () => {
    // A stand-in whose databases fail like a SQLite built without FTS5.
    class NoFts5 extends sqlite.DatabaseSync {
      override exec(): void {
        throw new Error("no such module: fts5");
      }
    }
    const outcome = checkFullTextSearch({ DatabaseSync: NoFts5 });
    expect(outcome.kind === "error" ? outcome.error.kind : outcome.kind).toBe("fts5-unavailable");
  });
});

describe("the node:sqlite import rule", () => {
  const STATIC_MESSAGE =
    "Load node:sqlite with the literal import() in loadSqlite, never statically.";

  it.each([
    ['import { DatabaseSync } from "node:sqlite";'],
    ['import * as sqlite from "node:sqlite";'],
    ['export { DatabaseSync } from "node:sqlite";'],
  ])("bans a static load in db.ts: %s", async (code) => {
    expect(await restrictedSyntaxMessages("src/store/db.ts", code)).toEqual([STATIC_MESSAGE]);
  });

  it("bans import() of node:sqlite outside db.ts", async () => {
    expect(
      await restrictedSyntaxMessages(
        "src/mcp/server.ts",
        'const load = () => import("node:sqlite");',
      ),
    ).toEqual(["Only src/store/db.ts may import node:sqlite."]);
  });

  it("allows a type import and the literal import() in db.ts", async () => {
    const code = [
      'import type * as NodeSqlite from "node:sqlite";',
      'const load = () => import("node:sqlite");',
    ].join("\n");
    expect(await restrictedSyntaxMessages("src/store/db.ts", code)).toEqual([]);
  });
});

describe("checkpointTruncate", () => {
  it("truncates the WAL of a file database to zero bytes", () => {
    const file = freshFile();
    const database = open({ kind: "file", path: file });
    addEpisode(database, "e1");
    expect(fs.statSync(`${file}-wal`).size).toBeGreaterThan(0);
    expect(database.checkpointTruncate()).toEqual({ kind: "ok", value: undefined });
    expect(fs.statSync(`${file}-wal`).size).toBe(0);
  });

  it("succeeds on an in-memory database, which has no WAL", () => {
    expect(open().checkpointTruncate()).toEqual({ kind: "ok", value: undefined });
  });

  it("refuses to run inside a write transaction", () => {
    const database = open();
    expect(() => database.writeTransaction(() => database.checkpointTruncate())).toThrow(
      "checkpoint inside a write transaction",
    );
  });
});

describe("openBrainDatabase", () => {
  it.skipIf(onWindows)("creates brain.db, its WAL and shm with owner-only permissions", () => {
    const dataDir = path.join(base, `brain-${String(++counter)}`);
    const dataFs = openDataFs(dataDir, process.platform);
    if (dataFs.kind !== "ok") throw new Error("openDataFs failed");
    const outcome = openBrainDatabase(sqlite, dataFs.value);
    if (outcome.kind !== "ok") throw new Error(`open failed: ${JSON.stringify(outcome)}`);
    opened.push(outcome.value);
    addEpisode(outcome.value, "e1");
    expect(fs.statSync(path.join(dataDir, "brain.db")).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.join(dataDir, "brain.db-wal")).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.join(dataDir, "brain.db-shm")).mode & 0o777).toBe(0o600);
    expect(userVersion(outcome.value)).toBe(LATEST);
  });

  it("passes the busy timeout it is given to the connection", () => {
    const dataFs = openDataFs(path.join(base, `brain-${String(++counter)}`), process.platform);
    if (dataFs.kind !== "ok") throw new Error("openDataFs failed");
    const outcome = openBrainDatabase(sqlite, dataFs.value, 1500);
    if (outcome.kind !== "ok") throw new Error(`open failed: ${JSON.stringify(outcome)}`);
    opened.push(outcome.value);
    expect(outcome.value.get("PRAGMA busy_timeout")).toEqual({ timeout: 1500 });
  });

  it.skipIf(onWindows)("narrows a WAL and shm left over with a wider mode", () => {
    const dataDir = path.join(base, `brain-${String(++counter)}`);
    const dataFs = openDataFs(dataDir, process.platform);
    if (dataFs.kind !== "ok") throw new Error("openDataFs failed");
    const first = openBrainDatabase(sqlite, dataFs.value);
    if (first.kind !== "ok") throw new Error(`open failed: ${JSON.stringify(first)}`);
    first.value.close();
    // A crash left these behind from a run that made them 0644.
    for (const name of ["brain.db-wal", "brain.db-shm"]) {
      fs.writeFileSync(path.join(dataDir, name), "");
      fs.chmodSync(path.join(dataDir, name), 0o644);
    }
    const outcome = openBrainDatabase(sqlite, dataFs.value);
    if (outcome.kind !== "ok") throw new Error(`open failed: ${JSON.stringify(outcome)}`);
    opened.push(outcome.value);
    expect([
      fs.statSync(path.join(dataDir, "brain.db-wal")).mode & 0o777,
      fs.statSync(path.join(dataDir, "brain.db-shm")).mode & 0o777,
    ]).toEqual([0o600, 0o600]);
  });

  it.skipIf(onWindows)("narrows a view HMAC key file someone widened to 0644", () => {
    const dataDir = path.join(base, `brain-${String(++counter)}`);
    fs.mkdirSync(dataDir, { recursive: true });
    const keyPath = path.join(dataDir, "view-hmac.key");
    fs.writeFileSync(keyPath, "ab".repeat(32));
    fs.chmodSync(keyPath, 0o644);
    const dataFs = openDataFs(dataDir, process.platform);
    if (dataFs.kind !== "ok") throw new Error("openDataFs failed");
    const outcome = openBrainDatabase(sqlite, dataFs.value);
    if (outcome.kind !== "ok") throw new Error(`open failed: ${JSON.stringify(outcome)}`);
    opened.push(outcome.value);
    expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(keyPath, "utf8")).toBe("ab".repeat(32));
  });

  it("opens the memory when the view HMAC key is a directory Lomet cannot narrow", () => {
    const dataDir = path.join(base, `brain-${String(++counter)}`);
    fs.mkdirSync(path.join(dataDir, "view-hmac.key"), { recursive: true });
    const dataFs = openDataFs(dataDir, process.platform);
    if (dataFs.kind !== "ok") throw new Error("openDataFs failed");
    const outcome = openBrainDatabase(sqlite, dataFs.value);
    if (outcome.kind !== "ok") throw new Error(`open failed: ${JSON.stringify(outcome)}`);
    opened.push(outcome.value);
    expect(userVersion(outcome.value)).toBe(LATEST);
  });

  it("reports a directory in place of the WAL before opening SQLite", () => {
    const dataDir = path.join(base, `brain-${String(++counter)}`);
    fs.mkdirSync(path.join(dataDir, "brain.db-wal"), { recursive: true });
    const dataFs = openDataFs(dataDir, process.platform);
    if (dataFs.kind !== "ok") throw new Error("openDataFs failed");
    expect(openBrainDatabase(sqlite, dataFs.value)).toMatchObject({
      kind: "error",
      error: { kind: "data-fs", error: { kind: "not-a-file" } },
    });
  });

  it("reports a data dir problem before opening SQLite", () => {
    const dataDir = path.join(base, `brain-${String(++counter)}`);
    fs.mkdirSync(path.join(dataDir, "brain.db"), { recursive: true });
    const dataFs = openDataFs(dataDir, process.platform);
    if (dataFs.kind !== "ok") throw new Error("openDataFs failed");
    expect(openBrainDatabase(sqlite, dataFs.value)).toMatchObject({
      kind: "error",
      error: { kind: "data-fs", error: { kind: "not-a-file" } },
    });
  });
});
