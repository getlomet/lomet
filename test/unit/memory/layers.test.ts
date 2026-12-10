// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The two layers at the data layer (docs/memory-design.md section 9). A
// session in project A reads Me and A; a Me-only session reads Me. No read
// that feeds the AI returns another project's card, secret or not: not the
// visible producers, not the searches, not recall (with or without a
// scope), not a lookup by id, not the pinned rules. Writes stay in the
// session's layer too.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openAskBox, answerAskItem } from "../../../src/memory/ask-back.js";
import { createBrain, type Brain } from "../../../src/memory/brain.js";
import { pinnedRules, sendPinnedRules } from "../../../src/memory/hook-store.js";
import { approve, pause, supersede } from "../../../src/memory/lifecycle.js";
import { createProject, type Project } from "../../../src/memory/projects.js";
import { recall } from "../../../src/memory/recall.js";
import { correct, remember } from "../../../src/memory/remember.js";
import {
  countVisibleFacts,
  isInLayer,
  layerCondition,
  layerOfCard,
  layerProjectId,
  listVisibleFacts,
  ME_ONLY,
  readAiVisibleFact,
  visibleFactsByIds,
  type SessionLayer,
} from "../../../src/memory/visible.js";
import {
  SEARCH_LIMITS,
  searchShortTerms,
  searchTrigramIndex,
  searchWordsIndex,
} from "../../../src/search/fts.js";
import { inferred, openTestStore, typed, value, type TestStore } from "./write-context.js";

let store: TestStore;
let projectA: Project;
let projectB: Project;
let secret: Project;
let inA: SessionLayer;
let inB: SessionLayer;
let inSecret: SessionLayer;

/** One card in each layer, all about the deploy day so one query matches them all. */
let cards: { readonly me: string; readonly a: string; readonly b: string; readonly secret: string };

beforeEach(() => {
  store = openTestStore();
  const make = (name: string, isSecret = false): Project =>
    value(
      createProject(store.context, {
        name,
        secret: isSecret,
        privateWords: [],
        folder: `/work/${name}`,
      }),
    );
  projectA = make("MV Client A");
  projectB = make("Reel Coffee Shop");
  secret = make("Wedding B", true);
  inA = { kind: "project", projectId: projectA.id };
  inB = { kind: "project", projectId: projectB.id };
  inSecret = { kind: "project", projectId: secret.id };
  cards = {
    me: card("deploy day for everyone is Friday", null),
    a: card("deploy day for client A is Monday", projectA.id),
    b: card("deploy day for the coffee shop is Tuesday", projectB.id),
    secret: card("deploy day for the wedding is a secret Sunday", secret.id),
  };
});

afterEach(() => {
  store.close();
});

function card(text: string, projectId: string | null, scope?: string): string {
  return value(
    remember(store.context, typed(text, { projectId, ...(scope === undefined ? {} : { scope }) })),
  ).factId;
}

function ids(found: readonly { readonly factId: string }[]): ReadonlySet<string> {
  return new Set(found.map((entry) => entry.factId));
}

function recalledIds(
  layer: SessionLayer,
  query = "deploy day",
  scope?: string,
): ReadonlySet<string> {
  const recalled = value(
    recall(store.context, {
      query,
      client: "claude-code",
      channel: "mcp",
      layer,
      ...(scope === undefined ? {} : { scope }),
    }),
  );
  return new Set(recalled.facts.map(({ fact }) => fact.id));
}

function brainIn(layer: () => SessionLayer): Brain {
  return createBrain({
    ...store.context,
    currentSession: () => ({ kind: "layer", layer: layer() }),
    afterWrite: () => undefined,
  });
}

describe("a session layer", () => {
  it("names the project it writes to, or none for Me", () => {
    expect(layerProjectId(ME_ONLY)).toBeNull();
    expect(layerProjectId(inA)).toBe(projectA.id);
  });

  it("holds Me cards and its own project's cards, and no other project's", () => {
    expect(isInLayer({ projectId: null }, ME_ONLY)).toBe(true);
    expect(isInLayer({ projectId: projectA.id }, ME_ONLY)).toBe(false);
    expect(isInLayer({ projectId: null }, inA)).toBe(true);
    expect(isInLayer({ projectId: projectA.id }, inA)).toBe(true);
    expect(isInLayer({ projectId: projectB.id }, inA)).toBe(false);
  });

  it("always puts a condition on the project in the SQL, never none", () => {
    expect(layerCondition(ME_ONLY)).toEqual({ sql: "project_id IS NULL", params: [] });
    expect(layerCondition(inA)).toEqual({
      sql: "(project_id IS NULL OR project_id = ?)",
      params: [projectA.id],
    });
  });

  it("is, for a card, Me alone or Me and the card's own project", () => {
    expect(layerOfCard(store.fact(cards.me))).toEqual(ME_ONLY);
    expect(layerOfCard(store.fact(cards.a))).toEqual(inA);
  });
});

