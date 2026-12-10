// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The search indexes (docs/memory-design.md A10) and migration 3, which
// rebuilt the words index so Thai marks stay inside words and added the
// ai_visible_facts view.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { ME_ONLY } from "../../../src/memory/visible.js";
import { remember } from "../../../src/memory/remember.js";
import {
  matchExpression,
  queryTerms,
  SEARCH_LIMITS,
  searchForms,
  searchIndexSignature,
  searchShortTerms,
  searchTrigramIndex,
  searchWordsIndex,
  syncSearchIndex,
} from "../../../src/search/fts.js";
import { openDatabase } from "../../../src/store/db.js";
import { MIGRATIONS } from "../../../src/store/migrations.js";
import { inferred, openTestStore, typed, value, type TestStore } from "../memory/write-context.js";
import { sqlite } from "../store/sqlite.js";
import { icuSegmenter, noThaiSegmenter } from "./test-segmenter.js";

const ALL = { layer: ME_ONLY, scope: null } as const;
const TEN_SHORT_THAI = "กข คง จฉ ชซ ฌญ ฎฏ ฐฑ ฒณ ดต ถท";

let store: TestStore;

beforeEach(() => {
  store = openTestStore();
});

afterEach(() => {
  store.close();
});

function card(text: string, overrides: Parameters<typeof typed>[1] = {}): string {
  return value(remember(store.context, typed(text, overrides))).factId;
}

function ids(scored: readonly { readonly factId: string }[]): readonly string[] {
  return scored.map((entry) => entry.factId);
}

describe("searchForms", () => {
  it("indexes words split at script boundaries and the folded text for trigrams", () => {
    expect(searchForms("ใช้ PNPM v2", noThaiSegmenter)).toEqual({
      words: "ใช้ pnpm v 2",
      trigram: "ใช้ pnpm v2",
    });
  });
});

describe("the words index after migration 3", () => {
  it("keeps Thai vowel and tone marks inside indexed words", () => {
    // The default unicode61 categories made each mark a separator, so
    // "ผู้ใช้" was indexed as "ผ" and "ใช".
    const factId = card("x");
    store.write("UPDATE facts_fts_words SET text = 'ผู้ใช้ น้ำ' WHERE fact_id = ?", [factId]);
    expect(ids(searchWordsIndex(store.database, ["ผู้ใช้"], ALL))).toEqual([factId]);
    expect(ids(searchWordsIndex(store.database, ["น้ำ"], ALL))).toEqual([factId]);
    expect(ids(searchWordsIndex(store.database, ["ผ"], ALL))).toEqual([]);
    expect(ids(searchWordsIndex(store.database, ["ใช"], ALL))).toEqual([]);
  });

  it("has FTS5 secure-delete on, like migration 1 had", () => {
    expect(
      store.database.get("SELECT v FROM facts_fts_words_config WHERE k = 'secure-delete'"),
    ).toEqual({ v: 1 });
  });
});

describe("migration 3 on a store from migration 2", () => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-m3-")));

  afterAll(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("copies every card into the rebuilt words index and adds the view", () => {
    const dbPath = path.join(base, "brain.db");
    const raw = new sqlite.DatabaseSync(dbPath);
    for (const migration of MIGRATIONS.slice(0, 2)) raw.exec(migration.sql);
    raw.exec("PRAGMA user_version = 2");
    raw.exec(`INSERT INTO episodes (id, created_at, origin, actor, content)
              VALUES ('e1', 't', 'user_typed', 'user', 'x')`);
    for (const [id, status] of [
      ["f1", "current"],
      ["f2", "pending"],
    ]) {
      raw.exec(`INSERT INTO facts (id, kind, text, status, origin, trust, confidence,
                  first_seen_at, episode_id, created_at, updated_at)
                VALUES ('${String(id)}', 'fact', 'กาแฟ ${String(id)}', '${String(status)}',
                  'user_typed', 0.95, 0.95, 't', 'e1', 't', 't')`);
    }
    raw.exec(`INSERT INTO meta (key, value) VALUES ('search_index', 'old')`);
    raw.close();

    const opened = openDatabase(sqlite, { kind: "file", path: dbPath });
    if (opened.kind !== "ok") throw new Error(JSON.stringify(opened));
    const database = opened.value;
    expect(database.all("SELECT fact_id, text FROM facts_fts_words ORDER BY fact_id")).toEqual([
      { fact_id: "f1", text: "กาแฟ f1" },
      { fact_id: "f2", text: "กาแฟ f2" },
    ]);
    expect(database.all("SELECT id FROM ai_visible_facts")).toEqual([{ id: "f1" }]);
    // The stale signature is gone, so the first sync rewrites the raw rows.
    expect(database.get("SELECT value FROM meta WHERE key = 'search_index'")).toBeUndefined();
    expect(value(syncSearchIndex(database, icuSegmenter))).toEqual({ reindexed: 2 });
    database.close();
  });
});

