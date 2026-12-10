// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// node-version (docs/architecture.md section 7). Sources: `.nvmrc`, `.node-version`,
// `package.json` `volta.node` (pins: the version to use) and `engines.node`
// (a requirement). They are read from the nearest directory, walking up from
// the instruction file, that has any of them.

import type {
  DirectoryReality,
  NodeVersionClaim,
  NodeVersionSpec,
  PlainUncheckedReason,
  RepoReality,
  Result,
} from "../core/types.js";
import {
  claimsOfKind,
  clean,
  directoryChain,
  passResult,
  uncheckedResult,
  type Check,
} from "./check.js";

type SourceRole = "pin" | "engines";

type NodeSource =
  | {
      readonly kind: "spec";
      readonly source: string;
      readonly role: SourceRole;
      readonly spec: NodeVersionSpec;
    }
  | { readonly kind: "invalid"; readonly source: string };

type RangeSource = Extract<NodeSource, { kind: "spec" }> & {
  readonly spec: Extract<NodeVersionSpec, { kind: "range" }>;
};

function sourcesIn(dir: DirectoryReality): NodeSource[] {
  const sources: NodeSource[] = [];
  for (const file of [dir.nvmrc, dir.nodeVersionFile]) {
    if (file.kind === "ok")
      sources.push({ kind: "spec", source: file.path, role: "pin", spec: file.value });
    else if (file.kind === "invalid") sources.push({ kind: "invalid", source: file.path });
  }
  const manifest = dir.packageJson;
  // A broken package.json may hide `engines`, so it counts as a source here.
  if (manifest.kind === "invalid") sources.push({ kind: "invalid", source: manifest.path });
  if (manifest.kind === "ok") {
    const { voltaNode, engineNode } = manifest.value;
    if (voltaNode !== undefined)
      sources.push({
        kind: "spec",
        source: `${manifest.path} volta.node`,
        role: "pin",
        spec: voltaNode,
      });
    if (engineNode !== undefined)
      sources.push({
        kind: "spec",
        source: `${manifest.path} engines.node`,
        role: "engines",
        spec: engineNode,
      });
  }
  return sources;
}

function nearestSources(reality: RepoReality, scopeDir: string): NodeSource[] {
  for (const dir of directoryChain(reality, scopeDir)) {
    const sources = sourcesIn(dir);
    if (sources.length > 0) return sources;
  }
  return [];
}

function isRange(source: NodeSource): source is RangeSource {
  return source.kind === "spec" && source.spec.kind === "range";
}

/** `20`, `>=18`, or `>=18 <=22`: range notation, not English. */
function formatRange(spec: RangeSource["spec"]): string {
  if (spec.maxMajor === spec.minMajor) return String(spec.minMajor);
  if (spec.maxMajor === "unbounded") return `>=${String(spec.minMajor)}`;
  return `>=${String(spec.minMajor)} <=${String(spec.maxMajor)}`;
}

function formatClaim(claim: NodeVersionClaim): string {
  return claim.comparator === "min" ? `>=${String(claim.major)}` : String(claim.major);
}

// "Node 18+" next to an .nvmrc of 20 is fine: the pin is one version that
// satisfies the claim. Next to `engines: >=20` it is wrong: 18 is not enough.
function contradicts(claim: NodeVersionClaim, source: RangeSource): boolean {
  const { minMajor, maxMajor } = source.spec;
  const aboveMax = maxMajor !== "unbounded" && claim.major > maxMajor;
  if (claim.comparator === "exact") return claim.major < minMajor || aboveMax;
  return aboveMax || (source.role === "engines" && claim.major < minMajor);
}

function pinnedMajor(source: RangeSource): number | undefined {
  return source.role === "pin" && source.spec.minMajor === source.spec.maxMajor
    ? source.spec.minMajor
    : undefined;
}

function sourceProblem(source: NodeSource): PlainUncheckedReason | undefined {
  if (source.kind === "invalid") return "node-source-invalid";
  if (source.spec.kind === "alias") return "node-source-alias";
  if (source.spec.kind === "unsupported") return "node-range-unsupported";
  return undefined;
}

/** The node-version verdict for one claim; the conflict check reuses it. */
export function judgeNodeVersion(claim: NodeVersionClaim, reality: RepoReality): Result {
  const check = "node-version";
  const sources = nearestSources(reality, claim.scopeDir);
  if (sources.length === 0) return uncheckedResult(check, claim, { reason: "no-node-source" });
  const ranges = sources.filter(isRange);

  const pins = new Set(ranges.map(pinnedMajor).filter((major) => major !== undefined));
  if (pins.size > 1) return uncheckedResult(check, claim, { reason: "node-sources-disagree" });

  const offender = ranges.find((source) => contradicts(claim, source));
  if (offender !== undefined) {
    const actual = formatRange(offender.spec);
    const claimed = formatClaim(claim);
    return {
      check,
      status: "wrong",
      location: claim.location,
      messageId: "node-version.mismatch",
      params: { claimed, source: clean(offender.source), actual },
      evidence: { source: clean(offender.source), expected: actual, actual: claimed },
    };
  }

  // A pin that is an alias or unreadable could still say anything.
  for (const source of sources) {
    const problem = sourceProblem(source);
    if (problem !== undefined)
      return uncheckedResult(check, claim, { reason: problem }, { source: source.source });
  }

  const [first] = ranges;
  return passResult(
    check,
    claim,
    first === undefined ? undefined : { source: first.source, expected: formatRange(first.spec) },
  );
}

export const nodeVersionCheck: Check = {
  id: "node-version",
  claimKinds: ["node-version"],
  run(claims, reality) {
    return claimsOfKind(claims, "node-version").map((claim) => judgeNodeVersion(claim, reality));
  },
};
