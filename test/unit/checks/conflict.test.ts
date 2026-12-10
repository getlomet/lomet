// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import { conflictCheck } from "../../../src/checks/conflict.js";
import type { Claim, RepoReality, Result } from "../../../src/core/types.js";
import {
  context,
  directory,
  goClaim,
  managerClaim,
  nodeClaim,
  pathClaim,
  reality,
  toolClaim,
} from "./helpers.js";

function conflicts(claims: readonly Claim[], repo: RepoReality = reality()): Result[] {
  return conflictCheck.run(claims, repo, context());
}

const AGENTS = { file: "AGENTS.md", line: 3 };
const CLAUDE = { file: "CLAUDE.md", line: 8 };

describe("conflict check", () => {
  it("reports both lines when two files disagree and the repo is silent", () => {
    const results = conflicts([goClaim("1.25", AGENTS), goClaim("1.26", CLAUDE)]);
    expect(results).toEqual([
      {
        check: "conflict",
        status: "wrong",
        location: { file: "AGENTS.md", line: 3 },
        messageId: "conflict.differs",
        params: {
          subject: "go",
          claimed: "1.25",
          other: "1.26",
          otherFile: "CLAUDE.md",
          otherLine: 8,
        },
        evidence: { source: "CLAUDE.md", expected: "1.26", actual: "1.25" },
        related: [{ file: "CLAUDE.md", line: 8 }],
      },
      {
        check: "conflict",
        status: "wrong",
        location: { file: "CLAUDE.md", line: 8 },
        messageId: "conflict.differs",
        params: {
          subject: "go",
          claimed: "1.26",
          other: "1.25",
          otherFile: "AGENTS.md",
          otherLine: 3,
        },
        evidence: { source: "AGENTS.md", expected: "1.25", actual: "1.26" },
        related: [{ file: "AGENTS.md", line: 3 }],
      },
    ]);
  });

  it("stays quiet when go.mod decides the Go version", () => {
    const repo = reality(directory(".", { goMod: "go 1.26.0\n" }));
    expect(conflicts([goClaim("1.25", AGENTS), goClaim("1.26", CLAUDE)], repo)).toEqual([]);
  });

  it("stays quiet when .nvmrc decides the Node version", () => {
    const repo = reality(directory(".", { nvmrc: "20" }));
    expect(
      conflicts([nodeClaim(18, "exact", AGENTS), nodeClaim(20, "exact", CLAUDE)], repo),
    ).toEqual([]);
  });

  it("stays quiet when a lockfile decides the package manager", () => {
    const repo = reality(directory(".", { packageJson: {}, lockfiles: ["pnpm-lock.yaml"] }));
    expect(conflicts([managerClaim("npm", AGENTS), managerClaim("pnpm", CLAUDE)], repo)).toEqual(
      [],
    );
  });

  it("reports differing Node majors when the repo has no Node source", () => {
    const results = conflicts([nodeClaim(18, "exact", AGENTS), nodeClaim(20, "exact", CLAUDE)]);
    expect(results.map((result) => result.params)).toEqual([
      { subject: "node", claimed: "18", other: "20", otherFile: "CLAUDE.md", otherLine: 8 },
      { subject: "node", claimed: "20", other: "18", otherFile: "AGENTS.md", otherLine: 3 },
    ]);
  });

  it("treats a version that meets a stated minimum as agreement", () => {
    expect(conflicts([nodeClaim(20, "exact", AGENTS), nodeClaim(18, "min", CLAUDE)])).toEqual([]);
  });

  it("reports a version below a stated minimum", () => {
    const results = conflicts([nodeClaim(16, "exact", AGENTS), nodeClaim(18, "min", CLAUDE)]);
    expect(results.map((result) => result.params)).toEqual([
      { subject: "node", claimed: "16", other: ">=18", otherFile: "CLAUDE.md", otherLine: 8 },
      { subject: "node", claimed: ">=18", other: "16", otherFile: "AGENTS.md", otherLine: 3 },
    ]);
  });

  it("reports different minimums", () => {
    expect(conflicts([nodeClaim(18, "min", AGENTS), nodeClaim(20, "min", CLAUDE)])).toHaveLength(2);
  });

  it("reports different package managers when there is no package.json", () => {
    const results = conflicts([managerClaim("npm", AGENTS), managerClaim("pnpm", CLAUDE)]);
    expect(results.map((result) => result.params)).toEqual([
      {
        subject: "package-manager",
        claimed: "npm",
        other: "pnpm",
        otherFile: "CLAUDE.md",
        otherLine: 8,
      },
      {
        subject: "package-manager",
        claimed: "pnpm",
        other: "npm",
        otherFile: "AGENTS.md",
        otherLine: 3,
      },
    ]);
  });

  it("reports different tool majors", () => {
    const results = conflicts([toolClaim("python", 3, AGENTS), toolClaim("python", 2, CLAUDE)]);
    expect(results.map((result) => result.location.file)).toEqual(["AGENTS.md", "CLAUDE.md"]);
  });

  it("does not compare different tools", () => {
    expect(conflicts([toolClaim("python", 3, AGENTS), toolClaim("ruby", 2, CLAUDE)])).toEqual([]);
  });

  it("stays quiet when packageManager pins the tool's major", () => {
    const repo = reality(directory(".", { packageJson: { packageManager: "pnpm@9.1.0" } }));
    expect(conflicts([toolClaim("pnpm", 8, AGENTS), toolClaim("pnpm", 9, CLAUDE)], repo)).toEqual(
      [],
    );
  });

  it("still compares a tool when packageManager names another tool", () => {
    const repo = reality(directory(".", { packageJson: { packageManager: "yarn@4.0.0" } }));
    expect(
      conflicts([toolClaim("pnpm", 8, AGENTS), toolClaim("pnpm", 9, CLAUDE)], repo),
    ).toHaveLength(2);
  });

  it("does not report two values inside one file", () => {
    const results = conflicts([
      goClaim("1.25", AGENTS),
      goClaim("1.26", { file: "AGENTS.md", line: 9 }),
    ]);
    expect(results).toEqual([]);
  });

  it("lists every other line in related, sorted", () => {
    const results = conflicts([
      goClaim("1.26", AGENTS),
      goClaim("1.25", { file: "docs/CLAUDE.md", line: 2 }),
      goClaim("1.24", CLAUDE),
    ]);
    expect(results[0]?.related).toEqual([
      { file: "CLAUDE.md", line: 8 },
      { file: "docs/CLAUDE.md", line: 2 },
    ]);
  });

  it("keeps the first 20 other lines in related when many lines disagree", () => {
    const others = Array.from({ length: 1000 }, (_, index) =>
      goClaim("1.25", { file: "CLAUDE.md", line: index + 1 }),
    );
    const results = conflicts([goClaim("1.26", AGENTS), ...others]);
    expect(results[0]?.related).toEqual(
      Array.from({ length: 20 }, (_, index) => ({ file: "CLAUDE.md", line: index + 1 })),
    );
  });

  it("ignores claim kinds it does not compare", () => {
    expect(conflicts([pathClaim("src/a.ts", AGENTS), pathClaim("src/b.ts", CLAUDE)])).toEqual([]);
  });

  it("compares 50 000 same-subject lines of one file in linear time", () => {
    const claims = Array.from({ length: 50_000 }, (_, index) =>
      nodeClaim(20, "exact", { file: "AGENTS.md", line: index + 1 }),
    );
    const started = performance.now();
    const results = conflicts([...claims, nodeClaim(18, "exact", CLAUDE)]);
    // 5 s is far above the expected time, so a slow CI runner does not flake.
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(5000));
    expect(results).toHaveLength(50_001);
  });
});
