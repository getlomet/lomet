// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Entry point of `npm run eval:lock`, built to dist/eval/lock.js. The only
// eval module, with eval/bin/run.ts, that touches `process`. npm runs scripts
// from the package root, so the working directory is the repo root; npm sets
// INIT_CWD to the directory the user ran it in. The bundle directory is where
// this file runs from, so the lock pins the code actually running.

import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { runLockCommand } from "../commands.js";
import { gate1Setup } from "../gate1.js";
import { createGitStatus } from "../git.js";

// Set by scripts/build-eval.mjs: the esbuild version that built this bundle.
declare const __LOMET_EVAL_ESBUILD_VERSION__: string;

const { tokenizer, config } = gate1Setup(process.versions.icu ?? null);
process.exitCode = runLockCommand({
  argv: process.argv.slice(2),
  repoRoot: process.cwd(),
  invocationDir: process.env.INIT_CWD ?? process.cwd(),
  now: () => new Date(),
  tokenizer,
  config,
  bundleDir: path.dirname(fileURLToPath(import.meta.url)),
  esbuildVersion: __LOMET_EVAL_ESBUILD_VERSION__,
  gitStatus: createGitStatus(process.env),
  writeStdout: (text) => process.stdout.write(text),
  writeStderr: (text) => process.stderr.write(text),
});
