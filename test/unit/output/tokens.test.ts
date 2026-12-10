// SPDX-License-Identifier: Apache-2.0 AND LicenseRef-Lomet-Brand
// Copyright 2026 Chawin Sumitra
// The Tenu colour values in this file are all rights reserved, not
// Apache-2.0 (LICENSE-BRAND); the rest of the file is Apache-2.0.

import { describe, expect, it } from "vitest";
import vendored from "../../../src/output/tokens.json" with { type: "json" };
import { diffTokens, validateTokens, type Tokens } from "../../../src/output/tokens-shape.js";
import {
  BLANK_LINE_BEFORE_SUMMARY,
  MARKER_COLUMN_WIDTH,
  mascotColor,
  statusColor,
  statusSymbol,
} from "../../../src/output/tokens.js";

// A deep, mutable copy of the vendored file to break in each test.
function sample(): typeof vendored {
  return structuredClone(vendored);
}

function validTokens(): Tokens {
  const validation = validateTokens(sample());
  if (validation.kind !== "ok") throw new Error("vendored tokens are invalid");
  return validation.tokens;
}

describe("vendored tokens", () => {
  it("pass the shape guard", () => {
    expect(validateTokens(vendored).kind).toBe("ok");
  });

  it("give wrong its dark theme color", () => {
    expect(statusColor("wrong", "dark")).toEqual({ hex: "#E5707B", ansi256: 167, ansi16: 31 });
  });

  it("use hexLight and ansi256Light for the light theme", () => {
    expect(statusColor("wrong", "light")).toEqual({ hex: "#72232B", ansi256: 52, ansi16: 31 });
    expect(statusColor("pass", "light").ansi256).toBe(58);
  });

  it("store the ASCII pass symbol unpadded", () => {
    expect(statusSymbol("pass", false)).toBe("ok");
    expect(statusSymbol("pass", true)).toBe("✓");
  });

  it("use a 3-cell marker column and a blank line before the summary", () => {
    expect(MARKER_COLUMN_WIDTH).toBe(3);
    expect(BLANK_LINE_BEFORE_SUMMARY).toBe(true);
  });

  it("fit every symbol in the marker column with at least one space", () => {
    for (const status of ["wrong", "warn", "pass", "unchecked"] as const) {
      expect(statusSymbol(status, false).length).toBeLessThan(MARKER_COLUMN_WIDTH);
      expect(statusSymbol(status, true).length).toBeLessThan(MARKER_COLUMN_WIDTH);
    }
  });

  // tokens.json is bundled into dist/cli.js whole, notes included, and the
  // brand files it is synced from are not public: a sync must not carry
  // their paths or internal names into the package.
  it("name no path or draft of the private brand files", () => {
    const text = JSON.stringify(vendored);
    expect(text).not.toMatch(/brand\/lomet|handoff|CI v1/u);
    expect(Object.keys(vendored)).not.toContain("source");
    expect(Object.keys(vendored)).not.toContain("syncWith");
  });
});

describe("mascot colors", () => {
  it("keep the body color in both themes", () => {
    expect(mascotColor("body", "dark")).toEqual({ hex: "#5E6B3A", ansi256: 58, ansi16: 32 });
    expect(mascotColor("body", "light")).toEqual(mascotColor("body", "dark"));
  });

  it("use a dark outline on light backgrounds", () => {
    expect(mascotColor("outline", "dark")).toEqual({ hex: "#55584A", ansi256: 239, ansi16: 90 });
    expect(mascotColor("outline", "light")).toEqual({ hex: "#161712", ansi256: 233, ansi16: 30 });
  });

  it("give the belly its cream color", () => {
    expect(mascotColor("belly", "dark")).toEqual({ hex: "#F3ECDD", ansi256: 255, ansi16: 37 });
  });

  it.each([
    ["body", "dark", { hex: "#5E6B3A", ansi256: 58, ansi16: 32 }],
    ["body", "light", { hex: "#5E6B3A", ansi256: 58, ansi16: 32 }],
    ["belly", "dark", { hex: "#F3ECDD", ansi256: 255, ansi16: 37 }],
    ["belly", "light", { hex: "#F3ECDD", ansi256: 255, ansi16: 37 }],
    ["outline", "dark", { hex: "#55584A", ansi256: 239, ansi16: 90 }],
    ["outline", "light", { hex: "#161712", ansi256: 233, ansi16: 30 }],
    ["ink", "dark", { hex: "#161712", ansi256: 233, ansi16: 30 }],
    ["ink", "light", { hex: "#161712", ansi256: 233, ansi16: 30 }],
  ] as const)("read %s on %s from src/brand/tenu.ts", (part, theme, color) => {
    expect(mascotColor(part, theme)).toEqual(color);
  });
});

describe("validateTokens tenu group", () => {
  it("keeps no Tenu colors in the Apache-2.0 tokens file", () => {
    expect(Object.keys(vendored)).not.toContain("tenu");
  });

  it("drops a brand file's tenu group like any extra key", () => {
    const withTenu = { ...sample(), tenu: { body: { hex: "#5E6B3A" } } };
    expect(validateTokens(withTenu)).toEqual({ kind: "ok", tokens: validTokens() });
  });
});

