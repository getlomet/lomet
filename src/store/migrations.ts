// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Schema migrations (docs/memory-design.md section 2). The version lives in
// PRAGMA user_version. Migrations run inside BEGIN IMMEDIATE and read the
// version after the lock is taken, so two processes never apply the same one.
// A database newer than this code is refused, never migrated down. A shipped
// migration is never edited; a change is a new migration.

import { err, ok, type Result } from "../core/result.js";
import type { Database, TransactionError } from "./db.js";

export interface Migration {
  readonly version: number;
  readonly sql: string;
}

// The CHECK lists match src/memory/types.ts; test/unit/store/schema.test.ts
// holds them together.
const ORIGIN_CHECK = `('user_typed', 'user_stated', 'ai_inferred', 'tool', 'web', 'file', 'agent', 'markdown_edit')`;
const ACTOR_CHECK = `(actor IN ('user', 'system') OR actor GLOB 'ai:?*')`;
const KIND_CHECK = `('fact', 'preference', 'event', 'rule')`;
const STATUS_CHECK = `('current', 'unclear', 'pending', 'paused', 'rejected', 'superseded', 'archived')`;
const LABEL_CHECK = `(label IS NULL OR label IN ('unconfirmed'))`;

const MIGRATION_1 = `
CREATE TABLE episodes (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ${ORIGIN_CHECK}),
  actor TEXT NOT NULL CHECK ${ACTOR_CHECK},
  client TEXT,
  content TEXT NOT NULL,
  quote TEXT,
  source_ref TEXT
) STRICT;

-- Holds a row only inside a purge transaction (lomet delete --confirm).
CREATE TABLE purge_gate (
  token INTEGER PRIMARY KEY CHECK (token = 1)
) STRICT;

CREATE TRIGGER episodes_no_update BEFORE UPDATE ON episodes
BEGIN
  SELECT RAISE(ABORT, 'episodes are append-only');
END;

CREATE TRIGGER episodes_delete_only_by_purge BEFORE DELETE ON episodes
WHEN NOT EXISTS (SELECT 1 FROM purge_gate)
BEGIN
  SELECT RAISE(ABORT, 'episodes are deleted only by a confirmed purge');
END;

CREATE TABLE facts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ${KIND_CHECK}),
  text TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ${STATUS_CHECK}),
  label TEXT CHECK ${LABEL_CHECK},
  origin TEXT NOT NULL CHECK (origin IN ${ORIGIN_CHECK}),
  trust REAL NOT NULL CHECK (trust >= 0 AND trust <= 1),
  confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  first_seen_at TEXT NOT NULL,
  last_confirmed_at TEXT,
  last_used_at TEXT,
  use_count INTEGER NOT NULL DEFAULT 0 CHECK (use_count >= 0),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  scope TEXT NOT NULL DEFAULT 'global',
  episode_id TEXT NOT NULL REFERENCES episodes (id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX facts_by_status ON facts (status);
CREATE INDEX facts_by_episode ON facts (episode_id);

-- Deleting a card cascades to its versions, uses and edges, so only the
-- confirmed purge may do it (A14). Everything else pauses or archives.
CREATE TRIGGER facts_delete_only_by_purge BEFORE DELETE ON facts
WHEN NOT EXISTS (SELECT 1 FROM purge_gate)
BEGIN
  SELECT RAISE(ABORT, 'cards are deleted only by a confirmed purge');
END;

CREATE TABLE ops (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT NOT NULL CHECK ${ACTOR_CHECK},
  type TEXT NOT NULL CHECK (type IN ('remember', 'edit', 'pause', 'resume', 'approve', 'reject', 'pin', 'unpin', 'supersede', 'archive', 'undo', 'delete')),
  -- No foreign key: a delete tombstone outlives its card.
  fact_id TEXT,
  before_json TEXT,
  after_json TEXT,
  undoes TEXT REFERENCES ops (id)
) STRICT;

CREATE INDEX ops_by_fact ON ops (fact_id);
CREATE INDEX ops_by_time ON ops (at);

CREATE TABLE fact_versions (
  fact_id TEXT NOT NULL REFERENCES facts (id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  text TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ${KIND_CHECK}),
  status TEXT NOT NULL CHECK (status IN ${STATUS_CHECK}),
  label TEXT CHECK ${LABEL_CHECK},
  pinned INTEGER NOT NULL CHECK (pinned IN (0, 1)),
  changed_at TEXT NOT NULL,
  op_id TEXT NOT NULL REFERENCES ops (id),
  PRIMARY KEY (fact_id, version)
) STRICT;

CREATE TABLE edges (
  from_id TEXT NOT NULL REFERENCES facts (id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES facts (id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('about', 'supersedes')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id, type)
) STRICT;

CREATE INDEX edges_by_target ON edges (to_id);

CREATE TABLE fact_uses (
  fact_id TEXT NOT NULL REFERENCES facts (id) ON DELETE CASCADE,
  client TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('mcp', 'hook', 'view')),
  used_at TEXT NOT NULL
) STRICT;

CREATE INDEX fact_uses_by_fact ON fact_uses (fact_id);

CREATE TABLE hook_runs (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('startup', 'resume', 'clear', 'compact')),
  outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'error')),
  rules_sent INTEGER NOT NULL DEFAULT 0 CHECK (rules_sent >= 0),
  rules_left_out INTEGER NOT NULL DEFAULT 0 CHECK (rules_left_out >= 0),
  -- A fixed code, never card text.
  error_code TEXT,
  CHECK ((outcome = 'error') = (error_code IS NOT NULL))
) STRICT;

CREATE INDEX hook_runs_by_source_time ON hook_runs (source, at);

CREATE TABLE recent_prompts (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  session_id TEXT NOT NULL,
  text TEXT NOT NULL
) STRICT;

CREATE INDEX recent_prompts_by_time ON recent_prompts (at);

CREATE TABLE delete_codes (
  fact_id TEXT PRIMARY KEY REFERENCES facts (id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;

CREATE TABLE export_files (
  path TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  written_at TEXT NOT NULL
) STRICT;

CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

-- Search indexes (A10), written in the same transaction as each card change.
CREATE VIRTUAL TABLE facts_fts_words USING fts5 (
  fact_id UNINDEXED,
  text,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE VIRTUAL TABLE facts_fts_trigram USING fts5 (
  fact_id UNINDEXED,
  text,
  tokenize = 'trigram'
);

-- A plain FTS5 delete leaves the old tokens in earlier index segments until
-- a merge, and trigrams nearly spell out the text. secure-delete removes
-- them at once, so a purged card leaves nothing in the index (A14).
INSERT INTO facts_fts_words (facts_fts_words, rank) VALUES ('secure-delete', 1);
INSERT INTO facts_fts_trigram (facts_fts_trigram, rank) VALUES ('secure-delete', 1);
`;

