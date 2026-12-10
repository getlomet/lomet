// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { displayWidth, stripSgr, wrapWords } from "../../../src/output/width.js";

describe("stripSgr and displayWidth", () => {
  it("ignores SGR sequences", () => {
    expect(stripSgr("\u001b[1m\u001b[31m!  \u001b[0mhello")).toBe("!  hello");
    expect(displayWidth("\u001b[1m\u001b[31m!  \u001b[0mhello")).toBe(8);
  });

  it("counts wide letters as two columns", () => {
    expect(displayWidth("日本語")).toBe(6);
    expect(displayWidth("A日B")).toBe(4);
  });

  it("counts combining marks as zero", () => {
    expect(displayWidth("e\u0301")).toBe(1);
  });
});

describe("wrapWords", () => {
  it("leaves a short line alone", () => {
    expect(wrapWords("one two", 20)).toEqual(["one two"]);
  });

  it("wraps at spaces", () => {
    expect(wrapWords("alpha beta gamma", 10)).toEqual(["alpha beta", "gamma"]);
  });

  it("hard-breaks a word with no slash at the edge", () => {
    expect(wrapWords("tiny enormousword", 6)).toEqual(["tiny", "enormo", "usword"]);
  });

  it("breaks a long path after the slash nearest the edge", () => {
    const path =
      "src/some/very/long/directory/name/that/is/missing/and/keeps/going/deeper/old-helpers-and-other-utilities.ts";
    expect(path).toHaveLength(107);
    expect(wrapWords(path, 57)).toEqual([
      "src/some/very/long/directory/name/that/is/missing/and/",
      "keeps/going/deeper/old-helpers-and-other-utilities.ts",
    ]);
    expect(wrapWords(path, 77)).toEqual([
      "src/some/very/long/directory/name/that/is/missing/and/keeps/going/deeper/",
      "old-helpers-and-other-utilities.ts",
    ]);
    for (const width of [57, 77]) {
      expect(wrapWords(path, width).every((line) => displayWidth(line) <= width)).toBe(true);
    }
  });

  it("wraps by display width, not string length", () => {
    expect(wrapWords("東京 京都 大阪", 4)).toEqual(["東京", "京都", "大阪"]);
  });
});