describe("syncSearchIndex", () => {
  it("rebuilds both indexes when no segmenter is recorded, then records it", () => {
    const factId = card("ใช้pnpmมากกว่าnpm");
    store.write("UPDATE facts_fts_words SET text = 'stale' WHERE fact_id = ?", [factId]);
    expect(value(syncSearchIndex(store.database, icuSegmenter))).toEqual({ reindexed: 1 });
    expect(store.database.get("SELECT text FROM facts_fts_words")).toEqual({
      text: searchForms("ใช้pnpmมากกว่าnpm", icuSegmenter).words,
    });
    expect(store.database.get("SELECT value FROM meta WHERE key = 'search_index'")).toEqual({
      value: searchIndexSignature(icuSegmenter),
    });
  });

  it("reindexes a store built with index format 1, folding its Thai digits", () => {
    const factId = card("ห้อง ๑๒");
    const formatOne = JSON.stringify({ format: 1, thai: "icu", icu: icuSegmenter.icuVersion });
    store.write("UPDATE facts_fts_trigram SET text = 'ห้อง ๑๒' WHERE fact_id = ?", [factId]);
    store.write("INSERT OR REPLACE INTO meta (key, value) VALUES ('search_index', ?)", [formatOne]);
    expect(value(syncSearchIndex(store.database, icuSegmenter))).toEqual({ reindexed: 1 });
    expect(store.database.get("SELECT text FROM facts_fts_trigram")).toEqual({ text: "ห้อง 12" });
    expect(store.database.get("SELECT text FROM facts WHERE id = ?", [factId])).toEqual({
      text: "ห้อง ๑๒",
    });
  });

  it("does nothing when the same segmenter built the indexes", () => {
    card("one");
    value(syncSearchIndex(store.database, icuSegmenter));
    expect(value(syncSearchIndex(store.database, icuSegmenter))).toEqual({ reindexed: 0 });
  });

  it("reindexes when Thai segmentation or the ICU version changes", () => {
    card("กาแฟดำ");
    value(syncSearchIndex(store.database, icuSegmenter));
    expect(value(syncSearchIndex(store.database, noThaiSegmenter))).toEqual({ reindexed: 1 });
    expect(store.database.get("SELECT text FROM facts_fts_words")).toEqual({ text: "กาแฟดำ" });
    const upgraded = { ...noThaiSegmenter, icuVersion: "79.1" };
    expect(value(syncSearchIndex(store.database, upgraded))).toEqual({ reindexed: 1 });
  });

  it("reindexes hidden cards too, so an approval needs no reindex", () => {
    const pendingId = value(remember(store.context, inferred("กาแฟดำ"))).factId;
    value(syncSearchIndex(store.database, noThaiSegmenter));
    expect(store.database.get("SELECT fact_id FROM facts_fts_trigram")).toEqual({
      fact_id: pendingId,
    });
  });

  it("returns a store error as a value and leaves the indexes as they were", () => {
    const factId = card("deploy");
    store.write(
      "CREATE TRIGGER meta_refuses BEFORE INSERT ON meta BEGIN SELECT RAISE(ABORT, 'no'); END",
    );
    expect(syncSearchIndex(store.database, icuSegmenter).kind).toBe("error");
    expect(
      store.count("SELECT count(*) AS n FROM facts_fts_words WHERE fact_id = ?", [factId]),
    ).toBe(1);
  });
});

