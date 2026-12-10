// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// A small hand-made synthetic dataset in LongMemEval shape. It is not
// LongMemEval data; every line here was written for these tests.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface RawTurn {
  role: string;
  content: string;
  has_answer?: boolean;
}

export interface RawQuestion {
  question_id: string;
  question_type: string;
  question: string;
  answer: string;
  question_date: string;
  haystack_session_ids: string[];
  haystack_dates: string[];
  haystack_sessions: RawTurn[][];
  answer_session_ids: string[];
}

/** A string that appears only in the fixture's session text. */
export const CANARY = "zqxcanaryjwv";

export function syntheticDataset(): RawQuestion[] {
  return [
    {
      question_id: "q-bike",
      question_type: "single-session-user",
      question: "What color did I paint my bike?",
      answer: "Blue",
      question_date: "2023/05/30 (Tue) 10:00",
      haystack_session_ids: ["noise_weather", "answer_bike", "noise_helmet"],
      haystack_dates: [
        "2023/05/18 (Thu) 09:00",
        "2023/05/20 (Sat) 02:21",
        "2023/05/22 (Mon) 18:30",
      ],
      haystack_sessions: [
        [
          { role: "user", content: "What is the weather like today?" },
          { role: "assistant", content: "Sunny and warm." },
        ],
        [
          {
            role: "user",
            content: `I painted my bike blue last weekend. ${CANARY}`,
            has_answer: true,
          },
          { role: "assistant", content: "Blue is a good color for a bike." },
        ],
        [
          { role: "user", content: "I need a new helmet for riding." },
          { role: "assistant", content: "Look for one with a safety rating." },
        ],
      ],
      answer_session_ids: ["answer_bike"],
    },
    {
      question_id: "q-pet_abs",
      question_type: "single-session-user",
      question: "What is the name of my cat?",
      answer: "You did not mention a cat.",
      question_date: "2023/05/30 (Tue) 10:00",
      haystack_session_ids: ["noise_cooking"],
      haystack_dates: ["2023/05/19 (Fri) 12:00"],
      haystack_sessions: [
        [
          { role: "user", content: "How long should I boil an egg?" },
          { role: "assistant", content: "About nine minutes." },
        ],
      ],
      answer_session_ids: [],
    },
    {
      question_id: "q-tools",
      question_type: "multi-session",
      question: "ฉันใช้pnpmหรือnpm และใช้ editor อะไร",
      answer: "pnpm and vim",
      question_date: "2023/06/02 (Fri) 08:00",
      haystack_session_ids: ["answer_pm", "noise_food", "answer_editor"],
      haystack_dates: [
        "2023/05/25 (Thu) 09:00",
        "2023/05/26 (Fri) 09:00",
        "2023/05/27 (Sat) 09:00",
      ],
      haystack_sessions: [
        [
          { role: "user", content: "ฉันใช้pnpmมากกว่าnpm", has_answer: true },
          { role: "assistant", content: "รับทราบ" },
        ],
        [
          { role: "user", content: "อาหารเย็นวันนี้กินข้าวผัด" },
          { role: "assistant", content: "น่าอร่อย" },
        ],
        [
          { role: "user", content: "My editor is vim.", has_answer: true },
          { role: "assistant", content: "Vim is fast once you learn it." },
        ],
      ],
      answer_session_ids: ["answer_pm", "answer_editor"],
    },
  ];
}

export function datasetBytes(dataset: readonly RawQuestion[] = syntheticDataset()): Buffer {
  return Buffer.from(JSON.stringify(dataset), "utf8");
}

/** A new empty temp directory, resolved through symlinks. */
export function tempDir(prefix: string): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `lomet-eval-${prefix}-`)));
}

/** Writes the dataset to a temp directory outside any repo and returns its path. */
export function writeDataset(dataset: readonly RawQuestion[] = syntheticDataset()): string {
  const datasetPath = path.join(tempDir("data"), "longmemeval_s_cleaned.json");
  fs.writeFileSync(datasetPath, datasetBytes(dataset));
  return datasetPath;
}

/** A stand-in for dist/eval/: a temp directory holding the given files. */
export function fakeBundle(
  files: Readonly<Record<string, string>> = { "lock.js": "// lock\n", "run.js": "// run\n" },
): string {
  const bundleDir = tempDir("bundle");
  for (const [name, content] of Object.entries(files)) {
    const filePath = path.join(bundleDir, ...name.split("/"));
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
  }
  return bundleDir;
}

/** Every file under a directory, as paths relative to it. */
export function listFiles(root: string): string[] {
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
    .sort();
}
