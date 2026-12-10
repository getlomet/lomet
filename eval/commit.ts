// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The commit the report names. It is read from the
// files under .git, not from a git command: eval/git.ts may run only the
// commands CLAUDE.md lists, and reading a file needs no new exception. It
// follows a worktree's `gitdir:` and `commondir` files, a loose ref and
// packed-refs. Anything else (a reftable store, a broken ref) is an error
// value, and the report says the commit is unknown.

import { readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import { errorCode } from "./io.js";
import { err, ok, type Result } from "./result.js";

export type CommitError =
  | { readonly kind: "unreadable"; readonly path: string; readonly cause: unknown }
  | { readonly kind: "unresolved"; readonly reason: string };

/** Reads the commit HEAD points to in the checkout at `repoRoot`. */
export type ReadCommit = (repoRoot: string) => Result<string, CommitError>;

// A SHA-1 or SHA-256 object name. Anchored, no nested quantifiers.
const OBJECT_NAME = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// A ref under refs/, of plain characters. Segments are checked separately.
const REF_NAME = /^refs\/[A-Za-z0-9._/-]{1,240}$/;
const GITDIR_PREFIX = "gitdir: ";
const REF_PREFIX = "ref: ";

function readText(filePath: string): Result<string, CommitError> {
  try {
    return ok(readFileSync(filePath, "utf8"));
  } catch (cause) {
    return err({ kind: "unreadable", path: filePath, cause });
  }
}

/** The text of a file, null when it does not exist, or an error. */
function readOptional(filePath: string): Result<string | null, CommitError> {
  const text = readText(filePath);
  if (text.ok) return text;
  if (text.error.kind === "unreadable" && errorCode(text.error.cause) === "ENOENT") return ok(null);
  return text;
}

function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0] ?? "";
}

/** The worktree's git dir: `.git` itself, or where a `.git` file points. */
function gitDirOf(repoRoot: string): Result<string, CommitError> {
  const dotGit = path.join(repoRoot, ".git");
  try {
    if (statSync(dotGit).isDirectory()) return ok(dotGit);
  } catch (cause) {
    return err({ kind: "unreadable", path: dotGit, cause });
  }
  const pointer = readText(dotGit);
  if (!pointer.ok) return pointer;
  const line = firstLine(pointer.value);
  if (!line.startsWith(GITDIR_PREFIX)) {
    return err({ kind: "unresolved", reason: ".git is a file without a gitdir line" });
  }
  return ok(path.resolve(repoRoot, line.slice(GITDIR_PREFIX.length)));
}

/** Where shared refs live: the `commondir` of a linked worktree, or the git dir. */
function commonDirOf(gitDir: string): Result<string, CommitError> {
  const pointer = readOptional(path.join(gitDir, "commondir"));
  if (!pointer.ok) return pointer;
  if (pointer.value === null) return ok(gitDir);
  return ok(path.resolve(gitDir, firstLine(pointer.value)));
}

function isSafeRef(ref: string): boolean {
  return (
    REF_NAME.test(ref) && ref.split("/").every((segment) => segment !== "" && segment !== "..")
  );
}

function objectName(text: string): string | null {
  const name = firstLine(text).trim();
  return OBJECT_NAME.test(name) ? name : null;
}

function fromPackedRefs(commonDir: string, ref: string): Result<string, CommitError> {
  const packed = readOptional(path.join(commonDir, "packed-refs"));
  if (!packed.ok) return packed;
  for (const line of (packed.value ?? "").split(/\r?\n/)) {
    const space = line.indexOf(" ");
    if (space === -1 || line.slice(space + 1) !== ref) continue;
    const name = line.slice(0, space);
    if (OBJECT_NAME.test(name)) return ok(name);
  }
  return err({ kind: "unresolved", reason: `${ref} is not a loose or packed ref` });
}

function resolveRef(gitDir: string, commonDir: string, ref: string): Result<string, CommitError> {
  // Branches live in the common dir; refs of one worktree in its own git dir.
  for (const dir of commonDir === gitDir ? [gitDir] : [commonDir, gitDir]) {
    const loose = readOptional(path.join(dir, ...ref.split("/")));
    if (!loose.ok) return loose;
    if (loose.value === null) continue;
    const name = objectName(loose.value);
    if (name !== null) return ok(name);
    return err({ kind: "unresolved", reason: `${ref} does not hold an object name` });
  }
  return fromPackedRefs(commonDir, ref);
}

export const readHeadCommit: ReadCommit = (repoRoot) => {
  const gitDir = gitDirOf(repoRoot);
  if (!gitDir.ok) return gitDir;
  const head = readText(path.join(gitDir.value, "HEAD"));
  if (!head.ok) return head;
  const detached = objectName(head.value);
  if (detached !== null) return ok(detached);
  const line = firstLine(head.value).trim();
  if (!line.startsWith(REF_PREFIX)) {
    return err({ kind: "unresolved", reason: "HEAD is neither a ref nor an object name" });
  }
  const ref = line.slice(REF_PREFIX.length);
  if (!isSafeRef(ref)) return err({ kind: "unresolved", reason: "HEAD names an unusual ref" });
  const commonDir = commonDirOf(gitDir.value);
  if (!commonDir.ok) return commonDir;
  return resolveRef(gitDir.value, commonDir.value, ref);
};
