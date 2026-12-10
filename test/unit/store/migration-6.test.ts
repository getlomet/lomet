// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Migration 6: the two layers (docs/memory-design.md section 9). It adds
// `projects`, `facts.project_id`, the `derived_from` edge type, the
// `project_create` and `project_update` op types and two fact_uses columns.
// A database at version 5 upgrades with every row, rowid and link kept and
// every card a Me card; undo and the permanent delete work on it afterwards.
// The triggers keep cards in their layer.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { ok } from "../../../src/core/result.js";
import { edit, pause, supersede } from "../../../src/memory/lifecycle.js";
import { undo } from "../../../src/memory/ops.js";
import {
  confirmDelete,
  finishPendingPurge,
  issueDeleteCode,
  type ViewRewrite,
} from "../../../src/memory/purge.js";
import { recall } from "../../../src/memory/recall.js";
import { remember } from "../../../src/memory/remember.js";
import { OP_TYPES } from "../../../src/memory/types.js";
import { ME_ONLY } from "../../../src/memory/visible.js";
import { openDatabase, type Database, type SqlValue } from "../../../src/store/db.js";
import { migrate, MIGRATIONS, userVersion } from "../../../src/store/migrations.js";
import {
  HOUR_MS,
  openTestStore,
  recordPrompt,
  typed,
  value,
  type TestStore,
  LIBRARY_UNDO,
} from "../memory/write-context.js";
import { sqlite } from "./sqlite.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-m6-")));
const opened: Database[] = [];
const stores: TestStore[] = [];
let counter = 0;

