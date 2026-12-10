// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Card lifecycle (docs/memory-design.md sections 2 to 4).

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ME_ONLY } from "../../../src/memory/visible.js";
import {
  approve,
  edit,
  pause,
  pin,
  reject,
  resume,
  supersede,
  unpin,
} from "../../../src/memory/lifecycle.js";
import { factVersion } from "../../../src/memory/fact-row.js";
import { confirmDelete, issueDeleteCode } from "../../../src/memory/purge.js";
import { PENDING_ARCHIVE_MS, sweep } from "../../../src/memory/sweep.js";
import { correct, remember, type CorrectInput } from "../../../src/memory/remember.js";
import { ok } from "../../../src/core/result.js";
import { inferred, openTestStore, stated, typed, value, type TestStore } from "./write-context.js";

let store: TestStore;

beforeEach(() => {
  store = openTestStore();
});

afterEach(() => {
  store.close();
});

function typedCard(text: string): string {
  return value(remember(store.context, typed(text))).factId;
}

function searchTexts(factId: string): readonly unknown[] {
  return ["facts_fts_words", "facts_fts_trigram"].map(
    (table) => store.database.get(`SELECT text FROM ${table} WHERE fact_id = ?`, [factId])?.text,
  );
}

function aiCorrection(factId: string, text: string): CorrectInput {
  return {
    factId,
    text,
    origin: "user_stated",
    actor: "ai:claude-code",
    quote: "a quote no prompt holds",
    sourceRef: null,
    layer: ME_ONLY,
  };
}

/** The cards that only status = 'current' lets the AI see (section 4). */
function currentIds(): readonly unknown[] {
  return store.database
    .all("SELECT id FROM facts WHERE status = 'current' ORDER BY id")
    .map((row) => row.id);
}

