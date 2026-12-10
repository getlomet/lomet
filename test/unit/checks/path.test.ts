// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import type { ChildEntry } from "../../../src/checks/check.js";
import { pathCheck } from "../../../src/checks/path.js";
import type { PathClaim, PathPresence, RepoReality, Result } from "../../../src/core/types.js";
import { context, directory, pathClaim, reality, withGitignore, TODAY } from "./helpers.js";
import { DEFAULT_CONFIG } from "../../../src/config/schema.js";

function judge(
  claim: PathClaim,
  paths: Readonly<Record<string, PathPresence>>,
  repo: RepoReality = reality(),
): Result {
  const [result] = pathCheck.run([claim], repo, context({ paths }));
  if (result === undefined) throw new Error("no result");
  return result;
}

describe("path check", () => {
  it("passes a file that exists", () => {
    const result = judge(pathClaim("src/parse.ts"), { "src/parse.ts": "file" });
    expect(result).toMatchObject({ status: "pass", evidence: { source: "src/parse.ts" } });
  });

  it("passes a directory that exists", () => {
    expect(judge(pathClaim("docs/guides"), { "docs/guides": "directory" }).status).toBe("pass");
  });

  it("flags a path that does not exist", () => {
    expect(judge(pathClaim("src/beadsAdapter.ts", { line: 5 }), {})).toEqual({
      check: "path",
      status: "wrong",
      location: { file: "AGENTS.md", line: 5 },
      messageId: "path.missing",
      params: { path: "src/beadsAdapter.ts" },
      evidence: { source: "src/beadsAdapter.ts", actual: "src/beadsAdapter.ts" },
      claimKey: "synthetic claim",
    });
  });

  it("resolves against the instruction file's directory first", () => {
    const claim = pathClaim("./handlers/user.ts", { file: "services/api/AGENTS.md" });
    const result = judge(claim, { "services/api/handlers/user.ts": "file" });
    expect(result.evidence?.source).toBe("services/api/handlers/user.ts");
  });

  it("falls back to the root", () => {
    const claim = pathClaim("scripts/release.sh", { file: "services/api/AGENTS.md" });
    expect(judge(claim, { "scripts/release.sh": "file" }).status).toBe("pass");
  });

  it("names the path next to the instruction file when neither exists", () => {
    const claim = pathClaim("lib/a.ts", { file: "pkg/AGENTS.md" });
    expect(judge(claim, {}).evidence?.source).toBe("pkg/lib/a.ts");
  });

  it("follows .. from the instruction file's directory", () => {
    const claim = pathClaim("../shared/README.md", { file: "pkg/AGENTS.md" });
    expect(judge(claim, { "shared/README.md": "file" }).status).toBe("pass");
  });

  it("is unchecked when the path leaves the root", () => {
    expect(judge(pathClaim("../other-repo/a.ts"), {}).params).toEqual({
      reason: "path-outside-root",
    });
  });

  it("is unchecked when a symlink on the path leads outside the root", () => {
    expect(judge(pathClaim("linked/a.ts"), { "linked/a.ts": "outside-root" }).params).toEqual({
      reason: "path-outside-root",
    });
  });

  it("is unchecked when the path cannot be read", () => {
    expect(judge(pathClaim("secret/a.ts"), { "secret/a.ts": "unreadable" }).params).toEqual({
      reason: "path-unreadable",
    });
  });

  it("is unchecked when a missing path is gitignored", () => {
    const repo = withGitignore(reality(), ["dist-types/"]);
    expect(judge(pathClaim("dist-types/index.d.ts"), {}, repo)).toMatchObject({
      status: "unchecked",
      params: { reason: "gitignored-path" },
      evidence: { source: ".gitignore" },
    });
  });

  it("is not unchecked because a whitelist-style .gitignore ignores everything", () => {
    const repo = reality(
      directory(".cursor", { gitignore: ["*", "!rules/", "rules/*", "!rules/a.mdc"] }),
    );
    const claim = pathClaim(
      "app/",
      { file: ".cursor/rules/a.mdc", line: 7 },
      { trailingSlash: true },
    );
    expect(judge(claim, {}, repo)).toMatchObject({ status: "wrong", messageId: "path.missing" });
  });

  it("is still unchecked when a root .gitignore covers the path from a whitelist folder", () => {
    const repo = reality(
      directory(".", { gitignore: ["work-tmp/"] }),
      directory(".cursor", { gitignore: ["*", "!rules/"] }),
    );
    const claim = pathClaim(
      "work-tmp/debug/",
      { file: ".cursor/rules/a.mdc" },
      { trailingSlash: true },
    );
    expect(judge(claim, {}, repo)).toMatchObject({
      status: "unchecked",
      params: { reason: "gitignored-path" },
      evidence: { source: ".gitignore" },
    });
  });

  it("still honors a nested .gitignore that is not a whitelist", () => {
    const repo = reality(directory("apps/docs", { gitignore: ["/.search-index/"] }));
    const claim = pathClaim(
      ".search-index/",
      { file: "apps/docs/AGENTS.md" },
      { trailingSlash: true },
    );
    expect(judge(claim, {}, repo)).toMatchObject({
      status: "unchecked",
      evidence: { source: "apps/docs/.gitignore" },
    });
  });

  it("passes a gitignored path that exists", () => {
    const repo = withGitignore(reality(), ["generated/"]);
    expect(judge(pathClaim("generated/api.ts"), { "generated/api.ts": "file" }, repo).status).toBe(
      "pass",
    );
  });
});

