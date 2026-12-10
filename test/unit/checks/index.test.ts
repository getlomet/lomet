// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { CHECKS, enabledChecks, runChecks } from "../../../src/checks/index.js";
import { DEFAULT_CONFIG } from "../../../src/config/schema.js";
import { CHECK_IDS } from "../../../src/core/types.js";
import { context, directory, expiresClaim, makeClaim, reality } from "./helpers.js";

describe("check registry", () => {
  it("registers one check per configurable id", () => {
    expect(CHECKS.map((check) => check.id)).toEqual(CHECK_IDS);
  });

  it("runs every check by default", () => {
    expect(enabledChecks(context())).toHaveLength(CHECK_IDS.length);
  });

  it("skips a check the config turns off", () => {
    const config = { ...DEFAULT_CONFIG, checks: { ...DEFAULT_CONFIG.checks, expiry: false } };
    const results = runChecks([expiresClaim("2020-01-01")], reality(), context({ config }));
    expect(results).toEqual([]);
  });

  it("hands each check only the claim kinds it reads", () => {
    const repo = reality(directory(".", { makefile: "build:\n\tgo build\n" }));
    const results = runChecks(
      [makeClaim("build", { line: 2 }), expiresClaim("2030-01-01", { line: 4 })],
      repo,
      context(),
    );
    expect(results.map((result) => `${result.check}:${String(result.location.line)}`)).toEqual([
      "make-target:2",
      "expiry:4",
    ]);
  });
});
