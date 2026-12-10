// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../../support/time-budget.js";
import {
  blockIdFor,
  cardLine,
  displayText,
  escapeText,
  parseLine,
  unescapeText,
} from "../../../../src/view/markdown/line.js";

describe("card lines", () => {
  it("puts a lowercase block id from the last 12 characters at the end", () => {
    expect(blockIdFor("01JDQ7ZK3M8N9P0QRSTVWXYZAB", 12)).toBe("f-0qrstvwxyzab");
    expect(cardLine("we use pnpm", "f-0qrstvwxyzab", false)).toBe("- we use pnpm ^f-0qrstvwxyzab");
  });

  it("escapes markdown links and html so card text cannot become one", () => {
    expect(cardLine("see [x](javascript:1) <b>", "f-aaaaaaaaaaaa", false)).toBe(
      "- see \\[x\\](javascript:1) \\<b\\> ^f-aaaaaaaaaaaa",
    );
  });

  it("round-trips text that looks like a block id or a label marker", () => {
    const tricky = "ends with ^f-bbbbbbbbbbbb *(unconfirmed)* and a \\ backslash";
    const parsed = parseLine(cardLine(tricky, "f-cccccccccccc", true));
    expect(parsed).toEqual({ kind: "card", blockId: "f-cccccccccccc", text: tricky });
  });

  it("reads the label marker as part of the line, not the text", () => {
    expect(parseLine("- maybe true *(unconfirmed)* ^f-dddddddddddd")).toEqual({
      kind: "card",
      blockId: "f-dddddddddddd",
      text: "maybe true",
    });
  });

  it("flattens line breaks and strips control characters and ANSI escapes", () => {
    expect(displayText("  one\r\ntwo three \u001b[31mred\u001b[0m\u0007  ")).toBe(
      "one two three red",
    );
  });

  it("unescapes only the characters it escapes", () => {
    expect(unescapeText(escapeText("a\\b*c^d"))).toBe("a\\b*c^d");
    expect(unescapeText("keep \\n and \\")).toBe("keep \\n and \\");
  });

  it("tells card lines, plain items, headings and other lines apart", () => {
    expect(parseLine("* added by hand")).toEqual({ kind: "item", text: "added by hand" });
    expect(parseLine("## Facts  ")).toEqual({ kind: "heading", text: "Facts" });
    expect(parseLine("Some prose.")).toEqual({ kind: "other" });
    expect(parseLine("- text ^f-tooshort")).toEqual({ kind: "item", text: "text ^f-tooshort" });
  });

  it("parses a 100000-char line in under 250 ms", () => {
    const long = `- ${" ^f-".repeat(25_000)}`;
    const started = performance.now();
    parseLine(long);
    parseLine(`- ${"a ".repeat(50_000)}^f-${"a".repeat(11)}`);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});