// Corrections and the delete plan (docs/memory-design.md sections 2, 3 and 8).
// A correction records the card it corrects and that card's version, so the
// swap can tell when the original changed in between (correction-stale).
const MIGRATION_2 = `
ALTER TABLE facts ADD COLUMN corrects_id TEXT REFERENCES facts (id) ON DELETE SET NULL;
ALTER TABLE facts ADD COLUMN corrects_version INTEGER CHECK (corrects_version >= 1);
ALTER TABLE delete_codes ADD COLUMN plan_json TEXT;

CREATE INDEX facts_by_corrects ON facts (corrects_id);

-- Both are set together when a correction is created, or neither is.
CREATE TRIGGER facts_corrects_pair BEFORE INSERT ON facts
WHEN (NEW.corrects_id IS NULL) <> (NEW.corrects_version IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'corrects_id and corrects_version are set together');
END;

-- corrects_version is never changed, and corrects_id only ever becomes NULL,
-- which the purge of the original does through ON DELETE SET NULL. So a card
-- with corrects_version and no corrects_id is a correction whose original
-- was deleted.
CREATE TRIGGER facts_corrects_fixed BEFORE UPDATE OF corrects_id, corrects_version ON facts
WHEN NEW.corrects_version IS NOT OLD.corrects_version
  OR (NEW.corrects_id IS NOT NULL AND NEW.corrects_id IS NOT OLD.corrects_id)
BEGIN
  SELECT RAISE(ABORT, 'a correction keeps the card and version it corrects');
END;
`;

