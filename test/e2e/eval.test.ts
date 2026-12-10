// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Builds the eval harness with scripts/build-eval.mjs and runs the bundles the
// way `npm run eval:lock` and `npm run eval:run` do: from the repo root, here
// a temp directory standing in for it. One test locks with the built lock
// command; the others commit a lock made with createLock, pinning the real
// built bundle, so each can change one thing about it.
//
// Every build goes into its own temp directories, never dist/eval/ or
// dist/eval-cc/, so test processes that share a checkout cannot delete each
// other's bundles. The Claude Code recipe is built into a
// directory of its own, so the retrieval bundle the lock pins never holds it.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { version as esbuildVersion } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";
import { hashBundle } from "../../eval/bundle.js";
import { gate1Setup } from "../../eval/gate1.js";
import {
  createLock,
  DEFAULT_LOCK_PATH,
  serializeLock,
  type HarnessBuild,
} from "../../eval/lock.js";
import { parseDataset, sha256Hex } from "../../eval/longmemeval/load.js";
import { listFiles, tempDir, writeDataset } from "../unit/eval/fixture.js";
import { markEsModuleFolder } from "./module-folder.js";

// vitest runs from the repo root; the build reads its entry points from there.
const REPO_ROOT = path.resolve(".");
const BUILD_EVAL = path.join(REPO_ROOT, "scripts", "build-eval.mjs");

interface BuildOutcome {
  readonly status: number | null;
  readonly output: string;
}

/**
 * Runs scripts/build-eval.mjs into `outdir` (retrieval) and `ccOutdir` (the
 * Claude Code recipe, a fresh temp directory unless given) and resolves when it exits.
 */
function buildEval(outdir: string, ccOutdir = tempDir("e2e-bundle-cc")): Promise<BuildOutcome> {
  return new Promise((resolve, reject) => {
    const args = [BUILD_EVAL, "--outdir", outdir, "--cc-outdir", ccOutdir];
    const child = spawn(process.execPath, args, {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ status, output });
    });
  });
}

/**
 * Builds the harness into a folder of its own, inside one whose package.json
 * says "type": "module" (test/e2e/module-folder.ts). The package.json stays
 * out of the bundle folder, whose files the lock hashes.
 */
async function builtBundle(): Promise<string> {
  const scope = tempDir("e2e-bundle");
  markEsModuleFolder(scope);
  const outdir = path.join(scope, "harness");
  const build = await buildEval(outdir);
  if (build.status !== 0) throw new Error(`eval build failed:\n${build.output}`);
  return outdir;
}

function bundleSha256(bundleDir: string): string {
  const hash = hashBundle(bundleDir);
  if (!hash.ok) throw new Error(`could not hash ${bundleDir}: ${hash.error.kind}`);
  return hash.value;
}

function runNode(script: string, args: readonly string[], cwd: string) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "" },
  });
}

const GIT_ENV = { PATH: process.env.PATH ?? "", HOME: tempDir("e2e-home") };

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], { cwd, env: GIT_ENV, encoding: "utf8" });
}

function commitAll(repoRoot: string, message: string): void {
  git(repoRoot, ["add", "."]);
  git(repoRoot, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "--no-verify",
    "--allow-empty",
    "-m",
    message,
  ]);
}

/** A git repo whose committed eval/ holds a lock for the dataset and the given harness. */
function lockedGitRepo(datasetPath: string, harness: HarnessBuild): string {
  const repoRoot = tempDir("e2e-git");
  const bytes = fs.readFileSync(datasetPath);
  const questions = parseDataset(bytes);
  if (!questions.ok) throw new Error("fixture must parse");
  const lock = createLock({
    datasetFileName: path.basename(datasetPath),
    dataset: { bytes, sha256: sha256Hex(bytes) },
    questions: questions.value,
    config: gate1Setup(process.versions.icu ?? null).config,
    harness,
    createdAt: new Date("2026-11-26T09:00:00.000Z"),
  });
  fs.mkdirSync(path.join(repoRoot, "eval", "locks"), { recursive: true });
  fs.writeFileSync(path.join(repoRoot, DEFAULT_LOCK_PATH), serializeLock(lock));
  git(repoRoot, ["init", "-q"]);
  commitAll(repoRoot, "lock");
  return repoRoot;
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return Object.fromEntries(Object.entries(value));
}

