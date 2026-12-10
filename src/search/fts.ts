// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The two FTS5 indexes of every card (docs/memory-design.md A10).
//
// - Words (facts_fts_words): the card's search words (segment.ts) joined by
//   spaces, so a Thai sentence is indexed word by word.
// - Recall (facts_fts_trigram): the folded card text. A query is turned into
//   the character trigrams of its words and any of them may match, so a
//   word the segmenter split differently, or Thai on a Node without Thai
//   segmentation, is still found.
// - Words under three characters cannot be found by trigrams. For Thai ones
//   a bounded substring check runs over the newest AI-visible cards.
//
// Both indexes hold every card. Searches keep only rows whose card is in the
// AI-visible view (AI_VISIBLE_VIEW, owned by visible.ts) and in the session's
// layer (Me, or Me and one project), so a hidden card or another project's
// card never takes a place in a ranked list. The BM25 statistics (card count,
// average length, how many cards hold a term) are counted over those cards
// too, so a hidden card does not move the order either. Turning ids into
// cards is visible.ts's job, not this module's.
//
// The words index depends on the segmenter, so meta records which one built
// it (and the ICU version). syncSearchIndex rebuilds both indexes when that
// changes. Every process that opens the store must call it after opening;
// until it runs, the words index may hold
// unsegmented text and Thai is found through the trigram index only.

import { err, ok, type Result } from "../core/result.js";
import {
  AI_VISIBLE_VIEW,
  layerCondition,
  type LayerCondition,
  type SessionLayer,
} from "../memory/visible.js";
import type { Database, SqlRow, TransactionError } from "../store/db.js";
import { aliasTerms } from "./aliases.js";
import { foldForSearch, searchWords, type SearchSegmenter, type SearchWord } from "./segment.js";
import { isEnglishStopword, isThaiStopword } from "./stopwords.js";

/**
 * Bump when the index forms change, so every store reindexes once.
 * 2: foldForSearch folds Thai digits to ASCII digits.
 */
const SEARCH_INDEX_FORMAT = 2;
const SEARCH_INDEX_KEY = "search_index";

/** Query limits. Each bounds the work one query can cause. */
export const SEARCH_LIMITS = {
  /** Distinct words sent to the words index. */
  maxWordTerms: 32,
  /** Distinct trigrams sent to the recall index. */
  maxTrigramTerms: 64,
  /** Distinct short Thai words checked by substring. */
  maxShortTerms: 8,
  /** Rows kept from each index, best first. */
  maxCandidates: 200,
  /** Newest AI-visible cards the short-word check reads. */
  shortTermCards: 5000,
} as const;

const TRIGRAM = 3;
const MIN_SHORT_THAI = 2;

/** What each index stores for one card. */
export interface SearchForms {
  readonly words: string;
  readonly trigram: string;
}

export function searchForms(cardText: string, segmenter: SearchSegmenter): SearchForms {
  return {
    words: searchWords(cardText, segmenter)
      .map((word) => word.text)
      .join(" "),
    trigram: foldForSearch(cardText),
  };
}

/** Writes both search rows of a card. Run inside the card's write transaction. */
export function writeSearchRows(
  database: Database,
  segmenter: SearchSegmenter,
  factId: string,
  cardText: string,
): void {
  const forms = searchForms(cardText, segmenter);
  database.run("INSERT INTO facts_fts_words (fact_id, text) VALUES (?, ?)", [factId, forms.words]);
  database.run("INSERT INTO facts_fts_trigram (fact_id, text) VALUES (?, ?)", [
    factId,
    forms.trigram,
  ]);
}

/** Removes both search rows of a card; FTS5 secure-delete drops its tokens too. */
export function deleteSearchRows(database: Database, factId: string): void {
  database.run("DELETE FROM facts_fts_words WHERE fact_id = ?", [factId]);
  database.run("DELETE FROM facts_fts_trigram WHERE fact_id = ?", [factId]);
}

/** Which segmenter built the indexes; stored in meta under `search_index`. */
export function searchIndexSignature(segmenter: SearchSegmenter): string {
  return JSON.stringify({
    format: SEARCH_INDEX_FORMAT,
    thai: segmenter.thai,
    icu: segmenter.icuVersion,
  });
}

export interface SearchIndexSync {
  /** Cards reindexed, or 0 when the indexes were already built by this segmenter. */
  readonly reindexed: number;
}

