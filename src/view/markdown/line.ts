// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// One card is one list item: `- <text> ^f-<id>`. The text is escaped so that
// markdown cannot change what it shows (no links, no HTML) and so that the
// block id and the label marker at the end are never ambiguous: every `^`
// and `*` in card text is escaped, and those two only appear unescaped in
// the parts Lomet adds. Hand-written scanners keep everything linear.

import { MARKDOWN_VIEW_UNCONFIRMED } from "../../messages.js";
import { stripControlCharacters, stripInvisibleCharacters } from "../../core/sanitize.js";

const ESCAPED = new Set(["\\", "<", ">", "[", "]", "^", "*"]);

/** The block id stem; Obsidian refuses underscores in block ids. */
export const BLOCK_ID_PREFIX = "f-";
export const BLOCK_ID_LENGTHS = [12, 16, 26] as const;

const BLOCK_ID_AT_END = /\s\^(f-[0-9a-z]{12,26})$/;
const ITEM_START = /^[-*+] /;
const UNCONFIRMED_SUFFIX = ` *(${MARKDOWN_VIEW_UNCONFIRMED})*`;

/**
 * Card or user text as one plain line: line breaks become spaces, control
 * characters, ANSI escapes and invisible characters (stripInvisibleCharacters:
 * \p{Cf}, default-ignorable code points) go, and the ends
 * are trimmed. Both ways: a card stored before the write path removed
 * invisible characters is shown without hidden text, and an edit read back
 * from a page cannot carry hidden text into a markdown_edit card.
 */
export function displayText(text: string): string {
  let flat = "";
  for (let index = 0; index < text.length; index++) {
    const char = text.charAt(index);
    // CRLF is one line break.
    if (char === "\r" && text.charAt(index + 1) === "\n") continue;
    flat += char === "\n" || char === "\r" || char === "\u2028" || char === "\u2029" ? " " : char;
  }
  return stripInvisibleCharacters(stripControlCharacters(flat)).trim();
}

export function escapeText(text: string): string {
  let escaped = "";
  for (const char of text) escaped += ESCAPED.has(char) ? `\\${char}` : char;
  return escaped;
}

export function unescapeText(text: string): string {
  let plain = "";
  let index = 0;
  while (index < text.length) {
    const char = text.charAt(index);
    const next = text.charAt(index + 1);
    if (char === "\\" && ESCAPED.has(next)) {
      plain += next;
      index += 2;
    } else {
      plain += char;
      index++;
    }
  }
  return plain;
}

/** The block id for a card id, using the last `length` characters (lowercase). */
export function blockIdFor(cardId: string, length: number): string {
  return BLOCK_ID_PREFIX + cardId.slice(-length).toLowerCase();
}

export function cardLine(text: string, blockId: string, unconfirmed: boolean): string {
  const marker = unconfirmed ? UNCONFIRMED_SUFFIX : "";
  return `- ${escapeText(displayText(text))}${marker} ^${blockId}`;
}

export type ParsedLine =
  | {
      readonly kind: "card";
      readonly blockId: string;
      /** Unescaped and in display form. */
      readonly text: string;
    }
  | { readonly kind: "item"; readonly text: string }
  | { readonly kind: "heading"; readonly text: string }
  | { readonly kind: "other" };

/** Reads one line of a page back. Lines of any length stay linear. */
export function parseLine(line: string): ParsedLine {
  const trimmed = line.trimEnd();
  if (trimmed.startsWith("## ")) return { kind: "heading", text: trimmed.slice(3).trim() };
  if (!ITEM_START.test(trimmed)) return { kind: "other" };
  let body = trimmed.slice(2);
  const block = BLOCK_ID_AT_END.exec(body);
  if (block === null) return { kind: "item", text: displayText(unescapeText(body)) };
  const blockId = block[1] ?? "";
  body = body.slice(0, block.index);
  if (body.endsWith(UNCONFIRMED_SUFFIX)) body = body.slice(0, -UNCONFIRMED_SUFFIX.length);
  return { kind: "card", blockId, text: displayText(unescapeText(body)) };
}