describe("edit", () => {
  it("edit keeps the previous version and the original episode", () => {
    const remembered = value(remember(store.context, typed("We deploy on Fridays")));
    store.advance(1000);
    value(edit(store.context, { factId: remembered.factId, text: "We deploy on Thursdays\r\n" }));

    const card = store.fact(remembered.factId);
    expect(card).toMatchObject({ text: "We deploy on Thursdays", episodeId: remembered.episodeId });
    expect(
      store.database.all("SELECT version, text, status FROM fact_versions WHERE fact_id = ?", [
        remembered.factId,
      ]),
    ).toEqual([{ version: 1, text: "We deploy on Fridays", status: "current" }]);
    expect(
      store.database.get("SELECT content FROM episodes WHERE id = ?", [remembered.episodeId]),
    ).toEqual({ content: "We deploy on Fridays" });
    // Both indexes hold the folded text (src/search/fts.ts).
    expect(searchTexts(remembered.factId)).toEqual([
      "we deploy on thursdays",
      "we deploy on thursdays",
    ]);
  });

  it("changes the kind and logs a user edit op", () => {
    const factId = typedCard("Tabs over spaces");
    const changed = value(edit(store.context, { factId, kind: "preference" }));
    expect(store.fact(factId).kind).toBe("preference");
    expect(store.database.get("SELECT actor, type FROM ops WHERE id = ?", [changed.opId])).toEqual({
      actor: "user",
      type: "edit",
    });
  });

  // The user is the author, so their edit needs no approve (memory-design section 3).
  it("lets the user make a current card a rule without lomet approve", () => {
    const factId = typedCard("Run the tests before a push");
    value(edit(store.context, { factId, kind: "rule" }));
    expect(store.fact(factId)).toMatchObject({ kind: "rule", status: "current" });
  });

  it("keeps a pending card pending when the user makes it a rule", () => {
    const factId = value(remember(store.context, inferred("Always squash merges"))).factId;
    value(edit(store.context, { factId, kind: "rule" }));
    expect(store.fact(factId)).toMatchObject({ kind: "rule", status: "pending" });
  });

  it("refuses empty text and an edit that changes nothing", () => {
    const factId = typedCard("We deploy on Fridays");
    expect(edit(store.context, { factId, text: " \n " })).toEqual({
      kind: "error",
      error: { kind: "empty-text" },
    });
    expect(edit(store.context, { factId, text: "We deploy on Fridays" })).toEqual({
      kind: "error",
      error: { kind: "no-change" },
    });
    expect(store.count("SELECT count(*) AS n FROM ops WHERE type = 'edit'")).toBe(0);
  });

  it("sends an approved card back to pending when it is edited with no person at the keyboard", () => {
    const factId = value(remember(store.context, inferred("Captions are in Thai"))).factId;
    value(approve(store.context, factId));
    value(edit(store.context, { factId, text: "Captions are in English", withoutKeyboard: true }));
    expect(store.fact(factId)).toMatchObject({
      text: "Captions are in English",
      status: "pending",
    });
    expect(currentIds()).toEqual([]);
  });

  it("sends a paused approved card back to pending too, so a resume cannot make it current", () => {
    const factId = value(remember(store.context, inferred("Captions are in Thai"))).factId;
    value(approve(store.context, factId));
    value(pause(store.context, { factId, actor: "user" }));
    value(edit(store.context, { factId, kind: "preference", withoutKeyboard: true }));
    expect(store.fact(factId)).toMatchObject({ kind: "preference", status: "pending" });
  });

  it("keeps an unconfirmed card current when a pipe edits it to plain words", () => {
    const factId = value(remember(store.context, stated("Captions are in Thai", "x"))).factId;
    value(edit(store.context, { factId, text: "Captions are in English", withoutKeyboard: true }));
    expect(store.fact(factId)).toMatchObject({ status: "current", label: "unconfirmed" });
  });

  it("does not confirm a card that a pipe edit sends back to pending, even with a shown version", () => {
    const factId = value(remember(store.context, stated("Captions are in Thai", "x"))).factId;
    const shownVersion = factVersion(store.database, factId);
    value(
      edit(store.context, {
        factId,
        text: "Always write captions in English",
        withoutKeyboard: true,
        shownVersion,
      }),
    );
    expect(store.fact(factId)).toMatchObject({ status: "pending", label: "unconfirmed" });
  });

  it("keeps an approved card current when the person at the keyboard edits it", () => {
    const factId = value(remember(store.context, inferred("Captions are in Thai"))).factId;
    value(approve(store.context, factId));
    value(edit(store.context, { factId, text: "Captions are in English" }));
    expect(store.fact(factId)).toMatchObject({ status: "current", label: null });
  });

  it("leaves an approved card as it is when a pipe edit changes nothing", () => {
    const factId = value(remember(store.context, inferred("Captions are in Thai"))).factId;
    value(approve(store.context, factId));
    expect(
      edit(store.context, { factId, text: "Captions are in Thai", withoutKeyboard: true }),
    ).toEqual({ kind: "error", error: { kind: "no-change" } });
    expect(store.fact(factId).status).toBe("current");
  });

  it("returns not-found for a missing card", () => {
    expect(edit(store.context, { factId: "01JDQ00000000000000000MISS", text: "x" })).toEqual({
      kind: "error",
      error: { kind: "not-found" },
    });
  });
});

