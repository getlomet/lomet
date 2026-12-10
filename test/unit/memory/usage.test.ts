// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The usage page: counts measured from brain.db,
// and the eval results document read apart from them.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pause } from "../../../src/memory/lifecycle.js";
import { approve, pin } from "../../../src/memory/lifecycle.js";
import { remember } from "../../../src/memory/remember.js";
import { measureUsage, parseEvalResults } from "../../../src/memory/usage.js";
import { inferred, openTestStore, typed, value, type TestStore } from "./write-context.js";

let store: TestStore;

beforeEach(() => {
  store = openTestStore();
});

afterEach(() => {
  store.close();
});

function use(factId: string, client: string, channel: string, usedAt: string): void {
  store.write("INSERT INTO fact_uses (fact_id, client, channel, used_at) VALUES (?, ?, ?, ?)", [
    factId,
    client,
    channel,
    usedAt,
  ]);
}

function hookRun(id: string, source: string, at: string, errorCode: string | null): void {
  store.write(
    "INSERT INTO hook_runs (id, at, source, outcome, rules_sent, error_code) VALUES (?, ?, ?, ?, 0, ?)",
    [id, at, source, errorCode === null ? "ok" : "error", errorCode],
  );
}

describe("measureUsage", () => {
  it("counts nothing in an empty store and lists every hook source as not run", () => {
    expect(measureUsage(store.database)).toEqual({
      cardsByStatus: {
        current: 0,
        unclear: 0,
        pending: 0,
        paused: 0,
        rejected: 0,
        superseded: 0,
        archived: 0,
      },
      pinnedRules: 0,
      clients: [],
      hookRuns: [
        { source: "startup", ok: 0, failed: 0, last: null },
        { source: "resume", ok: 0, failed: 0, last: null },
        { source: "clear", ok: 0, failed: 0, last: null },
        { source: "compact", ok: 0, failed: 0, last: null },
      ],
    });
  });

  it("counts cards by status and the pinned rules in use", () => {
    const rule = value(
      remember(store.context, typed("Never push to main", { kind: "rule" })),
    ).factId;
    value(approve(store.context, rule));
    value(pin(store.context, rule));
    const paused = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    value(pause(store.context, { factId: paused, actor: "user" }));
    value(remember(store.context, typed("The team uses pnpm")));
    value(remember(store.context, inferred("The user likes tabs")));
    const measured = measureUsage(store.database);
    expect([measured.cardsByStatus, measured.pinnedRules]).toEqual([
      {
        current: 2,
        unclear: 0,
        pending: 1,
        paused: 1,
        rejected: 0,
        superseded: 0,
        archived: 0,
      },
      1,
    ]);
  });

  it("does not count a labelled pinned rule, which the hook does not send", () => {
    const sent = value(
      remember(store.context, typed("Never push to main", { kind: "rule" })),
    ).factId;
    value(approve(store.context, sent));
    value(pin(store.context, sent));
    const labelled = value(
      remember(store.context, typed("Always squash merges", { kind: "rule" })),
    ).factId;
    store.write(
      "UPDATE facts SET status = 'current', pinned = 1, label = 'unconfirmed' WHERE id = ?",
      [labelled],
    );
    expect(measureUsage(store.database).pinnedRules).toBe(1);
  });

  it("counts recalls per client as distinct send times, and cards sent per row", () => {
    const first = value(remember(store.context, typed("First"))).factId;
    const second = value(remember(store.context, typed("Second"))).factId;
    use(first, "claude-code", "mcp", "2026-11-26T01:00:00.000Z");
    use(second, "claude-code", "mcp", "2026-11-26T01:00:00.000Z");
    use(first, "claude-code", "mcp", "2026-11-26T02:00:00.000Z");
    use(first, "claude-code", "hook", "2026-11-26T00:30:00.000Z");
    use(first, "aider", "mcp", "2026-11-25T09:00:00.000Z");
    expect(measureUsage(store.database).clients).toEqual([
      {
        client: "aider",
        channel: "mcp",
        sends: 1,
        cardsSent: 1,
        lastUsedAt: "2026-11-25T09:00:00.000Z",
      },
      {
        client: "claude-code",
        channel: "mcp",
        sends: 2,
        cardsSent: 3,
        lastUsedAt: "2026-11-26T02:00:00.000Z",
      },
      {
        client: "claude-code",
        channel: "hook",
        sends: 1,
        cardsSent: 1,
        lastUsedAt: "2026-11-26T00:30:00.000Z",
      },
    ]);
  });

  it("counts hook runs per source with the last run and its error code", () => {
    hookRun("H1", "compact", "2026-11-26T01:00:00.000Z", null);
    hookRun("H2", "compact", "2026-11-26T02:00:00.000Z", "db-busy");
    hookRun("H3", "startup", "2026-11-26T00:00:00.000Z", null);
    const runs = measureUsage(store.database).hookRuns;
    expect(runs.filter((run) => run.last !== null)).toEqual([
      {
        source: "startup",
        ok: 1,
        failed: 0,
        last: { outcome: "ok", at: "2026-11-26T00:00:00.000Z" },
      },
      {
        source: "compact",
        ok: 1,
        failed: 1,
        last: { outcome: "error", at: "2026-11-26T02:00:00.000Z", errorCode: "db-busy" },
      },
    ]);
  });
});

