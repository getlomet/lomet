// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Makefile and .gitignore readers. Makefile exclusions in docs/architecture.md section 6
// (include lines and pattern rules) are flags the make-target check reads.

import { describe, expect, it } from "vitest";
import {
  compileGitignores,
  ignoringFile,
  type GitignoreFile,
  type GitignoreQuery,
} from "../../../src/repo/gitignore.js";
import { parseMakefile } from "../../../src/repo/makefile.js";

function isGitignored(
  repoPath: string,
  files: readonly GitignoreFile[],
  query: GitignoreQuery = { isDirectory: false },
): boolean {
  return compileGitignores(files).isIgnored(repoPath, query);
}

describe("parseMakefile", () => {
  it("lists explicit targets and skips recipes, assignments and special targets", () => {
    const makefile = [
      "CC := cc",
      "FLAGS ::= -O2",
      "MODE ?= debug",
      "OUT = a:b",
      ".PHONY: build test",
      "build test: deps ## builds",
      "\techo not:a-target",
      "deps:: ; true",
      "lint: MODE = strict",
      "# docs: commented out",
    ].join("\n");
    expect(parseMakefile(makefile)).toEqual({
      targets: ["build", "deps", "lint", "test"],
      hasInclude: false,
      hasPatternRules: false,
      hasComputedTargets: false,
    });
  });

  it("flags include lines, so targets may come from elsewhere", () => {
    for (const line of ["include common.mk", "-include local.mk", "sinclude x.mk"]) {
      expect(parseMakefile(`${line}\nbuild:\n`).hasInclude).toBe(true);
    }
  });

  it("flags pattern rules", () => {
    expect(parseMakefile("%.o: %.c\n\tcc $<\n").hasPatternRules).toBe(true);
  });

  it("flags targets computed from variables", () => {
    expect(parseMakefile("$(BIN): main.c\n").hasComputedTargets).toBe(true);
  });

  it("skips define blocks", () => {
    const makefile = "define RECIPE\nfake: x\nendef\nexport define OTHER\nalso: y\nendef\nreal:\n";
    expect(parseMakefile(makefile).targets).toEqual(["real"]);
  });

  it("joins backslash continuations", () => {
    expect(parseMakefile("all: \\\n  a b\nnext:\n").targets).toEqual(["all", "next"]);
  });

  it("keeps a trailing continuation at the end of the file", () => {
    expect(parseMakefile("all: a \\").targets).toEqual(["all"]);
  });

  it("keeps an escaped hash", () => {
    expect(parseMakefile("a\\#b: x\n").targets).toEqual(["a\\#b"]);
  });
});

const root = (...lines: readonly string[]): GitignoreFile[] => [{ dir: ".", lines }];

describe("isGitignored", () => {
  it("matches a literal name at any depth", () => {
    expect(isGitignored("src/gen/out.ts", root("gen"))).toBe(true);
    expect(isGitignored("a/secret.env", root("secret.env"))).toBe(true);
  });

  it("anchors a pattern with a slash to the root", () => {
    expect(isGitignored("tmp/a.txt", root("/tmp"))).toBe(true);
    expect(isGitignored("src/tmp/a.txt", root("/tmp"))).toBe(false);
    expect(isGitignored("docs/build/a.md", root("docs/build"))).toBe(true);
  });

  it("matches simple globs", () => {
    expect(isGitignored("logs/app.log", root("*.log"))).toBe(true);
    expect(isGitignored("a/b/c.cache", root("**/*.cache"))).toBe(true);
  });

  it("applies a directory-only pattern to parents, not the path itself", () => {
    expect(isGitignored("cache/x.json", root("cache/"))).toBe(true);
    expect(isGitignored("src/cache", root("cache/"))).toBe(false);
  });

  it("applies a directory-only pattern to the path itself when the claim names a directory", () => {
    expect(isGitignored("src/cache", root("cache/"), { isDirectory: true })).toBe(true);
  });

  it("lets a later negation win", () => {
    expect(isGitignored("keep/a.log", root("*.log", "!keep/a.log"))).toBe(false);
  });

  it("leaves out lines it does not understand", () => {
    expect(isGitignored("a/b.md", root("a/?.md", "[ab]", "\\#x", "!", "/"))).toBe(false);
  });

  it("does not ignore anything without lines or files", () => {
    expect(isGitignored("a/b.md", root())).toBe(false);
    expect(isGitignored("a/b.md", [])).toBe(false);
  });
});

describe("isGitignored with nested .gitignore files", () => {
  const nested = (...lines: readonly string[]): GitignoreFile[] => [{ dir: "apps/docs", lines }];

  it("anchors a leading slash pattern to the directory of a nested .gitignore", () => {
    expect(isGitignored("apps/docs/.cache-dir/a.json", nested("/.cache-dir"))).toBe(true);
    expect(isGitignored("apps/docs/sub/.cache-dir/a.json", nested("/.cache-dir"))).toBe(false);
  });

  it("matches an anchored trailing slash pattern for a claim written as a directory", () => {
    const files = nested("/.search-store/");
    expect(isGitignored("apps/docs/.search-store", files, { isDirectory: true })).toBe(true);
    expect(isGitignored("apps/docs/.search-store", files, { isDirectory: false })).toBe(false);
  });

  it("matches an unanchored nested pattern at any depth below its directory", () => {
    expect(isGitignored("apps/docs/a/b/out.tmp", nested("*.tmp"))).toBe(true);
  });

  it("does not apply a nested .gitignore outside its directory", () => {
    expect(isGitignored("apps/web/out.tmp", nested("*.tmp"))).toBe(false);
    expect(isGitignored("apps/docs", nested("*"))).toBe(false);
  });

  it("supports ** in a nested pattern", () => {
    expect(isGitignored("apps/docs/gen/x/y.snap", nested("gen/**/*.snap"))).toBe(true);
  });

  it("lets a deeper .gitignore re-include what the root one ignores", () => {
    const files: GitignoreFile[] = [
      { dir: "apps/docs", lines: ["!keep.log"] },
      { dir: ".", lines: ["*.log"] },
    ];
    expect(isGitignored("apps/docs/keep.log", files)).toBe(false);
    expect(isGitignored("apps/docs/drop.log", files)).toBe(true);
  });

  it("lets a deeper .gitignore ignore what the root one re-includes", () => {
    const files: GitignoreFile[] = [
      { dir: ".", lines: ["*.log", "!*.keep.log"] },
      { dir: "apps", lines: ["a.keep.log"] },
    ];
    expect(isGitignored("apps/a.keep.log", files)).toBe(true);
    expect(isGitignored("apps/b.keep.log", files)).toBe(false);
  });
});

describe("ignoringFile", () => {
  it("names the .gitignore that decided", () => {
    const files: GitignoreFile[] = [
      { dir: ".", lines: ["*.log"] },
      { dir: "apps/docs", lines: ["/.search-store/"] },
    ];
    const asDirectory = { isDirectory: true };
    const asFile = { isDirectory: false };
    expect(ignoringFile("apps/docs/.search-store", files, asDirectory)).toBe(
      "apps/docs/.gitignore",
    );
    expect(ignoringFile("apps/docs/x.log", files, asFile)).toBe(".gitignore");
    expect(ignoringFile("apps/docs/x.md", files, asFile)).toBeUndefined();
  });
});
