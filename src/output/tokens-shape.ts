// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Shape of the brand tokens file, `cli-tokens.json`, which is not in this
// repo (docs/architecture.md section 10, D17). Kept apart from tokens.ts so
// scripts/tokens-sync.mjs can validate a brand file with the same code
// without loading the vendored copy it is about to replace.

export const STATUS_NAMES = ["wrong", "warn", "pass", "unchecked"] as const;
export type StatusName = (typeof STATUS_NAMES)[number];

/** One color in the three terminal depths. */
export interface ColorValue {
  /** Truecolor value, `#RRGGBB`. */
  readonly hex: string;
  /** xterm 256-color palette index. */
  readonly ansi256: number;
  /** SGR foreground code: 30 to 37 or 90 to 97. */
  readonly ansi16: number;
}

export interface StatusToken {
  /** Truecolor for a dark terminal background. */
  readonly hex: string;
  /** Truecolor for a light terminal background. */
  readonly hexLight: string;
  readonly ansi256: number;
  readonly ansi256Light: number;
  /** Shared by both themes: the terminal theme defines the 16 colors. */
  readonly ansi16: number;
  /** Symbol for terminals that render Unicode. At most 2 code points, unpadded. */
  readonly unicode: string;
  /** Printable ASCII fallback. At most 2 characters, unpadded. */
  readonly ascii: string;
}

export interface Layout {
  /** Width of the marker column in cells: the symbol plus right padding. */
  readonly markerColumnWidth: number;
  readonly blankLineBeforeSummary: boolean;
}

// The mascot color values are brand, not Apache-2.0; they live in
// src/brand/tenu.ts, not in tokens.json. Only their shape is here.
export type TenuPart = "body" | "belly" | "outline" | "ink";

/** One mascot color: a fill or an outline, not status text. */
export interface TenuColorToken {
  readonly hex: string;
  readonly hexLight: string;
  readonly ansi256: number;
  readonly ansi256Light: number;
  readonly ansi16: number;
  readonly ansi16Light: number;
}

export interface Tokens {
  readonly wrong: StatusToken;
  readonly warn: StatusToken;
  readonly pass: StatusToken;
  readonly unchecked: StatusToken;
  readonly layout: Layout;
}

export type TokensValidation =
  | { readonly kind: "ok"; readonly tokens: Tokens }
  /** `path` is the dotted key of the first missing or invalid value. */
  | { readonly kind: "invalid"; readonly path: string };

type Parsed<T> =
  { readonly kind: "ok"; readonly value: T } | { readonly kind: "invalid"; readonly path: string };

// A symbol is at most 2 code points and the column keeps at least one space
// after it, so the column is 3 to 8 cells.
const MAX_SYMBOL_CODE_POINTS = 2;
const MARKER_WIDTH_RANGE = { min: MAX_SYMBOL_CODE_POINTS + 1, max: 8 } as const;

/**
 * Validates an unknown value against the tokens shape. Extra keys (such as
 * the brand `notes`, or the brand file's `tenu` group) are allowed and
 * dropped; the result has a stable key order.
 */
export function validateTokens(value: unknown): TokensValidation {
  if (!isRecord(value)) return { kind: "invalid", path: "(root)" };

  const wrong = parseStatusToken(value.wrong, "wrong");
  if (wrong.kind === "invalid") return wrong;
  const warn = parseStatusToken(value.warn, "warn");
  if (warn.kind === "invalid") return warn;
  const pass = parseStatusToken(value.pass, "pass");
  if (pass.kind === "invalid") return pass;
  const unchecked = parseStatusToken(value.unchecked, "unchecked");
  if (unchecked.kind === "invalid") return unchecked;
  const layout = parseLayout(value.layout);
  if (layout.kind === "invalid") return layout;

  return {
    kind: "ok",
    tokens: {
      wrong: wrong.value,
      warn: warn.value,
      pass: pass.value,
      unchecked: unchecked.value,
      layout: layout.value,
    },
  };
}

export interface TokenChange {
  /** Dotted key, for example `wrong.hex`. */
  readonly path: string;
  /** Undefined when the previous file had no valid value here. */
  readonly before: string | number | boolean | undefined;
  readonly after: string | number | boolean;
}

