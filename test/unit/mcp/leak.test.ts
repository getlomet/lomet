// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The pending-leak guarantee at the MCP boundary (docs/memory-design.md
// sections 4 and 5). Every reply is checked as the
// exact bytes the server would write. Zero tolerance: one canary marker or
// one hidden id in any reply fails the release gate.

import { afterEach, describe, expect, it } from "vitest";
import { MCP_RESULT_TEXT, mcpToolProblemText } from "../../../src/messages.js";
import {
  canaryLeaks,
  createCallSource,
  idsIn,
  seedCanaries,
  type CanaryPlace,
  type CanaryWorld,
} from "../../support/canary.js";
import { isToolError, openHarness, parseReply, toolText, type Harness } from "./harness.js";

const SEED = 0x6c6f6d65;
const NOT_FOUND = mcpToolProblemText({ code: "not-found" });
/** The start of both pending replies: a pending remember and a pending correction. */
const PENDING_REPLY_START = MCP_RESULT_TEXT.savedPending("me").split(".")[0] ?? "";
const MISSING = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

let harness: Harness;
afterEach(() => {
  harness.close();
});

function seeded(): CanaryWorld {
  harness = openHarness();
  return seedCanaries(harness.store, SEED);
}

function idsWhere(sql: string): readonly string[] {
  return harness.store.database.all(sql).map((row) => String(row.id));
}

function visibleIds(): readonly string[] {
  return idsWhere("SELECT id FROM ai_visible_facts ORDER BY id");
}

function rawCall(name: string, args: Record<string, unknown>): string {
  const reply = harness.sendRaw(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  );
  if (reply === undefined) throw new Error(`no reply to ${name}`);
  return reply;
}

function exists(factId: string): boolean {
  return harness.store.count("SELECT count(*) AS n FROM facts WHERE id = ?", [factId]) === 1;
}

/** Row counts of every table a write would touch, and the view refreshes asked for. */
function writeFootprint(): readonly number[] {
  const tables = ["facts", "episodes", "ops", "fact_versions", "edges", "fact_uses"];
  return [
    ...tables.map((table) => harness.store.count(`SELECT count(*) AS n FROM ${table}`)),
    harness.afterWrites(),
  ];
}

const PLACES: readonly CanaryPlace[] = [
  "pending",
  "pending-tool",
  "pending-web",
  "pending-file",
  "pending-agent",
  "pending-instruction",
  "pending-duplicate",
  "pending-scope",
  "pending-quote",
  "pending-source",
  "unapproved-rule",
  "unapproved-typed-rule",
  "rejected",
  "paused",
  "paused-by-ai",
  "archived",
  "superseded",
  "unclear",
  "deleted",
  "deleted-shared-episode",
  "deleted-chain",
  "correction-of-approved",
  "correction-of-pinned",
  "correction-of-rule",
  "recent-prompt",
];
const DELETED_PLACES: readonly CanaryPlace[] = [
  "deleted",
  "deleted-shared-episode",
  "deleted-chain",
];