describe("path check for a path that leaves out a leading prefix", () => {
  const deep = { file: "packages/core/src/modules/billing/AGENTS.md" };

  it("passes a path relative to an ancestor directory, naming the resolved path", () => {
    const claim = pathClaim("modules/ledger/entry.ts", deep);
    const found = "packages/core/src/modules/ledger/entry.ts";
    expect(judge(claim, { [found]: "file" })).toMatchObject({
      status: "pass",
      evidence: { source: found },
    });
  });

  it("passes a path relative to an ancestor's src directory", () => {
    const claim = pathClaim("app/boot.ts", { file: "packages/core/docs/AGENTS.md" });
    const found = "packages/core/src/app/boot.ts";
    expect(judge(claim, { [found]: "file" }).evidence?.source).toBe(found);
  });

  it("passes a path relative to an ancestor's lib directory", () => {
    const claim = pathClaim("graph/", { file: "packages/core/docs/AGENTS.md" });
    expect(judge(claim, { "packages/lib/graph": "directory" }).status).toBe("pass");
  });

  it("passes a path that includes the src prefix relative to an ancestor package", () => {
    const claim = pathClaim("src/app/shims.ts", deep);
    expect(judge(claim, { "packages/core/src/app/shims.ts": "file" }).status).toBe("pass");
  });

  it("prefers the nearest ancestor", () => {
    const claim = pathClaim("modules/a.ts", deep);
    const paths: Record<string, PathPresence> = {
      "packages/core/src/modules/a.ts": "file",
      "src/modules/a.ts": "file",
    };
    expect(judge(claim, paths).evidence?.source).toBe("packages/core/src/modules/a.ts");
  });

  it("keeps strict resolution for a path that starts with ./", () => {
    const claim = pathClaim("./modules/ledger/entry.ts", deep);
    const result = judge(claim, { "packages/core/src/modules/ledger/entry.ts": "file" });
    expect(result).toMatchObject({
      status: "wrong",
      evidence: { source: "packages/core/src/modules/billing/modules/ledger/entry.ts" },
    });
  });

  it("keeps strict resolution for a path that starts with ../", () => {
    const claim = pathClaim("../ledger/missing.ts", deep);
    expect(judge(claim, { "packages/core/src/modules/ledger/missing.ts": "missing" }).status).toBe(
      "wrong",
    );
  });

  it("keeps strict resolution for a markdown link", () => {
    const claim = pathClaim("modules/ledger/entry.ts", deep, { via: "link" });
    expect(judge(claim, { "packages/core/src/modules/ledger/entry.ts": "file" }).status).toBe(
      "wrong",
    );
  });

  it("keeps the wrong evidence on the path next to the instruction file", () => {
    const claim = pathClaim("modules/gone.ts", deep);
    expect(judge(claim, {}).evidence).toEqual({
      source: "packages/core/src/modules/billing/modules/gone.ts",
      actual: "modules/gone.ts",
    });
  });

  it("probes at most three places per ancestor and stops after twenty ancestors", () => {
    const dir = Array.from({ length: 30 }, (_, index) => `d${String(index)}`).join("/");
    const probed: string[] = [];
    const ctx = context();
    pathCheck.run([pathClaim("x/y.ts", { file: `${dir}/AGENTS.md` })], reality(), {
      ...ctx,
      pathExists: (relPath) => {
        probed.push(relPath);
        return "missing";
      },
    });
    // Two strict probes, then three per ancestor for twenty ancestors, less
    // the one that repeats the strict probe next to the file.
    expect(probed).toHaveLength(2 + 20 * 3 - 1);
  });

  it("does not let a fallback probe outside the root excuse a missing path", () => {
    const claim = pathClaim("modules/a.ts", deep);
    expect(judge(claim, { "packages/core/src/modules/a.ts": "outside-root" }).status).toBe("wrong");
  });
});

