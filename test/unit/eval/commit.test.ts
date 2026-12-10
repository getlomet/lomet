// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import { readHeadCommit } from "../../../eval/commit.js";
import { tempDir } from "./fixture.js";

const SHA1 = "0123456789abcdef0123456789abcdef01234567";
const SHA256 = "ab".repeat(32);

function write(root: string, relative: string, content: string): void {
  const filePath = path.join(root, ...relative.split("/"));
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

/** A checkout whose .git directory holds the given files. */
function checkout(files: Readonly<Record<string, string>>): string {
  const repoRoot = tempDir("commit");
  for (const [relative, content] of Object.entries(files))
    write(repoRoot, `.git/${relative}`, content);
  return repoRoot;
}

describe("readHeadCommit", () => {
  it("reads the commit of a branch from a loose ref", () => {
    const repoRoot = checkout({ HEAD: "ref: refs/heads/main\n", "refs/heads/main": `${SHA1}\n` });
    expect(readHeadCommit(repoRoot)).toEqual({ ok: true, value: SHA1 });
  });

  it("reads a branch from packed-refs when it has no loose ref", () => {
    const repoRoot = checkout({
      HEAD: "ref: refs/heads/main\n",
      "packed-refs": `# pack-refs with: peeled\n${SHA256} refs/heads/other\n${SHA1} refs/heads/main\n`,
    });
    expect(readHeadCommit(repoRoot)).toEqual({ ok: true, value: SHA1 });
  });

  it("reads a detached HEAD, SHA-256 names included", () => {
    expect(readHeadCommit(checkout({ HEAD: `${SHA256}\n` }))).toEqual({ ok: true, value: SHA256 });
  });

  it("follows a linked worktree to the shared refs", () => {
    const main = checkout({ "refs/heads/feature": `${SHA1}\n` });
    const worktreeGitDir = path.join(main, ".git", "worktrees", "feature");
    write(worktreeGitDir, "HEAD", "ref: refs/heads/feature\n");
    write(worktreeGitDir, "commondir", "../..\n");
    const worktree = tempDir("worktree");
    fs.writeFileSync(path.join(worktree, ".git"), `gitdir: ${worktreeGitDir}\n`);
    expect(readHeadCommit(worktree)).toEqual({ ok: true, value: SHA1 });
  });

  it("matches what git itself says HEAD is", () => {
    const repoRoot = tempDir("commit-git");
    // No system or user git config, so neither can change the outcome.
    const env = {
      PATH: process.env.PATH ?? "",
      HOME: tempDir("commit-home"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    };
    const git = (args: readonly string[]): string =>
      execFileSync("git", [...args], { cwd: repoRoot, env, encoding: "utf8" });
    git(["init", "-q"]);
    git([
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "start",
    ]);
    expect(readHeadCommit(repoRoot)).toEqual({
      ok: true,
      value: git(["rev-parse", "HEAD"]).trim(),
    });
  });

  it("reports a checkout without .git as unreadable", () => {
    const outcome = readHeadCommit(tempDir("commit"));
    expect(outcome.ok ? null : outcome.error.kind).toBe("unreadable");
  });

  it("refuses a .git file without a gitdir line", () => {
    const repoRoot = tempDir("commit");
    fs.writeFileSync(path.join(repoRoot, ".git"), "nothing here\n");
    expect(readHeadCommit(repoRoot)).toEqual({
      ok: false,
      error: { kind: "unresolved", reason: ".git is a file without a gitdir line" },
    });
  });

  it("refuses a HEAD that is neither a ref nor an object name", () => {
    expect(readHeadCommit(checkout({ HEAD: "garbage\n" }))).toEqual({
      ok: false,
      error: { kind: "unresolved", reason: "HEAD is neither a ref nor an object name" },
    });
  });

  it("refuses a ref that climbs out of the git directory", () => {
    expect(readHeadCommit(checkout({ HEAD: "ref: refs/../../secret\n" }))).toEqual({
      ok: false,
      error: { kind: "unresolved", reason: "HEAD names an unusual ref" },
    });
  });

  it("refuses a loose ref that holds no object name", () => {
    const repoRoot = checkout({ HEAD: "ref: refs/heads/main\n", "refs/heads/main": "oops\n" });
    expect(readHeadCommit(repoRoot)).toEqual({
      ok: false,
      error: { kind: "unresolved", reason: "refs/heads/main does not hold an object name" },
    });
  });

  it("says the commit is unknown when the branch has no commit yet", () => {
    expect(readHeadCommit(checkout({ HEAD: "ref: refs/heads/main\n" }))).toEqual({
      ok: false,
      error: { kind: "unresolved", reason: "refs/heads/main is not a loose or packed ref" },
    });
  });

  it("reports a ref path it cannot read", () => {
    const repoRoot = checkout({ HEAD: "ref: refs/heads/main\n" });
    fs.mkdirSync(path.join(repoRoot, ".git", "refs", "heads", "main"), { recursive: true });
    const outcome = readHeadCommit(repoRoot);
    expect(outcome.ok ? null : outcome.error.kind).toBe("unreadable");
  });

  it("reads a 100000-char HEAD in under 250 ms", () => {
    const repoRoot = checkout({ HEAD: `ref: refs/${"a/".repeat(50_000)}` });
    const started = performance.now();
    expect(readHeadCommit(repoRoot).ok).toBe(false);
    expect(readHeadCommit(checkout({ HEAD: "f".repeat(100_000) })).ok).toBe(false);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});