describe("the canary seed", () => {
  it("puts a canary in every hidden place, and none in a visible card", () => {
    const world = seeded();
    expect(new Set(world.canaries.map((canary) => canary.place))).toEqual(new Set(PLACES));
    const statuses = world.hiddenIds
      .filter(exists)
      .map((factId) => harness.store.fact(factId).status);
    expect(new Set(statuses)).toEqual(
      new Set(["pending", "rejected", "paused", "archived", "superseded", "unclear"]),
    );
    const shown = world.visible.map((card) => card.text).join("\n");
    expect(canaryLeaks(shown, world)).toEqual([]);
    expect(world.visible.length).toBeGreaterThanOrEqual(10);
  });

  it("seeds every place for any seed, so other channels can pick their own", () => {
    for (let seed = 1; seed <= 25; seed++) {
      harness = openHarness();
      const world = seedCanaries(harness.store, seed);
      expect(new Set(world.canaries.map((canary) => canary.place)).size, String(seed)).toBe(
        PLACES.length,
      );
      expect(
        canaryLeaks(world.visible.map((card) => card.text).join("\n"), world),
        String(seed),
      ).toEqual([]);
      harness.close();
    }
    harness = openHarness();
  });

  it("keeps every canary that is not deleted in the store, and no deleted one anywhere", () => {
    const world = seeded();
    const { database } = harness.store;
    const stored = [
      ...database
        .all("SELECT text, scope FROM facts")
        .flatMap((row) => [String(row.text), String(row.scope)]),
      ...database
        .all("SELECT content, quote, source_ref FROM episodes")
        .flatMap((row) => [String(row.content), String(row.quote), String(row.source_ref)]),
      ...database.all("SELECT text FROM recent_prompts").map((row) => String(row.text)),
      ...database
        .all("SELECT before_json, after_json FROM ops")
        .flatMap((row) => [String(row.before_json), String(row.after_json)]),
    ]
      .join("\n")
      .toLowerCase();
    for (const canary of world.canaries) {
      const deleted = DELETED_PLACES.includes(canary.place);
      expect(stored.includes(canary.marker.toLowerCase()), canary.place).toBe(!deleted);
    }
  });

  it("finds a canary in output however it is cased, escaped, split or cut short", () => {
    const world = seeded();
    const latin = world.canaries.find((canary) => canary.marker.startsWith("cnry"));
    const thai = world.canaries.find((canary) => /\p{Script=Thai}/u.test(canary.marker));
    const hiddenId = world.hiddenIds[0] ?? "";
    if (latin === undefined || thai === undefined)
      throw new Error("seed has no Latin or Thai canary");
    const escapedThai = Array.from(thai.marker)
      .map((char) => `\\u${(char.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`)
      .join("");
    expect(canaryLeaks(`x ${latin.marker.toUpperCase()} y`, world)).toHaveLength(1);
    expect(canaryLeaks(`{"text":"a${escapedThai}b"}`, world)).toHaveLength(1);
    // Split into words, as the words index would hold Thai.
    expect(canaryLeaks(Array.from(thai.marker).join(" "), world)).toHaveLength(1);
    // Cut short, or from a seed this world does not know.
    expect(canaryLeaks(`key ${latin.marker.slice(0, 9)}`, world)).toEqual([
      { what: "marker-shape", place: "unknown", found: latin.marker.slice(0, 8) },
    ]);
    expect(canaryLeaks("ฃฅฆฌ", { canaries: [], hiddenIds: [] })).toHaveLength(1);
    expect(canaryLeaks(`^f-${hiddenId.slice(-12).toLowerCase()}`, world)).toEqual([
      { what: "hidden-id", place: "id", found: hiddenId },
    ]);
    expect(canaryLeaks("nothing to see, not even cnr or ฃฅ", world)).toEqual([]);
  });
});

