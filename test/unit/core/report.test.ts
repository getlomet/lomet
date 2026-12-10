// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { buildReport, exitCodeFor } from "../../../src/core/report.js";
import type { CheckId, Result, Status } from "../../../src/core/types.js";

function result(status: Status, file = "AGENTS.md", line = 1, check: CheckId = "path"): Result {
  const location = { file, line };
  switch (status) {
    case "pass":
      return { check, status, location, messageId: "fact.current", params: {} };
    case "wrong":
      return {
        check,
        status,
        location,
        messageId: "path.missing",
        params: { path: `p${String(line)}` },
      };
    case "warn":
      return {
        check,
        status,
        location,
        messageId: "expiry.expires-soon",
        params: { date: "2026-11-25", days: 5 },
      };
    case "unchecked":
      return {
        check,
        status,
        location,
        messageId: "fact.unchecked",
        params: { reason: "path-outside-root" },
      };
  }
}

const META = { files: ["AGENTS.md"], truncated: false, strict: false };

describe("buildReport dedupe", () => {
  const orders: readonly (readonly [Status, Status, Status])[] = [
    ["pass", "unchecked", "unchecked"],
    ["unchecked", "pass", "unchecked"],
    ["pass", "warn", "warn"],
    ["warn", "unchecked", "warn"],
    ["unchecked", "wrong", "wrong"],
    ["wrong", "warn", "wrong"],
    ["wrong", "pass", "wrong"],
  ];
  for (const [first, second, kept] of orders) {
    it(`keeps ${kept} out of ${first} then ${second} on one line`, () => {
      const report = buildReport([result(first), result(second)], META);
      expect(report.results.map((entry) => entry.status)).toEqual([kept]);
    });
  }

  it("keeps the first of two equally bad results, so evidence names the first offender", () => {
    const first = result("wrong", "AGENTS.md", 4);
    const second: Result = {
      check: "path",
      status: "wrong",
      location: { file: "AGENTS.md", line: 4 },
      messageId: "path.missing",
      params: { path: "second" },
    };
    expect(buildReport([first, second], META).results).toEqual([first]);
  });

  it("keeps results of different checks on the same line", () => {
    const report = buildReport(
      [result("wrong", "AGENTS.md", 2, "script"), result("pass", "AGENTS.md", 2, "node-version")],
      META,
    );
    expect(report.results).toHaveLength(2);
  });

  it("counts facts after dedupe", () => {
    const report = buildReport(
      [result("pass"), result("pass"), result("wrong", "AGENTS.md", 2), result("warn", "B.md", 1)],
      META,
    );
    expect(report.summary).toEqual({ facts: 3, wrong: 1, warn: 1, pass: 1, unchecked: 0 });
  });
});

describe("buildReport order", () => {
  it("sorts by file, then line, then check id", () => {
    const report = buildReport(
      [
        result("pass", "b/AGENTS.md", 1, "path"),
        result("pass", "AGENTS.md", 10, "path"),
        result("pass", "AGENTS.md", 2, "script"),
        result("pass", "AGENTS.md", 2, "expiry"),
      ],
      META,
    );
    expect(
      report.results.map(
        (entry) => `${entry.location.file}:${String(entry.location.line)}:${entry.check}`,
      ),
    ).toEqual([
      "AGENTS.md:2:expiry",
      "AGENTS.md:2:script",
      "AGENTS.md:10:path",
      "b/AGENTS.md:1:path",
    ]);
  });

  it("sorts files in code unit order and keeps the truncated flag", () => {
    const report = buildReport([], {
      files: ["b.md", "B.md", "a.md"],
      truncated: true,
      strict: false,
    });
    expect(report.files).toEqual(["B.md", "a.md", "b.md"]);
    expect(report.truncated).toBe(true);
  });
});

describe("exit codes", () => {
  const table: readonly (readonly [string, readonly Status[], boolean, 0 | 1])[] = [
    ["no results", [], false, 0],
    ["only passes", ["pass"], false, 0],
    ["a warn", ["pass", "warn"], false, 0],
    ["an unchecked", ["pass", "unchecked"], false, 0],
    ["a wrong", ["pass", "wrong"], false, 1],
    ["no results, strict", [], true, 0],
    ["only passes, strict", ["pass"], true, 0],
    ["warn only, strict", ["warn"], true, 1],
    ["unchecked only, strict", ["unchecked"], true, 1],
    ["a wrong, strict", ["wrong"], true, 1],
  ];
  for (const [name, statuses, strict, code] of table) {
    it(`exits ${String(code)} with ${name}`, () => {
      const results = statuses.map((status, index) => result(status, "AGENTS.md", index + 1));
      expect(buildReport(results, { ...META, strict }).exitCode).toBe(code);
    });
  }

  it("computes the code from a summary", () => {
    expect(exitCodeFor({ facts: 1, wrong: 0, warn: 0, pass: 0, unchecked: 1 }, true)).toBe(1);
  });
});
