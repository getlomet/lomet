// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// An in-memory RepoFs for orchestration tests. Directories are implied by
// file paths. Selected paths can be made unreadable, too large, or escape
// the root, to reach outcomes a temp directory cannot produce portably.

import type {
  DirEntry,
  ListDirOutcome,
  ReadTextOutcome,
  RepoFs,
  StatOutcome,
} from "../../src/fs/safe-fs.js";

export interface MemoryFsOptions {
  readonly unreadable?: readonly string[];
  readonly tooLarge?: readonly string[];
  readonly outsideRoot?: readonly string[];
}

function normalise(relPath: string): string | undefined {
  if (relPath === "" || relPath.startsWith("/")) return undefined;
  const segments: string[] = [];
  for (const segment of relPath.split("/")) {
    if (segment === "" || segment === "..") return undefined;
    if (segment !== ".") segments.push(segment);
  }
  return segments.join("/");
}

export function memoryFs(
  files: Readonly<Record<string, string>>,
  options: MemoryFsOptions = {},
): RepoFs {
  const paths = Object.keys(files);
  const isDirectory = (dir: string): boolean =>
    dir === "" || paths.some((file) => file.startsWith(`${dir}/`));
  const flagged = (list: readonly string[] | undefined, path: string): boolean =>
    list?.includes(path) === true;

  const stat = (relPath: string): StatOutcome => {
    const path = normalise(relPath);
    if (path === undefined) return { kind: "invalid-path", reason: "dot-dot" };
    if (flagged(options.outsideRoot, path)) return { kind: "outside-root" };
    if (flagged(options.unreadable, path)) return { kind: "unreadable", code: "EACCES" };
    const text = files[path];
    if (text !== undefined) return { kind: "file", size: text.length };
    return isDirectory(path) ? { kind: "directory" } : { kind: "missing" };
  };

  const readText = (relPath: string): ReadTextOutcome => {
    const path = normalise(relPath);
    if (path === undefined) return { kind: "invalid-path", reason: "dot-dot" };
    if (flagged(options.outsideRoot, path)) return { kind: "outside-root" };
    if (flagged(options.unreadable, path)) return { kind: "unreadable", code: "EACCES" };
    if (flagged(options.tooLarge, path)) return { kind: "too-large", maxBytes: 1024 * 1024 };
    const text = files[path];
    if (text !== undefined) return { kind: "ok", text: text.replace(/\r\n?/g, "\n") };
    return isDirectory(path) ? { kind: "not-a-file" } : { kind: "missing" };
  };

  const listDir = (relPath: string): ListDirOutcome => {
    const dir = normalise(relPath);
    if (dir === undefined) return { kind: "invalid-path", reason: "dot-dot" };
    if (flagged(options.unreadable, dir)) return { kind: "unreadable", code: "EACCES" };
    if (files[dir] !== undefined) return { kind: "not-a-directory" };
    if (!isDirectory(dir)) return { kind: "missing" };
    const prefix = dir === "" ? "" : `${dir}/`;
    const entries = new Map<string, DirEntry>();
    for (const file of paths) {
      if (!file.startsWith(prefix)) continue;
      const [name = "", ...rest] = file.slice(prefix.length).split("/");
      entries.set(name, { name, kind: rest.length > 0 ? "directory" : "file" });
    }
    return {
      kind: "ok",
      entries: [...entries.values()].sort((left, right) =>
        left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
      ),
    };
  };

  const exists = (relPath: string): boolean => {
    const outcome = stat(relPath);
    return outcome.kind === "file" || outcome.kind === "directory";
  };

  return { readText, stat, exists, listDir };
}
