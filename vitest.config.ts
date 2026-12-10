// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { readFileSync } from "node:fs";
import { configDefaults, defineConfig } from "vitest/config";
import { timeBudgetMs } from "./test/support/time-budget.js";

const packageJson: unknown = JSON.parse(readFileSync("package.json", "utf8"));
const version =
  typeof packageJson === "object" &&
  packageJson !== null &&
  "version" in packageJson &&
  typeof packageJson.version === "string"
    ? packageJson.version
    : "0.0.0";

// A test that bounds wall time fails when the whole parallel suite loads the
// machine, so such tests run apart, one file at a time, in their own run:
// `npm run test:timing` (`vitest run --mode timing`).
const TIMING_TESTS = "test/**/*.timing.test.ts";

export default defineConfig(({ mode }) => {
  const timing = mode === "timing";
  return {
    define: {
      __LOMET_VERSION__: JSON.stringify(version),
    },
    test: {
      include: timing ? [TIMING_TESTS] : ["test/**/*.test.ts"],
      exclude: timing ? configDefaults.exclude : [...configDefaults.exclude, TIMING_TESTS],
      ...(timing ? { fileParallelism: false, maxWorkers: 1 } : {}),
      // Tests that create many files can pass 5 s on a busy Windows runner.
      // On a busy Windows laptop some passed 30 s, and a setup hook the 10 s
      // default, so Windows gets three times both (test/support/time-budget.ts).
      testTimeout: timeBudgetMs(30_000),
      hookTimeout: timeBudgetMs(10_000),
      // End-to-end tests spawn the CLI; build it once first, into a temp dir.
      globalSetup: timing ? [] : ["test/e2e/global-setup.ts"],
      coverage: {
        provider: "v8",
        include: ["src/**"],
        exclude: ["src/cli/main.ts", "src/version.ts"],
        thresholds: {
          lines: 90,
          branches: 90,
          functions: 90,
          statements: 90,
        },
      },
    },
  };
});
