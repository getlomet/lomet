// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Recall: AI-visible cards only, Thai and Latin
// search, the token budget, ranking and the fact_uses record.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ME_ONLY } from "../../../src/memory/visible.js";
import { approve, pause } from "../../../src/memory/lifecycle.js";
import {
  cardTokens,
  recall,
  RECALL_PARAMS,
  type Recalled,
  type RecallRequest,
} from "../../../src/memory/recall.js";
import { correct, remember, type WriteContext } from "../../../src/memory/remember.js";
import { FACT_STATUSES } from "../../../src/memory/types.js";
import { queryTerms, searchWordsIndex } from "../../../src/search/fts.js";
import { noThaiSegmenter } from "../search/test-segmenter.js";
import { DAY_MS, inferred, openTestStore, typed, value, type TestStore } from "./write-context.js";

let store: TestStore;

beforeEach(() => {
  store = openTestStore();
});

afterEach(() => {
  store.close();
});

const COFFEE = "ผู้ใช้ชอบกาแฟดำไม่ใส่น้ำตาล";
const PNPM = "ทีมใช้pnpmมากกว่าnpm";
const MEETING = "ประชุมทีมทุกวันจันทร์";
const TEA = "ฉันชอบชาเขียว";

function card(text: string, context: WriteContext = store.context): string {
  return value(remember(context, typed(text))).factId;
}

function ask(query: string, overrides: Partial<RecallRequest> = {}): Recalled {
  return value(
    recall(store.context, {
      query,
      client: "claude-code",
      channel: "mcp",
      ...overrides,
      layer: ME_ONLY,
    }),
  );
}

function texts(recalled: Recalled): readonly string[] {
  return recalled.facts.map((entry) => entry.fact.text);
}