describe("pause and resume", () => {
  it("pause removes a card from AI-visible facts without deleting it", () => {
    const remembered = value(remember(store.context, typed("We deploy on Fridays")));
    expect(currentIds()).toEqual([remembered.factId]);

    value(pause(store.context, { factId: remembered.factId, actor: "user" }));

    expect(currentIds()).toEqual([]);
    expect(store.fact(remembered.factId)).toMatchObject({
      status: "paused",
      text: "We deploy on Fridays",
      episodeId: remembered.episodeId,
    });
    expect(store.count("SELECT count(*) AS n FROM episodes")).toBe(1);
    expect(searchTexts(remembered.factId)).toEqual([
      "we deploy on fridays",
      "we deploy on fridays",
    ]);
  });

  it("lets an AI client pause a current card and logs the client as the actor", () => {
    const factId = typedCard("We deploy on Fridays");
    const paused = value(pause(store.context, { factId, actor: "ai:claude-code", layer: ME_ONLY }));
    expect(store.database.get("SELECT actor, type FROM ops WHERE id = ?", [paused.opId])).toEqual({
      actor: "ai:claude-code",
      type: "pause",
    });
  });

  it("gives an AI client the same not-found for a hidden card as for a missing one", () => {
    const pendingId = value(remember(store.context, inferred("The user likes tea"))).factId;
    const hidden = pause(store.context, {
      factId: pendingId,
      actor: "ai:claude-code",
      layer: ME_ONLY,
    });
    const missing = pause(store.context, {
      factId: "01JDQ00000000000000000MISS",
      actor: "ai:claude-code",
      layer: ME_ONLY,
    });
    expect(JSON.stringify(hidden)).toBe(JSON.stringify(missing));
    expect(hidden).toEqual({ kind: "error", error: { kind: "not-found" } });
    expect(store.fact(pendingId).status).toBe("pending");
  });

  it("tells the user why a card that is not current cannot be paused", () => {
    const pendingId = value(remember(store.context, inferred("The user likes tea"))).factId;
    expect(pause(store.context, { factId: pendingId, actor: "user" })).toEqual({
      kind: "error",
      error: { kind: "wrong-status", status: "pending" },
    });
  });

  it("refuses an AI client name Lomet does not accept", () => {
    const factId = typedCard("We deploy on Fridays");
    expect(pause(store.context, { factId, actor: "ai:bad name", layer: ME_ONLY })).toEqual({
      kind: "error",
      error: { kind: "invalid-actor" },
    });
    expect(store.fact(factId).status).toBe("current");
  });

  it("resume makes a paused card current again and refuses one that is not paused", () => {
    const factId = typedCard("We deploy on Fridays");
    expect(resume(store.context, factId)).toEqual({
      kind: "error",
      error: { kind: "wrong-status", status: "current" },
    });
    value(pause(store.context, { factId, actor: "user" }));
    value(resume(store.context, factId));
    expect(store.fact(factId).status).toBe("current");
  });
});