describe("eval harness bundle", () => {
  let bundleDir = "";
  let lockJs = "";
  let runJs = "";
  /** The harness this file built, as a lock would pin it. */
  let harness: HarnessBuild = { bundleSha256: "", esbuildVersion };

  beforeAll(async () => {
    bundleDir = await builtBundle();
    lockJs = path.join(bundleDir, "lock.js");
    runJs = path.join(bundleDir, "run.js");
    harness = { bundleSha256: bundleSha256(bundleDir), esbuildVersion };
  });

  it("locks, then runs Lomet and both baselines and writes the report", () => {
    const repoRoot = tempDir("e2e-git");
    git(repoRoot, ["init", "-q"]);
    commitAll(repoRoot, "start");
    const datasetPath = writeDataset();
    const lock = runNode(lockJs, ["--data", datasetPath], repoRoot);
    expect(lock.stderr).toBe("");
    expect(lock.status).toBe(0);
    commitAll(repoRoot, "lock");
    const head = git(repoRoot, ["rev-parse", "HEAD"]).trim();
    const reportPath = path.join(tempDir("e2e-out"), "gate1.md");
    const run = runNode(runJs, ["--data", datasetPath, "--report", reportPath], repoRoot);
    // No SQLite ExperimentalWarning, no other noise: only the report line.
    expect(run.stderr).toBe(`Wrote the report to ${reportPath}.\n`);
    expect(run.status).toBe(0);
    const document = record(JSON.parse(run.stdout));
    expect(document).toMatchObject({
      results: [{ retriever: "plain-files" }, { retriever: "bm25" }, { retriever: "lomet" }],
      report: { metadata: { commit: head, node: process.version } },
    });
    expect(fs.readFileSync(reportPath, "utf8")).toContain(`| Commit | ${head} |`);
  });

  it("refuses to run without a lock", () => {
    const repoRoot = tempDir("e2e-repo");
    const run = runNode(runJs, ["--data", writeDataset()], repoRoot);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(
      "No lock at eval/locks/gate1.lock.json. Run npm run eval:lock first.\n",
    );
  });

  it("runs both baselines when the lock pins this bundle and eval/ is committed", () => {
    const datasetPath = writeDataset();
    const repoRoot = lockedGitRepo(datasetPath, harness);
    const run = runNode(runJs, ["--data", datasetPath], repoRoot);
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    const document: unknown = JSON.parse(run.stdout);
    expect(document).toMatchObject({
      lock: { bundleSha256: harness.bundleSha256 },
      baselines: { claim: "bm25", floor: "plain-files" },
      results: [{ retriever: "plain-files" }, { retriever: "bm25" }, { retriever: "lomet" }],
    });
  });

  it("refuses to run when the lock pins a different bundle", () => {
    const datasetPath = writeDataset();
    const lockedHash = sha256Hex("an older harness");
    const repoRoot = lockedGitRepo(datasetPath, { ...harness, bundleSha256: lockedHash });
    const run = runNode(runJs, ["--data", datasetPath], repoRoot);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(
      `The eval harness does not match the lock. Expected bundle sha256 ${lockedHash}, got ${harness.bundleSha256}. Nothing was run. Run the harness from the commit that made the lock.\n`,
    );
  });

  it("names the esbuild version of the lock when the bundle does not match", () => {
    const datasetPath = writeDataset();
    const lockedHash = sha256Hex("a harness built by an older esbuild");
    const repoRoot = lockedGitRepo(datasetPath, {
      bundleSha256: lockedHash,
      esbuildVersion: "0.0.1",
    });
    const run = runNode(runJs, ["--data", datasetPath], repoRoot);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(
      `The eval harness does not match the lock. Expected bundle sha256 ${lockedHash}, got ${harness.bundleSha256}. The lock was made with esbuild 0.0.1, but this harness was built with esbuild ${esbuildVersion}, which can change the bundle. Nothing was run. Run npm ci from the commit that made the lock, then npm run eval:run again.\n`,
    );
  });

  it("refuses to run when eval/ has an uncommitted file", () => {
    const datasetPath = writeDataset();
    const repoRoot = lockedGitRepo(datasetPath, harness);
    fs.writeFileSync(path.join(repoRoot, "eval", "scratch.ts"), "");
    const run = runNode(runJs, ["--data", datasetPath], repoRoot);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(
      "eval/ has 1 uncommitted change, so the harness may not match a commit. Commit or remove it first:\n" +
        "  ?? eval/scratch.ts\n",
    );
  });

  it("builds into separate output directories at the same time without interference", async () => {
    const first = tempDir("e2e-bundle");
    const second = tempDir("e2e-bundle");
    const builds = await Promise.all([buildEval(first), buildEval(second)]);
    expect(builds.map((build) => build.status)).toEqual([0, 0]);
    expect(listFiles(first)).toEqual(["lock.js", "run.js"]);
    expect(listFiles(second)).toEqual(["lock.js", "run.js"]);
    expect(bundleSha256(first)).toBe(harness.bundleSha256);
    expect(bundleSha256(second)).toBe(harness.bundleSha256);
    expect(bundleSha256(bundleDir)).toBe(harness.bundleSha256);
  });

  it("hashes the directory its entry point runs from", async () => {
    const elsewhere = await builtBundle();
    const datasetPath = writeDataset();
    const repoRoot = lockedGitRepo(datasetPath, harness);
    // Only this copy of the bundle changes; the copy the lock pins does not.
    fs.appendFileSync(path.join(elsewhere, "lock.js"), "// edited\n");
    const edited = runNode(path.join(elsewhere, "run.js"), ["--data", datasetPath], repoRoot);
    expect(edited.stderr).toContain(`got ${bundleSha256(elsewhere)}.`);
    expect(runNode(runJs, ["--data", datasetPath], repoRoot).status).toBe(0);
  });

  it("builds the Claude Code recipe into its own directory, outside the hash the lock pins", async () => {
    const outdir = tempDir("e2e-bundle");
    const ccOutdir = tempDir("e2e-bundle-cc");
    const build = await buildEval(outdir, ccOutdir);
    expect(build.status).toBe(0);
    expect(listFiles(outdir)).toEqual(["lock.js", "run.js"]);
    expect(listFiles(ccOutdir)).toEqual(["claude-code-run.js"]);
    expect(fs.readFileSync(path.join(ccOutdir, "claude-code-run.js"), "utf8")).toContain(
      JSON.stringify(esbuildVersion),
    );
    // A change to the recipe bundle changes its own hash and leaves the
    // retrieval hash, the one the lock pins, as it was.
    const recipeBefore = bundleSha256(ccOutdir);
    fs.appendFileSync(path.join(ccOutdir, "claude-code-run.js"), "// edited\n");
    expect(bundleSha256(ccOutdir)).not.toBe(recipeBefore);
    expect(bundleSha256(outdir)).toBe(harness.bundleSha256);
  });

  it("refuses one directory for both bundles, or one inside the other", async () => {
    const outdir = tempDir("e2e-bundle");
    const nested = path.join(outdir, "cc");
    const same = await buildEval(outdir, outdir);
    const inside = await buildEval(outdir, nested);
    expect([same.status, inside.status]).toEqual([1, 1]);
    expect(same.output).toBe(
      `build-eval: --outdir and --cc-outdir must be separate directories: ${outdir}, ${outdir}\n`,
    );
    expect(inside.output).toBe(
      `build-eval: --outdir and --cc-outdir must be separate directories: ${outdir}, ${nested}\n`,
    );
    expect(listFiles(outdir)).toEqual([]);
  });

  it("refuses a recipe directory that holds other files, before emptying either directory", async () => {
    const outdir = await builtBundle();
    const ccOutdir = tempDir("e2e-bundle-cc");
    fs.writeFileSync(path.join(ccOutdir, "lock.js"), "// not the recipe\n");
    const build = await buildEval(outdir, ccOutdir);
    expect(build.status).toBe(1);
    expect(build.output).toBe(
      `build-eval: ${ccOutdir} holds files an eval build did not write (lock.js). Remove them or pick another --cc-outdir.\n`,
    );
    expect(listFiles(outdir)).toEqual(["lock.js", "run.js"]);
    expect(bundleSha256(outdir)).toBe(harness.bundleSha256);
  });

  it("refuses a recipe directory that holds the working directory", async () => {
    const build = await buildEval(tempDir("e2e-bundle"), REPO_ROOT);
    expect(build.status).toBe(1);
    expect(build.output).toBe(
      `build-eval: --cc-outdir must not contain the working directory: ${REPO_ROOT}\n`,
    );
  });

  it("rebuilds over its own earlier output", async () => {
    const outdir = await builtBundle();
    const rebuild = await buildEval(outdir);
    expect(rebuild.status).toBe(0);
    expect(bundleSha256(outdir)).toBe(harness.bundleSha256);
  });

  it("refuses an output directory that holds files a build did not write", async () => {
    const outdir = tempDir("e2e-bundle");
    fs.writeFileSync(path.join(outdir, "notes.txt"), "keep me\n");
    const build = await buildEval(outdir);
    expect(build.status).toBe(1);
    expect(build.output).toBe(
      `build-eval: ${outdir} holds files an eval build did not write (notes.txt). Remove them or pick another --outdir.\n`,
    );
    expect(listFiles(outdir)).toEqual(["notes.txt"]);
  });

  it("refuses an output directory that holds the working directory", async () => {
    const build = await buildEval(REPO_ROOT);
    expect(build.status).toBe(1);
    expect(build.output).toBe(
      `build-eval: --outdir must not contain the working directory: ${REPO_ROOT}\n`,
    );
  });

  it("refuses an output path that is a file", async () => {
    const outPath = path.join(tempDir("e2e-bundle"), "lock.js");
    fs.writeFileSync(outPath, "// not a directory\n");
    const build = await buildEval(outPath);
    expect(build.status).toBe(1);
    expect(build.output).toBe(`build-eval: --outdir is not a directory: ${outPath}\n`);
    expect(fs.readFileSync(outPath, "utf8")).toBe("// not a directory\n");
  });

  it("builds outside the checkout, never into the shared dist/eval/", () => {
    const relative = path.relative(REPO_ROOT, bundleDir);
    // On Windows the temp dir can be on another drive than the checkout
    // (C: and D: on CI); path.relative then gives an absolute path.
    const outside =
      relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
    expect(outside).toBe(true);
  });

  it("exits 2 with a usage line when --data is missing", () => {
    const run = runNode(runJs, [], tempDir("e2e-repo"));
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("Usage: npm run eval:run -- --data <dataset.json>");
  });
});
