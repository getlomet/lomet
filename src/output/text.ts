// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Human output (docs/architecture.md section 10, D10, D11, D14, D15). Results grouped
// under a file header, a marker column, passes folded into one count line,
// then the summary and, in interactive mode only, Tenu to the left. Output
// that is not empty starts with the experimental line, above Tenu (D20).
// Result lines are never truncated; they wrap only in an interactive run
// whose terminal is too narrow for them even without Tenu (D14).

import {
  TENU_ASCII_ANTENNA,
  TENU_ASCII_BASE,
  TENU_ASCII_FACES,
  TENU_ASCII_HEAD,
  TENU_BASE_POSE,
  TENU_WARN_POSE,
} from "../brand/tenu.js";
import { stripControlCharacters } from "../core/sanitize.js";
import type { Report, Status, Summary } from "../core/types.js";
import {
  experimentalLine,
  passFoldLine,
  resultMessages,
  summaryLine,
  truncatedLine,
} from "../messages.js";
import { paint } from "./ansi.js";
import type { ColorMode, OutputSettings } from "./env.js";
import { displayWidth, wrapWords } from "./width.js";
import {
  BLANK_LINE_BEFORE_SUMMARY,
  MARKER_COLUMN_WIDTH,
  mascotColor,
  statusColor,
  statusSymbol,
  type MascotPart,
  type Theme,
} from "./tokens.js";

/** The subset of OutputSettings the text renderer reads. */
export type TextSettings = Pick<
  OutputSettings,
  "color" | "unicode" | "theme" | "interactive" | "summary" | "verbose" | "quiet"
> & { readonly columns?: number };

function codePointLength(text: string): number {
  return Array.from(text).length;
}

function padRight(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - codePointLength(text)));
}

function marker(status: Status, settings: TextSettings): string {
  const symbol = padRight(statusSymbol(status, settings.unicode), MARKER_COLUMN_WIDTH);
  return paint(symbol, { bold: true, color: statusColor(status, settings.theme) }, settings.color);
}

function markedLine(status: Status, text: string, settings: TextSettings): string {
  return `${marker(status, settings)}${text}`;
}

/** The status Tenu shows: the worst one in the run. */
export function mascotStatus(summary: Summary): Status {
  if (summary.wrong > 0) return "wrong";
  if (summary.warn > 0) return "warn";
  if (summary.pass > 0 && summary.unchecked === 0) return "pass";
  return "unchecked";
}

// ---------------------------------------------------------------- ASCII Tenu

// The art itself is brand, not Apache-2.0: it lives in src/brand/tenu.ts.
const ASCII_WIDTH = 10;
const ASCII_TIP_INDENT = "   ";

function asciiMascot(status: Status, settings: TextSettings): string[] {
  const tip = statusSymbol(status, settings.unicode);
  const paintedTip = paint(
    tip,
    { bold: true, color: statusColor(status, settings.theme) },
    settings.color,
  );
  const tipPadding = " ".repeat(ASCII_WIDTH - ASCII_TIP_INDENT.length - codePointLength(tip));
  return [
    `${ASCII_TIP_INDENT}${paintedTip}${tipPadding}`,
    padRight(TENU_ASCII_ANTENNA, ASCII_WIDTH),
    padRight(TENU_ASCII_HEAD, ASCII_WIDTH),
    padRight(TENU_ASCII_FACES[status], ASCII_WIDTH),
    padRight(TENU_ASCII_BASE, ASCII_WIDTH),
  ];
}

// ---------------------------------------------------------------- pixel Tenu

// One letter per pixel in the brand poses: "." is the terminal background,
// o outline, b body, w belly, k ink.
type Pixel = "." | "o" | "b" | "w" | "k";

const PIXEL_PARTS: Readonly<Record<Exclude<Pixel, ".">, MascotPart>> = {
  o: "outline",
  b: "body",
  w: "belly",
  k: "ink",
};

const PIXEL_WIDTH = 18;
const PIXEL_TIP_INDENT = "       ";

function isPixel(letter: string): letter is Pixel {
  return letter === "." || letter === "o" || letter === "b" || letter === "w" || letter === "k";
}

function pixelAt(row: string, index: number): Pixel {
  const letter = row[index] ?? ".";
  return isPixel(letter) ? letter : ".";
}

function pixelCell(top: Pixel, bottom: Pixel, theme: Theme, mode: ColorMode): string {
  const colorOf = (pixel: Exclude<Pixel, ".">) => mascotColor(PIXEL_PARTS[pixel], theme);
  if (top === ".") return bottom === "." ? " " : paint("▄", { color: colorOf(bottom) }, mode);
  if (bottom === ".") return paint("▀", { color: colorOf(top) }, mode);
  return paint("▀", { color: colorOf(top), background: colorOf(bottom) }, mode);
}