describe("the visible producers", () => {
  it("list Me only for a Me-only session", () => {
    expect(listVisibleFacts(store.database, ME_ONLY).map((fact) => fact.id)).toEqual([cards.me]);
  });

  it("list Me and the session's project, and nothing of another project", () => {
    expect(listVisibleFacts(store.database, inA).map((fact) => fact.id)).toEqual([
      cards.me,
      cards.a,
    ]);
    expect(listVisibleFacts(store.database, inB).map((fact) => fact.id)).toEqual([
      cards.me,
      cards.b,
    ]);
  });

  it("show a secret project's card only inside that project", () => {
    expect(listVisibleFacts(store.database, inSecret).map((fact) => fact.id)).toEqual([
      cards.me,
      cards.secret,
    ]);
    for (const layer of [ME_ONLY, inA, inB]) {
      expect(listVisibleFacts(store.database, layer).map((fact) => fact.id)).not.toContain(
        cards.secret,
      );
    }
  });

  it("leave another layer's card out of a lookup by id, like a missing one", () => {
    const all = [cards.me, cards.a, cards.b, cards.secret, "01JZZZZZZZZZZZZZZZZZZZZZZZ"];
    expect(visibleFactsByIds(store.database, ME_ONLY, all).map((fact) => fact.id)).toEqual([
      cards.me,
    ]);
    expect(visibleFactsByIds(store.database, inA, all).map((fact) => fact.id)).toEqual([
      cards.me,
      cards.a,
    ]);
    expect(readAiVisibleFact(store.database, inA, cards.b)).toBeUndefined();
    expect(readAiVisibleFact(store.database, inA, cards.secret)).toBeUndefined();
    expect(readAiVisibleFact(store.database, ME_ONLY, cards.a)).toBeUndefined();
    expect(readAiVisibleFact(store.database, inA, cards.a)?.projectId).toBe(projectA.id);
  });

  it("keep a hidden card hidden inside its own project too", () => {
    const pending = value(
      remember(
        store.context,
        inferred("client A may move the deploy day", { projectId: projectA.id }),
      ),
    ).factId;
    expect(readAiVisibleFact(store.database, inA, pending)).toBeUndefined();
    expect(listVisibleFacts(store.database, inA).map((fact) => fact.id)).not.toContain(pending);
  });

  it("count the cards of each side of the layer", () => {
    card("a second card for client A", projectA.id);
    expect(countVisibleFacts(store.database, ME_ONLY)).toEqual({ me: 1, project: 0 });
    expect(countVisibleFacts(store.database, inA)).toEqual({ me: 1, project: 2 });
    expect(countVisibleFacts(store.database, inSecret)).toEqual({ me: 1, project: 1 });
  });
});

describe("the searches", () => {
  it("keep every index to the session's layer", () => {
    for (const [layer, expected] of [
      [ME_ONLY, [cards.me]],
      [inA, [cards.me, cards.a]],
      [inSecret, [cards.me, cards.secret]],
    ] as const) {
      const filter = { layer, scope: null };
      expect(ids(searchWordsIndex(store.database, ["deploy"], filter))).toEqual(new Set(expected));
      expect(ids(searchTrigramIndex(store.database, ["dep"], filter))).toEqual(new Set(expected));
      expect(ids(searchShortTerms(store.database, ["de"], filter))).toEqual(new Set(expected));
    }
  });

  it("do not let a scope reach into another project", () => {
    const theirs = card("deploy notes of the coffee shop", projectB.id, "shared-topic");
    const mine = card("deploy notes of client A", projectA.id, "shared-topic");
    const filter = { layer: inA, scope: "shared-topic" };

    const found = ids(searchWordsIndex(store.database, ["deploy"], filter));

    expect(found).toContain(mine);
    expect(found).not.toContain(theirs);
    expect(ids(searchTrigramIndex(store.database, ["dep"], filter))).not.toContain(theirs);
    expect(ids(searchShortTerms(store.database, ["de"], filter))).not.toContain(theirs);
  });

  it("leave another project's cards out before taking the best rows", () => {
    // More matching cards in B than one search keeps: none may crowd A's out.
    for (let index = 0; index < SEARCH_LIMITS.maxCandidates + 20; index++) {
      card(`rollout rollout rollout ${String(index)}`, projectB.id);
    }
    const mine = card("we plan the rollout with many other words around it", projectA.id);
    const filter = { layer: inA, scope: null };

    expect(ids(searchWordsIndex(store.database, ["rollout"], filter))).toEqual(new Set([mine]));
    expect(ids(searchTrigramIndex(store.database, ["rol"], filter))).toEqual(new Set([mine]));
  });
});

