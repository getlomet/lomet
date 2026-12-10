// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The claim baseline: Okapi BM25 over the same in-memory
// markdown files as plain-files, with the same tokenizer and the same tie
// order. External claims compare Lomet against this baseline, not against
// plain-files, which has no IDF and is only a floor.
//
// score(D, Q) = sum over distinct query terms t in D of
//   idf(t) * tf * (k1 + 1) / (tf + k1 * (1 - b + b * |D| / avgdl))
// idf(t) = ln(1 + (N - n(t) + 0.5) / (n(t) + 0.5)), which is never negative.
// N, n(t) and avgdl come from the documents being ranked: one question's
// haystack sessions, or that haystack's turns. k1 and b come from the frozen
// config, so the values used are the values in the lock.

import type { Retrieval, Retriever } from "../retriever.js";
import type { Tokenizer } from "../tokenize.js";
import {
  buildQuestionCorpus,
  contextCharsOf,
  queryTerms,
  rankByScore,
  type CorpusDocument,
} from "./corpus.js";

export const BM25_NAME = "bm25";

export interface Bm25Params {
  readonly k1: number;
  readonly b: number;
}

/** The BM25 score of each document, in input order. */
export function bm25Scores(
  terms: ReadonlySet<string>,
  documents: readonly CorpusDocument[],
  params: Bm25Params,
): readonly number[] {
  const count = documents.length;
  if (count === 0) return [];
  const averageLength = documents.reduce((total, document) => total + document.length, 0) / count;
  const idf = new Map<string, number>();
  for (const term of terms) {
    const withTerm = documents.filter((document) => document.termCounts.has(term)).length;
    idf.set(term, Math.log(1 + (count - withTerm + 0.5) / (withTerm + 0.5)));
  }
  return documents.map((document) => {
    let score = 0;
    for (const term of terms) {
      const frequency = document.termCounts.get(term) ?? 0;
      // A document holding a term has at least one token, so averageLength > 0.
      if (frequency === 0) continue;
      const lengthNorm = 1 - params.b + (params.b * document.length) / averageLength;
      score +=
        ((idf.get(term) ?? 0) * frequency * (params.k1 + 1)) / (frequency + params.k1 * lengthNorm);
    }
    return score;
  });
}

/** Ranks documents by BM25 score; ties go to the newer document. */
export function rankByBm25(
  terms: ReadonlySet<string>,
  documents: readonly CorpusDocument[],
  params: Bm25Params,
): readonly string[] {
  return rankByScore(documents, bm25Scores(terms, documents, params));
}

export interface Bm25Options extends Bm25Params {
  readonly tokenizer: Tokenizer;
  /** How many top files make up the context handed to a reader. */
  readonly contextFiles: number;
}

export function createBm25Baseline(options: Bm25Options): Retriever {
  const params: Bm25Params = { k1: options.k1, b: options.b };
  return {
    name: BM25_NAME,
    retrieve(question): Retrieval {
      const terms = queryTerms(question, options.tokenizer);
      const corpus = buildQuestionCorpus(question, options.tokenizer);
      const sessionIds = rankByBm25(terms, corpus.sessions, params);
      return {
        sessionIds,
        turnIds: rankByBm25(terms, corpus.turns, params),
        contextChars: contextCharsOf(sessionIds, corpus, options.contextFiles),
      };
    },
  };
}
