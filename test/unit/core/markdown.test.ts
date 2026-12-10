// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import {
  MAX_LINE_CHARS,
  parseLines,
  type MarkdownLine,
  type ProseLine,
} from "../../../src/core/markdown.js";

function kinds(text: string): string[] {
  return parseLines(text).map((line) => line.kind);
}

function prose(text: string): ProseLine {
  const [line] = parseLines(text);
  if (line?.kind !== "prose") throw new Error(`expected a prose line, got ${line?.kind ?? "none"}`);
  return line;
}

function codeSpans(text: string): string[] {
  return prose(text).inlineCode.map((span) => span.content);
}

function linkTargets(text: string): string[] {
  return prose(text).links.map((link) => link.target);
}

function comments(text: string): string[] {
  return prose(text).htmlComments.map((comment) => comment.content);
}

function fenceInfos(text: string): (string | undefined)[] {
  return parseLines(text).map((line: MarkdownLine) =>
    "fenceInfo" in line ? line.fenceInfo : undefined,
  );
}

describe("parseLines: lines", () => {
  it("returns no lines for empty input", () => {
    expect(parseLines("")).toEqual([]);
  });

  it("numbers lines from 1", () => {
    expect(parseLines("a\nb").map((line) => line.number)).toEqual([1, 2]);
  });

  it("does not add a line for a final line ending", () => {
    expect(parseLines("a\n").map((line) => line.text)).toEqual(["a"]);
  });

  it("splits on CRLF, LF and lone CR alike", () => {
    expect(parseLines("a\r\nb\rc\nd").map((line) => line.text)).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps empty lines between line endings", () => {
    expect(parseLines("a\r\n\r\nb").map((line) => line.text)).toEqual(["a", "", "b"]);
  });

  it("strips a leading BOM", () => {
    expect(parseLines("﻿hello")[0]?.text).toBe("hello");
  });

  it("marks whitespace-only lines as blank", () => {
    expect(kinds("text\n   \t\n\nmore")).toEqual(["prose", "blank", "blank", "prose"]);
  });

  it("truncates a line to 4000 characters", () => {
    expect(MAX_LINE_CHARS).toBe(4000);
    expect(parseLines("x".repeat(5000))[0]?.text).toHaveLength(4000);
  });
});

describe("parseLines: frontmatter", () => {
  it("marks YAML frontmatter at line 1 including both delimiters", () => {
    expect(kinds("---\ntitle: x\n---\ntext")).toEqual([
      "frontmatter",
      "frontmatter",
      "frontmatter",
      "prose",
    ]);
  });

  it("accepts trailing spaces on the delimiters", () => {
    expect(kinds("--- \nk: v\n---  ")).toEqual(["frontmatter", "frontmatter", "frontmatter"]);
  });

  it("ignores a --- block that does not start at line 1", () => {
    expect(kinds("text\n---\nk: v\n---")).toEqual(["prose", "prose", "prose", "prose"]);
  });

  it("is not frontmatter without a closing delimiter", () => {
    expect(kinds("---\ntitle: x")).toEqual(["prose", "prose"]);
  });

  it("does not scan frontmatter for inline syntax", () => {
    const [, middle] = parseLines("---\nk: `v`\n---");
    expect(middle).toEqual({ number: 2, text: "k: `v`", kind: "frontmatter" });
  });
});

describe("parseLines: fenced code", () => {
  it("marks a backtick fence and its content", () => {
    expect(kinds("```sh\nnpm test\n```\nafter")).toEqual([
      "fence-open",
      "code",
      "fence-close",
      "prose",
    ]);
  });

  it("marks a tilde fence", () => {
    expect(kinds("~~~\ncode\n~~~")).toEqual(["fence-open", "code", "fence-close"]);
  });

  it("gives every line in the block the lowercased first word of the info string", () => {
    expect(fenceInfos("```Bash title=x\nls\n```")).toEqual(["bash", "bash", "bash"]);
  });

  it("uses an empty info string when the fence has none", () => {
    expect(fenceInfos("```\nls\n```")).toEqual(["", "", ""]);
  });

  it("trims space before the info string", () => {
    expect(fenceInfos("```   console\n$ ls\n```")[0]).toBe("console");
  });

  it("does not close a fence with the other marker character", () => {
    expect(kinds("```\n~~~\n```")).toEqual(["fence-open", "code", "fence-close"]);
  });

  it("does not close a fence with a shorter run", () => {
    expect(kinds("````\n```\n````")).toEqual(["fence-open", "code", "fence-close"]);
  });

  it("closes a fence with a longer run", () => {
    expect(kinds("```\ncode\n`````")).toEqual(["fence-open", "code", "fence-close"]);
  });

  it("does not close a fence with a run followed by text", () => {
    expect(kinds("```\n``` not a close\n```")).toEqual(["fence-open", "code", "fence-close"]);
  });

  it("accepts trailing spaces after a closing fence", () => {
    expect(kinds("```\ncode\n```   ")).toEqual(["fence-open", "code", "fence-close"]);
  });

  it("accepts fences indented up to 3 spaces", () => {
    expect(kinds("   ```sh\n   ls\n   ```")).toEqual(["fence-open", "code", "fence-close"]);
  });

  it("does not open a fence indented 4 spaces", () => {
    expect(kinds("    ```sh")).toEqual(["prose"]);
  });

  it("does not close a fence indented 4 spaces", () => {
    expect(kinds("```\n    ```\n```")).toEqual(["fence-open", "code", "fence-close"]);
  });

  it("does not open a fence with fewer than 3 markers", () => {
    expect(kinds("``\n~~")).toEqual(["prose", "prose"]);
  });

  it("does not open a backtick fence whose info string contains a backtick", () => {
    expect(kinds("```js```")).toEqual(["prose"]);
  });

  it("opens a tilde fence whose info string contains a backtick", () => {
    expect(kinds("~~~ a`b\n~~~")).toEqual(["fence-open", "fence-close"]);
  });

  it("treats everything after an unclosed fence as code", () => {
    expect(kinds("```\na\n\nb")).toEqual(["fence-open", "code", "code", "code"]);
  });

  it("keeps blank lines inside a fence as code", () => {
    expect(kinds("```\n\n```")).toEqual(["fence-open", "code", "fence-close"]);
  });

  it("does not scan code lines for inline syntax", () => {
    expect(parseLines("```\n`x` [a](b) <!-- c -->\n```")[1]).toEqual({
      number: 2,
      text: "`x` [a](b) <!-- c -->",
      kind: "code",
      fenceInfo: "",
    });
  });
});

