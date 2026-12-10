// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// path (docs/architecture.md sections 6, 7 and D18). A path resolves against the
// instruction file's directory first, then the root, and passes if either
// exists. A code span that does not start with `./` or `../` may also leave
// out a leading prefix (a source root, a parent module, an ancestor package),
// so it passes when it exists under any ancestor directory of the file, or
// under that ancestor's `src/` or `lib/`. The disk is reached only through
// `ctx.pathExists`. A missing path that a .gitignore on the way from its
// resolution base up to the root covers is unchecked: generated outputs such
// as `dist/` are often absent in a fresh clone and present after a build.

import { SHORT_PACKAGE_ROOTS } from "../core/extract/path.js";
import { ancestorDirs, joinRepoPath, parentDir, resolveRepoPath } from "../core/repo-path.js";
import type { PathClaim, PathPresence, RepoReality, Result } from "../core/types.js";
import { compileGitignores, type GitignoreFile, type GitignoreMatcher } from "../repo/gitignore.js";
import {
  claimsOfKind,
  clean,
  isTemplateClaim,
  passResult,
  templateFiles,
  uncheckedResult,
  type Check,
  type ChildEntry,
} from "./check.js";

/** A repo path the claim may name and the directory it was resolved from. */
interface Candidate {
  readonly path: string;
  readonly base: string;
}

/** Ancestors probed for a prefix-omitting path; deeper trees are not walked. */
export const MAX_ANCESTOR_PROBES = 20;
/** Directories visited when looking for a unique path suffix (D19). */
export const MAX_SUFFIX_LISTINGS = 4096;
/** How deep a unique-suffix walk may go below a scope directory. */
export const MAX_SUFFIX_DEPTH = 16;
const SOURCE_ROOTS = ["", "src", "lib"];

/** Repo paths the claim may name, in strict lookup order, without duplicates. */
function strictCandidates(claim: PathClaim): Candidate[] | undefined {
  const bases = claim.scopeDir === "." ? ["."] : [claim.scopeDir, "."];
  if (!isExplicitlyRelative(claim.path)) bases.push(...claim.extraScopeDirs);
  const inside: Candidate[] = [];
  for (const base of bases) {
    const resolved = resolveRepoPath(base, claim.path);
    if (resolved.kind === "inside" && !inside.some((entry) => entry.path === resolved.path))
      inside.push({ path: resolved.path, base });
  }
  return inside.length === 0 ? undefined : inside;
}

function isExplicitlyRelative(path: string): boolean {
  return path.startsWith("./") || path.startsWith("../");
}

/**
 * Where a code span path that left out a leading prefix may live: every
 * ancestor of the file's directory, nearest first, each as `<a>/<path>`,
 * `<a>/src/<path>` and `<a>/lib/<path>`. At most MAX_ANCESTOR_PROBES
 * ancestors, so at most three probes each.
 */
function fallbackCandidates(claim: PathClaim, known: readonly string[]): string[] {
  if (claim.via !== "code" || isExplicitlyRelative(claim.path)) return [];
  const found: string[] = [];
  for (const ancestor of ancestorDirs(claim.scopeDir).slice(0, MAX_ANCESTOR_PROBES)) {
    for (const sourceRoot of SOURCE_ROOTS) {
      const base = sourceRoot === "" ? ancestor : joinRepoPath(ancestor, sourceRoot);
      const resolved = resolveRepoPath(base, claim.path);
      if (resolved.kind !== "inside") continue;
      if (known.includes(resolved.path) || found.includes(resolved.path)) continue;
      found.push(resolved.path);
    }
  }
  return found;
}

/**
 * Where a prefix-omitting path may live one level down: `<d>/<child>/<path>`
 * and `<d>/<child>/src/<path>` for every child directory of the instruction
 * file's directory (D19). Not for paths written with `./` or `../`.
 */
function childCandidates(
  claim: PathClaim,
  listChildDirs: (relDir: string) => readonly string[],
): string[] {
  if (claim.via !== "code" || isExplicitlyRelative(claim.path)) return [];
  const found: string[] = [];
  for (const parent of [claim.scopeDir, ...claim.extraScopeDirs]) {
    for (const child of listChildDirs(parent)) {
      const childDir = joinRepoPath(parent, child);
      for (const sourceRoot of ["", "src"]) {
        const base = sourceRoot === "" ? childDir : joinRepoPath(childDir, sourceRoot);
        const resolved = resolveRepoPath(base, claim.path);
        if (resolved.kind !== "inside") continue;
        if (!found.includes(resolved.path)) found.push(resolved.path);
      }
    }
  }
  return found;
}

const PLACEHOLDER_WORDS = new Set(["foo", "bar", "baz", "qux"]);

