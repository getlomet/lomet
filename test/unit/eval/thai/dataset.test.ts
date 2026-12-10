// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Thai dataset format, pin, scoring and runner. Every fixture here is a
// tiny SYNTHETIC set made up for these tests. NONE OF IT IS THE THAI SET,
// which is written by the maintainers and kept outside the repo.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildDataset,
  CATEGORIES,
  datasetSha256Of,
  loadThaiDataset,
  parseIsoWithOffset,
  type InputFile,
  type ThaiDataset,
  type ThaiQuestion,
} from "../../../../eval/thai/dataset.js";
import {
  runThaiSetCommand,
  type ThaiSetEnvironment,
} from "../../../../eval/thai/dataset-command.js";
import {
  checkDataset,
  createDatasetLock,
  parseDatasetLock,
  THAI_DATASET_LOCK_PATH,
} from "../../../../eval/thai/dataset-lock.js";
import {
  scoreSystem,
  summaryTable,
  type FactRetriever,
} from "../../../../eval/thai/dataset-score.js";
import {
  createBm25FactRetriever,
  createLometFactRetriever,
  createPlainFilesFactRetriever,
} from "../../../../eval/thai/dataset-systems.js";
import { COMMIT_PATHSPECS, type CommitScope, type GitStatus } from "../../../../eval/git.js";
import { lometFrozenConfig } from "../../../../eval/lomet/adapter.js";
import { err, ok } from "../../../../eval/result.js";
import { createSearchTokenizer } from "../../../../eval/tokenize.js";
import { icuSegmenter } from "../../search/test-segmenter.js";
import { sqlite } from "../../store/sqlite.js";
import { tempDir } from "../fixture.js";

const T = (day: number, hour = 10): string =>
  `2026-09-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00+07:00`;

const jsonl = (rows: readonly object[]): string =>
  rows.map((row) => JSON.stringify(row)).join("\n") + "\n";

const CORPUS = [
  { id: "f-x-1", text: "project alpha uses the zebra queue", created_at: T(1), supersedes: null },
  { id: "f-x-2", text: "project beta uses the yak queue", created_at: T(1, 11), supersedes: null },
  { id: "f-x-3", text: "alpha deploys to region north", created_at: T(2), supersedes: null },
  { id: "f-x-4", text: "alpha now deploys to region south", created_at: T(5), supersedes: "f-x-3" },
  { id: "f-x-5", text: "ทดสอบ alpha ตอนเช้า", created_at: T(3), supersedes: null },
];
const QUESTIONS = [
  {
    id: "q-x-1",
    query: "which queue does alpha use",
    required_fact_ids: ["f-x-1"],
    category: "direct",
  },
  {
    id: "q-x-2",
    query: "where does alpha deploy",
    required_fact_ids: ["f-x-4"],
    category: "superseded",
  },
  {
    id: "q-x-3",
    query: "alpha zebra queue and region south",
    required_fact_ids: ["f-x-1", "f-x-4"],
    category: "numbers",
    note: "two facts",
  },
  { id: "q-x-4", query: "gamma budget", required_fact_ids: [], category: "absent" },
];

function files(
  corpus: readonly object[] = CORPUS,
  questions: readonly object[] = QUESTIONS,
): { factsFiles: InputFile[]; questionFiles: InputFile[] } {
  return {
    factsFiles: [{ name: "corpus-x.jsonl", text: jsonl(corpus) }],
    questionFiles: [{ name: "questions-x.jsonl", text: jsonl(questions) }],
  };
}

function dataset(corpus?: readonly object[], questions?: readonly object[]): ThaiDataset {
  const built = buildDataset(files(corpus, questions));
  if (!built.ok) throw new Error(JSON.stringify(built.error));
  return built.value;
}

function question(set: ThaiDataset, index: number): ThaiQuestion {
  const found = set.questions[index];
  if (found === undefined) throw new Error(`fixture question ${String(index)} missing`);
  return found;
}

function reasons(corpus: readonly object[], questions: readonly object[] = QUESTIONS): string[] {
  const built = buildDataset(files(corpus, questions));
  return built.ok ? [] : built.error.map((issue) => `${issue.at} ${issue.reason}`);
}

