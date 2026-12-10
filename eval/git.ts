// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The one eval module allowed to use child_process. eval:lock refuses when
// any harness source (COMMIT_PATHSPECS below) has uncommitted changes,
// eval:run when eval/ has, and eval:thai pin and run when any source of the
// Thai bundle has, and git is the only reliable way to know that. It runs two
// read-only git commands with fixed arguments, no shell and no input from the
// user (the pathspecs are the constants below):
// `rev-parse --show-toplevel`, so a run from a subdirectory or from another
// checkout cannot pass for the repo root, then `status --porcelain`.
// --no-optional-locks keeps status from writing the index, and
// --untracked-files=all overrides a user config that hides untracked files.

import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { err, ok, type Result } from "./result.js";

/**
 * What must be committed. A run needs eval/ (the code and the lock); the
 * bundle hash already pins the src/ code it runs. A lock needs every source
 * of the bundle, so the bundle it pins can be rebuilt from a commit.
 */
export type CommitScope = "eval" | "sources" | "thai";

export const COMMIT_PATHSPECS: Readonly<Record<CommitScope, readonly string[]>> = {
  eval: ["eval/"],
  // esbuild also reads package.json and tsconfig.json, so they shape the bundle too.
  sources: [
    "eval/",
    "src/",
    "scripts/build-eval.mjs",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
  ],
  // eval:thai pin and run. Its bundle has no pinned hash, so every source of
  // dist/eval-thai/ must be committed: eval/ holds eval/thai/, the entry
  // eval/bin/thai-set.ts and the Gate 1 modules it imports (tokenizer,
  // frozen config); src/ holds src/search/ and src/memory/.
  thai: [
    "eval/",
    "src/",
    "scripts/build-eval-thai.mjs",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
  ],
};

export type GitStatusError =
  | { readonly kind: "failed"; readonly cause: unknown }
  | { readonly kind: "not-top-level"; readonly topLevel: string };

/** Reads `git status --porcelain` for the pathspecs of `scope` in the checkout at `repoRoot`. */
export type GitStatus = (repoRoot: string, scope: CommitScope) => Result<string, GitStatusError>;

/** Why a git run failed: an errno code (git missing), or its exit status and first line. */
export type GitFailure =
  | { readonly kind: "errno"; readonly code: string }
  | { readonly kind: "exit"; readonly status: number | null; readonly firstLine: string };

/**
 * Builds the git status reader. GIT_* variables (GIT_DIR, GIT_WORK_TREE,
 * GIT_INDEX_FILE, ...) are dropped, so git cannot be pointed at another
 * repository that happens to be clean. LC_ALL=C keeps git's errors in English,
 * whatever the user's locale.
 */
export function createGitStatus(
  environment: Readonly<Record<string, string | undefined>>,
): GitStatus {
  const gitEnvironment = {
    ...Object.fromEntries(
      Object.entries(environment).filter(([name]) => !name.toUpperCase().startsWith("GIT_")),
    ),
    LC_ALL: "C",
  };
  const runGit = (repoRoot: string, args: readonly string[]): string =>
    execFileSync("git", [...args], {
      cwd: repoRoot,
      env: gitEnvironment,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  return (repoRoot, scope) => {
    try {
      const topLevel = runGit(repoRoot, ["rev-parse", "--show-toplevel"]).trim();
      if (!isSameFolder(topLevel, repoRoot)) {
        return err({ kind: "not-top-level", topLevel });
      }
      return ok(
        runGit(repoRoot, [
          "--no-optional-locks",
          "status",
          "--porcelain",
          "--untracked-files=all",
          "--",
          ...COMMIT_PATHSPECS[scope],
        ]),
      );
    } catch (cause) {
      return err({ kind: "failed", cause });
    }
  };
}

/**
 * Whether two paths name the same folder. On Windows git prints the top
 * level with forward slashes and long names (C:/Users/runneradmin), while
 * the cwd may use backslashes and 8.3 short names (C:\Users\RUNNER~1). The
 * native realpath expands both to one spelling; the comparison ignores case
 * there, as the file system does.
 */
function isSameFolder(first: string, second: string): boolean {
  const realFirst = realpathSync.native(first);
  const realSecond = realpathSync.native(second);
  return process.platform === "win32"
    ? realFirst.toLowerCase() === realSecond.toLowerCase()
    : realFirst === realSecond;
}

/** Reads the errno code, or the exit status and git's first stderr line, from a failed run. */
export function describeGitFailure(cause: unknown): GitFailure {
  if (typeof cause !== "object" || cause === null) {
    return { kind: "exit", status: null, firstLine: "" };
  }
  if ("code" in cause && typeof cause.code === "string") return { kind: "errno", code: cause.code };
  const status = "status" in cause && typeof cause.status === "number" ? cause.status : null;
  const stderr = "stderr" in cause && typeof cause.stderr === "string" ? cause.stderr : "";
  return { kind: "exit", status, firstLine: stderr.split("\n", 1)[0]?.trim() ?? "" };
}