describe("recall", () => {
  it("no longer returns another project's card when no scope is given", () => {
    // The leak: without a scope, recall used to search the cards of every scope.
    expect(recalledIds(ME_ONLY)).toEqual(new Set([cards.me]));
  });

  it("returns Me and the session's project in a project", () => {
    expect(recalledIds(inA)).toEqual(new Set([cards.me, cards.a]));
    expect(recalledIds(inB)).toEqual(new Set([cards.me, cards.b]));
  });

  it("returns a secret project's card only inside that project", () => {
    expect(recalledIds(inSecret)).toEqual(new Set([cards.me, cards.secret]));
    expect(recalledIds(inA, "secret Sunday wedding")).not.toContain(cards.secret);
    expect(recalledIds(ME_ONLY, "secret Sunday wedding")).not.toContain(cards.secret);
  });

  it("treats a scope as a topic inside the layer, not as a way out of it", () => {
    const theirs = card("deploy day checklist of the coffee shop", projectB.id, "checklists");
    const mine = card("deploy day checklist of client A", projectA.id, "checklists");

    // The scope's cards and the `global` ones, all from Me or project A.
    expect(recalledIds(inA, "deploy day checklist", "checklists")).toEqual(
      new Set([cards.me, cards.a, mine]),
    );
    expect(recalledIds(inA, "deploy day checklist", "checklists")).not.toContain(theirs);
    expect(recalledIds(ME_ONLY, "deploy day checklist", "checklists")).not.toContain(theirs);
  });

  it("does not count another layer's matches as left out", () => {
    const recalled = value(
      recall(store.context, {
        query: "deploy day",
        client: "claude-code",
        channel: "mcp",
        layer: ME_ONLY,
      }),
    );
    expect(recalled.omitted).toBe(0);
  });

  it("records the card's project and the session's project with each use", () => {
    recalledIds(inA);
    recalledIds(ME_ONLY);

    expect(
      store.database.all(
        "SELECT fact_id, card_project_id, session_project_id FROM fact_uses ORDER BY rowid",
      ),
    ).toEqual(
      expect.arrayContaining([
        { fact_id: cards.me, card_project_id: null, session_project_id: projectA.id },
        { fact_id: cards.a, card_project_id: projectA.id, session_project_id: projectA.id },
        { fact_id: cards.me, card_project_id: null, session_project_id: null },
      ]),
    );
    expect(store.count("SELECT count(*) AS n FROM fact_uses")).toBe(3);
    // No use of a card outside the session's layer was ever written.
    expect(
      store.count(
        `SELECT count(*) AS n FROM fact_uses
         WHERE card_project_id IS NOT NULL AND card_project_id IS NOT session_project_id`,
      ),
    ).toBe(0);
  });
});

describe("remember", () => {
  it("writes the card to the layer it is given", () => {
    expect(store.fact(cards.me).projectId).toBeNull();
    expect(store.fact(cards.a).projectId).toBe(projectA.id);
    expect(
      store.database.get("SELECT project_id FROM facts WHERE id = ?", [cards.secret])?.project_id,
    ).toBe(secret.id);
  });

  it("does not take a Me card or another project's card for a duplicate", () => {
    const sameAsMe = value(
      remember(
        store.context,
        typed("deploy day for everyone is Friday", { projectId: projectA.id }),
      ),
    );
    const sameAsB = value(
      remember(
        store.context,
        typed("deploy day for the coffee shop is Tuesday", { projectId: projectA.id }),
      ),
    );

    expect(sameAsMe.supersededId).toBeNull();
    expect(sameAsB.supersededId).toBeNull();
    expect(store.fact(cards.me).status).toBe("current");
    expect(store.fact(cards.b).status).toBe("current");
    expect(store.count("SELECT count(*) AS n FROM edges")).toBe(0);
  });

  it("still replaces a duplicate inside the same layer", () => {
    const again = value(
      remember(
        store.context,
        typed("Deploy day for client A is Monday", { projectId: projectA.id }),
      ),
    );
    expect(again.supersededId).toBe(cards.a);
    expect(store.fact(cards.a).status).toBe("superseded");
    expect(store.fact(again.factId)).toMatchObject({ status: "current", projectId: projectA.id });
  });
});