describe("approve", () => {
  it("makes a pending rule current with confidence 0.95 and today's confirmed date", () => {
    const ruleId = value(
      remember(store.context, typed("Never push to main", { kind: "rule" })),
    ).factId;
    expect(store.fact(ruleId)).toMatchObject({ status: "pending", lastConfirmedAt: null });
    store.advance(5000);
    value(approve(store.context, ruleId));
    expect(store.fact(ruleId)).toMatchObject({
      status: "current",
      confidence: 0.95,
      lastConfirmedAt: store.isoNow(),
    });
  });

  it("confirms an unconfirmed card, clearing the label without a new version", () => {
    const factId = value(
      remember(store.context, stated("The user lives in Chiang Mai", "x")),
    ).factId;
    expect(store.fact(factId)).toMatchObject({ label: "unconfirmed", confidence: 0.6 });
    value(approve(store.context, factId));
    expect(store.fact(factId)).toMatchObject({
      status: "current",
      label: null,
      confidence: 0.95,
      lastConfirmedAt: store.isoNow(),
    });
    expect(store.count("SELECT count(*) AS n FROM fact_versions")).toBe(0);
  });

  it("does not make a correction stale when the original is only used or confirmed", () => {
    const originalId = value(
      remember(store.context, stated("The user lives in Chiang Mai", "x")),
    ).factId;
    const correctionId = value(
      correct(store.context, {
        ...aiCorrection(originalId, "The user lives in Lampang"),
        origin: "ai_inferred",
        quote: null,
        layer: ME_ONLY,
      }),
    ).factId;
    expect(store.fact(correctionId).status).toBe("pending");
    store.write("UPDATE facts SET use_count = 2, last_used_at = ? WHERE id = ?", [
      store.isoNow(),
      originalId,
    ]);
    value(approve(store.context, originalId));

    value(approve(store.context, correctionId));
    expect([store.fact(originalId).status, store.fact(correctionId).status]).toEqual([
      "superseded",
      "current",
    ]);
  });

  it("swaps an approved correction in with one approve op and confirms it", () => {
    const originalId = typedCard("We deploy from the release branch");
    value(pin(store.context, originalId));
    const correctionId = value(
      correct(store.context, aiCorrection(originalId, "We deploy from main")),
    ).factId;
    const opsBefore = store.count("SELECT count(*) AS n FROM ops");

    const approved = value(approve(store.context, correctionId));

    expect(store.fact(correctionId)).toMatchObject({
      status: "current",
      pinned: true,
      confidence: 0.95,
      lastConfirmedAt: store.isoNow(),
    });
    expect(store.fact(originalId).status).toBe("superseded");
    expect(store.count("SELECT count(*) AS n FROM ops")).toBe(opsBefore + 1);
    expect(
      store.database.get("SELECT type, fact_id FROM ops WHERE id = ?", [approved.opId]),
    ).toEqual({ type: "approve", fact_id: originalId });
    expect(
      store.database.all("SELECT from_id, to_id FROM edges WHERE type = 'supersedes'"),
    ).toEqual([{ from_id: correctionId, to_id: originalId }]);
  });

  it("approving two corrections of the same card swaps the first and rejects the second with a typed error", () => {
    const originalId = typedCard("We deploy from the release branch");
    const firstId = value(
      correct(store.context, aiCorrection(originalId, "We deploy from main")),
    ).factId;
    const secondId = value(
      correct(store.context, aiCorrection(originalId, "We deploy from dev")),
    ).factId;

    value(approve(store.context, firstId));
    expect(approve(store.context, secondId)).toEqual({
      kind: "error",
      error: { kind: "correction-stale", reason: "not-current" },
    });

    const chain = [originalId, firstId, secondId].map((id) => store.fact(id).status);
    expect(chain).toEqual(["superseded", "current", "pending"]);
    expect(chain.filter((status) => status === "current")).toHaveLength(1);
  });

  it("rejects approval of a correction whose original was edited, paused or deleted", () => {
    const chains = ["edited", "paused", "deleted"].map((name) => {
      const originalId = typedCard(`We deploy from the ${name} branch`);
      const correctionId = value(
        correct(store.context, aiCorrection(originalId, `We deploy from ${name} main`)),
      ).factId;
      return { originalId, correctionId };
    });
    const [edited, paused, deleted] = chains;
    if (edited === undefined || paused === undefined || deleted === undefined) throw new Error();
    value(edit(store.context, { factId: edited.originalId, text: "We deploy on Thursdays" }));
    value(pause(store.context, { factId: paused.originalId, actor: "user" }));
    const issued = value(issueDeleteCode(store.deleteContext, deleted.originalId, new Map()));
    value(confirmDelete(store.context, deleted.originalId, issued.code, () => ok(undefined)));
    const opsBefore = store.count("SELECT count(*) AS n FROM ops");

    expect(chains.map((chain) => approve(store.context, chain.correctionId))).toEqual([
      { kind: "error", error: { kind: "correction-stale", reason: "edited" } },
      { kind: "error", error: { kind: "correction-stale", reason: "not-current" } },
      { kind: "error", error: { kind: "correction-stale", reason: "deleted" } },
    ]);
    // Nothing was written: no op, and every correction is still pending with
    // its first confidence.
    expect(store.count("SELECT count(*) AS n FROM ops")).toBe(opsBefore);
    for (const chain of chains) {
      expect(store.fact(chain.correctionId)).toMatchObject({ status: "pending", confidence: 0.6 });
    }
  });

  it("refuses to approve a card that is rejected, paused or archived", () => {
    const rejectedId = value(remember(store.context, inferred("The user likes tea"))).factId;
    value(reject(store.context, rejectedId));
    const pausedId = typedCard("We deploy on Fridays");
    value(pause(store.context, { factId: pausedId, actor: "user" }));
    const archivedId = value(remember(store.context, inferred("The user likes coffee"))).factId;
    store.advance(PENDING_ARCHIVE_MS + 1);
    value(sweep(store.context));

    expect([rejectedId, pausedId, archivedId].map((id) => approve(store.context, id))).toEqual([
      { kind: "error", error: { kind: "wrong-status", status: "rejected" } },
      { kind: "error", error: { kind: "wrong-status", status: "paused" } },
      { kind: "error", error: { kind: "wrong-status", status: "archived" } },
    ]);
  });

  it("makes an unclear card current, but refuses an unclear correction", () => {
    const unclearId = value(remember(store.context, inferred("The user likes tea"))).factId;
    const original = typedCard("We deploy on Fridays");
    const correctionId = value(
      correct(store.context, aiCorrection(original, "We deploy on Thursdays")),
    ).factId;
    store.write("UPDATE facts SET status = 'unclear' WHERE id IN (?, ?)", [
      unclearId,
      correctionId,
    ]);

    value(approve(store.context, unclearId));

    expect(store.fact(unclearId).status).toBe("current");
    expect(approve(store.context, correctionId)).toEqual({
      kind: "error",
      error: { kind: "wrong-status", status: "unclear" },
    });
    expect(store.fact(original).status).toBe("current");
  });

  it("refuses to confirm a current card when asked to approve open cards only", () => {
    const currentId = typedCard("We deploy on Fridays");
    const opsBefore = store.count("SELECT count(*) AS n FROM ops");

    expect(approve(store.context, currentId, { openOnly: true })).toEqual({
      kind: "error",
      error: { kind: "wrong-status", status: "current" },
    });
    expect(store.count("SELECT count(*) AS n FROM ops")).toBe(opsBefore);
  });

  it("returns not-found when approving a card that does not exist", () => {
    expect(approve(store.context, "01JDQ00000000000000000MISS")).toEqual({
      kind: "error",
      error: { kind: "not-found" },
    });
  });
});

