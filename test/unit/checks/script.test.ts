// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { scriptCheck } from "../../../src/checks/script.js";
import type { RepoReality, Result, ScriptClaim } from "../../../src/core/types.js";
import { context, directory, reality, scriptClaim } from "./helpers.js";

function judge(claim: ScriptClaim, repo: RepoReality): Result {
  const [result] = scriptCheck.run([claim], repo, context());
  if (result === undefined) throw new Error("no result");
  return result;
}

const SCRIPTS = { scripts: { build: "tsc -b", test: "vitest run" } };

describe("script check", () => {
  it("passes a script package.json defines", () => {
    const result = judge(scriptClaim("build"), reality(directory(".", { packageJson: SCRIPTS })));
    expect(result).toMatchObject({
      status: "pass",
      evidence: { source: "package.json", expected: "build" },
    });
  });

  it("flags a script package.json does not define", () => {
    const repo = reality(directory(".", { packageJson: SCRIPTS }));
    expect(judge(scriptClaim("deploy", { line: 9 }), repo)).toEqual({
      check: "script",
      status: "wrong",
      location: { file: "AGENTS.md", line: 9 },
      messageId: "script.missing",
      params: { manager: "npm", scriptName: "deploy", source: "package.json" },
      evidence: { source: "package.json", actual: "deploy" },
    });
  });

  it("flags a script when package.json has no scripts at all", () => {
    const repo = reality(directory(".", { packageJson: {} }));
    expect(judge(scriptClaim("build"), repo).status).toBe("wrong");
  });

  it("is unchecked when the command name is a dependency, not a script", () => {
    const repo = reality(directory(".", { packageJson: { devDependencies: { nx: "^22" } } }));
    expect(judge(scriptClaim("nx"), repo)).toMatchObject({
      status: "unchecked",
      params: { reason: "bin-command" },
    });
  });

  it("finds the dependency in a package.json further up the tree", () => {
    const repo = reality(
      directory(".", { packageJson: { dependencies: { turbo: "2" } } }),
      directory("apps/web", { packageJson: { scripts: { dev: "vite" } } }),
    );
    const claim = scriptClaim("turbo", { file: "apps/web/AGENTS.md" });
    expect(judge(claim, repo).params).toEqual({ reason: "bin-command" });
  });

  it("still flags a missing script that no dependency provides", () => {
    const repo = reality(directory(".", { packageJson: { devDependencies: { nx: "^22" } } }));
    expect(judge(scriptClaim("deploy"), repo).status).toBe("wrong");
  });

  it("prefers a real script over the bin reading", () => {
    const repo = reality(
      directory(".", { packageJson: { devDependencies: { nx: "1" }, scripts: { nx: "nx" } } }),
    );
    expect(judge(scriptClaim("nx"), repo).status).toBe("pass");
  });

  it("names the nearest package.json when no package.json up to the root defines the script", () => {
    const repo = reality(
      directory(".", { packageJson: SCRIPTS }),
      directory("apps/web", { packageJson: { scripts: { dev: "vite" } } }),
    );
    const result = judge(scriptClaim("deploy", { file: "apps/web/CLAUDE.md" }), repo);
    expect(result).toMatchObject({
      status: "wrong",
      params: { source: "apps/web/package.json" },
      evidence: { source: "apps/web/package.json", actual: "deploy" },
    });
  });

  it("passes a script the nearest package.json defines, naming that file", () => {
    const repo = reality(
      directory(".", { packageJson: SCRIPTS }),
      directory("apps/web", { packageJson: { scripts: { build: "vite build" } } }),
    );
    const result = judge(scriptClaim("build", { file: "apps/web/CLAUDE.md" }), repo);
    expect(result.evidence).toEqual({ source: "apps/web/package.json", expected: "build" });
  });

  it("passes a script only an ancestor package.json defines, naming that file", () => {
    const repo = reality(
      directory(".", { packageJson: SCRIPTS }),
      directory("apps/web", { packageJson: { scripts: { dev: "vite" } } }),
    );
    const result = judge(scriptClaim("build", { file: "apps/web/CLAUDE.md" }), repo);
    expect(result).toMatchObject({
      status: "pass",
      evidence: { source: "package.json", expected: "build" },
    });
  });

  it("passes a script a middle package.json defines", () => {
    const repo = reality(
      directory(".", { packageJson: SCRIPTS }),
      directory("apps", { packageJson: { scripts: { "build:docker": "docker build ." } } }),
      directory("apps/web/src", { packageJson: { scripts: { dev: "vite" } } }),
    );
    const result = judge(scriptClaim("build:docker", { file: "apps/web/src/AGENTS.md" }), repo);
    expect(result.evidence).toEqual({ source: "apps/package.json", expected: "build:docker" });
  });

  it("is unchecked when the script is missing and an ancestor package.json is not valid JSON", () => {
    const repo = reality(
      directory(".", { packageJson: "{" }),
      directory("apps/web", { packageJson: { scripts: { dev: "vite" } } }),
    );
    const result = judge(scriptClaim("build", { file: "apps/web/AGENTS.md" }), repo);
    expect(result).toMatchObject({
      status: "unchecked",
      params: { reason: "package-json-invalid" },
      evidence: { source: "package.json" },
    });
  });

  it("passes from an ancestor even when the nearest package.json is not valid JSON", () => {
    const repo = reality(
      directory(".", { packageJson: SCRIPTS }),
      directory("apps/web", { packageJson: "{" }),
    );
    expect(judge(scriptClaim("build", { file: "apps/web/AGENTS.md" }), repo).status).toBe("pass");
  });

  it("is unchecked for a claim from a template instruction file", () => {
    const repo = reality(directory(".", { packageJson: SCRIPTS }));
    const claim = scriptClaim("deploy", { file: "templates/app/AGENTS.md" });
    const ctx = context({
      instructionFiles: [
        { path: "templates/app/AGENTS.md", scopeDir: "templates/app", origin: "discovered" },
      ],
    });
    expect(scriptCheck.run([claim], repo, ctx)[0]).toMatchObject({
      status: "unchecked",
      params: { reason: "template-file" },
    });
  });

  it("checks a template instruction file the config includes", () => {
    const repo = reality(directory(".", { packageJson: SCRIPTS }));
    const claim = scriptClaim("deploy", { file: "templates/app/AGENTS.md" });
    const ctx = context({
      instructionFiles: [
        { path: "templates/app/AGENTS.md", scopeDir: "templates/app", origin: "include" },
      ],
    });
    expect(scriptCheck.run([claim], repo, ctx)[0]?.status).toBe("wrong");
  });

  it("is unchecked for a workspace-scoped command", () => {
    const repo = reality(directory(".", { packageJson: SCRIPTS }));
    expect(judge(scriptClaim("deploy", {}, true), repo).params).toEqual({
      reason: "workspace-scoped-command",
    });
  });

  it("is unchecked with no package.json", () => {
    expect(judge(scriptClaim("build"), reality()).params).toEqual({ reason: "no-package-json" });
  });

  it("is unchecked when package.json is not valid JSON", () => {
    const repo = reality(directory(".", { packageJson: "{" }));
    expect(judge(scriptClaim("build"), repo).params).toEqual({ reason: "package-json-invalid" });
  });

  it("is unchecked when scripts is not an object", () => {
    const repo = reality(directory(".", { packageJson: { scripts: ["build"] } }));
    expect(judge(scriptClaim("build"), repo).params).toEqual({ reason: "package-json-invalid" });
  });
});