describe("path check with nested .gitignore files", () => {
  const docs = { file: "apps/docs/AGENTS.md" };

  it("is unchecked when a nested .gitignore ignores a directory with an anchored trailing slash", () => {
    const repo = reality(directory("apps/docs", { gitignore: ["/.search-store/"] }));
    const claim = pathClaim(".search-store", docs, { trailingSlash: true });
    expect(judge(claim, {}, repo)).toMatchObject({
      status: "unchecked",
      params: { reason: "gitignored-path" },
      evidence: { source: "apps/docs/.gitignore" },
    });
  });

  it("flags a path written without a trailing slash that only a directory rule covers", () => {
    const repo = reality(directory("apps/docs", { gitignore: ["/.search-store/"] }));
    expect(judge(pathClaim(".search-store", docs), {}, repo).status).toBe("wrong");
  });

  it("reads the root .gitignore for a path in a nested instruction file", () => {
    const repo = withGitignore(reality(directory("apps/docs")), ["*.gen.ts"]);
    expect(judge(pathClaim("src/api.gen.ts", docs), {}, repo).evidence).toEqual({
      source: ".gitignore",
    });
  });

  it("lets a nested negation re-include a path the root .gitignore ignores", () => {
    const repo = reality(
      directory(".", { gitignore: ["apps/**/*.gen.ts"] }),
      directory("apps/docs", { gitignore: ["!keep.gen.ts"] }),
    );
    expect(judge(pathClaim("src/keep.gen.ts", docs), {}, repo).status).toBe("wrong");
    expect(judge(pathClaim("src/drop.gen.ts", docs), {}, repo).params).toEqual({
      reason: "gitignored-path",
    });
  });

  it("does not read a .gitignore outside the chain of the resolution base", () => {
    const repo = reality(
      directory("apps/docs"),
      directory("apps/web", { gitignore: ["/.search-store/"] }),
    );
    const claim = pathClaim(".search-store", docs, { trailingSlash: true });
    expect(judge(claim, {}, repo).status).toBe("wrong");
  });
});

describe("path check for template instruction files", () => {
  const file = "examples/starter/AGENTS.md";

  it("is unchecked with reason template-file", () => {
    const ctx = context({
      instructionFiles: [{ path: file, scopeDir: "examples/starter", origin: "discovered" }],
    });
    expect(pathCheck.run([pathClaim("src/main.ts", { file })], reality(), ctx)[0]).toMatchObject({
      status: "unchecked",
      params: { reason: "template-file" },
    });
  });

  it("checks a template instruction file named as an argument", () => {
    const ctx = context({
      instructionFiles: [{ path: file, scopeDir: "examples/starter", origin: "argument" }],
    });
    expect(pathCheck.run([pathClaim("src/main.ts", { file })], reality(), ctx)[0]?.status).toBe(
      "wrong",
    );
  });
});

describe("optional path context", () => {
  it("is unchecked when a missing path is marked optional", () => {
    const claim = pathClaim(".claude/settings.json", { line: 61 }, { optionalContext: true });
    expect(judge(claim, {})).toMatchObject({
      status: "unchecked",
      params: { reason: "optional-path" },
    });
  });

  it("still reports a plainly required deleted file as wrong", () => {
    expect(judge(pathClaim("src/config.ts", { line: 4 }), {})).toEqual({
      check: "path",
      status: "wrong",
      location: { file: "AGENTS.md", line: 4 },
      messageId: "path.missing",
      params: { path: "src/config.ts" },
      evidence: { source: "src/config.ts", actual: "src/config.ts" },
      claimKey: "synthetic claim",
    });
  });

  it("still passes when an optional path exists", () => {
    const claim = pathClaim(
      ".agents/specs",
      { line: 145 },
      { optionalContext: true, trailingSlash: true },
    );
    expect(judge(claim, { ".agents/specs": "directory" }).status).toBe("pass");
  });
});

