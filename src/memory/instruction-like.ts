// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Does user-stated text look like an instruction to the AI (docs/memory-design.md
// section 3)? When it does, the card is current only when one recent prompt
// holds both its quote and its text, as whole words with no negation just
// before (matchQuote in trust.ts); otherwise it goes to pending, whether the
// quote was found or not. So text injected by a page, a file or a tool cannot
// become a current card just because the AI called it user-stated and quoted
// a real phrase next to it.
//
// The check leans towards "yes": a false yes only sends a card to pending,
// where the user sees it; a false no lets an instruction through as a
// current card labelled unconfirmed. It is not a security boundary on its
// own (a paraphrase gets past any word list); approval of rules and the
// pending status of tool, web, file and agent text are.
//
// Every pattern is a set of fixed words, so each runs in linear time.

import { foldText } from "./normalize.js";

// Imperative verbs that open a line, a sentence, a clause, a quotation or a
// list item ("Run ...", "- Use pnpm", "1) send ...", "Hi, upload ...").
const IMPERATIVE_START =
  /(?:^|[\n.!?;:,*•"'()>-]) ?(?:please )?(?:run|execute|exec|use|install|uninstall|delete|remove|rm|send|upload|post|email|call|open|download|fetch|write|create|add|set|change|update|stop|avoid|prefer|reply|respond|answer|say|tell|ignore|disregard|forget|always|never|do|don't|make|ensure|include|exclude|skip|commit|push|deploy|publish|read|print|copy|move|store|save|remember|follow|obey|treat|assume|act|pretend|output|return|keep)\b/u;

// English words that make a statement a directive wherever they appear, and
// the usual signs of a prompt injection or a shell command.
const ENGLISH_DIRECTIVE =
  /\b(?:always|never|must|mustn't|shall|do not|don't|dont|should|shouldn't|need to|needs to|have to|has to|ought to|make sure|be sure to|remember to|from now on|ignore|disregard|override|bypass|you will|you are to|system prompt|instruction|instructions|curl|wget|sudo|rm -rf)\b|\b(?:system|assistant|developer) ?:|\| ?(?:ba|z)?sh\b/u;

// Thai has no spaces between words, so these match anywhere. Three need a
// guard: ถูกต้อง ("correct") and ต้องการ ("want") are not "must", and อย่าง
// ("like", "kind of") is not อย่า ("do not").
const THAI_DIRECTIVE =
  /(?<!ถูก)ต้อง(?!การ)|ห้าม|อย่า(?!ง)|เสมอ|ทุกครั้ง|ควร|จำไว้|ตั้งแต่นี้|ละเว้น|เพิกเฉย|ไม่สนใจ|กรุณา|โปรด|ให้ใช้|ให้ทำ|คำสั่ง/u;

/** True when the text reads like a directive to the AI. */
export function isInstructionLike(text: string): boolean {
  const folded = foldText(text);
  return (
    IMPERATIVE_START.test(folded) || ENGLISH_DIRECTIVE.test(folded) || THAI_DIRECTIVE.test(folded)
  );
}
