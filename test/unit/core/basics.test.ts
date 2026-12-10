// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Small pure helpers: dates, control-character stripping, repo paths, globs.

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import { addDays, daysBetween, isCalendarDate } from "../../../src/core/dates.js";
import { globProblem, matchGlob, matchGlobOrParent, matchSegment } from "../../../src/core/glob.js";
import {
  ancestorDirs,
  baseName,
  compareCodeUnits,
  joinRepoPath,
  parentDir,
  resolveRepoPath,
} from "../../../src/core/repo-path.js";
import {
  hasControlCharacters,
  stripControlCharacters,
  stripInvisibleCharacters,
} from "../../../src/core/sanitize.js";

describe("dates", () => {
  it("accepts real calendar dates", () => {
    expect(["2026-01-31", "2028-02-29", "2000-02-29"].every(isCalendarDate)).toBe(true);
  });

  it("rejects impossible or misshapen dates", () => {
    for (const text of [
      "2026-02-30",
      "1900-02-29",
      "2026-04-31",
      "2026-00-10",
      "0000-01-01",
      "2026-1-01",
      "2026/01/01",
      "abcd-ef-gh",
      "2026-01-00",
    ]) {
      expect(isCalendarDate(text), text).toBe(false);
    }
  });

  it("adds days across months and years in UTC", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-11-01", 90)).toBe("2027-01-30");
  });

  it("gives no date past 9999-12-31 or before 0001-01-01", () => {
    expect(addDays("9999-12-30", 1)).toBe("9999-12-31");
    expect(addDays("9999-12-31", 1)).toBeUndefined();
    expect(addDays("9999-12-31", 90)).toBeUndefined();
    expect(addDays("0001-01-02", -1)).toBe("0001-01-01");
    expect(addDays("0001-01-01", -1)).toBeUndefined();
    expect(addDays("2026-01-01", Number.MAX_SAFE_INTEGER)).toBeUndefined();
  });

  it("counts whole days between dates", () => {
    expect(daysBetween("2026-11-20", "2026-12-04")).toBe(14);
    expect(daysBetween("2026-11-20", "2026-11-19")).toBe(-1);
  });

  it("throws on a malformed date, which is a programmer error", () => {
    expect(() => addDays("2026-02-30", 1)).toThrow(RangeError);
  });
});

describe("sanitize", () => {
  it("leaves clean text alone", () => {
    expect(stripControlCharacters("plain text")).toBe("plain text");
  });

  it("removes CSI color sequences", () => {
    expect(stripControlCharacters("a\u001b[1;31mred\u001b[0m b")).toBe("ared b");
  });

  it("removes OSC sequences ended by BEL or ST", () => {
    expect(stripControlCharacters("x\u001b]0;title\u0007y\u001b]8;;u\u001b\\z")).toBe("xyz");
  });

  it("removes C1 CSI and OSC introducers with their sequences", () => {
    expect(stripControlCharacters("a\u009b31mb\u009dt\u0007c")).toBe("abc");
  });

  it("removes two-character escapes and stray controls, and turns tabs into spaces", () => {
    expect(stripControlCharacters("a\u001bcb\u0000\u007f\u0085c\td\r")).toBe("abc d");
  });

  it("handles an escape at the very end", () => {
    expect(stripControlCharacters("a\u001b")).toBe("a");
    expect(stripControlCharacters("a\u001b[12")).toBe("a");
    expect(stripControlCharacters("a\u001b]never")).toBe("a");
  });

  it("detects control characters", () => {
    expect(hasControlCharacters("a\u0007")).toBe(true);
    expect(hasControlCharacters("plain")).toBe(false);
  });
});

