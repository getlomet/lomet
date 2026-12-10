// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// go-version claims from prose and inline code: `Go 1.26`, `go 1.25.13`.

import type { GoVersionClaim } from "../types.js";
import { claimBase, type Extractor } from "./shared.js";
import { hasMinimumWording, versionMatches } from "./versions.js";

// `go`, `golang` or `go1.26`; the version must start with "1." so "go 2 km"
// is not a claim. Bounded quantifiers only.
const GO_VERSION =
  /(?<![\w@/.-])go(?:lang)?[ \t]{0,3}v?(1\.\d{1,3})(?:\.\d{1,4})?(\+)?(?!\w|\.\w)/gi;

export const extractGoVersions: Extractor<GoVersionClaim> = (lines, file) => {
  const claims: GoVersionClaim[] = [];
  for (const found of versionMatches(lines, GO_VERSION, "unwrap")) {
    const version = found.match[1];
    // The claim has no comparator, and the go check compares major.minor
    // exactly, so "Go 1.22+" would be a false alarm against go 1.26.
    if (version === undefined || found.match[2] !== undefined || hasMinimumWording(found)) {
      continue;
    }
    claims.push({ kind: "go-version", ...claimBase(file, found.line, found.match[0]), version });
  }
  return claims;
};
