// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Storage-level checks for permanent delete (docs/memory-design.md section
// 8): after a purge commits and the WAL is checkpointed with TRUNCATE, the
// secret is in none of brain.db, brain.db-wal and brain.db-shm, in any case.
// The purge here is the raw SQL the purge path builds on.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { openDatabase, type Database } from "../../../src/store/db.js";
import { sqlite } from "./sqlite.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-purge-")));
const opened: Database[] = [];
let counter = 0;

afterAll(() => {
  for (const database of opened) database.close();
  fs.rmSync(base, { recursive: true, force: true });
});

const NOW = "2026-11-26T03:00:00.000Z";
const SECRET = "Zebra-Quokka-7Hx9-PineappleVault-Q4";
const KEPT = "the build uses pnpm workspaces";

function freshFile(): string {
  counter++;
  return path.join(base, `case-${String(counter)}.db`);
}

function open(file: string): Database {
  const outcome = openDatabase(sqlite, { kind: "file", path: file });
  if (outcome.kind !== "ok") throw new Error(`openDatabase failed: ${JSON.stringify(outcome)}`);
  opened.push(outcome.value);
  return outcome.value;
}

function mustCommit(outcome: { readonly kind: string }): void {
  if (outcome.kind !== "ok") throw new Error(`write failed: ${JSON.stringify(outcome)}`);
}

/** A card with its episode and both search rows, as the write path writes one. */
function addCard(database: Database, id: string, text: string): void {
  mustCommit(
    database.writeTransaction(() => {
      database.run(
        `INSERT INTO episodes (id, created_at, origin, actor, content, quote)
         VALUES (?, ?, 'user_typed', 'user', ?, ?)`,
        [`e-${id}`, NOW, `remember: ${text}`, text],
      );
      database.run(
        `INSERT INTO facts (id, kind, text, status, origin, trust, confidence,
           first_seen_at, episode_id, created_at, updated_at)
         VALUES (?, 'fact', ?, 'current', 'user_typed', 0.95, 0.95, ?, ?, ?, ?)`,
        [id, text, NOW, `e-${id}`, NOW, NOW],
      );
      database.run("INSERT INTO facts_fts_words (fact_id, text) VALUES (?, ?)", [id, text]);
      database.run("INSERT INTO facts_fts_trigram (fact_id, text) VALUES (?, ?)", [id, text]);
    }),
  );
}

function purgeCard(database: Database, id: string): void {
  mustCommit(
    database.writeTransaction(() => {
      database.run("INSERT INTO purge_gate (token) VALUES (1)");
      database.run("DELETE FROM facts_fts_words WHERE fact_id = ?", [id]);
      database.run("DELETE FROM facts_fts_trigram WHERE fact_id = ?", [id]);
      database.run("DELETE FROM facts WHERE id = ?", [id]);
      database.run("DELETE FROM episodes WHERE id = ?", [`e-${id}`]);
      database.run("DELETE FROM purge_gate");
    }),
  );
}

/** The three files SQLite keeps for a WAL database; a missing one is empty. */
function storageFiles(file: string): readonly { readonly name: string; readonly bytes: Buffer }[] {
  return ["", "-wal", "-shm"].map((suffix) => {
    const osPath = `${file}${suffix}`;
    return {
      name: path.basename(osPath),
      bytes: fs.existsSync(osPath) ? fs.readFileSync(osPath) : Buffer.alloc(0),
    };
  });
}

/** Names of the files that still hold `needle` in UTF-8, as typed or lower-cased. */
function filesHolding(file: string, needle: string): readonly string[] {
  const forms = [...new Set([needle, needle.toLowerCase(), needle.toUpperCase()])];
  return storageFiles(file)
    .filter(({ bytes }) => forms.some((form) => bytes.includes(Buffer.from(form, "utf8"))))
    .map(({ name }) => name);
}

