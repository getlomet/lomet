// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";

describe("timeBudgetMs", () => {
  it.each(["linux", "darwin"] as const)("keeps the base budget on %s", (platform) => {
    expect(timeBudgetMs(250, platform)).toBe(250);
  });

  it("gives Windows three times the base budget", () => {
    expect(timeBudgetMs(250, "win32")).toBe(750);
  });

  it("uses the platform the tests run on by default", () => {
    expect(timeBudgetMs(1000)).toBe(process.platform === "win32" ? 3000 : 1000);
  });
});
