// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Recall ranks with statistics of the cards the session can see, never of
// the whole index (docs/memory-design.md A10 and section 9). If hidden cards
// counted, an AI could save two cards of its own, recall them, and learn from
// their order whether a card it cannot see uses a word.

import { afterEach, describe, expect, it } from "vitest";
import { pause } from "../../../src/memory/lifecycle.js";
import { createProject, type Project } from "../../../src/memory/projects.js";
import { recall } from "../../../src/memory/recall.js";
import { remember } from "../../../src/memory/remember.js";
import { ME_ONLY, type SessionLayer } from "../../../src/memory/visible.js";
import {
  searchTrigramIndex,
  searchWordsIndex,
  type SearchFilter,
} from "../../../src/search/fts.js";
import { inferred, openTestStore, typed, value, type TestStore } from "./write-context.js";

const opened: TestStore[] = [];

afterEach(() => {
  for (const store of opened.splice(0)) store.close();
});

interface Seeded {
  readonly store: TestStore;
  readonly inMine: SessionLayer;
}

/**
 * A store with the same visible cards each time: the probe from the attack,
 * one card with the word to test and one with a word nobody uses. With
 * `hidden`, it also holds cards the session in project Mine cannot see, every
 * one with the query words: a secret project's, another project's, a pending
 * and a paused one.
 */
function seededStore(visible: "project" | "me-only", hidden: boolean): Seeded {
  const store = openTestStore();
  opened.push(store);
  const make = (name: string, isSecret: boolean): Project =>
    value(
      createProject(store.context, {
        name,
        secret: isSecret,
        privateWords: [],
        folder: `/work/${name}`,
      }),
    );
  const mine = make("Mine", false);
  const other = make("Other", false);
  const secret = make("Hidden", true);
  const card = (text: string, projectId: string | null): string =>
    value(remember(store.context, typed(text, { projectId }))).factId;

  const mineId = visible === "project" ? mine.id : null;
  card("Codename zorvex notes", null);
  card("Codename qplumt notes", mineId);
  card("A longer card about the release plan and the zorvex budget", mineId);
  if (hidden) {
    card("zorvex zorvex is the client of the secret project", secret.id);
    card("zorvex launch date for the other project", other.id);
    value(remember(store.context, inferred("zorvex might be a codename", { projectId: mine.id })));
    const paused = card("zorvex qplumt paused note", mine.id);
    value(pause(store.context, { factId: paused, actor: "user" }));
  }
  return { store, inMine: { kind: "project", projectId: mine.id } };
}

function ranking(
  store: TestStore,
  layer: SessionLayer,
  query: string,
): readonly (readonly [string, number])[] {
  const recalled = value(
    recall(store.context, { query, client: "claude-code", channel: "mcp", layer }),
  );
  return recalled.facts.map((entry) => [entry.fact.text, entry.score] as const);
}

describe("recall ranking and hidden cards", () => {
  it("ranks a visible query the same with and without hidden cards that hold its words", () => {
    const without = seededStore("project", false);
    const withHidden = seededStore("project", true);
    const expected = ranking(without.store, without.inMine, "zorvex qplumt");
    expect(expected.length).toBe(3);

    expect(ranking(withHidden.store, withHidden.inMine, "zorvex qplumt")).toEqual(expected);
  });

  it("ranks a Me-only session the same with and without hidden cards", () => {
    const without = seededStore("me-only", false);
    const withHidden = seededStore("me-only", true);
    const expected = ranking(without.store, ME_ONLY, "zorvex qplumt");
    expect(expected.length).toBe(3);

    expect(ranking(withHidden.store, ME_ONLY, "zorvex qplumt")).toEqual(expected);
  });

  it("scores each index the same with and without hidden cards", () => {
    const scores = ({ store, inMine }: Seeded): unknown => {
      const filter: SearchFilter = { layer: inMine, scope: null };
      const scored = [
        searchWordsIndex(store.database, ["zorvex", "qplumt"], filter),
        searchTrigramIndex(store.database, ["zor", "orv", "rve", "vex", "qpl"], filter),
      ];
      // Ids differ between the two stores; the order of the texts must not.
      return scored.map((list) =>
        list.map((entry) => [store.fact(entry.factId).text, entry.score]),
      );
    };

    expect(scores(seededStore("project", true))).toEqual(scores(seededStore("project", false)));
  });
});

