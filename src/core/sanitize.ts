// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Repo-derived text must not reach a terminal with control characters in it
// (docs/architecture.md section 13). A hand-written scanner, linear in the input.

const ESC = 0x1b;
const BEL = 0x07;
const TAB = 0x09;
const SPACE = 0x20;
const DEL = 0x7f;
const C1_START = 0x80;
const C1_END = 0x9f;
const CSI_C1 = 0x9b;
const OSC_C1 = 0x9d;

function isControl(code: number): boolean {
  return code < SPACE || code === DEL || (code >= C1_START && code <= C1_END);
}

/** True when the text holds any C0, DEL or C1 control character. */
export function hasControlCharacters(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    if (isControl(text.charCodeAt(index))) return true;
  }
  return false;
}

/**
 * Removes ANSI escape sequences (CSI, OSC, two-character escapes) and every
 * other control character. Tabs become spaces so words stay apart.
 */
export function stripControlCharacters(text: string): string {
  if (!hasControlCharacters(text)) return text;
  let output = "";
  let index = 0;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === ESC || code === CSI_C1 || code === OSC_C1) {
      index = skipEscape(text, index);
    } else if (code === TAB) {
      output += " ";
      index++;
    } else if (isControl(code)) {
      index++;
    } else {
      output += text[index] ?? "";
      index++;
    }
  }
  return output;
}

// Default_Ignorable_Code_Point does not hold every format character (U+0600,
// U+06DD and U+FFF9 to U+FFFB are \p{Cf} only), so both sets go.
const INVISIBLE_CHARACTER = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const PICTOGRAPHIC = /^\p{Extended_Pictographic}$/u;
const EMOJI = /^\p{Emoji}$/u;
const KEYCAP = String.fromCodePoint(0x20e3);
const TEXT_PRESENTATION = "\uFE0E";
const EMOJI_PRESENTATION = "\uFE0F";

/**
 * Removes characters that draw nothing: format characters (\p{Cf}) and
 * default-ignorable code points. That is zero-width spaces and joiners, bidi
 * controls such as U+202E, tag characters (U+E0000 to U+E007F), soft hyphens,
 * all 256 variation selectors, U+034F, the Hangul fillers and the Mongolian
 * variation selectors. Text hidden in them reaches an AI unseen by the user.
 * One U+FE0E or U+FE0F stays when it directly follows a pictographic emoji in
 * the result, or a keycap base (a digit, # or *) with U+20E3 right after it,
 * so emoji keep their presentation; one bit per visible emoji carries no
 * payload. Digits are \p{Emoji} too, so without the keycap test every digit
 * of a long number could carry a bit. Emoji joined by U+200D fall apart into
 * their parts; Thai needs none of these characters. Linear: one
 * pass over the code points. Memory text only: repo text keeps them.
 */
export function stripInvisibleCharacters(text: string): string {
  if (!INVISIBLE_CHARACTER.test(text)) return text;
  const chars = Array.from(text);
  let output = "";
  let previous = "";
  for (let index = 0; index < chars.length; index++) {
    const char = chars[index] ?? "";
    if (char === TEXT_PRESENTATION || char === EMOJI_PRESENTATION) {
      const keycap = EMOJI.test(previous) && chars[index + 1] === KEYCAP;
      if (PICTOGRAPHIC.test(previous) || keycap) output += char;
      previous = "";
    } else if (!INVISIBLE_CHARACTER.test(char)) {
      output += char;
      previous = char;
    }
  }
  return output;
}

/**
 * Control characters, ANSI escapes and invisible characters written out as
 * `\u{XXXX}`, one code point each, so they can neither move the terminal
 * nor hide in the line. For text that names something, such as a path:
 * stripping them would name a file that does not exist. Linear: one pass
 * over the code points.
 */
export function escapeHiddenCharacters(text: string): string {
  if (!hasControlCharacters(text) && !INVISIBLE_CHARACTER.test(text)) return text;
  let output = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    output +=
      isControl(code) || INVISIBLE_CHARACTER.test(char)
        ? `\\u{${code.toString(16).toUpperCase().padStart(4, "0")}}`
        : char;
  }
  return output;
}

// Returns the index just past the escape sequence that starts at `start`.
function skipEscape(text: string, start: number): number {
  const code = text.charCodeAt(start);
  let kind: "csi" | "osc" | "short";
  let index: number;
  if (code === CSI_C1) {
    kind = "csi";
    index = start + 1;
  } else if (code === OSC_C1) {
    kind = "osc";
    index = start + 1;
  } else {
    const next = text.charCodeAt(start + 1);
    if (next === 0x5b) kind = "csi";
    else if (next === 0x5d) kind = "osc";
    else kind = "short";
    index = start + 2;
  }
  if (kind === "short") return Math.min(index, text.length);
  if (kind === "csi") {
    // Parameter and intermediate bytes, then one final byte in 0x40..0x7e.
    while (index < text.length) {
      const byte = text.charCodeAt(index);
      index++;
      if (byte >= 0x40 && byte <= 0x7e) break;
    }
    return index;
  }
  // OSC ends at BEL or at ST (ESC \).
  while (index < text.length) {
    const byte = text.charCodeAt(index);
    if (byte === BEL) return index + 1;
    if (byte === ESC && text.charCodeAt(index + 1) === 0x5c) return index + 2;
    index++;
  }
  return index;
}
