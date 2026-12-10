// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Permanent delete: the plan, the step-by-step questions, the code and the
// purge (docs/memory-design.md section 8). The on-disk byte checks are in purge-disk.test.ts.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ME_ONLY } from "../../../src/memory/visible.js";
import { err, ok } from "../../../src/core/result.js";
import {
  confirmDelete,
  DELETE_CODE_MAX_WRONG,
  DELETE_CODE_TTL_MS,
  finishPendingPurge,
  issueDeleteCode,
  nextQuestion,
  OWN_SEARCH_WINDOW_MS,
  planDelete,
  readPendingPurge,
  ViewNotClean,
  ViewOff,
  type DeleteAnswers,
  type Deleted,
  type DeletePlan,
  type EditedFileCheck,
  type EditedViewFile,
  type FinishOutcome,
  type ViewRewrite,
} from "../../../src/memory/purge.js";
import { correct, remember } from "../../../src/memory/remember.js";
import type { Database } from "../../../src/store/db.js";
import { sweep } from "../../../src/memory/sweep.js";
import {
  HOUR_MS,
  MINUTE_MS,
  inferred,
  openTestStore,
  recordPrompt,
  typed,
  value,
  type TestStore,
} from "./write-context.js";

let store: TestStore;

beforeEach(() => {
  store = openTestStore();
});

afterEach(() => {
  store.close();
});

const noView: ViewRewrite = () => ok(undefined);

/** lomet doctor's finisher, at the store's clock. */
function finishPending(database: Database, rewriteView: ViewRewrite): FinishOutcome {
  return finishPendingPurge(database, rewriteView, store.context.nowMs());
}

function typedCard(text: string): string {
  return value(remember(store.context, typed(text))).factId;
}

/** A second card on the same original input, as an import could write one. */
function cardCitingEpisode(episodeId: string, text: string): string {
  const factId = store.context.newId();
  const at = store.isoNow();
  store.write(
    `INSERT INTO facts (id, kind, text, status, origin, trust, confidence, first_seen_at,
       episode_id, created_at, updated_at)
     VALUES (?, 'fact', ?, 'current', 'user_typed', 0.95, 0.95, ?, ?, ?, ?)`,
    [factId, text, at, episodeId, at, at],
  );
  return factId;
}

function userCorrection(factId: string, text: string): string {
  return value(
    correct(store.context, {
      factId,
      text,
      origin: "user_typed",
      actor: "user",
      quote: null,
      sourceRef: null,
      layer: ME_ONLY,
    }),
  ).factId;
}

function aiCorrection(factId: string, text: string): string {
  return value(
    correct(store.context, {
      factId,
      text,
      origin: "ai_inferred",
      actor: "ai:claude-code",
      quote: null,
      sourceRef: null,
      layer: ME_ONLY,
    }),
  ).factId;
}

function exists(factId: string): boolean {
  return store.count("SELECT count(*) AS n FROM facts WHERE id = ?", [factId]) === 1;
}

function episodeOf(factId: string): string {
  return store.fact(factId).episodeId;
}

function episodeExists(episodeId: string): boolean {
  return store.count("SELECT count(*) AS n FROM episodes WHERE id = ?", [episodeId]) === 1;
}

function plan(rootId: string, answers: DeleteAnswers = new Map()): DeletePlan {
  const planned = planDelete(store.database, rootId, answers);
  if (planned === undefined) throw new Error(`no plan for ${rootId}`);
  return planned;
}

/** Deletes with these answers, and checks the purge closed its gate. */
function deleteWith(rootId: string, answers: DeleteAnswers = new Map()): Deleted {
  const issued = value(issueDeleteCode(store.deleteContext, rootId, answers));
  const deleted = value(confirmDelete(store.context, rootId, issued.code, noView));
  expect(store.count("SELECT count(*) AS n FROM purge_gate")).toBe(0);
  return deleted;
}