/**
 * A segment that stands for a name the reader fills in: a date template
 * (`YYYY-MM-DD`), a `Your...` name (`YourService`), or `foo`, `bar`, `baz`.
 */
function isPlaceholderSegment(segment: string): boolean {
  if (segment.includes("YYYY")) return true;
  if (/^Your[A-Z]/.test(segment)) return true;
  const dot = segment.indexOf(".");
  return PLACEHOLDER_WORDS.has(dot === -1 ? segment : segment.slice(0, dot));
}

function isPlaceholderPath(path: string): boolean {
  return path.split("/").some(isPlaceholderSegment);
}

function isPresent(presence: PathPresence): boolean {
  return presence === "file" || presence === "directory";
}

function isShortPackagePath(path: string): boolean {
  const first = path.split("/")[0] ?? "";
  return SHORT_PACKAGE_ROOTS.includes(first);
}

function packageNameMatches(name: string, hint: string): boolean {
  if (name === hint) return true;
  return !hint.includes("/") && name.endsWith(`/${hint}`);
}

function packageHintDirectories(
  hint: string,
  claim: PathClaim,
  reality: RepoReality,
  pathExists: (relPath: string) => PathPresence,
): string[] {
  const found: string[] = [];
  const known = new Set(reality.directories.map((entry) => entry.dir));
  const add = (dir: string): void => {
    if (found.includes(dir)) return;
    if (dir === "." || known.has(dir) || isPresent(pathExists(dir))) found.push(dir);
  };
  const addHintPath = (path: string): void => {
    let current: string | undefined = path;
    while (current !== undefined && current !== "." && current !== "") {
      add(current);
      const slash = current.lastIndexOf("/");
      current = slash === -1 ? undefined : current.slice(0, slash);
    }
  };
  addHintPath(hint);
  const scoped = resolveRepoPath(claim.scopeDir, hint);
  if (scoped.kind === "inside") addHintPath(scoped.path);
  const matches: string[] = [];
  for (const entry of reality.directories) {
    if (entry.dir === hint || entry.dir.endsWith(`/${hint}`)) add(entry.dir);
    if (entry.packageJson.kind === "ok") {
      const name = entry.packageJson.value.name;
      if (name !== undefined && packageNameMatches(name, hint)) matches.push(entry.dir);
    }
  }
  for (const dir of matches) add(dir);
  return found;
}

function hintPath(claim: PathClaim, dir: string): string | undefined {
  const resolved = resolveRepoPath(dir, claim.path);
  return resolved.kind === "inside" ? resolved.path : undefined;
}

/** One non-ignored child found while listing a scope, and which listing found it. */
interface SuffixEntry {
  readonly path: string;
  readonly kind: "file" | "directory";
  readonly listing: number;
}

/** A DFS of one scope, stopped at the same caps as a unique-suffix walk. */
interface SuffixIndex {
  /**
   * Entries by last path segment, each with its place in the walk, so a
   * claim looks only at entries that can match it.
   */
  readonly byName: ReadonlyMap<string, readonly { entry: SuffixEntry; position: number }[]>;
  /** The highest listing number among the entries up to each place in the walk. */
  readonly highestListing: readonly number[];
  readonly listings: number;
  readonly truncated: boolean;
}

/** How many entries, from the start of the walk, come before the first listing over `budget`. */
function entriesWithin(index: SuffixIndex, budget: number): number {
  let low = 0;
  let high = index.highestListing.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((index.highestListing[middle] ?? 0) > budget) high = middle;
    else low = middle + 1;
  }
  return low;
}

type SuffixCache = Map<string, SuffixIndex>;

/**
 * Walk one scope once per run. Later claims reuse the visit order, so a
 * monorepo with many missing paths does not re-test the same gitignore
 * rules on the same tree.
 */
function suffixIndex(
  scope: string,
  listChildren: (relDir: string) => readonly ChildEntry[],
  matcher: GitignoreMatcher,
  cache: SuffixCache,
): SuffixIndex {
  const cached = cache.get(scope);
  if (cached !== undefined) return cached;

  const entries: SuffixEntry[] = [];
  let listings = 0;
  let truncated = false;

  const visit = (dir: string, depth: number): boolean => {
    if (depth > MAX_SUFFIX_DEPTH || listings >= MAX_SUFFIX_LISTINGS) {
      truncated = true;
      return false;
    }
    listings += 1;
    const listing = listings;
    for (const child of listChildren(dir)) {
      const path = joinRepoPath(dir, child.name);
      if (matcher.isIgnored(path, { isDirectory: child.kind === "directory" })) continue;
      entries.push({ path, kind: child.kind, listing });
      if (child.kind === "directory" && !visit(path, depth + 1)) return false;
    }
    return true;
  };

  visit(scope, 0);
  const byName = new Map<string, { entry: SuffixEntry; position: number }[]>();
  const highestListing: number[] = [];
  entries.forEach((entry, position) => {
    const name = entry.path.slice(entry.path.lastIndexOf("/") + 1);
    const named = byName.get(name) ?? [];
    named.push({ entry, position });
    byName.set(name, named);
    highestListing.push(Math.max(entry.listing, highestListing.at(-1) ?? 0));
  });
  const index: SuffixIndex = { byName, highestListing, listings, truncated };
  cache.set(scope, index);
  return index;
}

