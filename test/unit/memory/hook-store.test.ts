// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The store side of the Claude Code hooks (docs/memory-design.md A11,
// sections 2 and 4) and their AI-visible producer.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  pinnedRules,
  recentPromptsSummary,
  recordHookRun,
  recordPrompt,
} from "../../../src/memory/hook-store.js";
import { remember } from "../../../src/memory/remember.js";
import { ME_ONLY, readAiVisibleFact } from "../../../src/memory/visible.js";
import { HOUR_MS, openTestStore, typed, type TestStore } from "./write-context.js";

let store: TestStore;
const meOnly = (): typeof ME_ONLY => ME_ONLY;

beforeEach(() => {
  store = openTestStore();
});

afterEach(() => {
  store.close();
});

function card(text: string, kind: "rule" | "fact" = "rule"): string {
  const outcome = remember(store.context, typed(text, { kind }));
  if (outcome.kind !== "ok") throw new Error("remember failed");
  return outcome.value.factId;
}

describe("readAiVisibleFact", () => {
  it("returns a current card", () => {
    const factId = card("We use pnpm.", "fact");
    expect(readAiVisibleFact(store.database, ME_ONLY, factId)?.text).toBe("We use pnpm.");
  });

  it("returns nothing for a hidden card, the same as for a missing one", () => {
    const pendingId = card("Always deploy on Fridays.");
    expect(readAiVisibleFact(store.database, ME_ONLY, pendingId)).toBeUndefined();
    expect(
      readAiVisibleFact(store.database, ME_ONLY, "01JZZZZZZZZZZZZZZZZZZZZZZZ"),
    ).toBeUndefined();
  });
});

describe("pinnedRules", () => {
  it("returns only current pinned rules without a label, oldest first", () => {
    const first = card("Rule one.");
    const second = card("Rule two.");
    const unpinned = card("Rule three.");
    const pending = card("Rule four.");
    const labelled = card("Rule five.");
    const fact = card("A pinned fact.", "fact");
    store.write("UPDATE facts SET status = 'current', pinned = 1 WHERE id IN (?, ?)", [
      first,
      second,
    ]);
    store.write("UPDATE facts SET status = 'current' WHERE id = ?", [unpinned]);
    store.write("UPDATE facts SET pinned = 1 WHERE id IN (?, ?)", [pending, fact]);
    store.write(
      "UPDATE facts SET status = 'current', pinned = 1, label = 'unconfirmed' WHERE id = ?",
      [labelled],
    );
    expect(pinnedRules(store.database, ME_ONLY).map((rule) => rule.id)).toEqual([first, second]);
  });
});

describe("recordHookRun", () => {
  it("writes an error run with its code and no uses", () => {
    const outcome = recordHookRun(store.context, {
      outcome: "error",
      source: "compact",
      errorCode: "db-read",
    });
    expect(outcome.kind).toBe("ok");
    expect(
      store.database.all("SELECT source, outcome, rules_sent, error_code FROM hook_runs"),
    ).toEqual([{ source: "compact", outcome: "error", rules_sent: 0, error_code: "db-read" }]);
    expect(store.count("SELECT count(*) AS n FROM fact_uses")).toBe(0);
  });

  it("does not add a version when it records a use", () => {
    const ruleId = card("Rule one.");
    store.write("UPDATE facts SET status = 'current', pinned = 1 WHERE id = ?", [ruleId]);
    const versions = store.count("SELECT count(*) AS n FROM fact_versions");
    recordHookRun(store.context, {
      outcome: "ok",
      source: "compact",
      layer: ME_ONLY,
      sentIds: [ruleId],
      leftOut: 0,
    });
    expect(store.count("SELECT count(*) AS n FROM fact_versions")).toBe(versions);
    expect(store.fact(ruleId).useCount).toBe(1);
  });
});

describe("recordPrompt", () => {
  it("keeps the prompt with obvious secrets redacted", () => {
    const outcome = recordPrompt(
      store.context,
      {
        sessionId: "s1",
        // The fake token is split so the pre-commit secret scanner does not flag it.
        text: `deploy with AKIAIOSFODNN7EXAMPLE and ${["ghp_", "A1b2C3d4E5f6G7h8I9j0", "K1l2M3n4O5p6Q7r8"].join("")}`,
      },
      meOnly,
    );
    expect(outcome.kind).toBe("ok");
    expect(store.database.all("SELECT text FROM recent_prompts")).toEqual([
      { text: "deploy with [redacted] and [redacted]" },
    ]);
  });

  it("keeps the whole prompt past a NUL, which node:sqlite in Node 22 would cut", () => {
    recordPrompt(store.context, { sessionId: "s1", text: "deploy\u0000 on Fridays" }, meOnly);
    expect(store.database.all("SELECT text FROM recent_prompts")).toEqual([
      { text: "deploy on Fridays" },
    ]);
  });
});

describe("recentPromptsSummary", () => {
  it("reports no rows and no oldest time for an empty table", () => {
    expect(recentPromptsSummary(store.database)).toEqual({ count: 0, oldestAt: null });
  });

  it("reports the row count and when the oldest row was recorded", () => {
    const first = store.isoNow();
    recordPrompt(store.context, { sessionId: "s1", text: "first prompt" }, meOnly);
    store.advance(HOUR_MS);
    recordPrompt(store.context, { sessionId: "s2", text: "second prompt" }, meOnly);
    expect(recentPromptsSummary(store.database)).toEqual({ count: 2, oldestAt: first });
  });
});
