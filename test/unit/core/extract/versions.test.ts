// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { extractGoVersions } from "../../../../src/core/extract/go-version.js";
import { extractNodeVersions } from "../../../../src/core/extract/node-version.js";
import { extractToolVersions } from "../../../../src/core/extract/tool-version.js";
import { bash, run } from "./helpers.js";

function node(markdown: string): string[] {
  return run(extractNodeVersions, markdown).map(
    (claim) => `${String(claim.major)} ${claim.comparator}`,
  );
}

function go(markdown: string): string[] {
  return run(extractGoVersions, markdown).map((claim) => claim.version);
}

function tools(markdown: string): string[] {
  return run(extractToolVersions, markdown).map((claim) => `${claim.tool} ${String(claim.major)}`);
}

describe("extractNodeVersions", () => {
  it("reads Node 20 as an exact major", () => {
    expect(node("This project runs on Node 20.")).toEqual(["20 exact"]);
  });

  it("reads Node.js >= 18 as a minimum", () => {
    expect(node("Needs Node.js >= 18 to build.")).toEqual(["18 min"]);
  });

  it("reads node v22.3", () => {
    expect(node("Tested on node v22.3 only.")).toEqual(["22 exact"]);
  });

  it("reads Requires Node 20+ as a minimum", () => {
    expect(node("Requires Node 20+")).toEqual(["20 min"]);
  });

  it("reads Node 20 or later as a minimum", () => {
    expect(node("Use Node 20 or later.")).toEqual(["20 min"]);
  });

  it("reads at least Node 18 as a minimum", () => {
    expect(node("You need at least Node 18.")).toEqual(["18 min"]);
  });

  it("reads NodeJS 20.x", () => {
    expect(node("NodeJS 20.x is the target.")).toEqual(["20 exact"]);
  });

  it("reads a version in inline code", () => {
    expect(node("Pinned to `node 22`.")).toEqual(["22 exact"]);
  });

  it("does not read a package name such as @types/node 20", () => {
    expect(node("Install @types/node 20 for types.")).toEqual([]);
  });

  it("does not read numbers that are not Node majors", () => {
    expect(node("Restart node 3 of the cluster.")).toEqual([]);
  });

  it("does not read a version followed by more word characters", () => {
    expect(node("The node 20px border.")).toEqual([]);
  });

  it("skips a negated sentence", () => {
    expect(node("Node 16 is no longer supported. Use Node 20.")).toEqual(["20 exact"]);
  });

  it("does not read the > operator, whose meaning in prose is unclear", () => {
    expect(node("Node > 18 works.")).toEqual([]);
  });

  it("does not read fenced code", () => {
    expect(node(bash("node 20 server.js"))).toEqual([]);
  });

  it("does not read HTML comments", () => {
    expect(node("<!-- Node 16 --> See the guide.")).toEqual([]);
  });
});

describe("extractGoVersions", () => {
  it("reads Go 1.26", () => {
    expect(go("Built with Go 1.26.")).toEqual(["1.26"]);
  });

  it("reads go 1.25.13 as major.minor", () => {
    expect(go("CI uses go 1.25.13 today.")).toEqual(["1.25"]);
  });

  it("reads go1.26 and golang 1.24", () => {
    expect(go("Toolchain go1.26, older golang 1.24.")).toEqual(["1.26", "1.24"]);
  });

  it("skips a minimum such as Go 1.22+ or Go 1.22 or later", () => {
    expect(go("Go 1.22+ works. Go 1.21 or later also.")).toEqual([]);
  });

  it("does not read go followed by a non-version number", () => {
    expect(go("Go 2 steps back.")).toEqual([]);
  });
});

describe("extractToolVersions", () => {
  it("reads Python 3.12, TypeScript 5.4 and pnpm 9", () => {
    expect(tools("Python 3.12, TypeScript 5.4 and pnpm 9.")).toEqual([
      "python 3",
      "typescript 5",
      "pnpm 9",
    ]);
  });

  it("reads prose only, not inline code", () => {
    expect(tools("Run `python 3 -m venv`.")).toEqual([]);
  });

  it("skips a negated sentence", () => {
    expect(tools("Python 2 is not supported.")).toEqual([]);
  });
});