describe("child probe for a path that leaves out a prefix", () => {
  const file = "src/pkg/AGENTS.md";

  it("passes a path found in a child directory of the file's directory", () => {
    const claim = pathClaim("ui/rendering/", { file }, { trailingSlash: true });
    const result = judge(claim, {
      "src/pkg/inner": "directory",
      "src/pkg/inner/ui/rendering": "directory",
    });
    expect(result).toMatchObject({
      status: "pass",
      evidence: { source: "src/pkg/inner/ui/rendering" },
    });
  });

  it("also tries src/ under the child directory", () => {
    const claim = pathClaim("app.ts", { file });
    const result = judge(claim, {
      "src/pkg/web": "directory",
      "src/pkg/web/src/app.ts": "file",
    });
    expect(result.evidence?.source).toBe("src/pkg/web/src/app.ts");
  });

  it("does not search children for a path written with ./ or ../", () => {
    const claim = pathClaim("./ui.ts", { file, line: 3 });
    const result = judge(claim, { "src/pkg/web": "directory", "src/pkg/web/ui.ts": "file" });
    expect(result.status).toBe("wrong");
  });

  it("does not search two levels down", () => {
    const claim = pathClaim("deep.ts", { file });
    const result = judge(claim, {
      "src/pkg/a": "directory",
      "src/pkg/a/b": "directory",
      "src/pkg/a/b/deep.ts": "file",
    });
    expect(result.status).toBe("wrong");
  });

  it("does not search children for a markdown link target", () => {
    const claim = pathClaim("ui.ts", { file }, { via: "link" });
    const result = judge(claim, { "src/pkg/web": "directory", "src/pkg/web/ui.ts": "file" });
    expect(result.status).toBe("wrong");
  });

  it("still reports wrong when no child has the path", () => {
    const claim = pathClaim("gone.ts", { file });
    expect(judge(claim, { "src/pkg/web": "directory" }).status).toBe("wrong");
  });
});

describe("package-relative short paths", () => {
  it("passes a short src path against a package named in the hints", () => {
    const claim = pathClaim(
      "src/client.ts",
      { file: "packages/docs/AGENTS.md", line: 85 },
      { packageHints: ["@n8n/cli"] },
    );
    const repo = reality(directory("packages/@n8n/cli", { packageJson: { name: "@n8n/cli" } }));
    expect(judge(claim, { "packages/@n8n/cli/src/client.ts": "file" }, repo).status).toBe("pass");
  });

  it("does not use hints for a path that is not src, tests or docs", () => {
    const claim = pathClaim(
      "n8n-base/Dockerfile",
      { line: 53 },
      { packageHints: ["docker/images"] },
    );
    expect(judge(claim, { "docker/images/n8n-base/Dockerfile": "file" }).status).toBe("wrong");
  });

  it("tries ancestor directories of a nested path hint", () => {
    const claim = pathClaim(
      "tests/suite/main.rs",
      { file: "pnpm/AGENTS.md", line: 209 },
      { packageHints: ["crates/cli/tests/suite"] },
    );
    expect(
      judge(claim, {
        "pnpm/crates/cli": "directory",
        "pnpm/crates/cli/tests/suite/main.rs": "file",
      }).status,
    ).toBe("pass");
  });
});

describe("extra scope directories (mdc globs)", () => {
  const file = ".cursor/rules/python_lib.mdc";

  it("passes a path that exists under a glob prefix", () => {
    const claim = pathClaim("app/", { file }, { trailingSlash: true, extraScopeDirs: ["lib/pkg"] });
    expect(judge(claim, { "lib/pkg/app": "directory" })).toMatchObject({
      status: "pass",
      evidence: { source: "lib/pkg/app" },
    });
  });

  it("searches the children of a glob prefix too", () => {
    const claim = pathClaim("ui.py", { file }, { extraScopeDirs: ["lib/pkg"] });
    const result = judge(claim, { "lib/pkg/inner": "directory", "lib/pkg/inner/ui.py": "file" });
    expect(result.status).toBe("pass");
  });

  it("is still wrong when nothing exists under the prefix", () => {
    const claim = pathClaim("gone.py", { file, line: 3 }, { extraScopeDirs: ["lib/pkg"] });
    expect(judge(claim, {}).status).toBe("wrong");
  });

  it("does not use a glob prefix for a ./ path", () => {
    const claim = pathClaim("./a.py", { file, line: 3 }, { extraScopeDirs: ["lib/pkg"] });
    expect(judge(claim, { "lib/pkg/a.py": "file" }).status).toBe("wrong");
  });
});