describe("validateTokens", () => {
  it("accepts extra keys and drops them", () => {
    const input = sample();
    const withExtras = { ...input, comment: "x", wrong: { ...input.wrong, note: "extra" } };
    expect(validateTokens(withExtras)).toEqual({ kind: "ok", tokens: validTokens() });
  });

  it("returns keys in a stable order whatever the input order", () => {
    const input = sample();
    const reordered = {
      layout: input.layout,
      unchecked: input.unchecked,
      pass: input.pass,
      warn: input.warn,
      wrong: input.wrong,
    };
    const validation = validateTokens(reordered);
    expect(validation.kind === "ok" ? Object.keys(validation.tokens) : []).toEqual([
      "wrong",
      "warn",
      "pass",
      "unchecked",
      "layout",
    ]);
  });

  it.each([
    ["a non-object", () => [] as unknown, "(root)"],
    ["null", () => null, "(root)"],
    ["a missing layout", () => ({ ...sample(), layout: undefined }), "layout"],
    [
      "a marker column too narrow for two-cell symbols",
      () => ({ ...sample(), layout: { ...sample().layout, markerColumnWidth: 2 } }),
      "layout.markerColumnWidth",
    ],
    [
      "a fractional marker column",
      () => ({ ...sample(), layout: { ...sample().layout, markerColumnWidth: 3.5 } }),
      "layout.markerColumnWidth",
    ],
    [
      "a very wide marker column",
      () => ({ ...sample(), layout: { ...sample().layout, markerColumnWidth: 9 } }),
      "layout.markerColumnWidth",
    ],
    [
      "a non-boolean blank line flag",
      () => ({ ...sample(), layout: { ...sample().layout, blankLineBeforeSummary: "yes" } }),
      "layout.blankLineBeforeSummary",
    ],
  ])("rejects %s", (_name, build, path) => {
    expect(validateTokens(build())).toEqual({ kind: "invalid", path });
  });

  it.each(["wrong", "warn", "pass", "unchecked"])("requires %s", (status) => {
    expect(validateTokens({ ...sample(), [status]: undefined })).toEqual({
      kind: "invalid",
      path: status,
    });
  });

  it.each([
    ["hex", "E5707B"],
    ["hex", "#E5707"],
    ["hex", "#GGGGGG"],
    ["hexLight", 123],
    ["ansi256", 256],
    ["ansi256", -1],
    ["ansi256", 1.5],
    ["ansi256Light", "52"],
    ["ansi16", 38],
    ["ansi16", 29],
    ["ansi16", 98],
    ["ansi16", 89],
    ["ansi16", 31.5],
    ["unicode", ""],
    ["unicode", "abc"],
    ["unicode", " "],
    ["unicode", "\u001b"],
    ["unicode", "\u009b"],
    ["unicode", "\u007f"],
    ["unicode", 1],
    ["ascii", "✓"],
    ["ascii", "o k"],
    ["ascii", "okk"],
  ])("rejects wrong.%s = %j", (key, value) => {
    const input = sample();
    input.wrong = { ...input.wrong, [key]: value };
    expect(validateTokens(input)).toEqual({ kind: "invalid", path: `wrong.${key}` });
  });

  it.each([
    ["ansi16", 90],
    ["ansi16", 97],
    ["ansi16", 30],
    ["ansi16", 37],
    ["ansi256", 0],
    ["ansi256", 255],
    ["unicode", "✖"],
    ["unicode", "\u{1F7E2}"],
    ["ascii", "ok"],
  ])("accepts wrong.%s = %j", (key, value) => {
    const input = sample();
    input.wrong = { ...input.wrong, [key]: value };
    expect(validateTokens(input).kind).toBe("ok");
  });
});

describe("diffTokens", () => {
  it("reports no changes for identical tokens", () => {
    expect(diffTokens(validTokens(), validTokens())).toEqual([]);
  });

  it("reports each changed leaf with its old and new value", () => {
    const input = sample();
    input.warn = { ...input.warn, hex: "#000000", ansi256: 16 };
    input.layout = { ...input.layout, blankLineBeforeSummary: false };
    const validation = validateTokens(input);
    const next = validation.kind === "ok" ? validation.tokens : validTokens();
    expect(diffTokens(validTokens(), next)).toEqual([
      { path: "warn.hex", before: "#D9B877", after: "#000000" },
      { path: "warn.ansi256", before: 179, after: 16 },
      { path: "layout.blankLineBeforeSummary", before: true, after: false },
    ]);
  });

  it("reports every value as added when there was no previous file", () => {
    const changes = diffTokens(undefined, validTokens());
    expect(changes).toHaveLength(4 * 7 + 2);
    expect(changes[0]).toEqual({ path: "wrong.hex", before: undefined, after: "#E5707B" });
  });
});