afterEach(() => {
  for (const database of opened.splice(0)) database.close();
  for (const store of stores.splice(0)) store.close();
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const AT = "2026-11-26T03:00:00.000Z";
const noView: ViewRewrite = () => ok(undefined);

function freshFile(): string {
  counter++;
  return path.join(base, `brain-${String(counter)}.db`);
}

function open(dbPath?: string): Database {
  const outcome = openDatabase(
    sqlite,
    dbPath === undefined ? { kind: "memory" } : { kind: "file", path: dbPath },
  );
  if (outcome.kind !== "ok") throw new Error(`openDatabase failed: ${JSON.stringify(outcome)}`);
  opened.push(outcome.value);
  return outcome.value;
}

function testStore(dbPath?: string): TestStore {
  const store = openTestStore(
    dbPath === undefined ? { kind: "memory" } : { kind: "file", path: dbPath },
  );
  stores.push(store);
  return store;
}

/** Tables copied into the version 5 database, parents first. */
const COPIED_TABLES = [
  "episodes",
  "facts",
  "ops",
  "fact_versions",
  "edges",
  "fact_uses",
  "ask_log",
  "delete_codes",
  "recent_prompts",
  "meta",
  "facts_fts_words",
  "facts_fts_trigram",
] as const;

/** Columns migration 6 adds; a version 5 database does not have them. */
const ADDED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  facts: ["project_id"],
  // tool comes from migration 7, which the upgrade below runs as well.
  fact_uses: ["card_project_id", "session_project_id", "tool"],
  recent_prompts: ["project_id"],
  // From migration 8, which the upgrade below runs as well.
  ops: ["confirmed_by"],
};

interface Version5 {
  readonly dbPath: string;
  readonly ids: {
    readonly edited: string;
    readonly paused: string;
    readonly replaced: string;
    readonly replacement: string;
    readonly kept: string;
    readonly deleted: string;
  };
  readonly ops: {
    readonly edit: string;
    readonly undoOfEdit: string;
    readonly pause: string;
    readonly deleteTombstone: string;
  };
}

/**
 * A database as version 5 left it, holding what the real write path wrote:
 * cards, an edit and its undo, a pause, a card that replaced another (a
 * `supersedes` edge), an `about` edge, uses, an ask-back row, recent prompts
 * and the tombstone of a permanent delete. The rows are made on a current store and
 * copied, column for column, into a database built from migrations 1 to 5.
 */
function databaseAtVersion5(): Version5 {
  const donor = testStore();
  const card = (text: string): string => value(remember(donor.context, typed(text))).factId;
  const edited = card("We deploy on Fridays");
  const paused = card("The office closes at six");
  const replaced = card("The build uses npm");
  const replacement = card("The build uses pnpm");
  const kept = card("Somchai owns the release notes");
  const deleted = card("The door code is 4471");

  const editOp = value(
    edit(donor.context, { factId: edited, text: "We deploy on Thursdays" }),
  ).opId;
  const undoOfEdit = value(undo(donor.context, editOp, LIBRARY_UNDO)).opId;
  const pauseOp = value(pause(donor.context, { factId: paused, actor: "user" })).opId;
  value(supersede(donor.context, { supersededId: replaced, byId: replacement }));
  donor.write("INSERT INTO edges (from_id, to_id, type, created_at) VALUES (?, ?, 'about', ?)", [
    kept,
    edited,
    AT,
  ]);
  value(
    recall(donor.context, {
      query: "release notes build",
      client: "claude-code",
      channel: "mcp",
      layer: ME_ONLY,
    }),
  );
  donor.write("INSERT INTO ask_log (fact_id, asked_on, asked_at) VALUES (?, '2026-11-26', ?)", [
    kept,
    AT,
  ]);
  recordPrompt(donor, "we deploy on thursdays now");
  recordPrompt(donor, "who owns the release notes?");
  const issued = value(issueDeleteCode(donor.deleteContext, deleted, new Map()));
  value(confirmDelete(donor.context, deleted, issued.code, noView));
  finishPendingPurge(donor.database, noView, donor.context.nowMs());
  const tombstone = donor.database.get("SELECT id FROM ops WHERE type = 'delete'")?.id;
  if (typeof tombstone !== "string") throw new Error("the delete left no tombstone");

  const dbPath = freshFile();
  const raw = new sqlite.DatabaseSync(dbPath);
  // Off while the rows go in table by table; the checks below run with it on.
  raw.exec("PRAGMA foreign_keys = OFF");
  for (const migration of MIGRATIONS.slice(0, 5)) raw.exec(migration.sql);
  raw.exec("PRAGMA user_version = 5");
  for (const table of COPIED_TABLES) {
    const added = ADDED_COLUMNS[table] ?? [];
    for (const row of donor.database.all(`SELECT rowid AS copied_rowid, * FROM ${table}`)) {
      const columns = Object.keys(row).filter(
        (column) => column !== "copied_rowid" && !added.includes(column),
      );
      const values: SqlValue[] = [row.copied_rowid ?? null];
      for (const column of columns) values.push(row[column] ?? null);
      raw
        .prepare(
          `INSERT INTO ${table} (rowid, ${columns.join(", ")})
           VALUES (${["?", ...columns.map(() => "?")].join(", ")})`,
        )
        .run(...values);
    }
  }
  raw.exec("PRAGMA foreign_keys = ON");
  if (raw.prepare("PRAGMA foreign_key_check").all().length > 0) {
    throw new Error("the version 5 seed breaks a foreign key");
  }
  raw.close();
  return {
    dbPath,
    ids: { edited, paused, replaced, replacement, kept, deleted },
    ops: { edit: editOp, undoOfEdit, pause: pauseOp, deleteTombstone: tombstone },
  };
}

type AllRows = (sql: string) => readonly Readonly<Record<string, unknown>>[];

/** Every row the migration must keep, with rowids, by the columns version 5 had. */
function dataOf(all: AllRows): Readonly<Record<string, unknown>> {
  const data: Record<string, unknown> = {};
  for (const table of COPIED_TABLES) {
    const added = ADDED_COLUMNS[table] ?? [];
    data[table] = all(`SELECT rowid AS kept_rowid, * FROM ${table} ORDER BY rowid`).map((row) =>
      Object.fromEntries(Object.entries(row).filter(([column]) => !added.includes(column))),
    );
  }
  return data;
}

function rawData(dbPath: string): Readonly<Record<string, unknown>> {
  const raw = new sqlite.DatabaseSync(dbPath);
  const data = dataOf((sql) => raw.prepare(sql).all());
  raw.close();
  return data;
}

function schemaNames(database: Database, like: string): readonly string[] {
  return database
    .all("SELECT type, name FROM sqlite_schema WHERE name LIKE ? ORDER BY type, name", [like])
    .map((row) => `${String(row.type)} ${String(row.name)}`);
}

function columnsOf(database: Database, table: string): readonly string[] {
  return database.all(`PRAGMA table_xinfo(${table})`).map((row) => String(row.name));
}

/** Runs one statement in its own transaction; the SQLite message when it is refused. */
function attempt(database: Database, sql: string, params: readonly SqlValue[] = []): string {
  const outcome = database.writeTransaction(() => database.run(sql, params));
  if (outcome.kind === "ok") return "ok";
  return outcome.error.kind === "sqlite-error" ? outcome.error.message : "rollback failed";
}

function must(database: Database, sql: string, params: readonly SqlValue[] = []): void {
  const outcome = attempt(database, sql, params);
  if (outcome !== "ok") throw new Error(`setup failed: ${outcome}`);
}

/** A fresh database with a project that is not secret, a secret one, and cards in each layer. */
function layered(): Database {
  const database = open();
  for (const [id, name, secret] of [
    ["pa", "MV Client A", 0],
    ["pb", "Reel Coffee Shop", 0],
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
  for (const [id, projectId] of [
    ["me1", null],
    ["me2", null],
    ["a1", "pa"],
    ["a2", "pa"],
    ["b1", "pb"],
    ["s1", "ps"],
  ] as const) {
    must(
      database,
      `INSERT INTO facts (id, kind, text, status, origin, trust, confidence, first_seen_at,
         episode_id, created_at, updated_at, project_id)
       VALUES (?, 'fact', 'text', 'current', 'user_typed', 0.95, 0.95, ?, 'e1', ?, ?, ?)`,
      [id, AT, AT, AT, projectId],
    );
  }
  return database;
}

function edge(database: Database, fromId: string, toId: string, type: string): string {
  return attempt(
    database,
    "INSERT INTO edges (from_id, to_id, type, created_at) VALUES (?, ?, ?, ?)",
    [fromId, toId, type, AT],
  );
}

describe("migration 6 on a fresh database", () => {
  it("comes before migration 7, the lessons for Me", () => {
    expect(MIGRATIONS.map((migration) => migration.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(userVersion(open())).toBe(8);
  });

  it("adds the projects table, the layer column and the use columns", () => {
    const database = open();

    expect(columnsOf(database, "projects")).toEqual([
      "id",
      "name",
      "secret",
      "private_terms",
      "folder",
      "created_at",
      "updated_at",
    ]);
    expect(columnsOf(database, "facts")).toContain("project_id");
    // The AI-visible view shows the column too, so every read can filter by it.
    expect(columnsOf(database, "ai_visible_layers")).toContain("project_id");
    expect(columnsOf(database, "recent_prompts")).toContain("project_id");
    expect(columnsOf(database, "fact_uses")).toEqual([
      "fact_id",
      "client",
      "channel",
      "used_at",
      "card_project_id",
      "session_project_id",
      // Migration 7.
      "tool",
    ]);
    expect(schemaNames(database, "facts_by_project")).toEqual(["index facts_by_project"]);
    expect(schemaNames(database, "%before_6")).toEqual([]);
  });

  it("accepts the new op types and every type the code knows", () => {
    const database = open();
    for (const type of OP_TYPES) {
      expect(
        attempt(database, "INSERT INTO ops (id, at, actor, type) VALUES (?, ?, 'user', ?)", [
          `t-${type}`,
          AT,
          type,
        ]),
        type,
      ).toBe("ok");
    }
    expect(OP_TYPES).toContain("project_create");
    expect(OP_TYPES).toContain("project_update");
    expect(
      attempt(
        database,
        "INSERT INTO ops (id, at, actor, type) VALUES ('x', ?, 'user', 'project_delete')",
        [AT],
      ),
    ).toContain("CHECK constraint failed");
  });

  it("keeps project names unique whatever the case, and never empty", () => {
    const database = layered();
    const insert =
      "INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, '2026', '2026')";

    expect(attempt(database, insert, ["p2", "mv client a"])).toContain("UNIQUE constraint failed");
    expect(attempt(database, insert, ["p3", "   "])).toContain("CHECK constraint failed");
    expect(attempt(database, insert, ["p4", "Another"])).toBe("ok");
    expect(
      database.get("SELECT secret, private_terms, folder FROM projects WHERE id = 'p4'"),
    ).toEqual({ secret: 0, private_terms: "[]", folder: null });
  });

  it("refuses a secret flag, private words or a folder outside the schema", () => {
    const database = layered();

    expect(attempt(database, "UPDATE projects SET secret = 2 WHERE id = 'pa'")).toContain(
      "CHECK constraint failed",
    );
    expect(
      attempt(database, "UPDATE projects SET private_terms = 'not json' WHERE id = 'pa'"),
    ).toContain("CHECK constraint failed");
    expect(
      attempt(database, `UPDATE projects SET private_terms = '{"a":1}' WHERE id = 'pa'`),
    ).toContain("CHECK constraint failed");
    expect(attempt(database, "UPDATE projects SET folder = '/work/a' WHERE id = 'pa'")).toBe("ok");
    expect(attempt(database, "UPDATE projects SET folder = '/work/a' WHERE id = 'pb'")).toContain(
      "UNIQUE constraint failed",
    );
  });

  it("keeps ai_visible_facts to current Me cards, so an older running build reads no project card", () => {
    const database = layered();
    must(database, "UPDATE facts SET status = 'paused' WHERE id = 'me2'");

    expect(database.all("SELECT id FROM ai_visible_facts ORDER BY id")).toEqual([{ id: "me1" }]);
    expect(
      database.get("SELECT count(*) AS n FROM ai_visible_facts WHERE project_id IS NOT NULL"),
    ).toEqual({ n: 0 });
  });

  it("holds the current cards of every layer in ai_visible_layers", () => {
    const database = layered();
    must(database, "UPDATE facts SET status = 'paused' WHERE id = 'me2'");

    expect(database.all("SELECT id FROM ai_visible_layers ORDER BY id")).toEqual(
      ["a1", "a2", "b1", "me1", "s1"].map((id) => ({ id })),
    );
  });

  it("refuses a card whose project does not exist", () => {
    const database = layered();
    expect(
      attempt(
        database,
        `INSERT INTO facts (id, kind, text, status, origin, trust, confidence, first_seen_at,
           episode_id, created_at, updated_at, project_id)
         VALUES ('x1', 'fact', 'text', 'current', 'user_typed', 0.95, 0.95, ?, 'e1', ?, ?, 'nope')`,
        [AT, AT, AT],
      ),
    ).toContain("FOREIGN KEY constraint failed");
  });
});

describe("the layer triggers", () => {
  it("never let a card move to another layer", () => {
    const database = layered();
    const moved = "a card never moves to another layer";

    expect(attempt(database, "UPDATE facts SET project_id = 'pa' WHERE id = 'me1'")).toContain(
      moved,
    );
    expect(attempt(database, "UPDATE facts SET project_id = NULL WHERE id = 'a1'")).toContain(
      moved,
    );
    expect(attempt(database, "UPDATE facts SET project_id = 'pb' WHERE id = 'a1'")).toContain(
      moved,
    );
    // Writing the same layer again is no move, and other columns stay free.
    expect(attempt(database, "UPDATE facts SET project_id = 'pa' WHERE id = 'a1'")).toBe("ok");
    expect(attempt(database, "UPDATE facts SET project_id = NULL WHERE id = 'me1'")).toBe("ok");
    expect(attempt(database, "UPDATE facts SET text = 'new' WHERE id = 'a1'")).toBe("ok");
  });

  it("let a derived_from edge go only from a Me card to a card of a project that is not secret", () => {
    const database = layered();
    // Migration 7 words the trigger anew and also needs the Me card pending or current.
    const refused =
      "derived_from goes from a pending or current Me card to a card of a project that is not secret";

    expect(edge(database, "me1", "a1", "derived_from")).toBe("ok");
    expect(edge(database, "me1", "b1", "derived_from")).toBe("ok");
    // Nothing is derived from a secret project.
    expect(edge(database, "me1", "s1", "derived_from")).toContain(refused);
    // Only a Me card is a lesson.
    expect(edge(database, "a2", "a1", "derived_from")).toContain(refused);
    expect(edge(database, "b1", "a1", "derived_from")).toContain(refused);
    expect(edge(database, "s1", "a1", "derived_from")).toContain(refused);
    // A lesson comes from a project card, not from another Me card.
    expect(edge(database, "me1", "me2", "derived_from")).toContain(refused);
  });

  it("keep a supersedes edge inside one layer", () => {
    const database = layered();
    const refused = "a card is replaced only by a card of the same layer";

    expect(edge(database, "me1", "me2", "supersedes")).toBe("ok");
    expect(edge(database, "a1", "a2", "supersedes")).toBe("ok");
    expect(edge(database, "a1", "me1", "supersedes")).toContain(refused);
    expect(edge(database, "me1", "a1", "supersedes")).toContain(refused);
    expect(edge(database, "a1", "b1", "supersedes")).toContain(refused);
    expect(edge(database, "s1", "a1", "supersedes")).toContain(refused);
  });

  it("leave about edges alone and refuse any update of an edge", () => {
    const database = layered();

    expect(edge(database, "a1", "me1", "about")).toBe("ok");
    expect(edge(database, "me1", "me2", "supersedes")).toBe("ok");
    // An update could turn an allowed edge into a refused one.
    expect(
      attempt(database, "UPDATE edges SET type = 'derived_from' WHERE from_id = 'me1'"),
    ).toContain("edges are never updated");
    expect(attempt(database, "UPDATE edges SET to_id = 'a2' WHERE from_id = 'a1'")).toContain(
      "edges are never updated",
    );
    expect(edge(database, "me1", "a1", "related")).toContain("CHECK constraint failed");
  });
});

describe("migration 6 on a version 5 database", () => {
  it("refuses the new rows before the upgrade", () => {
    const { dbPath, ids } = databaseAtVersion5();
    const raw = new sqlite.DatabaseSync(dbPath);

    expect(() => {
      raw.exec(
        `INSERT INTO ops (id, at, actor, type) VALUES ('p1', '${AT}', 'user', 'project_create')`,
      );
    }).toThrow(/CHECK constraint failed/u);
    expect(() => {
      raw.exec(
        `INSERT INTO edges (from_id, to_id, type, created_at)
         VALUES ('${ids.kept}', '${ids.paused}', 'derived_from', '${AT}')`,
      );
    }).toThrow(/CHECK constraint failed/u);
    raw.close();
  });

  it("keeps every card, op, edge, version and use, with their rowids", () => {
    const { dbPath } = databaseAtVersion5();
    const before = rawData(dbPath);
    // The seed holds something of each kind, or the comparison proves little.
    for (const table of [
      "facts",
      "ops",
      "edges",
      "fact_versions",
      "fact_uses",
      "ask_log",
      "recent_prompts",
    ]) {
      expect(before[table], table).not.toEqual([]);
    }

    const database = open(dbPath);

    // Migrations 6 and 7 both run.
    expect(userVersion(database)).toBe(8);
    expect(dataOf((sql) => database.all(sql))).toEqual(before);
    expect(database.all("PRAGMA foreign_key_check")).toEqual([]);
    expect(schemaNames(database, "%before_6")).toEqual([]);
    expect(schemaNames(database, "ops%")).toEqual([
      "index ops_by_fact",
      "index ops_by_time",
      "table ops",
    ]);
    expect(schemaNames(database, "edges%")).toEqual([
      "index edges_by_target",
      "table edges",
      "trigger edges_derived_from_layers",
      "trigger edges_no_update",
      "trigger edges_supersedes_one_layer",
    ]);
  });

  it("makes every card that was there a Me card, and leaves old uses and prompts without a project", () => {
    const { dbPath } = databaseAtVersion5();
    const database = open(dbPath);

    expect(database.get("SELECT count(*) AS n FROM facts WHERE project_id IS NOT NULL")?.n).toBe(0);
    expect(database.all("SELECT text, project_id FROM recent_prompts ORDER BY rowid")).toEqual([
      { text: "we deploy on thursdays now", project_id: null },
      { text: "who owns the release notes?", project_id: null },
    ]);
    expect(database.get("SELECT count(*) AS n FROM projects")?.n).toBe(0);
    expect(
      database.get(
        `SELECT count(*) AS n FROM fact_uses
         WHERE card_project_id IS NOT NULL OR session_project_id IS NOT NULL`,
      )?.n,
    ).toBe(0);
  });

  it("keeps the links between ops, and between versions and their ops", () => {
    const { dbPath, ops } = databaseAtVersion5();
    const database = open(dbPath);

    expect(database.get("SELECT undoes FROM ops WHERE id = ?", [ops.undoOfEdit])?.undoes).toBe(
      ops.edit,
    );
    expect(
      database.get("SELECT fact_id, before_json, after_json FROM ops WHERE id = ?", [
        ops.deleteTombstone,
      ]),
    ).toMatchObject({ before_json: null, after_json: null });
    // undoes must still name an op, and a version row must still name its op.
    expect(
      attempt(
        database,
        "INSERT INTO ops (id, at, actor, type, undoes) VALUES ('o9', ?, 'user', 'undo', 'nope')",
        [AT],
      ),
    ).toContain("FOREIGN KEY constraint failed");
    expect(attempt(database, "DELETE FROM ops WHERE id = ?", [ops.edit])).toContain(
      "FOREIGN KEY constraint failed",
    );
  });

  it("still undoes a change made before the upgrade", () => {
    const { dbPath, ids, ops } = databaseAtVersion5();
    const store = testStore(dbPath);
    // Later than the seed's clock, so new ids do not repeat old ones.
    store.advance(HOUR_MS);
    expect(store.fact(ids.paused).status).toBe("paused");

    const undone = value(undo(store.context, ops.pause, LIBRARY_UNDO));

    expect(undone.undoneOpId).toBe(ops.pause);
    expect(store.fact(ids.paused)).toMatchObject({ status: "current", projectId: null });
    expect(undo(store.context, ops.edit, LIBRARY_UNDO)).toEqual({
      kind: "error",
      error: { kind: "already-undone", undoneBy: ops.undoOfEdit },
    });
    expect(undo(store.context, ops.deleteTombstone, LIBRARY_UNDO)).toEqual({
      kind: "error",
      error: { kind: "not-undoable", type: "delete" },
    });
    expect(store.database.all("PRAGMA foreign_key_check")).toEqual([]);
  });

  it("still deletes a card for good after the upgrade, with its edges, versions and uses", () => {
    const { dbPath, ids } = databaseAtVersion5();
    const store = testStore(dbPath);
    store.advance(HOUR_MS);
    const count = (sql: string): number => store.count(sql, [ids.replacement, ids.replacement]);
    expect(count("SELECT count(*) AS n FROM edges WHERE from_id = ? OR to_id = ?")).toBeGreaterThan(
      0,
    );

    const issued = value(issueDeleteCode(store.deleteContext, ids.replacement, new Map()));
    const deleted = value(confirmDelete(store.context, ids.replacement, issued.code, noView));

    expect(deleted.cardIds).toContain(ids.replacement);
    expect(store.count("SELECT count(*) AS n FROM facts WHERE id = ?", [ids.replacement])).toBe(0);
    expect(count("SELECT count(*) AS n FROM edges WHERE from_id = ? OR to_id = ?")).toBe(0);
    expect(count("SELECT count(*) AS n FROM fact_uses WHERE fact_id = ? OR fact_id = ?")).toBe(0);
    expect(
      store.count("SELECT count(*) AS n FROM ops WHERE type = 'delete' AND fact_id = ?", [
        ids.replacement,
      ]),
    ).toBe(1);
    // The tombstone from before the upgrade is still there, beside the new one.
    expect(store.count("SELECT count(*) AS n FROM ops WHERE type = 'delete'")).toBeGreaterThan(1);
    expect(store.database.all("PRAGMA foreign_key_check")).toEqual([]);
  });

  it("still finds the old cards by search, in Me", () => {
    const { dbPath, ids } = databaseAtVersion5();
    const store = testStore(dbPath);
    store.advance(HOUR_MS);

    const recalled = value(
      recall(store.context, {
        query: "release notes",
        client: "claude-code",
        channel: "mcp",
        layer: ME_ONLY,
      }),
    );

    expect(recalled.facts.map(({ fact }) => fact.id)).toContain(ids.kept);
  });

  it("is a no-op on a database already at the latest version", () => {
    const { dbPath } = databaseAtVersion5();
    const first = open(dbPath);
    const before = dataOf((sql) => first.all(sql));

    expect(migrate(first)).toEqual({ kind: "ok", value: { from: 8, to: 8 } });
    first.close();
    opened.splice(opened.indexOf(first), 1);

    const reopened = open(dbPath);
    expect(userVersion(reopened)).toBe(8);
    expect(dataOf((sql) => reopened.all(sql))).toEqual(before);
  });
});
