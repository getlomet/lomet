// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The producer of AiVisibleFact (docs/memory-design.md section 4): it reads
// the ai_visible_facts view, which holds current cards and nothing else.

import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FACT_STATUSES } from "../../../src/memory/types.js";
import { listVisibleFacts, ME_ONLY, visibleFactsByIds } from "../../../src/memory/visible.js";
import { insertCard, seededIds } from "./seed-cards.js";
import { openTestStore, type TestStore } from "./write-context.js";

let store: TestStore;

beforeEach(() => {
  store = openTestStore();
});

afterEach(() => {
  store.close();
});

/** One card of every status, keyed by status. */
function oneOfEach(): ReadonlyMap<string, string> {
  const ids = seededIds(7);
  return new Map(
    FACT_STATUSES.map((status) => [
      status,
      insertCard(store.database, ids, { text: `card ${status}`, status }),
    ]),
  );
}

describe("the AI-visible views", () => {
  it("define ai_visible_layers as the current cards of every layer and nothing else", () => {
    expect(
      store.database.get("SELECT sql FROM sqlite_master WHERE name = 'ai_visible_layers'"),
    ).toEqual({
      sql: "CREATE VIEW ai_visible_layers AS SELECT * FROM facts WHERE status = 'current'",
    });
  });

  it("keep ai_visible_facts, which an older build reads, to current Me cards", () => {
    expect(
      store.database.get("SELECT sql FROM sqlite_master WHERE name = 'ai_visible_facts'"),
    ).toEqual({
      sql: "CREATE VIEW ai_visible_facts AS\n  SELECT * FROM facts WHERE status = 'current' AND project_id IS NULL",
    });
  });
});

describe("listVisibleFacts", () => {
  it("returns only current cards, oldest first", () => {
    const byStatus = oneOfEach();
    const ids = seededIds(8);
    const later = insertCard(store.database, ids, { text: "later", status: "current" });
    expect(listVisibleFacts(store.database, ME_ONLY).map((fact) => fact.id)).toEqual([
      byStatus.get("current"),
      later,
    ]);
  });

  it("returns every field of the card", () => {
    const byStatus = oneOfEach();
    const [fact] = listVisibleFacts(store.database, ME_ONLY);
    expect(fact).toEqual(store.fact(byStatus.get("current") ?? ""));
  });
});

describe("visibleFactsByIds", () => {
  it("keeps the order asked for and leaves out hidden and missing ids alike", () => {
    const byStatus = oneOfEach();
    const ids = seededIds(9);
    const other = insertCard(store.database, ids, { text: "other", status: "current" });
    const asked = [other, ...byStatus.values(), "01JDQ00000000000000000MISS"];
    expect(visibleFactsByIds(store.database, ME_ONLY, asked).map((fact) => fact.id)).toEqual([
      other,
      byStatus.get("current"),
    ]);
  });

  it("returns nothing for no ids", () => {
    oneOfEach();
    expect(visibleFactsByIds(store.database, ME_ONLY, [])).toEqual([]);
  });
});

describe("the choke point in src", () => {
  // Every other module gets cards for the AI through visible.ts. Search
  // filters by the view through visible.ts's AI_VISIBLE_VIEW constant, so
  // only visible.ts and the migration that creates the view spell its name.
  it("names the ai_visible_facts view only in visible.ts and the migration", () => {
    const srcRoot = path.resolve(import.meta.dirname, "../../../src");
    const naming = fs
      .readdirSync(srcRoot, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .filter((file) =>
        fs.readFileSync(path.join(srcRoot, file), "utf8").includes("ai_visible_facts"),
      )
      .map((file) => file.split(path.sep).join("/"))
      .sort();
    expect(naming).toEqual(["memory/visible.ts", "store/migrations.ts"]);
  });
});