describe("parseLines: inline code", () => {
  it("finds a code span with its column", () => {
    expect(prose("Run `npm test` now").inlineCode).toEqual([
      { content: "npm test", column: 5, endColumn: 15 },
    ]);
  });

  it("finds several code spans on one line", () => {
    expect(codeSpans("`a` and `b`")).toEqual(["a", "b"]);
  });

  it("matches a double-backtick span that contains a single backtick", () => {
    expect(codeSpans("``a ` b``")).toEqual(["a ` b"]);
  });

  it("strips one space on each side when both sides have one", () => {
    expect(codeSpans("`` `x` ``")).toEqual(["`x`"]);
  });

  it("keeps content that is only spaces", () => {
    expect(codeSpans("`  `")).toEqual(["  "]);
  });

  it("keeps a space that is only on one side", () => {
    expect(codeSpans("` a`")).toEqual([" a"]);
  });

  it("treats an unclosed span as text", () => {
    expect(codeSpans("an `unclosed span")).toEqual([]);
  });

  it("requires a closing run of exactly the same length", () => {
    expect(codeSpans("``a`b")).toEqual([]);
  });

  it("skips an unmatched run and still finds a later span", () => {
    expect(codeSpans("``` x `y`")).toEqual(["y"]);
  });

  it("does not open a span at an escaped backtick", () => {
    expect(codeSpans("\\`not code` `code`")).toEqual([" "]);
  });

  it("takes backslashes inside a span literally", () => {
    expect(codeSpans("`a\\`")).toEqual(["a\\"]);
  });

  it("gives code spans precedence over links that start later", () => {
    const line = prose("`[a](b)`");
    expect(line.inlineCode.map((span) => span.content)).toEqual(["[a](b)"]);
    expect(line.links).toEqual([]);
  });
});