/**
 * Rebuilds both indexes when they were built by another segmenter, another
 * ICU version or another index format (or never by this code). The check
 * runs again under the write lock, so two processes never both rebuild.
 */
export function syncSearchIndex(
  database: Database,
  segmenter: SearchSegmenter,
): Result<SearchIndexSync, TransactionError> {
  const signature = searchIndexSignature(segmenter);
  if (storedSignature(database) === signature) return ok({ reindexed: 0 });
  const rebuilt = database.writeTransaction(() => {
    if (storedSignature(database) === signature) return 0;
    database.run("DELETE FROM facts_fts_words");
    database.run("DELETE FROM facts_fts_trigram");
    const cards = database.all("SELECT id, text FROM facts ORDER BY id");
    for (const card of cards) {
      writeSearchRows(database, segmenter, textColumn(card, "id"), textColumn(card, "text"));
    }
    database.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", [
      SEARCH_INDEX_KEY,
      signature,
    ]);
    return cards.length;
  });
  if (rebuilt.kind === "error") return err(rebuilt.error);
  return ok({ reindexed: rebuilt.value });
}

function storedSignature(database: Database): string | undefined {
  const value = database.get("SELECT value FROM meta WHERE key = ?", [SEARCH_INDEX_KEY])?.value;
  return typeof value === "string" ? value : undefined;
}

/** A query split into the terms each index understands. */
export interface QueryTerms {
  readonly words: readonly string[];
  readonly trigrams: readonly string[];
  /** Thai words under three characters, which trigrams cannot find. */
  readonly shortThai: readonly string[];
}

/** Whether a query word is a Thai stopword or a Latin English stopword. */
function isQueryStopword(word: SearchWord): boolean {
  if (word.script === "thai") return isThaiStopword(word.text);
  return word.script === "letter" && isEnglishStopword(word.text);
}

/**
 * The terms of a query. Thai and English stopwords (stopwords.ts) are
 * dropped, since they are in almost every card and would let a short card
 * that shares only them outrank one that shares the topic. A query of
 * stopwords only keeps every word so it still finds something.
 */
export function queryTerms(query: string, segmenter: SearchSegmenter): QueryTerms {
  const allWords = searchWords(query, segmenter);
  const contentWords = allWords.filter((word) => !isQueryStopword(word));
  const words = new Set<string>();
  const trigrams = new Set<string>();
  const shortThai = new Set<string>();
  const addWord = (word: SearchWord, source: "query" | "alias"): void => {
    if (words.size < SEARCH_LIMITS.maxWordTerms) words.add(word.text);
    // Code points, not graphemes: FTS5 trigrams count code points, so a Thai
    // mark is a character of its own here too.
    const chars = Array.from(word.text);
    if (chars.length < TRIGRAM) {
      // One Thai character (a consonant or a lone mark) is in almost every
      // Thai card, so it would match everything; two or more narrow it down.
      // An alias word's short pieces (ดี from ดีพลอย) are not words the user
      // typed and are in nearly every Thai card, so they are left out.
      if (
        source === "query" &&
        word.script === "thai" &&
        chars.length >= MIN_SHORT_THAI &&
        shortThai.size < SEARCH_LIMITS.maxShortTerms
      ) {
        shortThai.add(word.text);
      }
      return;
    }
    for (const trigram of trigramTokens(word.text)) {
      if (trigrams.size >= SEARCH_LIMITS.maxTrigramTerms) break;
      trigrams.add(trigram);
    }
  };
  for (const word of contentWords.length > 0 ? contentWords : allWords) addWord(word, "query");
  // Transliteration aliases (aliases.ts) go in after the query's own terms,
  // only into room the limits leave, so they never displace one. They are
  // added at query time only: matching runs both ways, so a card in either
  // script is reachable while card text, the indexes and BM25 lengths stay
  // as they are.
  for (const aliasText of aliasTerms(foldForSearch(query))) {
    for (const word of searchWords(aliasText, segmenter)) {
      if (!(word.script === "thai" && isThaiStopword(word.text))) addWord(word, "alias");
    }
  }
  return { words: [...words], trigrams: [...trigrams], shortThai: [...shortThai] };
}

/** Which AI-visible cards a search may return. */
export interface SearchFilter {
  /**
   * The session's layer: Me, or Me and one project. Required, and always in
   * the SQL, so no search returns another project's card (migration 6).
   */
  readonly layer: SessionLayer;
  /** A topic inside the layer: cards in this scope or in `global`; null for every scope. */
  readonly scope: string | null;
}

