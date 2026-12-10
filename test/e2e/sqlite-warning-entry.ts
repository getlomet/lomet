// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Bundled and run by sqlite-warning.test.ts. It does what cli/main does
// with no CLI around it: install the warning filter first, then
// load node:sqlite through store/db and open a database. `--no-filter`
// skips the filter, to show the test would see the warning.

import { installSqliteWarningFilter } from "../../src/cli/warnings.js";
import { loadSqlite, openDatabase } from "../../src/store/db.js";

if (!process.argv.includes("--no-filter")) installSqliteWarningFilter(process);

const loaded = await loadSqlite();
if (loaded.kind !== "ok") {
  process.stdout.write("sqlite-unavailable\n");
  process.exitCode = 3;
} else {
  const opened = openDatabase(loaded.value, { kind: "memory" });
  if (opened.kind === "ok") {
    const row = opened.value.get("SELECT count(*) AS hits FROM facts_fts_trigram");
    opened.value.close();
    process.stdout.write(`opened ${JSON.stringify(row)}\n`);
  } else {
    process.stdout.write(`open-failed ${opened.error.kind}\n`);
    process.exitCode = 3;
  }
  // Other warnings must still reach Node's printer.
  process.emitWarning("a warning that is not about SQLite", "TestWarning");
}