/**
 * A confirming lookup only: the written path (which must contain `/`) is the
 * unique suffix of one file or directory under a non-root scope. The repo
 * root is never searched. A truncated walk, or more than one match, is no
 * pass.
 */
function uniqueSuffixMatch(
  claim: PathClaim,
  listChildren: (relDir: string) => readonly ChildEntry[],
  matcher: GitignoreMatcher,
  cache: SuffixCache,
  scopes: readonly string[],
): string | undefined {
  if (claim.via !== "code" || isExplicitlyRelative(claim.path) || !claim.path.includes("/"))
    return undefined;
  const suffix = claim.path;
  const needle = `/${suffix}`;
  const name = suffix.slice(suffix.lastIndexOf("/") + 1);
  const matches: string[] = [];
  let used = 0;

  for (const scope of scopes) {
    const index = suffixIndex(scope, listChildren, matcher, cache);
    const budget = MAX_SUFFIX_LISTINGS - used;
    // The walk is read in order up to its first entry from a listing over
    // the budget; only entries with the claim's last segment can match.
    const reachable = entriesWithin(index, budget);
    for (const { entry, position } of index.byName.get(name) ?? []) {
      if (position >= reachable) break;
      const kindOk = !claim.trailingSlash || entry.kind === "directory";
      if (
        kindOk &&
        (entry.path === suffix || entry.path.endsWith(needle)) &&
        !matches.includes(entry.path)
      )
        matches.push(entry.path);
      if (matches.length > 1) return undefined;
    }
    const consumed = index.listings < budget ? index.listings : budget;
    used += consumed;
    if (consumed < index.listings || (consumed === index.listings && index.truncated))
      return undefined;
  }
  return matches.length === 1 ? matches[0] : undefined;
}

function uniqueSuffixScopes(
  claim: PathClaim,
  reality: RepoReality,
  pathExists: (relPath: string) => PathPresence,
): string[] {
  const dirs: string[] = [];
  const add = (dir: string): void => {
    if (dir === "." || dir === "" || dirs.includes(dir)) return;
    dirs.push(dir);
  };
  add(claim.scopeDir);
  for (const dir of claim.extraScopeDirs) add(dir);
  for (const hint of claim.packageHints) {
    for (const dir of packageHintDirectories(hint, claim, reality, pathExists)) add(dir);
  }
  return dirs;
}

/**
 * Directories of "Generated from" files that exist: tried as extra scopes,
 * after the file's own directory, the root, and any `globs:` prefixes.
 */
function generatedScopeDirs(
  claim: PathClaim,
  pathExists: (relPath: string) => PathPresence,
): string[] {
  const dirs: string[] = [];
  const addFile = (path: string): void => {
    if (!isPresent(pathExists(path))) return;
    const dir = parentDir(path);
    if (!dirs.includes(dir)) dirs.push(dir);
  };
  for (const raw of claim.generatedFrom) {
    if (!raw.startsWith("./") && !raw.startsWith("../")) addFile(raw);
    const scoped = resolveRepoPath(claim.scopeDir, raw);
    if (scoped.kind === "inside") addFile(scoped.path);
  }
  return dirs;
}

function withGeneratedScopes(
  claim: PathClaim,
  pathExists: (relPath: string) => PathPresence,
): PathClaim {
  const extra = generatedScopeDirs(claim, pathExists).filter(
    (dir) => !claim.extraScopeDirs.includes(dir),
  );
  return extra.length === 0
    ? claim
    : { ...claim, extraScopeDirs: [...claim.extraScopeDirs, ...extra] };
}

