// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  discover,
  DISCOVERY_LIMITS,
  findRoot,
  isInstructionPath,
  type DiscoverOptions,
  type Discovery,
} from "../../../src/core/discover.js";
import { isTemplateFile, TEMPLATE_DIRECTORY_NAMES } from "../../../src/core/template-file.js";
import type { InstructionFile, InstructionFileOrigin } from "../../../src/core/types.js";
import {
  makeBase,
  makeRepo,
  openRepo,
  removeBase,
  tryJunction,
  trySymlink,
} from "../fixture-repo.js";

const base = makeBase("discover");
afterAll(() => {
  removeBase(base);
});

const NO_OPTIONS: DiscoverOptions = { include: [], ignore: [], paths: [] };

function run(
  files: Readonly<Record<string, string>>,
  options: Partial<DiscoverOptions> = {},
  limits = DISCOVERY_LIMITS,
): Discovery {
  return discover(makeRepo(base, files).repoFs, { ...NO_OPTIONS, ...options }, limits);
}

function paths(discovery: Discovery): string[] {
  return discovery.files.map((file) => file.path);
}

describe("isInstructionPath", () => {
  it("knows every instruction file name in docs/architecture.md section 5", () => {
    const known = [
      "AGENTS.md",
      "pkg/a/CLAUDE.md",
      "GEMINI.md",
      ".cursorrules",
      ".windsurfrules",
      ".cursor/rules/style.mdc",
      ".cursor/rules/deep/x.md",
      ".github/copilot-instructions.md",
      ".github/instructions/ts.instructions.md",
      ".github/instructions/a/b.instructions.md",
    ];
    expect(known.filter((name) => !isInstructionPath(name))).toEqual([]);
  });

  it("matches names case-sensitively and root-only names at the root only", () => {
    const unknown = [
      "agents.md",
      "pkg/.cursorrules",
      "pkg/.github/copilot-instructions.md",
      ".cursor/rules/notes.txt",
      ".github/instructions/plain.md",
      ".github/instructions/.instructions.md",
      "README.md",
    ];
    expect(unknown.filter(isInstructionPath)).toEqual([]);
  });
});

describe("findRoot", () => {
  const root = path.join(path.sep, "work", "repo");
  const nested = path.join(root, "packages", "web");

  it("returns the nearest ancestor with a .git entry", () => {
    expect(findRoot(nested, (dir) => dir === root)).toBe(root);
  });

  it("includes the start directory itself", () => {
    expect(findRoot(nested, (dir) => dir === nested || dir === root)).toBe(nested);
  });

  it("falls back to the start directory when no .git is found", () => {
    expect(findRoot(nested, () => false)).toBe(nested);
  });
});

