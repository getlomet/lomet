// SPDX-License-Identifier: Apache-2.0 AND LicenseRef-Lomet-Brand
// Copyright 2026 Chawin Sumitra
// The Tenu art and colour values in this file are all rights reserved, not
// Apache-2.0 (LICENSE-BRAND); the rest of the file is Apache-2.0.

// The Tenu art is brand, not Apache-2.0 (LICENSE-BRAND). It may appear only
// in src/brand/, and in the bundle only inside the region that starts with
// the brand legal comment and ends at the next module. The bundle is the one
// test/e2e/global-setup.ts builds with the same options as dist/cli.js.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../support/time-budget.js";
import {
  TENU_ASCII_ANTENNA,
  TENU_ASCII_BASE,
  TENU_ASCII_FACES,
  TENU_ASCII_HEAD,
  TENU_BASE_POSE,
  TENU_COLORS,
  TENU_WARN_POSE,
} from "../../src/brand/tenu.js";
import { builtCliPath } from "./cli-path.js";

const BRAND_NOTICE = "/*! SPDX-License-Identifier: LicenseRef-Lomet-Brand";
const BRAND_DIR = "src/brand";

// Each art string as drawn. Strings with fewer than 4 visible characters
// (the antenna, "   |") are too common to tell apart from other code, so
// they are left out.
const artStrings: readonly string[] = [
  ...new Set([
    TENU_ASCII_ANTENNA,
    TENU_ASCII_HEAD,
    ...Object.values(TENU_ASCII_FACES),
    TENU_ASCII_BASE,
    ...[...TENU_BASE_POSE, ...TENU_WARN_POSE].flat(),
  ]),
].filter((art) => art.trim().length >= 4);

// Each art string as it reads inside a JS or TS string literal.
const artLiterals: readonly string[] = artStrings.map((art) => JSON.stringify(art).slice(1, -1));

// The brand colours, lower case: every Tenu colour, on dark and on light.
const brandHexes: readonly string[] = [
  ...new Set(
    Object.values(TENU_COLORS).flatMap((color) => [
      color.hex.toLowerCase(),
      color.hexLight.toLowerCase(),
    ]),
  ),
];

// The same colours as a truecolor ANSI escape writes them ("38;2;94;107;58"
// for the foreground, "48;2;..." for the background): "2;R;G;B".
const brandRgbCodes: readonly string[] = brandHexes.map((hex) => {
  const channels = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
  return `2;${channels.join(";")}`;
});

// esbuild starts each module with a "// <path>" comment and drops every
// other plain comment, so these lines are the module boundaries.
const MODULE_START = /^\/\/ [^\s]+\.(?:[cm]?[jt]sx?|json)$/u;

function isModuleStart(line: string): boolean {
  return MODULE_START.test(line);
}

/** 1-based numbers of bundle lines with Tenu art outside a brand region. */
function tenuOutsideBrand(bundle: string, literals: readonly string[]): number[] {
  const lines = bundle.split("\n");
  const outside: number[] = [];
  let inBrand = false;
  lines.forEach((line, index) => {
    if (isModuleStart(line)) inBrand = false;
    if (line.startsWith(BRAND_NOTICE)) inBrand = true;
    if (!inBrand && literals.some((literal) => line.includes(literal))) outside.push(index + 1);
  });
  return outside;
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.posix.join(dir, entry.name);
    return entry.isDirectory() ? sourceFiles(entryPath) : [entryPath];
  });
}

const sample = [
  "// src/output/text.ts",
  "var notice = 1;",
  "// src/brand/tenu.ts",
  BRAND_NOTICE,
  " * All rights reserved.",
  " */",
  'var TENU_ASCII_BASE = " (____)";',
  "// src/output/after.ts",
  "var after = 2;",
];

describe("the brand region check", () => {
  it("accepts Tenu art right after the brand legal comment", () => {
    expect(tenuOutsideBrand(sample.join("\n"), artLiterals)).toEqual([]);
  });

  it("flags Tenu art in an Apache-2.0 module", () => {
    const bundle = [...sample.slice(0, 2), 'var copy = " (____)";', ...sample.slice(2)];
    expect(tenuOutsideBrand(bundle.join("\n"), artLiterals)).toEqual([3]);
  });

  it("ends the brand region at the next module", () => {
    const bundle = [...sample, 'var copy = " (____)";'];
    expect(tenuOutsideBrand(bundle.join("\n"), artLiterals)).toEqual([10]);
  });

  it("ends the brand region at a module outside src and node_modules", () => {
    const bundle = [...sample.slice(0, -2), "// scripts/other.mjs", 'var copy = " (____)";'];
    expect(tenuOutsideBrand(bundle.join("\n"), artLiterals)).toEqual([9]);
  });

  it("finds a module start in linear time on a long line", () => {
    const line = `// ${"a".repeat(100_000)} b`;
    const started = performance.now();
    expect(isModuleStart(line)).toBe(false);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(100));
  });

  it("does not count a plain comment as the brand notice", () => {
    const bundle = sample.map((line) =>
      line === BRAND_NOTICE ? "// SPDX-License-Identifier: LicenseRef-Lomet-Brand" : line,
    );
    expect(tenuOutsideBrand(bundle.join("\n"), artLiterals)).toEqual([7]);
  });
});

