// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Transliteration aliases (aliases.ts) must not change recall on a store of
// English cards only: the Thai terms they add match none of them.

import { afterEach, describe, expect, it, vi } from "vitest";
import { ME_ONLY } from "../../../src/memory/visible.js";
import { recall } from "../../../src/memory/recall.js";
import { remember } from "../../../src/memory/remember.js";
import { aliasTerms } from "../../../src/search/aliases.js";
import type * as AliasesModule from "../../../src/search/aliases.js";
import { openTestStore, typed, value, type TestStore } from "./write-context.js";

const aliasSwitch = vi.hoisted(() => ({ enabled: true }));

vi.mock("../../../src/search/aliases.js", async (importOriginal) => {
  const original = await importOriginal<typeof AliasesModule>();
  return {
    ...original,
    aliasTerms: (foldedQuery: string): readonly string[] =>
      aliasSwitch.enabled ? original.aliasTerms(foldedQuery) : [],
  };
});

const ENGLISH_CARDS = [
  "deploy to staging every friday",
  "run the test build before each release",
  "the version log lives in CHANGELOG.md",
  "build with pnpm, never npm",
  "test files sit next to the code",
  "deploy needs the release token",
];

const QUERIES = ["deploy", "test build", "version log"];

const stores: TestStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  aliasSwitch.enabled = true;
});

/**
 * Recall on a fresh store of the English cards. Each call gets its own
 * store, since recall records uses and uses change the ranking. The injected
 * clock and id source give both stores the same card ids.
 */
function recalledIds(query: string, aliases: boolean): readonly string[] {
  const store = openTestStore();
  stores.push(store);
  for (const text of ENGLISH_CARDS) value(remember(store.context, typed(text)));
  aliasSwitch.enabled = aliases;
  const recalled = value(
    recall(store.context, { query, client: "claude-code", channel: "mcp", layer: ME_ONLY }),
  );
  return recalled.facts.map((entry) => entry.fact.id);
}

describe("recall on English cards with aliases", () => {
  it.each(QUERIES)("returns the same cards in the same order for %s", (query) => {
    expect(aliasTerms(query)).not.toEqual([]);
    const withAliases = recalledIds(query, true);
    expect(withAliases).not.toEqual([]);
    expect(withAliases).toEqual(recalledIds(query, false));
  });
});