describe("recall ranking and uses in other sessions", () => {
  /** Two Me cards that score the same for "zorvex", and the projects that can see them. */
  function twinStore(): {
    readonly store: TestStore;
    readonly secret: SessionLayer;
    readonly mine: SessionLayer;
  } {
    const store = openTestStore();
    opened.push(store);
    const project = (name: string, secret: boolean): SessionLayer => ({
      kind: "project",
      projectId: value(
        createProject(store.context, { name, secret, privateWords: [], folder: `/work/${name}` }),
      ).id,
    });
    const secret = project("Hidden", true);
    const mine = project("Mine", false);
    value(remember(store.context, typed("zorvex alpha note")));
    value(remember(store.context, typed("zorvex bravo note")));
    return { store, secret, mine };
  }

  /** Recalls only the alpha card, `times` times, from `layer`. */
  function useAlpha(store: TestStore, layer: SessionLayer, times: number): void {
    for (let use = 0; use < times; use++) {
      value(
        recall(store.context, {
          query: "alpha",
          client: "claude-code",
          channel: "mcp",
          layer,
        }),
      );
    }
  }

  it("does not let a secret project's searches move a Me card up in another session", () => {
    const quiet = twinStore();
    const used = twinStore();
    useAlpha(used.store, used.secret, 20);

    for (const layer of [ME_ONLY, used.mine]) {
      expect(ranking(used.store, layer, "zorvex")).toEqual(
        ranking(quiet.store, layer.kind === "project" ? quiet.mine : ME_ONLY, "zorvex"),
      );
    }
  });

  it("still ranks a card higher that the session's own layer used more", () => {
    const { store, mine } = twinStore();
    useAlpha(store, mine, 20);

    const [first, second] = ranking(store, mine, "zorvex");
    expect(first?.[0]).toBe("zorvex alpha note");
    expect(Number(first?.[1])).toBeGreaterThan(Number(second?.[1]));
  });
});

describe("scores when every card is visible", () => {
  it("match FTS5 bm25() over the same cards", () => {
    const store = openTestStore();
    opened.push(store);
    const card = (text: string): void => {
      value(remember(store.context, typed(text)));
    };
    card("deploy deploy deploy");
    card("deploy once among a lot of other words in this card");
    card("café latte with pnpm");
    card("hello world");
    const filter: SearchFilter = { layer: ME_ONLY, scope: null };

    for (const [table, terms, search] of [
      ["facts_fts_words", ["deploy", "pnpm", "cafe"], searchWordsIndex],
      ["facts_fts_trigram", ["dep", "pnp", "llo"], searchTrigramIndex],
    ] as const) {
      const rows = store.database.all(
        `SELECT fact_id, bm25(${table}) AS rank FROM ${table} WHERE ${table} MATCH ?
         ORDER BY rank, fact_id DESC`,
        [terms.map((term) => `"${term}"`).join(" OR ")],
      );
      const best = Number(rows[0]?.rank);
      const expected = rows.map((row) => [row.fact_id, Number(row.rank) / best]);
      const actual = search(store.database, terms, filter).map((entry) => [
        entry.factId,
        entry.score,
      ]);
      expect(actual.map(([factId]) => factId)).toEqual(expected.map(([factId]) => factId));
      actual.forEach(([, score], index) => {
        expect(score).toBeCloseTo(Number(expected[index]?.[1]), 12);
      });
    }
  });
});
