// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { extractMakeTargets } from "../../../../src/core/extract/make-target.js";
import { bash, run } from "./helpers.js";

function targets(markdown: string): string[] {
  return run(extractMakeTargets, markdown).map((claim) => claim.target);
}

describe("extractMakeTargets", () => {
  it("reads a make target from a fenced block", () => {
    expect(targets(bash("make verify"))).toEqual(["verify"]);
  });

  it("reads a make target from inline code", () => {
    expect(targets("Run `make lint` before pushing.")).toEqual(["lint"]);
  });

  it("reads several targets and gmake", () => {
    expect(targets(bash("make build test", "gmake docs"))).toEqual(["build", "test", "docs"]);
  });

  it("skips plain make, which runs the default target", () => {
    expect(targets(bash("make"))).toEqual([]);
  });

  it("skips variable assignments and flags", () => {
    expect(targets(bash("make -j 4 -k VERBOSE=1 -o old.o -l release"))).toEqual(["release"]);
  });

  it("skips a numeric word after -j and keeps a target after a bare -j", () => {
    expect(targets(bash("make -j build"))).toEqual(["build"]);
  });

  it("skips a command that uses another directory or Makefile", () => {
    expect(
      targets(
        bash(
          "make -C sub build",
          "make -f other.mk build",
          "make --directory=sub x",
          "make -Csub x",
        ),
      ),
    ).toEqual([]);
  });

  it("skips make after cd", () => {
    expect(targets(bash("cd sub && make build"))).toEqual([]);
  });

  it("skips placeholder targets", () => {
    expect(targets(bash("make <target>", "make $(TARGET)"))).toEqual([]);
  });

  it("does not read a make target from a non-shell block", () => {
    expect(targets("```makefile\nmake build\n```")).toEqual([]);
  });
});
