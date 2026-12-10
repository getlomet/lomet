// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Runs every extractor over one file and applies `ignore` and `ignore-file`
// annotations (docs/architecture.md section 6).

import { readAnnotations } from "../annotations.js";
import type { MarkdownLine } from "../markdown.js";
import type { Claim, ClaimKind } from "../types.js";
import { extractExpiry } from "./expiry.js";
import { extractGoVersions } from "./go-version.js";
import { extractMakeTargets } from "./make-target.js";
import { extractNodeVersions } from "./node-version.js";
import { extractPackageManagers } from "./package-manager.js";
import { extractPaths } from "./path.js";
import { extractScripts } from "./script.js";
import type { Extractor, SourceRef } from "./shared.js";
import { extractToolVersions } from "./tool-version.js";

export type { SourceRef } from "./shared.js";

const EXTRACTORS: readonly Extractor<Claim>[] = [
  extractNodeVersions,
  extractGoVersions,
  extractToolVersions,
  extractPackageManagers,
  extractScripts,
  extractMakeTargets,
  extractPaths,
  extractExpiry,
];

const KIND_ORDER: readonly ClaimKind[] = [
  "node-version",
  "go-version",
  "tool-version",
  "package-manager",
  "script",
  "make-target",
  "path",
  "expiry",
];

/** Claims of one instruction file, sorted by line, then kind. */
export function extractClaims(lines: readonly MarkdownLine[], file: SourceRef): Claim[] {
  const annotations = readAnnotations(lines);
  if (annotations.ignoreFile) return [];
  return EXTRACTORS.flatMap((extract) => extract(lines, file))
    .filter((claim) => !annotations.ignoredLines.has(claim.location.line))
    .sort(
      (left, right) =>
        left.location.line - right.location.line ||
        KIND_ORDER.indexOf(left.kind) - KIND_ORDER.indexOf(right.kind),
    );
}