describe("thai dataset format", () => {
  it("parses ISO times with an offset only", () => {
    expect(parseIsoWithOffset("2026-09-01T10:00:00+07:00")).toBe(Date.UTC(2026, 8, 1, 3));
    expect(parseIsoWithOffset("2026-09-01T03:00Z")).toBe(Date.UTC(2026, 8, 1, 3));
    expect(parseIsoWithOffset("2026-09-01T10:00:00")).toBeNull();
    expect(parseIsoWithOffset("2026-02-30T10:00:00+07:00")).toBeNull();
    expect(parseIsoWithOffset("2026-09-01T24:00:00+07:00")).toBeNull();
  });

  it("orders facts oldest first and takes the author from the file name", () => {
    const set = dataset();
    expect(set.facts.map((fact) => fact.id)).toEqual(["f-x-1", "f-x-2", "f-x-3", "f-x-5", "f-x-4"]);
    expect(set.questions.every((question) => question.author === "x")).toBe(true);
  });

  it("refuses unknown and superseded required facts, and bad supersedes", () => {
    expect(reasons(CORPUS, [{ ...QUESTIONS[0], required_fact_ids: ["f-x-9"] }]).join()).toMatch(
      /required fact f-x-9 is not in any corpus file/,
    );
    expect(reasons(CORPUS, [{ ...QUESTIONS[0], required_fact_ids: ["f-x-3"] }]).join()).toMatch(
      /superseded by f-x-4/,
    );
    expect(reasons([...CORPUS, { ...CORPUS[0], id: "f-x-6", supersedes: "f-x-9" }]).join()).toMatch(
      /supersedes f-x-9/,
    );
    expect(
      reasons([
        ...CORPUS,
        { id: "f-x-7", text: "old", created_at: T(1), supersedes: "f-x-5" },
      ]).join(),
    ).toMatch(/created after/);
    expect(
      reasons([
        ...CORPUS,
        { id: "f-x-8", text: "again", created_at: T(9), supersedes: "f-x-3" },
      ]).join(),
    ).toMatch(/already superseded/);
  });

  it("refuses duplicate ids across files and the absent rules", () => {
    expect(reasons([...CORPUS, CORPUS[0] ?? {}]).join()).toMatch(/already used/);
    expect(reasons(CORPUS, [...QUESTIONS, QUESTIONS[0] ?? {}]).join()).toMatch(/already used/);
    expect(reasons(CORPUS, [{ ...QUESTIONS[3], required_fact_ids: ["f-x-1"] }]).join()).toMatch(
      /absent question has required_fact_ids \[\]/,
    );
    expect(reasons(CORPUS, [{ ...QUESTIONS[0], required_fact_ids: [] }]).join()).toMatch(
      /only for category absent/,
    );
    const many = Array.from({ length: 11 }, (_, index) => ({
      ...QUESTIONS[3],
      id: `q-a-${String(index)}`,
    }));
    expect(reasons(CORPUS, many).join()).toMatch(/11 absent questions; at most 10/);
    expect(reasons(CORPUS, [{ ...QUESTIONS[0], category: "other" }]).join()).toMatch(
      /category must be one of/,
    );
  });

  it("reports a category that is not one of the categories, and builds no set", () => {
    const expected = `questions-x.jsonl:1 category must be one of ${CATEGORIES.join(", ")}`;
    for (const category of ["Direct", "", 7, null, ["direct"], { direct: true }, undefined]) {
      const built = buildDataset(files(CORPUS, [{ ...QUESTIONS[0], category }]));
      expect(built.ok).toBe(false);
      expect(reasons(CORPUS, [{ ...QUESTIONS[0], category }])).toContain(expected);
    }
  });

  it("lists every bad line with its file and line number", () => {
    const built = buildDataset({
      factsFiles: [{ name: "corpus-x.jsonl", text: `${jsonl(CORPUS)}not json\n{"id":"f-y"}\n` }],
      questionFiles: [{ name: "questions-x.jsonl", text: jsonl(QUESTIONS) }],
    });
    expect(built.ok).toBe(false);
    const at = built.ok ? [] : built.error.map((issue) => issue.at);
    expect(at).toContain("corpus-x.jsonl:6");
    expect(at).toContain("corpus-x.jsonl:7");
  });

  it("hashes every file, and a change in any one file is named", () => {
    const set = dataset();
    const lock = createDatasetLock(set, new Date(0), false);
    expect(checkDataset(lock, set)).toBeNull();
    const changed = dataset(CORPUS, [...QUESTIONS.slice(0, 3)]);
    expect(checkDataset(lock, changed)?.files).toEqual(["questions-x.jsonl"]);
  });

  it("loads only questions-* and corpus-* files from a directory", () => {
    const dir = tempDir("thai-set");
    fs.writeFileSync(path.join(dir, "corpus-x.jsonl"), jsonl(CORPUS));
    fs.writeFileSync(path.join(dir, "questions-x.jsonl"), jsonl(QUESTIONS));
    fs.writeFileSync(path.join(dir, "README.md"), "not hashed");
    const loaded = loadThaiDataset(dir);
    expect(loaded.ok && loaded.value.files.map((file) => file.name)).toEqual([
      "corpus-x.jsonl",
      "questions-x.jsonl",
    ]);
  });
});