describe("placeholder paths", () => {
  const reasonOf = (path: string): unknown => judge(pathClaim(path, { line: 4 }), {}).params;

  it("is unchecked for a date template, a Your name, and foo/bar/baz", () => {
    expect(reasonOf("specs/YYYY-MM-DD-feature")).toEqual({ reason: "placeholder" });
    expect(reasonOf("nodes/YourService")).toEqual({ reason: "placeholder" });
    expect(reasonOf("foo/mod.rs")).toEqual({ reason: "placeholder" });
    expect(reasonOf("src/bar.ts")).toEqual({ reason: "placeholder" });
  });

  it("does not treat a word that merely contains foo or Your as a placeholder", () => {
    expect(judge(pathClaim("src/foobar.ts"), {}).status).toBe("wrong");
    expect(judge(pathClaim("src/Yours.ts"), {}).status).toBe("wrong");
    expect(judge(pathClaim("src/youtube.ts"), {}).status).toBe("wrong");
  });

  it("still passes a real foo directory", () => {
    expect(judge(pathClaim("foo/mod.rs"), { "foo/mod.rs": "file" }).status).toBe("pass");
  });
});

describe("branch name paths", () => {
  it("is unchecked when a missing name is marked as a branch name", () => {
    const claim = pathClaim("tmp", { line: 25 }, { trailingSlash: true, branchContext: true });
    expect(judge(claim, {})).toMatchObject({
      status: "unchecked",
      params: { reason: "branch-name" },
    });
  });

  it("passes when a directory with that name really exists", () => {
    const claim = pathClaim("tmp", {}, { trailingSlash: true, branchContext: true });
    expect(judge(claim, { tmp: "directory" }).status).toBe("pass");
  });
});

describe("negated mention paths", () => {
  it("is unchecked when the line says the repo has no such file", () => {
    const claim = pathClaim(".github/workflows/aw.json", { line: 586 }, { negatedMention: true });
    expect(judge(claim, {})).toMatchObject({
      status: "unchecked",
      params: { reason: "negation" },
    });
  });

  it("passes when the file exists anyway", () => {
    const claim = pathClaim("cfg/aw.json", {}, { negatedMention: true });
    expect(judge(claim, { "cfg/aw.json": "file" }).status).toBe("pass");
  });
});

describe("generated-from scope", () => {
  const file = ".cursor/rules/typescript.mdc";

  it("passes a path under the directory of a Generated from file that exists", () => {
    const claim = pathClaim(
      "app/src/index.tsx",
      { file },
      { generatedFrom: ["frontend/AGENTS.md"] },
    );
    expect(
      judge(claim, {
        "frontend/AGENTS.md": "file",
        frontend: "directory",
        "frontend/app": "directory",
        "frontend/app/src/index.tsx": "file",
      }),
    ).toMatchObject({ status: "pass", evidence: { source: "frontend/app/src/index.tsx" } });
  });

  it("does not use the directory when the Generated from file is missing", () => {
    const claim = pathClaim(
      "app/src/index.tsx",
      { file, line: 3 },
      { generatedFrom: ["frontend/AGENTS.md"] },
    );
    expect(judge(claim, { "frontend/app/src/index.tsx": "file" }).status).toBe("wrong");
  });

  it("resolves a bare Generated from name at the repo root, then probes children", () => {
    const claim = pathClaim(
      "app",
      { file: ".cursor/rules/overview.mdc" },
      { trailingSlash: true, generatedFrom: ["AGENTS.md"] },
    );
    expect(
      judge(claim, {
        "AGENTS.md": "file",
        frontend: "directory",
        "frontend/app": "directory",
      }).status,
    ).toBe("pass");
  });
});

