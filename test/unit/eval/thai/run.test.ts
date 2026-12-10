// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import type { LometFrozenParams } from "../../../../eval/config.js";
import { createEvalTokenizer } from "../../../../eval/tokenize.js";
import {
  EXIT_GATE_FAILED,
  runThaiFreezeCommand,
  runThaiLockCommand,
  runThaiRunCommand,
  type ThaiEnvironment,
} from "../../../../eval/thai/run.js";
import { listFiles, tempDir } from "../fixture.js";
import {
  CANARY,
  exampleSet,
  placeholderSet,
  scriptedRetriever,
  setBytes,
  writeSet,
  type RawSet,
} from "./fixture.js";

const NOW = new Date("2026-11-26T09:00:00.000Z");
const FROZEN: LometFrozenParams = { recencyWeight: 0.2, budget: 1200 };
const LOCK_PATH = "eval/locks/thai.lock.json";
const PARAMS_LOCK_PATH = "eval/locks/thai-params.lock.json";
const LOCK_FILE = path.join("eval", "locks", "thai.lock.json");
const PARAMS_LOCK_FILE = path.join("eval", "locks", "thai-params.lock.json");

interface Harness {
  readonly env: ThaiEnvironment;
  readonly stdout: () => string;
  readonly stderr: () => string;
  readonly paramsSeen: LometFrozenParams[];
}

interface HarnessOptions {
  readonly repoRoot: string;
  readonly argv: readonly string[];
  readonly lometParams?: LometFrozenParams | null;
  readonly hits?: ReadonlySet<string>;
}

function harness(options: HarnessOptions): Harness {
  let stdout = "";
  let stderr = "";
  const paramsSeen: LometFrozenParams[] = [];
  const hits = options.hits ?? new Set<string>();
  const env: ThaiEnvironment = {
    argv: options.argv,
    repoRoot: options.repoRoot,
    invocationDir: options.repoRoot,
    now: () => NOW,
    tokenizer: createEvalTokenizer(null),
    lometParams: options.lometParams === undefined ? FROZEN : options.lometParams,
    createRetriever: (params) => {
      paramsSeen.push(params);
      return scriptedRetriever("lomet-fake", hits);
    },
    writeStdout: (text) => (stdout += text),
    writeStderr: (text) => (stderr += text),
  };
  return { env, stdout: () => stdout, stderr: () => stderr, paramsSeen };
}

/** Placeholder ids `placeholder-050` to `placeholder-099` are the test split. */
function testIds(count: number): ReadonlySet<string> {
  return new Set(
    Array.from(
      { length: count },
      (_, index) => `placeholder-${String(50 + index).padStart(3, "0")}`,
    ),
  );
}

interface Repo {
  readonly repoRoot: string;
  readonly setPath: string;
}

function lockedRepo(set: RawSet = placeholderSet()): Repo {
  const repoRoot = tempDir("thai-repo");
  const setPath = writeSet(set);
  const lock = harness({ repoRoot, argv: ["--data", setPath], lometParams: null });
  if (runThaiLockCommand(lock.env) !== 0) throw new Error(`lock failed: ${lock.stderr()}`);
  return { repoRoot, setPath };
}

function frozenRepo(params: LometFrozenParams = FROZEN): Repo {
  const repo = lockedRepo();
  const freeze = harness({ repoRoot: repo.repoRoot, argv: [], lometParams: params });
  if (runThaiFreezeCommand(freeze.env) !== 0) throw new Error(`freeze failed: ${freeze.stderr()}`);
  return repo;
}

function changedTestSplit(): RawSet {
  const set = placeholderSet();
  const testItem = set.items.at(-1);
  if (testItem === undefined) throw new Error("fixture has items");
  testItem.question = "placeholder question edited after the lock";
  return set;
}

function readRepoFile(repoRoot: string, relative: string): string {
  return fs.readFileSync(path.join(repoRoot, relative), "utf8");
}

function resultsOf(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("expected a results object");
  }
  return Object.fromEntries(Object.entries(parsed));
}

