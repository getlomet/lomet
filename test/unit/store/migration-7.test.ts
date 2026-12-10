// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Migration 7: lessons into Me (docs/memory-design.md section 10). It adds
// `lessons`, replaces the derived_from trigger, blocks making a project
// secret while a lesson is derived from it, and adds fact_uses.tool. No
// table is rebuilt, so a version 6 database keeps every row and rowid.

import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, type Database, type SqlValue } from "../../../src/store/db.js";
import { migrate, MIGRATIONS, userVersion } from "../../../src/store/migrations.js";
import { sqlite } from "./sqlite.js";

const AT = "2026-12-06T01:00:00.000Z";
const opened: Database[] = [];

afterEach(() => {
  for (const database of opened.splice(0)) database.close();
});

/** A fresh in-memory database at the latest version. */
function open(): Database {
  const outcome = openDatabase(sqlite, { kind: "memory" });
  if (outcome.kind !== "ok") throw new Error(JSON.stringify(outcome));
  opened.push(outcome.value);
  return outcome.value;
}

function attempt(database: Database, sql: string, params: readonly SqlValue[] = []): string {
  const outcome = database.writeTransaction(() => database.run(sql, params));
  if (outcome.kind === "ok") return "ok";
  return outcome.error.kind === "sqlite-error" ? outcome.error.message : "rollback failed";
}

function must(database: Database, sql: string, params: readonly SqlValue[] = []): void {
  const outcome = attempt(database, sql, params);
  if (outcome !== "ok") throw new Error(`setup failed: ${outcome}`);
}

/** Projects pa (not secret) and ps (secret), with Me cards in three statuses and project cards. */
function seed(database: Database): void {
  for (const [id, name, secret] of [
    ["pa", "MV Client A", 0],
    ["ps", "Wedding B", 1],
  ] as const) {
    must(
      database,
      "INSERT INTO projects (id, name, secret, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      [id, name, secret, AT, AT],
    );
  }
  must(
    database,
    "INSERT INTO episodes (id, created_at, origin, actor, content) VALUES ('e1', ?, 'user_typed', 'user', 'x')",
    [AT],
  );
  for (const [id, projectId, status] of [
    ["me-current", null, "current"],
    ["me-pending", null, "pending"],
    ["me-rejected", null, "rejected"],
    ["a1", "pa", "current"],
    ["a2", "pa", "current"],
    ["s1", "ps", "current"],
  ] as const) {
    must(
      database,
      `INSERT INTO facts (id, kind, text, status, origin, trust, confidence, first_seen_at,
         episode_id, created_at, updated_at, project_id)
       VALUES (?, 'fact', 'text', ?, 'user_typed', 0.95, 0.95, ?, 'e1', ?, ?, ?)`,
      [id, status, AT, AT, AT, projectId],
    );
  }
}

function edge(database: Database, fromId: string, toId: string): string {
  return attempt(
    database,
    "INSERT INTO edges (from_id, to_id, type, created_at) VALUES (?, ?, 'derived_from', ?)",
    [fromId, toId, AT],
  );
}

describe("migration 7 on a fresh database", () => {
  it("comes right before migration 8, the confirm code mark", () => {
    expect(MIGRATIONS[6]?.version).toBe(7);
    expect(MIGRATIONS.at(-1)?.version).toBe(8);
    expect(userVersion(open())).toBe(8);
  });

  it("lets a derived_from edge go only from a pending or current Me card to a project that is not secret", () => {
    const database = open();
    seed(database);
    const refused = "derived_from goes from a pending or current Me card";

    expect(edge(database, "me-current", "a1")).toBe("ok");
    expect(edge(database, "me-pending", "a1")).toBe("ok");
    // A lesson the user turned down gains no source.
    expect(edge(database, "me-rejected", "a2")).toContain(refused);
    expect(edge(database, "a2", "a1")).toContain(refused);
    expect(edge(database, "me-pending", "s1")).toContain(refused);
    expect(edge(database, "me-pending", "me-current")).toContain(refused);
  });

  it("keeps a lessons row for a Me card only, and drops it with the card", () => {
    const database = open();
    seed(database);
    const insert =
      "INSERT INTO lessons (fact_id, left_out, proposed_by, proposed_at) VALUES (?, ?, ?, ?)";

    expect(
      attempt(database, insert, ["me-pending", '["client names"]', "ai:claude-code", AT]),
    ).toBe("ok");
    must(database, "UPDATE facts SET status = 'pending' WHERE id IN ('a1', 'me-current')");
    expect(attempt(database, insert, ["a1", "[]", "ai:claude-code", AT])).toContain(
      "a lesson is a Me card",
    );
    expect(attempt(database, insert, ["me-current", "{}", "ai:claude-code", AT])).toContain(
      "CHECK constraint failed",
    );
    expect(attempt(database, insert, ["me-current", "[]", "user", AT])).toContain(
      "CHECK constraint failed",
    );
    expect(
      attempt(database, "UPDATE lessons SET decision = 'maybe' WHERE fact_id = 'me-pending'"),
    ).toContain("CHECK constraint failed");
    expect(
      attempt(database, "UPDATE lessons SET decision = 'cancelled' WHERE fact_id = 'me-pending'"),
    ).toBe("ok");
  });

  it("adds a lessons row only to a pending card, so a lesson is never trusted on its own", () => {
    const database = open();
    seed(database);
    const insert = "INSERT INTO lessons (fact_id, proposed_by, proposed_at) VALUES (?, ?, ?)";

    for (const factId of ["me-current", "me-rejected"]) {
      expect(attempt(database, insert, [factId, "ai:claude-code", AT])).toContain(
        "a lesson starts as a pending card",
      );
    }
    expect(attempt(database, insert, ["me-pending", "ai:claude-code", AT])).toBe("ok");
  });

  it("refuses to make a project secret while a lesson is derived from it", () => {
    const database = open();
    seed(database);
    must(
      database,
      "INSERT INTO edges (from_id, to_id, type, created_at) VALUES ('me-current', 'a1', 'derived_from', ?)",
      [AT],
    );

    expect(attempt(database, "UPDATE projects SET secret = 1 WHERE id = 'pa'")).toContain(
      "a project is made secret only when no lesson is derived from it",
    );
    // Another change of the project is not blocked, nor is making a secret one not secret.
    expect(attempt(database, "UPDATE projects SET updated_at = 'later' WHERE id = 'pa'")).toBe(
      "ok",
    );
    expect(attempt(database, "UPDATE projects SET secret = 0 WHERE id = 'ps'")).toBe("ok");

    must(database, "DELETE FROM edges WHERE type = 'derived_from'");
    expect(attempt(database, "UPDATE projects SET secret = 1 WHERE id = 'pa'")).toBe("ok");
  });

  it("takes recall, expand and hook as the tool of a use, and nothing else", () => {
    const database = open();
    seed(database);
    const insert =
      "INSERT INTO fact_uses (fact_id, client, channel, used_at, tool) VALUES ('a1', 'c', 'mcp', ?, ?)";
    for (const tool of ["recall", "expand", "hook", null]) {
      expect(attempt(database, insert, [AT, tool]), String(tool)).toBe("ok");
    }
    expect(attempt(database, insert, [AT, "forget"])).toContain("CHECK constraint failed");
  });
});

