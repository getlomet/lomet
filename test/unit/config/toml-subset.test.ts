// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import {
  MAX_KEY_SEGMENTS,
  parseToml,
  type TomlDocument,
  type TomlError,
  type TomlFeature,
} from "../../../src/config/toml-subset.js";

function parsed(text: string): TomlDocument {
  const outcome = parseToml(text);
  if (outcome.kind !== "ok") throw new Error(`expected ok, got ${JSON.stringify(outcome.error)}`);
  return outcome.document;
}

function failure(text: string): TomlError {
  const outcome = parseToml(text);
  if (outcome.kind !== "error") throw new Error("expected an error");
  return outcome.error;
}

function values(text: string): Record<string, unknown> {
  return Object.fromEntries(parsed(text).entries.map((entry) => [entry.key, entry.value]));
}

function timed(text: string): number {
  const started = performance.now();
  parseToml(text);
  return performance.now() - started;
}

describe("parseToml", () => {
  it("reads tables, strings, booleans, integers and comments", () => {
    const text = [
      "# Lomet",
      "top = 1",
      "[view]  # the view",
      'path = "export/wiki" # where',
      "enabled = false",
      "count = -12_345",
      "",
    ].join("\n");
    expect(values(text)).toEqual({
      top: 1,
      "view.path": "export/wiki",
      "view.enabled": false,
      "view.count": -12345,
    });
    expect(parsed(text).tables).toEqual([{ key: "view", line: 3 }]);
  });

  it("reads dotted keys and dotted table headers", () => {
    expect(values('a.b = true\n[c . d]\ne.f = "x"\n')).toEqual({
      "a.b": true,
      "c.d.e.f": "x",
    });
  });

  it("reads single-line arrays of scalars, with a trailing comma", () => {
    expect(values('kinds = [ "fact", "rule", ]\nempty = []\nmixed = [1, true, "a"]\n')).toEqual({
      kinds: ["fact", "rule"],
      empty: [],
      mixed: [1, true, "a"],
    });
  });

  it("decodes every basic string escape", () => {
    expect(values(String.raw`s = "a\"b\\c\nd\te\bf\fg\rhé\U0001F600"`)).toEqual({
      s: 'a"b\\c\nd\te\bf\fg\rhé\u{1F600}',
    });
  });

  it("keeps a # inside a string", () => {
    expect(values('s = "a # b" # c')).toEqual({ s: "a # b" });
  });

  it("handles CRLF line endings and a byte order mark", () => {
    const document = parsed('﻿[view]\r\nenabled = true\r\npath = "x"\r\n');
    expect(document.entries.map((entry) => [entry.key, entry.line])).toEqual([
      ["view.enabled", 2],
      ["view.path", 3],
    ]);
  });

  it("records where each value sits on its line", () => {
    const [entry] = parsed("  enabled =   true   # on").entries;
    expect(entry).toMatchObject({ valueStart: 14, valueEnd: 18 });
  });

  it("reads 0, -0 and +7 as integers", () => {
    expect(values("a = 0\nb = -0\nc = +7")).toEqual({ a: 0, b: 0, c: 7 });
  });

  it("accepts an empty file", () => {
    expect(parsed("")).toEqual({ entries: [], tables: [] });
  });

  it("allows a parent table after its child", () => {
    expect(values("[a.b]\nx = 1\n[a]\ny = 2")).toEqual({ "a.b.x": 1, "a.y": 2 });
  });
});

describe("rejects TOML outside the supported subset", () => {
  it.each<[string, string, TomlFeature]>([
    ["arrays of tables", "[[view]]", "array-of-tables"],
    ["multi-line strings", 's = """x"""', "multiline-string"],
    ["literal strings", "s = 'x'", "literal-string"],
    ["quoted keys", '"a b" = 1', "quoted-key"],
    ["quoted keys in a header", '[view."x"]', "quoted-key"],
    ["inline tables", "t = { a = 1 }", "inline-table"],
    ["floats", "f = 1.5", "float"],
    ["exponents", "f = 1e3", "float"],
    ["inf", "f = -inf", "special-float"],
    ["nan", "f = nan", "special-float"],
    ["dates", "d = 1979-05-27", "date-time"],
    ["times", "d = 07:32:00", "date-time"],
    ["hex integers", "n = 0xff", "non-decimal-integer"],
    ["binary integers", "n = 0b1", "non-decimal-integer"],
    ["arrays over several lines", "a = [\n1]", "multiline-array"],
    ["arrays with a comment inside", "a = [1, # x\n]", "multiline-array"],
    ["nested arrays", "a = [[1]]", "nested-array"],
  ])("%s", (_name, text, feature) => {
    expect(failure(text).problem).toEqual({ code: "unsupported", feature });
  });

  it("names the line and column of the problem", () => {
    expect(failure("[view]\nenabled = true\npath = 1.5\n")).toEqual({
      line: 3,
      column: 8,
      problem: { code: "unsupported", feature: "float" },
    });
  });
});