describe("thai lock command", () => {
  it("locks the test split of a valid set before any Lomet parameters exist", () => {
    const repoRoot = tempDir("thai-repo");
    const run = harness({
      repoRoot,
      argv: ["--data", writeSet(placeholderSet())],
      lometParams: null,
    });
    expect(runThaiLockCommand(run.env)).toBe(0);
    expect(run.stdout()).toMatch(
      /^Locked the test split \(sha256 [0-9a-f]{64}, 50 items\) and the thresholds in eval\/locks\/thai\.lock\.json\. Commit it before any tuning\.\n$/,
    );
    expect(listFiles(repoRoot)).toEqual([LOCK_FILE]);
  });

  it("never writes set text under the repo", () => {
    const { repoRoot } = lockedRepo();
    expect(readRepoFile(repoRoot, LOCK_PATH)).not.toContain(CANARY);
  });

  it("refuses the example set and lists why", () => {
    const repoRoot = tempDir("thai-repo");
    const run = harness({ repoRoot, argv: ["--data", writeSet(exampleSet())] });
    expect(runThaiLockCommand(run.env)).toBe(1);
    expect(run.stderr()).toBe(
      "The Thai set cannot be used yet:\n" +
        "  It is marked as an example. An example set is never locked or scored.\n" +
        "  It has 3 items. It needs at least 100.\n",
    );
    expect(listFiles(repoRoot)).toEqual([]);
  });

  it("refuses a set kept inside the repo outside eval/data", () => {
    const repoRoot = tempDir("thai-repo");
    fs.writeFileSync(path.join(repoRoot, "thai-set.json"), setBytes(placeholderSet()));
    const run = harness({ repoRoot, argv: ["--data", "thai-set.json"] });
    expect(runThaiLockCommand(run.env)).toBe(1);
    expect(run.stderr()).toBe(
      "The Thai set stays private, so it must be outside the repo or under eval/data/. Refused: thai-set.json\n",
    );
    expect(listFiles(repoRoot)).toEqual(["thai-set.json"]);
  });

  it("accepts a set under the gitignored eval/data", () => {
    const repoRoot = tempDir("thai-repo");
    fs.mkdirSync(path.join(repoRoot, "eval", "data"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, "eval", "data", "thai.json"), setBytes(placeholderSet()));
    const run = harness({ repoRoot, argv: ["--data", "eval/data/thai.json"] });
    expect(runThaiLockCommand(run.env)).toBe(0);
  });

  it("changes nothing when the same test split is locked again", () => {
    const { repoRoot, setPath } = lockedRepo();
    const before = readRepoFile(repoRoot, LOCK_PATH);
    const again = harness({ repoRoot, argv: ["--data", setPath] });
    expect(runThaiLockCommand(again.env)).toBe(0);
    expect(again.stdout()).toBe(
      "The lock at eval/locks/thai.lock.json already pins the same content. Nothing changed.\n",
    );
    expect(readRepoFile(repoRoot, LOCK_PATH)).toBe(before);
  });

  it("never replaces a lock with a different test split", () => {
    const { repoRoot } = lockedRepo();
    const before = readRepoFile(repoRoot, LOCK_PATH);
    const other = harness({ repoRoot, argv: ["--data", writeSet(changedTestSplit())] });
    expect(runThaiLockCommand(other.env)).toBe(1);
    expect(other.stderr()).toContain(
      "A different lock already exists at eval/locks/thai.lock.json.",
    );
    expect(readRepoFile(repoRoot, LOCK_PATH)).toBe(before);
  });

  it("prints usage when --data is missing", () => {
    const run = harness({ repoRoot: tempDir("thai-repo"), argv: [] });
    expect(runThaiLockCommand(run.env)).toBe(2);
    expect(run.stderr()).toContain("Give the Thai set path with --data.");
    expect(run.stderr()).toContain("Usage: thai lock");
  });

  it("reports a set file that cannot be read", () => {
    const repoRoot = tempDir("thai-repo");
    const missing = path.join(tempDir("thai-set"), "nowhere.json");
    const run = harness({ repoRoot, argv: ["--data", missing] });
    expect(runThaiLockCommand(run.env)).toBe(1);
    expect(run.stderr()).toBe(
      `Could not read the Thai set at ${missing} (ENOENT). Check the --data path.\n`,
    );
  });

  it("reports a set that is not in the expected shape", () => {
    const repoRoot = tempDir("thai-repo");
    const setPath = path.join(tempDir("thai-set"), "bad.json");
    fs.writeFileSync(setPath, JSON.stringify({ format: "lomet-thai-set", version: 1, items: [1] }));
    const run = harness({ repoRoot, argv: ["--data", setPath] });
    expect(runThaiLockCommand(run.env)).toBe(1);
    expect(run.stderr()).toBe(
      "The Thai set is not in the expected shape: $.items[0] must be an object.\n",
    );
  });
});

