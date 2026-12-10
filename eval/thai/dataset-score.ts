// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Systems and scoring for the Thai dataset (dataset.ts). Every system sees
// the same store: all facts, oldest first, and one question at a time. It
// returns fact ids, best first. Scoring:
//
// - hit: every required fact is in the top K (all-required-recall@K). An
//   item with two required facts needs both.
// - recall@K: the share of required facts in the top K (reported, not the
//   gate metric).
// - stale@K (superseded questions): a fact that a required fact replaced,
//   directly or through a chain, is in the top K. Lomet hides superseded
//   cards, so it should be 0 there; the baselines keep every note file.
// - absent questions are left out of the above. Their score is whether the
//   system returned nothing at all.

import type { Category, ThaiDataset, ThaiFact, ThaiQuestion } from "./dataset.js";
import { ABSENT, CATEGORIES } from "./dataset.js";

export interface FactRetriever {
  readonly name: string;
  /** Fact ids for one question, best first, each at most once. */
  retrieve(question: ThaiQuestion): readonly string[];
}

export interface QuestionResult {
  readonly id: string;
  readonly category: Category;
  readonly author: string;
  readonly hit: boolean;
  readonly recall: number;
  readonly stale: boolean;
  readonly returned: number;
  readonly top: readonly string[];
  readonly missing: readonly string[];
}

export interface Tally {
  readonly questions: number;
  readonly hits: number;
  readonly recallSum: number;
  readonly stale: number;
  /** Absent questions only: how many returned nothing. */
  readonly empty: number;
}

export interface SystemScore {
  readonly system: string;
  readonly k: number;
  /** Non-absent questions. */
  readonly scored: Tally;
  readonly absent: Tally;
  readonly byCategory: Readonly<Record<string, Tally>>;
  /** Non-absent questions per author. */
  readonly byAuthor: Readonly<Record<string, Tally>>;
  readonly questions: readonly QuestionResult[];
}

/** Every fact that `id` replaced, directly or through a chain. */
export function predecessors(dataset: ThaiDataset, id: string): readonly string[] {
  const byId = new Map<string, ThaiFact>(dataset.facts.map((fact) => [fact.id, fact]));
  const out: string[] = [];
  let next = byId.get(id)?.supersedes ?? null;
  while (next !== null && !out.includes(next)) {
    out.push(next);
    next = byId.get(next)?.supersedes ?? null;
  }
  return out;
}

const emptyTally = (): Tally => ({ questions: 0, hits: 0, recallSum: 0, stale: 0, empty: 0 });

function add(tally: Tally, result: QuestionResult): Tally {
  return {
    questions: tally.questions + 1,
    hits: tally.hits + (result.hit ? 1 : 0),
    recallSum: tally.recallSum + result.recall,
    stale: tally.stale + (result.stale ? 1 : 0),
    empty: tally.empty + (result.category === ABSENT && result.returned === 0 ? 1 : 0),
  };
}

export function scoreQuestion(
  dataset: ThaiDataset,
  question: ThaiQuestion,
  ranked: readonly string[],
  k: number,
): QuestionResult {
  const top = ranked.slice(0, k);
  const inTop = new Set(top);
  const missing = question.requiredFactIds.filter((id) => !inTop.has(id));
  const required = question.requiredFactIds.length;
  const old = new Set(question.requiredFactIds.flatMap((id) => predecessors(dataset, id)));
  return {
    id: question.id,
    category: question.category,
    author: question.author,
    hit: required > 0 && missing.length === 0,
    recall: required === 0 ? 0 : (required - missing.length) / required,
    stale: top.some((id) => old.has(id)),
    returned: ranked.length,
    top,
    missing,
  };
}

export function scoreSystem(dataset: ThaiDataset, system: FactRetriever, k: number): SystemScore {
  let scored = emptyTally();
  let absent = emptyTally();
  const byCategory: Record<string, Tally> = {};
  for (const category of CATEGORIES) byCategory[category] = emptyTally();
  const byAuthor: Record<string, Tally> = {};
  const questions: QuestionResult[] = [];
  for (const question of dataset.questions) {
    const result = scoreQuestion(dataset, question, system.retrieve(question), k);
    questions.push(result);
    if (question.category === ABSENT) absent = add(absent, result);
    else {
      scored = add(scored, result);
      byAuthor[question.author] = add(byAuthor[question.author] ?? emptyTally(), result);
    }
    byCategory[question.category] = add(byCategory[question.category] ?? emptyTally(), result);
  }
  const usedCategories = Object.fromEntries(
    Object.entries(byCategory).filter(([, tally]) => tally.questions > 0),
  );
  return {
    system: system.name,
    k,
    scored,
    absent,
    byCategory: usedCategories,
    byAuthor,
    questions,
  };
}

const pct = (part: number, whole: number): string =>
  whole === 0 ? "-" : `${((part * 100) / whole).toFixed(1)}%`;

/** A plain-text table: one row per category, one column per system (hits of questions). */
export function summaryTable(scores: readonly SystemScore[]): readonly string[] {
  const categories = CATEGORIES.filter((category) =>
    scores.some((score) => (score.byCategory[category]?.questions ?? 0) > 0),
  );
  const header = ["category", "n", ...scores.map((score) => score.system)];
  const rows: string[][] = [];
  for (const category of categories) {
    const n = scores[0]?.byCategory[category]?.questions ?? 0;
    rows.push([
      category,
      String(n),
      ...scores.map((score) => {
        const tally = score.byCategory[category] ?? emptyTally();
        return category === ABSENT
          ? `${String(tally.empty)}/${String(n)} empty`
          : `${String(tally.hits)}/${String(n)} ${pct(tally.hits, n)}`;
      }),
    ]);
  }
  const n = scores[0]?.scored.questions ?? 0;
  rows.push([
    "ALL (no absent)",
    String(n),
    ...scores.map(
      (score) => `${String(score.scored.hits)}/${String(n)} ${pct(score.scored.hits, n)}`,
    ),
  ]);
  const authors = [...new Set(scores.flatMap((score) => Object.keys(score.byAuthor)))].sort();
  for (const author of authors) {
    const count = scores[0]?.byAuthor[author]?.questions ?? 0;
    rows.push([
      `author ${author}`,
      String(count),
      ...scores.map((score) => {
        const hits = score.byAuthor[author]?.hits ?? 0;
        return `${String(hits)}/${String(count)} ${pct(hits, count)}`;
      }),
    ]);
  }
  rows.push([
    "recall@k (mean)",
    String(n),
    ...scores.map((score) => pct(score.scored.recallSum, n)),
  ]);
  const superseded = scores[0]?.byCategory.superseded?.questions ?? 0;
  if (superseded > 0) {
    rows.push([
      "stale in top-k",
      String(superseded),
      ...scores.map(
        (score) => `${String(score.byCategory.superseded?.stale ?? 0)}/${String(superseded)}`,
      ),
    ]);
  }
  const widths = header.map((_, column) =>
    Math.max(...[header, ...rows].map((row) => Array.from(row[column] ?? "").length)),
  );
  const line = (row: readonly string[]): string =>
    row
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join("  ")
      .trimEnd();
  return [line(header), ...rows.map(line)];
}
