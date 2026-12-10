// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// POSIX path helpers for repo-relative paths. "." is the root. These never
// touch the disk.

/** Directory part of a repo-relative path; "." for a top-level entry. */
export function parentDir(repoPath: string): string {
  const slash = repoPath.lastIndexOf("/");
  return slash === -1 ? "." : repoPath.slice(0, slash);
}

/** Last segment of a repo-relative path. */
export function baseName(repoPath: string): string {
  return repoPath.slice(repoPath.lastIndexOf("/") + 1);
}

/** Joins a repo directory and a child name. */
export function joinRepoPath(dir: string, name: string): string {
  return dir === "." ? name : `${dir}/${name}`;
}

/** `dir`, its parent, and so on up to and including ".". */
export function ancestorDirs(dir: string): string[] {
  const dirs: string[] = [];
  let current = dir;
  while (current !== ".") {
    dirs.push(current);
    current = parentDir(current);
  }
  dirs.push(".");
  return dirs;
}

export type ResolvedRepoPath =
  { readonly kind: "inside"; readonly path: string } | { readonly kind: "outside-root" };

/**
 * Resolves a relative POSIX path against a repo directory, folding "." and
 * ".." segments. Escaping above the root is reported, never clamped.
 */
export function resolveRepoPath(fromDir: string, relative: string): ResolvedRepoPath {
  const segments = fromDir === "." ? [] : fromDir.split("/");
  for (const segment of relative.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) return { kind: "outside-root" };
      segments.pop();
    } else {
      segments.push(segment);
    }
  }
  return { kind: "inside", path: segments.length === 0 ? "." : segments.join("/") };
}

/** Code unit order, so sorting does not depend on the locale. */
export function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}