describe("thai freeze command", () => {
  it("freezes this checkout's Lomet parameters against the split lock", () => {
    const { repoRoot } = lockedRepo();
    const run = harness({ repoRoot, argv: [] });
    expect(runThaiFreezeCommand(run.env)).toBe(0);
    expect(run.stdout()).toMatch(
      /^Froze the Lomet parameters \(sha256 [0-9a-f]{64}\) in eval\/locks\/thai-params\.lock\.json\. Commit it before the test split runs\.\n$/,
    );
    expect(listFiles(repoRoot)).toEqual([PARAMS_LOCK_FILE, LOCK_FILE]);
  });

  it("refuses to freeze before the split lock exists", () => {
    const repoRoot = tempDir("thai-repo");
    const run = harness({ repoRoot, argv: [] });
    expect(runThaiFreezeCommand(run.env)).toBe(1);
    expect(run.stderr()).toBe(
      "No Thai lock at eval/locks/thai.lock.json. Lock the test split before the first run.\n",
    );
    expect(listFiles(repoRoot)).toEqual([]);
  });

  it("refuses to freeze while this checkout has no Lomet parameters", () => {
    const { repoRoot } = lockedRepo();
    const run = harness({ repoRoot, argv: [], lometParams: null });
    expect(runThaiFreezeCommand(run.env)).toBe(1);
    expect(run.stderr()).toContain("This checkout has no Lomet parameters yet.");
  });

  it("refuses to freeze on a checkout whose eval config differs from the split lock", () => {
    const { repoRoot } = lockedRepo();
    const run = harness({ repoRoot, argv: [] });
    const otherTokenizer = { ...run.env, tokenizer: createEvalTokenizer(() => []) };
    expect(runThaiFreezeCommand(otherTokenizer)).toBe(1);
    expect(run.stderr()).toContain("The Thai eval config does not match the lock.");
  });

  it("never replaces frozen parameters with different ones", () => {
    const { repoRoot } = frozenRepo();
    const before = readRepoFile(repoRoot, PARAMS_LOCK_PATH);
    const again = harness({ repoRoot, argv: [], lometParams: { ...FROZEN, budget: 900 } });
    expect(runThaiFreezeCommand(again.env)).toBe(1);
    expect(again.stderr()).toContain(
      "A different lock already exists at eval/locks/thai-params.lock.json.",
    );
    expect(readRepoFile(repoRoot, PARAMS_LOCK_PATH)).toBe(before);
  });

  it("prints usage for an unknown flag", () => {
    const run = harness({ repoRoot: tempDir("thai-repo"), argv: ["--data", "x"] });
    expect(runThaiFreezeCommand(run.env)).toBe(2);
    expect(run.stderr()).toContain("Usage: thai freeze");
  });
});