/** A card id and its score in one index: 1 for the best match, down towards 0. */
export interface ScoredId {
  readonly factId: string;
  readonly score: number;
}

export function searchWordsIndex(
  database: Database,
  words: readonly string[],
  filter: SearchFilter,
): readonly ScoredId[] {
  return bm25Search(database, "facts_fts_words", words, filter);
}

export function searchTrigramIndex(
  database: Database,
  trigrams: readonly string[],
  filter: SearchFilter,
): readonly ScoredId[] {
  return bm25Search(database, "facts_fts_trigram", trigrams, filter);
}

/**
 * The share of `terms` each card's folded text contains, over the newest
 * AI-visible cards only (A10: a bounded substring check for terms trigrams
 * cannot find). Cards that contain none are left out.
 */
export function searchShortTerms(
  database: Database,
  terms: readonly string[],
  filter: SearchFilter,
): readonly ScoredId[] {
  if (terms.length === 0) return [];
  const visibleWhere = filterCondition(filter);
  const hits = new Map<string, number>();
  for (const term of terms) {
    const rows = database.all(
      `SELECT fact_id FROM facts_fts_trigram
       WHERE instr(text, ?) > 0
         AND fact_id IN (SELECT id FROM ${AI_VISIBLE_VIEW} WHERE ${visibleWhere.sql}
                         ORDER BY id DESC LIMIT ?)`,
      [term, ...visibleWhere.params, SEARCH_LIMITS.shortTermCards],
    );
    for (const row of rows) {
      const factId = textColumn(row, "fact_id");
      hits.set(factId, (hits.get(factId) ?? 0) + 1);
    }
  }
  return [...hits].map(([factId, count]) => ({ factId, score: count / terms.length }));
}

type IndexTable = "facts_fts_words" | "facts_fts_trigram";

/** The constants of FTS5's bm25(), which recall was tuned with. */
const BM25 = { k1: 1.2, b: 0.75, minIdf: 1e-6 } as const;

/**
 * Okapi BM25 over the cards this search may return, computed here rather
 * than by FTS5's bm25(). bm25() takes the card count, the average length and
 * each term's document frequency from the whole index, which holds every
 * card of every layer and status. The order recall hands the AI would then
 * depend on hidden cards, and an AI could learn from it whether a card it
 * cannot see uses a word. Here every statistic comes from the AI-visible
 * cards under the same filter, with the same formula and constants, so the
 * scores equal bm25() when no card is hidden.
 *
 * FTS5 still finds the matching rows; this reads their indexed text and
 * counts the query terms in it the way each tokenizer splits it.
 */
function bm25Search(
  database: Database,
  table: IndexTable,
  terms: readonly string[],
  filter: SearchFilter,
): readonly ScoredId[] {
  if (terms.length === 0) return [];
  const visibleWhere = filterCondition(filter);
  const visibleIds = `SELECT id FROM ${AI_VISIBLE_VIEW} WHERE ${visibleWhere.sql}`;
  const rows = database.all(
    `SELECT fact_id, text FROM ${table}
     WHERE ${table} MATCH ? AND fact_id IN (${visibleIds})`,
    [matchExpression(terms), ...visibleWhere.params],
  );
  const totals = database.get(
    `SELECT count(*) AS card_count, coalesce(sum(${TOKEN_COUNT_SQL[table]}), 0) AS token_count
     FROM ${table} WHERE fact_id IN (${visibleIds})`,
    visibleWhere.params,
  );
  const cardCount = totals === undefined ? 0 : numberColumn(totals, "card_count");
  const tokenCount = totals === undefined ? 0 : numberColumn(totals, "token_count");
  const averageLength = cardCount > 0 ? tokenCount / cardCount : 0;

  const queryTokens = new Set(terms.map((term) => indexToken(table, term)));
  const cards = rows.map((row) => ({
    factId: textColumn(row, "fact_id"),
    counts: tokenCounts(table, textColumn(row, "text"), queryTokens),
  }));
  const idf = new Map<string, number>();
  for (const token of queryTokens) {
    const withToken = cards.filter((entry) => entry.counts.counts.has(token)).length;
    const inverseFrequency = Math.log((cardCount - withToken + 0.5) / (withToken + 0.5));
    idf.set(token, inverseFrequency > 0 ? inverseFrequency : BM25.minIdf);
  }
  const scored = cards
    .map(({ factId, counts }) => {
      const lengthNorm =
        averageLength > 0 ? 1 - BM25.b + (BM25.b * counts.length) / averageLength : 1;
      let rank = 0;
      for (const [token, frequency] of counts.counts) {
        rank +=
          ((idf.get(token) ?? 0) * frequency * (BM25.k1 + 1)) / (frequency + BM25.k1 * lengthNorm);
      }
      return { factId, rank };
    })
    .filter(({ rank }) => rank > 0)
    .sort((left, right) => right.rank - left.rank || (left.factId < right.factId ? 1 : -1))
    .slice(0, SEARCH_LIMITS.maxCandidates);
  // Dividing by the best score puts each index on the same 0 to 1 scale
  // before recall merges them.
  const best = scored[0]?.rank ?? 0;
  return scored.map(({ factId, rank }) => ({ factId, score: rank / best }));
}