describe("stripInvisibleCharacters", () => {
  const SMILE = "\u{1F600}";
  const HEART = "❤";
  const VS15 = "\uFE0E";
  const VS16 = "\uFE0F";

  it("leaves text without invisible characters alone", () => {
    expect(stripInvisibleCharacters("I use pnpm, ใช้ pnpm")).toBe("I use pnpm, ใช้ pnpm");
  });

  it("removes format characters and every other default-ignorable code point", () => {
    const invisible = [
      "\u200B",
      "\u200D",
      "\u202E",
      "\u00AD",
      "\u{E0041}",
      "\uFE00",
      "\u{E0100}",
      "\u{E01EF}",
      "\u034F",
      "\u115F",
      "\u1160",
      "\u3164",
      "\uFFA0",
      "\u180B",
      "\u180F",
      "\uFFF0",
      "\uFFF9",
      "\u0600",
    ].join("");
    expect(stripInvisibleCharacters(`I use${invisible} pnpm${invisible}`)).toBe("I use pnpm");
  });

  it("keeps one presentation selector right after an emoji", () => {
    expect(stripInvisibleCharacters(`I ${HEART}${VS16} pnpm`)).toBe(`I ${HEART}${VS16} pnpm`);
    expect(stripInvisibleCharacters(`${SMILE}${VS15}`)).toBe(`${SMILE}${VS15}`);
  });

  it("keeps only one of a doubled presentation selector after an emoji", () => {
    expect(stripInvisibleCharacters(`${HEART}${VS16}${VS16}${VS15}`)).toBe(`${HEART}${VS16}`);
  });

  it("drops a presentation selector after a letter or another selector", () => {
    expect(stripInvisibleCharacters(`pnpm${VS16}`)).toBe("pnpm");
    expect(stripInvisibleCharacters(`${VS16}${VS16}`)).toBe("");
  });

  it("drops a selector after a digit unless a keycap follows", () => {
    const vs16 = String.fromCodePoint(0xfe0f);
    const vs15 = String.fromCodePoint(0xfe0e);
    const keycap = String.fromCodePoint(0x20e3);
    expect(stripInvisibleCharacters(`1${vs16}2${vs15}3#${vs16}*${vs15}`)).toBe("123#*");
    expect(stripInvisibleCharacters(`1${vs16}${keycap} #${vs16}${keycap}`)).toBe(
      `1${vs16}${keycap} #${vs16}${keycap}`,
    );
  });

  it("gives the same text when run twice", () => {
    const zeroWidthSpace = "\u200B";
    const once = stripInvisibleCharacters(`${HEART}${zeroWidthSpace}${VS16}${VS16}a${VS16}`);
    expect(stripInvisibleCharacters(once)).toBe(once);
  });

  it("strips 100000 characters of selectors and emoji in under 250 ms", () => {
    const long = `${SMILE}${VS16}${VS16}\uFE00\u{E0100}`.repeat(20_000);
    const started = performance.now();
    expect(stripInvisibleCharacters(long)).toBe(`${SMILE}${VS16}`.repeat(20_000));
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});

describe("repo paths", () => {
  it("splits and joins POSIX repo paths", () => {
    expect(parentDir("a/b/c.md")).toBe("a/b");
    expect(parentDir("c.md")).toBe(".");
    expect(baseName("a/b/c.md")).toBe("c.md");
    expect(joinRepoPath(".", "x")).toBe("x");
    expect(joinRepoPath("a", "x")).toBe("a/x");
  });

  it("lists a directory and its ancestors up to the root", () => {
    expect(ancestorDirs("a/b")).toEqual(["a/b", "a", "."]);
    expect(ancestorDirs(".")).toEqual(["."]);
  });

  it("resolves a relative path against a directory", () => {
    expect(resolveRepoPath("docs", "./a/../b.md")).toEqual({ kind: "inside", path: "docs/b.md" });
    expect(resolveRepoPath("docs", "..")).toEqual({ kind: "inside", path: "." });
  });

  it("reports a path that resolves outside the root", () => {
    expect(resolveRepoPath("docs", "../../secret.md")).toEqual({ kind: "outside-root" });
  });

  it("compares in code unit order", () => {
    expect(["b", "B", "a"].sort(compareCodeUnits)).toEqual(["B", "a", "b"]);
    expect(compareCodeUnits("a", "a")).toBe(0);
  });
});

describe("glob", () => {
  it("matches * within one segment only", () => {
    expect(matchGlob("docs/*.md", "docs/a.md")).toBe(true);
    expect(matchGlob("docs/*.md", "docs/sub/a.md")).toBe(false);
    expect(matchSegment("a*b*c", "axxbyyc")).toBe(true);
    expect(matchSegment("a*b", "axxbc")).toBe(false);
    expect(matchSegment("**", "")).toBe(true);
  });

  it("matches ** across zero or more segments", () => {
    expect(matchGlob("**/legacy/**", "legacy/AGENTS.md")).toBe(true);
    expect(matchGlob("**/legacy/**", "a/b/legacy/c/AGENTS.md")).toBe(true);
    expect(matchGlob("a/**/z.md", "a/z.md")).toBe(true);
    expect(matchGlob("a/**/z.md", "a/b/c/z.md")).toBe(true);
    expect(matchGlob("a/**/z.md", "b/z.md")).toBe(false);
  });

  it("matches a literal path and ignores a trailing slash", () => {
    expect(matchGlob("docs/old/", "docs/old")).toBe(true);
    expect(matchGlob("docs/old", "docs/older")).toBe(false);
  });

  it("matches a parent directory of the path", () => {
    expect(matchGlobOrParent("docs/old", "docs/old/AGENTS.md")).toBe(true);
    expect(matchGlobOrParent("docs/old", "docs/AGENTS.md")).toBe(false);
  });

  it("stays fast on a pattern with many stars", () => {
    const started = performance.now();
    matchGlob(`${"*a".repeat(200)}b`, "a".repeat(5000));
    matchGlob(`${"**/a/".repeat(50)}b`, Array.from({ length: 500 }, () => "a").join("/"));
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(500));
  });

  it("describes unusable globs", () => {
    expect(globProblem("")).toBe("empty");
    expect(globProblem("/abs")).toBe("absolute");
    expect(globProblem("C:/abs")).toBe("absolute");
    expect(globProblem("a/../b")).toBe("dot-dot");
    expect(globProblem("a//b")).toBe("empty-segment");
    expect(globProblem("a/?.md")).toBe("unsupported-syntax");
    expect(globProblem("a**b")).toBe("unsupported-syntax");
    expect(globProblem("docs/**/old/")).toBeUndefined();
  });
});
