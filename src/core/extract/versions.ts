// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Shared scanning for version claims: run a linear regex over a prose view of
// each line and drop matches inside negated sentences ("Node 16 is no longer
// supported").

import type { MarkdownLine } from "../markdown.js";
import { isNegatedAt, matchesOf, proseView, sentencesOf, type CodeSpanView } from "./shared.js";

export interface VersionMatch {
  readonly line: number;
  readonly match: RegExpExecArray;
  /** The prose view the match came from, for looking around it. */
  readonly view: string;
}

export function versionMatches(
  lines: readonly MarkdownLine[],
  pattern: RegExp,
  codeSpans: CodeSpanView,
): VersionMatch[] {
  const found: VersionMatch[] = [];
  for (const line of lines) {
    if (line.kind !== "prose") continue;
    const view = proseView(line, codeSpans);
    const matches = matchesOf(pattern, view);
    if (matches.length === 0) continue;
    const sentences = sentencesOf(view);
    for (const match of matches) {
      if (!isNegatedAt(sentences, match.index)) found.push({ line: line.number, match, view });
    }
  }
  return found;
}

// Phrases after a version that make it a minimum: "Node 20 or later".
const MINIMUM_SUFFIXES = [
  " or later",
  " or newer",
  " or higher",
  " or above",
  " or greater",
  " and above",
  " and up",
  " and later",
  " and newer",
];
// Phrases before the tool name: "at least Node 18".
const MINIMUM_PREFIXES = ["at least ", "minimum ", "min. "];
const LOOK_AROUND = 16;

/** True when the words around a match say the version is a minimum. */
export function hasMinimumWording(versionMatch: VersionMatch): boolean {
  const { match, view } = versionMatch;
  const end = match.index + match[0].length;
  const after = view.slice(end, end + LOOK_AROUND).toLowerCase();
  const before = view.slice(Math.max(0, match.index - LOOK_AROUND), match.index).toLowerCase();
  return (
    MINIMUM_SUFFIXES.some((suffix) => after.startsWith(suffix)) ||
    MINIMUM_PREFIXES.some((prefix) => before.endsWith(prefix))
  );
}
