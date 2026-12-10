// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Finds instruction files under the root (docs/architecture.md section 5, D1, D2).
// Breadth first over sorted directory listings, so the result and the point
// where a cap stops the walk are deterministic.

import * as path from "node:path";
import type { RepoFs } from "../fs/safe-fs.js";
import { matchGlobOrParent } from "./glob.js";
import { baseName, compareCodeUnits, joinRepoPath, parentDir } from "./repo-path.js";
import type { InstructionFile, InstructionFileOrigin } from "./types.js";

export interface DiscoverOptions {
  /** Extra instruction files from `lomet.yaml` `include`. */
  readonly include: readonly string[];
  /** Paths or simple globs from `lomet.yaml` `ignore`. */
  readonly ignore: readonly string[];
  /** File or directory arguments; empty means the whole root. */
  readonly paths: readonly string[];
}

export interface DiscoveryLimits {
  readonly maxDepth: number;
  readonly maxFiles: number;
  readonly maxEntries: number;
}

export const DISCOVERY_LIMITS: DiscoveryLimits = {
  maxDepth: 8,
  maxFiles: 200,
  maxEntries: 50_000,
};

export type SkipReason =
  "outside-root" | "broken-link" | "missing" | "not-a-file" | "unreadable" | "invalid-path";

export interface Skipped {
  readonly path: string;
  readonly reason: SkipReason;
  /**
   * Who named the entry: an instruction file found while walking
   * ("discovered"), a config include, a CLI argument (also the root or a
   * directory argument the walk could not list), or a directory below them
   * the walk could not list ("walk").
   */
  readonly origin: InstructionFileOrigin | "walk";
}

export interface Alias {
  /** The symlink. */
  readonly path: string;
  /** The instruction file it resolves to, which is checked instead. */
  readonly target: string;
}

export interface Discovery {
  /** Sorted by path in code unit order. */
  readonly files: readonly InstructionFile[];
  readonly aliases: readonly Alias[];
  /** A cap stopped the walk early. */
  readonly truncated: boolean;
  readonly skipped: readonly Skipped[];
}

/** Directory names never walked into, at any depth. */
export const SKIPPED_DIRECTORIES: readonly string[] = [
  ".git",
  "node_modules",
  "vendor",
  "dist",
  "build",
  "out",
  "coverage",
  "target",
  ".next",
  ".turbo",
  ".venv",
];

const ANY_DEPTH_NAMES = ["AGENTS.md", "CLAUDE.md", "GEMINI.md"];
const ROOT_FILES = [".cursorrules", ".windsurfrules", ".github/copilot-instructions.md"];

/** True for a repo-relative path that names a known instruction file. */
export function isInstructionPath(repoPath: string): boolean {
  if (ANY_DEPTH_NAMES.includes(baseName(repoPath))) return true;
  if (ROOT_FILES.includes(repoPath)) return true;
  if (repoPath.startsWith(".cursor/rules/")) {
    return repoPath.endsWith(".mdc") || repoPath.endsWith(".md");
  }
  return (
    repoPath.startsWith(".github/instructions/") &&
    repoPath.endsWith(".instructions.md") &&
    baseName(repoPath) !== ".instructions.md"
  );
}

/**
 * The root is the nearest ancestor of `startDir` (inclusive) that has a `.git`
 * entry; without one, `startDir` itself (docs/architecture.md D2). Pure: the caller
 * supplies the disk probe.
 */
