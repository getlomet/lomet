// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// SGR sequences built from token colors (docs/architecture.md section 10). The only
// module that writes escape sequences. With color off, `paint` returns plain
// text; in bold-only mode (a TTY with color disabled) it keeps bold and drops
// every color.

import type { ColorDepth, ColorMode } from "./env.js";
import type { ColorValue } from "./tokens.js";

const CSI = "\u001b[";
export const RESET = `${CSI}0m`;
const BOLD = `${CSI}1m`;

function hexChannels(hex: string): string {
  const red = Number.parseInt(hex.slice(1, 3), 16);
  const green = Number.parseInt(hex.slice(3, 5), 16);
  const blue = Number.parseInt(hex.slice(5, 7), 16);
  return `${String(red)};${String(green)};${String(blue)}`;
}

/** Foreground SGR for the depth: 38;2 truecolor, 38;5 for 256, else the 16-color code. */
export function foreground(color: ColorValue, depth: ColorDepth): string {
  if (depth === "truecolor") return `${CSI}38;2;${hexChannels(color.hex)}m`;
  if (depth === 256) return `${CSI}38;5;${String(color.ansi256)}m`;
  return `${CSI}${String(color.ansi16)}m`;
}

/** Background SGR; the 16-color background code is the foreground code plus 10. */
export function background(color: ColorValue, depth: ColorDepth): string {
  if (depth === "truecolor") return `${CSI}48;2;${hexChannels(color.hex)}m`;
  if (depth === 256) return `${CSI}48;5;${String(color.ansi256)}m`;
  return `${CSI}${String(color.ansi16 + 10)}m`;
}

export interface Style {
  readonly color?: ColorValue;
  readonly background?: ColorValue;
  readonly bold?: boolean;
}

/** `text` wrapped in the style and a reset; unchanged when color is off or the style is empty. */
export function paint(text: string, style: Style, mode: ColorMode): string {
  if (mode.kind === "off") return text;
  if (mode.kind === "bold") return style.bold === true ? `${BOLD}${text}${RESET}` : text;
  let prefix = style.bold === true ? BOLD : "";
  if (style.color !== undefined) prefix += foreground(style.color, mode.depth);
  if (style.background !== undefined) prefix += background(style.background, mode.depth);
  return prefix === "" ? text : `${prefix}${text}${RESET}`;
}
