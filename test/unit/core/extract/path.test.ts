// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// One test per path exclusion in docs/architecture.md section 6. The .gitignore and
// outside-root exclusions need repo data; their pieces are tested in
// test/unit/repo/gitignore.test.ts and test/unit/core/repo-path.test.ts.

import { describe, expect, it } from "vitest";
import { extractPaths, pathCandidate } from "../../../../src/core/extract/path.js";
import { parseLines } from "../../../../src/core/markdown.js";
import { run } from "./helpers.js";

function paths(markdown: string): string[] {
  return run(extractPaths, markdown).map((claim) => `${claim.via}:${claim.path}`);
}

describe("extractPaths", () => {
  it("reads a path in inline code", () => {
    expect(paths("The parser is `src/core/parse.ts`.")).toEqual(["code:src/core/parse.ts"]);
  });

  it("reads a relative markdown link", () => {
    expect(paths("Read [the spec](./docs/spec.md).")).toEqual(["link:./docs/spec.md"]);
  });

  it("drops a link fragment and query", () => {
    expect(paths("[a](docs/a.md#usage) [b](docs/b.md?x=1)")).toEqual([
      "link:docs/a.md",
      "link:docs/b.md",
    ]);
  });

  it("reads a relative link to a file next to the instruction file", () => {
    expect(paths("Read the [guide](CONTRIBUTING.md).")).toEqual(["link:CONTRIBUTING.md"]);
  });

  it("skips a pure anchor link", () => {
    expect(paths("[up](#top)")).toEqual([]);
  });

  it("drops a trailing slash", () => {
    expect(paths("Fixtures live in `test/fixtures/`.")).toEqual(["code:test/fixtures"]);
  });

  it("skips paths in a negated sentence", () => {
    expect(paths("`src/old.ts` was removed. See `src/new.ts`.")).toEqual(["code:src/new.ts"]);
  });

  it("does not read paths in fenced code", () => {
    expect(paths("```sh\ncat src/a.ts\n```")).toEqual([]);
  });

  it("keeps a parent-relative path for the check to resolve", () => {
    expect(paths("See `../shared/README.md`.")).toEqual(["code:../shared/README.md"]);
  });
});