describe("permanent delete on disk", () => {
  it("leaves the secret in none of brain.db, -wal and -shm after a purge and checkpoint", () => {
    const file = freshFile();
    const database = open(file);
    addCard(database, "keep", KEPT);
    addCard(database, "gone", SECRET);
    // Move the card into brain.db itself, as an earlier checkpoint would.
    expect(database.checkpointTruncate()).toEqual({ kind: "ok", value: undefined });
    addCard(database, "later", "a card written after the checkpoint");
    expect(filesHolding(file, SECRET)).toContain(path.basename(file));

    purgeCard(database, "gone");
    expect(database.checkpointTruncate()).toEqual({ kind: "ok", value: undefined });

    expect(fs.statSync(`${file}-wal`).size).toBe(0);
    expect(filesHolding(file, SECRET)).toEqual([]);
  });

  it("leaves no word token of the secret in the words index", () => {
    const file = freshFile();
    const database = open(file);
    addCard(database, "keep", KEPT);
    addCard(database, "gone", SECRET);
    purgeCard(database, "gone");
    expect(database.checkpointTruncate().kind).toBe("ok");

    // Each word of the secret, lower-cased as the words tokenizer stores it.
    for (const word of ["zebra", "quokka", "7hx9", "pineapplevault"]) {
      expect(filesHolding(file, word)).toEqual([]);
    }
  });

  it("leaves no trigram of the secret in the trigram index", () => {
    const file = freshFile();
    const database = open(file);
    addCard(database, "keep", KEPT);
    addCard(database, "gone", SECRET);
    purgeCard(database, "gone");
    expect(database.checkpointTruncate().kind).toBe("ok");

    // The trigram index stores 3-character terms. These two span the "-"
    // between two words, so the words index never holds them, and they
    // occur nowhere else: a byte match can only be a left-over trigram.
    expect([filesHolding(file, "x9-"), filesHolding(file, "9-p")]).toEqual([[], []]);
  });

  it("keeps the cards that were not purged findable", () => {
    const file = freshFile();
    const database = open(file);
    addCard(database, "keep", KEPT);
    addCard(database, "gone", SECRET);
    purgeCard(database, "gone");
    expect(database.checkpointTruncate().kind).toBe("ok");

    const words = database.all(
      "SELECT fact_id FROM facts_fts_words WHERE facts_fts_words MATCH 'pnpm'",
    );
    const trigrams = database.all(
      "SELECT fact_id FROM facts_fts_trigram WHERE facts_fts_trigram MATCH 'workspace'",
    );
    expect([words, trigrams]).toEqual([[{ fact_id: "keep" }], [{ fact_id: "keep" }]]);
  });

  // The three controls show the byte checks above can fail: each setting is
  // needed, and the checks would see the secret without it.
  it("would leave the secret in brain.db if a connection had secure_delete off", () => {
    const file = freshFile();
    const database = open(file);
    addCard(database, "keep", KEPT);
    addCard(database, "gone", SECRET);
    database.exec("PRAGMA secure_delete = OFF");
    purgeCard(database, "gone");
    expect(database.checkpointTruncate().kind).toBe("ok");
    expect(filesHolding(file, SECRET)).not.toEqual([]);
  });

  it("would leave trigrams in brain.db without fts5 secure-delete on the trigram index", () => {
    const file = freshFile();
    const database = open(file);
    database.exec(
      "INSERT INTO facts_fts_trigram (facts_fts_trigram, rank) VALUES ('secure-delete', 0)",
    );
    addCard(database, "keep", KEPT);
    addCard(database, "gone", SECRET);
    purgeCard(database, "gone");
    expect(database.checkpointTruncate().kind).toBe("ok");
    expect(filesHolding(file, "9-p")).not.toEqual([]);
  });

  it("would leave lower-cased tokens in brain.db without fts5 secure-delete", () => {
    const file = freshFile();
    const database = open(file);
    database.exec(
      "INSERT INTO facts_fts_words (facts_fts_words, rank) VALUES ('secure-delete', 0)",
    );
    addCard(database, "keep", KEPT);
    addCard(database, "gone", SECRET);
    purgeCard(database, "gone");
    expect(database.checkpointTruncate().kind).toBe("ok");
    expect(filesHolding(file, "pineapplevault")).not.toEqual([]);
  });

  it("reports the checkpoint as busy while another connection reads, and finishes on retry", () => {
    const file = freshFile();
    const database = open(file);
    const reader = open(file);
    database.exec("PRAGMA busy_timeout = 0");
    addCard(database, "gone", SECRET);
    // A reader that started before the purge still sees the card.
    reader.exec("BEGIN");
    expect(reader.get("SELECT count(*) AS cards FROM facts")).toEqual({ cards: 1 });

    purgeCard(database, "gone");
    expect(database.checkpointTruncate()).toMatchObject({
      kind: "error",
      error: { kind: "checkpoint-busy" },
    });
    // Not finished: the WAL still holds the text, so success must not be reported.
    expect(filesHolding(file, SECRET)).toContain(`${path.basename(file)}-wal`);

    reader.exec("COMMIT");
    expect(database.checkpointTruncate()).toEqual({ kind: "ok", value: undefined });
    expect(filesHolding(file, SECRET)).toEqual([]);
  });
});
