// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The floor baseline: what a user gets by keeping
// one markdown file per session and searching it by keyword. A file scores
// one point per distinct query term it contains, case-folded, with the
// injected tokenizer. No IDF and no stopwords, so it is only a floor; external
// claims compare against the BM25 baseline (eval/baseline/bm25.ts) instead.
// Ties go to the newer file. The files are rendered in memory only.

import type { Retrieval, Retriever } from "../retriever.js";
import type { Tokenizer } from "../tokenize.js";
import {
  buildQuestionCorpus,
  contextCharsOf,
  queryTerms,
  rankByScore,
  type CorpusDocument,
} from "./corpus.js";

export const PLAIN_FILES_NAME = "plain-files";

/** Ranks documents by distinct query terms matched; ties go to the newer document. */
export function rankByDistinctTerms(
  terms: ReadonlySet<string>,
  documents: readonly CorpusDocument[],
): readonly string[] {
  const scores = documents.map((document) => {
    let count = 0;
    for (const term of terms) {
      if (document.termCounts.has(term)) count++;
    }
    return count;
  });
  return rankByScore(documents, scores);
}

export interface PlainFilesOptions {
  readonly tokenizer: Tokenizer;
  /** How many top files make up the context handed to a reader. */
  readonly contextFiles: number;
}

export function createPlainFilesBaseline(options: PlainFilesOptions): Retriever {
  return {
    name: PLAIN_FILES_NAME,
    retrieve(question): Retrieval {
      const terms = queryTerms(question, options.tokenizer);
      const corpus = buildQuestionCorpus(question, options.tokenizer);
      const sessionIds = rankByDistinctTerms(terms, corpus.sessions);
      return {
        sessionIds,
        turnIds: rankByDistinctTerms(terms, corpus.turns),
        contextChars: contextCharsOf(sessionIds, corpus, options.contextFiles),
      };
    },
  };
}