describe("correct", () => {
  const correction = (factId: string, layer: SessionLayer) =>
    correct(store.context, {
      factId,
      text: "deploy day moved to Wednesday",
      origin: "user_typed",
      actor: "user",
      quote: null,
      sourceRef: null,
      layer,
    });

  it("treats another layer's card as not found, and writes nothing", () => {
    const before = store.count("SELECT count(*) AS n FROM facts");
    const missing = correction("01JZZZZZZZZZZZZZZZZZZZZZZZ", inA);

    for (const [factId, layer] of [
      [cards.b, inA],
      [cards.secret, inA],
      [cards.a, ME_ONLY],
      [cards.secret, ME_ONLY],
    ] as const) {
      expect(JSON.stringify(correction(factId, layer))).toBe(JSON.stringify(missing));
    }
    expect(missing).toEqual({ kind: "error", error: { kind: "not-found" } });
    expect(store.count("SELECT count(*) AS n FROM facts")).toBe(before);
    expect(store.fact(cards.b).status).toBe("current");
  });

  it("replaces a card of the session's own project with a card of that project", () => {
    const corrected = value(correction(cards.a, inA));

    expect(corrected).toMatchObject({ supersededId: cards.a, keptMeCard: false });
    expect(store.fact(corrected.factId)).toMatchObject({
      status: "current",
      projectId: projectA.id,
    });
    expect(store.fact(cards.a).status).toBe("superseded");
  });

  it("replaces a Me card in a Me-only session, as before", () => {
    const corrected = value(correction(cards.me, ME_ONLY));
    expect(corrected).toMatchObject({ supersededId: cards.me, keptMeCard: false });
    expect(store.fact(corrected.factId).projectId).toBeNull();
  });

  it("saves a correction of a Me card from inside a project beside it, in the project", () => {
    const corrected = value(correction(cards.me, inA));

    // Nothing a project session writes goes to Me, so the Me card stays.
    expect(corrected).toMatchObject({ supersededId: null, keptMeCard: true });
    expect(store.fact(cards.me).status).toBe("current");
    expect(store.fact(corrected.factId)).toMatchObject({
      status: "current",
      projectId: projectA.id,
      correctsId: null,
      correctsVersion: null,
    });
    expect(store.count("SELECT count(*) AS n FROM edges")).toBe(0);
    // Both are shown to the project; other sessions still see only the Me card.
    expect(recalledIds(inA)).toEqual(new Set([cards.me, cards.a, corrected.factId]));
    expect(recalledIds(ME_ONLY)).toEqual(new Set([cards.me]));
  });

  it("does not pile up copies when the same Me card is corrected again from the project", () => {
    const first = value(correction(cards.me, inA));
    const second = value(correction(cards.me, inA));

    // The Me card stays visible, so an AI may correct it again; the second
    // card replaces the first one, inside the project.
    expect(second).toMatchObject({ supersededId: first.factId, keptMeCard: true });
    expect(store.fact(first.factId).status).toBe("superseded");
    expect(store.fact(cards.me).status).toBe("current");
    expect(
      store.count(
        "SELECT count(*) AS n FROM facts WHERE status = 'current' AND project_id = ? AND text = ?",
        [projectA.id, "deploy day moved to Wednesday"],
      ),
    ).toBe(1);
  });

  it("keeps a secret project's correction of a Me card inside the secret project", () => {
    const corrected = value(correction(cards.me, inSecret));
    expect(store.fact(corrected.factId).projectId).toBe(secret.id);
    expect(store.count("SELECT count(*) AS n FROM facts WHERE project_id IS NULL")).toBe(1);
  });
});