describe("parseToml syntax errors", () => {
  it.each([
    ["a key", "= 1", { code: "expected", what: "key" }],
    ["an equals sign", "a 1", { code: "expected", what: "equals" }],
    ["a value", "a =", { code: "expected", what: "value" }],
    ["a value before a comment", "a = # x", { code: "expected", what: "value" }],
    ["a known word", "a = yes", { code: "expected", what: "value" }],
    ["the end of the line", "a = 1 2", { code: "expected", what: "end-of-line" }],
    ["text after a header", "[a] b", { code: "expected", what: "end-of-line" }],
    ["a closing bracket", "[a", { code: "expected", what: "closing-bracket" }],
    ["a closing quote", 'a = "x', { code: "expected", what: "closing-quote" }],
    ["a comma", "a = [1 2]", { code: "expected", what: "comma-or-bracket" }],
    ["an empty key segment", "a..b = 1", { code: "expected", what: "key" }],
    ["an unknown escape", String.raw`a = "\q"`, { code: "invalid-escape" }],
    ["a short unicode escape", String.raw`a = "\u12"`, { code: "invalid-escape" }],
    ["a surrogate escape", String.raw`a = "\uD800"`, { code: "invalid-escape" }],
    ["an escape past U+10FFFF", String.raw`a = "\U00110000"`, { code: "invalid-escape" }],
    ["a leading zero", "a = 01", { code: "invalid-integer" }],
    ["a doubled underscore", "a = 1__0", { code: "invalid-integer" }],
    ["a trailing underscore", "a = 1_", { code: "invalid-integer" }],
    ["a digit first", "a = +_1", { code: "expected", what: "value" }],
    ["a huge integer", "a = 9007199254740993", { code: "integer-out-of-range" }],
  ])("expects %s", (_name, text, problem) => {
    expect(failure(text).problem).toEqual(problem);
  });

  it("rejects a control character anywhere on a line, even in a comment", () => {
    expect(failure("a = 1 # \u001b[31m")).toEqual({
      line: 1,
      column: 9,
      problem: { code: "control-character" },
    });
    expect(failure('a = "x\u0000"').problem).toEqual({ code: "control-character" });
    expect(failure("a = 1\rb = 2").problem).toEqual({ code: "control-character" });
  });

  it("allows a tab in a string and between tokens", () => {
    expect(values('a\t=\t"x\ty"')).toEqual({ a: "x\ty" });
  });
});

describe("parseToml key rules", () => {
  it.each([
    ["a key set twice", "a = 1\na = 2", { code: "duplicate-key", key: "a" }],
    ["a table defined twice", "[a]\n[a]", { code: "duplicate-table", key: "a" }],
    ["a header for a dotted table", "a.b = 1\n[a]", { code: "duplicate-table", key: "a" }],
    [
      "a dotted key into a header table",
      "[a.b]\n[a]\nb.c = 1",
      { code: "duplicate-table", key: "a.b" },
    ],
    ["a value then a table", "a = 1\n[a]", { code: "key-conflict", key: "a" }],
    ["a value as a header parent", "a = 1\n[a.b]", { code: "key-conflict", key: "a" }],
    ["a value as a dotted parent", "a = 1\na.b = 2", { code: "key-conflict", key: "a" }],
    ["a table then a value", "a.b = 1\na = 2", { code: "key-conflict", key: "a" }],
    ["a value at a header parent", "[x.a.b]\n[x]\na = 1", { code: "key-conflict", key: "x.a" }],
  ])("rejects %s", (_name, text, problem) => {
    expect(failure(text).problem).toEqual(problem);
  });

  it(`refuses keys deeper than ${String(MAX_KEY_SEGMENTS)} parts`, () => {
    const deep = Array.from({ length: MAX_KEY_SEGMENTS + 1 }, () => "k").join(".");
    expect(failure(`${deep} = 1`).problem).toEqual({ code: "key-too-deep", max: MAX_KEY_SEGMENTS });
    expect(failure(`[${deep}]`).problem).toEqual({ code: "key-too-deep", max: MAX_KEY_SEGMENTS });
    const half = Array.from({ length: 5 }, () => "k").join(".");
    expect(failure(`[${half}]\n${half} = 1`).problem).toEqual({
      code: "key-too-deep",
      max: MAX_KEY_SEGMENTS,
    });
  });
});

describe("parseToml on hostile input", () => {
  const length = 100_000;

  it("parses a 100000-char config line in under 250 ms", () => {
    const line = `path = "${"a".repeat(length)}"`;
    expect(values(line)).toEqual({ path: "a".repeat(length) });
    expect(timed(line)).toBeLessThan(timeBudgetMs(250));
  });

  it.each([
    ["escapes", `s = "${"\\n".repeat(length / 2)}"`],
    ["an unclosed string", `s = "${"\\\\".repeat(length / 2)}`],
    ["a long comment", `# ${"#".repeat(length)}`],
    ["a long bare key", `${"k".repeat(length)} = 1`],
    ["many dots", `${"k.".repeat(length / 2)}k = 1`],
    ["a long number", `n = ${"1_".repeat(length / 2)}1`],
    ["a long array", `a = [${"1,".repeat(length / 2)}]`],
    ["an unclosed array", `a = [${"1, ".repeat(length / 3)}`],
    ["spaces before an error", `a = ${" ".repeat(length)}x`],
    ["many open brackets", "[".repeat(length)],
    ["many equals signs", `a ${"=".repeat(length)}`],
    ["many lines", "a = 1\n".repeat(length / 6)],
  ])("stays linear on %s", (_name, text) => {
    expect(timed(text)).toBeLessThan(timeBudgetMs(250));
  });

  it("stays linear on many distinct keys", () => {
    const text = Array.from({ length: 10_000 }, (_unused, index) => `k${String(index)} = 1`).join(
      "\n",
    );
    expect(parsed(text).entries).toHaveLength(10_000);
    expect(timed(text)).toBeLessThan(timeBudgetMs(250));
  });
});
