// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The trust gate (docs/memory-design.md section 3, A8). Every new card,
// corrections included, gets its status, label and trust here. Pure: the
// caller reads the recent prompts and asks matchQuote what they hold, and
// finds out whether the text looks like an instruction.

import { stripInvisibleCharacters } from "../core/sanitize.js";
import type { SearchSegmenter } from "../search/segment.js";
import { comparableText } from "./normalize.js";
import { foldPrompt, promptHoldsTextAsWords } from "./quote-span.js";
import type { Fact, FactKind, FactLabel, Origin } from "./types.js";

export const TRUST_USER = 0.95;
export const TRUST_USER_UNVERIFIED = 0.6;
const TRUST_AI_INFERRED = 0.4;
const TRUST_EXTERNAL = 0.2;

/** Confidence of a card the user typed, confirmed or approved. */
export const CONFIDENCE_APPROVED = TRUST_USER;

/**
 * A quote shorter than this, once folded, is never counted as verified:
 * "ok" or "yes please" appears in many prompts and proves nothing about the
 * card. Card text shorter than this never ties to a prompt, for the same
 * reason.
 */
export const QUOTE_MIN_LENGTH = 8;

/** What the gate needs to know about the card a correction replaces. */
export interface CorrectedCard {
  readonly kind: FactKind;
  readonly approved: boolean;
}

/**
 * What the recent prompts (the last 24 hours) hold of a user_stated card
 * (section 3). A quote only proves the user typed the quote; the card text
 * rests on the user's word only when the same prompt holds it too.
 */
export type QuoteMatch =
  /** No quote, a quote too short to count, or no recent prompt holds it. */
  | "none"
  /** A recent prompt holds the quote, but none that holds it holds the card text. */
  | "quote-only"
  /** One recent prompt holds both the quote and the card text, as whole words, not negated. */
  | "quote-and-text";

export interface TrustInput {
  readonly origin: Origin;
  readonly kind: FactKind;
  readonly quoteMatch: QuoteMatch;
  readonly instructionLike: boolean;
  /** Set when the new card corrects another (brain_correct or dedupe). */
  readonly corrects: CorrectedCard | null;
  /**
   * A lesson proposed for Me (brain_propose_lesson, memory-design section
   * 10). Only a person approves a lesson, in `lomet review`, so it is
   * pending whatever its origin, kind or quote.
   */
  readonly lesson?: boolean;
  /**
   * A `user_typed` card `lomet remember` saved with no person at the
   * keyboard (a pipe, a script, an AI's shell; added-by-ai.ts). Lomet cannot
   * tell the user typed it, so it is held like a `user_stated` card whose
   * quote no prompt holds: unconfirmed, and never the user's own word.
   */
  readonly withoutKeyboard?: boolean;
}

export interface TrustDecision {
  readonly status: "current" | "pending";
  readonly label: FactLabel | null;
  readonly trust: number;
}

export function decideTrust(input: TrustInput): TrustDecision {
  const byOrigin = originDecision(input);
  if (input.lesson === true) return pending(byOrigin.trust);
  // A rule is pending until the user approves it once, whatever its origin;
  // that includes a correction of a rule and a correction into a rule.
  if (input.kind === "rule" || input.corrects?.kind === "rule") {
    return pending(byOrigin.trust);
  }
  // An approved card is replaced at once only on the user's own word: typed
  // in the CLI, or a recent prompt that holds both the quote and the new
  // text. Anything else waits for `lomet approve`, so an AI cannot swap
  // approved text for its own by quoting a real phrase next to it. A quote
  // the text is not tied to proves nothing about the text, so a user_stated
  // correction held here gets the unverified trust.
  if (input.corrects?.approved === true && !isUsersOwnWord(input)) {
    return pending(input.origin === "user_stated" ? TRUST_USER_UNVERIFIED : byOrigin.trust);
  }
  return byOrigin;
}