describe("dist/cli.js", () => {
  const bundle = fs.readFileSync(builtCliPath(), "utf8");

  it("keeps the all rights reserved notice in the bundle", () => {
    const start = bundle.indexOf(BRAND_NOTICE);
    const notice = bundle.slice(start, bundle.indexOf("*/", start));
    expect(start).toBeGreaterThan(-1);
    expect(notice).toContain("All rights reserved.");
    expect(notice).toContain("see LICENSE-BRAND");
  });

  it("carries every Tenu art string", () => {
    expect(artLiterals.filter((literal) => !bundle.includes(literal))).toEqual([]);
  });

  it("has Tenu art only inside the brand region", () => {
    expect(tenuOutsideBrand(bundle, artLiterals)).toEqual([]);
  });
});

describe("src", () => {
  const files = sourceFiles("src");

  it("has Tenu art only in src/brand", () => {
    const withArt = files.filter(
      (file) =>
        !file.startsWith(`${BRAND_DIR}/`) &&
        artLiterals.some((literal) => fs.readFileSync(file, "utf8").includes(literal)),
    );
    expect(withArt).toEqual([]);
  });

  it("gives every src/brand file the brand header and no Apache-2.0 header", () => {
    const brandFiles = files.filter((file) => file.startsWith(`${BRAND_DIR}/`));
    expect(brandFiles).not.toEqual([]);
    for (const file of brandFiles) {
      const text = fs.readFileSync(file, "utf8");
      expect(text.startsWith(`${BRAND_NOTICE}\n`), file).toBe(true);
      expect(text, file).toContain("All rights reserved.");
      expect(text, file).toContain("Not covered by the Apache License 2.0; see LICENSE-BRAND.");
      expect(text, file).not.toContain("SPDX-License-Identifier: Apache-2.0");
    }
  });
});

// Where LICENSE-BRAND says the art and the colours may be. A path ending in
// "/" is a folder; "*" stands for any run of characters in one file name.
// Every entry but LICENSE-BRAND itself is named in LICENSE-BRAND.
const ART_ALLOWED: readonly string[] = [
  "src/brand/",
  "docs/samples/check-*-interactive.txt",
  "test/unit/output/text.test.ts",
  "test/unit/cli/a11y.test.ts",
  "test/e2e/brand.test.ts",
];
const COLOUR_ALLOWED: readonly string[] = [
  "src/brand/",
  "docs/assets/lomet-lockup.svg",
  "site/assets/lomet-lockup-horizontal-ink.svg",
  "site/assets/lomet-32-favicon.svg",
  "site/style.css",
  "test/unit/output/text.test.ts",
  "test/unit/output/tokens.test.ts",
  "test/e2e/brand.test.ts",
  "LICENSE-BRAND",
];
// Files that mix Apache-2.0 code with brand values, and say so in their header.
const MIXED_FILES: readonly string[] = [
  "site/style.css",
  "test/unit/output/text.test.ts",
  "test/unit/output/tokens.test.ts",
  "test/unit/cli/a11y.test.ts",
  "test/e2e/brand.test.ts",
];
const BRAND_SVGS: readonly string[] = COLOUR_ALLOWED.filter((entry) => entry.endsWith(".svg"));

// Not the repository's own files: installed packages, build output, and
// datasets the eval reads (gitignored).
const SKIPPED = new Set([".git", "node_modules", "dist", "coverage", "eval/data"]);

function repositoryFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = dir === "." ? entry.name : path.posix.join(dir, entry.name);
    if (SKIPPED.has(entryPath)) return [];
    return entry.isDirectory() ? repositoryFiles(entryPath) : [entryPath];
  });
}

function isAllowed(file: string, allowed: readonly string[]): boolean {
  return allowed.some((entry) => {
    if (entry.endsWith("/")) return file.startsWith(entry);
    const [start = "", end] = entry.split("*");
    return end === undefined
      ? file === entry
      : file.startsWith(start) && file.endsWith(end) && !file.slice(start.length).includes("/");
  });
}

function holdsArt(text: string): boolean {
  return [...artStrings, ...artLiterals].some((art) => text.includes(art));
}

