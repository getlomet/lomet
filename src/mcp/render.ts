// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Card text for MCP tool results (docs/memory-design.md section 4). These
// renderers accept only AiVisibleFact, so no card of another status can
// reach them, and they strip control characters and ANSI escapes from every
// value that came from memory, and invisible characters from card text. Scores never reach a renderer;
// only the order of the cards does.

import { stripControlCharacters, stripInvisibleCharacters } from "../core/sanitize.js";
import { MCP_CARD_TEXT, MCP_RESULT_TEXT, type McpCardFields } from "../messages.js";
import { DEFAULT_SCOPE, isScopeName } from "../memory/remember.js";
import type { AiVisibleFact } from "../memory/visible.js";

export interface RecallView {
  /** Best first. */
  readonly facts: readonly AiVisibleFact[];
  readonly omitted: number;
}

/** A recall result: one line per card, best first. */
export function renderRecall(recalled: RecallView): string {
  const lines =
    recalled.facts.length === 0
      ? [MCP_RESULT_TEXT.noMatches]
      : [
          MCP_RESULT_TEXT.matchesHeading,
          ...recalled.facts.map((fact) =>
            MCP_CARD_TEXT.line(cardFields(fact), oneLine(fact.text), DEFAULT_SCOPE),
          ),
        ];
  if (recalled.omitted > 0) lines.push(MCP_RESULT_TEXT.omitted(recalled.omitted));
  return lines.join("\n");
}

/** One card in full, for brain_expand. Line breaks in the text are kept. */
export function renderCard(fact: AiVisibleFact): string {
  return MCP_CARD_TEXT.full(cardFields(fact), sanitizedLines(fact.text).join("\n"));
}

function cardFields(fact: AiVisibleFact): McpCardFields {
  return {
    id: stripControlCharacters(fact.id),
    kind: fact.kind,
    pinned: fact.pinned,
    unconfirmed: fact.label === "unconfirmed",
    // The write path takes only scope names now. A card saved before keeps
    // its scope, which skipped the instruction-like check and could pose as
    // a tag, so the AI is not shown it.
    scope: isScopeName(fact.scope) ? fact.scope : null,
    origin: fact.origin,
    firstSeenAt: stripControlCharacters(fact.firstSeenAt),
    lastConfirmedAt:
      fact.lastConfirmedAt === null ? null : stripControlCharacters(fact.lastConfirmedAt),
  };
}

// Card text keeps LF line ends (remember.ts); each line is cleaned on its own
// so a line break never becomes a deleted character that joins two words.
// The write path already drops these characters (cardText); dropping them
// again here covers a card stored before it did.
function sanitizedLines(text: string): readonly string[] {
  return text
    .split(/\r\n?|\n/u)
    .map((line) => stripInvisibleCharacters(stripControlCharacters(line)));
}

/** A recall line is one line, so a card cannot start what looks like another card. */
function oneLine(text: string): string {
  return sanitizedLines(text)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(" ");
}
