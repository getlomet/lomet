// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { packageManagerCheck } from "../../../src/checks/package-manager.js";
import type { PackageManagerClaim, RepoReality, Result } from "../../../src/core/types.js";
import { context, directory, managerClaim, reality } from "./helpers.js";

function judge(claim: PackageManagerClaim, repo: RepoReality): Result {
  const [result] = packageManagerCheck.run([claim], repo, context());
  if (result === undefined) throw new Error("no result");
  return result;
}

describe("package-manager check", () => {
  it("passes the manager the lockfile names", () => {
    const repo = reality(directory(".", { packageJson: {}, lockfiles: ["pnpm-lock.yaml"] }));
    expect(judge(managerClaim("pnpm"), repo)).toMatchObject({
      status: "pass",
      evidence: { source: "pnpm-lock.yaml", expected: "pnpm" },
    });
  });

  it("flags npm commands when the repo uses pnpm", () => {
    const repo = reality(directory(".", { packageJson: {}, lockfiles: ["pnpm-lock.yaml"] }));
    expect(judge(managerClaim("npm", { line: 4 }), repo)).toEqual({
      check: "package-manager",
      status: "wrong",
      location: { file: "AGENTS.md", line: 4 },
      messageId: "package-manager.mismatch",
      params: { claimed: "npm", source: "pnpm-lock.yaml", actual: "pnpm" },
      evidence: { source: "pnpm-lock.yaml", expected: "pnpm", actual: "npm" },
    });
  });

  it("reads the packageManager field", () => {
    const repo = reality(directory(".", { packageJson: { packageManager: "yarn@4.1.0" } }));
    expect(judge(managerClaim("npm"), repo)).toMatchObject({
      status: "wrong",
      params: { source: "package.json packageManager", actual: "yarn" },
    });
  });

  it("uses a lockfile at the workspace root for a nested package", () => {
    const repo = reality(
      directory(".", { packageJson: { workspaces: ["packages/*"] }, lockfiles: ["yarn.lock"] }),
      directory("packages/api", { packageJson: {} }),
    );
    expect(judge(managerClaim("yarn", { file: "packages/api/AGENTS.md" }), repo).status).toBe(
      "pass",
    );
  });

  it("is unchecked with no package.json", () => {
    const repo = reality(directory(".", { lockfiles: ["pnpm-lock.yaml"] }));
    expect(judge(managerClaim("npm"), repo).params).toEqual({ reason: "no-package-json" });
  });

  it("is unchecked with neither a lockfile nor a packageManager field", () => {
    const repo = reality(directory(".", { packageJson: {} }));
    expect(judge(managerClaim("npm"), repo).params).toEqual({
      reason: "no-package-manager-source",
    });
  });

  it("is unchecked when package.json is broken and there is no lockfile", () => {
    const repo = reality(directory(".", { packageJson: "[1, 2" }));
    expect(judge(managerClaim("npm"), repo)).toMatchObject({
      params: { reason: "package-json-invalid" },
      evidence: { source: "package.json" },
    });
  });

  it("is unchecked when lockfiles name different managers", () => {
    const repo = reality(
      directory(".", { packageJson: {}, lockfiles: ["package-lock.json", "pnpm-lock.yaml"] }),
    );
    expect(judge(managerClaim("npm"), repo).params).toEqual({ reason: "lockfiles-disagree" });
  });

  it("is unchecked when the packageManager field disagrees with the lockfile", () => {
    const repo = reality(
      directory(".", { packageJson: { packageManager: "pnpm@9.0.0" }, lockfiles: ["yarn.lock"] }),
    );
    expect(judge(managerClaim("yarn"), repo).params).toEqual({ reason: "lockfiles-disagree" });
  });

  it("is unchecked when packageManager names an unknown tool", () => {
    const repo = reality(
      directory(".", { packageJson: { packageManager: "cnpm@1.0.0" }, lockfiles: ["yarn.lock"] }),
    );
    expect(judge(managerClaim("yarn"), repo).params).toEqual({
      reason: "package-manager-unsupported",
    });
  });
});
