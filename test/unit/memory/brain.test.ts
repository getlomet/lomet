// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { afterEach, describe, expect, it } from "vitest";
import { ME_ONLY } from "../../../src/memory/visible.js";
import { err } from "../../../src/core/result.js";
import { createBrain, type Brain } from "../../../src/memory/brain.js";
import { remember } from "../../../src/memory/remember.js";
import { openTestStore, typed, value, type TestStore } from "./write-context.js";

let store: TestStore;
afterEach(() => {
  store.close();
});

function brainOn(testStore: TestStore, afterWrite: () => void = () => undefined): Brain {
  return createBrain({
    ...testStore.context,
    currentSession: () => ({ kind: "layer", layer: ME_ONLY }),
    afterWrite,
  });
}

describe("createBrain", () => {
  it("throws for a client name that is not a plain name, since the server checks it", () => {
    store = openTestStore();
    const brain = brainOn(store);
    const client = "has space";
    expect(() => brain.recall(client, { query: "x" })).toThrow(/plain name/u);
    expect(() => brain.expand(client, "x")).toThrow(/plain name/u);
    expect(() => brain.forget(client, "x")).toThrow(/plain name/u);
    expect(() =>
      brain.remember(client, {
        text: "x",
        kind: "fact",
        origin: "ai_inferred",
        quote: null,
        sourceRef: null,
      }),
    ).toThrow(/plain name/u);
  });

  it("returns a pending card without its id", () => {
    store = openTestStore();
    const saved = brainOn(store).remember("claude-code", {
      text: "Maybe likes tea",
      kind: "fact",
      origin: "ai_inferred",
      quote: null,
      sourceRef: null,
    });
    expect(saved).toEqual({ kind: "ok", value: { status: "pending", place: "me" } });
  });

  it("maps an empty correction and a hidden original to typed errors", () => {
    store = openTestStore();
    const brain = brainOn(store);
    const { factId } = value(remember(store.context, typed("Original")));
    const base = { origin: "user_stated", quote: null, sourceRef: null } as const;
    expect(brain.correct("c", { ...base, factId, text: " " })).toEqual({
      kind: "error",
      error: { kind: "empty-text" },
    });
    expect(brain.correct("c", { ...base, factId: "missing", text: "New" })).toEqual({
      kind: "error",
      error: { kind: "not-found" },
    });
  });

  it("reports a store failure as store-failed with the cause kept, for every tool", () => {
    store = openTestStore();
    const { factId } = value(remember(store.context, typed("Busy card")));
    const busy = {
      kind: "sqlite-error",
      errcode: 5,
      errstr: "database is locked",
      message: "database is locked",
    } as const;
    const brain = createBrain({
      ...store.context,
      database: { ...store.database, writeTransaction: () => err(busy) },
      currentSession: () => ({ kind: "layer", layer: ME_ONLY }),
      afterWrite: () => undefined,
    });
    const failed = { kind: "error", error: { kind: "store-failed", cause: busy } };
    const input = { text: "x", origin: "user_stated", quote: null, sourceRef: null } as const;
    expect(brain.remember("c", { ...input, kind: "fact" })).toEqual(failed);
    expect(brain.correct("c", { ...input, factId })).toEqual(failed);
    expect(brain.recall("c", { query: "busy" })).toEqual(failed);
    expect(brain.expand("c", factId)).toEqual(failed);
    expect(brain.forget("c", factId)).toEqual(failed);
  });

  it("calls afterWrite once per committed change and never for reads", () => {
    store = openTestStore();
    let writes = 0;
    const brain = brainOn(store, () => {
      writes++;
    });
    const { factId } = value(remember(store.context, typed("Counted")));
    brain.recall("c", { query: "counted" });
    brain.expand("c", factId);
    expect(writes).toBe(0);
    brain.forget("c", factId);
    expect(writes).toBe(1);
    brain.forget("c", factId);
    expect(writes).toBe(1);
  });
});