describe("thai run command", () => {
  it("refuses the test split when its hash does not match the lock", () => {
    const { repoRoot } = frozenRepo();
    const run = harness({
      repoRoot,
      argv: ["--data", writeSet(changedTestSplit()), "--split", "test"],
      hits: testIds(50),
    });
    expect(runThaiRunCommand(run.env)).toBe(1);
    expect(run.stderr()).toMatch(
      /^The Thai set cannot be used yet:\n {2}The test split does not match the lock\. Expected sha256 [0-9a-f]{64}, got [0-9a-f]{64}\. The test split is frozen once locked; nothing was run\.\n$/,
    );
    expect(run.stdout()).toBe("");
    expect(run.paramsSeen).toEqual([]);
  });

  it("refuses a tune run too once the test split has changed", () => {
    const { repoRoot } = lockedRepo();
    const run = harness({
      repoRoot,
      argv: ["--data", writeSet(changedTestSplit()), "--split", "tune"],
    });
    expect(runThaiRunCommand(run.env)).toBe(1);
    expect(run.stderr()).toContain("The test split does not match the lock.");
    expect(run.paramsSeen).toEqual([]);
  });

  it("refuses tuning flags on the test split", () => {
    const { repoRoot, setPath } = frozenRepo();
    const run = harness({
      repoRoot,
      argv: ["--data", setPath, "--split", "test", "--params", "budget=900"],
    });
    expect(runThaiRunCommand(run.env)).toBe(1);
    expect(run.stderr()).toBe(
      "The test split runs only with the frozen parameters, so --params is refused. Tune on the tune split.\n",
    );
    expect(run.paramsSeen).toEqual([]);
  });

  it("refuses the test split before the parameters are frozen", () => {
    const { repoRoot, setPath } = lockedRepo();
    const run = harness({ repoRoot, argv: ["--data", setPath, "--split", "test"] });
    expect(runThaiRunCommand(run.env)).toBe(1);
    expect(run.stderr()).toBe(
      "No Thai params lock at eval/locks/thai-params.lock.json. Freeze the Lomet parameters before the test split runs.\n",
    );
    expect(run.paramsSeen).toEqual([]);
  });

  it("refuses the test split when this checkout's parameters differ from the frozen ones", () => {
    const { repoRoot, setPath } = frozenRepo();
    const run = harness({
      repoRoot,
      argv: ["--data", setPath, "--split", "test"],
      lometParams: { recencyWeight: 0.3, budget: 1200 },
    });
    expect(runThaiRunCommand(run.env)).toBe(1);
    expect(run.stderr()).toContain(
      "This checkout's Lomet parameters do not match the params lock.",
    );
    expect(run.paramsSeen).toEqual([]);
  });

  it("refuses a params lock frozen against another split lock", () => {
    const frozen = frozenRepo();
    const other = lockedRepo(changedTestSplit());
    fs.copyFileSync(
      path.join(frozen.repoRoot, PARAMS_LOCK_PATH),
      path.join(other.repoRoot, PARAMS_LOCK_PATH),
    );
    const run = harness({
      repoRoot: other.repoRoot,
      argv: ["--data", other.setPath, "--split", "test"],
    });
    expect(runThaiRunCommand(run.env)).toBe(1);
    expect(run.stderr()).toBe(
      "The params lock was frozen against a different split lock. Nothing was run.\n",
    );
    expect(run.paramsSeen).toEqual([]);
  });

  it("refuses the test split while this checkout has no Lomet parameters", () => {
    const { repoRoot, setPath } = frozenRepo();
    const run = harness({
      repoRoot,
      argv: ["--data", setPath, "--split", "test"],
      lometParams: null,
    });
    expect(runThaiRunCommand(run.env)).toBe(1);
    expect(run.stderr()).toContain("This checkout has no Lomet parameters yet.");
  });

  it("refuses to run without a lock", () => {
    const repoRoot = tempDir("thai-repo");
    const run = harness({
      repoRoot,
      argv: ["--data", writeSet(placeholderSet()), "--split", "tune"],
    });
    expect(runThaiRunCommand(run.env)).toBe(1);
    expect(run.stderr()).toBe(
      "No Thai lock at eval/locks/thai.lock.json. Lock the test split before the first run.\n",
    );
  });

  it("refuses a lock that is not valid JSON, naming it relative to the repo", () => {
    const { repoRoot, setPath } = lockedRepo();
    fs.writeFileSync(path.join(repoRoot, LOCK_PATH), "{ broken");
    const run = harness({ repoRoot, argv: ["--data", setPath, "--split", "tune"] });
    expect(runThaiRunCommand(run.env)).toBe(1);
    expect(run.stderr()).toBe("The lock at eval/locks/thai.lock.json is not valid JSON.\n");
  });

  it("refuses a lock that is not a Thai lock", () => {
    const { repoRoot, setPath } = lockedRepo();
    fs.writeFileSync(path.join(repoRoot, LOCK_PATH), "{}");
    const run = harness({ repoRoot, argv: ["--data", setPath, "--split", "tune"] });
    expect(runThaiRunCommand(run.env)).toBe(1);
    expect(run.stderr()).toBe(
      "The lock at eval/locks/thai.lock.json is not valid: lockVersion must be 1.\n",
    );
  });

  it("runs the test split with the frozen parameters and passes the gate", () => {
    const { repoRoot, setPath } = frozenRepo();
    const run = harness({
      repoRoot,
      argv: ["--data", setPath, "--split", "test"],
      hits: testIds(40),
    });
    expect(runThaiRunCommand(run.env)).toBe(0);
    expect(run.paramsSeen).toEqual([FROZEN]);
    const results = resultsOf(run.stdout());
    expect(results.params).toEqual(FROZEN);
    expect(results.tuned).toBe(false);
    expect(results.gate).toEqual({
      passed: true,
      hitRateMet: true,
      marginMet: true,
      thresholds: { top5HitRatePercent: 80, marginPoints: 10 },
    });
    expect(run.stderr()).toBe(
      "tune split, lomet-fake: top-5 hit rate 0.0% (0 of 50).\n" +
        "tune split, plain-files: top-5 hit rate 0.0% (0 of 50).\n" +
        "test split, lomet-fake: top-5 hit rate 80.0% (40 of 50).\n" +
        "test split, plain-files: top-5 hit rate 0.0% (0 of 50).\n" +
        "Thai gate passed: top-5 hit rate at least 80% and at least 10 points over the baseline.\n",
    );
  });

  it("records both lock hashes in the results of a test run", () => {
    const { repoRoot, setPath } = frozenRepo();
    const run = harness({ repoRoot, argv: ["--data", setPath, "--split", "test"] });
    runThaiRunCommand(run.env);
    const lock = resultsOf(JSON.stringify(resultsOf(run.stdout()).lock));
    expect(Object.keys(lock)).toEqual(["testSplitSha256", "configSha256", "paramsSha256"]);
    for (const digest of Object.values(lock)) expect(digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("exits with the gate-failed code when the test split misses the threshold", () => {
    const { repoRoot, setPath } = frozenRepo();
    const run = harness({
      repoRoot,
      argv: ["--data", setPath, "--split", "test"],
      hits: testIds(39),
    });
    expect(runThaiRunCommand(run.env)).toBe(EXIT_GATE_FAILED);
    expect(run.stderr()).toContain("test split, lomet-fake: top-5 hit rate 78.0% (39 of 50).");
    expect(run.stderr()).toContain(
      "Thai gate failed: it needs a top-5 hit rate of at least 80% and at least 10 points over the baseline. No Thai search claim.",
    );
  });

  it("tunes, freezes the tuned parameters, then runs the test split with them", () => {
    const { repoRoot, setPath } = lockedRepo();
    const tune = harness({
      repoRoot,
      argv: ["--data", setPath, "--split", "tune", "--params", "recencyWeight=0.5"],
    });
    expect(runThaiRunCommand(tune.env)).toBe(0);
    const tuned = { recencyWeight: 0.5, budget: 1200 };
    expect(tune.paramsSeen).toEqual([tuned]);
    const freeze = harness({ repoRoot, argv: [], lometParams: tuned });
    expect(runThaiFreezeCommand(freeze.env)).toBe(0);
    const test = harness({
      repoRoot,
      argv: ["--data", setPath, "--split", "test"],
      lometParams: tuned,
    });
    expect(runThaiRunCommand(test.env)).toBe(3);
    expect(test.paramsSeen).toEqual([tuned]);
  });

  it("runs only the tune split with tuning overrides, and applies no gate", () => {
    const { repoRoot, setPath } = lockedRepo();
    const run = harness({
      repoRoot,
      argv: ["--data", setPath, "--split", "tune", "--params", "recencyWeight=0.5"],
      hits: new Set(["placeholder-000"]),
    });
    expect(runThaiRunCommand(run.env)).toBe(0);
    expect(run.paramsSeen).toEqual([{ recencyWeight: 0.5, budget: 1200 }]);
    const results = resultsOf(run.stdout());
    expect(results.tuned).toBe(true);
    expect(results.gate).toBeNull();
    expect(run.stderr()).toBe(
      "tune split, lomet-fake: top-5 hit rate 2.0% (1 of 50).\n" +
        "tune split, plain-files: top-5 hit rate 0.0% (0 of 50).\n",
    );
  });

  it("runs the tune split with this checkout's parameters when no --params is given", () => {
    const { repoRoot, setPath } = lockedRepo();
    const run = harness({ repoRoot, argv: ["--data", setPath, "--split", "tune"] });
    expect(runThaiRunCommand(run.env)).toBe(0);
    expect(run.paramsSeen).toEqual([FROZEN]);
    expect(resultsOf(run.stdout()).tuned).toBe(false);
  });

  it("runs the tune split with no parameters when none are defined", () => {
    const { repoRoot, setPath } = lockedRepo();
    const run = harness({
      repoRoot,
      argv: ["--data", setPath, "--split", "tune"],
      lometParams: null,
    });
    expect(runThaiRunCommand(run.env)).toBe(0);
    expect(run.paramsSeen).toEqual([{}]);
  });

  it("refuses a tuning override for a parameter that does not exist", () => {
    const { repoRoot, setPath } = lockedRepo();
    const run = harness({
      repoRoot,
      argv: ["--data", setPath, "--split", "tune", "--params", "recency=0.5"],
    });
    expect(runThaiRunCommand(run.env)).toBe(1);
    expect(run.stderr()).toBe("--params sets recency, which is not a Lomet parameter.\n");
  });

  it("keeps set text out of the results", () => {
    const { repoRoot, setPath } = frozenRepo();
    const run = harness({
      repoRoot,
      argv: ["--data", setPath, "--split", "test"],
      hits: testIds(50),
    });
    runThaiRunCommand(run.env);
    expect(run.stdout()).not.toContain(CANARY);
    expect(run.stdout()).not.toContain("placeholder question");
  });

  it("writes results outside the repo and prints the scores", () => {
    const { repoRoot, setPath } = lockedRepo();
    const outPath = path.join(tempDir("thai-out"), "results.json");
    const run = harness({
      repoRoot,
      argv: ["--data", setPath, "--split", "tune", "--out", outPath],
    });
    expect(runThaiRunCommand(run.env)).toBe(0);
    expect(resultsOf(fs.readFileSync(outPath, "utf8")).kind).toBe("lomet-thai-eval-results");
    expect(run.stdout()).toContain(`Wrote results to ${outPath}.`);
    expect(listFiles(repoRoot)).toEqual([LOCK_FILE]);
  });

  it("names results under eval/data relative to the repo", () => {
    const { repoRoot, setPath } = lockedRepo();
    const run = harness({
      repoRoot,
      argv: ["--data", setPath, "--split", "tune", "--out", "eval/data/thai-results.json"],
    });
    expect(runThaiRunCommand(run.env)).toBe(0);
    expect(run.stdout()).toContain("Wrote results to eval/data/thai-results.json.");
  });

  it("refuses to write results inside the repo outside eval/data", () => {
    const { repoRoot, setPath } = lockedRepo();
    const run = harness({
      repoRoot,
      argv: ["--data", setPath, "--split", "tune", "--out", "results.json"],
    });
    expect(runThaiRunCommand(run.env)).toBe(1);
    expect(run.stderr()).toBe(
      "Results hold item ids, so they go outside the repo or under eval/data/. Refused: results.json\n",
    );
  });

  it("prints usage when the split is missing or unknown", () => {
    const missing = harness({ repoRoot: tempDir("thai-repo"), argv: ["--data", "set.json"] });
    expect(runThaiRunCommand(missing.env)).toBe(2);
    expect(missing.stderr()).toContain('Give the split to run with --split, "tune" or "test".');
    const unknown = harness({
      repoRoot: tempDir("thai-repo"),
      argv: ["--data", "set.json", "--split", "dev"],
    });
    expect(runThaiRunCommand(unknown.env)).toBe(2);
    expect(unknown.stderr()).toContain('Unknown split: dev. Use "tune" or "test".');
  });

  it("takes no lock path flags, so a second params lock elsewhere cannot be used", () => {
    const { repoRoot, setPath } = frozenRepo();
    const elsewhere = path.join(tempDir("thai-elsewhere"), "params.json");
    for (const flag of ["--params-lock", "--lock"]) {
      const run = harness({
        repoRoot,
        argv: ["--data", setPath, "--split", "test", flag, elsewhere],
      });
      expect(runThaiRunCommand(run.env)).toBe(2);
      expect(run.stderr()).toContain(`Unknown option: ${flag}`);
      expect(run.paramsSeen).toEqual([]);
    }
    const freeze = harness({ repoRoot, argv: ["--params-lock", elsewhere] });
    expect(runThaiFreezeCommand(freeze.env)).toBe(2);
    expect(fs.existsSync(elsewhere)).toBe(false);
  });

  it("prints usage for an unknown flag or a missing --data", () => {
    const flag = harness({ repoRoot: tempDir("thai-repo"), argv: ["--tune", "1"] });
    expect(runThaiRunCommand(flag.env)).toBe(2);
    expect(flag.stderr()).toContain("Unknown option: --tune");
    const data = harness({ repoRoot: tempDir("thai-repo"), argv: ["--split", "tune"] });
    expect(runThaiRunCommand(data.env)).toBe(2);
    expect(data.stderr()).toContain("Give the Thai set path with --data.");
  });
});
