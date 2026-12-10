// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Entry point of `npm run eval:thai`, built to dist/eval-thai/thai-set.js by
// scripts/build-eval-thai.mjs. It is a separate bundle from dist/eval/, so
// adding it never changes the Gate 1 bundle hash. Lomet runs with the Gate 1
// setup on this Node (segmenter, ICU, frozen recall settings).

import { installSqliteWarningFilter } from "../../src/cli/warnings.js";
import { loadSqlite } from "../../src/store/db.js";
import { gate1Setup } from "../gate1.js";
import { createGitStatus } from "../git.js";
import { evalMessages } from "../messages.js";
import { runThaiSetCommand } from "../thai/dataset-command.js";
import {
  createBm25FactRetriever,
  createLometFactRetriever,
  createPlainFilesFactRetriever,
  type IngestNotes,
} from "../thai/dataset-systems.js";

installSqliteWarningFilter(process);
const sqlite = await loadSqlite();
if (sqlite.kind === "error") {
  process.stderr.write(`${evalMessages.sqliteUnavailable}\n`);
  process.exitCode = 1;
} else {
  const { segmenter, tokenizer, config } = gate1Setup(process.versions.icu ?? null);
  const notes: IngestNotes = { correctFellBack: [] };
  process.exitCode = runThaiSetCommand({
    argv: process.argv.slice(2),
    repoRoot: process.cwd(),
    invocationDir: process.env.INIT_CWD ?? process.cwd(),
    now: () => new Date(),
    gitStatus: createGitStatus(process.env),
    systems: (dataset) => [
      createPlainFilesFactRetriever(dataset, tokenizer),
      createBm25FactRetriever(dataset, tokenizer),
      createLometFactRetriever(
        dataset,
        { sqlite: sqlite.value, segmenter, config: config.lomet },
        notes,
      ),
    ],
    notes: () => ({
      tokenizer: tokenizer.id,
      lometCorrectFellBack: [...new Set(notes.correctFellBack)],
    }),
    writeStdout: (text) => process.stdout.write(text),
    writeStderr: (text) => process.stderr.write(text),
  });
}