function originDecision(input: TrustInput): TrustDecision {
  switch (input.origin) {
    case "user_typed":
      if (input.withoutKeyboard === true) {
        return input.instructionLike
          ? pending(TRUST_USER_UNVERIFIED)
          : { status: "current", label: "unconfirmed", trust: TRUST_USER_UNVERIFIED };
      }
      return { status: "current", label: null, trust: TRUST_USER };
    case "user_stated":
      // Instruction-like text counts as the user's word only when the user
      // typed it in the prompt the quote came from; otherwise an AI steered
      // by injected text could quote a real phrase and attach any order.
      if (input.instructionLike) {
        return input.quoteMatch === "quote-and-text"
          ? { status: "current", label: null, trust: TRUST_USER }
          : pending(TRUST_USER_UNVERIFIED);
      }
      if (input.quoteMatch !== "none") return { status: "current", label: null, trust: TRUST_USER };
      return { status: "current", label: "unconfirmed", trust: TRUST_USER_UNVERIFIED };
    case "ai_inferred":
      return pending(TRUST_AI_INFERRED);
    case "markdown_edit":
      return pending(TRUST_USER_UNVERIFIED);
    case "tool":
    case "web":
    case "file":
    case "agent":
      return pending(TRUST_EXTERNAL);
  }
}

function isUsersOwnWord(input: TrustInput): boolean {
  return (
    (input.origin === "user_typed" && input.withoutKeyboard !== true) ||
    (input.origin === "user_stated" && input.quoteMatch === "quote-and-text")
  );
}

function pending(trust: number): TrustDecision {
  return { status: "pending", label: null, trust };
}

/**
 * A card the user has vouched for: confirmed or approved (confidence 0.95),
 * pinned, or a current rule (every rule was approved once to be current).
 * The definition is section 3's and is meant for current cards, the only
 * ones a correction can target; a pending rule the user typed has
 * confidence 0.95 and would count, which is why callers pass current cards.
 */
export function isApproved(fact: Pick<Fact, "confidence" | "pinned" | "kind" | "status">): boolean {
  return (
    fact.confidence >= CONFIDENCE_APPROVED ||
    fact.pinned ||
    (fact.kind === "rule" && fact.status === "current")
  );
}

/**
 * True when the quote, folded, appears in the prompt, folded. Quotes shorter
 * than QUOTE_MIN_LENGTH never match. The permanent delete uses the same
 * comparison to count the recent prompts that hold a card's text (section 8.1).
 */
export function quoteMatchesPrompt(quote: string, promptText: string): boolean {
  const foldedQuote = comparableText(quote);
  if (foldedQuote.length < QUOTE_MIN_LENGTH) return false;
  return comparableText(promptText).includes(foldedQuote);
}

/**
 * What the given prompts hold of a quote and the card text, folded as in
 * quoteMatchesPrompt. The text counts only when a prompt that holds the
 * quote holds it too: the quote in one prompt and the text in another is
 * "quote-only". In that prompt the text must sit as whole words, not negated
 * in its sentence and not in a question (src/memory/quote-span.ts), and fold to at least
 * QUOTE_MIN_LENGTH characters. Text that holds an invisible character
 * (stripInvisibleCharacters would change it) never ties: the caller passes
 * the text it stores (cardText), which has none, so hidden text cannot ride
 * on a match. Every failure of the text gives
 * "quote-only", never an error. The caller passes the prompts of the last
 * 24 hours. No pattern is built from input.
 */
export function matchQuote(
  quote: string,
  cardText: string,
  promptTexts: readonly string[],
  segmenter: SearchSegmenter,
): QuoteMatch {
  const foldedQuote = comparableText(quote);
  if (foldedQuote.length < QUOTE_MIN_LENGTH) return "none";
  const foldedText = comparableText(cardText);
  const textCanTie =
    stripInvisibleCharacters(cardText) === cardText && foldedText.length >= QUOTE_MIN_LENGTH;
  let match: QuoteMatch = "none";
  for (const promptText of promptTexts) {
    // comparableText of the prompt, with where its line breaks were.
    const foldedPrompt = foldPrompt(promptText);
    if (!foldedPrompt.text.includes(foldedQuote)) continue;
    if (textCanTie && promptHoldsTextAsWords(foldedPrompt, foldedText, segmenter)) {
      return "quote-and-text";
    }
    match = "quote-only";
  }
  return match;
}
