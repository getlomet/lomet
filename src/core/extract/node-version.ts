// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// node-version claims from prose and inline code: `Node 20`,
// `Node.js >= 18`, `node v22.3`, `Requires Node 20+`.

import type { NodeVersionClaim } from "../types.js";
import { claimBase, type Extractor } from "./shared.js";
import { hasMinimumWording, versionMatches } from "./versions.js";

// Not preceded by a word character or `@ / . -` (so `@types/node 20` is not a
// claim). Every quantifier is bounded; the only alternation is outside any
// repetition. `>` alone and `^`/`~` are not read: their meaning in prose is
// unclear, and a guess would be worse than no claim.
const NODE_VERSION =
  /(?<![\w@/.-])node(?:\.?js)?[ \t]{1,3}(?:(>=|=>|≥)[ \t]{0,3})?v?(\d{1,3})(?:\.[\dx]{1,4}){0,2}(\+)?(?!\w|\.\w)/gi;

// Node majors before 4 belong to the 0.x era; anything above 99 is not a version.
const MIN_MAJOR = 4;
const MAX_MAJOR = 99;

export const extractNodeVersions: Extractor<NodeVersionClaim> = (lines, file) => {
  const claims: NodeVersionClaim[] = [];
  for (const found of versionMatches(lines, NODE_VERSION, "unwrap")) {
    const major = Number(found.match[2]);
    if (major < MIN_MAJOR || major > MAX_MAJOR) continue;
    const isMinimum =
      found.match[1] !== undefined || found.match[3] !== undefined || hasMinimumWording(found);
    claims.push({
      kind: "node-version",
      ...claimBase(file, found.line, found.match[0]),
      major,
      comparator: isMinimum ? "min" : "exact",
    });
  }
  return claims;
};
