// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Temporary on-disk repos for tests that need safe-fs. Content is synthetic.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRepoFs, type RepoFs } from "../../src/fs/safe-fs.js";

export interface FixtureRepo {
  readonly root: string;
  readonly repoFs: RepoFs;
}

export function makeBase(prefix: string): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `lomet-${prefix}-`)));
}

export function removeBase(base: string): void {
  fs.rmSync(base, { recursive: true, force: true });
}

/** Writes the files (POSIX paths) into a new directory under `base`. */
export function makeRepo(base: string, files: Readonly<Record<string, string>>): FixtureRepo {
  const root = fs.mkdtempSync(path.join(base, "repo-"));
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, ...name.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return { root, repoFs: openRepo(root) };
}

export function openRepo(root: string): RepoFs {
  const created = createRepoFs(root);
  if (created.kind !== "ok") throw new Error(`cannot open fixture repo: ${created.kind}`);
  return created.repoFs;
}

/** Creates a symlink; false where the OS refuses (Windows without the right). */
export function trySymlink(
  target: string,
  linkPath: string,
  type: "file" | "dir" = "file",
): boolean {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  try {
    fs.symlinkSync(target, linkPath, type);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EPERM") return false;
    throw error;
  }
}

/**
 * A Windows junction. Unlike a directory symlink, this usually does not need
 * Developer Mode or admin rights. False on other platforms, or if the OS
 * refuses. The target is resolved to an absolute path, as junctions require.
 */
export function tryJunction(target: string, linkPath: string): boolean {
  if (process.platform !== "win32") return false;
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  try {
    fs.symlinkSync(path.resolve(path.dirname(linkPath), target), linkPath, "junction");
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "EPERM" || error.code === "EACCES" || error.code === "EINVAL")
    )
      return false;
    throw error;
  }
}
