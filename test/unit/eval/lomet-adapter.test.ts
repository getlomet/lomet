// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createLometRetriever,
  cutQuery,
  lmeDateMs,
  lometFrozenConfig,
  type LometFrozenConfig,
} from "../../../eval/lomet/adapter.js";
import { parseDataset, type LmeQuestion, type LmeSession } from "../../../eval/longmemeval/load.js";
import type { Retriever } from "../../../eval/retriever.js";
import { RECALL_PARAMS } from "../../../src/memory/recall.js";
import { searchIndexSignature } from "../../../src/search/fts.js";
import { icuSegmenter } from "../search/test-segmenter.js";
import { sqlite } from "../store/sqlite.js";
import { datasetBytes } from "./fixture.js";

const CONFIG = lometFrozenConfig(icuSegmenter);

function lomet(config: LometFrozenConfig = CONFIG): Retriever {
  return createLometRetriever({ sqlite, segmenter: icuSegmenter, config });
}

function fixtureQuestion(id: string): LmeQuestion {
  const parsed = parseDataset(datasetBytes());
  const found = parsed.ok ? parsed.value.find((question) => question.id === id) : undefined;
  if (found === undefined) throw new Error(`fixture question ${id} missing`);
  return found;
}

function session(id: string, date: string, ...contents: readonly string[]): LmeSession {
  return {
    id,
    date,
    turns: contents.map((content) => ({ role: "user", content, hasAnswer: false })),
  };
}

function question(
  text: string,
  sessions: readonly LmeSession[],
  questionDate: string | null = "2024/01/31 (Wed) 12:00",
): LmeQuestion {
  return {
    id: "q",
    type: "single-session-user",
    question: text,
    questionDate,
    sessions,
    answerSessionIds: [],
    isAbstention: false,
  };
}