function holdsBrandColour(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    brandHexes.some((hex) => lower.includes(hex)) ||
    brandRgbCodes.some((code) => text.includes(`38;${code}`) || text.includes(`48;${code}`))
  );
}

describe("the allowlist", () => {
  it("allows a folder, a pattern within one folder, and exact paths only", () => {
    expect(isAllowed("src/brand/tenu.ts", ART_ALLOWED)).toBe(true);
    expect(isAllowed("docs/samples/check-pass-interactive.txt", ART_ALLOWED)).toBe(true);
    expect(isAllowed("docs/samples/check-pass.txt", ART_ALLOWED)).toBe(false);
    expect(isAllowed("docs/samples/x/check-pass-interactive.txt", ART_ALLOWED)).toBe(false);
    expect(isAllowed("site/style.css.bak", COLOUR_ALLOWED)).toBe(false);
  });

  it("finds the art drawn as text and the colours in any case", () => {
    expect(holdsArt(`sample\n${TENU_ASCII_BASE}\n`)).toBe(true);
    expect(holdsArt('var x = "  /--\\\\";')).toBe(true);
    expect(holdsBrandColour("color: #5e6b3a;")).toBe(true);
    expect(holdsBrandColour("color: #5E6B3A;")).toBe(true);
    expect(holdsBrandColour("color: #5e6b3b;")).toBe(false);
  });

  it("finds the colours written as truecolor ANSI escapes too", () => {
    expect(holdsBrandColour("\u001b[38;2;94;107;58mbody\u001b[0m")).toBe(true);
    expect(holdsBrandColour("\\x1b[1;48;2;94;107;58m")).toBe(true);
    expect(holdsBrandColour("\u001b[38;2;94;107;59m")).toBe(false);
  });
});

describe("the repository", () => {
  const files = repositoryFiles(".");
  const licence = fs.readFileSync("LICENSE-BRAND", "utf8");

  it("has Tenu art only where LICENSE-BRAND says", () => {
    const withArt = files.filter(
      (file) => !isAllowed(file, ART_ALLOWED) && holdsArt(fs.readFileSync(file, "utf8")),
    );
    expect(withArt).toEqual([]);
  });

  it("has the brand colours only where LICENSE-BRAND says", () => {
    const withColour = files.filter(
      (file) => !isAllowed(file, COLOUR_ALLOWED) && holdsBrandColour(fs.readFileSync(file, "utf8")),
    );
    expect(withColour).toEqual([]);
  });

  it("names every allowed place in LICENSE-BRAND", () => {
    const entries = [...new Set([...ART_ALLOWED, ...COLOUR_ALLOWED])].filter(
      (entry) => entry !== "LICENSE-BRAND",
    );
    expect(entries.filter((entry) => !licence.includes(entry))).toEqual([]);
  });

  it("names every brand colour in LICENSE-BRAND", () => {
    expect(brandHexes.filter((hex) => !licence.toLowerCase().includes(hex))).toEqual([]);
  });

  // Every exact file LICENSE-BRAND allows is a brand SVG or carries the mixed
  // header; only the recorded samples, which are exact output, carry none.
  it("lists every allowed file but the SVGs and the samples as a mixed file", () => {
    const exactFiles = [...new Set([...ART_ALLOWED, ...COLOUR_ALLOWED])].filter(
      (entry) => !entry.endsWith("/") && !entry.includes("*") && entry !== "LICENSE-BRAND",
    );
    expect(exactFiles.filter((file) => !BRAND_SVGS.includes(file)).sort()).toEqual(
      [...MIXED_FILES].sort(),
    );
    expect(licence.replace(/\s+/gu, " ")).toContain(
      "The recorded samples are exact program output and carry no header",
    );
  });

  it("tells contributors in CLAUDE.md which header a brand file carries instead", () => {
    const rules = fs.readFileSync("CLAUDE.md", "utf8").replace(/\s+/gu, " ");
    expect(rules).toContain(BRAND_NOTICE);
    expect(rules).toContain("Apache-2.0 AND LicenseRef-Lomet-Brand");
  });

  it("marks each brand SVG and each mixed file with the brand identifier", () => {
    for (const file of BRAND_SVGS) {
      expect(fs.readFileSync(file, "utf8"), file).toContain(
        "SPDX-License-Identifier: LicenseRef-Lomet-Brand.",
      );
    }
    for (const file of MIXED_FILES) {
      const [firstLine = ""] = fs.readFileSync(file, "utf8").split("\n");
      expect(firstLine, file).toContain(
        "SPDX-License-Identifier: Apache-2.0 AND LicenseRef-Lomet-Brand",
      );
    }
  });
});