// Search and the AI-visible view (docs/memory-design.md A9, A10 and
// section 4).
//
// The words index is rebuilt with combining marks as token characters. By
// default unicode61 keeps only letters, numbers and private-use characters
// (categories 'L* N* Co'), so Thai vowel and tone marks split words apart:
// "ผู้ใช้" indexed as "ผ" and "ใช". The rows are copied back as raw text; the
// first search sync (src/search/fts.ts) rewrites them segmented, because the
// meta key it compares is absent. DROP TABLE runs under secure_delete, so the
// old index pages are zeroed when they are freed.
//
// ai_visible_facts is the one source of AI-visible cards (src/memory/visible.ts).
const MIGRATION_3 = `
DROP TABLE facts_fts_words;

CREATE VIRTUAL TABLE facts_fts_words USING fts5 (
  fact_id UNINDEXED,
  text,
  tokenize = "unicode61 remove_diacritics 2 categories 'L* N* Co M*'"
);

INSERT INTO facts_fts_words (facts_fts_words, rank) VALUES ('secure-delete', 1);
INSERT INTO facts_fts_words (fact_id, text) SELECT id, text FROM facts;
DELETE FROM meta WHERE key = 'search_index';

CREATE VIEW ai_visible_facts AS SELECT * FROM facts WHERE status = 'current';
`;

// The ask-back box. One row per card Lomet has
// asked about, with the local day it was asked. The primary key means a card
// is asked about once, never again, and the day counts toward the cap of 3
// questions per local day. It holds ids and dates only, never card text, and
// a permanent delete of the card removes its row through the cascade.
const MIGRATION_4 = `
CREATE TABLE ask_log (
  fact_id TEXT PRIMARY KEY REFERENCES facts (id) ON DELETE CASCADE,
  asked_on TEXT NOT NULL
    CHECK (asked_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  asked_at TEXT NOT NULL
) STRICT;

CREATE INDEX ask_log_by_day ON ask_log (asked_on);
`;

// The `attest` op (docs/memory-design.md section 8.4): `lomet delete --finish
// --confirm-checked <path>` records that the user checked a file Lomet
// could not. SQLite cannot change a CHECK in place, so `ops` is rebuilt:
// copied aside, dropped, created again with the new list, and copied back
// with every column and its rowid (undo without an id picks the newest op by
// rowid), so the delete tombstones and the `undoes` links stay as they were.
//
// fact_versions.op_id and ops.undoes point at ops. Foreign keys are on, and
// PRAGMA foreign_keys cannot change inside the migration's transaction, so
// they are deferred to its commit instead: the drop leaves those rows without
// a parent until the copy puts it back, and the commit fails if any is still
// missing. secure_delete is on, so the pages of the dropped copies are zeroed.
const MIGRATION_5 = `
PRAGMA defer_foreign_keys = ON;

CREATE TABLE ops_before_5 AS SELECT rowid AS old_rowid, * FROM ops;

DROP TABLE ops;

CREATE TABLE ops (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT NOT NULL CHECK ${ACTOR_CHECK},
  type TEXT NOT NULL CHECK (type IN ('remember', 'edit', 'pause', 'resume', 'approve', 'reject', 'pin', 'unpin', 'supersede', 'archive', 'undo', 'delete', 'attest')),
  -- No foreign key: a delete tombstone outlives its card.
  fact_id TEXT,
  before_json TEXT,
  after_json TEXT,
  undoes TEXT REFERENCES ops (id)
) STRICT;

INSERT INTO ops (rowid, id, at, actor, type, fact_id, before_json, after_json, undoes)
  SELECT old_rowid, id, at, actor, type, fact_id, before_json, after_json, undoes
  FROM ops_before_5 ORDER BY old_rowid;

DROP TABLE ops_before_5;

CREATE INDEX ops_by_fact ON ops (fact_id);
CREATE INDEX ops_by_time ON ops (at);
`;

