// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../../support/time-budget.js";
import { isCalendarDate, parseThaiSet, type ThaiSet } from "../../../../eval/thai/schema.js";
import { exampleSet, setBytes, type RawItem, type RawSet } from "./fixture.js";

function parsed(set: RawSet): ThaiSet {
  const result = parseThaiSet(setBytes(set));
  if (!result.ok) throw new Error(`expected the set to parse: ${JSON.stringify(result.error)}`);
  return result.value;
}

function failure(set: unknown): { at: string; reason: string } {
  const result = parseThaiSet(Buffer.from(JSON.stringify(set), "utf8"));
  if (result.ok) throw new Error("expected the set to be refused");
  if (result.error.kind !== "invalid") throw new Error("expected an invalid set");
  return { at: result.error.at, reason: result.error.reason };
}

function withFirstItem(change: (item: RawItem) => void): RawSet {
  const set = exampleSet();
  const item = set.items[0];
  if (item === undefined) throw new Error("fixture has items");
  change(item);
  return set;
}

describe("thai set schema", () => {
  it("parses the example set into items with memories, expected ids, category and author", () => {
    const set = parsed(exampleSet());
    expect(set.example).toBe(true);
    expect(set.items).toHaveLength(3);
    expect(set.items[2]).toEqual({
      id: "example-3",
      split: "test",
      memories: [
        { id: "m-editor", text: "My editor is vim.", date: "2026-10-05", source: "user_typed" },
        { id: "m-shell", text: "My shell is zsh.", date: "2026-10-05", source: "user_typed" },
      ],
      question: "Which editor and shell do I use?",
      expectedIds: ["m-editor", "m-shell"],
      category: "example-preference",
      author: "example",
    });
  });

  it("treats a set with no example field as a real set", () => {
    const set = exampleSet();
    delete set.example;
    expect(parsed(set).example).toBe(false);
  });

  it("accepts a UTF-8 byte order mark", () => {
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), setBytes(exampleSet())]);
    expect(parseThaiSet(bytes).ok).toBe(true);
  });

  it("reports text that is not JSON", () => {
    const result = parseThaiSet(Buffer.from("{ not json", "utf8"));
    expect(result.ok ? null : result.error.kind).toBe("not-json");
  });

  it("refuses a file that is not a Thai set", () => {
    expect(failure([]).at).toBe("$");
    expect(failure({ ...exampleSet(), format: "longmemeval" }).at).toBe("$.format");
    expect(failure({ ...exampleSet(), version: 2 }).at).toBe("$.version");
    expect(failure({ ...exampleSet(), example: "yes" }).at).toBe("$.example");
    expect(failure({ ...exampleSet(), items: {} }).at).toBe("$.items");
  });

  it("refuses an item whose split is neither tune nor test", () => {
    const set = withFirstItem((item) => {
      item.split = "dev";
    });
    expect(failure(set)).toEqual({ at: "$.items[0].split", reason: 'must be "tune" or "test"' });
  });

  it("refuses an expected id that names no memory of the item", () => {
    const set = withFirstItem((item) => {
      item.expected_ids = ["m-missing"];
    });
    expect(failure(set).at).toBe("$.items[0].expected_ids[0]");
  });

  it("refuses an item with no expected ids", () => {
    const set = withFirstItem((item) => {
      item.expected_ids = [];
    });
    expect(failure(set).at).toBe("$.items[0].expected_ids");
  });

  it("refuses a repeated expected id", () => {
    const set = withFirstItem((item) => {
      item.expected_ids = ["m-pm", "m-pm"];
    });
    expect(failure(set)).toEqual({
      at: "$.items[0].expected_ids[1]",
      reason: "duplicate expected id",
    });
  });

  it("refuses two memories with the same id in one item", () => {
    const set = withFirstItem((item) => {
      const [first] = item.memories;
      if (first !== undefined) item.memories.push({ ...first });
    });
    expect(failure(set)).toEqual({
      at: "$.items[0].memories[2].id",
      reason: "duplicate memory id",
    });
  });

  it("refuses an item with no memories", () => {
    const set = withFirstItem((item) => {
      item.memories = [];
    });
    expect(failure(set).at).toBe("$.items[0].memories");
  });

  it("refuses a memory date that is not a calendar date", () => {
    for (const date of ["2026-02-30", "2026-1-01", "01/10/2026", "2026-10-01T00:00"]) {
      const set = withFirstItem((item) => {
        const [first] = item.memories;
        if (first !== undefined) first.date = date;
      });
      expect(failure(set).at).toBe("$.items[0].memories[0].date");
    }
  });

  it("refuses a memory source that is not a card origin", () => {
    const set = withFirstItem((item) => {
      const [first] = item.memories;
      if (first !== undefined) first.source = "chat";
    });
    expect(failure(set).at).toBe("$.items[0].memories[0].source");
  });

  it("refuses control characters in ids, categories and authors", () => {
    const badId = withFirstItem((item) => {
      item.id = "example\u001b[31m";
    });
    const badCategory = withFirstItem((item) => {
      item.category = "pref\u0007";
    });
    const badAuthor = withFirstItem((item) => {
      item.author = "a\u0000";
    });
    expect(failure(badId)).toEqual({ at: "$.items[0].id", reason: "contains control characters" });
    expect(failure(badCategory).at).toBe("$.items[0].category");
    expect(failure(badAuthor).at).toBe("$.items[0].author");
  });

  it("refuses a C1 control character such as the single-byte CSI in a memory id", () => {
    const set = withFirstItem((item) => {
      const [first] = item.memories;
      if (first !== undefined) first.id = "m\u009b31m";
    });
    expect(failure(set)).toEqual({
      at: "$.items[0].memories[0].id",
      reason: "contains control characters",
    });
  });

  it("refuses an empty question", () => {
    const set = withFirstItem((item) => {
      item.question = "  ";
    });
    expect(failure(set)).toEqual({
      at: "$.items[0].question",
      reason: "must be a non-empty string",
    });
  });

  it("checks calendar dates, leap years included", () => {
    expect(isCalendarDate("2028-02-29")).toBe(true);
    expect(isCalendarDate("2026-02-29")).toBe(false);
    expect(isCalendarDate("2026-13-01")).toBe(false);
  });

  it("checks a 100000-character date in linear time", () => {
    const started = performance.now();
    expect(isCalendarDate(`${"1".repeat(100_000)}-01-01`)).toBe(false);
    expect(isCalendarDate(`2026-01-0${"1".repeat(100_000)}`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});
