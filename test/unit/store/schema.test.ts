// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Migration 1's CHECK constraints and src/memory/types.ts must list the same
// values; these tests fail when one changes without the other.

import { afterAll, describe, expect, it } from "vitest";
import {
  EDGE_TYPES,
  FACT_KINDS,
  FACT_LABELS,
  FACT_STATUSES,
  HOOK_OUTCOMES,
  HOOK_SOURCES,
  OP_TYPES,
  ORIGINS,
  USE_CHANNELS,
} from "../../../src/memory/types.js";
import { openDatabase, type Database, type SqlValue } from "../../../src/store/db.js";
import { sqlite } from "./sqlite.js";

const opened: Database[] = [];

afterAll(() => {
  for (const database of opened) database.close();
});

const NOW = "2026-11-26T03:00:00.000Z";

function freshDatabase(): Database {
  const outcome = openDatabase(sqlite, { kind: "memory" });
  if (outcome.kind !== "ok") throw new Error(`openDatabase failed: ${JSON.stringify(outcome)}`);
  opened.push(outcome.value);
  const database = outcome.value;
  write(
    database,
    "INSERT INTO episodes (id, created_at, origin, actor, content) VALUES ('e1', ?, 'user_typed', 'user', 'x')",
    [NOW],
  );
  write(database, insertFact, factValues({ id: "f0" }));
  write(database, "INSERT INTO ops (id, at, actor, type) VALUES ('o0', ?, 'user', 'remember')", [
    NOW,
  ]);
  return database;
}

function write(database: Database, sql: string, params: readonly SqlValue[]): boolean {
  return database.writeTransaction(() => database.run(sql, params)).kind === "ok";
}

const insertFact = `INSERT INTO facts (id, kind, text, status, label, origin, trust, confidence,
  first_seen_at, episode_id, created_at, updated_at, pinned)
  VALUES (?, ?, 'text', ?, ?, ?, ?, 0.5, ?, ?, ?, ?, ?)`;

interface FactOverrides {
  readonly id: string;
  readonly kind?: string;
  readonly status?: string;
  readonly label?: string | null;
  readonly origin?: string;
  readonly trust?: number;
  readonly episodeId?: string;
  readonly pinned?: number;
}

function factValues(overrides: FactOverrides): readonly SqlValue[] {
  return [
    overrides.id,
    overrides.kind ?? "fact",
    overrides.status ?? "current",
    overrides.label ?? null,
    overrides.origin ?? "user_typed",
    overrides.trust ?? 0.95,
    NOW,
    overrides.episodeId ?? "e1",
    NOW,
    NOW,
    overrides.pinned ?? 0,
  ];
}