describe("recall", () => {
  it("recall never returns pending, paused, rejected, archived or superseded facts", () => {
    const byStatus = new Map(FACT_STATUSES.map((status) => [status, card(`deploy ${status}`)]));
    for (const [status, factId] of byStatus) {
      if (status !== "current") {
        store.write("UPDATE facts SET status = ? WHERE id = ?", [status, factId]);
      }
    }
    // The real paths too: an AI-inferred card waits as pending, a paused card
    // and a card replaced by a correction are hidden.
    value(remember(store.context, inferred("deploy inferred")));
    const paused = card("deploy paused for real");
    value(pause(store.context, { factId: paused, actor: "user" }));
    const replaced = card("deploy replaced");
    value(
      correct(store.context, {
        factId: replaced,
        // No trigram in common with the queries below.
        text: "ship tuesdays",
        origin: "user_typed",
        actor: "user",
        quote: null,
        sourceRef: null,
        layer: ME_ONLY,
      }),
    );

    for (const query of ["deploy", ...FACT_STATUSES.map((status) => `deploy ${status}`)]) {
      expect(texts(ask(query))).toEqual(["deploy current"]);
    }
  });

  it("finds a Thai fact from a query without spaces", () => {
    const coffee = card(COFFEE);
    for (const text of [PNPM, MEETING, TEA]) card(text);
    const query = "ผู้ใช้ชอบกาแฟแบบไหน";
    expect(ask(query).facts[0]?.fact.id).toBe(coffee);
    // With ICU the words index finds it on its own, not only the trigrams.
    const words = queryTerms(query, store.context.segmenter).words;
    expect(
      searchWordsIndex(store.database, words, { layer: ME_ONLY, scope: null })[0]?.factId,
    ).toBe(coffee);
  });

  it("finds a card with ASCII digits from a query in Thai digits", () => {
    const version = card("แอปเวอร์ชัน 1.4.2 ใช้งานได้");
    for (const text of [COFFEE, MEETING]) card(text);
    expect(ask("๑.๔.๒").facts.map((entry) => entry.fact.id)).toEqual([version]);
  });

  it("finds a card with Thai digits from a query in ASCII digits, and keeps its text", () => {
    const text = "ปีงบประมาณ ๒๕๗๐ เริ่มเดือนตุลาคม";
    const year = card(text);
    for (const other of [COFFEE, MEETING]) card(other);
    const recalled = ask("2570");
    expect(recalled.facts.map((entry) => entry.fact.id)).toEqual([year]);
    expect(texts(recalled)).toEqual([text]);
  });

  it("returns nothing for a query of Thai punctuation only", () => {
    card(COFFEE);
    expect(ask("๏๚฿").facts).toEqual([]);
  });

  it("finds a Latin word inside Thai text without spaces", () => {
    const pnpm = card(PNPM);
    for (const text of [COFFEE, MEETING]) card(text);
    expect(ask("pnpm").facts.map((entry) => entry.fact.id)).toEqual([pnpm]);
  });

  // With ICU, ชา is a word in the words index; the next test covers the
  // substring check that finds it when it is not.
  it("matches a Thai query shorter than three characters", () => {
    for (const text of [COFFEE, PNPM, MEETING, TEA]) card(text);
    expect(texts(ask("ชา"))).toEqual([TEA]);
  });

  it("matches a short Thai query by substring when ICU keeps the word inside a longer one", () => {
    const thailess = { ...store.context, segmenter: noThaiSegmenter };
    for (const text of [COFFEE, MEETING, TEA]) card(text, thailess);
    const recalled = value(
      recall(thailess, { query: "ชา", client: "claude-code", channel: "mcp", layer: ME_ONLY }),
    );
    expect(texts(recalled)).toEqual([TEA]);
  });

  it("falls back to trigram when Thai segmentation is unavailable", () => {
    const thailess = { ...store.context, segmenter: noThaiSegmenter };
    const coffee = card(COFFEE, thailess);
    for (const text of [PNPM, MEETING, TEA]) card(text, thailess);
    const query = "ผู้ใช้ชอบกาแฟแบบไหน";
    // The words index holds each Thai run whole, so it cannot match...
    const words = queryTerms(query, noThaiSegmenter).words;
    expect(searchWordsIndex(store.database, words, { layer: ME_ONLY, scope: null })).toEqual([]);
    // ...and the trigram index still finds the card.
    const recalled = value(
      recall(thailess, { query, client: "claude-code", channel: "mcp", layer: ME_ONLY }),
    );
    expect(recalled.facts[0]?.fact.id).toBe(coffee);
  });

  it("leaves out a Thai card that shares only stopwords with the query", () => {
    card("ผมมีอะไรก็ได้ที่ว่านะครับ");
    const database = card("ทีมเก็บงานในฐานข้อมูลตัวใหม่");
    expect(ask("เรา มี ฐานข้อมูล อะไร").facts.map((entry) => entry.fact.id)).toEqual([database]);
  });

  it("stays within budget_tokens", () => {
    for (let index = 0; index < 30; index++) card(`deploy note number ${String(index)}`);
    const recalled = ask("deploy", { budgetTokens: 100 });
    const spent = recalled.facts.reduce((sum, entry) => sum + entry.tokens, 0);
    expect(recalled.facts.length).toBeGreaterThan(0);
    expect(spent).toBe(recalled.usedTokens);
    expect(recalled.usedTokens).toBeLessThanOrEqual(100);
    expect(recalled.budgetTokens).toBe(100);
    expect(recalled.omitted).toBe(30 - recalled.facts.length);
    for (const entry of recalled.facts) expect(entry.tokens).toBe(cardTokens(entry.fact));
  });

  it("skips a card larger than the budget and keeps shorter ones below it", () => {
    card(`deploy ${"deploy ".repeat(300)}`);
    const short = card("deploy short");
    const recalled = ask("deploy", { budgetTokens: 50 });
    expect(recalled.facts.map((entry) => entry.fact.id)).toEqual([short]);
    expect(recalled.omitted).toBe(1);
  });

  it("uses the default budget when none is given", () => {
    card("deploy");
    expect(ask("deploy").budgetTokens).toBe(RECALL_PARAMS.defaultBudgetTokens);
  });

  it("returns at most maxCards cards", () => {
    for (let index = 0; index < 5; index++) card(`deploy ${String(index)}`);
    const recalled = ask("deploy", { maxCards: 2 });
    expect(recalled.facts).toHaveLength(2);
    expect(recalled.omitted).toBe(3);
  });

  it("ranks the superseding fact and drops the old one", () => {
    const old = card("We deploy on Fridays");
    const corrected = value(
      correct(store.context, {
        factId: old,
        text: "We deploy on Thursdays",
        origin: "user_typed",
        actor: "user",
        quote: null,
        sourceRef: null,
        layer: ME_ONLY,
      }),
    );
    expect(corrected.supersededId).toBe(old);
    expect(ask("when do we deploy").facts.map((entry) => entry.fact.id)).toEqual([
      corrected.factId,
    ]);
    // Even the old card's own words find only the new one (they share "ays").
    expect(ask("Fridays").facts.map((entry) => entry.fact.id)).toEqual([corrected.factId]);
  });

  it("keeps recalling an approved card while an AI correction of it waits for the user", () => {
    // An AI correction of an approved card stays
    // pending, so recall keeps the original until the user approves.
    const original = card("We deploy on Fridays");
    const pending = value(
      correct(store.context, {
        factId: original,
        text: "We deploy on Mondays",
        origin: "user_stated",
        actor: "ai:claude-code",
        quote: "a quote no prompt holds",
        sourceRef: null,
        layer: ME_ONLY,
      }),
    );
    expect(pending.status).toBe("pending");
    expect(ask("deploy").facts.map((entry) => entry.fact.id)).toEqual([original]);
    expect(ask("Mondays").facts.map((entry) => entry.fact.id)).toEqual([original]);

    value(approve(store.context, pending.factId));
    expect(ask("deploy").facts.map((entry) => entry.fact.id)).toEqual([pending.factId]);
  });

  it("records which client received each card", () => {
    const first = card("deploy on fridays");
    const second = card("deploy with pnpm");
    const unrelated = card("coffee without sugar");
    const at = store.isoNow();
    ask("deploy");
    store.advance(DAY_MS);
    ask("pnpm", { client: "cursor", channel: "hook" });
    expect(
      store.database.all("SELECT fact_id, client, channel, used_at FROM fact_uses ORDER BY rowid"),
    ).toEqual(
      expect.arrayContaining([
        { fact_id: first, client: "claude-code", channel: "mcp", used_at: at },
        { fact_id: second, client: "claude-code", channel: "mcp", used_at: at },
        { fact_id: second, client: "cursor", channel: "hook", used_at: store.isoNow() },
      ]),
    );
    expect(store.count("SELECT count(*) AS n FROM fact_uses")).toBe(3);
    expect(store.fact(second)).toMatchObject({ useCount: 2, lastUsedAt: store.isoNow() });
    expect(store.fact(first)).toMatchObject({ useCount: 1, lastUsedAt: at });
    expect(store.fact(unrelated)).toMatchObject({ useCount: 0, lastUsedAt: null });
  });

  it("records no use for a card the budget left out", () => {
    for (let index = 0; index < 10; index++) card(`deploy note ${String(index)}`);
    const recalled = ask("deploy", { budgetTokens: 40 });
    expect(store.count("SELECT count(*) AS n FROM fact_uses")).toBe(recalled.facts.length);
  });

  it("adds no version and keeps updated_at when it records a use", () => {
    const factId = card("deploy");
    const before = store.fact(factId);
    store.advance(DAY_MS);
    ask("deploy");
    expect(store.fact(factId).updatedAt).toBe(before.updatedAt);
    expect(store.count("SELECT count(*) AS n FROM fact_versions")).toBe(0);
  });

  it("keeps to the scope asked for and global cards", () => {
    const global = card("deploy global");
    const mine = value(remember(store.context, typed("deploy mine", { scope: "proj-a" }))).factId;
    value(remember(store.context, typed("deploy theirs", { scope: "proj-b" })));
    expect(new Set(ask("deploy", { scope: "proj-a" }).facts.map((entry) => entry.fact.id))).toEqual(
      new Set([global, mine]),
    );
    expect(ask("deploy").facts).toHaveLength(3);
  });

  it("returns nothing, without an error, for a query with no words", () => {
    card("deploy");
    expect(ask("?! ... --")).toEqual({ facts: [], budgetTokens: 1000, usedTokens: 0, omitted: 0 });
  });

  it("reads FTS5 syntax in a query as plain words", () => {
    const factId = card("near the door");
    expect(ask('NEAR("door" OR *) col:near').facts.map((entry) => entry.fact.id)).toEqual([factId]);
  });
});

