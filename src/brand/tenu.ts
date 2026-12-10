/*! SPDX-License-Identifier: LicenseRef-Lomet-Brand
 * Copyright 2026 Chawin Sumitra. All rights reserved.
 * Tenu, the Lomet mascot: the terminal art and the Tenu colours below.
 * Not covered by the Apache License 2.0; see LICENSE-BRAND.
 */

// Data only. src/output/text.ts and src/output/tokens.ts draw Tenu from it.
// The block comment above starts with "/*!" so esbuild keeps it in
// dist/cli.js right next to this data (legalComments: "inline").

import type { Status } from "../core/types.js";
import type { TenuColorToken, TenuPart } from "../output/tokens-shape.js";

// ---------------------------------------------------------------- ASCII Tenu

export const TENU_ASCII_ANTENNA = "   |";
export const TENU_ASCII_HEAD = "  /--\\";
export const TENU_ASCII_FACES: Readonly<Record<Status, string>> = {
  wrong: " ( .. )",
  warn: " ( -. )",
  pass: " ( ^^ )",
  unchecked: " ( .. )",
};
export const TENU_ASCII_BASE = " (____)";

// ---------------------------------------------------------------- pixel Tenu

// Half-block art from the brand samples. Each text row is two pixel rows
// (top, bottom); one letter per pixel: "." is the terminal background,
// o outline, b body, w belly, k ink.
export type TenuPixelRow = readonly [top: string, bottom: string];

export const TENU_BASE_POSE: readonly TenuPixelRow[] = [
  [".......oo.....", ".....oowboo..."],
  ["....obbbbbbo..", "...obkwbbkwbo."],
  ["..obbkkbbkkbbo", "..obbbkkkkbbbo"],
  ["...obbbbbbbbo.", "...obwwwwwwbo."],
  ["...oobwwwwboo.", "....oooooooo.."],
];

// The questioning face for warn: eyes half closed.
export const TENU_WARN_POSE: readonly TenuPixelRow[] = [
  [".......oo.....", ".....oowboo..."],
  ["....obbbbbbo..", "...obbbbbbbbo."],
  ["..obbkkbbkkbbo", "..obbbkkkkbbbo"],
  ["...obbbbbbbbo.", "...obwwwwwwbo."],
  ["...oobwwwwboo.", "....oooooooo.."],
];

// ---------------------------------------------------------------- colours

// Pixel Tenu colours from the brand CI v1. body, belly and ink use the same
// values on dark and light (hexLight equals hex). outline switches on light
// to ink #161712 (ansi256 233, ansi16 30); it is the only part with a
// different ansi16 on light. These are fills and outlines, not status text.
// `ink` colors the eyes and the belly date tag, as drawn in the brand samples.
export const TENU_COLORS: Readonly<Record<TenuPart, TenuColorToken>> = {
  body: {
    hex: "#5E6B3A",
    hexLight: "#5E6B3A",
    ansi256: 58,
    ansi256Light: 58,
    ansi16: 32,
    ansi16Light: 32,
  },
  belly: {
    hex: "#F3ECDD",
    hexLight: "#F3ECDD",
    ansi256: 255,
    ansi256Light: 255,
    ansi16: 37,
    ansi16Light: 37,
  },
  outline: {
    hex: "#55584A",
    hexLight: "#161712",
    ansi256: 239,
    ansi256Light: 233,
    ansi16: 90,
    ansi16Light: 30,
  },
  ink: {
    hex: "#161712",
    hexLight: "#161712",
    ansi256: 233,
    ansi256Light: 233,
    ansi16: 30,
    ansi16Light: 30,
  },
};
