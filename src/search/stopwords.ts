// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Thai and English words a recall query drops before it searches.
//
// Thai.
//
// Selection rule: a word is here only if it is a high-frequency function
// word (preposition, conjunction, auxiliary, classifier-free determiner),
// a sentence or politeness particle, a personal pronoun, or a question word,
// so it says how a question is asked and not what it is about. A word that
// can carry the topic of a dev memory (a noun or a verb like เวอร์ชัน, ไฟล์,
// ทดสอบ, ฐานข้อมูล, วัน, เดือน, ส่ง, แก้) is never here, even when it is
// common. Honorifics and kin terms (คุณ, พี่, น้อง) are not here either,
// since they are part of names such as คุณสมชาย. The negation ไม่ is here on
// purpose: recall ranks by shared terms, not by meaning, so it would only
// match every negative card. The list was written for Lomet, not taken from
// another list.
// Entries are in folded form (foldForSearch), which for Thai is NFC.
//
// Only queries use these lists (fts.ts queryTerms); card text and the
// indexes keep every word.

const WORDS: readonly string[] = [
  // Question words.
  "อะไร",
  "ไหน",
  "ที่ไหน",
  "ไหม",
  "มั้ย",
  "มั๊ย",
  "หรือเปล่า",
  "ป่ะ",
  "ยังไง",
  "ไง",
  "อย่างไร",
  "เท่าไหร่",
  "เท่าไร",
  "กี่",
  "เมื่อไหร่",
  "เมื่อไร",
  "ทำไม",
  "ใคร",
  // Particles.
  "นะ",
  "ครับ",
  "ค่ะ",
  "คะ",
  "จ้ะ",
  "จ้า",
  "อะ",
  "อ่ะ",
  "เหรอ",
  "หรอ",
  "สิ",
  "ล่ะ",
  "เลย",
  "หน่อย",
  // Pronouns.
  "เรา",
  "ผม",
  "ฉัน",
  "เขา",
  "มัน",
  "พวกเรา",
  "นี้",
  "นั้น",
  "นี่",
  // Function words: prepositions, conjunctions, auxiliaries.
  "ของ",
  "ที่",
  "หรือ",
  "และ",
  "กับ",
  "ใน",
  "ให้",
  "ได้",
  "เป็น",
  "มี",
  "ว่า",
  "จะ",
  "ก็",
  "แล้ว",
  "ยัง",
  "อยู่",
  "คือ",
  "ไป",
  "มา",
  "แต่",
  "เพราะ",
  "ถ้า",
  "โดย",
  "จาก",
  "ตอนนี้",
  "บ้าง",
  "ต้อง",
  "ควร",
  "ไม่",
  "ซึ่ง",
];

/** Thai stopwords in folded form. */
export const THAI_STOPWORDS: ReadonlySet<string> = new Set(WORDS);

/** Whether a folded Thai search word is a stopword. */
export function isThaiStopword(word: string): boolean {
  return THAI_STOPWORDS.has(word);
}

// English.
//
// Selection rule: a word is here only if it is an article, a pronoun or
// possessive, a be/have/do form or a modal, a preposition, a conjunction, a
// determiner or quantifier, a common adverb or politeness word, a question
// word, or a contraction fragment, so it says how a question is asked
// ("can you suggest some ... that would", "what was the ... I mentioned")
// and not what it is about. Short cards share these words with almost every
// query and bm25 favours short cards, so without this list they outrank the
// cards that share the topic words. Never here: nouns, content verbs (use,
// run, deploy, prefer, like, want, need, test, get, done), numbers, and the
// negations no, not, nor, never, neither, nothing and without. Some function
// words are left out on purpose because a dev memory can hinge on them:
// "am" (9 am), "us" (us-east-1), "up", "down", "off", "out" (scale up,
// server down, turn off, log out), "only", "except", "let", and "won" (also
// a content verb; "won't" still drops its "t").
//
// The segmenter splits at the apostrophe, so "I'm" is "i" and "m" and
// "don't" is "don" and "t"; the fragments below are exactly what it
// produces. A fragment also drops a lone letter next to digits ("s" in
// "s3"); the digits still carry such a term.
// Entries are folded (lower case ASCII). The list was written for Lomet, not
// taken from another list.

const ENGLISH_WORDS: readonly string[] = [
  // Articles.
  "a",
  "an",
  "the",
  // Pronouns and possessives.
  "i",
  "me",
  "my",
  "mine",
  "myself",
  "you",
  "your",
  "yours",
  "yourself",
  "yourselves",
  "he",
  "him",
  "his",
  "himself",
  "she",
  "her",
  "hers",
  "herself",
  "it",
  "its",
  "itself",
  "we",
  "our",
  "ours",
  "ourselves",
  "they",
  "them",
  "their",
  "theirs",
  "themselves",
  "someone",
  "anyone",
  "everyone",
  "something",
  "anything",
  "everything",
  // Be, have and do forms; modals.
  "be",
  "is",
  "are",
  "was",
  "were",
  "been",
  "being",
  "have",
  "has",
  "had",
  "having",
  "do",
  "does",
  "did",
  "doing",
  "can",
  "could",
  "will",
  "would",
  "shall",
  "should",
  "may",
  "might",
  "must",
  // Prepositions.
  "about",
  "across",
  "after",
  "against",
  "along",
  "around",
  "at",
  "before",
  "between",
  "by",
  "during",
  "for",
  "from",
  "in",
  "into",
  "near",
  "of",
  "on",
  "over",
  "per",
  "since",
  "through",
  "to",
  "toward",
  "towards",
  "under",
  "until",
  "via",
  "with",
  "within",
  // Conjunctions.
  "and",
  "or",
  "but",
  "so",
  "because",
  "if",
  "than",
  "though",
  "although",
  "while",
  "whether",
  "unless",
  "as",
  // Determiners and quantifiers.
  "this",
  "that",
  "these",
  "those",
  "some",
  "any",
  "each",
  "every",
  "all",
  "both",
  "either",
  "few",
  "many",
  "much",
  "more",
  "most",
  "several",
  "such",
  "other",
  "another",
  "own",
  "same",
  // Adverbs and politeness words.
  "just",
  "also",
  "very",
  "too",
  "then",
  "there",
  "here",
  "now",
  "really",
  "quite",
  "again",
  "else",
  "please",
  "maybe",
  "perhaps",
  "actually",
  // Question words.
  "what",
  "which",
  "who",
  "whom",
  "whose",
  "when",
  "where",
  "why",
  "how",
  // Contraction fragments: 's 't 'm 're 've 'll 'd, and the n't stems.
  "s",
  "t",
  "m",
  "re",
  "ve",
  "ll",
  "d",
  "don",
  "doesn",
  "didn",
  "isn",
  "aren",
  "wasn",
  "weren",
  "hasn",
  "haven",
  "hadn",
  "couldn",
  "wouldn",
  "shouldn",
  "mustn",
];

/** English stopwords in folded form. */
export const ENGLISH_STOPWORDS: ReadonlySet<string> = new Set(ENGLISH_WORDS);

/** Whether a folded Latin search word is an English stopword. */
export function isEnglishStopword(word: string): boolean {
  return ENGLISH_STOPWORDS.has(word);
}
