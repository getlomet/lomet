// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// File writes of the eval harness. Results may hold dataset-derived ids, so
// they go outside the repository or under the gitignored eval/data/ only.
// The lock holds hashes and counts only and lives under eval/locks/.

import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import * as path from "node:path";
import { err, ok, type Result } from "./result.js";

export type IoError =
  | { readonly kind: "missing"; readonly path: string }
  | { readonly kind: "exists"; readonly path: string }
  | { readonly kind: "io"; readonly path: string; readonly cause: unknown };

/** True when `child` is `parent` or inside it. Both must be absolute. */
export function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  if (relative === "") return true;
  if (path.isAbsolute(relative)) return false;
  return relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

// Resolves symlinks in the deepest existing ancestor, so a link that points
// into the repo cannot pass for a path outside it. Null when that fails.
function realLocation(target: string): string | null {
  let existing = path.resolve(target);
  const rest: string[] = [];
  while (!existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    rest.unshift(path.basename(existing));
    existing = parent;
  }
  try {
    return path.join(realpathSync(existing), ...rest);
  } catch {
    return null;
  }
}

/** Results may be written outside the repo, or under its gitignored eval/data/. */
export function isAllowedResultPath(target: string, repoRoot: string): boolean {
  const realTarget = realLocation(path.resolve(repoRoot, target));
  const realRoot = realLocation(repoRoot);
  // Fail closed: a path that cannot be resolved is not proven to be outside.
  if (realTarget === null || realRoot === null) return false;
  if (!isInside(realRoot, realTarget)) return true;
  const dataDir = path.join(realRoot, "eval", "data");
  return isInside(dataDir, realTarget) && realTarget !== dataDir;
}

/**
 * Locks live under the repo's eval/locks/. eval:run refuses uncommitted
 * changes in eval/, so a lock kept anywhere else would escape that check.
 */
export function isAllowedLockPath(target: string, repoRoot: string): boolean {
  const realTarget = realLocation(path.resolve(repoRoot, target));
  const realRoot = realLocation(repoRoot);
  if (realTarget === null || realRoot === null) return false;
  const locksDir = path.join(realRoot, "eval", "locks");
  return isInside(locksDir, realTarget) && realTarget !== locksDir;
}

/** The errno code of a Node fs error, such as "EACCES", or null. */
export function errorCode(cause: unknown): string | null {
  return typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    typeof cause.code === "string"
    ? cause.code
    : null;
}

export function readTextFile(filePath: string): Result<string, IoError> {
  try {
    return ok(readFileSync(filePath, "utf8"));
  } catch (cause) {
    const code = errorCode(cause);
    // A parent that is a file means the target does not exist either.
    if (code === "ENOENT" || code === "ENOTDIR") return err({ kind: "missing", path: filePath });
    return err({ kind: "io", path: filePath, cause });
  }
}

export interface WriteOptions {
  /** Fail with `exists` instead of replacing a file that is already there. */
  readonly exclusive: boolean;
}

/**
 * Writes a file atomically: temp file in the same directory, fsync, then
 * rename (or, when exclusive, a hard link that fails if the target exists).
 * No temp file is left behind on failure.
 */
export function writeTextFileAtomic(
  filePath: string,
  content: string,
  options: WriteOptions = { exclusive: false },
): Result<null, IoError> {
  const directory = path.dirname(filePath);
  const tempPath = path.join(
    directory,
    `.${path.basename(filePath)}.${randomBytes(6).toString("hex")}.tmp`,
  );
  let tempCreated = false;
  try {
    mkdirSync(directory, { recursive: true });
    const descriptor = openSync(tempPath, "wx", 0o644);
    tempCreated = true;
    try {
      writeSync(descriptor, content);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    if (options.exclusive) {
      linkSync(tempPath, filePath);
      rmSync(tempPath);
    } else {
      renameSync(tempPath, filePath);
    }
    return ok(null);
  } catch (cause) {
    const cleanup = tempCreated ? removeTemp(tempPath) : null;
    if (errorCode(cause) === "EEXIST" && cleanup === null) {
      return err({ kind: "exists", path: filePath });
    }
    return err({
      kind: "io",
      path: filePath,
      cause: cleanup === null ? cause : new AggregateError([cause, cleanup]),
    });
  }
}

// Removes a temp file; returns the error instead of throwing, so the cause
// of the failed write is kept next to it.
function removeTemp(tempPath: string): unknown {
  try {
    rmSync(tempPath, { force: true });
    return null;
  } catch (cause) {
    return cause;
  }
}