describe("pathCandidate exclusions", () => {
  it("skips URLs", () => {
    expect(pathCandidate("https://example.org/a/b.md", "link")).toBeUndefined();
    expect(pathCandidate("mailto:team@corp.test", "link")).toBeUndefined();
  });

  it("skips absolute paths", () => {
    expect(pathCandidate("/etc/hosts.conf", "code")).toBeUndefined();
    expect(pathCandidate("C:/tools/a.exe", "code")).toBeUndefined();
  });

  it("skips home-relative paths", () => {
    expect(pathCandidate("~/.config/a.toml", "code")).toBeUndefined();
  });

  it("skips anything with spaces", () => {
    expect(pathCandidate("docs/my file.md", "link")).toBeUndefined();
  });

  for (const character of ["*", "?", "[", "]", "{", "}"]) {
    it(`skips a glob character ${character}`, () => {
      expect(pathCandidate(`src/${character}a.ts`, "code")).toBeUndefined();
    });
  }

  it("skips an <x> placeholder", () => {
    expect(pathCandidate("src/<name>.ts", "code")).toBeUndefined();
  });

  it("skips a $VAR placeholder", () => {
    expect(pathCandidate("$HOME/a.ts", "code")).toBeUndefined();
  });

  it("skips a {x} placeholder", () => {
    expect(pathCandidate("src/{name}.ts", "code")).toBeUndefined();
  });

  it("skips path/to/ placeholders", () => {
    expect(pathCandidate("path/to/file.ts", "code")).toBeUndefined();
  });

  it("skips your- placeholders", () => {
    expect(pathCandidate("config/your-app.yaml", "code")).toBeUndefined();
  });

  it("skips example paths", () => {
    expect(pathCandidate("docs/Example/a.md", "code")).toBeUndefined();
  });

  it("skips a bare file name without a slash in inline code", () => {
    expect(pathCandidate("parse.ts", "code")).toBeUndefined();
  });

  it("accepts a relative link target without a slash", () => {
    expect(pathCandidate("CONTRIBUTING.md", "link")).toBe("CONTRIBUTING.md");
  });

  it("strips the fragment and query from a link target without a slash", () => {
    expect(pathCandidate("GUIDE.md#setup", "link")).toBe("GUIDE.md");
    expect(pathCandidate("notes?v=2", "link")).toBe("notes");
  });

  for (const generated of ["node_modules", "dist", "build", "coverage", ".next", "target"]) {
    it(`skips paths under the generated directory ${generated}`, () => {
      expect(pathCandidate(`${generated}/a/b.js`, "code")).toBeUndefined();
    });
  }

  it("skips package and module names that only look like paths", () => {
    expect(pathCandidate("@types/node", "code")).toBeUndefined();
    expect(pathCandidate("react-dom/client", "code")).toBeUndefined();
    expect(pathCandidate("origin/main", "code")).toBeUndefined();
    expect(pathCandidate("node:fs/promises", "code")).toBeUndefined();
  });

  it("accepts a link without an extension", () => {
    expect(pathCandidate("./docs", "link")).toBe("./docs");
    expect(pathCandidate("docs/guides", "link")).toBe("docs/guides");
  });

  it("skips a file:line reference", () => {
    expect(pathCandidate("src/a.ts:12", "code")).toBeUndefined();
  });

  it("skips paths with control characters", () => {
    expect(pathCandidate("src/a\u001b[31m.ts", "code")).toBeUndefined();
  });

  it("skips empty segments and dot-only paths", () => {
    expect(pathCandidate("src//a.ts", "code")).toBeUndefined();
    expect(pathCandidate("./", "code")).toBeUndefined();
    expect(pathCandidate("../..", "code")).toBeUndefined();
  });

  it("skips an empty candidate", () => {
    expect(pathCandidate("   ", "code")).toBeUndefined();
  });

  it("rejects an extension that is too long or not alphanumeric", () => {
    expect(pathCandidate("a/b.verylongextension", "code")).toBeUndefined();
    expect(pathCandidate("a/b.t-s", "code")).toBeUndefined();
    expect(pathCandidate("a/b.", "code")).toBeUndefined();
  });

  it("accepts a well-known extensionless filename in a code span path", () => {
    expect(pathCandidate("n8n-base/Dockerfile", "code")).toBe("n8n-base/Dockerfile");
    expect(pathCandidate("node-pc/Dockerfile", "code")).toBe("node-pc/Dockerfile");
    expect(pathCandidate("docker/images/n8n/Dockerfile", "code")).toBe(
      "docker/images/n8n/Dockerfile",
    );
    expect(pathCandidate("pkg/Makefile", "code")).toBe("pkg/Makefile");
  });

  it("still skips a bare Dockerfile without a slash in inline code", () => {
    expect(pathCandidate("Dockerfile", "code")).toBeUndefined();
  });

  it("still skips a module path whose last segment is not a well-known file", () => {
    expect(pathCandidate("react-dom/client", "code")).toBeUndefined();
    expect(pathCandidate("origin/main", "code")).toBeUndefined();
  });
});

describe("optional path context", () => {
  function flags(markdown: string): { path: string; optional: boolean }[] {
    return run(extractPaths, markdown).map((claim) => ({
      path: claim.path,
      optional: claim.optionalContext,
    }));
  }

  it("marks a path optional when the sentence says may use", () => {
    expect(flags("Spec work may use `.agents/specs/`.")).toEqual([
      { path: ".agents/specs", optional: true },
    ]);
  });

  it("marks a path optional when the sentence says if present, any case", () => {
    expect(flags("Read `.claude/settings.json` If Present.")).toEqual([
      { path: ".claude/settings.json", optional: true },
    ]);
  });

  it("marks a project path optional when a sibling list item has a home path", () => {
    const markdown = [
      "- `~/.claude/settings.json` (user-global)",
      "- `.claude/settings.json` (project)",
      "- `.claude/settings.local.json` (project-local)",
    ].join("\n");
    expect(flags(markdown)).toEqual([
      { path: ".claude/settings.json", optional: true },
      { path: ".claude/settings.local.json", optional: true },
    ]);
  });

  it("does not mark a required path in a different list", () => {
    const markdown = ["- `~/.claude/settings.json`", "", "- `src/config.ts`"].join("\n");
    expect(flags(markdown)).toEqual([{ path: "src/config.ts", optional: false }]);
  });

  it("does not mark a required path in a different sentence on the same line", () => {
    expect(flags("See `src/gone.ts`. You may use `~/ignored` later.")).toEqual([
      { path: "src/gone.ts", optional: false },
    ]);
  });

  it("does not mark a plainly required path", () => {
    expect(flags("The parser is `src/core/parse.ts`.")).toEqual([
      { path: "src/core/parse.ts", optional: false },
    ]);
  });
});