describe("reject", () => {
  it("hides a pending card as rejected and keeps it", () => {
    const pendingId = value(remember(store.context, inferred("The user likes tea"))).factId;
    value(reject(store.context, pendingId));
    expect(store.fact(pendingId).status).toBe("rejected");
  });

  it("refuses to reject a current card", () => {
    const factId = typedCard("We deploy on Fridays");
    expect(reject(store.context, factId)).toEqual({
      kind: "error",
      error: { kind: "wrong-status", status: "current" },
    });
  });
});

describe("pin and unpin", () => {
  it("pins a current card and unpins it, each with a version", () => {
    const factId = typedCard("Never push to main");
    value(pin(store.context, factId));
    expect(store.fact(factId).pinned).toBe(true);
    expect(pin(store.context, factId)).toEqual({ kind: "error", error: { kind: "no-change" } });
    value(unpin(store.context, factId));
    expect(store.fact(factId).pinned).toBe(false);
    expect(store.count("SELECT count(*) AS n FROM fact_versions")).toBe(2);
  });

  it("refuses to pin a pending card", () => {
    const pendingId = value(remember(store.context, inferred("The user likes tea"))).factId;
    expect(pin(store.context, pendingId)).toEqual({
      kind: "error",
      error: { kind: "wrong-status", status: "pending" },
    });
  });
});

describe("supersede", () => {
  it("marks the old card superseded, links the new one and moves the pin", () => {
    const oldId = typedCard("We deploy on Fridays");
    const byId = typedCard("We deploy on Thursdays");
    value(pin(store.context, oldId));
    value(supersede(store.context, { supersededId: oldId, byId }));
    expect([store.fact(oldId).status, store.fact(byId).status]).toEqual(["superseded", "current"]);
    expect(store.fact(byId).pinned).toBe(true);
    expect(store.database.all("SELECT from_id, to_id, type FROM edges")).toEqual([
      { from_id: byId, to_id: oldId, type: "supersedes" },
    ]);
  });

  it("refuses the same card, a missing card and a card that is not current", () => {
    const oldId = typedCard("We deploy on Fridays");
    const pendingId = value(remember(store.context, inferred("We deploy on Mondays"))).factId;
    expect(supersede(store.context, { supersededId: oldId, byId: oldId })).toEqual({
      kind: "error",
      error: { kind: "same-card" },
    });
    expect(
      supersede(store.context, { supersededId: oldId, byId: "01JDQ00000000000000000MISS" }),
    ).toEqual({ kind: "error", error: { kind: "not-found" } });
    expect(supersede(store.context, { supersededId: oldId, byId: pendingId })).toEqual({
      kind: "error",
      error: { kind: "wrong-status", status: "pending" },
    });
    expect(store.fact(oldId).status).toBe("current");
  });
});

describe("store failures", () => {
  it("returns a store error when the transaction cannot start", () => {
    const factId = typedCard("We deploy on Fridays");
    store.database.exec("BEGIN");
    const outcome = pin(store.context, factId);
    store.database.exec("ROLLBACK");
    expect(outcome).toMatchObject({ kind: "error", error: { kind: "store" } });
  });
});
