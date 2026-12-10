// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Matches a repo path against .gitignore files (docs/architecture.md section 6 and D18:
// literal and simple glob lines only). Each file's patterns are anchored to
// the directory that holds it, as git does. Lines using `?`, `[...]` or
// escapes are not understood and are left out, so they never hide a path
// claim. Uses the hand-written glob matcher; no regex from file content.
//
// Rules are compiled once per run (`compileGitignores`) so the unique-suffix
// walk can test thousands of paths without re-parsing every line.

import { globSegments, matchGlobSegments } from "../core/glob.js";

/** One .gitignore: the directory holding it and its non-comment lines. */
export interface GitignoreFile {
  /** POSIX path relative to the root, "." for the root. */
  readonly dir: string;
  readonly lines: readonly string[];
}

export interface GitignoreQuery {
  /** The claim was written with a trailing slash, so it names a directory. */
  readonly isDirectory: boolean;
}

interface CompiledRule {
  readonly pattern: readonly string[];
  readonly negated: boolean;
  readonly directoryOnly: boolean;
}

interface CompiledFile {
  readonly dir: string;
  readonly dirSegments: readonly string[];
  readonly source: string;
  readonly rules: readonly CompiledRule[];
}

/** A compiled set of .gitignore files, ready for many path queries. */
export interface GitignoreMatcher {
  readonly ignoringFile: (repoPath: string, query: GitignoreQuery) => string | undefined;
  readonly isIgnored: (repoPath: string, query?: GitignoreQuery) => boolean;
}

const UNSUPPORTED = ["?", "[", "]", "\\"];

function toRule(line: string): CompiledRule | undefined {
  let pattern = line;
  const negated = pattern.startsWith("!");
  if (negated) pattern = pattern.slice(1);
  if (pattern === "" || UNSUPPORTED.some((character) => pattern.includes(character)))
    return undefined;
  const directoryOnly = pattern.endsWith("/");
  if (directoryOnly) pattern = pattern.slice(0, -1);
  // A slash at the start or in the middle anchors the pattern to the
  // directory of the .gitignore; otherwise it matches at any depth below it.
  const anchored = pattern.includes("/");
  if (pattern.startsWith("/")) pattern = pattern.slice(1);
  if (pattern === "") return undefined;
  return {
    pattern: globSegments(anchored ? pattern : `**/${pattern}`),
    negated,
    directoryOnly,
  };
}

function pathSegments(repoPath: string): string[] {
  return repoPath.split("/").filter((segment) => segment !== "" && segment !== ".");
}

function depth(dir: string): number {
  return dir === "." ? 0 : dir.split("/").length;
}

/** The path relative to `dir`, or `undefined` when it is not below it. */
function relativeTo(
  dirSegments: readonly string[],
  segments: readonly string[],
): readonly string[] | undefined {
  if (dirSegments.length === 0) return segments;
  if (dirSegments.length >= segments.length) return undefined;
  return dirSegments.every((segment, index) => segments[index] === segment)
    ? segments.slice(dirSegments.length)
    : undefined;
}

function decidingFile(
  files: readonly CompiledFile[],
  repoPath: string,
  query: GitignoreQuery,
): string | undefined {
  const segments = pathSegments(repoPath);
  let decidedBy: string | undefined;
  for (const file of files) {
    const relative = relativeTo(file.dirSegments, segments);
    if (relative === undefined) continue;
    for (const rule of file.rules) {
      for (let length = 1; length <= relative.length; length++) {
        // A directory-only rule matches the path itself only when the claim
        // says it is a directory; a parent is a directory by definition.
        if (rule.directoryOnly && length === relative.length && !query.isDirectory) continue;
        if (matchGlobSegments(rule.pattern, relative, length)) {
          decidedBy = rule.negated ? undefined : file.source;
          break;
        }
      }
    }
  }
  return decidedBy;
}

const AS_FILE: GitignoreQuery = { isDirectory: false };

/** Compile `.gitignore` files once, then query many paths. */
export function compileGitignores(files: readonly GitignoreFile[]): GitignoreMatcher {
  const compiled: CompiledFile[] = [...files]
    .sort((left, right) => depth(left.dir) - depth(right.dir))
    .map((file) => ({
      dir: file.dir,
      dirSegments: file.dir === "." ? [] : file.dir.split("/"),
      source: file.dir === "." ? ".gitignore" : `${file.dir}/.gitignore`,
      rules: file.lines.flatMap((line) => {
        const rule = toRule(line);
        return rule === undefined ? [] : [rule];
      }),
    }));
  return {
    ignoringFile: (repoPath, query) => decidingFile(compiled, repoPath, query),
    isIgnored: (repoPath, query = AS_FILE) => decidingFile(compiled, repoPath, query) !== undefined,
  };
}

/**
 * The repo path of the .gitignore that decides the path is ignored, or
 * `undefined` when none does. Files are read from the root down, so a deeper
 * file and a later line win, and `!` re-includes. A rule also matches when it
 * covers a parent directory of the path.
 */
export function ignoringFile(
  repoPath: string,
  files: readonly GitignoreFile[],
  query: GitignoreQuery,
): string | undefined {
  return compileGitignores(files).ignoringFile(repoPath, query);
}