describe("the delete code", () => {
  it("permanent delete needs a matching unexpired code", () => {
    const factId = typedCard("The vault code is 4471");
    expect(confirmDelete(store.context, factId, "ABCDEF", noView)).toEqual(
      err({ kind: "no-code" }),
    );

    const issued = value(issueDeleteCode(store.deleteContext, factId, new Map()));
    expect(issued.code).toMatch(/^[A-HJKMNP-TV-Z2-9]{6}$/);
    const wrong = issued.code === "AAAAAA" ? "BBBBBB" : "AAAAAA";
    expect(confirmDelete(store.context, factId, wrong, noView)).toEqual(
      err({ kind: "code-mismatch" }),
    );
    store.advance(DELETE_CODE_TTL_MS + 1);
    expect(confirmDelete(store.context, factId, issued.code, noView)).toEqual(
      err({ kind: "code-expired" }),
    );
    expect(exists(factId)).toBe(true);

    const again = value(issueDeleteCode(store.deleteContext, factId, new Map()));
    store.advance(DELETE_CODE_TTL_MS);
    value(confirmDelete(store.context, factId, ` ${again.code.toLowerCase()} `, noView));
    expect(exists(factId)).toBe(false);
  });

  it("replaces an earlier code for the same card", () => {
    const factId = typedCard("The vault code is 4471");
    const first = value(issueDeleteCode(store.deleteContext, factId, new Map()));
    const second = value(issueDeleteCode(store.deleteContext, factId, new Map()));
    expect(second.code).not.toBe(first.code);
    expect(confirmDelete(store.context, factId, first.code, noView)).toEqual(
      err({ kind: "code-mismatch" }),
    );
    expect(store.count("SELECT count(*) AS n FROM delete_codes")).toBe(1);
  });

  it("removes the pending code after five wrong codes, so only a new code works", () => {
    const factId = typedCard("The vault code is 4471");
    const issued = value(issueDeleteCode(store.deleteContext, factId, new Map()));
    const wrong = issued.code === "AAAAAA" ? "BBBBBB" : "AAAAAA";
    const outcomes = Array.from({ length: DELETE_CODE_MAX_WRONG }, () =>
      confirmDelete(store.context, factId, wrong, noView),
    );
    expect(outcomes).toEqual([
      err({ kind: "code-mismatch" }),
      err({ kind: "code-mismatch" }),
      err({ kind: "code-mismatch" }),
      err({ kind: "code-mismatch" }),
      err({ kind: "code-locked" }),
    ]);
    expect(confirmDelete(store.context, factId, issued.code, noView)).toEqual(
      err({ kind: "no-code" }),
    );
    expect(exists(factId)).toBe(true);

    const fresh = value(issueDeleteCode(store.deleteContext, factId, new Map()));
    value(confirmDelete(store.context, factId, fresh.code, noView));
    expect(exists(factId)).toBe(false);
  });

  it("commits the count of wrong codes, so another connection sees it", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lomet-wrong-codes-"));
    const file = path.join(directory, "brain.db");
    const first = openTestStore({ kind: "file", path: file });
    const second = openTestStore({ kind: "file", path: file });
    try {
      const factId = value(remember(first.context, typed("The vault code is 4471"))).factId;
      const issued = value(issueDeleteCode(first.deleteContext, factId, new Map()));
      const wrong = issued.code === "AAAAAA" ? "BBBBBB" : "AAAAAA";
      for (let attempt = 1; attempt < DELETE_CODE_MAX_WRONG; attempt++) {
        confirmDelete(first.context, factId, wrong, noView);
      }
      expect(confirmDelete(second.context, factId, wrong, noView)).toEqual(
        err({ kind: "code-locked" }),
      );
      expect(first.count("SELECT count(*) AS n FROM delete_codes")).toBe(0);
    } finally {
      first.close();
      second.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("starts the count again when a new code is issued", () => {
    const factId = typedCard("The vault code is 4471");
    const first = value(issueDeleteCode(store.deleteContext, factId, new Map()));
    const wrong = first.code === "AAAAAA" ? "BBBBBB" : "AAAAAA";
    for (let attempt = 1; attempt < DELETE_CODE_MAX_WRONG; attempt++) {
      confirmDelete(store.context, factId, wrong, noView);
    }
    const second = value(issueDeleteCode(store.deleteContext, factId, new Map()));
    const wrongAgain = second.code === "AAAAAA" ? "BBBBBB" : "AAAAAA";
    expect(confirmDelete(store.context, factId, wrongAgain, noView)).toEqual(
      err({ kind: "code-mismatch" }),
    );
    value(confirmDelete(store.context, factId, second.code, noView));
    expect(exists(factId)).toBe(false);
  });

  it("removes a code whose stored plan cannot be read on the first wrong code", () => {
    const factId = typedCard("The vault code is 4471");
    const issued = value(issueDeleteCode(store.deleteContext, factId, new Map()));
    store.write("UPDATE delete_codes SET plan_json = NULL WHERE fact_id = ?", [factId]);
    const wrong = issued.code === "AAAAAA" ? "BBBBBB" : "AAAAAA";
    expect(confirmDelete(store.context, factId, wrong, noView)).toEqual(
      err({ kind: "code-locked" }),
    );
    expect(store.count("SELECT count(*) AS n FROM delete_codes")).toBe(0);
  });

  it("keeps ids and answers in the code row and never the card text or the code", () => {
    const factId = typedCard("The vault code is 4471");
    const issued = value(issueDeleteCode(store.deleteContext, factId, new Map()));
    const row = store.database.get("SELECT code_hash, plan_json FROM delete_codes");
    expect(JSON.stringify(row)).not.toContain("vault code is 4471");
    expect(JSON.stringify(row)).not.toContain(issued.code);
    expect(JSON.parse(String(row?.plan_json))).toEqual({
      cards: [factId],
      episodes: [episodeOf(factId)],
      prompts: [],
      answers: { prompts: false },
    });
  });

  it("returns not-found for a card that does not exist", () => {
    expect(planDelete(store.database, "01JDQ00000000000000000MISS", new Map())).toBeUndefined();
    expect(issueDeleteCode(store.deleteContext, "01JDQ00000000000000000MISS", new Map())).toEqual(
      err({ kind: "not-found" }),
    );
  });

  it("throws when the random source never gives a usable byte", () => {
    const factId = typedCard("The vault code is 4471");
    const broken = {
      ...store.deleteContext,
      randomBytes: (length: number) => new Uint8Array(length).fill(255),
    };
    expect(() => issueDeleteCode(broken, factId, new Map())).toThrow(/random source/);
  });
});

describe("the delete plan", () => {
  it("lists the shared episode, every card in the supersede chain and the matching recent prompts before asking", () => {
    const originalId = typedCard("We deploy from the release branch");
    const rootId = userCorrection(originalId, "We deploy from the release branch on Fridays");
    const pendingId = aiCorrection(rootId, "We deploy from main on Fridays");
    const sharerId = cardCitingEpisode(episodeOf(rootId), "Deploys need a green build");
    recordPrompt(store, "note: we deploy from the release branch on fridays, always");
    store.advance(HOUR_MS);
    recordPrompt(store, "what is the weather like");

    const planned = plan(rootId);

    expect(planned.places.map(({ place, answer }) => [place.kind, place.ref, answer])).toEqual([
      ["shared-episode", `episode:${episodeOf(rootId)}`, undefined],
      ["chain-card", `card:${originalId}`, undefined],
      ["chain-card", `card:${pendingId}`, undefined],
      ["recent-prompts", "prompts", undefined],
    ]);
    expect(planned.places[0]?.place).toMatchObject({
      citedBy: [{ id: sharerId, text: "Deploys need a green build" }],
    });
    expect(planned.places[1]?.place).toMatchObject({
      card: { id: originalId, status: "superseded", text: "We deploy from the release branch" },
    });
    expect(planned.places[3]?.place).toEqual({
      kind: "recent-prompts",
      ref: "prompts",
      count: 2,
      matching: 1,
      lastAgesOutAt: new Date(store.context.nowMs() + 24 * HOUR_MS).toISOString(),
    });
    expect(planned.cards.map((card) => card.id)).toEqual([rootId]);
    expect(nextQuestion(planned)?.kind).toBe("shared-episode");
  });

  it("asks about each place once and follows the walk into cards that join the plan", () => {
    const firstId = typedCard("We deploy on Mondays");
    const secondId = userCorrection(firstId, "We deploy on Tuesdays");
    const thirdId = userCorrection(secondId, "We deploy on Wednesdays");
    const answers = new Map<string, boolean>();
    const asked: string[] = [];
    for (let question = nextQuestion(plan(thirdId, answers)); question !== undefined;) {
      asked.push(question.ref);
      answers.set(question.ref, true);
      question = nextQuestion(plan(thirdId, answers));
    }
    expect(asked).toEqual([`card:${secondId}`, `card:${firstId}`]);
    const final = plan(thirdId, answers);
    expect(final.cards.map((card) => card.id)).toEqual([thirdId, secondId, firstId]);
    expect(final.places.map(({ answer }) => answer)).toEqual([true, true]);
  });

  /** A card on the root's episode that is also the root's successor. */
  function sharerInChain(): { rootId: string; sharerId: string; episodeId: string } {
    const rootId = typedCard("We deploy on Mondays");
    const episodeId = episodeOf(rootId);
    const sharerId = cardCitingEpisode(episodeId, "We deploy on Tuesdays");
    store.write(
      "INSERT INTO edges (from_id, to_id, type, created_at) VALUES (?, ?, 'supersedes', ?)",
      [sharerId, rootId, store.isoNow()],
    );
    return { rootId, sharerId, episodeId };
  }

  it("drops a question that a later yes made moot and deletes the episode", () => {
    const { rootId, sharerId, episodeId } = sharerInChain();
    expect(plan(rootId).places.map(({ place }) => place.ref)).toEqual([
      `episode:${episodeId}`,
      `card:${sharerId}`,
    ]);
    const planned = plan(
      rootId,
      new Map([
        [`episode:${episodeId}`, false],
        [`card:${sharerId}`, true],
      ]),
    );
    expect(planned.places.map(({ place }) => place.ref)).toEqual([`card:${sharerId}`]);
    expect([planned.episodeIds, planned.keptEpisodeIds]).toEqual([[episodeId], []]);
  });

  it("keeps a yes as a record even after the place it answered is part of the plan", () => {
    const { rootId, sharerId, episodeId } = sharerInChain();
    const planned = plan(rootId, new Map([[`episode:${episodeId}`, true]]));
    expect(planned.places).toMatchObject([
      { place: { ref: `episode:${episodeId}`, citedBy: [{ id: sharerId }] }, answer: true },
    ]);
    expect(planned.cards.map((card) => card.id)).toEqual([rootId, sharerId]);
  });

  it("keeps a shared episode when the user says no and says the text stays there", () => {
    const rootId = typedCard("The vault code is 4471");
    const episodeId = episodeOf(rootId);
    const sharerId = cardCitingEpisode(episodeId, "The vault is in the basement");
    const answers = new Map([[`episode:${episodeId}`, false]]);

    const planned = plan(rootId, answers);
    expect(planned.keptEpisodeIds).toEqual([episodeId]);
    expect(planned.episodeIds).toEqual([]);
    expect(planned.places).toMatchObject([{ place: { kind: "shared-episode" }, answer: false }]);

    const issued = value(issueDeleteCode(store.deleteContext, rootId, answers));
    const deleted = value(confirmDelete(store.context, rootId, issued.code, noView));
    expect(deleted.keptEpisodeIds).toEqual([episodeId]);
    expect(store.database.get("SELECT content FROM episodes WHERE id = ?", [episodeId])).toEqual({
      content: "The vault code is 4471",
    });
    expect([exists(rootId), exists(sharerId)]).toEqual([false, true]);
  });

  it("counts an unanswered place as no in the issued plan", () => {
    const rootId = typedCard("The vault code is 4471");
    cardCitingEpisode(episodeOf(rootId), "The vault is in the basement");
    recordPrompt(store, "hello there, nothing to see here");
    const issued = value(issueDeleteCode(store.deleteContext, rootId, new Map()));
    expect(issued.plan.places.map(({ answer }) => answer)).toEqual([false, false]);
    expect(issued.plan.deletesRecentPrompts).toBe(false);
  });
});

describe("confirming a delete", () => {
  it("permanent delete removes the episode only when no other card cites it", () => {
    const firstId = typedCard("The vault code is 4471");
    const episodeId = episodeOf(firstId);
    const secondId = cardCitingEpisode(episodeId, "The vault is in the basement");

    deleteWith(firstId, new Map([[`episode:${episodeId}`, false]]));
    expect([exists(firstId), exists(secondId), episodeExists(episodeId)]).toEqual([
      false,
      true,
      true,
    ]);

    deleteWith(secondId);
    expect([exists(secondId), episodeExists(episodeId)]).toEqual([false, false]);
  });

  it("deletes every card that cites a shared episode when the user says yes", () => {
    const firstId = typedCard("The vault code is 4471");
    const episodeId = episodeOf(firstId);
    const secondId = cardCitingEpisode(episodeId, "The vault is in the basement");
    deleteWith(firstId, new Map([[`episode:${episodeId}`, true]]));
    expect([exists(firstId), exists(secondId), episodeExists(episodeId)]).toEqual([
      false,
      false,
      false,
    ]);
  });

  it("deletes the versions, uses, edges, search rows and code, and writes one tombstone per card", () => {
    const originalId = typedCard("We deploy from the release branch");
    const rootId = userCorrection(originalId, "We deploy from main");
    store.write(
      "INSERT INTO fact_uses (fact_id, client, channel, used_at) VALUES (?, 'claude-code', 'mcp', ?)",
      [rootId, store.isoNow()],
    );
    deleteWith(rootId, new Map([[`card:${originalId}`, true]]));

    for (const table of [
      "facts",
      "fact_versions",
      "fact_uses",
      "edges",
      "delete_codes",
      "episodes",
    ]) {
      expect([table, store.count(`SELECT count(*) AS n FROM ${table}`)]).toEqual([table, 0]);
    }
    for (const table of ["facts_fts_words", "facts_fts_trigram"]) {
      expect([table, store.count(`SELECT count(*) AS n FROM ${table}`)]).toEqual([table, 0]);
    }
    expect(
      store.database.all(
        "SELECT fact_id FROM ops WHERE type = 'delete' AND before_json IS NULL AND after_json IS NULL ORDER BY fact_id",
      ),
    ).toEqual([originalId, rootId].sort().map((factId) => ({ fact_id: factId })));
    expect(
      store.count(
        "SELECT count(*) AS n FROM ops WHERE before_json IS NOT NULL OR after_json IS NOT NULL",
      ),
    ).toBe(0);
  });

  it("empties every op payload that names a deleted card, and only those", () => {
    const originalId = typedCard("We deploy from the release branch");
    const rootId = userCorrection(originalId, "We deploy from main");
    const otherId = typedCard("Tabs over spaces");
    deleteWith(rootId, new Map([[`card:${originalId}`, false]]));

    // The supersede op is on the original, which stays, but it names the root.
    expect(
      store.database.get("SELECT before_json, after_json FROM ops WHERE type = 'supersede'"),
    ).toEqual({ before_json: null, after_json: null });
    for (const factId of [originalId, otherId]) {
      expect(
        store.count(
          "SELECT count(*) AS n FROM ops WHERE type = 'remember' AND fact_id = ? AND after_json IS NOT NULL",
          [factId],
        ),
      ).toBe(1);
    }
    expect(store.fact(originalId).status).toBe("superseded");
  });

  it("sets corrects_id to null on a correction that stays", () => {
    const originalId = typedCard("We deploy from the release branch");
    const pendingId = aiCorrection(originalId, "We deploy from main");
    deleteWith(originalId, new Map([[`card:${pendingId}`, false]]));
    expect(store.fact(pendingId)).toMatchObject({ correctsId: null, correctsVersion: 1 });
  });

  it("deletes every recent prompt when the user says yes and keeps them when no", () => {
    recordPrompt(store, "the vault code is 4471, remember it");
    recordPrompt(store, "unrelated prompt text here");
    const firstId = typedCard("The vault code is 4471");
    const secondId = typedCard("The safe code is 9001");
    expect(deleteWith(firstId, new Map([["prompts", false]]))).toMatchObject({
      recentPromptsDeleted: 0,
      recentPromptsKept: 2,
    });
    expect(deleteWith(secondId, new Map([["prompts", true]]))).toMatchObject({
      recentPromptsDeleted: 2,
      recentPromptsKept: 0,
    });
    expect(store.count("SELECT count(*) AS n FROM recent_prompts")).toBe(0);
  });

  it("accepts the confirm code when a recent prompt was recorded after the code was issued", () => {
    const firstId = typedCard("The vault code is 4471");
    const secondId = typedCard("The safe code is 9001");
    // No prompts when the first code is issued, so there was no question.
    const quiet = value(issueDeleteCode(store.deleteContext, firstId, new Map()));
    recordPrompt(store, "the vault code is 4471, remember it");
    expect(value(confirmDelete(store.context, firstId, quiet.code, noView))).toMatchObject({
      recentPromptsKept: 1,
    });
    // A yes deletes every row there is at the confirm, new ones too.
    const all = value(issueDeleteCode(store.deleteContext, secondId, new Map([["prompts", true]])));
    recordPrompt(store, "a prompt typed in the meantime");
    expect(value(confirmDelete(store.context, secondId, all.code, noView))).toMatchObject({
      recentPromptsDeleted: 2,
    });
  });

  it("refuses the confirm code when the plan changed since it was issued", () => {
    const rootId = typedCard("The vault code is 4471");
    const episodeId = episodeOf(rootId);
    const sharerId = cardCitingEpisode(episodeId, "The vault is in the basement");
    const issued = value(
      issueDeleteCode(store.deleteContext, rootId, new Map([[`episode:${episodeId}`, true]])),
    );
    // A new card now cites the chosen episode.
    const newcomerId = cardCitingEpisode(episodeId, "The vault has two keys");
    expect(confirmDelete(store.context, rootId, issued.code, noView)).toEqual(
      err({ kind: "plan-changed" }),
    );
    expect([rootId, sharerId, newcomerId].map(exists)).toEqual([true, true, true]);
    expect(store.count("SELECT count(*) AS n FROM ops WHERE type = 'delete'")).toBe(0);
  });

  it("refuses the confirm code when a new correction joined the chain", () => {
    const rootId = typedCard("The vault code is 4471");
    const issued = value(issueDeleteCode(store.deleteContext, rootId, new Map()));
    aiCorrection(rootId, "The vault code is 4472");
    expect(confirmDelete(store.context, rootId, issued.code, noView)).toEqual(
      err({ kind: "plan-changed" }),
    );
    expect(exists(rootId)).toBe(true);
  });

  it("refuses the confirm code when a card in the plan no longer belongs to it but still exists", () => {
    const rootId = typedCard("The vault code is 4471");
    const episodeId = episodeOf(rootId);
    const sharerId = cardCitingEpisode(episodeId, "The vault is in the basement");
    const otherEpisodeId = episodeOf(typedCard("Tabs over spaces"));
    const issued = value(
      issueDeleteCode(store.deleteContext, rootId, new Map([[`episode:${episodeId}`, true]])),
    );
    // The sharer now cites another episode, so the plan built again leaves it out.
    store.write("UPDATE facts SET episode_id = ? WHERE id = ?", [otherEpisodeId, sharerId]);
    expect(confirmDelete(store.context, rootId, issued.code, noView)).toEqual(
      err({ kind: "plan-changed" }),
    );
    expect([exists(rootId), exists(sharerId)]).toEqual([true, true]);
  });

  it("accepts the confirm code when a recent prompt in the plan aged out", () => {
    recordPrompt(store, "the vault code is 4471, remember it");
    store.advance(24 * HOUR_MS - MINUTE_MS);
    const rootId = typedCard("The vault code is 4471");
    const issued = value(
      issueDeleteCode(store.deleteContext, rootId, new Map([["prompts", true]])),
    );
    store.advance(2 * MINUTE_MS);
    expect(value(sweep(store.context)).promptsPruned).toBe(1);

    const deleted = value(confirmDelete(store.context, rootId, issued.code, noView));
    expect(deleted.recentPromptsDeleted).toBe(0);
    expect(exists(rootId)).toBe(false);
  });

  it("accepts the confirm code when a card in the plan was deleted in the meantime", () => {
    const originalId = typedCard("We deploy from the release branch");
    const rootId = userCorrection(originalId, "We deploy from main");
    const issued = value(
      issueDeleteCode(store.deleteContext, rootId, new Map([[`card:${originalId}`, true]])),
    );
    deleteWith(originalId, new Map([[`card:${rootId}`, false]]));
    const deleted = value(confirmDelete(store.context, rootId, issued.code, noView));
    expect(deleted.cardIds).toEqual([rootId]);
  });

  it("refuses a code row without a stored plan", () => {
    const rootId = typedCard("The vault code is 4471");
    const issued = value(issueDeleteCode(store.deleteContext, rootId, new Map()));
    store.write("UPDATE delete_codes SET plan_json = NULL");
    expect(confirmDelete(store.context, rootId, issued.code, noView)).toEqual(
      err({ kind: "plan-changed" }),
    );
  });

  it("leaves purge_gate empty after every purge and the delete guards armed", () => {
    const rootId = typedCard("The vault code is 4471");
    const keptId = typedCard("Tabs over spaces");
    deleteWith(rootId);
    expect(store.count("SELECT count(*) AS n FROM purge_gate")).toBe(0);
    const refused = store.database.writeTransaction(() =>
      store.database.run("DELETE FROM facts WHERE id = ?", [keptId]),
    );
    expect(refused).toMatchObject({ kind: "error", error: { kind: "sqlite-error" } });
    expect(exists(keptId)).toBe(true);
  });

  it("returns a store error when the transaction cannot start", () => {
    const rootId = typedCard("The vault code is 4471");
    const issued = value(issueDeleteCode(store.deleteContext, rootId, new Map()));
    store.database.exec("BEGIN");
    const confirmed = confirmDelete(store.context, rootId, issued.code, noView);
    const reissued = issueDeleteCode(store.deleteContext, rootId, new Map());
    store.database.exec("ROLLBACK");
    expect([confirmed, reissued]).toMatchObject([
      { kind: "error", error: { kind: "store" } },
      { kind: "error", error: { kind: "store" } },
    ]);
  });
});

describe("finishing a delete", () => {
  it("says the delete is not finished when the markdown rewrite fails, and doctor finishes it", () => {
    const rootId = typedCard("The vault code is 4471");
    const issued = value(issueDeleteCode(store.deleteContext, rootId, new Map()));

    const deleted = value(
      confirmDelete(store.context, rootId, issued.code, () => err("disk full")),
    );

    expect(deleted.finish).toEqual({
      kind: "not-finished",
      checkpointLeft: false,
      viewLeft: true,
      failures: [{ step: "view", cause: "disk full" }],
      edited: [],
    });
    expect(readPendingPurge(store.database)).toEqual({
      at: store.isoNow(),
      ops: deleted.tombstoneOpIds,
      checkpoint: false,
      view: true,
      edited: [],
    });
    // lomet doctor runs the steps left.
    expect(finishPending(store.database, noView)).toEqual({
      kind: "finished",
      tombstoneOpIds: deleted.tombstoneOpIds,
    });
    expect(readPendingPurge(store.database)).toBeUndefined();
    expect(finishPending(store.database, noView)).toEqual({ kind: "nothing-pending" });
  });

  it("reports a finished delete when every step ran", () => {
    const rootId = typedCard("The vault code is 4471");
    const issued = value(issueDeleteCode(store.deleteContext, rootId, new Map()));
    const deleted = value(confirmDelete(store.context, rootId, issued.code, noView));
    expect(deleted.finish).toEqual({ kind: "finished", tombstoneOpIds: deleted.tombstoneOpIds });
  });

  it("keeps the steps of an earlier unfinished delete when a second one runs", () => {
    const firstId = typedCard("The vault code is 4471");
    const secondId = typedCard("The safe code is 9001");
    const failing: ViewRewrite = () => err("disk full");
    const first = value(
      confirmDelete(
        store.context,
        firstId,
        value(issueDeleteCode(store.deleteContext, firstId, new Map())).code,
        failing,
      ),
    );
    const second = value(
      confirmDelete(
        store.context,
        secondId,
        value(issueDeleteCode(store.deleteContext, secondId, new Map())).code,
        failing,
      ),
    );
    expect(readPendingPurge(store.database)?.ops).toEqual([
      ...first.tombstoneOpIds,
      ...second.tombstoneOpIds,
    ]);
  });

  it("says the delete is not finished when what is left cannot be recorded", () => {
    const rootId = typedCard("The vault code is 4471");
    const issued = value(issueDeleteCode(store.deleteContext, rootId, new Map()));
    // A transaction the confirm cannot see: the purge commits, and then the
    // bookkeeping write fails to start.
    let calls = 0;
    const database = store.database;
    const flaky = {
      ...database,
      writeTransaction: <T>(work: () => T) => {
        calls++;
        if (calls === 2) {
          database.exec("BEGIN");
          const outcome = database.writeTransaction(work);
          database.exec("ROLLBACK");
          return outcome;
        }
        return database.writeTransaction(work);
      },
    };
    const deleted = value(
      confirmDelete({ ...store.context, database: flaky }, rootId, issued.code, noView),
    );
    expect(deleted.finish).toMatchObject({
      kind: "not-finished",
      checkpointLeft: false,
      viewLeft: false,
      failures: [{ step: "record" }],
    });
    expect(readPendingPurge(store.database)).toMatchObject({ checkpoint: true, view: true });
  });

  it.each(["{}", "not json"])(
    "runs every step when purge_pending cannot be read (%s), and a later delete still commits",
    (stored) => {
      store.write("INSERT INTO meta (key, value) VALUES ('purge_pending', ?)", [stored]);
      expect(readPendingPurge(store.database)).toEqual({
        at: "",
        ops: [],
        checkpoint: true,
        view: true,
        edited: [],
      });
      const rootId = typedCard("The vault code is 4471");
      const deleted = deleteWith(rootId);
      expect(deleted.finish).toEqual({ kind: "finished", tombstoneOpIds: deleted.tombstoneOpIds });
      expect(readPendingPurge(store.database)).toBeUndefined();
    },
  );

  it("never reports finished while a delete committed during the steps still has its record", () => {
    const firstId = typedCard("The vault code is 4471");
    const secondId = typedCard("The safe code is 9001");
    const first = value(
      confirmDelete(
        store.context,
        firstId,
        value(issueDeleteCode(store.deleteContext, firstId, new Map())).code,
        () => err("disk full"),
      ),
    );
    const secondCode = value(issueDeleteCode(store.deleteContext, secondId, new Map())).code;
    let second: Deleted | undefined;
    // The doctor's view rewrite runs while another process confirms a delete.
    const outcome = finishPending(store.database, () => {
      second = value(confirmDelete(store.context, secondId, secondCode, () => err("busy")));
      return ok(undefined);
    });

    expect(outcome).toEqual({
      kind: "not-finished",
      checkpointLeft: false,
      viewLeft: false,
      failures: [{ step: "concurrent" }],
      edited: [],
    });
    // The second delete's steps have not all run, so its record is still there.
    expect(readPendingPurge(store.database)).toMatchObject({
      ops: [...first.tombstoneOpIds, ...(second?.tombstoneOpIds ?? [])],
      view: true,
    });
  });

  it("counts a delete as finished when another process ran the steps during its own search", () => {
    const rootId = typedCard("The vault code is 4471");
    const issued = value(issueDeleteCode(store.deleteContext, rootId, new Map()));
    let doctor: ReturnType<typeof finishPendingPurge> | undefined;
    // Inside the view rewrite of this confirm, another process runs the steps.
    const deleted = value(
      confirmDelete(store.context, rootId, issued.code, () => {
        doctor = finishPending(store.database, noView);
        return ok(undefined);
      }),
    );
    // Doctor cannot know the delete's own search is done, so it is not finished.
    expect(doctor).toMatchObject({ kind: "not-finished", failures: [{ step: "concurrent" }] });
    expect(deleted.finish).toEqual({ kind: "finished", tombstoneOpIds: deleted.tombstoneOpIds });
    expect(readPendingPurge(store.database)).toBeUndefined();
  });

  it("keeps the record while a marker of another delete's own search is fresh, then not", () => {
    store.write("INSERT INTO meta (key, value) VALUES ('purge_pending', ?)", [
      JSON.stringify({
        at: store.isoNow(),
        ops: ["op1"],
        checkpoint: false,
        view: false,
        searches: [{ id: "op1", at: store.isoNow() }],
      }),
    ]);
    expect(finishPending(store.database, noView)).toMatchObject({
      kind: "not-finished",
      failures: [{ step: "concurrent" }],
    });
    store.advance(OWN_SEARCH_WINDOW_MS);
    expect(finishPending(store.database, noView)).toEqual({
      kind: "finished",
      tombstoneOpIds: ["op1"],
    });
    expect(readPendingPurge(store.database)).toBeUndefined();
  });
});

describe("finishing a delete while the markdown view is turned off", () => {
  /** A view that is off, with nothing in its folder on disk. */
  const viewOff: ViewRewrite = () => err(new ViewOff(false));

  function confirmWith(rootId: string, rewriteView: ViewRewrite): Deleted {
    const issued = value(issueDeleteCode(store.deleteContext, rootId, new Map()));
    return value(confirmDelete(store.context, rootId, issued.code, rewriteView));
  }

  function recordViewPage(): void {
    store.write("INSERT INTO export_files (path, sha256, written_at) VALUES (?, ?, ?)", [
      "index.md",
      "0".repeat(64),
      store.isoNow(),
    ]);
  }

  it("counts the view step done when the view never wrote a page and no rewrite failed", () => {
    const deleted = confirmWith(typedCard("The vault code is 4471"), viewOff);
    expect(deleted.finish).toEqual({ kind: "finished", tombstoneOpIds: deleted.tombstoneOpIds });
    expect(readPendingPurge(store.database)).toBeUndefined();
  });

  it("keeps the delete not finished when the view wrote pages before it was turned off", () => {
    recordViewPage();
    const deleted = confirmWith(typedCard("The vault code is 4471"), viewOff);
    expect(deleted.finish).toEqual({
      kind: "not-finished",
      checkpointLeft: false,
      viewLeft: true,
      failures: [{ step: "view-off" }],
      edited: [],
    });
    expect(readPendingPurge(store.database)).toMatchObject({ view: true, checkpoint: false });
  });

  it("keeps the delete not finished when the view folder holds files that export_files does not record", () => {
    const deleted = confirmWith(typedCard("The vault code is 4471"), () => err(new ViewOff(true)));
    expect(deleted.finish).toEqual({
      kind: "not-finished",
      checkpointLeft: false,
      viewLeft: true,
      failures: [{ step: "view-off" }],
      edited: [],
    });
  });

  it("counts an error shaped like an off view but not a ViewOff as a failed rewrite", () => {
    const deleted = confirmWith(typedCard("The vault code is 4471"), () =>
      err({ kind: "view-off", filesOnDisk: false }),
    );
    expect(deleted.finish).toMatchObject({
      kind: "not-finished",
      viewLeft: true,
      failures: [{ step: "view" }],
    });
  });

  it("keeps the delete not finished when an earlier rewrite failed and the view is now off", () => {
    const first = confirmWith(typedCard("The vault code is 4471"), () => err("disk full"));
    expect(first.finish).toMatchObject({ kind: "not-finished", viewLeft: true });
    const second = confirmWith(typedCard("The safe code is 9001"), viewOff);
    expect(second.finish).toEqual({
      kind: "not-finished",
      checkpointLeft: false,
      viewLeft: true,
      failures: [{ step: "view-off" }],
      edited: [],
    });
    expect(readPendingPurge(store.database)).toMatchObject({
      ops: [...first.tombstoneOpIds, ...second.tombstoneOpIds],
      view: true,
    });
  });

  it("keeps the delete not finished when the view is off and purge_pending could not be read", () => {
    store.write("INSERT INTO meta (key, value) VALUES ('purge_pending', 'not json')");
    const deleted = confirmWith(typedCard("The vault code is 4471"), viewOff);
    expect(deleted.finish).toMatchObject({ kind: "not-finished", viewLeft: true });
  });

  it("never counts a view step left from an earlier run done while the view is off", () => {
    // What lomet doctor sees after a confirm could not record its steps.
    store.write("INSERT INTO meta (key, value) VALUES ('purge_pending', ?)", [
      JSON.stringify({ at: store.isoNow(), ops: [], checkpoint: false, view: true }),
    ]);
    expect(finishPending(store.database, viewOff)).toEqual({
      kind: "not-finished",
      checkpointLeft: false,
      viewLeft: true,
      failures: [{ step: "view-off" }],
      edited: [],
    });
    expect(readPendingPurge(store.database)).toMatchObject({ view: true });
  });

  it("finishes the delete once the view is on again and rewritten", () => {
    recordViewPage();
    const deleted = confirmWith(typedCard("The vault code is 4471"), viewOff);
    expect(finishPending(store.database, noView)).toEqual({
      kind: "finished",
      tombstoneOpIds: deleted.tombstoneOpIds,
    });
    expect(readPendingPurge(store.database)).toBeUndefined();
  });
});

describe("finishing a delete while a file the user edited holds the text", () => {
  const notes: EditedViewFile = {
    kind: "lines",
    path: "export/lomet-wiki/mine/notes.md",
    keyId: "c".repeat(32),
    lineHmacs: ["a".repeat(64)],
    windowSets: [],
    shortForms: [],
  };
  const other: EditedViewFile = {
    kind: "lines",
    path: "export/lomet-wiki/mine/other.md",
    keyId: "c".repeat(32),
    lineHmacs: ["b".repeat(64)],
    windowSets: [],
    shortForms: [],
  };
  const notesJson = { path: notes.path, keyId: "c".repeat(32), lineHmacs: ["a".repeat(64)] };
  const holds = (file: EditedViewFile): EditedFileCheck => ({ file, found: "text" });

  function confirmWith(rootId: string, rewriteView: ViewRewrite): Deleted {
    const issued = value(issueDeleteCode(store.deleteContext, rootId, new Map()));
    return value(confirmDelete(store.context, rootId, issued.code, rewriteView));
  }

  function storedPending(): unknown {
    const raw = store.database.get("SELECT value FROM meta WHERE key = 'purge_pending'")?.value;
    return typeof raw === "string" ? JSON.parse(raw) : undefined;
  }

  it("keeps the delete not finished and records the file by path and line HMACs, never its text", () => {
    const deleted = confirmWith(typedCard("The vault code is 4471"), () =>
      err(new ViewNotClean(false, [holds(notes)])),
    );
    expect(deleted.finish).toEqual({
      kind: "not-finished",
      checkpointLeft: false,
      viewLeft: true,
      failures: [{ step: "view-edited" }],
      edited: [holds(notes)],
    });
    expect(storedPending()).toMatchObject({ view: true, edited: [notesJson] });
    expect(JSON.stringify(storedPending())).not.toContain("vault code is 4471");
    expect(JSON.stringify(storedPending())).not.toContain("sha256");
  });

  it("records a file Lomet cannot check by its path and why, with no fingerprint", () => {
    const pin: EditedViewFile = { kind: "unverifiable", path: notes.path, reason: "no-lines" };
    const deleted = confirmWith(typedCard("PIN 4471"), () =>
      err(new ViewNotClean(false, [{ file: pin, found: "unknown" }])),
    );
    expect(deleted.finish).toMatchObject({
      kind: "not-finished",
      viewLeft: true,
      failures: [{ step: "view-edited" }],
      edited: [{ file: pin, found: "unknown" }],
    });
    expect(storedPending()).toMatchObject({
      edited: [{ path: notes.path, unverifiable: "no-lines" }],
    });
  });

  it("is a write failure, not an edit, when the rewrite could not write a page", () => {
    const deleted = confirmWith(typedCard("The vault code is 4471"), () =>
      err(new ViewNotClean(true, [])),
    );
    expect(deleted.finish).toMatchObject({
      kind: "not-finished",
      viewLeft: true,
      failures: [{ step: "view" }],
      edited: [],
    });
  });

  it("gives doctor the recorded files, and finishes once the rewrite finds them clean", () => {
    confirmWith(typedCard("The vault code is 4471"), () =>
      err(new ViewNotClean(false, [holds(notes)])),
    );
    const given: (readonly unknown[])[] = [];
    const stillThere = finishPending(store.database, (edited) => {
      given.push(edited);
      return err(new ViewNotClean(false, edited.map(holds)));
    });
    expect(stillThere).toMatchObject({ kind: "not-finished", edited: [holds(notes)] });
    const clean = finishPending(store.database, (edited) => {
      given.push(edited);
      return ok(undefined);
    });
    expect(clean).toMatchObject({ kind: "finished" });
    expect(given).toEqual([[notes], [notes]]);
    expect(readPendingPurge(store.database)).toBeUndefined();
  });

  it("carries the files an earlier delete left into the next delete's record", () => {
    confirmWith(typedCard("The vault code is 4471"), () =>
      err(new ViewNotClean(false, [holds(notes)])),
    );
    const given: (readonly unknown[])[] = [];
    confirmWith(typedCard("The safe code is 9001"), (edited) => {
      given.push(edited);
      return err(new ViewNotClean(false, [...edited.map(holds), holds(other)]));
    });
    expect(given).toEqual([[notes]]);
    expect(readPendingPurge(store.database)).toMatchObject({ edited: [notes, other] });
  });

  it("keeps the recorded files while the view is off, as unchecked by that run", () => {
    const pin: EditedViewFile = { kind: "unverifiable", path: other.path, reason: "no-key" };
    confirmWith(typedCard("The vault code is 4471"), () =>
      err(new ViewNotClean(false, [holds(notes), { file: pin, found: "unknown" }])),
    );
    expect(finishPending(store.database, () => err(new ViewOff(true)))).toMatchObject({
      kind: "not-finished",
      failures: [{ step: "view-off" }],
      edited: [
        { file: notes, found: "unknown" },
        { file: pin, found: "unknown" },
      ],
    });
    expect(readPendingPurge(store.database)).toMatchObject({ edited: [notes, pin] });
  });

  it("reads a legacy record with a SHA-256 as a file Lomet cannot check, never by its hash", () => {
    store.write("INSERT INTO meta (key, value) VALUES ('purge_pending', ?)", [
      JSON.stringify({
        at: store.isoNow(),
        ops: ["op1"],
        checkpoint: false,
        view: true,
        edited: [{ path: notes.path, sha256: "d".repeat(64) }],
      }),
    ]);
    const legacy: EditedViewFile = { kind: "unverifiable", path: notes.path, reason: "legacy" };
    expect(readPendingPurge(store.database)).toMatchObject({ edited: [legacy] });
    const given: (readonly unknown[])[] = [];
    let checkpoints = 0;
    const counting: Database = {
      ...store.database,
      checkpointTruncate: () => {
        checkpoints++;
        return store.database.checkpointTruncate();
      },
    };
    // The file is still there: the rewrite cannot check it.
    const outcome = finishPending(counting, (edited) => {
      given.push(edited);
      return err(new ViewNotClean(false, [{ file: legacy, found: "unknown" }]));
    });
    expect(given).toEqual([[legacy]]);
    expect(outcome).toMatchObject({ kind: "not-finished", failures: [{ step: "view-edited" }] });
    // Written again without the hash, and checkpointed so it leaves the WAL.
    expect(JSON.stringify(storedPending())).not.toContain("d".repeat(64));
    expect(storedPending()).toMatchObject({
      edited: [{ path: notes.path, unverifiable: "legacy" }],
    });
    expect(checkpoints).toBe(1);
  });

  it("drops a legacy record once its file is gone, and finishes", () => {
    store.write("INSERT INTO meta (key, value) VALUES ('purge_pending', ?)", [
      JSON.stringify({
        at: store.isoNow(),
        ops: ["op1"],
        checkpoint: false,
        view: true,
        edited: [{ path: notes.path, sha256: "d".repeat(64) }],
      }),
    ]);
    expect(finishPending(store.database, noView)).toEqual({
      kind: "finished",
      tombstoneOpIds: ["op1"],
    });
    expect(readPendingPurge(store.database)).toBeUndefined();
  });

  it("reads an entry it cannot parse as a file Lomet cannot check, and keeps the others", () => {
    store.write("INSERT INTO meta (key, value) VALUES ('purge_pending', ?)", [
      JSON.stringify({
        at: store.isoNow(),
        ops: ["op1"],
        checkpoint: false,
        view: true,
        edited: [
          { path: notes.path, keyId: "c".repeat(32), lineHmacs: ["short"] },
          { path: other.path, unverifiable: "from-a-newer-lomet" },
          { noPath: true },
          notesJson,
        ],
      }),
    ]);
    expect(readPendingPurge(store.database)).toMatchObject({
      ops: ["op1"],
      view: true,
      edited: [
        { kind: "unverifiable", path: notes.path, reason: "unreadable" },
        { kind: "unverifiable", path: other.path, reason: "unreadable" },
        notes,
      ],
    });
  });

  it("reads a record with an empty HMAC list as a file Lomet cannot check", () => {
    store.write("INSERT INTO meta (key, value) VALUES ('purge_pending', ?)", [
      JSON.stringify({
        at: store.isoNow(),
        ops: ["op1"],
        checkpoint: false,
        view: true,
        edited: [{ path: notes.path, keyId: "c".repeat(32), lineHmacs: [] }],
      }),
    ]);
    expect(readPendingPurge(store.database)).toMatchObject({
      edited: [{ kind: "unverifiable", path: notes.path, reason: "no-lines" }],
    });
  });

  it("keeps the rest of the record when the recorded files cannot be read", () => {
    store.write("INSERT INTO meta (key, value) VALUES ('purge_pending', ?)", [
      JSON.stringify({
        at: store.isoNow(),
        ops: ["op1"],
        checkpoint: false,
        view: true,
        edited: [1],
      }),
    ]);
    expect(readPendingPurge(store.database)).toEqual({
      at: store.isoNow(),
      ops: ["op1"],
      checkpoint: false,
      view: true,
      edited: [],
    });
  });

  it("checkpoints again after removing the last recorded files, so their HMACs leave the WAL", () => {
    const deleted = confirmWith(typedCard("The vault code is 4471"), () =>
      err(new ViewNotClean(false, [holds(notes)])),
    );
    const busy: Database = {
      ...store.database,
      checkpointTruncate: () =>
        err({ kind: "checkpoint-busy", walFrames: 3, checkpointedFrames: 1 }),
    };
    // The files are clean now, but the checkpoint after removing them is busy.
    expect(finishPending(busy, noView)).toMatchObject({
      kind: "not-finished",
      checkpointLeft: true,
      viewLeft: false,
      failures: [{ step: "checkpoint" }],
      edited: [],
    });
    expect(storedPending()).toEqual({
      at: store.isoNow(),
      ops: deleted.tombstoneOpIds,
      checkpoint: true,
      view: false,
    });
    expect(finishPending(store.database, noView)).toMatchObject({ kind: "finished" });
  });

  it("reads a record written before files were recorded as having none", () => {
    store.write("INSERT INTO meta (key, value) VALUES ('purge_pending', ?)", [
      JSON.stringify({ at: store.isoNow(), ops: ["op1"], checkpoint: false, view: true }),
    ]);
    expect(readPendingPurge(store.database)).toMatchObject({ ops: ["op1"], edited: [] });
  });
});

describe("pending cards in a plan", () => {
  it("plans a pending card like any other", () => {
    const pendingId = value(remember(store.context, inferred("The vault code is 4471"))).factId;
    expect(plan(pendingId).cards).toMatchObject([{ id: pendingId, status: "pending" }]);
  });
});
