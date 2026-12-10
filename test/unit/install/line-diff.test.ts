// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import { diffLines, splitLines, unifiedDiff } from "../../../src/install/line-diff.js";

describe("splitLines", () => {
  it("drops the final line break and the CR of CRLF", () => {
    expect(splitLines("a\r\nb\n")).toEqual(["a", "b"]);
    expect(splitLines("a\n\n")).toEqual(["a", ""]);
    expect(splitLines("")).toEqual([]);
  });
});

describe("unifiedDiff", () => {
  it("prints nothing for equal texts", () => {
    expect(unifiedDiff("f", "a\nb\n", "a\nb\n")).toEqual([]);
  });

  it("prints an insertion with three lines of context", () => {
    const before = "1\n2\n3\n4\n5\n6\n7\n8\n";
    const after = "1\n2\n3\n4\nnew\n5\n6\n7\n8\n";
    expect(unifiedDiff("/x/settings.json", before, after)).toEqual([
      "--- /x/settings.json",
      "+++ /x/settings.json",
      "@@ -2,6 +2,7 @@",
      " 2",
      " 3",
      " 4",
      "+new",
      " 5",
      " 6",
      " 7",
    ]);
  });

  it("shows a new file as one hunk from line 0", () => {
    expect(unifiedDiff("f", "", "a\nb\n")).toEqual([
      "--- f",
      "+++ f",
      "@@ -0,0 +1,2 @@",
      "+a",
      "+b",
    ]);
  });

  it("shows a removed file as one hunk to line 0", () => {
    expect(unifiedDiff("f", "a\n", "")).toEqual(["--- f", "+++ f", "@@ -1,1 +0,0 @@", "-a"]);
  });

  it("splits changes far apart into two hunks", () => {
    const before = Array.from({ length: 20 }, (_unused, index) => String(index)).join("\n");
    const after = before.replace("2\n", "two\n").replace("17", "seventeen");
    const hunkHeaders = unifiedDiff("f", before, after).filter((line) => line.startsWith("@@"));
    expect(hunkHeaders).toEqual(["@@ -1,6 +1,6 @@", "@@ -15,6 +15,6 @@"]);
  });

  it("pairs a change in the middle with the lines kept around it", () => {
    expect(diffLines(["a", "b", "c", "d"], ["a", "x", "c", "y", "d"], 0)).toEqual([
      {
        oldStart: 2,
        oldCount: 1,
        newStart: 2,
        newCount: 1,
        lines: [
          { kind: "removed", text: "b" },
          { kind: "added", text: "x" },
        ],
      },
      { oldStart: 3, oldCount: 0, newStart: 4, newCount: 1, lines: [{ kind: "added", text: "y" }] },
    ]);
  });

  it("falls back to remove-then-add for a very large middle, in bounded time", () => {
    const before = Array.from({ length: 2000 }, (_unused, index) => `a${String(index)}`);
    const after = Array.from({ length: 2000 }, (_unused, index) => `b${String(index)}`);
    const started = performance.now();
    const [only] = diffLines(before, after);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
    expect(only?.oldCount).toBe(2000);
    expect(only?.newCount).toBe(2000);
    expect(only?.lines[0]).toEqual({ kind: "removed", text: "a0" });
    expect(only?.lines[2000]).toEqual({ kind: "added", text: "b0" });
  });
});
