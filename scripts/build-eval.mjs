// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Bundles the eval harness (eval/) into two directories, neither ever shipped
// (they are not in the npm `files` list, docs/memory-design.md section 6):
//
// - the retrieval harness (eval:lock, eval:run) to dist/eval/, or --outdir;
// - the hand-run Claude Code recipe (claude-code-run.js) to
//   dist/eval-cc/, or --cc-outdir.
//
// The Gate 1 lock pins the sha256 of the retrieval directory only
// (eval/bundle.ts), so a change to the Claude Code recipe never changes what
// the lock pins for Recall@5. The Claude Code recipe hashes its own
// directory and records that hash in runs.json.
//
// Each directory is emptied first: a file left by an older build would change
// its hash without changing the code that runs. Only the files a build writes
// are removed. Anything else in a directory stops the build, so a mistyped
// --outdir or --cc-outdir never deletes unrelated files.
//
// --outdir and --cc-outdir let each test process build into its own
// directories: builds that share one directory delete each other's files.
//
// The esbuild version is compiled into both bundles, so the lock and runs.json
// can record it and a hash mismatch can say when the esbuild version differs.

import { readdirSync, rmSync } from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { build, version as esbuildVersion } from "esbuild";

/** The files each build writes; esbuild names them after the entry points. */
const RETRIEVAL_OUTPUTS = ["lock.js", "run.js"];
const CLAUDE_CODE_OUTPUTS = ["claude-code-run.js"];

function fail(message) {
  process.stderr.write(`build-eval: ${message}\n`);
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    outdir: { type: "string", default: "dist/eval" },
    "cc-outdir": { type: "string", default: "dist/eval-cc" },
  },
  strict: true,
  allowPositionals: false,
});
const outdir = path.resolve(values.outdir);
const ccOutdir = path.resolve(values["cc-outdir"]);

/** True when `inner` is `outer` or lies inside it (path text only). */
function within(outer, inner) {
  const relative = path.relative(outer, inner);
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

// An output directory may not hold the working directory: emptying it would
// reach the repo itself. This compares path text only, so a symlink to the
// repo gets past it; the stray-file check below is what stops that case.
for (const [flag, dir] of [
  ["--outdir", outdir],
  ["--cc-outdir", ccOutdir],
]) {
  if (within(dir, process.cwd())) fail(`${flag} must not contain the working directory: ${dir}`);
}
// The two bundles are hashed apart, so neither directory may hold the other.
if (within(outdir, ccOutdir) || within(ccOutdir, outdir)) {
  fail(`--outdir and --cc-outdir must be separate directories: ${outdir}, ${ccOutdir}`);
}

/** Checks that `dir` holds only files a build writes there, then removes them. */
function emptyOutputDir(flag, dir, outputs) {
  let existing = [];
  try {
    existing = readdirSync(dir);
  } catch (cause) {
    if (cause?.code === "ENOTDIR") fail(`${flag} is not a directory: ${dir}`);
    if (cause?.code !== "ENOENT") throw cause;
  }
  const unexpected = existing.filter((name) => !outputs.includes(name));
  if (unexpected.length > 0) {
    fail(
      `${dir} holds files an eval build did not write (${unexpected.join(", ")}). Remove them or pick another ${flag}.`,
    );
  }
  return existing;
}

// Both directories are checked before either is emptied, so a refusal leaves
// both as they were.
const existingRetrieval = emptyOutputDir("--outdir", outdir, RETRIEVAL_OUTPUTS);
const existingClaudeCode = emptyOutputDir("--cc-outdir", ccOutdir, CLAUDE_CODE_OUTPUTS);
for (const name of existingRetrieval) rmSync(path.join(outdir, name), { force: true });
for (const name of existingClaudeCode) rmSync(path.join(ccOutdir, name), { force: true });

const shared = {
  platform: "node",
  format: "esm",
  target: "node22",
  bundle: true,
  minify: false,
  sourcemap: false,
  legalComments: "none",
  define: { __LOMET_EVAL_ESBUILD_VERSION__: JSON.stringify(esbuildVersion) },
  logLevel: "warning",
};

await build({
  ...shared,
  entryPoints: { lock: "eval/bin/lock.ts", run: "eval/bin/run.ts" },
  outdir,
});

await build({
  ...shared,
  // The Claude Code recipe imports the hook builder from src/, so it runs from its
  // bundle (eval/claude-code/README.md). It is hand-run only, never by a script.
  entryPoints: { "claude-code-run": "eval/claude-code/run.mjs" },
  outdir: ccOutdir,
});
