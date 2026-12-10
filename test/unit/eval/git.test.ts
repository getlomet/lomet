// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Runs the real git against throwaway repositories in a temp directory. HOME
// is an empty temp directory, so the host's global git config (excludes,
// hooks, untracked-files settings) cannot change the results.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { createGitStatus, describeGitFailure, type CommitScope } from "../../../eval/git.js";
import { tempDir } from "./fixture.js";

const hermeticEnv = { PATH: process.env.PATH ?? "", HOME: tempDir("home") };
const gitStatus = createGitStatus(hermeticEnv);

function git(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], { cwd, env: hermeticEnv, stdio: "ignore" });
}

/** A new repository with one committed file under eval/. */
function committedRepo(): string {
  const repoRoot = tempDir("git");
  git(repoRoot, ["init", "-q"]);
  fs.mkdirSync(path.join(repoRoot, "eval"));
  fs.writeFileSync(path.join(repoRoot, "eval", "kept.ts"), "export {};\n");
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
    "-m",
    "fixture",
  ]);
  return repoRoot;
}

function statusOf(repoRoot: string, scope: CommitScope = "eval"): string {
  const status = gitStatus(repoRoot, scope);
  if (!status.ok) throw new Error(`git failed: ${JSON.stringify(status.error)}`);
  return status.value;
}

describe("git status of the harness", () => {
  it("is empty when eval/ is committed", () => {
    expect(statusOf(committedRepo())).toBe("");
  });

  it("lists an untracked file under eval/", () => {
    const repoRoot = committedRepo();
    fs.mkdirSync(path.join(repoRoot, "eval", "new"));
    fs.writeFileSync(path.join(repoRoot, "eval", "new", "file.ts"), "");
    expect(statusOf(repoRoot)).toBe("?? eval/new/file.ts\n");
  });

  it("lists a modified file under eval/", () => {
    const repoRoot = committedRepo();
    fs.writeFileSync(path.join(repoRoot, "eval", "kept.ts"), "export const changed = 1;\n");
    expect(statusOf(repoRoot)).toBe(" M eval/kept.ts\n");
  });

  it("ignores changes outside eval/", () => {
    const repoRoot = committedRepo();
    fs.writeFileSync(path.join(repoRoot, "README.md"), "outside\n");
    expect(statusOf(repoRoot)).toBe("");
  });

  it("ignores gitignored files such as the dataset under eval/data/", () => {
    const repoRoot = committedRepo();
    fs.writeFileSync(path.join(repoRoot, ".gitignore"), "eval/data/\n");
    fs.mkdirSync(path.join(repoRoot, "eval", "data"));
    fs.writeFileSync(path.join(repoRoot, "eval", "data", "dataset.json"), "[]");
    expect(statusOf(repoRoot)).toBe("");
  });

  it("leaves src/ out of the eval scope", () => {
    const repoRoot = committedRepo();
    fs.mkdirSync(path.join(repoRoot, "src"));
    fs.writeFileSync(path.join(repoRoot, "src", "core.ts"), "");
    expect(statusOf(repoRoot, "eval")).toBe("");
  });

  it("lists every harness source in the sources scope", () => {
    const repoRoot = committedRepo();
    fs.mkdirSync(path.join(repoRoot, "src"));
    fs.writeFileSync(path.join(repoRoot, "src", "core.ts"), "");
    fs.mkdirSync(path.join(repoRoot, "scripts"));
    fs.writeFileSync(path.join(repoRoot, "scripts", "build-eval.mjs"), "");
    fs.writeFileSync(path.join(repoRoot, "package-lock.json"), "{}");
    fs.writeFileSync(path.join(repoRoot, "eval", "kept.ts"), "export const changed = 1;\n");
    expect(statusOf(repoRoot, "sources")).toBe(
      " M eval/kept.ts\n?? package-lock.json\n?? scripts/build-eval.mjs\n?? src/core.ts\n",
    );
  });

  it("ignores files outside the harness sources in the sources scope", () => {
    const repoRoot = committedRepo();
    fs.mkdirSync(path.join(repoRoot, "scripts"));
    fs.writeFileSync(path.join(repoRoot, "scripts", "build.mjs"), "");
    fs.writeFileSync(path.join(repoRoot, "README.md"), "outside\n");
    expect(statusOf(repoRoot, "sources")).toBe("");
  });

  it("checks the checkout at the repo root even when GIT_DIR points at a clean repository", () => {
    const dirty = committedRepo();
    fs.writeFileSync(path.join(dirty, "eval", "untracked.ts"), "");
    const clean = committedRepo();
    const status = createGitStatus({
      ...hermeticEnv,
      GIT_DIR: path.join(clean, ".git"),
      GIT_WORK_TREE: clean,
    })(dirty, "eval");
    expect(status.ok ? status.value : null).toBe("?? eval/untracked.ts\n");
  });

  it("refuses a repo root that is a subdirectory of the checkout", () => {
    const repoRoot = committedRepo();
    const status = gitStatus(path.join(repoRoot, "eval"), "eval");
    expect(status.ok ? null : status.error.kind).toBe("not-top-level");
  });

  it("fails with exit 128 outside a repository", () => {
    const status = gitStatus(tempDir("not-a-repo"), "eval");
    expect(
      status.ok || status.error.kind !== "failed" ? null : describeGitFailure(status.error.cause),
    ).toMatchObject({ kind: "exit", status: 128 });
  });

  it("describes an errno failure by its code", () => {
    expect(
      describeGitFailure(Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" })),
    ).toEqual({ kind: "errno", code: "ENOENT" });
  });

  it("describes an exit by its status and first line", () => {
    expect(describeGitFailure({ status: 1, stderr: "fatal: one\nfatal: two\n" })).toEqual({
      kind: "exit",
      status: 1,
      firstLine: "fatal: one",
    });
    expect(describeGitFailure(null)).toEqual({ kind: "exit", status: null, firstLine: "" });
  });
});
