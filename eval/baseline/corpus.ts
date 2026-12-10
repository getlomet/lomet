// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// What both Gate 1 baselines search: one markdown file per session, rendered
// in memory, plus each turn's text for the turn-level metrics. Sharing it
// keeps plain-files and BM25 on the exact same files, tokens and tie order,
// so the only difference between them is the scoring.
//
// Session ids are kept out of the file text on purpose: LongMemEval names
// evidence sessions "answer_...", so a query word "answer" would leak the
// label into the ranking.

import { turnId, type LmeQuestion, type LmeSession } from "../longmemeval/load.js";
import type { Tokenizer } from "../tokenize.js";

/** The markdown file a baseline keeps for one session. */
export function sessionMarkdown(session: LmeSession): string {
  const lines = [`# ${session.date}`, ""];
  for (const turn of session.turns) {
    lines.push(`**${turn.role}:** ${turn.content}`, "");
  }
  return lines.join("\n");
}

// "2023/05/20 (Sat) 02:21", the LongMemEval date format. Anchored, linear.
const LME_DATE = /^(\d{4})\/(\d{2})\/(\d{2}) \([A-Za-z]{3}\) (\d{2}):(\d{2})$/;

/** A sortable key for a LongMemEval date; an unknown format sorts oldest. */
export function dateSortKey(date: string): string {
  const match = LME_DATE.exec(date);
  if (match === null) return "";
  return match.slice(1).join("");
}

export interface CorpusDocument {
  readonly id: string;
  /** How often each case-folded token occurs in the document. */
  readonly termCounts: ReadonlyMap<string, number>;
  /** Number of tokens, duplicates included. */
  readonly length: number;
  /** Higher is newer. Compared as [dateKey, order]. */
  readonly dateKey: string;
  readonly order: number;
}

export interface QuestionCorpus {
  readonly sessions: readonly CorpusDocument[];
  readonly turns: readonly CorpusDocument[];
  /** Characters of each session's markdown file, by session id. */
  readonly markdownChars: ReadonlyMap<string, number>;
}

export function countTerms(tokens: readonly string[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
}

/** Distinct case-folded query terms, in first-seen order. */
export function queryTerms(question: LmeQuestion, tokenizer: Tokenizer): ReadonlySet<string> {
  return new Set(tokenizer.tokenize(question.question));
}

function corpusDocument(
  id: string,
  tokens: readonly string[],
  dateKey: string,
  order: number,
): CorpusDocument {
  return { id, termCounts: countTerms(tokens), length: tokens.length, dateKey, order };
}

/** Builds the session files and turns of one question's haystack. */
export function buildQuestionCorpus(question: LmeQuestion, tokenizer: Tokenizer): QuestionCorpus {
  const markdownChars = new Map<string, number>();
  const sessions = question.sessions.map((session, index) => {
    const markdown = sessionMarkdown(session);
    markdownChars.set(session.id, markdown.length);
    return corpusDocument(
      session.id,
      tokenizer.tokenize(markdown),
      dateSortKey(session.date),
      index,
    );
  });
  // Within one date, later sessions and later turns count as newer.
  const turns: CorpusDocument[] = [];
  for (const session of question.sessions) {
    const dateKey = dateSortKey(session.date);
    session.turns.forEach((turn, turnIndex) => {
      turns.push(
        corpusDocument(
          turnId(session.id, turnIndex),
          tokenizer.tokenize(turn.content),
          dateKey,
          turns.length,
        ),
      );
    });
  }
  return { sessions, turns, markdownChars };
}

function compareNewerFirst(left: CorpusDocument, right: CorpusDocument): number {
  if (left.dateKey !== right.dateKey) return left.dateKey > right.dateKey ? -1 : 1;
  return right.order - left.order;
}

/** Ranks documents by score, highest first; ties go to the newer document. */
export function rankByScore(
  documents: readonly CorpusDocument[],
  scores: readonly number[],
): readonly string[] {
  return documents
    .map((document, index) => ({ document, score: scores[index] ?? 0 }))
    .sort(
      (left, right) => right.score - left.score || compareNewerFirst(left.document, right.document),
    )
    .map(({ document }) => document.id);
}

/** Characters of the top `contextFiles` session files, handed to a reader. */
export function contextCharsOf(
  rankedSessionIds: readonly string[],
  corpus: QuestionCorpus,
  contextFiles: number,
): number {
  return rankedSessionIds
    .slice(0, contextFiles)
    .reduce((total, id) => total + (corpus.markdownChars.get(id) ?? 0), 0);
}