// The two layers (docs/memory-design.md section 9): Me, and one layer per
// project. A card with project_id NULL is a Me card, so every card written
// before this migration is one, with no data change. A card never moves to
// another layer.
//
// `edges` and `ops` are rebuilt, because SQLite cannot change a CHECK in
// place: `edges` to take `derived_from`, `ops` to take `project_create` and
// `project_update`. Both follow migration 5: copied aside, dropped, created
// again and copied back with every column and rowid, with foreign keys
// deferred to the commit. The edge triggers are created after the copy, so
// they check new rows only; every edge copied back joins two Me cards.
//
// ai_visible_facts now holds current Me cards only. A `lomet mcp` started
// before the upgrade keeps running the old build, which reads this view with
// no layer filter; it must go on seeing only what it saw before, never a
// project's card. The new view ai_visible_layers holds every current card
// of every layer. A view takes no parameter, so src/memory/visible.ts and
// src/search/fts.ts read only ai_visible_layers, and always with the layer
// filter.
//
// fact_uses keeps the card's project and the session's project as plain
// text with no foreign key: they are evidence of what was sent where.
// recent_prompts keeps the project a prompt was typed in (NULL for Me), so
// a prompt vouches only for a quote in a card of that same layer.
const MIGRATION_6 = `
PRAGMA defer_foreign_keys = ON;

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(trim(name)) > 0),
  secret INTEGER NOT NULL DEFAULT 0 CHECK (secret IN (0, 1)),
  -- A JSON array of words that must not leave the project.
  private_terms TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(private_terms) AND json_type(private_terms) = 'array'),
  -- The absolute real path of the project's folder, when it has one.
  folder TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

ALTER TABLE facts ADD COLUMN project_id TEXT REFERENCES projects (id);

CREATE INDEX facts_by_project ON facts (project_id);

CREATE TRIGGER facts_project_fixed BEFORE UPDATE OF project_id ON facts
WHEN NEW.project_id IS NOT OLD.project_id
BEGIN
  SELECT RAISE(ABORT, 'a card never moves to another layer');
END;

DROP VIEW ai_visible_facts;
CREATE VIEW ai_visible_facts AS
  SELECT * FROM facts WHERE status = 'current' AND project_id IS NULL;
CREATE VIEW ai_visible_layers AS SELECT * FROM facts WHERE status = 'current';

CREATE TABLE edges_before_6 AS SELECT rowid AS old_rowid, * FROM edges;

DROP TABLE edges;

CREATE TABLE edges (
  from_id TEXT NOT NULL REFERENCES facts (id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES facts (id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('about', 'supersedes', 'derived_from')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id, type)
) STRICT;

INSERT INTO edges (rowid, from_id, to_id, type, created_at)
  SELECT old_rowid, from_id, to_id, type, created_at
  FROM edges_before_6 ORDER BY old_rowid;

DROP TABLE edges_before_6;

CREATE INDEX edges_by_target ON edges (to_id);

-- A lesson in Me names the project card it came from. Nothing may be
-- derived from a secret project, and only a Me card is a lesson.
CREATE TRIGGER edges_derived_from_layers BEFORE INSERT ON edges
WHEN NEW.type = 'derived_from' AND (
  (SELECT project_id FROM facts WHERE id = NEW.from_id) IS NOT NULL
  OR NOT EXISTS (
    SELECT 1 FROM facts f JOIN projects p ON p.id = f.project_id
    WHERE f.id = NEW.to_id AND p.secret = 0
  )
)
BEGIN
  SELECT RAISE(ABORT, 'derived_from goes from a Me card to a card of a project that is not secret');
END;

CREATE TRIGGER edges_supersedes_one_layer BEFORE INSERT ON edges
WHEN NEW.type = 'supersedes'
  AND (SELECT project_id FROM facts WHERE id = NEW.from_id)
    IS NOT (SELECT project_id FROM facts WHERE id = NEW.to_id)
BEGIN
  SELECT RAISE(ABORT, 'a card is replaced only by a card of the same layer');
END;

-- Lomet only inserts and deletes edges. An update could get past the two
-- insert triggers above, so there is none.
CREATE TRIGGER edges_no_update BEFORE UPDATE ON edges
BEGIN
  SELECT RAISE(ABORT, 'edges are never updated');
END;

CREATE TABLE ops_before_6 AS SELECT rowid AS old_rowid, * FROM ops;

DROP TABLE ops;

CREATE TABLE ops (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT NOT NULL CHECK ${ACTOR_CHECK},
  type TEXT NOT NULL CHECK (type IN ('remember', 'edit', 'pause', 'resume', 'approve', 'reject', 'pin', 'unpin', 'supersede', 'archive', 'undo', 'delete', 'attest', 'project_create', 'project_update')),
  -- No foreign key: a delete tombstone outlives its card. NULL for an
  -- attest and for a project op, whose payloads hold the project row.
  fact_id TEXT,
  before_json TEXT,
  after_json TEXT,
  undoes TEXT REFERENCES ops (id)
) STRICT;

INSERT INTO ops (rowid, id, at, actor, type, fact_id, before_json, after_json, undoes)
  SELECT old_rowid, id, at, actor, type, fact_id, before_json, after_json, undoes
  FROM ops_before_6 ORDER BY old_rowid;

DROP TABLE ops_before_6;

CREATE INDEX ops_by_fact ON ops (fact_id);
CREATE INDEX ops_by_time ON ops (at);

ALTER TABLE fact_uses ADD COLUMN card_project_id TEXT;
ALTER TABLE fact_uses ADD COLUMN session_project_id TEXT;

ALTER TABLE recent_prompts ADD COLUMN project_id TEXT;
`;