describe("package path hints", () => {
  function hints(markdown: string): { path: string; hints: string[] }[] {
    return run(extractPaths, markdown).map((claim) => ({
      path: claim.path,
      hints: [...claim.packageHints],
    }));
  }

  it("takes a package named on the same line", () => {
    expect(hints("from `src/__tests__/render.ts` in `@n8n/design-system`.")).toEqual([
      { path: "src/__tests__/render.ts", hints: ["@n8n/design-system"] },
    ]);
  });

  it("takes a package from the preceding heading", () => {
    const markdown = ["## CLI — `packages/@n8n/cli/`", "", "See `src/client.ts`."].join("\n");
    expect(hints(markdown).filter((entry) => entry.path === "src/client.ts")).toEqual([
      { path: "src/client.ts", hints: ["packages/@n8n/cli"] },
    ]);
  });

  it("takes a directory from a preceding cd", () => {
    const found = hints("Run `cd packages/cli` then edit `src/index.ts`.");
    expect(found[0]?.path).toBe("src/index.ts");
    expect(found[0]?.hints).toContain("packages/cli");
  });

  it("takes a package from the parent list item", () => {
    const markdown = [
      "4. **CLI** — `packages/@n8n/cli/`",
      "   - `src/client.ts` — add to ImportPackageFields.",
    ].join("\n");
    expect(hints(markdown).filter((entry) => entry.path === "src/client.ts")).toEqual([
      { path: "src/client.ts", hints: ["packages/@n8n/cli"] },
    ]);
  });
});

describe("mdc globs scope", () => {
  function scopes(file: string, markdown: string): readonly string[] {
    const claims = extractPaths(parseLines(markdown), { path: file, scopeDir: ".cursor/rules" });
    return claims[0]?.extraScopeDirs ?? [];
  }
  const rule = (frontmatter: string): string =>
    ["---", frontmatter, "alwaysApply: false", "---", "", "See `app/`."].join("\n");

  it("uses the literal prefix of a glob", () => {
    expect(scopes(".cursor/rules/a.mdc", rule("globs: lib/streamlit/**/*.py"))).toEqual([
      "lib/streamlit",
    ]);
  });

  it("reads comma separated, quoted, bracketed and block list globs", () => {
    expect(scopes(".cursor/rules/a.mdc", rule("globs: [\"web/**/*.ts\", 'api/*.go']"))).toEqual([
      "web",
      "api",
    ]);
    expect(scopes(".cursor/rules/a.mdc", rule("globs:\n  - docs/**\n  - specs/**/*"))).toEqual([
      "docs",
      "specs",
    ]);
  });

  it("uses the directory of a glob without a wildcard", () => {
    expect(scopes(".cursor/rules/a.mdc", rule("globs: pkg/src/index.ts"))).toEqual(["pkg/src"]);
  });

  it("gives no scope for a glob with no literal prefix, an empty glob, or a non-mdc file", () => {
    expect(scopes(".cursor/rules/a.mdc", rule("globs: **/*.ts, **/*.tsx"))).toEqual([]);
    expect(scopes(".cursor/rules/a.mdc", rule("globs:"))).toEqual([]);
    expect(scopes("AGENTS.md", rule("globs: lib/**/*.py"))).toEqual([]);
  });

  it("rejects an absolute or parent-escaping glob", () => {
    expect(scopes(".cursor/rules/a.mdc", rule("globs: /etc/**, ../x/**"))).toEqual([]);
  });
});