/** Leaf values that differ, in stable key order. */
export function diffTokens(before: Tokens | undefined, after: Tokens): readonly TokenChange[] {
  const previous = new Map(before === undefined ? [] : flattenTokens(before));
  return flattenTokens(after)
    .filter(([path, value]) => previous.get(path) !== value)
    .map(([path, value]) => ({ path, before: previous.get(path), after: value }));
}

type Leaf = [string, string | number | boolean];

function flattenTokens(tokens: Tokens): Leaf[] {
  const leaves: Leaf[] = [];
  for (const name of STATUS_NAMES) {
    const token = tokens[name];
    leaves.push(
      [`${name}.hex`, token.hex],
      [`${name}.hexLight`, token.hexLight],
      [`${name}.ansi256`, token.ansi256],
      [`${name}.ansi256Light`, token.ansi256Light],
      [`${name}.ansi16`, token.ansi16],
      [`${name}.unicode`, token.unicode],
      [`${name}.ascii`, token.ascii],
    );
  }
  leaves.push(
    ["layout.markerColumnWidth", tokens.layout.markerColumnWidth],
    ["layout.blankLineBeforeSummary", tokens.layout.blankLineBeforeSummary],
  );
  return leaves;
}

function parseStatusToken(value: unknown, path: string): Parsed<StatusToken> {
  if (!isRecord(value)) return { kind: "invalid", path };
  const { hex, hexLight, ansi256, ansi256Light, ansi16, unicode, ascii } = value;
  if (!isHex(hex)) return { kind: "invalid", path: `${path}.hex` };
  if (!isHex(hexLight)) return { kind: "invalid", path: `${path}.hexLight` };
  if (!isAnsi256(ansi256)) return { kind: "invalid", path: `${path}.ansi256` };
  if (!isAnsi256(ansi256Light)) return { kind: "invalid", path: `${path}.ansi256Light` };
  if (!isAnsi16(ansi16)) return { kind: "invalid", path: `${path}.ansi16` };
  if (!isSymbol(unicode, isPrintable)) return { kind: "invalid", path: `${path}.unicode` };
  if (!isSymbol(ascii, isPrintableAscii)) return { kind: "invalid", path: `${path}.ascii` };
  return {
    kind: "ok",
    value: { hex, hexLight, ansi256, ansi256Light, ansi16, unicode, ascii },
  };
}

function parseLayout(value: unknown): Parsed<Layout> {
  if (!isRecord(value)) return { kind: "invalid", path: "layout" };
  const { markerColumnWidth, blankLineBeforeSummary } = value;
  if (
    typeof markerColumnWidth !== "number" ||
    !Number.isInteger(markerColumnWidth) ||
    markerColumnWidth < MARKER_WIDTH_RANGE.min ||
    markerColumnWidth > MARKER_WIDTH_RANGE.max
  )
    return { kind: "invalid", path: "layout.markerColumnWidth" };
  if (typeof blankLineBeforeSummary !== "boolean")
    return { kind: "invalid", path: "layout.blankLineBeforeSummary" };
  return { kind: "ok", value: { markerColumnWidth, blankLineBeforeSummary } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHex(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9A-Fa-f]{6}$/.test(value);
}

function isAnsi256(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
}

function isAnsi16(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    ((value >= 30 && value <= 37) || (value >= 90 && value <= 97))
  );
}

// Wide characters are not detected here, so the limit is on code points.
function isSymbol(value: unknown, allowed: (codePoint: number) => boolean): value is string {
  if (typeof value !== "string") return false;
  const codePoints = Array.from(value, (character) => character.codePointAt(0) ?? 0);
  return (
    codePoints.length >= 1 &&
    codePoints.length <= MAX_SYMBOL_CODE_POINTS &&
    codePoints.every(allowed)
  );
}

function isPrintableAscii(codePoint: number): boolean {
  return codePoint > 0x20 && codePoint < 0x7f;
}

// Excludes spaces and C0/C1 control characters, which could move the cursor
// or break the column layout.
function isPrintable(codePoint: number): boolean {
  return codePoint > 0x20 && codePoint !== 0x7f && !(codePoint >= 0x80 && codePoint <= 0x9f);
}
