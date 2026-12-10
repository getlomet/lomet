// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Static reading of a Makefile: explicit rule targets, plus the signs that
// targets may come from elsewhere (includes, pattern rules, computed names).
// A forward scan per line, no regex.

import type { MakefileFacts } from "../core/types.js";

/** Joins backslash continuations so a rule split over lines reads as one. */
function logicalLines(text: string): string[] {
  const lines: string[] = [];
  let pending = "";
  for (const physical of text.split("\n")) {
    if (physical.endsWith("\\")) {
      pending += `${physical.slice(0, -1)} `;
    } else {
      lines.push(pending + physical);
      pending = "";
    }
  }
  if (pending !== "") lines.push(pending);
  return lines;
}

function stripComment(line: string): string {
  for (let index = 0; index < line.length; index++) {
    if (line[index] === "#" && line[index - 1] !== "\\") return line.slice(0, index);
  }
  return line;
}

const INCLUDE_WORDS = ["include", "-include", "sinclude"];

/** Index of the rule colon, or -1 when the line is not a rule (assignments included). */
function ruleColon(line: string): number {
  for (let index = 0; index < line.length; index++) {
    const character = line[index];
    if (character === "=") return -1;
    if (character === ":") {
      if (line[index + 1] === "=") return -1;
      if (line[index + 1] === ":" && line[index + 2] === "=") return -1;
      return index;
    }
  }
  return -1;
}

// `.PHONY`, `.DEFAULT_GOAL` and friends are directives, not targets.
function isSpecialTarget(target: string): boolean {
  if (!target.startsWith(".") || target.length < 2) return false;
  for (let index = 1; index < target.length; index++) {
    const code = target.charCodeAt(index);
    if (!((code >= 0x41 && code <= 0x5a) || code === 0x5f)) return false;
  }
  return true;
}

export function parseMakefile(text: string): MakefileFacts {
  const targets = new Set<string>();
  let hasInclude = false;
  let hasPatternRules = false;
  let hasComputedTargets = false;
  let inDefine = false;

  for (const rawLine of logicalLines(text)) {
    // Recipe lines start with a tab.
    if (rawLine.startsWith("\t")) continue;
    const line = stripComment(rawLine);
    const words = line.trim().split(/[ \t]+/);
    const word = words[0] ?? "";
    if (inDefine) {
      if (word === "endef") inDefine = false;
      continue;
    }
    const directive = word === "override" || word === "export" ? words[1] : word;
    if (directive === "define") {
      inDefine = true;
      continue;
    }
    if (INCLUDE_WORDS.includes(word)) {
      hasInclude = true;
      continue;
    }
    const colon = ruleColon(line);
    if (colon === -1) continue;
    for (const target of line.slice(0, colon).split(/[ \t]/)) {
      if (target === "" || isSpecialTarget(target)) continue;
      if (target.includes("%")) hasPatternRules = true;
      else if (target.includes("$")) hasComputedTargets = true;
      else targets.add(target);
    }
  }
  return {
    targets: [...targets].sort(),
    hasInclude,
    hasPatternRules,
    hasComputedTargets,
  };
}