describe("discover", () => {
  it("finds instruction files at any depth, sorted, with their scope directory", () => {
    const found = run({
      "AGENTS.md": "",
      "packages/web/AGENTS.md": "",
      "packages/web/CLAUDE.md": "",
      ".github/copilot-instructions.md": "",
      ".cursor/rules/a.mdc": "",
      "README.md": "",
    });
    expect(found.files).toEqual([
      { path: ".cursor/rules/a.mdc", scopeDir: ".cursor/rules", origin: "discovered" },
      { path: ".github/copilot-instructions.md", scopeDir: ".github", origin: "discovered" },
      { path: "AGENTS.md", scopeDir: ".", origin: "discovered" },
      { path: "packages/web/AGENTS.md", scopeDir: "packages/web", origin: "discovered" },
      { path: "packages/web/CLAUDE.md", scopeDir: "packages/web", origin: "discovered" },
    ]);
    expect(found.truncated).toBe(false);
  });

  it("skips generated and dependency directories", () => {
    const skipped = [
      ".git",
      "node_modules",
      "vendor",
      "dist",
      "build",
      "out",
      "coverage",
      "target",
      ".next",
      ".turbo",
      ".venv",
    ];
    const files = Object.fromEntries(skipped.map((dir) => [`${dir}/AGENTS.md`, ""]));
    expect(paths(run({ ...files, "src/AGENTS.md": "" }))).toEqual(["src/AGENTS.md"]);
  });

  it("skips paths matched by ignore globs", () => {
    const found = run(
      { "AGENTS.md": "", "legacy/AGENTS.md": "", "a/old/CLAUDE.md": "", "docs/CLAUDE.md": "" },
      { ignore: ["legacy", "**/old/**", "docs/*.md"] },
    );
    expect(paths(found)).toEqual(["AGENTS.md"]);
  });

  it("stops at the file cap and says so", () => {
    const files = Object.fromEntries(["a", "b", "c"].map((dir) => [`${dir}/AGENTS.md`, ""]));
    const found = run(files, {}, { ...DISCOVERY_LIMITS, maxFiles: 2 });
    expect(paths(found)).toEqual(["a/AGENTS.md", "b/AGENTS.md"]);
    expect(found.truncated).toBe(true);
  });

  it("does not descend below the depth cap and says so", () => {
    const found = run(
      { "a/AGENTS.md": "", "a/b/AGENTS.md": "", "a/b/c/AGENTS.md": "" },
      {},
      { ...DISCOVERY_LIMITS, maxDepth: 2 },
    );
    expect(paths(found)).toEqual(["a/AGENTS.md", "a/b/AGENTS.md"]);
    expect(found.truncated).toBe(true);
  });

  it("stops at the entry cap and says so", () => {
    const files = Object.fromEntries(
      Array.from({ length: 10 }, (_, index) => [`f${String(index)}.txt`, ""]),
    );
    const found = run({ ...files, "z/AGENTS.md": "" }, {}, { ...DISCOVERY_LIMITS, maxEntries: 5 });
    expect(paths(found)).toEqual([]);
    expect(found.truncated).toBe(true);
  });

  it("uses the default caps from docs/architecture.md section 5", () => {
    expect(DISCOVERY_LIMITS).toEqual({ maxDepth: 8, maxFiles: 200, maxEntries: 50_000 });
  });

  it("limits discovery to a directory argument", () => {
    const found = run({ "AGENTS.md": "", "pkg/AGENTS.md": "" }, { paths: ["pkg"] });
    expect(paths(found)).toEqual(["pkg/AGENTS.md"]);
  });

  it("checks a file argument even with an unknown name", () => {
    const found = run({ "docs/rules.md": "" }, { paths: ["docs/rules.md"] });
    expect(found.files).toEqual([{ path: "docs/rules.md", scopeDir: "docs", origin: "argument" }]);
  });

  it("reports a missing argument as skipped", () => {
    expect(run({}, { paths: ["nope.md"] }).skipped).toEqual([
      { path: "nope.md", reason: "missing", origin: "argument" },
    ]);
  });

  it("reports an invalid argument path as skipped", () => {
    expect(run({}, { paths: ["../x.md"] }).skipped).toEqual([
      { path: "../x.md", reason: "invalid-path", origin: "argument" },
    ]);
  });

  it("adds config includes inside the checked tree", () => {
    const found = run(
      { "AGENTS.md": "", "docs/ai-rules.md": "" },
      { include: ["docs/ai-rules.md"] },
    );
    expect(found.files.map((file) => `${file.path}:${file.origin}`)).toEqual([
      "AGENTS.md:discovered",
      "docs/ai-rules.md:include",
    ]);
  });

  it("does not add an include outside a directory argument", () => {
    const found = run(
      { "pkg/AGENTS.md": "", "docs/ai-rules.md": "" },
      { include: ["docs/ai-rules.md"], paths: ["pkg"] },
    );
    expect(paths(found)).toEqual(["pkg/AGENTS.md"]);
  });

  it("reports a missing or directory include as skipped", () => {
    const found = run({ "docs/x/a.md": "" }, { include: ["gone.md", "docs/x"] });
    expect(found.skipped).toEqual([
      { path: "docs/x", reason: "not-a-file", origin: "include" },
      { path: "gone.md", reason: "missing", origin: "include" },
    ]);
  });

  it("does not add the same file twice", () => {
    const found = run({ "AGENTS.md": "" }, { include: ["AGENTS.md"] });
    expect(paths(found)).toEqual(["AGENTS.md"]);
  });

  it("records a walked file that the config also includes as included", () => {
    const found = run({ "templates/app/AGENTS.md": "" }, { include: ["templates/app/AGENTS.md"] });
    expect(found.files).toEqual([
      { path: "templates/app/AGENTS.md", scopeDir: "templates/app", origin: "include" },
    ]);
  });

  it("records a file named as an argument and also walked as an argument", () => {
    const found = run({ "examples/AGENTS.md": "" }, { paths: [".", "examples/AGENTS.md"] });
    expect(found.files.map((file) => file.origin)).toEqual(["argument"]);
  });

  it("still lists instruction files inside template, fixture and example directories", () => {
    const found = run({
      "templates/app/AGENTS.md": "",
      "test/fixtures/repo/CLAUDE.md": "",
      "examples/basic/AGENTS.md": "",
    });
    expect(paths(found)).toEqual([
      "examples/basic/AGENTS.md",
      "templates/app/AGENTS.md",
      "test/fixtures/repo/CLAUDE.md",
    ]);
  });
});

