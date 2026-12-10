// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Test data for the Thai set scaffold. NONE OF THIS IS THE THAI SET. The set
// is written by the maintainers and kept outside the repo.
//
// - `exampleSet()` is a 3-item EXAMPLE, marked `"example": true`, so the
//   runner refuses to lock or score it. Its three Thai strings (two memories
//   and the question) are reused from the synthetic retrieval fixture
//   (test/unit/eval/fixture.ts); no Thai question was written for it.
// - `placeholderSet()` makes numbered placeholder items with ASCII text, only
//   to reach the 100-item minimum in command tests.

import * as fs from "node:fs";
import * as path from "node:path";
import type { ThaiQuery, ThaiRetriever } from "../../../../eval/thai/as-question.js";
import { tempDir } from "../fixture.js";

export interface RawMemory {
  id: string;
  text: string;
  date: string;
  source: string;
}

export interface RawItem {
  id: string;
  split: string;
  memories: RawMemory[];
  question: string;
  expected_ids: string[];
  category: string;
  author: string;
}

export interface RawSet {
  format: string;
  version: number;
  example?: boolean;
  note?: string;
  items: RawItem[];
}

/** A string that appears only in the fixtures' memory text. */
export const CANARY = "zqxthaicanaryjwv";

export function exampleSet(): RawSet {
  return {
    format: "lomet-thai-set",
    version: 1,
    example: true,
    note: "EXAMPLE ONLY. Not part of the Thai set. Written for tests; never tune or score on it.",
    items: [
      {
        id: "example-1",
        split: "tune",
        memories: [
          { id: "m-pm", text: "ฉันใช้pnpmมากกว่าnpm", date: "2026-10-01", source: "user_typed" },
          { id: "m-food", text: "อาหารเย็นวันนี้กินข้าวผัด", date: "2026-10-02", source: "user_stated" },
        ],
        question: "ฉันใช้pnpmหรือnpm และใช้ editor อะไร",
        expected_ids: ["m-pm"],
        category: "example-preference",
        author: "example",
      },
      {
        id: "example-2",
        split: "tune",
        memories: [
          {
            id: "m-bike",
            text: `I painted my bike blue. ${CANARY}`,
            date: "2026-10-03",
            source: "user_typed",
          },
          {
            id: "m-helmet",
            text: "I need a new helmet.",
            date: "2026-10-04",
            source: "ai_inferred",
          },
        ],
        question: "What color is my bike?",
        expected_ids: ["m-bike"],
        category: "example-fact",
        author: "example",
      },
      {
        id: "example-3",
        split: "test",
        memories: [
          { id: "m-editor", text: "My editor is vim.", date: "2026-10-05", source: "user_typed" },
          { id: "m-shell", text: "My shell is zsh.", date: "2026-10-05", source: "user_typed" },
        ],
        question: "Which editor and shell do I use?",
        expected_ids: ["m-editor", "m-shell"],
        category: "example-preference",
        author: "example",
      },
    ],
  };
}

function placeholderItem(index: number, split: string): RawItem {
  const number = String(index).padStart(3, "0");
  const memories = Array.from({ length: 6 }, (_, memoryIndex) => ({
    id: `p${number}-m${String(memoryIndex)}`,
    text: `placeholder memory ${number} ${String(memoryIndex)} ${CANARY}`,
    date: "2026-10-01",
    source: "user_typed",
  }));
  return {
    id: `placeholder-${number}`,
    split,
    memories,
    question: `placeholder question ${number}`,
    expected_ids: [`p${number}-m0`],
    category: index % 2 === 0 ? "placeholder-even" : "placeholder-odd",
    author: "test",
  };
}

/** `tune` tune items then `test` test items; not an example, not Thai. */
export function placeholderSet(tune = 50, test = 50): RawSet {
  const items: RawItem[] = [];
  for (let index = 0; index < tune; index++) items.push(placeholderItem(index, "tune"));
  for (let index = tune; index < tune + test; index++) items.push(placeholderItem(index, "test"));
  return { format: "lomet-thai-set", version: 1, items };
}

export function setBytes(set: RawSet): Buffer {
  return Buffer.from(JSON.stringify(set), "utf8");
}

/** Writes the set to a new temp directory outside any repo and returns its path. */
export function writeSet(set: RawSet): string {
  const setPath = path.join(tempDir("thai-set"), "thai-set.json");
  fs.writeFileSync(setPath, setBytes(set));
  return setPath;
}

/**
 * A fake system under test. It never sees the expected ids. Queries whose id
 * is in `hits` get their memories in file order, which puts every expected
 * memory of these fixtures in the top 5. Every other query gets an empty
 * ranking.
 */
export function scriptedRetriever(
  name: string,
  hits: ReadonlySet<string>,
  seen: ThaiQuery[] = [],
): ThaiRetriever {
  return {
    name,
    retrieve(query) {
      seen.push(query);
      const sessionIds = hits.has(query.id) ? query.memories.map((memory) => memory.id) : [];
      return { sessionIds, turnIds: [], contextChars: 0 };
    },
  };
}
