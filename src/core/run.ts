// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet check` without the CLI: discovered files in, Report out (docs/architecture.md
// section 2). The only side effects go through the RepoFs it is given.
// A file the user named on the command line that cannot be read is a tool
// error (exit 2); one found by the walk or a config include is an unchecked
// result, so one bad file does not stop the run (docs/architecture.md section 11).

import { runChecks } from "../checks/index.js";
import { instructionFileResult, type FileProblem } from "../checks/instruction-file.js";
import type { Config } from "../config/schema.js";
import { probePath, type ReadTextOutcome, type RepoFs } from "../fs/safe-fs.js";
import { readReality } from "../repo/reality.js";
import type { Discovery, SkipReason } from "./discover.js";
import { extractClaims } from "./extract/index.js";
import { parseLines } from "./markdown.js";
import { buildReport } from "./report.js";
import type { Claim, PathPresence, Report, Result } from "./types.js";

export interface RunInput {
  readonly config: Config;
  readonly discovery: Discovery;
  readonly repoFs: RepoFs;
  /** `YYYY-MM-DD`, validated by the caller. */
  readonly today: string;
  readonly strict: boolean;
}

export type RunOutcome =
  | { readonly kind: "ok"; readonly report: Report }
  /** A path argument that could not be checked: exit 2 at the CLI. */
  | { readonly kind: "argument-error"; readonly path: string; readonly problem: FileProblem };

function skipProblem(reason: SkipReason): FileProblem {
  switch (reason) {
    case "outside-root":
      return "file-outside-root";
    case "missing":
    case "broken-link":
      return "file-missing";
    case "not-a-file":
    case "unreadable":
    case "invalid-path":
      return "file-unreadable";
  }
}

function readProblem(outcome: Exclude<ReadTextOutcome, { kind: "ok" }>): FileProblem {
  switch (outcome.kind) {
    case "too-large":
      return "file-too-large";
    case "missing":
      return "file-missing";
    case "outside-root":
      return "file-outside-root";
    case "not-a-file":
    case "invalid-path":
    case "unreadable":
      return "file-unreadable";
  }
}

/** Directories never searched for a path that leaves out a prefix. */
const SKIPPED_CHILD_DIRS = new Set([".git", "node_modules"]);
/** A directory with more child directories than this is not searched. */
export const MAX_CHILD_DIRS = 256;

interface ListedChild {
  readonly name: string;
  readonly kind: "file" | "directory";
}

/**
 * Probes each repo path once per run. A file that names the same path many
 * times, or many paths with the same candidates, would otherwise stat it
 * again for every claim.
 */
function memoisedProbe(repoFs: RepoFs): (relPath: string) => PathPresence {
  const probed = new Map<string, PathPresence>();
  return (relPath) => {
    const known = probed.get(relPath);
    if (known !== undefined) return known;
    const presence = probePath(repoFs, relPath);
    probed.set(relPath, presence);
    return presence;
  };
}

/** Lists entries of a directory once per run, shared by child-dir and suffix walks. */
function childListers(repoFs: RepoFs): {
  readonly listChildDirs: (relDir: string) => readonly string[];
  readonly listChildren: (relDir: string) => readonly ListedChild[];
} {
  const listings = new Map<string, readonly ListedChild[] | undefined>();
  const load = (relDir: string): readonly ListedChild[] | undefined => {
    if (listings.has(relDir)) return listings.get(relDir);
    const listing = repoFs.listDir(relDir);
    const entries =
      listing.kind === "ok"
        ? listing.entries.flatMap((entry) =>
            entry.kind === "file" ||
            (entry.kind === "directory" && !SKIPPED_CHILD_DIRS.has(entry.name))
              ? [{ name: entry.name, kind: entry.kind }]
              : [],
          )
        : undefined;
    listings.set(relDir, entries);
    return entries;
  };
  const listChildDirs = (relDir: string): readonly string[] => {
    const entries = load(relDir);
    if (entries === undefined) return [];
    const names = entries.filter((entry) => entry.kind === "directory").map((entry) => entry.name);
    return names.length > MAX_CHILD_DIRS ? [] : names;
  };
  const listChildren = (relDir: string): readonly ListedChild[] => {
    const entries = load(relDir);
    if (entries === undefined || entries.length > MAX_CHILD_DIRS) return [];
    return entries;
  };
  return { listChildDirs, listChildren };
}

export function runCheck(input: RunInput): RunOutcome {
  const { config, discovery, repoFs } = input;
  const results: Result[] = [];

  for (const skipped of discovery.skipped) {
    // A directory the walk could not list holds no known instruction file.
    if (skipped.origin === "walk") continue;
    const problem = skipProblem(skipped.reason);
    if (skipped.origin === "argument")
      return { kind: "argument-error", path: skipped.path, problem };
    results.push(instructionFileResult(skipped.path, problem));
  }

  const claims: Claim[] = [];
  for (const file of discovery.files) {
    const read = repoFs.readText(file.path);
    if (read.kind !== "ok") {
      const problem = readProblem(read);
      if (file.origin === "argument") return { kind: "argument-error", path: file.path, problem };
      results.push(instructionFileResult(file.path, problem));
      continue;
    }
    // One push per claim: spreading a 1 MiB file's claims into push passes
    // more arguments than the stack holds (RangeError).
    for (const claim of extractClaims(parseLines(read.text), file)) claims.push(claim);
  }

  const reality = readReality(
    repoFs,
    discovery.files.map((file) => file.scopeDir),
  );
  const checked = runChecks(claims, reality, {
    today: input.today,
    config,
    instructionFiles: discovery.files,
    pathExists: memoisedProbe(repoFs),
    ...childListers(repoFs),
  });
  for (const result of checked) results.push(result);

  const report = buildReport(results, {
    files: discovery.files.map((file) => file.path),
    aliases: discovery.aliases.map((alias) => ({ path: alias.path, aliasOf: alias.target })),
    truncated: discovery.truncated,
    strict: input.strict,
  });
  return { kind: "ok", report };
}
