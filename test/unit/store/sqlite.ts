// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The node:sqlite binding for store tests, loaded the way the CLI loads it.

import { loadSqlite, type Sqlite } from "../../../src/store/db.js";

const loaded = await loadSqlite();
if (loaded.kind !== "ok") throw new Error("node:sqlite is not available on this Node");

export const sqlite: Sqlite = loaded.value;

/** A stand-in whose databases fail like a SQLite built without FTS5, as on Node 22.13 to 22.15. */
class NoFts5Database extends sqlite.DatabaseSync {
  override exec(): void {
    throw new Error("no such module: fts5");
  }
}
export const sqliteWithoutFts5: Sqlite = { DatabaseSync: NoFts5Database };
