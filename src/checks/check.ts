// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Check interface (docs/architecture.md section 7) and helpers every check shares.
// Checks are pure: they see claims, the RepoReality snapshot and a context
// whose only disk access is the `pathExists` capability the caller supplies.

import type { Config } from "../config/schema.js";
import { ancestorDirs } from "../core/repo-path.js";
import { isTemplateFile } from "../core/template-file.js";
import { stripControlCharacters } from "../core/sanitize.js";
import type {
  CheckId,
  Claim,
  ClaimKind,
  ConfigurableCheckId,
  DirectoryReality,
  Evidence,
  InstructionFile,
  PathPresence,
  RepoReality,
  Result,
  UncheckedParams,
} from "../core/types.js";

/** A file or directory listed under a repo path, never a symlink. */
export interface ChildEntry {
  readonly name: string;
  readonly kind: "file" | "directory";
}

export interface CheckContext {
  /** Today as a `YYYY-MM-DD` calendar date, injected so runs are reproducible. */
  readonly today: string;
  readonly config: Config;
  readonly instructionFiles: readonly InstructionFile[];
  /** What is at a repo-relative POSIX path; implemented over safe-fs by the caller. */
  readonly pathExists: (relPath: string) => PathPresence;
  /**
   * Names of the directories directly inside a repo-relative directory
   * ("." for the root), sorted. Empty when it cannot be listed.
   */
  readonly listChildDirs: (relDir: string) => readonly string[];
  /**
   * Files and directories directly inside a repo-relative directory, sorted
   * by name. Empty when it cannot be listed or is over the listing cap.
   * Symlinks, .git and node_modules are omitted.
   */
  readonly listChildren: (relDir: string) => readonly ChildEntry[];
}

export interface Check {
  readonly id: ConfigurableCheckId;
  readonly claimKinds: readonly ClaimKind[];
  run(claims: readonly Claim[], reality: RepoReality, ctx: CheckContext): Result[];
}

export type ClaimOf<Kind extends ClaimKind> = Extract<Claim, { readonly kind: Kind }>;

/** The claims of one kind, typed. */
export function claimsOfKind<Kind extends ClaimKind>(
  claims: readonly Claim[],
  kind: Kind,
): ClaimOf<Kind>[] {
  return claims.filter((claim): claim is ClaimOf<Kind> => claim.kind === kind);
}

/**
 * The directories from `scopeDir` up to the root that the snapshot holds,
 * nearest first. Sources of truth are looked up in this order.
 */
export function directoryChain(reality: RepoReality, scopeDir: string): DirectoryReality[] {
  const byDir = new Map(reality.directories.map((entry) => [entry.dir, entry]));
  return ancestorDirs(scopeDir).flatMap((dir) => {
    const entry = byDir.get(dir);
    return entry === undefined ? [] : [entry];
  });
}

/** Paths of instruction files that describe another project (docs/architecture.md D18). */
export function templateFiles(ctx: CheckContext): ReadonlySet<string> {
  return new Set(ctx.instructionFiles.filter(isTemplateFile).map((file) => file.path));
}

/** The claim comes from a template, fixture or example instruction file. */
export function isTemplateClaim(claim: Claim, templates: ReadonlySet<string>): boolean {
  return templates.has(claim.location.file);
}

/** Repo-derived text that ends up in params or evidence. */
export function clean(text: string): string {
  return stripControlCharacters(text);
}

export function cleanEvidence(evidence: Evidence): Evidence {
  return {
    source: clean(evidence.source),
    ...(evidence.expected === undefined ? {} : { expected: clean(evidence.expected) }),
    ...(evidence.actual === undefined ? {} : { actual: clean(evidence.actual) }),
  };
}

function withEvidence(evidence: Evidence | undefined): { readonly evidence?: Evidence } {
  return evidence === undefined ? {} : { evidence: cleanEvidence(evidence) };
}

export function passResult(check: CheckId, claim: Claim, evidence?: Evidence): Result {
  return {
    check,
    status: "pass",
    location: claim.location,
    messageId: "fact.current",
    params: {},
    ...withEvidence(evidence),
  };
}

export function uncheckedResult(
  check: CheckId,
  claim: Pick<Claim, "location">,
  params: UncheckedParams,
  evidence?: Evidence,
): Result {
  return {
    check,
    status: "unchecked",
    location: claim.location,
    messageId: "fact.unchecked",
    params,
    ...withEvidence(evidence),
  };
}