describe("isTemplateFile", () => {
  const file = (path: string, origin: InstructionFileOrigin = "discovered"): InstructionFile => ({
    path,
    scopeDir: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".",
    origin,
  });

  it("is true for a walked file under any template, fixture or example directory", () => {
    for (const dir of TEMPLATE_DIRECTORY_NAMES)
      expect(isTemplateFile(file(`pkg/${dir}/starter/AGENTS.md`)), dir).toBe(true);
  });

  it("is false for a file outside such directories", () => {
    expect(isTemplateFile(file("AGENTS.md"))).toBe(false);
    expect(isTemplateFile(file("packages/web/AGENTS.md"))).toBe(false);
  });

  it("matches whole directory segments only, case-sensitively", () => {
    expect(isTemplateFile(file("my-templates/AGENTS.md"))).toBe(false);
    expect(isTemplateFile(file("Examples/AGENTS.md"))).toBe(false);
  });

  it("ignores the file name itself", () => {
    expect(isTemplateFile(file("docs/example.instructions.md"))).toBe(false);
  });

  it("is false for a file the config includes or an argument names", () => {
    expect(isTemplateFile(file("templates/AGENTS.md", "include"))).toBe(false);
    expect(isTemplateFile(file("templates/AGENTS.md", "argument"))).toBe(false);
  });
});

