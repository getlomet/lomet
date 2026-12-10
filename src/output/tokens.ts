// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The only source of colors and symbols (docs/architecture.md section 10, D13, D17).
// tokens.json is a copy of the brand tokens file without its `tenu` group;
// refresh it with `npm run tokens:sync -- <path>`, never by hand. The Tenu
// colors are brand, not Apache-2.0, so they live in src/brand/tenu.ts.

import { TENU_COLORS } from "../brand/tenu.js";
import tokensJson from "./tokens.json" with { type: "json" };
import {
  validateTokens,
  type ColorValue,
  type StatusName,
  type TenuPart,
  type Tokens,
} from "./tokens-shape.js";

export type { ColorValue, StatusName } from "./tokens-shape.js";

export type Theme = "dark" | "light";

function loadTokens(value: unknown): Tokens {
  const validation = validateTokens(value);
  if (validation.kind === "invalid") {
    // The file ships inside the bundle, so a bad value is a build defect.
    throw new Error(`src/output/tokens.json is invalid at ${validation.path}`);
  }
  return validation.tokens;
}

const tokens = loadTokens(tokensJson);

/** Width of the marker column in cells, for both the Unicode and ASCII sets. */
export const MARKER_COLUMN_WIDTH: number = tokens.layout.markerColumnWidth;

export const BLANK_LINE_BEFORE_SUMMARY: boolean = tokens.layout.blankLineBeforeSummary;

/** The status color for the theme; light uses `hexLight` and `ansi256Light`. */
export function statusColor(status: StatusName, theme: Theme): ColorValue {
  const token = tokens[status];
  return theme === "light"
    ? { hex: token.hexLight, ansi256: token.ansi256Light, ansi16: token.ansi16 }
    : { hex: token.hex, ansi256: token.ansi256, ansi16: token.ansi16 };
}

/** The bare status symbol, without column padding. */
export function statusSymbol(status: StatusName, unicode: boolean): string {
  return unicode ? tokens[status].unicode : tokens[status].ascii;
}

export type MascotPart = TenuPart;

/** A mascot color from src/brand/tenu.ts; light uses the `Light` values. */
export function mascotColor(part: MascotPart, theme: Theme): ColorValue {
  const token = TENU_COLORS[part];
  return theme === "light"
    ? { hex: token.hexLight, ansi256: token.ansi256Light, ansi16: token.ansi16Light }
    : { hex: token.hex, ansi256: token.ansi256, ansi16: token.ansi16 };
}