export function findRoot(startDir: string, hasGitEntry: (dir: string) => boolean): string {
  let current = startDir;
  for (;;) {
    if (hasGitEntry(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) return startDir;
    current = parent;
  }
}

interface LinkCandidate {
  readonly path: string;
  readonly target: string;
  readonly origin: InstructionFileOrigin;
}

const ORIGIN_RANK: Readonly<Record<InstructionFileOrigin, number>> = {
  discovered: 0,
  include: 1,
  argument: 2,
};

function depthOf(repoPath: string): number {
  return repoPath === "." ? 0 : repoPath.split("/").length;
}

function isUnder(repoPath: string, dir: string): boolean {
  return dir === "." || repoPath === dir || repoPath.startsWith(`${dir}/`);
}

export function discover(
  repoFs: RepoFs,
  options: DiscoverOptions,
  limits: DiscoveryLimits = DISCOVERY_LIMITS,
): Discovery {
  const files = new Map<string, InstructionFile>();
  const links: LinkCandidate[] = [];
  const skipped: Skipped[] = [];
  // Mutated inside the helpers below; an object keeps the flow analysis honest.
  const state = { truncated: false, stopped: false, entriesVisited: 0 };
  const stop = (): void => {
    state.truncated = true;
    state.stopped = true;
  };
  // A call, so flow analysis does not assume the flag kept its last checked value.
  const isStopped = (): boolean => state.stopped;

  const isIgnored = (repoPath: string): boolean =>
    options.ignore.some((pattern) => matchGlobOrParent(pattern, repoPath));

  const addFile = (filePath: string, origin: InstructionFileOrigin): void => {
    const known = files.get(filePath);
    if (known !== undefined) {
      // A file the user named keeps that origin even when the walk found it
      // first: it decides argument errors and template handling (D18).
      if (ORIGIN_RANK[origin] > ORIGIN_RANK[known.origin])
        files.set(filePath, { ...known, origin });
      return;
    }
    if (files.size >= limits.maxFiles) {
      stop();
      return;
    }
    files.set(filePath, { path: filePath, scopeDir: parentDir(filePath), origin });
  };

  // Adds one file the user or the config named directly.
  const addNamed = (
    namedPath: string,
    origin: InstructionFileOrigin,
    onDirectory: (dir: string) => void,
  ): void => {
    const skip = (skippedPath: string, reason: SkipReason): void => {
      skipped.push({ path: skippedPath, reason, origin });
    };
    const outcome = repoFs.stat(namedPath);
    switch (outcome.kind) {
      case "file":
        addFile(namedPath, origin);
        return;
      case "directory":
        onDirectory(namedPath);
        return;
      case "symlink": {
        const target = outcome.target;
        if (target.kind === "outside-root") skip(namedPath, "outside-root");
        else if (target.kind === "broken") skip(namedPath, "broken-link");
        else if (target.targetKind === "file")
          links.push({ path: namedPath, target: target.path, origin });
        else if (target.targetKind === "directory") onDirectory(target.path);
        else skip(namedPath, "not-a-file");
        return;
      }
      case "other":
        skip(namedPath, "not-a-file");
        return;
      case "missing":
      case "outside-root":
      case "invalid-path":
      case "unreadable":
        skip(namedPath, outcome.kind);
        return;
    }
  };

  const walk = (startDir: string): void => {
    const queue = [startDir];
    for (let next = queue.shift(); next !== undefined && !state.stopped; next = queue.shift()) {
      const listing = repoFs.listDir(next);
      if (listing.kind !== "ok") {
        // The root, or a directory the user named, is a problem the user
        // asked for directly: exit 2 (architecture section 11). A folder
        // below it is skipped.
        const origin = next === startDir ? "argument" : "walk";
        if (listing.kind !== "not-a-directory")
          skipped.push({ path: next, reason: listing.kind, origin });
        continue;
      }
      for (const entry of listing.entries) {
        state.entriesVisited++;
        if (state.entriesVisited > limits.maxEntries) {
          stop();
          return;
        }
        const childPath = joinRepoPath(next, entry.name);
        if (isIgnored(childPath)) continue;
        if (entry.kind === "directory") {
          if (SKIPPED_DIRECTORIES.includes(entry.name)) continue;
          if (depthOf(childPath) > limits.maxDepth) state.truncated = true;
          else queue.push(childPath);
        } else if (isInstructionPath(childPath)) {
          // Symlinked directories are never followed, so the walk cannot loop.
          if (entry.kind === "file") addFile(childPath, "discovered");
          else if (entry.kind === "symlink") addNamed(childPath, "discovered", () => undefined);
        }
        if (isStopped()) return;
      }
    }
  };

  const walkRoots: string[] = [];
  if (options.paths.length === 0) {
    walkRoots.push(".");
    walk(".");
  } else {
    for (const argument of options.paths) {
      if (state.stopped) break;
      addNamed(argument, "argument", (dir) => {
        walkRoots.push(dir);
        walk(dir);
      });
    }
  }

  // Config includes belong to the part of the repo being checked.
  for (const includePath of options.include) {
    if (state.stopped) break;
    if (!walkRoots.some((dir) => isUnder(includePath, dir))) continue;
    addNamed(includePath, "include", (dir) => {
      skipped.push({ path: dir, reason: "not-a-file", origin: "include" });
    });
  }

  const aliases: Alias[] = [];
  const linkOwners = new Map<string, string>();
  for (const link of links) {
    if (files.has(link.path)) continue;
    const owner = files.has(link.target) ? link.target : linkOwners.get(link.target);
    if (owner !== undefined) {
      aliases.push({ path: link.path, target: owner });
    } else if (!state.stopped) {
      addFile(link.path, link.origin);
      if (files.has(link.path)) linkOwners.set(link.target, link.path);
    }
  }

  return {
    files: [...files.values()].sort((left, right) => compareCodeUnits(left.path, right.path)),
    aliases: aliases.sort((left, right) => compareCodeUnits(left.path, right.path)),
    truncated: state.truncated,
    skipped: skipped.sort((left, right) => compareCodeUnits(left.path, right.path)),
  };
}