// Lessons into Me (docs/memory-design.md section 10). An AI proposes a
// lesson with brain_propose_lesson; it is a pending Me card with a `lessons`
// row and a `derived_from` edge to each project card it came from. Only a
// person approves it, in `lomet review`.
//
// No table is rebuilt: `lessons` is new, the derived_from trigger is
// replaced (a trigger can be dropped, unlike a CHECK), and fact_uses gets a
// plain column.
//
// - A derived_from edge now goes from a pending or current Me card, so a
//   lesson the user turned down cannot gain sources, to a card of a project
//   that is not secret, as before.
// - A project is made secret only once no derived_from edge points into it:
//   `lomet project secret` clears them in the same transaction, so no lesson
//   in Me names a secret project as its source. A lesson in Me the user
//   keeps or removes then gets a `lessons_kept_from` row instead, for
//   `lomet privacy`.
// - A `lessons` row is added only to a pending card: nothing makes a
//   lesson current but a person's approval.
// - fact_uses.tool says which tool sent the card (recall, expand, or the
//   hook), for `lomet privacy`. Rows from before this migration keep NULL.
const MIGRATION_7 = `
CREATE TABLE lessons (
  fact_id TEXT PRIMARY KEY REFERENCES facts (id) ON DELETE CASCADE,
  -- What the AI said it cut from the project's cards: a JSON array of short strings.
  left_out TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(left_out) AND json_type(left_out) = 'array'),
  proposed_by TEXT NOT NULL CHECK (proposed_by GLOB 'ai:?*'),
  proposed_at TEXT NOT NULL,
  -- How it was turned down, read only while the card is rejected: 'kept'
  -- (keep in project only; it may be proposed again), 'cancelled' (it was
  -- waiting when a project it came from was made secret; it may be proposed
  -- again, but that cancel is never undone) or NULL (discarded; the same
  -- lesson is not proposed again).
  decision TEXT CHECK (decision IS NULL OR decision IN ('kept', 'cancelled'))
) STRICT;

CREATE TRIGGER lessons_in_me BEFORE INSERT ON lessons
WHEN (SELECT project_id FROM facts WHERE id = NEW.fact_id) IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'a lesson is a Me card');
END;

-- Never auto-trusted: a lesson starts as a card waiting for the user.
CREATE TRIGGER lessons_start_pending BEFORE INSERT ON lessons
WHEN (SELECT status FROM facts WHERE id = NEW.fact_id) IS NOT 'pending'
BEGIN
  SELECT RAISE(ABORT, 'a lesson starts as a pending card');
END;

-- A lesson in Me the user kept ([k]) or removed ([r]) when a project it
-- came from was made secret. Its derived_from edges into that project are
-- deleted then, so this row is the one record of where it came from, also
-- for a removal undone later. Only the user's own terminal pages read it;
-- no AI-facing path does.
CREATE TABLE lessons_kept_from (
  fact_id TEXT NOT NULL REFERENCES lessons (fact_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects (id),
  PRIMARY KEY (fact_id, project_id)
) STRICT;

DROP TRIGGER edges_derived_from_layers;

CREATE TRIGGER edges_derived_from_layers BEFORE INSERT ON edges
WHEN NEW.type = 'derived_from' AND (
  NOT EXISTS (
    SELECT 1 FROM facts
    WHERE id = NEW.from_id AND project_id IS NULL AND status IN ('pending', 'current')
  )
  OR NOT EXISTS (
    SELECT 1 FROM facts f JOIN projects p ON p.id = f.project_id
    WHERE f.id = NEW.to_id AND p.secret = 0
  )
)
BEGIN
  SELECT RAISE(ABORT, 'derived_from goes from a pending or current Me card to a card of a project that is not secret');
END;

CREATE TRIGGER projects_secret_without_lessons BEFORE UPDATE OF secret ON projects
WHEN NEW.secret = 1 AND OLD.secret = 0 AND EXISTS (
  SELECT 1 FROM edges e JOIN facts f ON f.id = e.to_id
  WHERE e.type = 'derived_from' AND f.project_id = NEW.id
)
BEGIN
  SELECT RAISE(ABORT, 'a project is made secret only when no lesson is derived from it');
END;

ALTER TABLE fact_uses ADD COLUMN tool TEXT CHECK (tool IS NULL OR tool IN ('recall', 'expand', 'hook'));
`;

