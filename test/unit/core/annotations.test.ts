// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { parseDirective, readAnnotations } from "../../../src/core/annotations.js";
import { parseLines } from "../../../src/core/markdown.js";

function annotations(
  markdown: string,
): { verb: string; comment: number; target: number | undefined }[] {
  return readAnnotations(parseLines(markdown)).annotations.map((annotation) => ({
    verb: annotation.directive.verb,
    comment: annotation.commentLine,
    target: annotation.targetLine,
  }));
}

describe("parseDirective", () => {
  it("ignores comments that are not Lomet directives", () => {
    expect(parseDirective(" a note ")).toBeUndefined();
    expect(parseDirective(" Lomet: ignore ")).toBeUndefined();
  });

  it("parses expires with a date", () => {
    expect(parseDirective(" lomet: expires 2026-12-31 ")).toEqual({
      verb: "expires",
      date: "2026-12-31",
    });
  });

  it("parses verified without ttl as the config default", () => {
    expect(parseDirective("lomet: verified 2026-11-01")).toEqual({
      verb: "verified",
      verified: "2026-11-01",
      ttlDays: "default",
    });
  });

  it("parses verified with ttl", () => {
    expect(parseDirective("lomet: verified 2026-11-01 ttl=30d")).toEqual({
      verb: "verified",
      verified: "2026-11-01",
      ttlDays: 30,
    });
  });

  it("parses ignore and ignore-file", () => {
    expect(parseDirective("lomet: ignore")).toEqual({ verb: "ignore" });
    expect(parseDirective("lomet: ignore-file")).toEqual({ verb: "ignore-file" });
  });

  const malformed: readonly (readonly [string, string])[] = [
    ["lomet:", "missing-verb"],
    ["lomet: expire 2026-12-31", "unknown-verb"],
    ["lomet: expires", "missing-date"],
    ["lomet: verified", "missing-date"],
    ["lomet: expires 2026-02-30", "bad-date"],
    ["lomet: expires 2026-13-01", "bad-date"],
    ["lomet: expires 26-12-31", "bad-date"],
    ["lomet: verified 2026-02-30", "bad-date"],
    ["lomet: verified 2026-11-01 ttl=30", "bad-ttl"],
    ["lomet: verified 2026-11-01 ttl=0d", "bad-ttl"],
    ["lomet: verified 2026-11-01 ttl=99999d", "bad-ttl"],
    ["lomet: verified 2026-11-01 ttl=d", "bad-ttl"],
    ["lomet: verified 2026-11-01 ttl=3xd", "bad-ttl"],
    ["lomet: verified 2026-11-01 days=30", "bad-ttl"],
    ["lomet: verified 2026-11-01 ttl=30d extra", "unexpected-argument"],
    ["lomet: expires 2026-12-31 soon", "unexpected-argument"],
    ["lomet: ignore please", "unexpected-argument"],
  ];
  for (const [content, reason] of malformed) {
    it(`reports "${content}" as malformed (${reason})`, () => {
      expect(parseDirective(content)).toEqual({ verb: "malformed", reason });
    });
  }

  it("accepts 29 February in a leap year only", () => {
    expect(parseDirective("lomet: expires 2028-02-29")?.verb).toBe("expires");
    expect(parseDirective("lomet: expires 2027-02-29")?.verb).toBe("malformed");
  });
});

describe("readAnnotations", () => {
  it("applies a trailing comment to its own line", () => {
    expect(annotations("Fact. <!-- lomet: expires 2026-12-31 -->")).toEqual([
      { verb: "expires", comment: 1, target: 1 },
    ]);
  });

  it("applies a standalone comment to the next non-blank line", () => {
    expect(annotations("<!-- lomet: verified 2026-11-01 -->\n\n- Fact.")).toEqual([
      { verb: "verified", comment: 1, target: 3 },
    ]);
  });

  it("skips over stacked standalone directives to reach the fact line", () => {
    expect(
      annotations("<!-- lomet: ignore -->\n<!-- lomet: expires 2026-12-31 -->\nFact."),
    ).toEqual([
      { verb: "ignore", comment: 1, target: 3 },
      { verb: "expires", comment: 2, target: 3 },
    ]);
  });

  it("treats a line with prose and a comment as trailing", () => {
    expect(annotations("<!-- lomet: expires 2026-12-31 --> Fact.\nNext.")).toEqual([
      { verb: "expires", comment: 1, target: 1 },
    ]);
  });

  it("has no target when nothing follows a standalone directive", () => {
    expect(annotations("Fact.\n<!-- lomet: expires 2026-12-31 -->\n\n")).toEqual([
      { verb: "expires", comment: 2, target: undefined },
    ]);
  });

  it("ignores comments inside fenced code", () => {
    expect(annotations("```md\n<!-- lomet: ignore-file -->\n```")).toEqual([]);
  });

  it("reports ignore-file anywhere in the file", () => {
    const result = readAnnotations(parseLines("a\nb <!-- lomet: ignore-file -->"));
    expect(result.ignoreFile).toBe(true);
  });

  it("collects ignored lines, including a whole fenced block", () => {
    const result = readAnnotations(
      parseLines("<!-- lomet: ignore -->\n```sh\nmake a\n```\nText <!-- lomet: ignore -->"),
    );
    expect([...result.ignoredLines]).toEqual([2, 3, 4, 5]);
  });

  it("covers an unclosed fenced block to the end of the file", () => {
    const result = readAnnotations(parseLines("<!-- lomet: ignore -->\n```sh\nmake a"));
    expect([...result.ignoredLines]).toEqual([2, 3]);
  });

  it("ignores nothing when an ignore directive has no target", () => {
    expect(readAnnotations(parseLines("<!-- lomet: ignore -->")).ignoredLines.size).toBe(0);
  });

  it("keeps an ordinary comment-only line as a target", () => {
    expect(annotations("<!-- lomet: ignore -->\n<!-- a note -->")).toEqual([
      { verb: "ignore", comment: 1, target: 2 },
    ]);
  });

  it("reads several directives in one comment line", () => {
    expect(annotations("Fact <!-- lomet: ignore --> <!-- lomet: expires 2026-12-31 -->")).toEqual([
      { verb: "ignore", comment: 1, target: 1 },
      { verb: "expires", comment: 1, target: 1 },
    ]);
  });
});