describe("thai dataset lock", () => {
  it("round-trips and refuses an edited lock", () => {
    const lock = createDatasetLock(dataset(), new Date(0), false);
    const text = JSON.stringify(lock);
    expect(parseDatasetLock(text).ok).toBe(true);
    const edited = JSON.stringify({ ...lock, final: true });
    expect(parseDatasetLock(edited)).toMatchObject({ ok: false });
    expect(parseDatasetLock("{")).toMatchObject({ ok: false });
  });

  it("reports a files list whose entries are not name, sha256 and lines", () => {
    const lock = createDatasetLock(dataset(), new Date(0), false);
    const [first] = lock.files;
    for (const files of [
      "corpus-x.jsonl",
      [null],
      ["corpus-x.jsonl"],
      [{ ...first, name: 7 }],
      [{ ...first, sha256: "not-a-digest" }],
      [{ ...first, lines: -1 }],
      [{ name: "corpus-x.jsonl", sha256: first?.sha256 }],
      [first, { ...first, lines: "3" }],
    ]) {
      expect(parseDatasetLock(JSON.stringify({ ...lock, files }))).toEqual({
        ok: false,
        error: "files must list name, sha256 and lines",
      });
    }
  });

  // The pin is public; the author part of a file name ends up in it and in
  // every report, so it is a letter, never a person's or an account's name.
  it("keeps the committed pin intact, with its digest over files named by letter", () => {
    const parsed = parseDatasetLock(fs.readFileSync(THAI_DATASET_LOCK_PATH, "utf8"));
    if (!parsed.ok) throw new Error(parsed.error);
    expect(datasetSha256Of(parsed.value.files)).toBe(parsed.value.datasetSha256);
    for (const file of parsed.value.files) {
      expect(file.name).toMatch(/^(?:corpus|questions)-[a-z]\.jsonl$/u);
    }
  });
});

describe("thai dataset scoring", () => {
  const set = dataset();
  const fixed = (ranked: Record<string, string[]>): FactRetriever => ({
    name: "fixed",
    retrieve: (question) => ranked[question.id] ?? [],
  });

  it("counts a hit only when every required fact is in the top 5", () => {
    const score = scoreSystem(
      set,
      fixed({ "q-x-1": ["f-x-1"], "q-x-2": ["f-x-4", "f-x-3"], "q-x-3": ["f-x-1", "f-x-2"] }),
      5,
    );
    expect(score.scored).toMatchObject({ questions: 3, hits: 2, recallSum: 2.5 });
    expect(score.byCategory.superseded).toMatchObject({ hits: 1, stale: 1 });
    expect(score.absent).toMatchObject({ questions: 1, empty: 1 });
    expect(score.byAuthor.x).toMatchObject({ questions: 3, hits: 2 });
    expect(summaryTable([score]).join("\n")).toMatch(/ALL \(no absent\)\s+3\s+2\/3 66\.7%/);
  });

  it("misses a required fact ranked below k", () => {
    const ranked = ["f-x-2", "f-x-3", "f-x-5", "f-x-2b", "f-x-2c", "f-x-1"];
    expect(scoreSystem(set, fixed({ "q-x-1": ranked }), 5).questions[0]).toMatchObject({
      hit: false,
      missing: ["f-x-1"],
    });
  });

  it("baselines keep superseded notes and return only matching files", () => {
    const tokenizer = createSearchTokenizer(icuSegmenter);
    for (const system of [
      createPlainFilesFactRetriever(set, tokenizer),
      createBm25FactRetriever(set, tokenizer),
    ]) {
      const where = system.retrieve(question(set, 1));
      expect(where).toContain("f-x-3");
      expect(system.retrieve({ ...question(set, 3), query: "nothing matches qqq" })).toEqual([]);
    }
  });

  it("lomet answers through recall and hides the superseded fact", () => {
    const lomet = createLometFactRetriever(set, {
      sqlite,
      segmenter: icuSegmenter,
      config: lometFrozenConfig(icuSegmenter),
    });
    const where = lomet.retrieve(question(set, 1));
    expect(where).toContain("f-x-4");
    expect(where).not.toContain("f-x-3");
    expect(lomet.retrieve(question(set, 0)).slice(0, 2)).toContain("f-x-1");
  });
});

