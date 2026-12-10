// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The three systems the Thai dataset scores (dataset-score.ts).
//
// Lomet: one fresh in-memory store per question, so one question's recall
// (which records card uses) cannot change the next one's ranking. Facts are
// written oldest first with their own time as the clock, through the real
// write path: `remember` for a new fact, `correct` for a fact that
// supersedes another, so the old card leaves the AI-visible view the way a
// user correction does. Every fact is typed by the user (`user_typed`, kind
// `fact`), so the trust gate makes it current, as in the Gate 1 adapter. The
// question goes through the real `recall`, which reads only the AI-visible
// view, at the newest fact's time plus one minute, with Gate 1's budget and
// card limit. Nothing reads the tables directly.
//
// Baselines: one plain note file per fact (its text only), tokenized with
// Lomet's own search words. A note file knows nothing about corrections, so
// superseded facts stay in it, as they would in a notes folder. Only files
// with a score above 0 are returned, so an absent question can come back
// empty. Ties go to the newer file.

import { createUlidFactory } from "../../src/core/ulid.js";
import { recall } from "../../src/memory/recall.js";
import { correct, remember, type WriteContext } from "../../src/memory/remember.js";
import { ME_ONLY } from "../../src/memory/visible.js";
import { syncSearchIndex } from "../../src/search/fts.js";
import type { SearchSegmenter } from "../../src/search/segment.js";
import { openDatabase, type Database, type Sqlite } from "../../src/store/db.js";
import { bm25Scores } from "../baseline/bm25.js";
import { countTerms, type CorpusDocument } from "../baseline/corpus.js";
import { BM25_B, BM25_K1 } from "../config.js";
import { cutQuery, EVAL_CLIENT, type LometFrozenConfig } from "../lomet/adapter.js";
import type { Tokenizer } from "../tokenize.js";
import type { ThaiDataset, ThaiQuestion } from "./dataset.js";
import type { FactRetriever } from "./dataset-score.js";

const MINUTE_MS = 60_000;

export interface LometDatasetOptions {
  readonly sqlite: Sqlite;
  readonly segmenter: SearchSegmenter;
  readonly config: LometFrozenConfig;
}

/** What happened to the write path while one store was built. */
export interface IngestNotes {
  /** Facts whose `correct` found no current card (Lomet's dedupe had already replaced it). */
  readonly correctFellBack: string[];
}

