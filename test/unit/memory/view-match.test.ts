// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The delete check's text match (docs/memory-design.md section 8.4): the
// squash tier's blockquote and Thai steps.

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import { squash, textMatcher } from "../../../src/memory/view-match.js";

function holds(fileText: string, deleted: string): boolean {
  const matcher = textMatcher(deleted);
  if (matcher === undefined) throw new Error("nothing to look for");
  return matcher.holds(fileText);
}

describe("squash", () => {
  it("drops blockquote markers at line starts only when asked", () => {
    expect(squash("> a\n>> b\n > > c\nd > e", "drop")).toBe("a b c d > e");
    expect(squash("> a\n> b", "keep")).toBe("> a > b");
  });

  it("joins Thai letters across white space and keeps other spaces as one", () => {
    expect(squash("ข้อมูล\nลับ  and\u{00A0}more", "keep")).toBe("ข้อมูลลับ and more");
  });

  it("stays linear on a long run of quote markers and spaces", () => {
    const text = `${"> \t".repeat(100_000)}x\n`.repeat(2);
    const started = performance.now();
    expect(squash(text, "drop")).toBe("x x ");
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });

  it("stays linear on Thai letters with long runs of white space that end in no Thai", () => {
    const text = `ก${" ".repeat(100_000)}x`.repeat(3);
    const started = performance.now();
    expect(squash(text, "keep")).toBe("ก xก xก x");
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});

describe("textMatcher", () => {
  it("finds a deleted text in a wrapped blockquote", () => {
    expect(
      holds(
        "> a long card about the secret\n> server password rotation\n",
        "a long card about the secret server password rotation",
      ),
    ).toBe(true);
  });

  it("finds Thai text wrapped with no space, and Thai text with a space in it joined", () => {
    expect(holds("ข้อมูลลับของวิน\nคือรหัสผ่าน\n", "ข้อมูลลับของวินคือรหัสผ่าน")).toBe(true);
    expect(holds("ข้อมูลลับของวินคือรหัสผ่าน\n", "ข้อมูลลับของวิน คือรหัสผ่าน")).toBe(true);
  });

  it("finds a text saved in NFD", () => {
    expect(holds("le cafe\u{0301} secret\n", "le caf\u{00E9} secret")).toBe(true);
  });

  it("does not find a longer word that starts with the text", () => {
    expect(holds("my secretive notebook\n", "my secret note")).toBe(false);
    expect(holds("> my secretive\n> notebook\n", "my secret note")).toBe(false);
  });

  it("does not find a text of only selectors and spaces in a file with emoji in it", () => {
    expect(holds("I \u{2764}\u{FE0F} my notes \u{FE0E}\n", "\u{FE0F} \u{FE0E}")).toBe(false);
  });

  it("has nothing to look for in a text that is only line breaks", () => {
    expect(textMatcher("\n\r\n")).toBeUndefined();
  });

  it("does not look for a short text without its leading > in every file", () => {
    expect(holds("version 5 of the notes\n", ">5")).toBe(false);
    expect(holds("> > 5 is the answer\n", ">5")).toBe(false);
    expect(holds("we said >5 here\n", ">5")).toBe(true);
  });
});
