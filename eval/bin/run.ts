// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Entry point of `npm run eval:run`, built to dist/eval/run.js. npm runs
// scripts from the package root, so the working directory is the repo root;
// npm sets INIT_CWD to the directory the user ran it in. The bundle directory
// is where this file runs from, so the hash covers the code actually running.
//
// Lomet needs node:sqlite, which loads only through the literal import() in
// src/store/db.ts. The warning filter goes in first, as in src/cli/main.ts,
// so Node 22 prints no ExperimentalWarning.

import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { installSqliteWarningFilter } from "../../src/cli/warnings.js";
import { loadSqlite } from "../../src/store/db.js";
import { runEvalCommand } from "../commands.js";
import { readHeadCommit } from "../commit.js";
import { gate1Setup } from "../gate1.js";
import { createGitStatus } from "../git.js";
import { createLometRetriever } from "../lomet/adapter.js";
import { evalMessages } from "../messages.js";

// Set by scripts/build-eval.mjs: the esbuild version that built this bundle.
declare const __LOMET_EVAL_ESBUILD_VERSION__: string;

installSqliteWarningFilter(process);
const sqlite = await loadSqlite();
if (sqlite.kind === "error") {
  process.stderr.write(`${evalMessages.sqliteUnavailable}\n`);
  process.exitCode = 1;
} else {
  const icuVersion = process.versions.icu ?? null;
  const { segmenter, tokenizer, config } = gate1Setup(icuVersion);
  process.exitCode = runEvalCommand({
    argv: process.argv.slice(2),
    repoRoot: process.cwd(),
    invocationDir: process.env.INIT_CWD ?? process.cwd(),
    now: () => new Date(),
    tokenizer,
    config,
    lomet: createLometRetriever({ sqlite: sqlite.value, segmenter, config: config.lomet }),
    runtime: { node: process.version, icu: icuVersion },
    readCommit: readHeadCommit,
    bundleDir: path.dirname(fileURLToPath(import.meta.url)),
    esbuildVersion: __LOMET_EVAL_ESBUILD_VERSION__,
    gitStatus: createGitStatus(process.env),
    writeStdout: (text) => process.stdout.write(text),
    writeStderr: (text) => process.stderr.write(text),
  });
}