describe("ranking", () => {
  it("ranks a closer match above a weaker one", () => {
    card("we sometimes talk about coffee and deploy days");
    const close = card("deploy days");
    expect(ask("deploy days").facts[0]?.fact.id).toBe(close);
  });

  it("ranks an approved rule above a fact that matches as well", () => {
    card("deploy friday");
    const rule = value(remember(store.context, typed("deploy monday", { kind: "rule" }))).factId;
    value(approve(store.context, rule));
    expect(ask("deploy").facts[0]?.fact.id).toBe(rule);
  });

  it("ranks the more recently confirmed card first when the match is the same", () => {
    const older = card("deploy alpha");
    store.advance(200 * DAY_MS);
    const newer = card("deploy bravo");
    expect(ask("deploy").facts.map((entry) => entry.fact.id)).toEqual([newer, older]);
    expect(older < newer).toBe(true);
  });

  it("ranks a card used more often first when everything else is the same", () => {
    const used = card("deploy alpha");
    const unused = card("deploy bravo");
    for (let use = 0; use < 20; use++) ask("alpha");
    expect(ask("deploy", { maxCards: 1 }).facts[0]?.fact.id).toBe(used);
    expect(unused > used).toBe(true);
  });

  it("ranks a long card sharing the topic word above a short card sharing only function words", () => {
    const topical = card(
      "the office machine on the third floor makes a strong espresso every morning before standup",
    );
    card("can you do that for me");
    expect(ask("can you suggest some ideas that would go with espresso").facts[0]?.fact.id).toBe(
      topical,
    );
  });

  it("puts the newer card first on an exact tie", () => {
    const older = card("deploy alpha");
    const newer = card("deploy bravo");
    expect(ask("deploy").facts.map((entry) => entry.fact.id)).toEqual([newer, older]);
  });
});

