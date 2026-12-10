// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { dateSortKey } from "../../../../eval/baseline/corpus.js";
import type { LmeQuestion } from "../../../../eval/longmemeval/load.js";
import {
  fromLmeRetriever,
  itemAsQuestion,
  itemQuery,
  toLmeDate,
} from "../../../../eval/thai/as-question.js";
import { parseThaiSet, type ThaiItem } from "../../../../eval/thai/schema.js";
import { exampleSet, setBytes } from "./fixture.js";

function item(index: number): ThaiItem {
  const result = parseThaiSet(setBytes(exampleSet()));
  const found = result.ok ? result.value.items[index] : undefined;
  if (found === undefined) throw new Error("fixture must parse");
  return found;
}

describe("thai item as a LongMemEval question", () => {
  it("writes dates the way LongMemEval does, with the weekday", () => {
    expect(toLmeDate("2026-10-01")).toBe("2026/10/01 (Thu) 00:00");
    expect(toLmeDate("2028-02-29")).toBe("2028/02/29 (Tue) 00:00");
  });

  it("writes dates the baseline can sort", () => {
    expect(dateSortKey(toLmeDate("2026-10-05"))).toBe("202610050000");
  });

  it("makes each memory one session with one user turn", () => {
    const question = itemAsQuestion(item(0));
    expect(question.sessions).toEqual([
      {
        id: "m-pm",
        date: "2026/10/01 (Thu) 00:00",
        turns: [{ role: "user", content: "ฉันใช้pnpmมากกว่าnpm", hasAnswer: true }],
      },
      {
        id: "m-food",
        date: "2026/10/02 (Fri) 00:00",
        turns: [{ role: "user", content: "อาหารเย็นวันนี้กินข้าวผัด", hasAnswer: false }],
      },
    ]);
  });

  it("uses the expected memories as answer sessions and the category as the type", () => {
    const question = itemAsQuestion(item(2));
    expect(question.answerSessionIds).toEqual(["m-editor", "m-shell"]);
    expect(question.type).toBe("example-preference");
    expect(question.question).toBe("Which editor and shell do I use?");
  });

  it("runs a LongMemEval retriever on Thai queries through the same shape", () => {
    const lmeRetriever = fromLmeRetriever({
      name: "lme",
      retrieve: (question) => ({
        sessionIds: question.sessions.map((session) => session.id).reverse(),
        turnIds: [],
        contextChars: question.question.length,
      }),
    });
    expect(lmeRetriever.name).toBe("lme");
    expect(lmeRetriever.retrieve(itemQuery(item(1)))).toEqual({
      sessionIds: ["m-helmet", "m-bike"],
      turnIds: [],
      contextChars: "What color is my bike?".length,
    });
  });

  it("hands a LongMemEval retriever no answer sessions and no answer turns", () => {
    const seen: LmeQuestion[] = [];
    const lmeRetriever = fromLmeRetriever({
      name: "lme",
      retrieve: (question) => {
        seen.push(question);
        return { sessionIds: [], turnIds: [], contextChars: 0 };
      },
    });
    lmeRetriever.retrieve(itemQuery(item(2)));
    const [question] = seen;
    expect(question?.answerSessionIds).toEqual([]);
    expect(
      question?.sessions.flatMap((session) => session.turns.map((turn) => turn.hasAnswer)),
    ).toEqual([false, false]);
  });

  it("never marks an item as abstention, even when its id ends in _abs", () => {
    expect(itemAsQuestion({ ...item(1), id: "item_abs" }).isAbstention).toBe(false);
  });
});
