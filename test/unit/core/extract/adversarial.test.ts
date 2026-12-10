// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// docs/architecture.md section 6: every extractor finishes a 100 000-char adversarial
// line in under 250 ms. Lines are built by hand so the 4 000-char markdown cap
// does not shorten them.

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../../support/time-budget.js";
import { extractExpiry } from "../../../../src/core/extract/expiry.js";
import { extractGoVersions } from "../../../../src/core/extract/go-version.js";
import { extractClaims } from "../../../../src/core/extract/index.js";
import { extractMakeTargets } from "../../../../src/core/extract/make-target.js";
import { extractNodeVersions } from "../../../../src/core/extract/node-version.js";
import { extractPackageManagers } from "../../../../src/core/extract/package-manager.js";
import { extractPaths } from "../../../../src/core/extract/path.js";
import { extractScripts } from "../../../../src/core/extract/script.js";
import type { Extractor } from "../../../../src/core/extract/shared.js";
import { extractToolVersions } from "../../../../src/core/extract/tool-version.js";
import { parseLines } from "../../../../src/core/markdown.js";
import {
  ADVERSARIAL_INPUTS,
  ADVERSARIAL_LENGTH,
  ROOT_FILE,
  TIME_LIMIT_MS,
  timeExtractor,
} from "./helpers.js";

const EXTRACTORS: readonly (readonly [string, Extractor<unknown>])[] = [
  ["node-version", extractNodeVersions],
  ["go-version", extractGoVersions],
  ["tool-version", extractToolVersions],
  ["package-manager", extractPackageManagers],
  ["script", extractScripts],
  ["make-target", extractMakeTargets],
  ["path", extractPaths],
  ["expiry", extractExpiry],
];

// extractClaims runs all eight extractors, so its budget is theirs combined.
const COMPOSED_LIMIT_MS = TIME_LIMIT_MS * 4;
// The budget above is per input. Every input runs three times, so the whole
// sweep can outlast vitest's 5 s default under coverage instrumentation.
const SWEEP_TIMEOUT_MS = timeBudgetMs(60_000);

describe("extractors on adversarial input", () => {
  it("uses inputs of the required length", () => {
    expect(ADVERSARIAL_INPUTS.every((text) => text.length >= ADVERSARIAL_LENGTH)).toBe(true);
  });

  for (const [name, extract] of EXTRACTORS) {
    it(
      `finishes the ${name} extractor on every 100 000-char line in under ${String(TIME_LIMIT_MS)} ms`,
      () => {
        const slowest = Math.max(...ADVERSARIAL_INPUTS.map((text) => timeExtractor(extract, text)));
        expect(slowest).toBeLessThan(TIME_LIMIT_MS);
      },
      SWEEP_TIMEOUT_MS,
    );
  }

  it(
    "runs every extractor together on every 100 000-char line within the combined budget",
    () => {
      const slowest = Math.max(
        ...ADVERSARIAL_INPUTS.map((text) => timeExtractor(extractClaims, text)),
      );
      expect(slowest).toBeLessThan(COMPOSED_LIMIT_MS);
    },
    SWEEP_TIMEOUT_MS,
  );

  it("stays fast on a capped line packed with code spans, links and comments", () => {
    const text = "`a/b.ts` [x](./c/d.md) <!-- lomet: ignore --> use pnpm. ".repeat(2000);
    const lines = parseLines(Array.from({ length: 25 }, () => text).join("\n"));
    const started = performance.now();
    extractClaims(lines, ROOT_FILE);
    expect(performance.now() - started).toBeLessThan(COMPOSED_LIMIT_MS);
  });

  // A list, paragraph or table is context for every line in it, so a file
  // of many short lines must not cost the square of its length.
  it.each([
    ["list items", () => "- see `src/a.ts` here"],
    ["paragraph lines", () => "see `src/a.ts` here"],
    [
      "list items that each name a package",
      (index: number) => `- \`packages/p${String(index)}\` \`src/a.ts\``,
    ],
    [
      "table rows that each name a package",
      (index: number) => `| \`packages/p${String(index)}\` | \`src/a.ts\` |`,
    ],
    // 80 levels keep the file under the 1 MiB cap a real check reads.
    [
      "list items nested one level deeper each time",
      (index: number) => `${" ".repeat(index % 80)}- \`src/a.ts\``,
    ],
  ])(
    "finds path claims in 10 000 %s in under the combined budget",
    (_, line) => {
      const lines = parseLines(
        Array.from({ length: 10_000 }, (_, index) => line(index)).join("\n"),
      );
      const started = performance.now();
      extractPaths(lines, ROOT_FILE);
      expect(performance.now() - started).toBeLessThan(COMPOSED_LIMIT_MS);
    },
    SWEEP_TIMEOUT_MS,
  );
});