function judgePath(
  claim: PathClaim,
  chainMatcher: (base: string) => GitignoreMatcher,
  pathExists: (relPath: string) => PathPresence,
  listChildDirs: (relDir: string) => readonly string[],
  listChildren: (relDir: string) => readonly ChildEntry[],
  reality: RepoReality,
  matcher: GitignoreMatcher,
  suffixCache: SuffixCache,
): Result {
  const check = "path";
  claim = withGeneratedScopes(claim, pathExists);
  const candidates = strictCandidates(claim);
  if (candidates === undefined)
    return uncheckedResult(check, claim, { reason: "path-outside-root" });

  const probes = candidates.map((candidate) => ({
    candidate,
    presence: pathExists(candidate.path),
  }));
  const found = probes.find((probe) => isPresent(probe.presence));
  if (found !== undefined) return passResult(check, claim, { source: found.candidate.path });
  const fallback = fallbackCandidates(
    claim,
    candidates.map((candidate) => candidate.path),
  ).find((path) => isPresent(pathExists(path)));
  if (fallback !== undefined) return passResult(check, claim, { source: fallback });
  const child = childCandidates(claim, listChildDirs).find((path) => isPresent(pathExists(path)));
  if (child !== undefined) return passResult(check, claim, { source: child });

  if (claim.via === "code" && isShortPackagePath(claim.path) && claim.packageHints.length > 0) {
    const hinted = claim.packageHints
      .flatMap((hint) => packageHintDirectories(hint, claim, reality, pathExists))
      .map((dir) => hintPath(claim, dir))
      .find((path) => path !== undefined && isPresent(pathExists(path)));
    if (hinted !== undefined) return passResult(check, claim, { source: hinted });
  }

  const unique = uniqueSuffixMatch(
    claim,
    listChildren,
    matcher,
    suffixCache,
    uniqueSuffixScopes(claim, reality, pathExists),
  );
  if (unique !== undefined) return passResult(check, claim, { source: unique });

  // Only the strict lookup decides between wrong and unchecked; a fallback
  // probe can confirm a path, never excuse one.
  const has = (presence: PathPresence): boolean =>
    probes.some((probe) => probe.presence === presence);
  if (has("outside-root")) return uncheckedResult(check, claim, { reason: "path-outside-root" });
  if (has("unreadable")) return uncheckedResult(check, claim, { reason: "path-unreadable" });
  for (const candidate of candidates) {
    const ignoredBy = chainMatcher(candidate.base).ignoringFile(candidate.path, {
      isDirectory: claim.trailingSlash,
    });
    if (ignoredBy !== undefined)
      return uncheckedResult(check, claim, { reason: "gitignored-path" }, { source: ignoredBy });
  }

  if (isPlaceholderPath(claim.path))
    return uncheckedResult(check, claim, { reason: "placeholder" });
  if (claim.branchContext) return uncheckedResult(check, claim, { reason: "branch-name" });
  if (claim.negatedMention) return uncheckedResult(check, claim, { reason: "negation" });
  if (claim.optionalContext) return uncheckedResult(check, claim, { reason: "optional-path" });

  const [primary] = candidates;
  return {
    check,
    status: "wrong",
    location: claim.location,
    messageId: "path.missing",
    params: { path: clean(claim.path) },
    evidence: { source: clean(primary?.path ?? claim.path), actual: clean(claim.path) },
  };
}

/**
 * A catch-all line (`*`, `/*`, `**`) makes the file a whitelist: everything is
 * ignored except the few paths it re-includes (a tracked `.cursor/` folder).
 * That says what to track, not that a missing path is a generated output, so
 * such a file is no evidence for the gitignored-path step.
 */
function isWhitelistGitignore(lines: readonly string[]): boolean {
  return lines.some((line) => ["*", "/*", "**", "/**"].includes(line.trim()));
}

function gitignoreFiles(reality: RepoReality): GitignoreFile[] {
  return reality.directories.flatMap((entry) =>
    entry.gitignore.kind === "ok" && !isWhitelistGitignore(entry.gitignore.value)
      ? [{ dir: entry.dir, lines: entry.gitignore.value }]
      : [],
  );
}

export const pathCheck: Check = {
  id: "path",
  claimKinds: ["path"],
  run(claims, reality, ctx) {
    const gitignores = gitignoreFiles(reality);
    const matcher = compileGitignores(gitignores);
    const suffixCache: SuffixCache = new Map();
    // The .gitignore files from a resolution base up to the root, compiled
    // once per base rather than once per missing path.
    const chainMatchers = new Map<string, GitignoreMatcher>();
    const chainMatcher = (base: string): GitignoreMatcher => {
      const known = chainMatchers.get(base);
      if (known !== undefined) return known;
      const chain = ancestorDirs(base);
      const compiled = compileGitignores(gitignores.filter((file) => chain.includes(file.dir)));
      chainMatchers.set(base, compiled);
      return compiled;
    };
    const templates = templateFiles(ctx);
    return claimsOfKind(claims, "path").map((claim) => {
      const result = isTemplateClaim(claim, templates)
        ? uncheckedResult("path", claim, { reason: "template-file" })
        : judgePath(
            claim,
            chainMatcher,
            ctx.pathExists,
            ctx.listChildDirs,
            ctx.listChildren,
            reality,
            matcher,
            suffixCache,
          );
      return { ...result, claimKey: claim.text };
    });
  },
};