describe("pause by an AI client", () => {
  const forget = (factId: string, layer: SessionLayer) =>
    pause(store.context, { factId, actor: "ai:claude-code", layer });

  it("treats another layer's card as not found, and leaves it in use", () => {
    const missing = forget("01JZZZZZZZZZZZZZZZZZZZZZZZ", inA);
    for (const [factId, layer] of [
      [cards.b, inA],
      [cards.secret, inA],
      [cards.a, ME_ONLY],
    ] as const) {
      expect(JSON.stringify(forget(factId, layer))).toBe(JSON.stringify(missing));
      expect(store.fact(factId).status).toBe("current");
    }
    expect(missing).toEqual({ kind: "error", error: { kind: "not-found" } });
    expect(store.count("SELECT count(*) AS n FROM ops WHERE type = 'pause'")).toBe(0);
  });

  it("pauses a card of the layer the session writes to", () => {
    value(forget(cards.a, inA));
    value(forget(cards.me, ME_ONLY));
    expect(store.fact(cards.a).status).toBe("paused");
    expect(store.fact(cards.me).status).toBe("paused");
  });

  it("treats a Me card as not found from a project session, and leaves it in use", () => {
    expect(forget(cards.me, inA)).toEqual({ kind: "error", error: { kind: "not-found" } });
    expect(store.fact(cards.me).status).toBe("current");
  });

  it("leaves the user free to pause a card of any layer", () => {
    value(pause(store.context, { factId: cards.secret, actor: "user" }));
    expect(store.fact(cards.secret).status).toBe("paused");
  });
});

describe("replacing one card by another", () => {
  it("is refused across layers before anything is written", () => {
    expect(supersede(store.context, { supersededId: cards.me, byId: cards.a })).toEqual({
      kind: "error",
      error: { kind: "different-layers" },
    });
    expect(supersede(store.context, { supersededId: cards.a, byId: cards.b })).toEqual({
      kind: "error",
      error: { kind: "different-layers" },
    });
    expect(store.fact(cards.me).status).toBe("current");
    expect(store.count("SELECT count(*) AS n FROM ops WHERE type = 'supersede'")).toBe(0);
  });

  it("works inside one project", () => {
    const newer = card("deploy day for client A is now Thursday", projectA.id);
    value(supersede(store.context, { supersededId: cards.a, byId: newer }));
    expect(store.fact(cards.a).status).toBe("superseded");
  });

  it("lets the user approve a pending correction inside a project", () => {
    const pending = value(
      correct(store.context, {
        factId: cards.a,
        text: "deploy day for client A is Wednesday",
        origin: "ai_inferred",
        actor: "ai:claude-code",
        quote: null,
        sourceRef: null,
        layer: inA,
      }),
    );
    expect(pending.status).toBe("pending");

    value(approve(store.context, pending.factId));

    expect(store.fact(pending.factId)).toMatchObject({ status: "current", projectId: projectA.id });
    expect(store.fact(cards.a).status).toBe("superseded");
  });

  it("shows in the ask-back box the project card a pending correction would replace", () => {
    const pending = value(
      correct(store.context, {
        factId: cards.a,
        text: "deploy day for client A is Wednesday",
        origin: "ai_inferred",
        actor: "ai:claude-code",
        quote: null,
        sourceRef: null,
        layer: inA,
      }),
    );

    const box = value(openAskBox(store.context, "UTC"));
    const item = [...box.questions, ...box.waiting].find(
      (entry) => entry.factId === pending.factId,
    );

    expect(item?.replaces).toEqual({
      factId: cards.a,
      text: "deploy day for client A is Monday",
    });
    value(answerAskItem(store.context, pending.factId, "yes"));
    expect(store.fact(cards.a).status).toBe("superseded");
  });
});

