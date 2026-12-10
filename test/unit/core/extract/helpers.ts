// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { parseLines, type MarkdownLine } from "../../../../src/core/markdown.js";
import type { Extractor, SourceRef } from "../../../../src/core/extract/shared.js";
import { timeBudgetMs } from "../../../support/time-budget.js";

export const ROOT_FILE: SourceRef = { path: "AGENTS.md", scopeDir: "." };

export function run<ClaimType>(extract: Extractor<ClaimType>, markdown: string): ClaimType[] {
  return extract(parseLines(markdown), ROOT_FILE);
}

/** A bash fence around the given lines. */
export function bash(...lines: string[]): string {
  return ["```bash", ...lines, "```"].join("\n");
}

/** A prose line longer than the markdown cap, built by hand to reach the regexes directly. */
export function longProseLine(text: string): MarkdownLine {
  return { number: 1, text, kind: "prose", inlineCode: [], links: [], htmlComments: [] };
}

export function longCodeLine(text: string): MarkdownLine {
  return { number: 2, text, kind: "code", fenceInfo: "bash" };
}

export const ADVERSARIAL_LENGTH = 100_000;

function fill(unit: string): string {
  return unit.repeat(Math.ceil(ADVERSARIAL_LENGTH / unit.length)).slice(0, ADVERSARIAL_LENGTH);
}

/** Inputs that make backtracking regexes blow up: long runs of near-matches. */
export const ADVERSARIAL_INPUTS: readonly string[] = [
  fill("a"),
  fill(" "),
  fill("node "),
  fill("node v"),
  `node ${fill("9")}`,
  fill("Node.js >= "),
  fill("node 2"),
  fill("node 20."),
  fill("go 1."),
  fill("golang "),
  fill("go1.2"),
  fill("python "),
  fill("typescript 5."),
  fill("use "),
  fill("using npm"),
  fill("use pnpm. "),
  fill("npm run "),
  fill("pnpm && "),
  fill("make "),
  fill("a/"),
  fill("/"),
  `a${fill("/")}b/`,
  fill("`"),
  fill("[a](b/"),
  fill("<!-- "),
  fill("\\"),
  fill('"'),
  fill("not "),
  // Directory scope hints (scope-hints.ts).
  fill("from "),
  fill("in the "),
  fill("from a b c d e "),
  fill("within package "),
  fill("in the root directory "),
  fill("# from the "),
  fill(" #"),
  // List markers, headings, digits, variables and ttl words (anchored regexes).
  fill(" \t"),
  fill("#"),
  fill("1"),
  `${fill(" ")}- a`,
  fill("A1"),
  fill("ttl=1"),
];

export const TIME_LIMIT_MS = timeBudgetMs(250);

const RUNS = 3;

/**
 * Milliseconds one extractor needs for one long line, as prose and as code.
 * Best of three: a garbage collection pause can land in any single run, but
 * super-linear work is slow on every run, so the minimum still catches it.
 */
export function timeExtractor<ClaimType>(extract: Extractor<ClaimType>, text: string): number {
  const lines = [longProseLine(text), longCodeLine(text)];
  let best = Infinity;
  for (let run = 0; run < RUNS; run++) {
    const started = performance.now();
    extract(lines, ROOT_FILE);
    best = Math.min(best, performance.now() - started);
  }
  return best;
}