/** Every ancestor directory of each path, so a fake walk can descend. */
function withParents(paths: Readonly<Record<string, PathPresence>>): Record<string, PathPresence> {
  const filled: Record<string, PathPresence> = { ...paths };
  for (const path of Object.keys(paths)) {
    let dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : undefined;
    while (dir !== undefined && dir !== "") {
      filled[dir] ??= "directory";
      const slash = dir.lastIndexOf("/");
      dir = slash === -1 ? undefined : dir.slice(0, slash);
    }
  }
  return filled;
}

describe("unique suffix under a scope", () => {
  it("passes when exactly one file under the instruction directory ends with the path", () => {
    const claim = pathClaim("DataFrame/columns/index.ts", { file: "frontend/AGENTS.md" });
    const found = "frontend/lib/src/components/widgets/DataFrame/columns/index.ts";
    expect(judge(claim, withParents({ [found]: "file" }))).toMatchObject({
      status: "pass",
      evidence: { source: found },
    });
  });

  it("is still wrong when two files under the scope share the suffix", () => {
    const claim = pathClaim("util/index.ts", { file: "frontend/AGENTS.md", line: 3 });
    expect(
      judge(
        claim,
        withParents({
          "frontend/a/nested/util/index.ts": "file",
          "frontend/b/nested/util/index.ts": "file",
        }),
      ).status,
    ).toBe("wrong");
  });

  it("never searches the repo root, even when that is the only match", () => {
    const claim = pathClaim("src/core/api/index.ts", { file: "AGENTS.md", line: 30 });
    expect(judge(claim, withParents({ "apps/vscode/src/core/api/index.ts": "file" })).status).toBe(
      "wrong",
    );
  });

  it("does not apply to a one-segment name, a ./ path, or a link target", () => {
    const at = { file: "frontend/AGENTS.md", line: 3 };
    const deep = withParents({ "frontend/lib/src/components/shared/utils/index.ts": "file" });
    expect(judge(pathClaim("utils", at, { trailingSlash: true }), deep).status).toBe("wrong");
    expect(judge(pathClaim("./utils/index.ts", at), deep).status).toBe("wrong");
    expect(judge(pathClaim("utils/index.ts", at, { via: "link" }), deep).status).toBe("wrong");
  });

  it("searches an extra scope directory, not only the file's own directory", () => {
    const claim = pathClaim(
      "DataFrame/columns/index.ts",
      { file: ".cursor/rules/typescript.mdc" },
      { generatedFrom: ["frontend/AGENTS.md"] },
    );
    expect(
      judge(
        claim,
        withParents({
          "frontend/AGENTS.md": "file",
          "frontend/lib/src/components/widgets/DataFrame/columns/index.ts": "file",
        }),
      ).status,
    ).toBe("pass");
  });

  it("skips a gitignored match, and passes the one remaining file", () => {
    const claim = pathClaim("tmp/out.ts", { file: "frontend/AGENTS.md", line: 3 });
    const repo = withGitignore(reality(directory("frontend")), ["ignored/"]);
    expect(
      judge(
        claim,
        withParents({
          "frontend/ignored/tmp/out.ts": "file",
          "frontend/src/tmp/out.ts": "file",
        }),
        repo,
      ),
    ).toMatchObject({ status: "pass", evidence: { source: "frontend/src/tmp/out.ts" } });
  });
});