describe("discover with symlinks", () => {
  function linkType(repoRoot: string, target: string): "file" | "dir" {
    const resolved = path.isAbsolute(target) ? target : path.join(repoRoot, target);
    try {
      return fs.statSync(resolved).isDirectory() ? "dir" : "file";
    } catch {
      return "file";
    }
  }

  function linkedRepo(
    links: readonly (readonly [string, string])[],
    files: Record<string, string>,
  ) {
    const repo = makeRepo(base, files);
    for (const [linkPath, target] of links) {
      const link = path.join(repo.root, ...linkPath.split("/"));
      if (!trySymlink(target, link, linkType(repo.root, target))) return undefined;
    }
    return repo;
  }

  it("records a link to another instruction file as an alias", (context) => {
    const repo = linkedRepo([["CLAUDE.md", "AGENTS.md"]], { "AGENTS.md": "" });
    if (repo === undefined) return context.skip();
    const found = discover(repo.repoFs, NO_OPTIONS);
    expect(paths(found)).toEqual(["AGENTS.md"]);
    expect(found.aliases).toEqual([{ path: "CLAUDE.md", target: "AGENTS.md" }]);
  });

  it("checks a link to a non-instruction file once, and aliases further links to it", (context) => {
    const repo = linkedRepo(
      [
        ["AGENTS.md", "docs/ai.md"],
        ["CLAUDE.md", "docs/ai.md"],
      ],
      { "docs/ai.md": "" },
    );
    if (repo === undefined) return context.skip();
    const found = discover(repo.repoFs, NO_OPTIONS);
    expect(paths(found)).toEqual(["AGENTS.md"]);
    expect(found.aliases).toEqual([{ path: "CLAUDE.md", target: "AGENTS.md" }]);
  });

  it("skips a link that leads outside the root", (context) => {
    const outside = path.join(base, "outside-agents.md");
    fs.writeFileSync(outside, "");
    const repo = linkedRepo([["AGENTS.md", outside]], {});
    if (repo === undefined) return context.skip();
    const found = discover(repo.repoFs, NO_OPTIONS);
    expect(found.files).toEqual([]);
    expect(found.skipped).toEqual([
      { path: "AGENTS.md", reason: "outside-root", origin: "discovered" },
    ]);
  });

  it("skips a dangling link", (context) => {
    const repo = linkedRepo([["AGENTS.md", "missing.md"]], {});
    if (repo === undefined) return context.skip();
    expect(discover(repo.repoFs, NO_OPTIONS).skipped).toEqual([
      { path: "AGENTS.md", reason: "broken-link", origin: "discovered" },
    ]);
  });

  it("does not follow symlinked directories while walking", (context) => {
    const repo = linkedRepo([["mirror", "pkg"]], { "pkg/AGENTS.md": "" });
    if (repo === undefined) return context.skip();
    expect(paths(discover(repo.repoFs, NO_OPTIONS))).toEqual(["pkg/AGENTS.md"]);
  });

  it("walks a symlinked directory given as an argument", (context) => {
    const repo = linkedRepo([["mirror", "pkg"]], { "pkg/AGENTS.md": "" });
    if (repo === undefined) return context.skip();
    expect(paths(discover(repo.repoFs, { ...NO_OPTIONS, paths: ["mirror"] }))).toEqual([
      "pkg/AGENTS.md",
    ]);
  });

  it("walks a Windows junction given as an argument, under the target path", (context) => {
    const repo = makeRepo(base, { "pkg/AGENTS.md": "", "pkg/README.md": "" });
    if (!tryJunction("pkg", path.join(repo.root, "mirror"))) return context.skip();
    const found = discover(repo.repoFs, { ...NO_OPTIONS, paths: ["mirror"] });
    expect(paths(found)).toEqual(["pkg/AGENTS.md"]);
    expect(found.files.map((file) => file.path)).not.toContain("mirror/AGENTS.md");
  });

  it("does not follow Windows junctions while walking", (context) => {
    const repo = makeRepo(base, { "pkg/AGENTS.md": "" });
    if (!tryJunction("pkg", path.join(repo.root, "mirror"))) return context.skip();
    expect(paths(discover(repo.repoFs, NO_OPTIONS))).toEqual(["pkg/AGENTS.md"]);
  });

  it("skips a Windows junction that leads outside the root", (context) => {
    const outside = path.join(base, "outside-pkg");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "AGENTS.md"), "");
    const repo = makeRepo(base, {});
    if (!tryJunction(outside, path.join(repo.root, "mirror"))) return context.skip();
    const found = discover(repo.repoFs, { ...NO_OPTIONS, paths: ["mirror"] });
    expect(found.files).toEqual([]);
    expect(found.skipped).toEqual([{ path: "mirror", reason: "outside-root", origin: "argument" }]);
  });

  it("skips a link to a directory where a file was named", (context) => {
    const repo = linkedRepo([["AGENTS.md", "pkg"]], { "pkg/x.txt": "" });
    if (repo === undefined) return context.skip();
    expect(discover(repo.repoFs, NO_OPTIONS).files).toEqual([]);
  });

  // Permission bits do not stop root, and Windows ignores them.
  const permissionsApply = process.platform !== "win32" && process.getuid?.() !== 0;

  it.runIf(permissionsApply)("reports an unreadable directory as skipped", () => {
    const repo = makeRepo(base, { "locked/AGENTS.md": "", "AGENTS.md": "" });
    const locked = path.join(repo.root, "locked");
    fs.chmodSync(locked, 0o000);
    try {
      const found = discover(openRepo(repo.root), NO_OPTIONS);
      expect(paths(found)).toEqual(["AGENTS.md"]);
      expect(found.skipped).toEqual([{ path: "locked", reason: "unreadable", origin: "walk" }]);
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });

  it.runIf(permissionsApply)(
    "reports a directory argument it cannot list as the argument's problem",
    () => {
      const repo = makeRepo(base, { "locked/AGENTS.md": "" });
      const locked = path.join(repo.root, "locked");
      fs.chmodSync(locked, 0o000);
      try {
        const found = discover(openRepo(repo.root), { ...NO_OPTIONS, paths: ["locked"] });
        expect(found.skipped).toEqual([
          { path: "locked", reason: "unreadable", origin: "argument" },
        ]);
      } finally {
        fs.chmodSync(locked, 0o755);
      }
    },
  );

  it.runIf(permissionsApply)("reports a root it cannot list as an argument's problem", () => {
    const repo = makeRepo(base, { "AGENTS.md": "" });
    const repoFs = openRepo(repo.root);
    // Search but no read: the root opens, and its listing fails.
    fs.chmodSync(repo.root, 0o311);
    try {
      expect(discover(repoFs, NO_OPTIONS).skipped).toEqual([
        { path: ".", reason: "unreadable", origin: "argument" },
      ]);
    } finally {
      fs.chmodSync(repo.root, 0o755);
    }
  });
});