describe("queryTerms", () => {
  it("sends words to the words index and their trigrams to the recall index", () => {
    expect(queryTerms("pnpm, Go", icuSegmenter)).toEqual({
      words: ["pnpm", "go"],
      trigrams: ["pnp", "npm"],
      shortThai: [],
    });
  });

  it("counts trigrams in code points, so a Thai mark is a character", () => {
    expect(queryTerms("ผู้", noThaiSegmenter).trigrams).toEqual(["ผู้"]);
  });

  it("keeps short Thai words for the substring check and leaves short Latin ones to words", () => {
    const terms = queryTerms("ชา go ok", noThaiSegmenter);
    expect(terms.shortThai).toEqual(["ชา"]);
    expect(terms.words).toEqual(["ชา", "go", "ok"]);
    expect(terms.trigrams).toEqual([]);
  });

  it("leaves a single Thai character out of the substring check", () => {
    expect(queryTerms("ก ่", noThaiSegmenter).shortThai).toEqual([]);
  });

  it("bounds every list however long the query is", () => {
    const words = Array.from({ length: 500 }, (_, index) => `w${String(index)}xyz`).join(" ");
    const thai = Array.from({ length: 50 }, () => "ชา").join(" ");
    const terms = queryTerms(`${words} ${thai} ${TEN_SHORT_THAI}`, noThaiSegmenter);
    expect(terms.words.length).toBe(SEARCH_LIMITS.maxWordTerms);
    expect(terms.trigrams.length).toBe(SEARCH_LIMITS.maxTrigramTerms);
    expect(terms.shortThai.length).toBeLessThanOrEqual(SEARCH_LIMITS.maxShortTerms);
    const manyShort = queryTerms(TEN_SHORT_THAI, noThaiSegmenter);
    expect(manyShort.shortThai.length).toBe(SEARCH_LIMITS.maxShortTerms);
  });

  it("drops repeated words", () => {
    expect(queryTerms("pnpm PNPM pnpm", icuSegmenter).words).toEqual(["pnpm"]);
  });

  it("drops Thai stopwords from every list and keeps content words", () => {
    expect(queryTerms("เรา มี ฐานข้อมูล อะไร ที่ ไหน นะ ชา แก้ ไฟล์ คะ", noThaiSegmenter)).toEqual({
      words: ["ฐานข้อมูล", "ชา", "แก้", "ไฟล์"],
      trigrams: ["ฐาน", "านข", "นข้", "ข้อ", "้อม", "อมู", "มูล", "แก้", "ไฟล", "ฟล์"],
      shortThai: ["ชา"],
    });
  });

  it("keeps every word of a query made only of Thai stopwords", () => {
    expect(queryTerms("ของ อะไร นะ", noThaiSegmenter)).toEqual({
      words: ["ของ", "อะไร", "นะ"],
      trigrams: ["ของ", "อะไ", "ะไร"],
      shortThai: ["นะ"],
    });
  });

  it("drops Latin words only by the English list, never by the Thai one", () => {
    expect(queryTerms("ship nightly", icuSegmenter)).toEqual({
      words: ["ship", "nightly"],
      trigrams: ["shi", "hip", "nig", "igh", "ght", "htl", "tly"],
      shortThai: [],
    });
    expect(queryTerms("what is the bun v22", icuSegmenter)).toEqual({
      words: ["bun", "v", "22"],
      trigrams: ["bun"],
      shortThai: [],
    });
    expect(queryTerms("use and of", noThaiSegmenter)).toEqual({
      words: ["use"],
      trigrams: ["use"],
      shortThai: [],
    });
  });

  it("drops English stopwords from words and trigrams and keeps content words", () => {
    expect(
      queryTerms("Can you suggest some snacks that would go with my coffee?", icuSegmenter),
    ).toEqual({
      words: ["suggest", "snacks", "go", "coffee"],
      trigrams: [
        "sug",
        "ugg",
        "gge",
        "ges",
        "est",
        "sna",
        "nac",
        "ack",
        "cks",
        "cof",
        "off",
        "ffe",
        "fee",
      ],
      shortThai: [],
    });
  });

  it("keeps the negations and the content verbs a memory can hinge on", () => {
    expect(queryTerms("we never use not no nor yarn", icuSegmenter).words).toEqual([
      "never",
      "use",
      "not",
      "no",
      "nor",
      "yarn",
    ]);
    // Aliases add Thai spellings of deploy and test after the query's own words.
    expect(queryTerms("prefer like want need run deploy test", icuSegmenter).words).toEqual([
      "prefer",
      "like",
      "want",
      "need",
      "run",
      "deploy",
      "test",
      "ดี",
      "พลอย",
      "ด์",
      "เทสต์",
      "เทส",
    ]);
  });

  it("drops the letter of a letter-digit token such as s3 and keeps its digits", () => {
    expect(queryTerms("s3 bucket", icuSegmenter)).toEqual({
      words: ["3", "bucket"],
      trigrams: ["buc", "uck", "cke", "ket"],
      shortThai: [],
    });
  });

  it("drops the contraction fragments the segmenter produces", () => {
    for (const apostrophe of ["'", "’"]) {
      const query = [
        "I'm",
        "don't",
        "it's",
        "you're",
        "I've",
        "we'll",
        "I'd",
        "didn't",
        "isn't",
        "vite",
      ]
        .join(" ")
        .replaceAll("'", apostrophe);
      expect(queryTerms(query, icuSegmenter)).toEqual({
        words: ["vite"],
        trigrams: ["vit", "ite"],
        shortThai: [],
      });
    }
  });

  it("keeps every word of a query made only of English stopwords", () => {
    expect(queryTerms("what is it", icuSegmenter)).toEqual({
      words: ["what", "is", "it"],
      trigrams: ["wha", "hat"],
      shortThai: [],
    });
  });

  it("falls back to every word only when both Thai and English words are all stopwords", () => {
    expect(queryTerms("ของ อะไร what is", noThaiSegmenter).words).toEqual([
      "ของ",
      "อะไร",
      "what",
      "is",
    ]);
  });

  it("drops Thai and English stopwords together from a mixed query", () => {
    expect(queryTerms("เรา มี ชา what is the vite ไหม", noThaiSegmenter)).toEqual({
      words: ["ชา", "vite"],
      trigrams: ["vit", "ite"],
      shortThai: ["ชา"],
    });
  });

  it("keeps Latin words of a mixed query when every Thai word is a stopword", () => {
    expect(queryTerms("มี pnpm ไหม", noThaiSegmenter)).toEqual({
      words: ["pnpm"],
      trigrams: ["pnp", "npm"],
      shortThai: [],
    });
  });
});

