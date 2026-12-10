// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Directory scope hints for script claims (docs/architecture.md D18). Every document
// below is synthetic.

import { describe, expect, it } from "vitest";
import {
  directoryScopedLines,
  hasScopePhrase,
  isHeading,
  shellComment,
} from "../../../../src/core/extract/scope-hints.js";
import { parseLines } from "../../../../src/core/markdown.js";
import { ADVERSARIAL_LENGTH, TIME_LIMIT_MS } from "./helpers.js";

function scoped(...lines: readonly string[]): number[] {
  return [...directoryScopedLines(parseLines(lines.join("\n")))].sort((a, b) => a - b);
}

describe("hasScopePhrase", () => {
  it("finds a preposition followed by a directory noun", () => {
    expect(hasScopePhrase("Run these from within a package directory")).toBe(true);
    expect(hasScopePhrase("From the project directory")).toBe(true);
    expect(hasScopePhrase("inside the docs folder")).toBe(true);
    expect(hasScopePhrase("in each crate")).toBe(true);
    expect(hasScopePhrase("in the apps/web dir")).toBe(true);
  });

  it("accepts up to five words between the preposition and the noun", () => {
    expect(hasScopePhrase("from one two three four five package")).toBe(true);
    expect(hasScopePhrase("from one two three four five six package")).toBe(false);
  });

  it("accepts plural nouns", () => {
    expect(hasScopePhrase("works in all workspaces")).toBe(true);
  });

  it("does not treat the repo root as a scope", () => {
    expect(hasScopePhrase("from the repo root")).toBe(false);
    expect(hasScopePhrase("from the root")).toBe(false);
    expect(hasScopePhrase("from the project root")).toBe(false);
    expect(hasScopePhrase("from the repo root directory")).toBe(false);
    expect(hasScopePhrase("from the top-level folder")).toBe(false);
  });

  it("does not treat the file's own directory as a scope", () => {
    expect(hasScopePhrase("run it in this directory")).toBe(false);
  });

  it("does not read package.json or the package manager as a directory", () => {
    expect(hasScopePhrase("scripts in the package.json")).toBe(false);
    expect(hasScopePhrase("set in the package manager config")).toBe(false);
  });

  it("does not match across a sentence or clause break", () => {
    expect(hasScopePhrase("Run it in CI. Package layout follows")).toBe(false);
    expect(hasScopePhrase("in CI, package builds are cached")).toBe(false);
  });

  it("needs a preposition", () => {
    expect(hasScopePhrase("the package directory")).toBe(false);
  });
});

describe("isHeading", () => {
  it("recognises ATX headings of every level", () => {
    expect(isHeading("# Title")).toBe(true);
    expect(isHeading("###### Six")).toBe(true);
    expect(isHeading("   ## Indented")).toBe(true);
    expect(isHeading("##")).toBe(true);
  });

  it("rejects text that only starts with a hash", () => {
    expect(isHeading("#hashtag")).toBe(false);
    expect(isHeading("####### Seven")).toBe(false);
    expect(isHeading("    # code")).toBe(false);
  });
});

describe("shellComment", () => {
  it("returns a whole comment line and a trailing comment", () => {
    expect(shellComment("  # From the web package")).toBe(" From the web package");
    expect(shellComment("pnpm dev # in the web package")).toBe(" in the web package");
  });

  it("ignores a hash inside a word", () => {
    expect(shellComment("echo a#b")).toBeUndefined();
  });
});

describe("directoryScopedLines", () => {
  it("scopes every line of a fenced block after a prose hint", () => {
    expect(
      scoped(
        "Run these from within a package directory:",
        "",
        "```sh",
        "pnpm dev",
        "pnpm test",
        "pnpm lint",
        "pnpm storybook",
        "```",
      ),
    ).toEqual([1, 4, 5, 6, 7]);
  });

  it("scopes lines after a comment hint in the same block", () => {
    expect(scoped("```sh", "# From the project directory", "pnpm dev", "```")).toEqual([2, 3]);
  });

  it("scopes a line with a trailing comment hint", () => {
    expect(scoped("```sh", "pnpm dev  # inside the web package", "pnpm lint", "```")).toEqual([
      2, 3,
    ]);
  });

  it("does not scope a line whose comment says the repo root", () => {
    expect(scoped("```sh", "pnpm build:docker  # from repo root", "```")).toEqual([]);
  });

  it("does not carry a comment hint into the next fenced block", () => {
    expect(
      scoped("```sh", "# in the web package", "pnpm dev", "```", "", "```sh", "pnpm lint", "```"),
    ).toEqual([2, 3]);
  });

  it("reads at most three non-blank lines back", () => {
    expect(scoped("From the web package:", "", "one", "two", "three", "`pnpm dev`")).toEqual([
      1, 3, 4, 5,
    ]);
  });

  it("scopes lines under a heading that holds a path in a code span", () => {
    expect(
      scoped("## `apps/web`", "", "Run `pnpm dev`.", "", "## Root", "Run `pnpm lint`."),
    ).toEqual([3]);
  });

  it("scopes lines under a heading that names a package next to a code span", () => {
    expect(scoped("### In the `web` package", "```sh", "pnpm dev", "```")).toEqual([3]);
  });

  it("does not scope lines under a heading without a code span", () => {
    expect(scoped("# Web package", "", "Run `pnpm dev`.")).toEqual([]);
  });

  it("does not scope lines under a heading whose code span names package.json", () => {
    expect(scoped("## Scripts in `package.json`", "", "Run `pnpm dev`.")).toEqual([]);
  });

  it("stops a prose hint at the next heading", () => {
    expect(scoped("Run from the web package.", "## Next", "Run `pnpm dev`.")).toEqual([1]);
  });

  it("stays linear on a very long document", () => {
    const document = parseLines(
      Array.from({ length: 20_000 }, (_, index) =>
        index % 2 === 0 ? "from a b c d e package" : "pnpm dev # in the web dir",
      ).join("\n"),
    );
    const started = performance.now();
    directoryScopedLines(document);
    expect(performance.now() - started).toBeLessThan(TIME_LIMIT_MS * 10);
  });

  it(`finishes hasScopePhrase on a ${String(ADVERSARIAL_LENGTH)}-char line in under ${String(TIME_LIMIT_MS)} ms`, () => {
    for (const unit of ["in ", "from a b c d e ", "within the root directory ", "in."]) {
      const text = unit.repeat(Math.ceil(ADVERSARIAL_LENGTH / unit.length));
      const started = performance.now();
      hasScopePhrase(text);
      expect(performance.now() - started).toBeLessThan(TIME_LIMIT_MS);
    }
  });
});
