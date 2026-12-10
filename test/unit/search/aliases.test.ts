// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Thai/English transliteration aliases (aliases.ts) and how queryTerms adds
// them after a query's own terms.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import { ME_ONLY } from "../../../src/memory/visible.js";
import { recall } from "../../../src/memory/recall.js";
import { remember } from "../../../src/memory/remember.js";
import { ALIASES, aliasTerms } from "../../../src/search/aliases.js";
import { queryTerms, SEARCH_LIMITS } from "../../../src/search/fts.js";
import {
  createSearchSegmenter,
  foldForSearch,
  type IntlSegmenterLike,
} from "../../../src/search/segment.js";
import { openTestStore, typed, value, type TestStore } from "../memory/write-context.js";
import { icuSegmenter, noThaiSegmenter } from "./test-segmenter.js";

/** A Thai segmenter that cuts a leading ดี off a Thai run. */
class DiSegmenter {
  static supportedLocalesOf(): readonly string[] {
    return ["th"];
  }

  segment(input: string): Iterable<{ readonly segment: string; readonly isWordLike: boolean }> {
    const pieces = input.startsWith("ดี") && input.length > 2 ? ["ดี", input.slice(2)] : [input];
    return pieces.map((segment) => ({ segment, isWordLike: true }));
  }
}

const DiSplitter: IntlSegmenterLike = DiSegmenter;

describe("the alias list", () => {
  it("has every entry in folded form", () => {
    for (const { en, th } of ALIASES) {
      expect(foldForSearch(en)).toBe(en);
      for (const form of th) expect(foldForSearch(form)).toBe(form);
    }
  });

  it("has Thai forms of at least three code points, all in Thai script", () => {
    for (const { th } of ALIASES) {
      expect(th.length).toBeGreaterThan(0);
      for (const form of th) {
        expect(Array.from(form).length).toBeGreaterThanOrEqual(3);
        expect(form).toMatch(/^[฀-๿]+$/u);
      }
    }
  });

  it("leaves out go", () => {
    expect(ALIASES.map((entry) => entry.en)).not.toContain("go");
  });

  it("is frozen", () => {
    expect(Object.isFrozen(ALIASES)).toBe(true);
    expect(ALIASES.every((entry) => Object.isFrozen(entry) && Object.isFrozen(entry.th))).toBe(
      true,
    );
  });
});

describe("aliasTerms", () => {
  it("gives the English form for a Thai form in the query", () => {
    expect(aliasTerms("ใช้คอมมิตทุกวัน")).toEqual(["commit"]);
  });

  it("gives every Thai form for an English word in the query", () => {
    expect(aliasTerms("how to deploy")).toEqual(["ดีพลอย", "ดีพลอยด์"]);
  });

  it("matches a multi-word English form as a phrase", () => {
    expect(aliasTerms("ใช้ react native")).toEqual([
      "รีแอค",
      "รีแอ็ค",
      "รีแอคท์",
      "รีแอคเนทีฟ",
      "รีแอ็คเนทีฟ",
    ]);
  });

  it("matches a multi-word English form across extra spaces", () => {
    expect(aliasTerms("react \t native")).toContain("รีแอคเนทีฟ");
  });

  it("does not match a multi-word form when its words are apart", () => {
    expect(aliasTerms("native react")).not.toContain("รีแอคเนทีฟ");
  });

  it("matches Thai forms as substrings, so a longer Thai word names both entries", () => {
    expect(aliasTerms("รีแอคเนทีฟ")).toEqual(["react", "react native"]);
  });

  it("gives javascript but not java for จาวาสคริปต์", () => {
    expect(aliasTerms("จาวาสคริปต์")).toEqual(["javascript"]);
  });

  it("gives github but not git for กิตฮับ", () => {
    expect(aliasTerms("กิตฮับ")).toEqual(["github"]);
  });

  it("still gives java when จาวา also stands on its own in the query", () => {
    expect(aliasTerms("จาวาสคริปต์ กับ จาวา")).toEqual(["javascript", "java"]);
  });

  it("gives nothing for บล็อก", () => {
    expect(aliasTerms("บล็อก")).toEqual([]);
  });

  it("gives nothing for the removed forms มองโก, เจสัน and เมิร์ช", () => {
    expect(aliasTerms("มองโก เจสัน เมิร์ช")).toEqual([]);
  });

  it("stays fast on a long query of nested Thai forms", () => {
    const query = `${"จาวา".repeat(10_000)}${"จาวาสคริปต์".repeat(10_000)}`;
    const started = performance.now();
    aliasTerms(query);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(1000));
  });

  it("matches an English form next to Thai text with no space", () => {
    expect(aliasTerms("ใช้dockerทุกวัน")).toEqual(["ด็อกเกอร์", "ด๊อกเกอร์"]);
  });

  it("matches an English form with a dot in it", () => {
    expect(aliasTerms("next.js 15")).toEqual(["เน็กซ์เจเอส", "เน็กซ์เจส"]);
  });

  it("does not match an English form inside a longer word", () => {
    expect(aliasTerms("testing")).toEqual([]);
    expect(aliasTerms("committed")).toEqual([]);
    expect(aliasTerms("api2")).toEqual([]);
  });

  it("does not match go", () => {
    expect(aliasTerms("go build")).toEqual(["บิลด์", "บิวด์"]);
    expect(aliasTerms("โก")).toEqual([]);
  });

  it("leaves out forms the query already holds", () => {
    expect(aliasTerms("commit คอมมิต")).toEqual(["คอมมิท"]);
  });

  it("gives no duplicates", () => {
    const terms = aliasTerms("รีแอค รีแอ็ค react");
    expect(new Set(terms).size).toBe(terms.length);
  });

  it("gives nothing for a query with no alias", () => {
    expect(aliasTerms("use pnpm")).toEqual([]);
  });

  it("stays fast on a long adversarial query", () => {
    const query = `${" \t".repeat(20_000)}reac${"t ".repeat(20_000)}nativ`;
    const started = performance.now();
    aliasTerms(query);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(1000));
  });
});