describe("unique suffix walk performance", () => {
  /**
   * A synthetic monorepo large enough that re-parsing every .gitignore line
   * on every child (the cost that made n8n take around a minute) would miss
   * this bound. 5 seconds is well above the expected few hundred milliseconds
   * so the test does not flake on a slow Windows CI runner.
   */
  const TIME_LIMIT_MS = timeBudgetMs(5000);

  it("finds a unique suffix under a large ignored tree within a fixed time", () => {
    const groups = 40;
    const packages = 12;
    const paths: Record<string, PathPresence> = { pkg: "directory" };
    const directories = [directory("."), directory("pkg")];
    for (let group = 0; group < groups; group++) {
      const groupDir = `pkg/g${String(group).padStart(2, "0")}`;
      paths[groupDir] = "directory";
      directories.push(
        directory(groupDir, {
          gitignore: [
            "node_modules/",
            "*.tsbuildinfo",
            "/out/",
            "*.map",
            ".turbo/",
            "storybook-static/",
            "coverage/",
            "secret.env",
          ],
        }),
      );
      for (let pack = 0; pack < packages; pack++) {
        const packDir = `${groupDir}/p${String(pack).padStart(2, "0")}`;
        paths[packDir] = "directory";
        for (const folder of ["src", "src/nested", "dist", "tmp"]) {
          paths[`${packDir}/${folder}`] = "directory";
        }
        paths[`${packDir}/src/index.ts`] = "file";
        paths[`${packDir}/src/nested/widget-core.ts`] = "file";
        paths[`${packDir}/dist/index.js`] = "file";
        paths[`${packDir}/tmp/out.ts`] = "file";
      }
    }
    paths["pkg/g00/p00/src/nested/unique-widget.ts"] = "file";

    const repo = withGitignore(reality(...directories), [
      "dist/",
      "tmp/",
      "coverage/",
      "*.log",
      "*.snap",
      "**/generated/",
      ".cache/",
      "build/",
    ]);

    const children = new Map<string, { name: string; kind: "file" | "directory" }[]>();
    for (const [path, presence] of Object.entries(paths)) {
      if (presence !== "file" && presence !== "directory") continue;
      const slash = path.lastIndexOf("/");
      const dir = slash === -1 ? "." : path.slice(0, slash);
      const entry = {
        name: slash === -1 ? path : path.slice(slash + 1),
        kind: presence,
      };
      const list = children.get(dir);
      if (list === undefined) children.set(dir, [entry]);
      else list.push(entry);
    }
    for (const list of children.values()) {
      list.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    }
    const ctx = {
      today: TODAY,
      config: DEFAULT_CONFIG,
      instructionFiles: [],
      pathExists: (relPath: string): PathPresence => paths[relPath] ?? "missing",
      listChildDirs: (relDir: string) =>
        (children.get(relDir) ?? [])
          .filter((entry) => entry.kind === "directory")
          .map((entry) => entry.name),
      listChildren: (relDir: string) => children.get(relDir) ?? [],
    };

    const claims = [
      pathClaim("nested/unique-widget.ts", { file: "pkg/AGENTS.md" }),
      pathClaim("nested/widget-core.ts", { file: "pkg/AGENTS.md", line: 2 }),
      pathClaim("src/index.ts", { file: "pkg/AGENTS.md", line: 3 }),
      ...Array.from({ length: 24 }, (_, index) =>
        pathClaim(`missing/file-${String(index)}.ts`, { file: "pkg/AGENTS.md", line: index + 4 }),
      ),
    ];

    const started = performance.now();
    const results = pathCheck.run(claims, repo, ctx);
    const elapsed = performance.now() - started;

    expect(elapsed).toBeLessThan(TIME_LIMIT_MS);
    expect(results[0]).toMatchObject({
      status: "pass",
      evidence: { source: "pkg/g00/p00/src/nested/unique-widget.ts" },
    });
    expect(results[1]?.status).toBe("wrong");
    expect(results[2]?.status).toBe("wrong");
    expect(results.slice(3).every((result) => result.status === "wrong")).toBe(true);
  });

  it("checks many missing paths against a folder of many files within a fixed time", () => {
    const files = Array.from({ length: 50_000 }, (_, index) => ({
      name: `file-${String(index)}.ts`,
      kind: "file" as const,
    }));
    const listings: Readonly<Record<string, readonly ChildEntry[]>> = {
      pkg: [{ name: "lib", kind: "directory" }, ...files],
      "pkg/lib": [{ name: "kept", kind: "directory" }],
      "pkg/lib/kept": [{ name: "found.ts", kind: "file" }],
    };
    const ctx = {
      ...context({ paths: { pkg: "directory" } }),
      listChildren: (relDir: string) => listings[relDir] ?? [],
    };
    const claims = [
      pathClaim("kept/found.ts", { file: "pkg/AGENTS.md" }),
      ...Array.from({ length: 20_000 }, (_, index) =>
        pathClaim(`gone/old-${String(index)}.ts`, { file: "pkg/AGENTS.md", line: index + 2 }),
      ),
    ];

    const started = performance.now();
    const results = pathCheck.run(claims, reality(directory("pkg")), ctx);

    expect(performance.now() - started).toBeLessThan(TIME_LIMIT_MS);
    expect(results[0]).toMatchObject({
      status: "pass",
      evidence: { source: "pkg/lib/kept/found.ts" },
    });
    expect(results.slice(1).every((result) => result.status === "wrong")).toBe(true);
  });
});
