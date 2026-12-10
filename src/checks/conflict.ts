// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// conflict (docs/architecture.md section 7). Two instruction files that state different
// values for the same subject (Node major, Go minor, package manager, tool
// major) are reported only when the repo cannot settle the question itself:
// a claim the subject's own check can pass or fail never takes part, so one
// stale line is never reported twice. Each involved line gets one result
// whose `related` points at up to MAX_RELATED lines in the other files.

import { compareCodeUnits } from "../core/repo-path.js";
import type {
  Claim,
  ConflictSubject,
  Location,
  NodeVersionClaim,
  RepoReality,
  Result,
  ToolVersionClaim,
} from "../core/types.js";
import { clean, directoryChain, type Check } from "./check.js";
import { judgeGoVersion } from "./go-version.js";
import { judgeNodeVersion } from "./node-version.js";
import { judgePackageManager } from "./package-manager.js";

// With no cap, two files of N disagreeing lines would give N * N related
// locations, and JSON output prints them all.
const MAX_RELATED = 20;

interface Statement {
  readonly claim: Claim;
  readonly subject: ConflictSubject;
  /** The value as stated: "20", ">=18", "1.26", "pnpm". */
  readonly value: string;
}

/** True when `packageManager` pins this tool's major, so the repo decides. */
function repoPinsTool(claim: ToolVersionClaim, reality: RepoReality): boolean {
  return directoryChain(reality, claim.scopeDir).some((dir) => {
    const manifest = dir.packageJson;
    if (manifest.kind !== "ok") return false;
    const field = manifest.value.packageManager;
    return field?.kind === "ok" && field.manager === claim.tool && field.major !== undefined;
  });
}

/** What a claim states, or `undefined` when the repo decides the subject. */
function statementOf(claim: Claim, reality: RepoReality): Statement | undefined {
  switch (claim.kind) {
    case "node-version":
      if (judgeNodeVersion(claim, reality).status !== "unchecked") return undefined;
      return {
        claim,
        subject: "node",
        value: claim.comparator === "min" ? `>=${String(claim.major)}` : String(claim.major),
      };
    case "go-version":
      if (judgeGoVersion(claim, reality).status !== "unchecked") return undefined;
      return { claim, subject: "go", value: claim.version };
    case "package-manager":
      if (judgePackageManager(claim, reality).status !== "unchecked") return undefined;
      return { claim, subject: "package-manager", value: claim.manager };
    case "tool-version":
      if (repoPinsTool(claim, reality)) return undefined;
      return { claim, subject: claim.tool, value: String(claim.major) };
    default:
      return undefined;
  }
}

// "Node 20" and "Node 18+" agree: 20 satisfies a minimum of 18.
function nodeClaimsAgree(left: NodeVersionClaim, right: NodeVersionClaim): boolean {
  if (left.comparator === right.comparator) return left.major === right.major;
  const exact = left.comparator === "exact" ? left : right;
  const minimum = left.comparator === "exact" ? right : left;
  return exact.major >= minimum.major;
}

function agree(left: Statement, right: Statement): boolean {
  if (left.claim.kind === "node-version" && right.claim.kind === "node-version")
    return nodeClaimsAgree(left.claim, right.claim);
  return left.value === right.value;
}

function compareLocations(left: Location, right: Location): number {
  return compareCodeUnits(left.file, right.file) || left.line - right.line;
}

function relatedLocations(statements: readonly Statement[]): Location[] {
  const seen = new Map<string, Location>();
  for (const { claim } of statements)
    seen.set(`${claim.location.file}\n${String(claim.location.line)}`, claim.location);
  return [...seen.values()].sort(compareLocations).slice(0, MAX_RELATED);
}

export const conflictCheck: Check = {
  id: "conflict",
  claimKinds: ["node-version", "go-version", "package-manager", "tool-version"],
  run(claims, reality) {
    const bySubject = new Map<ConflictSubject, Statement[]>();
    for (const claim of claims) {
      const statement = statementOf(claim, reality);
      if (statement === undefined) continue;
      const group = bySubject.get(statement.subject) ?? [];
      group.push(statement);
      bySubject.set(statement.subject, group);
    }

    const results: Result[] = [];
    for (const group of bySubject.values()) {
      const sorted = [...group].sort((left, right) =>
        compareLocations(left.claim.location, right.claim.location),
      );
      // Whether two statements agree depends only on their kinds and values,
      // so every such statement in the same file has the same others.
      // Working them out once keeps a file of many same-subject lines linear.
      const othersByKey = new Map<string, { others: Statement[]; related: Location[] }>();
      for (const statement of group) {
        const file = statement.claim.location.file;
        const key = `${file}\n${statement.claim.kind}\n${statement.value}`;
        let known = othersByKey.get(key);
        if (known === undefined) {
          const others = sorted.filter(
            (other) => other.claim.location.file !== file && !agree(statement, other),
          );
          known = { others, related: relatedLocations(others) };
          othersByKey.set(key, known);
        }
        const { others, related } = known;
        const [first] = others;
        if (first === undefined) continue;
        results.push({
          check: "conflict",
          status: "wrong",
          location: statement.claim.location,
          messageId: "conflict.differs",
          params: {
            subject: statement.subject,
            claimed: statement.value,
            other: first.value,
            otherFile: clean(first.claim.location.file),
            otherLine: first.claim.location.line,
          },
          evidence: {
            source: clean(first.claim.location.file),
            expected: first.value,
            actual: statement.value,
          },
          related,
        });
      }
    }
    return results;
  },
};