describe("migration 1 constraints", () => {
  it("accepts every fact kind, status, label and origin in the memory types", () => {
    const database = freshDatabase();
    const accepted = [
      ...FACT_KINDS.map((kind) =>
        write(database, insertFact, factValues({ id: `k-${kind}`, kind })),
      ),
      ...FACT_STATUSES.map((status) =>
        write(database, insertFact, factValues({ id: `s-${status}`, status })),
      ),
      ...FACT_LABELS.map((label) =>
        write(database, insertFact, factValues({ id: `l-${label}`, label })),
      ),
      ...ORIGINS.map((origin) =>
        write(database, insertFact, factValues({ id: `o-${origin}`, origin })),
      ),
    ];
    expect(accepted.every(Boolean)).toBe(true);
  });

  it("rejects fact values outside the memory types", () => {
    const database = freshDatabase();
    const rejected = [
      factValues({ id: "a", kind: "secret" }),
      factValues({ id: "b", status: "visible" }),
      factValues({ id: "c", label: "verified" }),
      factValues({ id: "d", origin: "email" }),
      factValues({ id: "e", trust: 1.5 }),
      factValues({ id: "f", pinned: 2 }),
    ].map((values) => write(database, insertFact, values));
    expect(rejected).toEqual([false, false, false, false, false, false]);
  });

  it("refuses a fact whose episode does not exist", () => {
    const database = freshDatabase();
    expect(write(database, insertFact, factValues({ id: "f1", episodeId: "missing" }))).toBe(false);
  });

  it("accepts every op type and only user, system or ai:<client> actors", () => {
    const database = freshDatabase();
    const insertOp = "INSERT INTO ops (id, at, actor, type) VALUES (?, ?, ?, ?)";
    const types = OP_TYPES.map((type) =>
      write(database, insertOp, [`t-${type}`, NOW, "user", type]),
    );
    expect(types.every(Boolean)).toBe(true);
    const actors = ["system", "ai:claude-code", "ai:", "bot", "AI:x"].map((actor) =>
      write(database, insertOp, [`a-${actor}`, NOW, actor, "edit"]),
    );
    expect(actors).toEqual([true, true, false, false, false]);
    expect(write(database, insertOp, ["bad-type", NOW, "user", "promote"])).toBe(false);
  });

  it("accepts every edge type and use channel and rejects others", () => {
    const database = freshDatabase();
    write(database, insertFact, factValues({ id: "f1" }));
    const insertEdge =
      "INSERT INTO edges (from_id, to_id, type, created_at) VALUES ('f1', 'f0', ?, ?)";
    const insertUse =
      "INSERT INTO fact_uses (fact_id, client, channel, used_at) VALUES ('f0', 'claude-code', ?, ?)";
    // Between two Me cards. `derived_from` needs a project card to point at
    // (migration-6.test.ts), so here only the CHECK is asked: it gets past
    // the type list and is stopped by its trigger, not by the CHECK.
    expect(EDGE_TYPES).toEqual(["about", "supersedes", "derived_from"]);
    expect(["about", "supersedes"].map((type) => write(database, insertEdge, [type, NOW]))).toEqual(
      [true, true],
    );
    const derived = database.writeTransaction(() =>
      database.run(insertEdge, ["derived_from", NOW]),
    );
    expect(
      derived.kind === "error" && derived.error.kind === "sqlite-error"
        ? derived.error.message
        : "accepted",
    ).toContain("derived_from goes from a pending or current Me card");
    expect(write(database, insertEdge, ["related", NOW])).toBe(false);
    expect(USE_CHANNELS.map((channel) => write(database, insertUse, [channel, NOW]))).toEqual([
      true,
      true,
      true,
    ]);
    expect(write(database, insertUse, ["web", NOW])).toBe(false);
  });

  it("accepts every hook source and outcome and needs an error code exactly on error", () => {
    const database = freshDatabase();
    const insertRun =
      "INSERT INTO hook_runs (id, at, source, outcome, error_code) VALUES (?, ?, ?, ?, ?)";
    const sources = HOOK_SOURCES.map((source) =>
      write(database, insertRun, [`s-${source}`, NOW, source, "ok", null]),
    );
    expect(sources.every(Boolean)).toBe(true);
    expect(HOOK_OUTCOMES).toEqual(["ok", "error"]);
    expect(write(database, insertRun, ["e1", NOW, "compact", "error", "db-open-failed"])).toBe(
      true,
    );
    expect(write(database, insertRun, ["e2", NOW, "compact", "error", null])).toBe(false);
    expect(write(database, insertRun, ["e3", NOW, "compact", "ok", "db-open-failed"])).toBe(false);
    expect(write(database, insertRun, ["e4", NOW, "precompact", "ok", null])).toBe(false);
  });

  it("removes versions, uses and edges with their card", () => {
    const database = freshDatabase();
    write(
      database,
      `INSERT INTO fact_versions (fact_id, version, text, kind, status, label, pinned, changed_at, op_id)
       VALUES ('f0', 1, 'old', 'fact', 'current', NULL, 0, ?, 'o0')`,
      [NOW],
    );
    write(
      database,
      "INSERT INTO fact_uses (fact_id, client, channel, used_at) VALUES ('f0', 'claude-code', 'mcp', ?)",
      [NOW],
    );
    write(database, insertFact, factValues({ id: "f1" }));
    write(
      database,
      "INSERT INTO edges (from_id, to_id, type, created_at) VALUES ('f1', 'f0', 'supersedes', ?)",
      [NOW],
    );
    const purged = database.writeTransaction(() => {
      database.run("INSERT INTO purge_gate (token) VALUES (1)");
      database.run("DELETE FROM facts WHERE id = 'f0'");
      database.run("DELETE FROM purge_gate");
    });
    expect(purged.kind).toBe("ok");
    expect(database.all("SELECT fact_id FROM fact_versions")).toEqual([]);
    expect(database.all("SELECT fact_id FROM fact_uses")).toEqual([]);
    expect(database.all("SELECT from_id FROM edges")).toEqual([]);
  });
});
