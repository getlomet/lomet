// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Puts cards straight into a migrated database, standing in for the write
// path, so the markdown view can be tested on the store alone.

import { createUlidFactory, type UlidFactory } from "../../../src/core/ulid.js";
import type { FactKind, FactLabel, FactStatus } from "../../../src/memory/types.js";
import { openDatabase, type Database } from "../../../src/store/db.js";
import { sqlite } from "../store/sqlite.js";

export const NOW = "2026-11-26T03:00:00.000Z";
const NOW_MS = Date.parse(NOW);

/** Deterministic ids: a fixed clock and a seeded byte stream. */
export function seededIds(seed = 1): UlidFactory {
  let state = seed;
  return createUlidFactory({
    nowMs: () => NOW_MS,
    randomBytes: (length) => {
      const bytes = new Uint8Array(length);
      for (let index = 0; index < length; index++) {
        state = (state * 1103515245 + 12345) % 2147483648;
        bytes[index] = state % 256;
      }
      return bytes;
    },
  });
}

export function openMemoryDatabase(): Database {
  const opened = openDatabase(sqlite, { kind: "memory" });
  if (opened.kind !== "ok") throw new Error(`open failed: ${JSON.stringify(opened)}`);
  return opened.value;
}

export interface CardSeed {
  readonly id?: string;
  readonly text: string;
  readonly kind?: FactKind;
  readonly status?: FactStatus;
  readonly label?: FactLabel | null;
  readonly pinned?: boolean;
  readonly scope?: string;
  readonly lastUsedAt?: string | null;
}

export function insertCard(database: Database, ids: UlidFactory, seed: CardSeed): string {
  const id = seed.id ?? ids();
  const episodeId = ids();
  const outcome = database.writeTransaction(() => {
    database.run(
      `INSERT INTO episodes (id, created_at, origin, actor, client, content)
       VALUES (?, ?, 'user_typed', 'user', NULL, ?)`,
      [episodeId, NOW, seed.text],
    );
    database.run(
      `INSERT INTO facts (id, kind, text, status, label, origin, trust, confidence,
         first_seen_at, last_used_at, pinned, scope, episode_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'user_typed', 0.95, 0.95, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        seed.kind ?? "fact",
        seed.text,
        seed.status ?? "current",
        seed.label ?? null,
        NOW,
        seed.lastUsedAt ?? null,
        seed.pinned === true ? 1 : 0,
        seed.scope ?? "global",
        episodeId,
        NOW,
        NOW,
      ],
    );
  });
  if (outcome.kind !== "ok") throw new Error(`insert failed: ${JSON.stringify(outcome)}`);
  return id;
}

export function setStatus(database: Database, id: string, status: FactStatus): void {
  const outcome = database.writeTransaction(() =>
    database.run("UPDATE facts SET status = ? WHERE id = ?", [status, id]),
  );
  if (outcome.kind !== "ok") throw new Error(`update failed: ${JSON.stringify(outcome)}`);
}

/** Records an earlier text of a card, as the edit path does. */
export function addVersion(database: Database, ids: UlidFactory, id: string, text: string): void {
  const opId = ids();
  const outcome = database.writeTransaction(() => {
    database.run(
      `INSERT INTO ops (id, at, actor, type, fact_id, before_json, after_json)
       VALUES (?, ?, 'user', 'edit', ?, ?, NULL)`,
      [opId, NOW, id, JSON.stringify({ text })],
    );
    const next = database.get(
      "SELECT coalesce(max(version), 0) + 1 AS next FROM fact_versions WHERE fact_id = ?",
      [id],
    );
    database.run(
      `INSERT INTO fact_versions (fact_id, version, text, kind, status, label, pinned, changed_at, op_id)
       VALUES (?, ?, ?, 'fact', 'current', NULL, 0, ?, ?)`,
      [id, Number(next?.next ?? 1), text, NOW, opId],
    );
  });
  if (outcome.kind !== "ok") throw new Error(`version failed: ${JSON.stringify(outcome)}`);
}

export function addOp(
  database: Database,
  ids: UlidFactory,
  op: { readonly factId: string | null; readonly type: string; readonly actor: string },
  payload: string | null = null,
  at = NOW,
): void {
  const outcome = database.writeTransaction(() =>
    database.run(
      `INSERT INTO ops (id, at, actor, type, fact_id, before_json, after_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [ids(), at, op.actor, op.type, op.factId, payload, payload],
    ),
  );
  if (outcome.kind !== "ok") throw new Error(`op failed: ${JSON.stringify(outcome)}`);
}

/** Deletes a card for good the way the purge does: inside the purge gate. */
export function purgeCard(database: Database, id: string): void {
  const outcome = database.writeTransaction(() => {
    const episode = database.get("SELECT episode_id FROM facts WHERE id = ?", [id]);
    database.run("INSERT INTO purge_gate (token) VALUES (1)");
    database.run("DELETE FROM facts_fts_words WHERE fact_id = ?", [id]);
    database.run("DELETE FROM facts_fts_trigram WHERE fact_id = ?", [id]);
    database.run("UPDATE ops SET before_json = NULL, after_json = NULL WHERE fact_id = ?", [id]);
    database.run("DELETE FROM edges WHERE from_id = ? OR to_id = ?", [id, id]);
    database.run("DELETE FROM facts WHERE id = ?", [id]);
    database.run(
      "DELETE FROM episodes WHERE id = ? AND NOT EXISTS (SELECT 1 FROM facts WHERE episode_id = ?)",
      [episode?.episode_id ?? null, episode?.episode_id ?? null],
    );
    database.run("DELETE FROM purge_gate");
  });
  if (outcome.kind !== "ok") throw new Error(`purge failed: ${JSON.stringify(outcome)}`);
}