describe("migration 7 on a version 6 database", () => {
  it("keeps every row and rowid, and gives the old uses no tool", () => {
    const raw = new sqlite.DatabaseSync(":memory:");
    raw.exec("PRAGMA foreign_keys = ON");
    for (const migration of MIGRATIONS.slice(0, 6)) raw.exec(migration.sql);
    raw.exec("PRAGMA user_version = 6");
    const database = wrapRaw(raw);
    seed(database);
    must(
      database,
      "INSERT INTO edges (from_id, to_id, type, created_at) VALUES ('me-current', 'a1', 'derived_from', ?)",
      [AT],
    );
    must(
      database,
      "INSERT INTO fact_uses (fact_id, client, channel, used_at, card_project_id, session_project_id) VALUES ('a1', 'c', 'mcp', ?, 'pa', 'pa')",
      [AT],
    );
    must(
      database,
      "INSERT INTO ops (id, at, actor, type, fact_id) VALUES ('o1', ?, 'user', 'remember', 'a1')",
      [AT],
    );
    const tables = ["projects", "facts", "edges", "fact_uses", "ops", "episodes"];
    const dump = (): unknown =>
      tables.map((table) =>
        database
          .all(`SELECT rowid AS kept_rowid, * FROM ${table} ORDER BY rowid`)
          // tool is this migration's; confirmed_by comes from migration 8.
          .map((row) =>
            Object.fromEntries(
              Object.entries(row).filter(([key]) => key !== "tool" && key !== "confirmed_by"),
            ),
          ),
      );
    const before = dump();

    expect(migrate(database)).toEqual({ kind: "ok", value: { from: 6, to: 8 } });

    expect(userVersion(database)).toBe(8);
    expect(dump()).toEqual(before);
    expect(database.all("SELECT tool FROM fact_uses")).toEqual([{ tool: null }]);
    expect(database.all("PRAGMA foreign_key_check")).toEqual([]);
    // An edge from before stays, and now blocks making its project secret.
    expect(attempt(database, "UPDATE projects SET secret = 1 WHERE id = 'pa'")).toContain(
      "no lesson is derived from it",
    );
    raw.close();
  });
});

/** The store's Database interface over a raw connection, for a database below the latest version. */
function wrapRaw(raw: InstanceType<typeof sqlite.DatabaseSync>): Database {
  const database: Database = {
    exec: (sql) => {
      raw.exec(sql);
    },
    run: (sql, params = []) => Number(raw.prepare(sql).run(...params).changes),
    get: (sql, params = []) => raw.prepare(sql).get(...params),
    all: (sql, params = []) => raw.prepare(sql).all(...params),
    writeTransaction: (work) => {
      raw.exec("BEGIN IMMEDIATE");
      try {
        const value = work();
        raw.exec("COMMIT");
        return { kind: "ok", value };
      } catch (error) {
        raw.exec("ROLLBACK");
        if (error instanceof Error && "errcode" in error) {
          return {
            kind: "error",
            error: { kind: "sqlite-error", errcode: 0, errstr: "", message: error.message },
          };
        }
        throw error;
      }
    },
    checkpointTruncate: () => ({ kind: "ok", value: undefined }),
    close: () => undefined,
  };
  return database;
}
