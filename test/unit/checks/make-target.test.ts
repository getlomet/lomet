// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { makeTargetCheck } from "../../../src/checks/make-target.js";
import type { MakeTargetClaim, RepoReality, Result } from "../../../src/core/types.js";
import { context, directory, makeClaim, reality, unreadable } from "./helpers.js";

function judge(claim: MakeTargetClaim, repo: RepoReality): Result {
  const [result] = makeTargetCheck.run([claim], repo, context());
  if (result === undefined) throw new Error("no result");
  return result;
}

const MAKEFILE = ".PHONY: build verify\nbuild:\n\tgo build ./...\nverify: build\n\tgo vet ./...\n";

describe("make-target check", () => {
  it("passes a target the Makefile defines", () => {
    const result = judge(makeClaim("verify"), reality(directory(".", { makefile: MAKEFILE })));
    expect(result).toMatchObject({
      status: "pass",
      evidence: { source: "Makefile", expected: "verify" },
    });
  });

  it("flags a target the Makefile does not define", () => {
    const repo = reality(directory(".", { makefile: MAKEFILE }));
    expect(judge(makeClaim("deploy", { line: 3 }), repo)).toEqual({
      check: "make-target",
      status: "wrong",
      location: { file: "AGENTS.md", line: 3 },
      messageId: "make-target.missing",
      params: { target: "deploy", source: "Makefile" },
      evidence: { source: "Makefile", actual: "deploy" },
    });
  });

  it("uses the nearest Makefile", () => {
    const repo = reality(
      directory(".", { makefile: MAKEFILE }),
      directory("svc", { makefile: "run:\n\t./run\n" }),
    );
    expect(judge(makeClaim("run", { file: "svc/AGENTS.md" }), repo).status).toBe("pass");
  });

  it("is unchecked with no Makefile", () => {
    expect(judge(makeClaim("build"), reality()).params).toEqual({ reason: "no-makefile" });
  });

  it("is unchecked when the Makefile cannot be read", () => {
    const repo = reality({ ...directory("."), makefile: unreadable("Makefile") });
    expect(judge(makeClaim("build"), repo).params).toEqual({ reason: "makefile-invalid" });
  });

  it("is unchecked for a missing target when the Makefile has includes", () => {
    const repo = reality(directory(".", { makefile: `include common.mk\n${MAKEFILE}` }));
    expect(judge(makeClaim("deploy"), repo)).toMatchObject({
      status: "unchecked",
      params: { reason: "makefile-dynamic" },
      evidence: { source: "Makefile" },
    });
  });

  it("is unchecked for a missing target when the Makefile has pattern rules", () => {
    const repo = reality(directory(".", { makefile: "%.o: %.c\n\tcc -c $<\n" }));
    expect(judge(makeClaim("deploy"), repo).params).toEqual({ reason: "makefile-dynamic" });
  });

  it("still passes a listed target in a Makefile with includes", () => {
    const repo = reality(directory(".", { makefile: `include common.mk\n${MAKEFILE}` }));
    expect(judge(makeClaim("build"), repo).status).toBe("pass");
  });
});