function pixelMascot(status: Status, settings: TextSettings): string[] {
  const pose = status === "warn" ? TENU_WARN_POSE : TENU_BASE_POSE;
  const tip = statusSymbol(status, true);
  const rest = (used: number): string => " ".repeat(Math.max(0, PIXEL_WIDTH - used));
  const indentWidth = PIXEL_TIP_INDENT.length;
  const rows = [
    `${PIXEL_TIP_INDENT}${paint(tip, { bold: true, color: statusColor(status, settings.theme) }, settings.color)}${rest(indentWidth + codePointLength(tip))}`,
    `${PIXEL_TIP_INDENT}${paint("│", { color: statusColor("unchecked", settings.theme) }, settings.color)}${rest(indentWidth + 1)}`,
  ];
  for (const [top, bottom] of pose) {
    let row = "";
    for (let index = 0; index < top.length; index++)
      row += pixelCell(pixelAt(top, index), pixelAt(bottom, index), settings.theme, settings.color);
    rows.push(row + rest(top.length));
  }
  return rows;
}

/** Tenu's rows, each padded to the same width, for the run's worst status. */
export function mascotRows(
  status: Status,
  settings: TextSettings,
): { rows: string[]; width: number } {
  const pixel = settings.color.kind === "on" && settings.unicode;
  return pixel
    ? { rows: pixelMascot(status, settings), width: PIXEL_WIDTH }
    : { rows: asciiMascot(status, settings), width: ASCII_WIDTH };
}

// The text column starts one row below the antenna tip, as in the brand samples.
function besideMascot(
  textLines: readonly string[],
  status: Status,
  settings: TextSettings,
): string[] {
  const { rows, width } = mascotRows(status, settings);
  const height = Math.max(rows.length, textLines.length + 1);
  const output: string[] = [];
  for (let index = 0; index < height; index++) {
    const art = rows[index] ?? " ".repeat(width);
    output.push(art + (index === 0 ? "" : (textLines[index - 1] ?? "")));
  }
  return output;
}

type LayoutLine =
  | { readonly kind: "header"; readonly text: string }
  | { readonly kind: "result"; readonly status: Status; readonly text: string }
  | { readonly kind: "blank" }
  | { readonly kind: "prose"; readonly text: string };

function layoutItems(report: Report, settings: TextSettings): LayoutLine[] {
  const items: LayoutLine[] = [];
  let currentFile: string | undefined;
  for (const { result, message } of resultMessages(report.results)) {
    if (result.status === "pass" && !settings.verbose) continue;
    if (result.location.file !== currentFile) {
      currentFile = result.location.file;
      items.push({ kind: "header", text: stripControlCharacters(currentFile) });
    }
    items.push({ kind: "result", status: result.status, text: message });
  }
  if (report.truncated) items.push({ kind: "result", status: "unchecked", text: truncatedLine() });
  const { pass, facts } = report.summary;
  if (!settings.verbose && pass > 0)
    items.push({ kind: "result", status: "pass", text: passFoldLine(pass, pass === facts) });
  if (settings.summary) {
    if (BLANK_LINE_BEFORE_SUMMARY && items.length > 0) items.push({ kind: "blank" });
    items.push({ kind: "prose", text: summaryLine(report.summary) });
  }
  return items;
}

function paintItem(item: LayoutLine, settings: TextSettings): string {
  switch (item.kind) {
    case "header":
      return paint(item.text, { bold: true }, settings.color);
    case "result":
      return markedLine(item.status, item.text, settings);
    case "blank":
      return "";
    case "prose":
      return item.text;
  }
}

function wrapItem(item: LayoutLine, columns: number, settings: TextSettings): string[] {
  if (item.kind === "blank") return [""];
  if (item.kind === "result") {
    const chunks = wrapWords(item.text, Math.max(1, columns - MARKER_COLUMN_WIDTH));
    const pad = " ".repeat(MARKER_COLUMN_WIDTH);
    return chunks.map((chunk, index) =>
      index === 0 ? markedLine(item.status, chunk, settings) : `${pad}${chunk}`,
    );
  }
  const chunks = wrapWords(item.text, Math.max(1, columns));
  if (item.kind === "header")
    return chunks.map((chunk) => paint(chunk, { bold: true }, settings.color));
  return chunks;
}

// D20: the notice sits above everything, Tenu included, so its width never
// decides whether Tenu fits. Only an interactive run with known columns wraps
// it. `--quiet` promises per-line results only, so it has no notice, and an
// empty run stays empty.
function experimentalLines(settings: TextSettings): string[] {
  if (settings.quiet) return [];
  const notice = experimentalLine();
  if (!settings.interactive || settings.columns === undefined) return [notice];
  return wrapWords(notice, Math.max(1, settings.columns));
}

function layoutOutput(report: Report, settings: TextSettings): string[] {
  const body = bodyOutput(report, settings);
  return body.length === 0 ? [] : [...experimentalLines(settings), ...body];
}

function bodyOutput(report: Report, settings: TextSettings): string[] {
  const items = layoutItems(report, settings);
  const painted = items.map((item) => paintItem(item, settings));
  if (!settings.interactive) return painted;
  const status = mascotStatus(report.summary);
  const columns = settings.columns;
  if (columns === undefined) return besideMascot(painted, status, settings);
  const { width } = mascotRows(status, settings);
  const longest = painted.reduce((max, line) => Math.max(max, displayWidth(line)), 0);
  if (longest + width <= columns) return besideMascot(painted, status, settings);
  return items.flatMap((item) => wrapItem(item, columns, settings));
}

/** The whole stdout text for `--format text`, ending in a newline unless empty. */
export function renderText(report: Report, settings: TextSettings): string {
  const output = layoutOutput(report, settings);
  return output.length === 0 ? "" : `${output.join("\n")}\n`;
}