describe("parseLines: links", () => {
  it("finds a link target with the column of its opening bracket", () => {
    expect(prose("See [the spec](./docs/spec.md).").links).toEqual([
      { target: "./docs/spec.md", column: 5, endColumn: 31 },
    ]);
  });

  it("finds several links on one line", () => {
    expect(linkTargets("[a](x.md) and [b](y.md)")).toEqual(["x.md", "y.md"]);
  });

  it("strips a double-quoted title", () => {
    expect(linkTargets('[a](docs/a.md "Title here")')).toEqual(["docs/a.md"]);
  });

  it("strips a single-quoted title", () => {
    expect(linkTargets("[a](docs/a.md 'Title')")).toEqual(["docs/a.md"]);
  });

  it("strips a parenthesised title", () => {
    expect(linkTargets("[a](docs/a.md (Title))")).toEqual(["docs/a.md"]);
  });

  it("allows spaces around the destination", () => {
    expect(linkTargets("[a](  docs/a.md  )")).toEqual(["docs/a.md"]);
  });

  it("reads an angle-bracket destination, which may contain spaces", () => {
    expect(linkTargets("[a](<docs/my file.md>)")).toEqual(["docs/my file.md"]);
  });

  it("rejects an angle-bracket destination containing another <", () => {
    expect(linkTargets("[a](<x<y>)")).toEqual([]);
  });

  it("rejects an unclosed angle-bracket destination", () => {
    expect(linkTargets("[a](<x")).toEqual([]);
  });

  it("allows balanced parentheses in a destination", () => {
    expect(linkTargets("[a](docs/a_(b).md)")).toEqual(["docs/a_(b).md"]);
  });

  it("rejects unbalanced parentheses in a destination", () => {
    expect(linkTargets("[a](docs/a_(b.md)")).toEqual([]);
  });

  it("rejects a destination nested deeper than 32 parentheses", () => {
    expect(linkTargets(`[a](${"(".repeat(33)}x${")".repeat(33)})`)).toEqual([]);
  });

  it("keeps an escaped parenthesis inside the destination", () => {
    expect(linkTargets("[a](x\\)y)")).toEqual(["x\\)y"]);
  });

  it("records nothing for an empty destination", () => {
    expect(linkTargets("[a]()")).toEqual([]);
  });

  it("finds an image source", () => {
    expect(linkTargets("![logo](assets/logo.png)")).toEqual(["assets/logo.png"]);
  });

  it("finds a link whose text is inline code", () => {
    const line = prose("[`src/a.ts`](src/a.ts)");
    expect(line.links).toEqual([{ target: "src/a.ts", column: 1, endColumn: 23 }]);
    expect(line.inlineCode.map((span) => span.content)).toEqual(["src/a.ts"]);
  });

  it("uses the innermost bracket when brackets nest", () => {
    expect(prose("[outer [inner](x.md)").links).toEqual([
      { target: "x.md", column: 8, endColumn: 21 },
    ]);
  });

  it("ignores reference-style links", () => {
    expect(linkTargets("[a][ref] and [b]")).toEqual([]);
  });

  it("requires the parenthesis right after the bracket", () => {
    expect(linkTargets("[a] (x.md)")).toEqual([]);
  });

  it("ignores an escaped opening bracket", () => {
    expect(linkTargets("\\[a](x.md)")).toEqual([]);
  });

  it("keeps quotes that are part of a bare destination", () => {
    expect(linkTargets('[a](x"t")')).toEqual(['x"t"']);
  });

  it("rejects a title that is not separated from the destination", () => {
    expect(linkTargets('[a](<x>"t")')).toEqual([]);
  });

  it("rejects text after the destination that is not a title", () => {
    expect(linkTargets("[a](x y)")).toEqual([]);
  });

  it("rejects an unclosed title", () => {
    expect(linkTargets('[a](x "title)')).toEqual([]);
  });

  it("rejects a title not followed by a closing parenthesis", () => {
    expect(linkTargets('[a](x "t" z)')).toEqual([]);
  });

  it("rejects a link with no closing parenthesis", () => {
    expect(linkTargets("[a](x")).toEqual([]);
  });

  it("does not treat a closing bracket without an opener as a link", () => {
    expect(linkTargets("a](x.md)")).toEqual([]);
  });
});

describe("parseLines: HTML comments", () => {
  it("finds a comment with its column and content", () => {
    expect(prose("Fact. <!-- lomet: expires 2026-12-31 -->").htmlComments).toEqual([
      { content: " lomet: expires 2026-12-31 ", column: 7, endColumn: 41 },
    ]);
  });

  it("finds several comments on one line", () => {
    expect(comments("<!-- a --> x <!-- b -->")).toEqual([" a ", " b "]);
  });

  it("accepts the empty comments <!--> and <!--->", () => {
    expect(comments("<!--> and <!--->")).toEqual(["", ""]);
  });

  it("ignores an unclosed comment", () => {
    expect(comments("<!-- never closed")).toEqual([]);
  });

  it("lets a comment contain another <!--", () => {
    expect(comments("<!-- a <!-- b -->")).toEqual([" a <!-- b "]);
  });

  it("hides code spans and links inside a comment", () => {
    const line = prose("<!-- `x` [a](b) -->");
    expect(line.inlineCode).toEqual([]);
    expect(line.links).toEqual([]);
  });

  it("does not find a comment inside a code span", () => {
    expect(comments("`<!-- x -->`")).toEqual([]);
  });

  it("does not treat an escaped < as a comment opener", () => {
    expect(comments("\\<!-- x -->")).toEqual([]);
  });
});

describe("parseLines: adversarial input", () => {
  const adversarialLines = [
    ["backticks", "`".repeat(100_000)],
    ["alternating backtick runs", "` ``".repeat(25_000)],
    ["open brackets", "[".repeat(100_000)],
    ["bracket-paren pairs", "[](".repeat(33_334)],
    ["unclosed link titles", '[a](b "'.repeat(14_286)],
    ["nested link titles", "[a](b (".repeat(14_286)],
    ["comment openers", "<!--".repeat(25_000)],
    ["backslashes", "\\".repeat(100_000)],
  ] as const;

  it.each(adversarialLines)("parses a 100 000-char line of %s in under 250 ms", (_name, line) => {
    parseLines("warm up `a` [b](c) <!-- d -->");
    const started = performance.now();
    const parsed = parseLines(line);
    const elapsed = performance.now() - started;
    expect(parsed).toHaveLength(1);
    expect(elapsed).toBeLessThan(timeBudgetMs(250));
  });

  it("parses 10 000 lines of fence markers in under 250 ms", () => {
    const text = "```\n".repeat(10_000);
    const started = performance.now();
    parseLines(text);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});
