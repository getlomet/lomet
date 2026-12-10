// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Entry point of the Claude Code scorer, the only module here that touches `process`
// and the disk. To build it, scripts/build-eval.mjs needs an entry
// `"claude-code-score": "eval/claude-code/score-main.ts"`; then
// `node dist/eval/claude-code-score.js --runs <dir>/runs.json`.

import { readFileSync } from "node:fs";
import { runScoreCommand, type ReadOutcome } from "./score-command.js";

function readText(filePath: string): ReadOutcome {
  try {
    return { kind: "ok", text: readFileSync(filePath, "utf8") };
  } catch (error) {
    return { kind: "error", cause: error instanceof Error ? error.message : String(error) };
  }
}

process.exitCode = runScoreCommand(process.argv.slice(2), process.env.INIT_CWD ?? process.cwd(), {
  readText,
  writeStdout: (text) => process.stdout.write(text),
  writeStderr: (text) => process.stderr.write(text),
});