describe("matchExpression", () => {
  it("quotes every term and doubles inner quotes", () => {
    expect(matchExpression(['a"b', "c"])).toBe('"a""b" OR "c"');
  });

  it("never lets a term act as FTS5 query syntax", () => {
    const factId = card("near or not");
    const terms = ['NEAR("x"', "OR", "*", "NOT", "col:near", ")", '"'];
    expect(() => searchWordsIndex(store.database, terms, ALL)).not.toThrow();
    expect(ids(searchWordsIndex(store.database, ["or"], ALL))).toEqual([factId]);
  });
});

describe("searches", () => {
  it("leave hidden cards out before taking the best rows", () => {
    for (let index = 0; index < SEARCH_LIMITS.maxCandidates + 20; index++) {
      value(remember(store.context, inferred(`deploy deploy deploy ${String(index)}`)));
    }
    const visibleId = card("we deploy on fridays and many other words here");
    expect(ids(searchWordsIndex(store.database, ["deploy"], ALL))).toEqual([visibleId]);
    expect(ids(searchTrigramIndex(store.database, ["dep"], ALL))).toEqual([visibleId]);
  });

  it("score the best match 1 and the rest between 0 and 1", () => {
    card("deploy deploy deploy");
    card("deploy once among a lot of other words in this card");
    const scores = searchWordsIndex(store.database, ["deploy"], ALL).map((entry) => entry.score);
    expect(scores[0]).toBe(1);
    expect(scores[1]).toBeGreaterThan(0);
    expect(scores[1]).toBeLessThan(1);
  });

  it("find short Thai words by substring, scored by the share of words found", () => {
    const both = card("ชาและกาแฟ");
    const one = card("ชาเขียว");
    const scored = searchShortTerms(store.database, ["ชา", "แฟ"], ALL);
    expect(Object.fromEntries(scored.map((entry) => [entry.factId, entry.score]))).toEqual({
      [both]: 1,
      [one]: 0.5,
    });
    expect(searchShortTerms(store.database, [], ALL)).toEqual([]);
  });

  it("keep to the scope asked for and global cards", () => {
    const global = card("deploy global");
    const mine = card("deploy mine", { scope: "proj-a" });
    card("deploy theirs", { scope: "proj-b" });
    const scope = { layer: ME_ONLY, scope: "proj-a" };
    expect(new Set(ids(searchWordsIndex(store.database, ["deploy"], scope)))).toEqual(
      new Set([global, mine]),
    );
    expect(new Set(ids(searchTrigramIndex(store.database, ["dep"], scope)))).toEqual(
      new Set([global, mine]),
    );
    expect(new Set(ids(searchShortTerms(store.database, ["de"], scope)))).toEqual(
      new Set([global, mine]),
    );
  });

  it("return nothing for no terms", () => {
    card("deploy");
    expect(searchWordsIndex(store.database, [], ALL)).toEqual([]);
    expect(searchTrigramIndex(store.database, [], ALL)).toEqual([]);
  });
});
