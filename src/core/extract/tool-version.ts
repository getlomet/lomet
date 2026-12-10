// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// tool-version claims from prose only (code spans blanked): `Python 3.12`,
// `TypeScript 5.4`, `pnpm 9`. Used by the conflict check only.

import type { ToolVersionClaim } from "../types.js";
import { claimBase, type Extractor } from "./shared.js";
import { versionMatches } from "./versions.js";

/** Tools whose version is read. Node and Go have their own claim kinds. */
export const VERSIONED_TOOLS: readonly string[] = [
  "python",
  "typescript",
  "pnpm",
  "npm",
  "yarn",
  "bun",
  "deno",
  "java",
  "rust",
  "ruby",
  "php",
  "terraform",
];

// Built from the constant list above, never from input.
const TOOL_VERSION = new RegExp(
  `(?<![\\w@/.-])(${VERSIONED_TOOLS.join("|")})[ \\t]{1,3}v?(\\d{1,3})(?:\\.\\d{1,4}){0,2}(?!\\w|\\.\\w)`,
  "gi",
);

export const extractToolVersions: Extractor<ToolVersionClaim> = (lines, file) => {
  const claims: ToolVersionClaim[] = [];
  for (const found of versionMatches(lines, TOOL_VERSION, "mask")) {
    const tool = found.match[1]?.toLowerCase();
    if (tool === undefined) continue;
    claims.push({
      kind: "tool-version",
      ...claimBase(file, found.line, found.match[0]),
      tool,
      major: Number(found.match[2]),
    });
  }
  return claims;
};