/**
 * Tokens per indexed row, in SQL so the totals need no card text in memory.
 * A words row is words joined by single spaces; the trigram tokenizer makes
 * one token at each character but the last two. length() counts characters.
 */
const TOKEN_COUNT_SQL: Readonly<Record<IndexTable, string>> = {
  facts_fts_words:
    "CASE WHEN text = '' THEN 0 ELSE length(text) - length(replace(text, ' ', '')) + 1 END",
  facts_fts_trigram: "max(length(text) - 2, 0)",
};

const NON_ASCII = /\P{ASCII}/u;
const COMBINING_DIACRITIC = /[\u{300}-\u{36F}]/gu;

/**
 * A word as the words index compares it: its tokenizer (unicode61 with
 * remove_diacritics 2) drops Latin diacritics, so "cafe" finds "café". The
 * text is already NFC and lower case (foldForSearch). Thai marks are not in
 * the stripped range and stay, as they do in the index.
 */
function indexToken(table: IndexTable, term: string): string {
  if (table === "facts_fts_trigram" || !NON_ASCII.test(term)) return term;
  return term.normalize("NFD").replace(COMBINING_DIACRITIC, "").normalize("NFC");
}

interface TokenCounts {
  /** Tokens in the row, as FTS5 counts its length. */
  readonly length: number;
  /** How often each query token occurs in the row; tokens that do not occur are left out. */
  readonly counts: ReadonlyMap<string, number>;
}

function tokenCounts(
  table: IndexTable,
  indexedText: string,
  queryTokens: ReadonlySet<string>,
): TokenCounts {
  const tokens = table === "facts_fts_words" ? wordTokens(indexedText) : trigramTokens(indexedText);
  const counts = new Map<string, number>();
  for (const token of tokens) {
    const folded = indexToken(table, token);
    if (queryTokens.has(folded)) counts.set(folded, (counts.get(folded) ?? 0) + 1);
  }
  return { length: tokens.length, counts };
}

function wordTokens(indexedText: string): readonly string[] {
  return indexedText === "" ? [] : indexedText.split(" ");
}

function trigramTokens(indexedText: string): readonly string[] {
  const chars = Array.from(indexedText);
  const trigrams: string[] = [];
  for (let start = 0; start + TRIGRAM <= chars.length; start++) {
    trigrams.push(chars.slice(start, start + TRIGRAM).join(""));
  }
  return trigrams;
}

/**
 * An FTS5 query that matches any of the terms. Each term is an FTS5 string,
 * with inner double quotes doubled, so no term is read as query syntax.
 */
export function matchExpression(terms: readonly string[]): string {
  return terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(" OR ");
}

/**
 * The condition on the AI-visible view for a search: the layer always, then
 * the scope when one is given. Leaving the scope out widens the topic, never
 * the layer.
 */
function filterCondition(filter: SearchFilter): LayerCondition {
  const layer = layerCondition(filter.layer);
  if (filter.scope === null) return layer;
  return {
    sql: `${layer.sql} AND scope IN (?, 'global')`,
    params: [...layer.params, filter.scope],
  };
}

function textColumn(row: SqlRow, column: string): string {
  const value = row[column];
  if (typeof value !== "string") throw new Error(`search row ${column} is not text`);
  return value;
}

function numberColumn(row: SqlRow, column: string): number {
  const value = row[column];
  if (typeof value !== "number") throw new Error(`search row ${column} is not a number`);
  return value;
}