describe("thai-set command", () => {
  function setup(): {
    env: ThaiSetEnvironment;
    out: string[];
    errors: string[];
    repo: string;
    data: string;
  } {
    const repo = tempDir("thai-repo");
    fs.mkdirSync(path.join(repo, "eval", "locks"), { recursive: true });
    const data = tempDir("thai-data");
    fs.writeFileSync(path.join(data, "corpus-x.jsonl"), jsonl(CORPUS));
    fs.writeFileSync(path.join(data, "questions-x.jsonl"), jsonl(QUESTIONS));
    const out: string[] = [];
    const errors: string[] = [];
    const env: ThaiSetEnvironment = {
      argv: [],
      repoRoot: repo,
      invocationDir: repo,
      now: () => new Date(0),
      gitStatus: () => ok(""),
      systems: () => [{ name: "echo", retrieve: (question) => [...question.requiredFactIds] }],
      writeStdout: (text) => out.push(text),
      writeStderr: (text) => errors.push(text),
    };
    return { env, out, errors, repo, data };
  }

  it("validates, pins and runs; refuses a run on a changed set", () => {
    const { env, out, errors, repo, data } = setup();
    expect(runThaiSetCommand({ ...env, argv: ["validate", "--data", data] })).toBe(0);
    expect(runThaiSetCommand({ ...env, argv: ["run", "--data", data] })).toBe(1);
    expect(errors.join("")).toMatch(/No pin/);
    expect(runThaiSetCommand({ ...env, argv: ["pin", "--data", data] })).toBe(0);
    expect(fs.existsSync(path.join(repo, THAI_DATASET_LOCK_PATH))).toBe(true);
    const outFile = path.join(tempDir("thai-out"), "r.json");
    expect(runThaiSetCommand({ ...env, argv: ["run", "--data", data, "--out", outFile] })).toBe(0);
    const results = JSON.parse(fs.readFileSync(outFile, "utf8")) as {
      systems: { scored: { hits: number } }[];
    };
    expect(results.systems[0]?.scored.hits).toBe(3);
    expect(JSON.stringify(results)).not.toContain("zebra");
    fs.appendFileSync(path.join(data, "corpus-x.jsonl"), jsonl([{ ...CORPUS[0], id: "f-x-9" }]));
    expect(runThaiSetCommand({ ...env, argv: ["run", "--data", data] })).toBe(1);
    expect(errors.join("")).toMatch(/does not match the pin.*corpus-x\.jsonl/);
    expect(out.join("")).toMatch(/provisional/);
  });

  it("refuses --final under 100 questions, and never replaces a final pin", () => {
    const { env, errors, repo, data } = setup();
    expect(runThaiSetCommand({ ...env, argv: ["pin", "--data", data, "--final"] })).toBe(1);
    expect(errors.join("")).toMatch(/needs at least 100/);
    const lock = { ...createDatasetLock(dataset(), new Date(0), true) };
    fs.writeFileSync(path.join(repo, THAI_DATASET_LOCK_PATH), JSON.stringify(lock));
    fs.appendFileSync(
      path.join(data, "questions-x.jsonl"),
      jsonl([{ ...QUESTIONS[0], id: "q-x-9" }]),
    );
    expect(runThaiSetCommand({ ...env, argv: ["pin", "--data", data] })).toBe(1);
    expect(errors.join("")).toMatch(/never replaced/);
  });

  it("refuses a data dir or results inside the repo, and bad usage", () => {
    const { env, repo, data } = setup();
    expect(
      runThaiSetCommand({ ...env, argv: ["validate", "--data", path.join(repo, "eval")] }),
    ).toBe(1);
    expect(
      runThaiSetCommand({
        ...env,
        argv: ["run", "--data", data, "--out", path.join(repo, "x.json")],
      }),
    ).toBe(1);
    expect(runThaiSetCommand({ ...env, argv: ["nope", "--data", data] })).toBe(2);
    expect(runThaiSetCommand({ ...env, argv: ["validate"] })).toBe(2);
    expect(runThaiSetCommand({ ...env, argv: ["validate", "--bogus"] })).toBe(2);
  });

  const DIRTY: GitStatus = () => ok(" M eval/thai/score.ts\n?? src/search/new.ts\n");

  it("refuses pin and run when the Thai harness sources are uncommitted", () => {
    const { env, errors, repo, data } = setup();
    expect(runThaiSetCommand({ ...env, argv: ["pin", "--data", data] })).toBe(0);
    const results = path.join(tempDir("thai-out"), "r.json");
    for (const argv of [
      ["pin", "--data", data],
      ["run", "--data", data, "--out", results],
    ]) {
      errors.length = 0;
      expect(runThaiSetCommand({ ...env, gitStatus: DIRTY, argv })).toBe(1);
      expect(errors.join("")).toBe(
        "The Thai harness sources (eval/, src/, scripts/build-eval-thai.mjs, package.json, package-lock.json, tsconfig.json) have 2 uncommitted changes, so the pin or run may not match a commit. Nothing changed. Commit or remove them first:\n" +
          "   M eval/thai/score.ts\n" +
          "  ?? src/search/new.ts\n",
      );
    }
    expect(fs.existsSync(results)).toBe(false);
    expect(fs.statSync(path.join(repo, THAI_DATASET_LOCK_PATH)).isFile()).toBe(true);
  });

  it("refuses a first pin on a dirty tree without writing a lock", () => {
    const { env, repo, data } = setup();
    expect(runThaiSetCommand({ ...env, gitStatus: DIRTY, argv: ["pin", "--data", data] })).toBe(1);
    expect(fs.existsSync(path.join(repo, THAI_DATASET_LOCK_PATH))).toBe(false);
  });

  it("asks git about every Thai harness source, and only for pin and run", () => {
    const { env, data } = setup();
    const asked: [string, CommitScope][] = [];
    const gitStatus: GitStatus = (root, scope) => {
      asked.push([root, scope]);
      return ok("");
    };
    expect(runThaiSetCommand({ ...env, gitStatus, argv: ["validate", "--data", data] })).toBe(0);
    expect(asked).toEqual([]);
    expect(runThaiSetCommand({ ...env, gitStatus, argv: ["pin", "--data", data] })).toBe(0);
    expect(runThaiSetCommand({ ...env, gitStatus, argv: ["run", "--data", data] })).toBe(0);
    expect(asked).toEqual([
      [env.repoRoot, "thai"],
      [env.repoRoot, "thai"],
    ]);
    expect(COMMIT_PATHSPECS.thai).toEqual([
      "eval/",
      "src/",
      "scripts/build-eval-thai.mjs",
      "package.json",
      "package-lock.json",
      "tsconfig.json",
    ]);
  });

  it("refuses pin and run outside a git checkout", () => {
    const { env, errors, data } = setup();
    const notARepo: GitStatus = () =>
      err({
        kind: "failed",
        cause: { status: 128, stderr: "fatal: not a git repository (or any parent)\n" },
      });
    for (const command of ["pin", "run"]) {
      errors.length = 0;
      expect(
        runThaiSetCommand({ ...env, gitStatus: notARepo, argv: [command, "--data", data] }),
      ).toBe(1);
      expect(errors.join("")).toBe(
        "Could not run git to check that the Thai harness sources are committed (exit 128: fatal: not a git repository (or any parent)). Run the harness from a git checkout with git on the PATH.\n",
      );
    }
  });

  it("refuses pin and run from below the top of the checkout", () => {
    const { env, errors, data } = setup();
    const nested: GitStatus = () => err({ kind: "not-top-level", topLevel: "/checkout" });
    expect(runThaiSetCommand({ ...env, gitStatus: nested, argv: ["run", "--data", data] })).toBe(1);
    expect(errors.join("")).toBe(
      `Run the harness from the top of the git checkout (/checkout), not ${env.repoRoot}.\n`,
    );
  });
});