describe("the pinned rules", () => {
  function pinnedRule(text: string, projectId: string | null): string {
    const factId = value(remember(store.context, typed(text, { kind: "rule", projectId }))).factId;
    store.write("UPDATE facts SET status = 'current', pinned = 1 WHERE id = ?", [factId]);
    return factId;
  }

  it("are those of Me and of the session's project only", () => {
    const meRule = pinnedRule("Never push to main.", null);
    const aRule = pinnedRule("Client A wants captions in Thai.", projectA.id);
    const bRule = pinnedRule("The coffee shop logo is never cropped.", projectB.id);
    const secretRule = pinnedRule("Never name the wedding venue.", secret.id);

    expect(pinnedRules(store.database, ME_ONLY).map((rule) => rule.id)).toEqual([meRule]);
    expect(pinnedRules(store.database, inA).map((rule) => rule.id)).toEqual([meRule, aRule]);
    expect(pinnedRules(store.database, inB).map((rule) => rule.id)).toEqual([meRule, bRule]);
    expect(pinnedRules(store.database, inSecret).map((rule) => rule.id)).toEqual([
      meRule,
      secretRule,
    ]);
  });

  it("are sent in the layer the hook resolved, and each use keeps both projects", () => {
    const meRule = pinnedRule("Never push to main.", null);
    const aRule = pinnedRule("Client A wants captions in Thai.", projectA.id);
    pinnedRule("Never name the wedding venue.", secret.id);

    const sent = value(
      sendPinnedRules(
        { database: store.database, nowMs: store.context.nowMs, newId: store.context.newId },
        "startup",
        () => inA,
        (rules) => ({ sentIds: rules.map((rule) => rule.id), leftOut: 0 }),
      ),
    );

    expect(sent.sentIds).toEqual([meRule, aRule]);
    expect(
      store.database.all(
        `SELECT fact_id, client, channel, card_project_id, session_project_id
         FROM fact_uses ORDER BY rowid`,
      ),
    ).toEqual([
      {
        fact_id: meRule,
        client: "claude-code",
        channel: "hook",
        card_project_id: null,
        session_project_id: projectA.id,
      },
      {
        fact_id: aRule,
        client: "claude-code",
        channel: "hook",
        card_project_id: projectA.id,
        session_project_id: projectA.id,
      },
    ]);
    expect(store.fact(aRule).useCount).toBe(1);
  });
});

describe("the brain an AI client reaches", () => {
  const input = { kind: "fact", origin: "user_stated", quote: null, sourceRef: null } as const;

  it("writes a new card to the session's project, or to Me in a Me-only session", () => {
    const inProject = value(
      brainIn(() => inA).remember("claude-code", { ...input, text: "client A pays on the 5th" }),
    );
    const inMe = value(
      brainIn(() => ME_ONLY).remember("claude-code", { ...input, text: "I invoice on the 1st" }),
    );
    if (inProject.status !== "current" || inMe.status !== "current") {
      throw new Error("the cards were not saved as current");
    }

    expect(store.fact(inProject.factId).projectId).toBe(projectA.id);
    expect(store.fact(inMe.factId).projectId).toBeNull();
  });

  it("recalls and expands only inside the session's layer", () => {
    const brain = brainIn(() => inA);

    const recalled = value(brain.recall("claude-code", { query: "deploy day" }));

    expect(new Set(recalled.facts.map((fact) => fact.id))).toEqual(new Set([cards.me, cards.a]));
    expect(value(brain.expand("claude-code", cards.a)).id).toBe(cards.a);
    expect(brain.expand("claude-code", cards.b)).toEqual({
      kind: "error",
      error: { kind: "not-found" },
    });
    expect(brain.expand("claude-code", cards.secret)).toEqual(
      brain.expand("claude-code", "01JZZZZZZZZZZZZZZZZZZZZZZZ"),
    );
    // A refused expand records no use of the card.
    expect(
      store.count("SELECT count(*) AS n FROM fact_uses WHERE fact_id IN (?, ?)", [
        cards.b,
        cards.secret,
      ]),
    ).toBe(0);
  });

  it("corrects and forgets another layer's card as not found", () => {
    const brain = brainIn(() => ME_ONLY);
    const notFound = { kind: "error", error: { kind: "not-found" } };

    expect(brain.correct("claude-code", { ...input, factId: cards.a, text: "x y z" })).toEqual(
      notFound,
    );
    expect(brain.forget("claude-code", cards.secret)).toEqual(notFound);
    expect(store.fact(cards.a).status).toBe("current");
    expect(store.fact(cards.secret).status).toBe("current");
  });

  it("says when a correction of a Me card stayed in the project", () => {
    const corrected = value(
      brainIn(() => inA).correct("claude-code", {
        ...input,
        factId: cards.me,
        text: "deploy day for everyone is Thursday",
      }),
    );
    expect(corrected.keptMeCard).toBe(true);
    expect(store.fact(cards.me).status).toBe("current");
  });

  it("asks for the layer on every call, so a project made later counts at once", () => {
    let layer: SessionLayer = ME_ONLY;
    const brain = brainIn(() => layer);
    const seen = (): ReadonlySet<string> =>
      new Set(value(brain.recall("claude-code", { query: "deploy day" })).facts.map((f) => f.id));

    expect(seen()).toEqual(new Set([cards.me]));
    layer = inB;
    expect(seen()).toEqual(new Set([cards.me, cards.b]));
  });
});