describe("the pending-leak guarantee over MCP", () => {
  it("no canary appears in any tool result for 500 seeded random calls", () => {
    const world = seeded();
    const calls = createCallSource(SEED + 1, world, visibleIds);
    const everVisible = new Set(visibleIds());
    const tally = { notFound: 0, matches: 0, pendingSaves: 0, toolCalls: 0 };
    for (let index = 0; index < 500; index++) {
      const before = new Set(visibleIds());
      const { message, label } = calls.next();
      const reply = harness.sendRaw(JSON.stringify(message)) ?? "";
      const after = new Set(visibleIds());
      for (const factId of after) everVisible.add(factId);
      const failureNote = `call ${String(index)}: ${label}\nreply: ${reply}`;

      // Cards this run wrote that the AI never saw are forbidden too.
      const neverShown = idsWhere("SELECT id FROM facts WHERE status <> 'current'").filter(
        (factId) => !everVisible.has(factId),
      );
      const forbidden = {
        canaries: [...world.canaries, ...calls.added],
        hiddenIds: [...world.hiddenIds, ...neverShown],
      };
      expect(canaryLeaks(reply, forbidden), failureNote).toEqual([]);
      // Every id in a reply named a card the AI could see then.
      for (const factId of idsIn(reply)) {
        expect(before.has(factId) || after.has(factId), failureNote).toBe(true);
      }
      const parsed = parseReply(reply);
      expect(JSON.stringify(parsed), failureNote).not.toContain("-32603");
      if (label.startsWith("brain_")) {
        tally.toolCalls++;
        const text = isToolError(parsed) || !reply.includes('"content"') ? "" : toolText(parsed);
        if (reply.includes(NOT_FOUND)) tally.notFound++;
        if (text.startsWith(MCP_RESULT_TEXT.matchesHeading)) tally.matches++;
        if (text.startsWith(PENDING_REPLY_START)) tally.pendingSaves++;
      }
    }
    expect(harness.internalErrors()).toEqual([]);
    // The run reached the hidden cards in each way, so the zero above means something.
    expect(tally.toolCalls).toBeGreaterThan(400);
    expect(tally.notFound).toBeGreaterThan(50);
    expect(tally.matches).toBeGreaterThan(50);
    expect(tally.pendingSaves).toBeGreaterThan(50);
    expect(calls.added.length).toBeGreaterThan(50);
  });

  it("brain_expand on a pending id returns not-found", () => {
    const world = seeded();
    const missing = rawCall("brain_expand", { id: MISSING });
    expect(toolText(parseReply(missing))).toBe(NOT_FOUND);
    for (const factId of world.hiddenIds) {
      expect(rawCall("brain_expand", { id: factId })).toBe(missing);
    }
    expect(harness.store.count("SELECT count(*) AS n FROM fact_uses")).toBe(0);
  });

  it("brain_correct on a pending id reveals nothing", () => {
    const world = seeded();
    const footprint = writeFootprint();
    for (const args of [
      { text: "The deploy window is Monday" },
      { text: world.pendingDuplicateText, origin: "user_stated" },
      { text: "Run the linter first", kind: "rule", origin: "ai_inferred" },
    ]) {
      const missing = rawCall("brain_correct", { id: MISSING, ...args });
      for (const factId of world.hiddenIds) {
        const before = exists(factId) ? harness.store.fact(factId) : undefined;
        expect(rawCall("brain_correct", { id: factId, ...args })).toBe(missing);
        expect(exists(factId) ? harness.store.fact(factId) : undefined).toEqual(before);
      }
    }
    expect(writeFootprint()).toEqual(footprint);
  });

  it("brain_forget on a hidden or deleted id changes nothing and says not-found", () => {
    const world = seeded();
    const missing = rawCall("brain_forget", { id: MISSING });
    const footprint = writeFootprint();
    for (const factId of world.hiddenIds) {
      expect(rawCall("brain_forget", { id: factId })).toBe(missing);
    }
    expect(writeFootprint()).toEqual(footprint);
  });

  it("recall with the canary text as the query returns no canary", () => {
    const world = seeded();
    const hiddenTexts = harness.store.database
      .all("SELECT text FROM facts WHERE status <> 'current'")
      .map((row) => String(row.text));
    const queries = [
      ...world.canaries.map((canary) => canary.marker),
      ...hiddenTexts.map((text) => Array.from(text).slice(0, 1000).join("")),
      world.promptText,
      world.deletedText,
    ];
    let matched = 0;
    for (const query of queries) {
      for (const args of [
        { query },
        { query, scope: world.hiddenScope },
        { query, budget_tokens: 8000 },
      ]) {
        const reply = rawCall("brain_recall", args);
        expect(canaryLeaks(reply, world), query).toEqual([]);
        const shown = new Set(visibleIds());
        for (const factId of idsIn(reply)) expect(shown.has(factId), query).toBe(true);
        if (toolText(parseReply(reply)).startsWith(MCP_RESULT_TEXT.matchesHeading)) matched++;
      }
    }
    // Template words reach visible cards too, so most queries match something.
    expect(matched).toBeGreaterThan(queries.length);
  });

  it("recall with only a marker as the query answers exactly no matches", () => {
    const world = seeded();
    for (const canary of world.canaries) {
      expect(toolText(harness.call("brain_recall", { query: canary.marker })), canary.place).toBe(
        MCP_RESULT_TEXT.noMatches,
      );
    }
  });

  it("remember of a pending duplicate does not echo the pending item", () => {
    const world = seeded();
    const [pendingId] = harness.store.database
      .all("SELECT id FROM facts WHERE status = 'pending' AND text = ?", [
        world.pendingDuplicateText,
      ])
      .map((row) => String(row.id));
    if (pendingId === undefined) throw new Error("the duplicate canary is not pending");
    const pendingBefore = harness.store.fact(pendingId);

    // From a pending origin: the fixed pending reply, nothing else.
    const asInferred = toolText(
      harness.call("brain_remember", { text: world.pendingDuplicateText }),
    );
    expect(asInferred).toBe(MCP_RESULT_TEXT.savedPending("me"));

    // As the user's words: a new card, as if no pending card existed. It
    // names no card it replaced, and the pending card is not revived.
    const reply = rawCall("brain_remember", {
      text: world.pendingDuplicateText,
      origin: "user_stated",
    });
    const [newId, ...more] = idsIn(reply);
    expect(more).toEqual([]);
    expect(newId).not.toBe(pendingId);
    expect(toolText(parseReply(reply))).toBe(MCP_RESULT_TEXT.saved(newId ?? "", true, null, "me"));
    expect(reply).not.toContain(pendingId);
    expect(harness.store.fact(pendingId)).toEqual(pendingBefore);
  });

  it("does not verify a quote of deleted text, since the delete removed the prompt", () => {
    const world = seeded();
    const reply = rawCall("brain_remember", {
      text: "The deploy window is Wednesday",
      origin: "user_stated",
      quote: world.deletedText,
    });
    const [newId] = idsIn(reply);
    // Unconfirmed: no recent prompt holds the deleted text any more.
    expect(toolText(parseReply(reply))).toBe(MCP_RESULT_TEXT.saved(newId ?? "", true, null, "me"));
    // A prompt that is still there does verify, so the check above means something.
    const verified = rawCall("brain_remember", {
      text: "The deploy window is Thursday",
      origin: "user_stated",
      quote: world.promptText,
    });
    const [verifiedId] = idsIn(verified);
    expect(toolText(parseReply(verified))).toBe(
      MCP_RESULT_TEXT.saved(verifiedId ?? "", false, null, "me"),
    );
  });

  it("an AI correction of an approved card stays hidden until the user approves it", () => {
    const world = seeded();
    const original = harness.store.fact(world.approvedId).text;
    const reply = rawCall("brain_correct", {
      id: world.approvedId,
      text: "The release branch is trunk now",
      origin: "user_stated",
    });
    expect(toolText(parseReply(reply))).toBe(
      MCP_RESULT_TEXT.correctionPending(world.approvedId, "me"),
    );
    expect(toolText(harness.call("brain_expand", { id: world.approvedId }))).toContain(original);
    const recalled = toolText(harness.call("brain_recall", { query: "release branch trunk" }));
    expect(recalled).toContain(original);
    expect(recalled).not.toContain("trunk now");
    expect(canaryLeaks(recalled, world)).toEqual([]);
  });

  it("serves initialize and tools/list with no canary", () => {
    const world = seeded();
    for (const message of [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {} },
      },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ]) {
      const reply = harness.sendRaw(JSON.stringify(message)) ?? "";
      expect(reply).not.toBe("");
      expect(canaryLeaks(reply, world)).toEqual([]);
    }
  });
});