describe("branch name context", () => {
  function branchFlags(markdown: string): { path: string; branch: boolean }[] {
    return run(extractPaths, markdown).map((claim) => ({
      path: claim.path,
      branch: claim.branchContext,
    }));
  }

  it("flags a one-segment name with a trailing slash in a sentence about branches", () => {
    expect(branchFlags("Use a `tmp/` branch prefix for temporary worktrees.")).toEqual([
      { path: "tmp", branch: true },
    ]);
    expect(branchFlags("Feature branches should start with `claude/`.")).toEqual([
      { path: "claude", branch: true },
    ]);
  });

  it("does not flag a directory sentence, or a nested path", () => {
    expect(branchFlags("Temporary files go in `tmp/`.")).toEqual([{ path: "tmp", branch: false }]);
    expect(branchFlags("Branch names live in `refs/heads/`.")).toEqual([
      { path: "refs/heads", branch: false },
    ]);
  });
});

describe("negated mention", () => {
  function mentions(markdown: string): { path: string; negated: boolean }[] {
    return run(extractPaths, markdown).map((claim) => ({
      path: claim.path,
      negated: claim.negatedMention,
    }));
  }

  it("flags a path that another sentence on the line says the repo does not have", () => {
    expect(
      mentions(
        "It reads [`.github/workflows/aw.json`](https://x.dev/a). This repo has no `aw.json`.",
      ),
    ).toEqual([{ path: ".github/workflows/aw.json", negated: true }]);
  });

  it("reads does not have and without as absence cues", () => {
    expect(mentions("See `cfg/app.yml`. The repo doesn't have `app.yml`.")[0]?.negated).toBe(true);
    expect(mentions("See `cfg/app.yml`. We ship without `app.yml`.")[0]?.negated).toBe(true);
  });

  it("does not flag a path that nothing on the line says is absent", () => {
    expect(mentions("See `cfg/app.yml`. The repo has `other.yml`.")[0]?.negated).toBe(false);
    expect(mentions("See `cfg/app.yml`.")[0]?.negated).toBe(false);
  });
});

describe("generated-from scope", () => {
  function sources(file: string, markdown: string): readonly string[] {
    const slash = file.lastIndexOf("/");
    const claims = extractPaths(parseLines(markdown), {
      path: file,
      scopeDir: slash === -1 ? "." : file.slice(0, slash),
    });
    return claims[0]?.generatedFrom ?? [];
  }

  it("reads a Generated from path in an HTML comment in the header", () => {
    const markdown = [
      "---",
      "globs: **/*.ts",
      "---",
      "",
      "<!-- Generated from frontend/AGENTS.md. Edit that file instead. -->",
      "",
      "See `app/src/index.tsx`.",
    ].join("\n");
    expect(sources(".cursor/rules/typescript.mdc", markdown)).toEqual(["frontend/AGENTS.md"]);
  });

  it("reads a bare name and a backticked path", () => {
    expect(sources("a.mdc", "<!-- Generated from AGENTS.md. -->\n\nSee `app/`.")).toEqual([
      "AGENTS.md",
    ]);
    expect(sources("a.mdc", "Generated from `lib/streamlit/AGENTS.md`.\n\nSee `app/`.")).toEqual([
      "lib/streamlit/AGENTS.md",
    ]);
  });

  it("ignores the phrase when it is below the header", () => {
    const markdown = [
      "See `app/`.",
      ...Array.from({ length: 12 }, () => ""),
      "Generated from `secret/AGENTS.md`.",
    ].join("\n");
    expect(sources("a.mdc", markdown)).toEqual([]);
  });

  it("rejects a parent-escaping or absolute path", () => {
    expect(sources("a.mdc", "Generated from ../AGENTS.md.\n\nSee `app/`.")).toEqual([]);
    expect(sources("a.mdc", "Generated from /etc/passwd.\n\nSee `app/`.")).toEqual([]);
  });
});
