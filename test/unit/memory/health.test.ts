// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The health reads behind `lomet view` and `lomet doctor`: hook runs
// with the last failure, pinned rules an AI client paused, and the purge_gate
// the sweep cleared.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ME_ONLY } from "../../../src/memory/visible.js";
import {
  aiPausedPinnedRules,
  hookHealth,
  purgeGateClearedAt,
  sqliteVersion,
} from "../../../src/memory/health.js";
import { approve, pause, pin, resume } from "../../../src/memory/lifecycle.js";
import { undo } from "../../../src/memory/ops.js";
import { remember } from "../../../src/memory/remember.js";
import { sweep } from "../../../src/memory/sweep.js";
import { openTestStore, typed, value, type TestStore, LIBRARY_UNDO } from "./write-context.js";

let store: TestStore;

beforeEach(() => {
  store = openTestStore();
});

afterEach(() => {
  store.close();
});

function hookRun(id: string, source: string, at: string, errorCode: string | null): void {
  store.write(
    "INSERT INTO hook_runs (id, at, source, outcome, rules_sent, error_code) VALUES (?, ?, ?, ?, 0, ?)",
    [id, at, source, errorCode === null ? "ok" : "error", errorCode],
  );
}

function pinnedRule(text: string): string {
  const factId = value(remember(store.context, typed(text, { kind: "rule" }))).factId;
  value(approve(store.context, factId));
  value(pin(store.context, factId));
  return factId;
}

describe("hookHealth", () => {
  it("keeps the last failure of a source when a later run worked", () => {
    hookRun("h1", "compact", "2026-11-26T01:00:00.000Z", "db-rules");
    hookRun("h2", "compact", "2026-11-26T02:00:00.000Z", null);
    const compact = hookHealth(store.database).find((health) => health.source === "compact");
    expect(compact).toEqual({
      source: "compact",
      ok: 1,
      failed: 1,
      last: { outcome: "ok", at: "2026-11-26T02:00:00.000Z" },
      lastFailure: { at: "2026-11-26T01:00:00.000Z", errorCode: "db-rules" },
    });
  });

  it("has no last failure for a source that never failed", () => {
    hookRun("h1", "startup", "2026-11-26T01:00:00.000Z", null);
    expect(hookHealth(store.database).map((health) => health.lastFailure)).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });
});

describe("aiPausedPinnedRules", () => {
  it("lists a pinned rule an AI client paused, with the undo id of the pause", () => {
    const rule = pinnedRule("Never push to main");
    store.advance(1000);
    const paused = value(
      pause(store.context, { factId: rule, actor: "ai:claude-code", layer: ME_ONLY }),
    );
    expect(aiPausedPinnedRules(store.database)).toEqual([
      {
        factId: rule,
        text: "Never push to main",
        client: "claude-code",
        pausedAt: store.isoNow(),
        undoOpId: paused.opId,
      },
    ]);
  });

  it("leaves out a pinned rule the user paused", () => {
    const rule = pinnedRule("Never push to main");
    value(pause(store.context, { factId: rule, actor: "user" }));
    expect(aiPausedPinnedRules(store.database)).toEqual([]);
  });

  it("leaves out a rule the user resumed or an AI pause the user undid", () => {
    const resumed = pinnedRule("Never push to main");
    value(pause(store.context, { factId: resumed, actor: "ai:claude-code", layer: ME_ONLY }));
    value(resume(store.context, resumed));
    const undone = pinnedRule("Run the tests first");
    const paused = value(
      pause(store.context, { factId: undone, actor: "ai:claude-code", layer: ME_ONLY }),
    );
    value(undo(store.context, paused.opId, LIBRARY_UNDO));
    expect(aiPausedPinnedRules(store.database)).toEqual([]);
  });

  it("leaves out a paused card that is not a pinned rule", () => {
    const fact = value(remember(store.context, typed("We deploy on Fridays"))).factId;
    value(pause(store.context, { factId: fact, actor: "ai:claude-code", layer: ME_ONLY }));
    expect(aiPausedPinnedRules(store.database)).toEqual([]);
  });

  it("has no undo id when the pause payload was emptied", () => {
    const rule = pinnedRule("Never push to main");
    const paused = value(
      pause(store.context, { factId: rule, actor: "ai:claude-code", layer: ME_ONLY }),
    );
    store.write("UPDATE ops SET before_json = NULL, after_json = NULL WHERE id = ?", [paused.opId]);
    expect(aiPausedPinnedRules(store.database).map((rule) => rule.undoOpId)).toEqual([null]);
  });
});

describe("purgeGateClearedAt", () => {
  it("is null until the sweep clears a purge_gate row, then gives the time", () => {
    expect(purgeGateClearedAt(store.database)).toBeNull();
    store.write("INSERT INTO purge_gate (token) VALUES (1)");
    value(sweep(store.context));
    expect(purgeGateClearedAt(store.database)).toBe(store.isoNow());
  });
});

describe("sqliteVersion", () => {
  it("reads the SQLite library version", () => {
    expect(sqliteVersion(store.database)).toMatch(/^3\.\d+\.\d+$/u);
  });
});
