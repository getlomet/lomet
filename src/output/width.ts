// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Visible terminal width: SGR and OSC sequences take no columns, combining
// marks take none, and East Asian wide / fullwidth letters take two.

const ESC = "\u001b";
const CSI = new RegExp(ESC + "\\[[0-9;:?]*[ -/]*[@-~]", "g");
const OSC = new RegExp(ESC + "\\][^\u0007" + ESC + "]*(?:\u0007|" + ESC + "\\\\)", "g");

/** Removes CSI (SGR) and OSC sequences so width is measured on what is shown. */
export function stripSgr(text: string): string {
  return text.replace(CSI, "").replace(OSC, "");
}

function isZeroWidth(code: number): boolean {
  return (
    (code >= 0x300 && code <= 0x36f) ||
    (code >= 0x1ab0 && code <= 0x1aff) ||
    (code >= 0x1dc0 && code <= 0x1dff) ||
    (code >= 0x20d0 && code <= 0x20ff) ||
    (code >= 0xfe00 && code <= 0xfe0f) ||
    (code >= 0xfe20 && code <= 0xfe2f) ||
    (code >= 0xe0100 && code <= 0xe01ef) ||
    code === 0x200b ||
    code === 0x200c ||
    code === 0x200d ||
    code === 0xfeff ||
    (code >= 0x2060 && code <= 0x206f)
  );
}

function isWide(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    code === 0x2329 ||
    code === 0x232a ||
    (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe19) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1b000 && code <= 0x1b16f) ||
    (code >= 0x1f200 && code <= 0x1f64f) ||
    (code >= 0x1f680 && code <= 0x1f6ff) ||
    (code >= 0x1f900 && code <= 0x1f9ff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  );
}

/** Columns a string occupies in a terminal, ignoring SGR and counting wide letters as 2. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const character of stripSgr(text)) {
    const code = character.codePointAt(0);
    if (code === undefined || isZeroWidth(code)) continue;
    width += isWide(code) ? 2 : 1;
  }
  return width;
}

/**
 * The prefix of `word` that fits in `width`: break after the `/` nearest
 * the edge, or at the edge when there is no slash (D14).
 */
function fitWordPrefix(word: string, width: number): string {
  let head = "";
  let headWidth = 0;
  let slashHead = "";
  for (const character of word) {
    const size = displayWidth(character);
    if (headWidth + size > width) break;
    head += character;
    headWidth += size;
    if (character === "/") slashHead = head;
  }
  if (slashHead !== "") return slashHead;
  if (head !== "") return head;
  for (const character of word) return character;
  return "";
}

/** Split a word that is wider than `width` into pieces that each fit. */
function piecesOfWord(word: string, width: number): string[] {
  const pieces: string[] = [];
  let rest = word;
  while (rest !== "" && displayWidth(rest) > width) {
    const head = fitWordPrefix(rest, width);
    if (head === "") break;
    pieces.push(head);
    rest = rest.slice(head.length);
  }
  if (rest !== "") pieces.push(rest);
  return pieces.length === 0 ? [word] : pieces;
}

/**
 * Wraps `text` at spaces so each line's display width is at most `width`.
 * A single word longer than `width` is broken after the `/` nearest the
 * edge, or at the edge if it has no slash (D14).
 */
export function wrapWords(text: string, width: number): string[] {
  if (width < 1 || displayWidth(text) <= width) return [text];
  const lines: string[] = [];
  let current = "";
  let currentWidth = 0;
  const startLine = (word: string, wordWidth: number): void => {
    if (wordWidth <= width) {
      current = word;
      currentWidth = wordWidth;
      return;
    }
    const pieces = piecesOfWord(word, width);
    const last = pieces.pop() ?? word;
    lines.push(...pieces);
    current = last;
    currentWidth = displayWidth(last);
  };
  for (const word of text.split(" ")) {
    const wordWidth = displayWidth(word);
    if (current === "") {
      startLine(word, wordWidth);
      continue;
    }
    if (currentWidth + 1 + wordWidth > width) {
      lines.push(current);
      startLine(word, wordWidth);
    } else {
      current += ` ${word}`;
      currentWidth += 1 + wordWidth;
    }
  }
  if (current !== "") lines.push(current);
  return lines.length === 0 ? [text] : lines;
}