describe("queryTerms with aliases", () => {
  it("gives the same terms as before for an English query with no alias", () => {
    expect(queryTerms("use pnpm", noThaiSegmenter)).toEqual({
      words: ["use", "pnpm"],
      trigrams: ["use", "pnp", "npm"],
      shortThai: [],
    });
  });

  it("keeps the query's own terms first and adds alias terms after them", () => {
    expect(queryTerms("deploy ทุกวัน", noThaiSegmenter)).toEqual({
      words: ["deploy", "ทุกวัน", "ดีพลอย", "ดีพลอยด์"],
      trigrams: [
        "dep",
        "epl",
        "plo",
        "loy",
        "ทุก",
        "ุกว",
        "กวั",
        "วัน",
        "ดีพ",
        "ีพล",
        "พลอ",
        "ลอย",
        "อยด",
        "ยด์",
      ],
      shortThai: [],
    });
  });

  it("adds the English form after a Thai query's own terms", () => {
    expect(queryTerms("คอมมิต", noThaiSegmenter)).toEqual({
      words: ["คอมมิต", "commit"],
      trigrams: ["คอม", "อมม", "มมิ", "มิต", "com", "omm", "mmi", "mit"],
      shortThai: [],
    });
  });

  it("adds no short Thai terms from an alias word split into short pieces", () => {
    // Splits ดีพลอย into ดี and พลอย, as a segmenter may do.
    const splitting = createSearchSegmenter({ segmenter: DiSplitter, icuVersion: "test" });
    const terms = queryTerms("deploy", splitting);
    expect(terms.words).toContain("พลอย");
    expect(terms.shortThai).toEqual([]);
  });

  it("still adds short Thai terms from the query's own words", () => {
    const splitting = createSearchSegmenter({ segmenter: DiSplitter, icuVersion: "test" });
    expect(queryTerms("ดีพลอย", splitting).shortThai).toEqual(["ดี"]);
  });

  it("never displaces the query's own terms when the limits are full", () => {
    const own = Array.from({ length: SEARCH_LIMITS.maxWordTerms + 4 }, (_, n) =>
      // Letters only: digits would split each word in two.
      String.fromCharCode(113, 97 + (n % 26), 97 + Math.floor(n / 26), 122),
    );
    const terms = queryTerms(["commit", ...own].join(" "), noThaiSegmenter);
    expect(terms.words).toEqual(["commit", ...own].slice(0, SEARCH_LIMITS.maxWordTerms));
    expect(terms.trigrams).toHaveLength(SEARCH_LIMITS.maxTrigramTerms);
    expect(terms.trigrams.some((trigram) => /[฀-๿]/u.test(trigram))).toBe(false);
  });
});

describe("recall across scripts", () => {
  let store: TestStore;

  beforeEach(() => {
    store = openTestStore();
  });

  afterEach(() => {
    store.close();
  });

  function found(cardText: string, query: string): readonly string[] {
    value(remember(store.context, typed(cardText)));
    value(remember(store.context, typed("ทีมดื่มชาตอนบ่าย")));
    const recalled = value(
      recall(store.context, { query, client: "claude-code", channel: "mcp", layer: ME_ONLY }),
    );
    return recalled.facts.map((entry) => entry.fact.text);
  }

  it("finds an English card from a Thai query", () => {
    expect(found("ใช้ React Native", "รีแอคเนทีฟ")).toEqual(["ใช้ React Native"]);
  });

  it("finds a Thai card from an English query", () => {
    expect(found("คอมมิตทุกวัน", "commit")).toEqual(["คอมมิตทุกวัน"]);
  });

  it("adds the English form to a Thai query split by ICU", () => {
    expect(queryTerms("รีแอคเนทีฟ", icuSegmenter).words).toContain("react");
  });
});