// The typed confirm code (docs/memory-design.md section 10). An approval, a
// pin or unpin, an edit of a rule or a lesson, an undo that puts a lesson in
// Me, and making a project not secret ask for a random code typed at the
// controlling terminal. ops.confirmed_by marks the op of such a change, so
// the log shows that the code was typed. Rows from before keep NULL. No
// table is rebuilt: a plain column with its own CHECK.
const MIGRATION_8 = `
ALTER TABLE ops ADD COLUMN confirmed_by TEXT CHECK (confirmed_by IS NULL OR confirmed_by = 'typed-code');
`;

/** In version order, 1, 2, 3 and so on; a test checks it. */
export const MIGRATIONS: readonly Migration[] = [
  { version: 1, sql: MIGRATION_1 },
  { version: 2, sql: MIGRATION_2 },
  { version: 3, sql: MIGRATION_3 },
  { version: 4, sql: MIGRATION_4 },
  { version: 5, sql: MIGRATION_5 },
  { version: 6, sql: MIGRATION_6 },
  { version: 7, sql: MIGRATION_7 },
  { version: 8, sql: MIGRATION_8 },
];

export type MigrateError =
  | { readonly kind: "newer-schema"; readonly found: number; readonly supported: number }
  | { readonly kind: "migration-failed"; readonly failure: TransactionError };

export interface Migrated {
  readonly from: number;
  readonly to: number;
}

/**
 * Brings the database up to the last migration in `migrations` (in version
 * order). An up-to-date database is checked without the write lock, so
 * opening never waits for another writer unless there is work to do.
 */
export function migrate(
  database: Database,
  migrations: readonly Migration[] = MIGRATIONS,
): Result<Migrated, MigrateError> {
  const supported = migrations.at(-1)?.version ?? 0;
  const unlocked = userVersion(database);
  if (unlocked > supported) return err({ kind: "newer-schema", found: unlocked, supported });
  if (unlocked === supported) return ok({ from: unlocked, to: unlocked });
  const outcome = database.writeTransaction(() => {
    const found = userVersion(database);
    if (found > supported) return { kind: "newer-schema", found, supported } as const;
    for (const migration of migrations) {
      if (migration.version <= found) continue;
      database.exec(migration.sql);
      database.exec(`PRAGMA user_version = ${String(migration.version)}`);
    }
    return { kind: "migrated", from: found, to: Math.max(found, supported) } as const;
  });
  if (outcome.kind === "error") return err({ kind: "migration-failed", failure: outcome.error });
  const value = outcome.value;
  if (value.kind === "newer-schema") return err(value);
  return ok({ from: value.from, to: value.to });
}

/** The schema version recorded in the database (0 for a fresh one). */
export function userVersion(database: Database): number {
  const version = database.get("PRAGMA user_version")?.user_version;
  if (typeof version !== "number") throw new Error("PRAGMA user_version returned no number");
  return version;
}