describe("recall input", () => {
  it.each([
    ["an empty query", { query: "  " }, { kind: "invalid-query", reason: "empty" }],
    [
      "a query over the limit",
      { query: "a".repeat(RECALL_PARAMS.maxQueryChars + 1) },
      { kind: "invalid-query", reason: "too-long" },
    ],
    ["a zero budget", { budgetTokens: 0 }, { kind: "invalid-budget" }],
    ["a fractional budget", { budgetTokens: 1.5 }, { kind: "invalid-budget" }],
    [
      "a budget over the cap",
      { budgetTokens: RECALL_PARAMS.maxBudgetTokens + 1 },
      { kind: "invalid-budget" },
    ],
    ["zero cards", { maxCards: 0 }, { kind: "invalid-max-cards" }],
    ["a client name with spaces", { client: "claude code" }, { kind: "invalid-client" }],
  ])("refuses %s", (_, overrides, error) => {
    card("deploy");
    const outcome = recall(store.context, {
      query: "deploy",
      client: "claude-code",
      channel: "mcp",
      ...overrides,
      layer: ME_ONLY,
    });
    expect(outcome).toEqual({ kind: "error", error });
    expect(store.count("SELECT count(*) AS n FROM fact_uses")).toBe(0);
  });

  it("accepts a query at the length limit", () => {
    card("deploy");
    const query = `deploy ${"a".repeat(RECALL_PARAMS.maxQueryChars - 7)}`;
    expect(ask(query).facts).toHaveLength(1);
  });

  it("returns a store failure as a value and records nothing", () => {
    const factId = card("deploy");
    store.write(
      "CREATE TRIGGER uses_refused BEFORE INSERT ON fact_uses BEGIN SELECT RAISE(ABORT, 'no'); END",
    );
    const outcome = recall(store.context, {
      query: "deploy",
      client: "claude-code",
      channel: "mcp",
      layer: ME_ONLY,
    });
    expect(outcome.kind === "error" && outcome.error.kind).toBe("store");
    expect(store.fact(factId).useCount).toBe(0);
  });
});
