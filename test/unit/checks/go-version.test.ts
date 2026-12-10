// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { goVersionCheck } from "../../../src/checks/go-version.js";
import type { GoVersionClaim, RepoReality, Result } from "../../../src/core/types.js";
import { context, directory, goClaim, reality, unreadable } from "./helpers.js";

function judge(claim: GoVersionClaim, repo: RepoReality): Result {
  const [result] = goVersionCheck.run([claim], repo, context());
  if (result === undefined) throw new Error("no result");
  return result;
}

const GO_MOD = "module example.test/app\n\ngo 1.26.0\n";

describe("go-version check", () => {
  it("passes a major.minor that matches the go directive", () => {
    const result = judge(goClaim("1.26"), reality(directory(".", { goMod: GO_MOD })));
    expect(result).toMatchObject({
      status: "pass",
      evidence: { source: "go.mod", expected: "1.26.0" },
    });
  });

  it("flags a version that differs from the go directive", () => {
    const result = judge(goClaim("1.25", { line: 7 }), reality(directory(".", { goMod: GO_MOD })));
    expect(result).toEqual({
      check: "go-version",
      status: "wrong",
      location: { file: "AGENTS.md", line: 7 },
      messageId: "go-version.mismatch",
      params: { claimed: "1.25", source: "go.mod", actual: "1.26.0" },
      evidence: { source: "go.mod", expected: "1.26.0", actual: "1.25" },
    });
  });

  it("passes a version that matches the toolchain line", () => {
    const goMod = "module example.test/app\ngo 1.24\ntoolchain go1.26.1\n";
    expect(judge(goClaim("1.26"), reality(directory(".", { goMod }))).status).toBe("pass");
  });

  it("uses the nearest go.mod", () => {
    const repo = reality(
      directory(".", { goMod: "go 1.24\n" }),
      directory("tools", { goMod: "go 1.26\n" }),
    );
    expect(judge(goClaim("1.26", { file: "tools/AGENTS.md" }), repo).status).toBe("pass");
  });

  it("is unchecked with no go.mod", () => {
    expect(judge(goClaim("1.26"), reality()).params).toEqual({ reason: "no-go-mod" });
  });

  it("is unchecked when go.mod cannot be read", () => {
    const repo = reality({ ...directory("."), goMod: unreadable("go.mod") });
    expect(judge(goClaim("1.26"), repo)).toMatchObject({
      status: "unchecked",
      params: { reason: "go-mod-invalid" },
      evidence: { source: "go.mod" },
    });
  });

  it("is unchecked when go.mod has no go directive", () => {
    const repo = reality(directory(".", { goMod: "module example.test/app\n" }));
    expect(judge(goClaim("1.26"), repo).params).toEqual({ reason: "go-mod-no-version" });
  });
});