describe("lomet adapter", () => {
  it("adapter retrieves only through the visible recall path", () => {
    // The same turn in two sessions: remember supersedes the older card, so
    // recall, which reads only AI-visible cards, can return the newer one only.
    const retrieval = lomet().retrieve(
      question("Which bakery sells sourdough?", [
        session("old", "2024/01/02 (Tue) 09:00", "The corner bakery sells sourdough."),
        session("new", "2024/01/20 (Sat) 09:00", "The corner bakery sells sourdough."),
      ]),
    );
    expect(retrieval.sessionIds).toEqual(["new"]);
    expect(retrieval.turnIds).toEqual(["new_1"]);
  });

  it("reads no card except through recall", () => {
    // The adapter's imports from src/: the write path, recall, the index
    // sync and the store opener, and visible.js for the Me-only layer that
    // recall needs. No module that reads cards of any status.
    const source = fs.readFileSync("eval/lomet/adapter.ts", "utf8");
    const srcImports = [...source.matchAll(/from "\.\.\/\.\.\/src\/([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(srcImports.sort()).toEqual([
      "core/ulid.js",
      "memory/recall.js",
      "memory/remember.js",
      "memory/visible.js",
      "search/fts.js",
      "search/segment.js",
      "store/db.js",
    ]);
    expect(source).not.toMatch(/database\.(all|get|run|exec)\(/);
  });

  it("finds the evidence session of an English question", () => {
    const retrieval = lomet().retrieve(fixtureQuestion("q-bike"));
    expect(retrieval.sessionIds[0]).toBe("answer_bike");
    expect(retrieval.turnIds).toContain("answer_bike_1");
  });

  it("finds both evidence sessions of a mixed Thai and English question", () => {
    const retrieval = lomet().retrieve(fixtureQuestion("q-tools"));
    expect(retrieval.sessionIds.slice(0, 2).sort()).toEqual(["answer_editor", "answer_pm"]);
  });

  it("ranks each session once, at its best card", () => {
    const retrieval = lomet().retrieve(
      question("kayak paddle", [
        session("both", "2024/01/02 (Tue) 09:00", "My kayak paddle broke.", "The kayak is red."),
        session("one", "2024/01/03 (Wed) 09:00", "I sold the paddle."),
      ]),
    );
    expect(retrieval.sessionIds).toEqual(["both", "one"]);
    expect(retrieval.turnIds[0]).toBe("both_1");
  });

  it("leaves sessions no card matched unranked", () => {
    const retrieval = lomet().retrieve(
      question("telescope", [session("s", "2024/01/02 (Tue) 09:00", "I baked bread today.")]),
    );
    expect(retrieval).toEqual({ sessionIds: [], turnIds: [], contextChars: 0 });
  });

  it("ranks the newer of two equally good sessions first, whatever the haystack order", () => {
    const retrieval = lomet().retrieve(
      question("green tea", [
        session("newer", "2024/01/20 (Sat) 09:00", "Green tea every evening."),
        session("older", "2024/01/02 (Tue) 09:00", "Green tea every morning."),
      ]),
    );
    expect(retrieval.sessionIds).toEqual(["newer", "older"]);
  });

  it("returns at most the frozen number of cards", () => {
    const sessions = Array.from({ length: 30 }, (_, index) =>
      session(`s${String(index)}`, "2024/01/02 (Tue) 09:00", `Note ${String(index)} on gliders.`),
    );
    const retrieval = lomet().retrieve(question("gliders", sessions));
    expect(retrieval.turnIds).toHaveLength(CONFIG.maxCards);
  });

  it("stays within the frozen token budget", () => {
    const long = "glider ".repeat(1500);
    const sessions = Array.from({ length: 12 }, (_, index) =>
      session(`s${String(index)}`, "2024/01/02 (Tue) 09:00", `${long}${String(index)}`),
    );
    const retrieval = lomet().retrieve(question("glider", sessions));
    expect(retrieval.turnIds.length).toBeGreaterThan(0);
    expect(retrieval.turnIds.length).toBeLessThan(sessions.length);
    expect(retrieval.contextChars).toBeLessThanOrEqual(CONFIG.budgetTokens * 4);
  });

  it("counts each card's text and the renderer overhead as context", () => {
    const text = "The marathon is in April.";
    const retrieval = lomet().retrieve(
      question("marathon", [session("s", "2024/01/02 (Tue) 09:00", text)]),
    );
    expect(retrieval.contextChars).toBe(text.length + RECALL_PARAMS.cardOverheadChars);
  });

  it("skips blank turns and keeps the turn numbers of the others", () => {
    const retrieval = lomet().retrieve(
      question("violin", [session("s", "2024/01/02 (Tue) 09:00", "  ", "I play the violin.")]),
    );
    expect(retrieval.turnIds).toEqual(["s_2"]);
  });

  it("finds nothing for a blank question instead of failing", () => {
    const retrieval = lomet().retrieve(
      question("   ", [session("s", "2024/01/02 (Tue) 09:00", "I play the violin.")]),
    );
    expect(retrieval.sessionIds).toEqual([]);
  });

  it("cuts a question longer than the query limit instead of failing", () => {
    const longQuestion = `violin ${"x".repeat(CONFIG.queryMaxChars * 2)}`;
    const retrieval = lomet().retrieve(
      question(longQuestion, [session("s", "2024/01/02 (Tue) 09:00", "I play the violin.")]),
    );
    expect(retrieval.sessionIds).toEqual(["s"]);
  });

  it("works with unknown dates", () => {
    const retrieval = lomet().retrieve(
      question("violin", [session("s", "someday", "I play the violin.")], null),
    );
    expect(retrieval.sessionIds).toEqual(["s"]);
  });

  it("gives the same retrieval every time", () => {
    const retriever = lomet();
    const first = retriever.retrieve(fixtureQuestion("q-tools"));
    expect(retriever.retrieve(fixtureQuestion("q-tools"))).toEqual(first);
  });

  it("is named lomet", () => {
    expect(lomet().name).toBe("lomet");
  });
});

describe("lometFrozenConfig", () => {
  it("freezes the largest budget and the card limit an MCP client gets", () => {
    expect(CONFIG).toMatchObject({
      budgetTokens: RECALL_PARAMS.maxBudgetTokens,
      maxCards: RECALL_PARAMS.defaultMaxCards,
      queryMaxChars: RECALL_PARAMS.maxQueryChars,
      cardOrigin: "user_typed",
      cardKind: "fact",
    });
  });

  it("freezes every recall weight", () => {
    expect(CONFIG.recall).toEqual(RECALL_PARAMS);
  });

  it("records the search index format, Thai support and ICU version", () => {
    expect(CONFIG.searchIndex).toBe(searchIndexSignature(icuSegmenter));
  });
});

describe("lmeDateMs", () => {
  it("reads a LongMemEval date as UTC", () => {
    expect(lmeDateMs("2023/05/20 (Sat) 02:21")).toBe(Date.UTC(2023, 4, 20, 2, 21));
  });

  it("counts an unknown or missing date as the oldest", () => {
    expect([lmeDateMs("20 May 2023"), lmeDateMs(null)]).toEqual([0, 0]);
  });
});

describe("cutQuery", () => {
  it("keeps a short query whole", () => {
    expect(cutQuery("hello", 10)).toBe("hello");
  });

  it("cuts at code points, never inside a surrogate pair", () => {
    expect(cutQuery("a😀b", 2)).toBe("a😀");
  });
});