const SHA = "a".repeat(64);

function resultsDocument(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "lomet-eval-results",
    generatedAt: "2026-11-20T10:00:00.000Z",
    retrievalOnly: true,
    lock: { datasetSha256: SHA, configSha256: "c", bundleSha256: "b" },
    baselines: { claim: "bm25", floor: "plain-files" },
    results: [
      {
        retriever: "plain-files",
        counts: { questions: 500, scored: 470 },
        means: { session: { recall5: 0.5 }, turn: null, contextTokens: 10 },
        questions: [],
      },
      {
        retriever: "bm25",
        counts: { questions: 500, scored: 470 },
        means: { session: { recall5: 0.7123 }, turn: null, contextTokens: 10 },
        questions: [],
      },
      {
        retriever: "lomet",
        counts: { questions: 500, scored: 0 },
        means: { session: null, turn: null, contextTokens: null },
        questions: [],
      },
    ],
    ...overrides,
  };
}

describe("parseEvalResults", () => {
  it("reads the session Recall@5 of each retriever and names the baseline and the floor", () => {
    expect(parseEvalResults(JSON.stringify(resultsDocument()))).toEqual({
      kind: "ok",
      results: {
        generatedAt: "2026-11-20T10:00:00.000Z",
        datasetSha256: SHA,
        scores: [
          { retriever: "plain-files", role: "floor", scored: 470, sessionRecall5: 0.5 },
          { retriever: "bm25", role: "claim-baseline", scored: 470, sessionRecall5: 0.7123 },
          { retriever: "lomet", role: "other", scored: 0, sessionRecall5: null },
        ],
      },
    });
  });

  it("calls text that is not JSON not-json and keeps the cause", () => {
    const parsed = parseEvalResults("{");
    expect(parsed.kind === "invalid" && parsed.problem.kind).toBe("not-json");
    expect(
      parsed.kind === "invalid" && "cause" in parsed.problem && parsed.problem.cause,
    ).toBeInstanceOf(SyntaxError);
  });

  it.each([
    ["an array", []],
    ["another kind of document", resultsDocument({ kind: "lomet-thai-results" })],
    ["a run that was not retrieval only", resultsDocument({ retrievalOnly: false })],
    ["a time that is not a date", resultsDocument({ generatedAt: "yesterday" })],
    ["a dataset hash that is not sha256", resultsDocument({ lock: { datasetSha256: "abc" } })],
    ["no lock", resultsDocument({ lock: null })],
    ["no baselines", resultsDocument({ baselines: null })],
    ["a baseline name that is not text", resultsDocument({ baselines: { claim: 1, floor: "x" } })],
    ["results that are not a list", resultsDocument({ results: {} })],
    ["a result without a retriever", resultsDocument({ results: [{ counts: {}, means: {} }] })],
    [
      "a scored count that is not a count",
      resultsDocument({
        results: [{ retriever: "x", counts: { scored: -1 }, means: { session: null } }],
      }),
    ],
    [
      "no means",
      resultsDocument({ results: [{ retriever: "x", counts: { scored: 1 }, means: null }] }),
    ],
    [
      "a recall above 1",
      resultsDocument({
        results: [{ retriever: "x", counts: { scored: 1 }, means: { session: { recall5: 1.5 } } }],
      }),
    ],
    [
      "a session score that is not an object",
      resultsDocument({
        results: [{ retriever: "x", counts: { scored: 1 }, means: { session: 0.5 } }],
      }),
    ],
  ])("refuses %s as wrong-shape", (_name, document) => {
    expect(parseEvalResults(JSON.stringify(document))).toEqual({
      kind: "invalid",
      problem: { kind: "wrong-shape" },
    });
  });
});