function ingestAndRecall(
  database: Database,
  dataset: ThaiDataset,
  question: ThaiQuestion,
  options: LometDatasetOptions,
  notes: IngestNotes,
): readonly string[] {
  let clockMs = 0;
  const newId = createUlidFactory({
    nowMs: () => clockMs,
    randomBytes: (length) => new Uint8Array(length),
  });
  const context: WriteContext = {
    database,
    nowMs: () => clockMs,
    newId,
    segmenter: options.segmenter,
  };
  const synced = syncSearchIndex(database, options.segmenter);
  if (synced.kind === "error") {
    throw new Error(`thai dataset: search index sync failed: ${JSON.stringify(synced.error)}`);
  }
  const cardOf = new Map<string, string>();
  const factOf = new Map<string, string>();
  const source = {
    origin: options.config.cardOrigin,
    actor: "user",
    quote: null,
    sourceRef: null,
  } as const;
  // The eval store has no projects: every card is a Me card.
  const me = { projectId: null } as const;
  for (const fact of dataset.facts) {
    clockMs = fact.createdMs;
    const target = fact.supersedes === null ? undefined : cardOf.get(fact.supersedes);
    let written =
      target === undefined
        ? remember(context, { ...source, ...me, text: fact.text, kind: options.config.cardKind })
        : correct(context, { ...source, layer: ME_ONLY, factId: target, text: fact.text });
    if (written.kind === "error" && written.error.kind === "not-found") {
      notes.correctFellBack.push(fact.id);
      written = remember(context, {
        ...source,
        ...me,
        text: fact.text,
        kind: options.config.cardKind,
      });
    }
    if (written.kind === "error") {
      throw new Error(`thai dataset: writing ${fact.id} failed: ${JSON.stringify(written.error)}`);
    }
    cardOf.set(fact.id, written.value.factId);
    factOf.set(written.value.factId, fact.id);
  }
  clockMs = Math.max(0, ...dataset.facts.map((fact) => fact.createdMs)) + MINUTE_MS;
  const recalled = recall(context, {
    query: cutQuery(question.query, options.config.queryMaxChars),
    client: EVAL_CLIENT,
    channel: "mcp",
    layer: ME_ONLY,
    budgetTokens: options.config.budgetTokens,
    maxCards: options.config.maxCards,
  });
  if (recalled.kind === "error") {
    if (recalled.error.kind === "invalid-query") return [];
    throw new Error(`thai dataset: recall failed: ${JSON.stringify(recalled.error)}`);
  }
  const ids: string[] = [];
  for (const { fact } of recalled.value.facts) {
    const id = factOf.get(fact.id);
    if (id === undefined) throw new Error("thai dataset: recall returned an unknown card");
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

export function createLometFactRetriever(
  dataset: ThaiDataset,
  options: LometDatasetOptions,
  notes: IngestNotes = { correctFellBack: [] },
): FactRetriever {
  return {
    name: "lomet",
    retrieve(question) {
      const opened = openDatabase(options.sqlite, { kind: "memory" });
      if (opened.kind === "error") {
        throw new Error(`thai dataset: could not open a store: ${JSON.stringify(opened.error)}`);
      }
      try {
        return ingestAndRecall(opened.value, dataset, question, options, notes);
      } finally {
        opened.value.close();
      }
    },
  };
}

interface NoteFiles {
  readonly documents: readonly CorpusDocument[];
}

function noteFiles(dataset: ThaiDataset, tokenizer: Tokenizer): NoteFiles {
  return {
    documents: dataset.facts.map((fact, order) => {
      const tokens = tokenizer.tokenize(fact.text);
      return {
        id: fact.id,
        termCounts: countTerms(tokens),
        length: tokens.length,
        dateKey: String(fact.createdMs).padStart(16, "0"),
        order,
      };
    }),
  };
}

// Highest first, ties to the newer file; files scoring 0 are not returned.
function ranked(
  documents: readonly CorpusDocument[],
  scores: readonly number[],
): readonly string[] {
  return documents
    .map((document, index) => ({ document, score: scores[index] ?? 0 }))
    .filter(({ score }) => score > 0)
    .sort(
      (left, right) =>
        right.score - left.score ||
        (left.document.dateKey === right.document.dateKey
          ? right.document.order - left.document.order
          : left.document.dateKey > right.document.dateKey
            ? -1
            : 1),
    )
    .map(({ document }) => document.id);
}

export function createPlainFilesFactRetriever(
  dataset: ThaiDataset,
  tokenizer: Tokenizer,
): FactRetriever {
  const files = noteFiles(dataset, tokenizer);
  return {
    name: "plain-files",
    retrieve(question) {
      const terms = new Set(tokenizer.tokenize(question.query));
      const scores = files.documents.map((document) => {
        let count = 0;
        for (const term of terms) if (document.termCounts.has(term)) count++;
        return count;
      });
      return ranked(files.documents, scores);
    },
  };
}

export function createBm25FactRetriever(dataset: ThaiDataset, tokenizer: Tokenizer): FactRetriever {
  const files = noteFiles(dataset, tokenizer);
  return {
    name: "bm25",
    retrieve(question) {
      const terms = new Set(tokenizer.tokenize(question.query));
      return ranked(
        files.documents,
        bm25Scores(terms, files.documents, { k1: BM25_K1, b: BM25_B }),
      );
    },
  };
}
