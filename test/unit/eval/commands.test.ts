// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  EXIT_OK,
  EXIT_REFUSED,
  EXIT_USAGE,
  runEvalCommand,
  runLockCommand,
  type RunEnvironment,
} from "../../../eval/commands.js";
import type { ReadCommit } from "../../../eval/commit.js";
import { gate1Config, type FrozenConfig } from "../../../eval/config.js";
import { hashBundle } from "../../../eval/bundle.js";
import { gate1SetupWith } from "../../../eval/gate1.js";
import { createLometRetriever, lometFrozenConfig } from "../../../eval/lomet/adapter.js";
import type { Retriever } from "../../../eval/retriever.js";
import { icuSegmenter } from "../search/test-segmenter.js";
import { sqlite } from "../store/sqlite.js";
import { COMMIT_PATHSPECS, type CommitScope, type GitStatus } from "../../../eval/git.js";
import { createLock, DEFAULT_LOCK_PATH, serializeLock } from "../../../eval/lock.js";
import { sha256Hex } from "../../../eval/longmemeval/load.js";
import { err, ok } from "../../../eval/result.js";
import { createEvalTokenizer, type Tokenizer } from "../../../eval/tokenize.js";
import {
  CANARY,
  fakeBundle,
  listFiles,
  syntheticDataset,
  tempDir,
  writeDataset,
} from "./fixture.js";

const NOW = new Date("2026-11-26T09:00:00.000Z");
const SHA = "[0-9a-f]{64}";
/** The esbuild version every bundle in this file reports, unless a test says otherwise. */
const ESBUILD = "0.28.2";

/** The frozen config: this tokenizer for the baselines, Lomet on this Node's ICU. */
function frozenConfig(tokenizer: Tokenizer): FrozenConfig {
  return gate1Config(tokenizer, lometFrozenConfig(icuSegmenter));
}

/** The real Lomet adapter, built from the config the run is given. */
function lometFor(config: FrozenConfig): Retriever {
  return createLometRetriever({ sqlite, segmenter: icuSegmenter, config: config.lomet });
}

const RUNTIME = { node: "v24.0.0-test", icu: "test-icu" } as const;
const HEAD = "0123456789abcdef0123456789abcdef01234567";
const AT_HEAD: ReadCommit = () => ok(HEAD);

function bundleHash(bundleDir: string): string {
  const hash = hashBundle(bundleDir);
  if (!hash.ok) throw new Error("fake bundle must hash");
  return hash.value;
}

/** The stand-in harness bundle every lock and run in this file uses by default. */
const BUNDLE_DIR = fakeBundle();
/** eval/ is committed. */
const CLEAN_GIT: GitStatus = () => ok("");

interface Invocation {
  readonly repoRoot: string;
  readonly argv: readonly string[];
  readonly tokenizer?: Tokenizer;
  readonly config?: FrozenConfig;
  readonly invocationDir?: string;
  readonly bundleDir?: string;
  readonly esbuildVersion?: string;
  readonly gitStatus?: GitStatus;
  readonly lomet?: Retriever;
  readonly readCommit?: ReadCommit;
}

interface Captured {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function invoke(command: (env: RunEnvironment) => number, invocation: Invocation): Captured {
  const tokenizer = invocation.tokenizer ?? createEvalTokenizer(null);
  const config = invocation.config ?? frozenConfig(tokenizer);
  let stdout = "";
  let stderr = "";
  const code = command({
    argv: invocation.argv,
    repoRoot: invocation.repoRoot,
    invocationDir: invocation.invocationDir ?? invocation.repoRoot,
    now: () => NOW,
    tokenizer,
    config,
    lomet: invocation.lomet ?? lometFor(config),
    runtime: RUNTIME,
    readCommit: invocation.readCommit ?? AT_HEAD,
    bundleDir: invocation.bundleDir ?? BUNDLE_DIR,
    esbuildVersion: invocation.esbuildVersion ?? ESBUILD,
    gitStatus: invocation.gitStatus ?? CLEAN_GIT,
    writeStdout: (text) => (stdout += text),
    writeStderr: (text) => (stderr += text),
  });
  return { code, stdout, stderr };
}

function lock(repoRoot: string, argv: readonly string[]): Captured {
  return invoke(runLockCommand, { repoRoot, argv });
}

function run(repoRoot: string, argv: readonly string[]): Captured {
  return invoke(runEvalCommand, { repoRoot, argv });
}

function lockedRepo(): { repoRoot: string; datasetPath: string } {
  const repoRoot = tempDir("repo");
  const datasetPath = writeDataset();
  const locked = lock(repoRoot, ["--data", datasetPath]);
  if (locked.code !== EXIT_OK) throw new Error(`lock failed: ${locked.stderr}`);
  return { repoRoot, datasetPath };
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return Object.fromEntries(Object.entries(value));
}

const LOCK_USAGE =
  "Usage: npm run eval:lock -- --data <dataset.json> [--lock <lock.json>]\n" +
  "Relative paths are taken from the directory you ran npm in.\n";

describe("eval:lock", () => {
  it("pins Lomet's frozen settings in the lock", () => {
    const { repoRoot } = lockedRepo();
    const written = record(
      JSON.parse(fs.readFileSync(path.join(repoRoot, DEFAULT_LOCK_PATH), "utf8")),
    );
    expect(record(written.config).lomet).toEqual(lometFrozenConfig(icuSegmenter));
  });

  it("writes the lock under eval/locks with the injected time", () => {
    const { repoRoot } = lockedRepo();
    const written = fs.readFileSync(path.join(repoRoot, DEFAULT_LOCK_PATH), "utf8");
    expect(record(JSON.parse(written)).createdAt).toBe("2026-11-26T09:00:00.000Z");
    expect(listFiles(repoRoot)).toEqual([path.join("eval", "locks", "gate1.lock.json")]);
  });

  it("says where it wrote the lock", () => {
    const result = lock(tempDir("repo"), [`--data=${writeDataset()}`]);
    expect(result.stdout).toMatch(
      new RegExp(
        `^Locked the dataset \\(sha256 ${SHA}, 3 questions\\) in eval/locks/gate1\\.lock\\.json\\. Commit it before the first run\\.\\n$`,
      ),
    );
  });

  it("resolves a relative --data path from the directory npm was run in", () => {
    const datasetPath = writeDataset();
    const result = invoke(runLockCommand, {
      repoRoot: tempDir("repo"),
      invocationDir: path.dirname(datasetPath),
      argv: ["--data", path.basename(datasetPath)],
    });
    expect(result.code).toBe(EXIT_OK);
  });

  it("leaves an existing lock for the same dataset, config and harness as it is", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const before = fs.readFileSync(path.join(repoRoot, DEFAULT_LOCK_PATH), "utf8");
    const again = lock(repoRoot, ["--data", datasetPath]);
    expect(again.code).toBe(EXIT_OK);
    expect(again.stdout).toContain("already pins this dataset, config and harness");
    expect(fs.readFileSync(path.join(repoRoot, DEFAULT_LOCK_PATH), "utf8")).toBe(before);
  });

  it("never replaces a lock for a different dataset", () => {
    const { repoRoot } = lockedRepo();
    const before = fs.readFileSync(path.join(repoRoot, DEFAULT_LOCK_PATH), "utf8");
    const other = lock(repoRoot, ["--data", writeDataset(syntheticDataset().slice(0, 1))]);
    expect(other.code).toBe(EXIT_REFUSED);
    expect(other.stderr).toContain("A different lock already exists");
    expect(fs.readFileSync(path.join(repoRoot, DEFAULT_LOCK_PATH), "utf8")).toBe(before);
  });

  it("pins the sha256 of the harness bundle in the lock", () => {
    const { repoRoot } = lockedRepo();
    const written = record(
      JSON.parse(fs.readFileSync(path.join(repoRoot, DEFAULT_LOCK_PATH), "utf8")),
    );
    expect(record(written.harness).bundleSha256).toBe(bundleHash(BUNDLE_DIR));
  });

  it("never replaces a lock made with a different harness bundle", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const other = invoke(runLockCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      bundleDir: fakeBundle({ "run.js": "// edited\n" }),
    });
    expect(other.code).toBe(EXIT_REFUSED);
    expect(other.stderr).toContain("A different lock already exists");
  });

  it("refuses to lock when the harness bundle cannot be hashed", () => {
    const repoRoot = tempDir("repo");
    const bundleDir = path.join(tempDir("bundle"), "absent");
    const result = invoke(runLockCommand, {
      repoRoot,
      argv: ["--data", writeDataset()],
      bundleDir,
    });
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toBe(
      `Could not hash the eval harness at ${bundleDir} (ENOENT). Run npm run eval:build first.\n`,
    );
    expect(listFiles(repoRoot)).toEqual([]);
  });

  it("refuses to lock when a harness source has uncommitted changes", () => {
    const repoRoot = tempDir("repo");
    const result = invoke(runLockCommand, {
      repoRoot,
      argv: ["--data", writeDataset()],
      gitStatus: () => ok(" M eval/baseline/bm25.ts\n"),
    });
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toBe(
      "The harness sources (eval/, src/, scripts/build-eval.mjs, package.json, package-lock.json, tsconfig.json) have 1 uncommitted change, so the lock may not match a commit. Commit or remove it first:\n" +
        "   M eval/baseline/bm25.ts\n",
    );
    expect(listFiles(repoRoot)).toEqual([]);
  });

  it("refuses to lock when src/ has uncommitted changes the bundle may include", () => {
    const repoRoot = tempDir("repo");
    const result = invoke(runLockCommand, {
      repoRoot,
      argv: ["--data", writeDataset()],
      gitStatus: () => ok(" M src/core/sanitize.ts\n M package-lock.json\n"),
    });
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toBe(
      "The harness sources (eval/, src/, scripts/build-eval.mjs, package.json, package-lock.json, tsconfig.json) have 2 uncommitted changes, so the lock may not match a commit. Commit or remove them first:\n" +
        "   M src/core/sanitize.ts\n" +
        "   M package-lock.json\n",
    );
    expect(listFiles(repoRoot)).toEqual([]);
  });

  it("asks git about every harness source before locking", () => {
    const repoRoot = tempDir("repo");
    const asked: [string, CommitScope][] = [];
    invoke(runLockCommand, {
      repoRoot,
      argv: ["--data", writeDataset()],
      gitStatus: (root, scope) => {
        asked.push([root, scope]);
        return ok("");
      },
    });
    expect(asked).toEqual([[repoRoot, "sources"]]);
    expect(COMMIT_PATHSPECS.sources).toEqual([
      "eval/",
      "src/",
      "scripts/build-eval.mjs",
      "package.json",
      "package-lock.json",
      "tsconfig.json",
    ]);
  });

  it("names the harness sources when git fails during a lock", () => {
    const repoRoot = tempDir("repo");
    const result = invoke(runLockCommand, {
      repoRoot,
      argv: ["--data", writeDataset()],
      gitStatus: () => err({ kind: "failed", cause: { code: "ENOENT" } }),
    });
    expect(result.stderr).toBe(
      "Could not run git to check that the harness sources are committed (ENOENT). Run the harness from a git checkout with git on the PATH.\n",
    );
  });

  it("records the esbuild version that built the harness in the lock", () => {
    const { repoRoot } = lockedRepo();
    const written = record(
      JSON.parse(fs.readFileSync(path.join(repoRoot, DEFAULT_LOCK_PATH), "utf8")),
    );
    expect(record(written.harness).esbuildVersion).toBe(ESBUILD);
  });

  it("refuses to write a lock outside eval/locks", () => {
    const repoRoot = tempDir("repo");
    const result = lock(repoRoot, ["--data", writeDataset(), "--lock", "eval/gate1.lock.json"]);
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toBe(
      "Locks live under eval/locks/, so git can show they are committed. Refused: eval/gate1.lock.json\n",
    );
    expect(listFiles(repoRoot)).toEqual([]);
  });

  it("refuses to lock a file that is not in LongMemEval shape", () => {
    const repoRoot = tempDir("repo");
    const datasetPath = path.join(tempDir("data"), "bad.json");
    fs.writeFileSync(datasetPath, '{"questions": []}');
    const result = lock(repoRoot, ["--data", datasetPath]);
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toBe(
      "The dataset is not in LongMemEval shape: $ the top level must be an array of questions.\n",
    );
    expect(listFiles(repoRoot)).toEqual([]);
  });

  it("refuses to lock a file that is not JSON", () => {
    const datasetPath = path.join(tempDir("data"), "bad.json");
    fs.writeFileSync(datasetPath, "{");
    expect(lock(tempDir("repo"), ["--data", datasetPath]).stderr).toBe(
      "The dataset is not valid JSON. Pass the LongMemEval JSON file itself.\n",
    );
  });

  it("reports a dataset path it cannot read, with the error code", () => {
    const missing = path.join(tempDir("data"), "absent.json");
    const result = lock(tempDir("repo"), ["--data", missing]);
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toBe(
      `Could not read the dataset at ${missing} (ENOENT). Check the --data path.\n`,
    );
  });

  it("reports an existing lock that is not valid", () => {
    const repoRoot = tempDir("repo");
    const lockPath = path.join(repoRoot, DEFAULT_LOCK_PATH);
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, "{");
    const result = lock(repoRoot, ["--data", writeDataset()]);
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toBe(`The lock at ${lockPath} is not valid JSON.\n`);
  });

  it("reports a lock it cannot write", () => {
    const repoRoot = tempDir("repo");
    fs.writeFileSync(path.join(repoRoot, "eval"), "a file where a directory should be");
    const result = lock(repoRoot, ["--data", writeDataset()]);
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toMatch(
      /^Could not write the lock at eval\/locks\/gate1\.lock\.json \(E[A-Z]+\)\.\n$/,
    );
  });

  it("asks for --data with a usage line", () => {
    const result = lock(tempDir("repo"), []);
    expect(result.code).toBe(EXIT_USAGE);
    expect(result.stderr).toBe(
      "Give the dataset path with --data. The dataset is never copied into the repo.\n" +
        LOCK_USAGE,
    );
  });

  it("rejects unknown, empty and repeated options", () => {
    const repoRoot = tempDir("repo");
    expect(lock(repoRoot, ["--out", "x"]).stderr).toBe(`Unknown option: --out\n${LOCK_USAGE}`);
    expect(lock(repoRoot, ["--data"]).stderr).toContain("Option --data needs a value.");
    expect(lock(repoRoot, ["--data=a", "--data=b"]).stderr).toContain(
      "Option --data was given more than once.",
    );
  });

  it("strips control characters from what it prints", () => {
    const result = lock(tempDir("repo"), ["--\u001b[31mevil"]);
    expect(result.stderr.split("\n")[0]).toBe("Unknown option: --evil");
  });
});

describe("eval:run", () => {
  it("prints baseline results with the injected time and the lock hashes", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const result = run(repoRoot, ["--data", datasetPath]);
    expect(result.code).toBe(EXIT_OK);
    const document = record(JSON.parse(result.stdout));
    expect(document.generatedAt).toBe("2026-11-26T09:00:00.000Z");
    expect(document.retrievalOnly).toBe(true);
    expect(record(document.lock).datasetSha256).toMatch(new RegExp(`^${SHA}$`));
    expect(Array.isArray(document.results) && record(document.results[0]).retriever).toBe(
      "plain-files",
    );
  });

  it("reports both baselines, plain-files as the floor and bm25 as the claim baseline", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const document = record(JSON.parse(run(repoRoot, ["--data", datasetPath]).stdout));
    const results = Array.isArray(document.results) ? document.results : [];
    expect(results.map((result) => record(result).retriever)).toEqual([
      "plain-files",
      "bm25",
      "lomet",
    ]);
    expect(document.baselines).toEqual({ claim: "bm25", floor: "plain-files" });
  });

  it("finds the bike session through Lomet", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const document = record(JSON.parse(run(repoRoot, ["--data", datasetPath]).stdout));
    const results = Array.isArray(document.results) ? document.results : [];
    const lomet = record(results[2]);
    const questions = Array.isArray(lomet.questions) ? lomet.questions : [];
    const bike = record(questions.find((question) => record(question).id === "q-bike"));
    expect(record(bike.session).recall5).toBe(1);
  });

  it("puts the run metadata into the report", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const document = record(JSON.parse(run(repoRoot, ["--data", datasetPath]).stdout));
    const metadata = record(record(document.report).metadata);
    expect(metadata).toMatchObject({
      generatedAt: "2026-11-26T09:00:00.000Z",
      commit: HEAD,
      node: "v24.0.0-test",
      icu: "test-icu",
      tokenizer: createEvalTokenizer(null).id,
      bundleSha256: bundleHash(BUNDLE_DIR),
    });
    expect(metadata.configSha256).toBe(record(document.lock).configSha256);
  });

  it("records an unknown commit as null instead of refusing", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      readCommit: () => err({ kind: "unresolved", reason: "no HEAD" }),
    });
    expect(result.code).toBe(EXIT_OK);
    const document = record(JSON.parse(result.stdout));
    expect(record(record(document.report).metadata).commit).toBeNull();
    expect(result.stderr).toBe(
      "Could not read the commit from .git (no HEAD), so the report says the commit is unknown.\n",
    );
  });

  it("names the errno code when .git cannot be read", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      readCommit: () => err({ kind: "unreadable", path: "/repo/.git", cause: { code: "EACCES" } }),
    });
    expect(result.stderr).toBe(
      "Could not read the commit from .git (EACCES), so the report says the commit is unknown.\n",
    );
  });

  it("runs with Lomet's search tokenizer, as eval:run does", () => {
    const { tokenizer, config } = gate1SetupWith(icuSegmenter);
    const repoRoot = tempDir("repo");
    const datasetPath = writeDataset();
    expect(
      invoke(runLockCommand, { repoRoot, argv: ["--data", datasetPath], tokenizer, config }).code,
    ).toBe(EXIT_OK);
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      tokenizer,
      config,
    });
    expect(result.code).toBe(EXIT_OK);
    const document = record(JSON.parse(result.stdout));
    expect(record(record(document.report).metadata).tokenizer).toBe(
      "lomet-search-words-v2+th:icu+icu:test-icu",
    );
  });

  it("refuses a report path inside the repo before running anything", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const lockPath = path.join(repoRoot, DEFAULT_LOCK_PATH);
    const lockBefore = fs.readFileSync(lockPath, "utf8");
    let lometQuestions = 0;
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath, "--report", DEFAULT_LOCK_PATH],
      lomet: {
        name: "lomet",
        retrieve: () => {
          lometQuestions++;
          return { sessionIds: [], turnIds: [], contextChars: 0 };
        },
      },
    });
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      "The report goes outside the repo or under eval/data/, so it can never replace a tracked file such as the lock. Refused: eval/locks/gate1.lock.json\n",
    );
    expect(fs.readFileSync(lockPath, "utf8")).toBe(lockBefore);
    expect(lometQuestions).toBe(0);
  });

  it("writes the report under the gitignored eval/data", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const result = run(repoRoot, ["--data", datasetPath, "--report", "eval/data/gate1.md"]);
    expect(result.code).toBe(EXIT_OK);
    expect(fs.existsSync(path.join(repoRoot, "eval", "data", "gate1.md"))).toBe(true);
  });

  it("refuses a report path that is the dataset or the results file", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const datasetBefore = fs.readFileSync(datasetPath);
    const overDataset = run(repoRoot, ["--data", datasetPath, "--report", datasetPath]);
    expect(overDataset.code).toBe(EXIT_REFUSED);
    expect(overDataset.stderr).toBe(
      `The report path is also the dataset or the results path. Refused: ${datasetPath}\n`,
    );
    expect(fs.readFileSync(datasetPath)).toEqual(datasetBefore);
    const outPath = path.join(tempDir("out"), "results.json");
    const overResults = run(repoRoot, [
      "--data",
      datasetPath,
      "--out",
      outPath,
      "--report",
      outPath,
    ]);
    expect(overResults.code).toBe(EXIT_REFUSED);
    expect(fs.existsSync(outPath)).toBe(false);
  });

  it("writes the markdown report and says so on stderr while stdout holds the JSON", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const reportPath = path.join(tempDir("out"), "gate1.md");
    const result = run(repoRoot, ["--data", datasetPath, "--report", reportPath]);
    expect(result.code).toBe(EXIT_OK);
    expect(record(JSON.parse(result.stdout)).kind).toBe("lomet-eval-results");
    expect(result.stderr).toBe(`Wrote the report to ${reportPath}.\n`);
    const markdown = fs.readFileSync(reportPath, "utf8");
    expect(markdown.split("\n")[0]).toBe("# Gate 1 retrieval report");
    expect(markdown).toContain(`| Commit | ${HEAD} |`);
  });

  it("says where it wrote both files on stdout when --out is given", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const outDir = tempDir("out");
    const outPath = path.join(outDir, "results.json");
    const reportPath = path.join(outDir, "gate1.md");
    const result = run(repoRoot, ["--data", datasetPath, "--out", outPath, "--report", reportPath]);
    expect(result.stdout).toBe(
      `Wrote the report to ${reportPath}.\nWrote results to ${outPath}.\n`,
    );
    expect(result.stderr).toBe("");
  });

  it("keeps question ids and dataset text out of the markdown report", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const reportPath = path.join(tempDir("out"), "gate1.md");
    run(repoRoot, ["--data", datasetPath, "--report", reportPath]);
    const markdown = fs.readFileSync(reportPath, "utf8");
    for (const secret of [CANARY, "q-bike", "q-tools", "answer_bike", "painted"]) {
      expect(markdown).not.toContain(secret);
    }
  });

  it("reports a markdown report it cannot write", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const taken = path.join(tempDir("out"), "taken");
    fs.mkdirSync(taken);
    const result = run(repoRoot, ["--data", datasetPath, "--report", taken]);
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toMatch(/^Could not write the report to .*taken \(E[A-Z]+\)\.\n$/);
    // Nothing is printed as if the run had succeeded.
    expect(result.stdout).toBe("");
  });

  it("records the harness bundle hash from the lock in the results", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const document = record(JSON.parse(run(repoRoot, ["--data", datasetPath]).stdout));
    expect(record(document.lock).bundleSha256).toBe(bundleHash(BUNDLE_DIR));
  });

  it("refuses to run when the harness bundle does not match the lock", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const edited = fakeBundle({ "lock.js": "// lock\n", "run.js": "// run, edited\n" });
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      bundleDir: edited,
    });
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      `The eval harness does not match the lock. Expected bundle sha256 ${bundleHash(BUNDLE_DIR)}, got ${bundleHash(edited)}. Nothing was run. Run the harness from the commit that made the lock.\n`,
    );
  });

  it("refuses to run when the harness bundle cannot be hashed", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const bundleDir = path.join(tempDir("bundle"), "absent");
    const result = invoke(runEvalCommand, { repoRoot, argv: ["--data", datasetPath], bundleDir });
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toBe(
      `Could not hash the eval harness at ${bundleDir} (ENOENT). Run npm run eval:build first.\n`,
    );
  });

  it("checks the harness before reading the dataset", () => {
    const { repoRoot } = lockedRepo();
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", path.join(tempDir("data"), "absent.json")],
      bundleDir: fakeBundle({ "run.js": "// edited\n" }),
    });
    expect(result.stderr).toContain("The eval harness does not match the lock.");
    expect(result.stderr).not.toContain("Could not read the dataset");
  });

  it("asks git about eval/ in the repo root", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const asked: [string, CommitScope][] = [];
    invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      gitStatus: (root, scope) => {
        asked.push([root, scope]);
        return ok("");
      },
    });
    expect(asked).toEqual([[repoRoot, "eval"]]);
    expect(COMMIT_PATHSPECS.eval).toEqual(["eval/"]);
  });

  it("names a different esbuild version when the bundle does not match the lock", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const rebuilt = fakeBundle({ "lock.js": "// lock\n", "run.js": "// run, new esbuild\n" });
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      bundleDir: rebuilt,
      esbuildVersion: "0.29.0",
    });
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      `The eval harness does not match the lock. Expected bundle sha256 ${bundleHash(BUNDLE_DIR)}, got ${bundleHash(rebuilt)}. The lock was made with esbuild 0.28.2, but this harness was built with esbuild 0.29.0, which can change the bundle. Nothing was run. Run npm ci from the commit that made the lock, then npm run eval:run again.\n`,
    );
  });

  it("runs when the bundle matches the lock even if the reported esbuild version differs", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      esbuildVersion: "0.29.0",
    });
    expect(result.code).toBe(EXIT_OK);
  });

  it("refuses to run when eval/ has uncommitted changes", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      gitStatus: () => ok("?? eval/locks/gate1.lock.json\n M eval/baseline/bm25.ts\n"),
    });
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      "eval/ has 2 uncommitted changes, so the harness may not match a commit. Commit or remove them first:\n" +
        "  ?? eval/locks/gate1.lock.json\n" +
        "   M eval/baseline/bm25.ts\n",
    );
  });

  it("checks that eval/ is committed before reading the dataset", () => {
    const { repoRoot } = lockedRepo();
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", path.join(tempDir("data"), "absent.json")],
      gitStatus: () => ok("?? eval/scratch.ts\n"),
    });
    expect(result.stderr).toContain("eval/ has 1 uncommitted change");
    expect(result.stderr).not.toContain("Could not read the dataset");
  });

  it("checks the config before reading the dataset", () => {
    const { repoRoot } = lockedRepo();
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", path.join(tempDir("data"), "absent.json")],
      tokenizer: createEvalTokenizer((thaiRun) => [thaiRun]),
    });
    expect(result.stderr).toContain("The eval config does not match the lock.");
    expect(result.stderr).not.toContain("Could not read the dataset");
  });

  it("refuses to run outside the top of the git checkout", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      gitStatus: () => err({ kind: "not-top-level", topLevel: "/elsewhere/repo" }),
    });
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toBe(
      `Run the harness from the top of the git checkout (/elsewhere/repo), not ${repoRoot}.\n`,
    );
  });

  it("refuses to run when git is not on the PATH", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      gitStatus: () => err({ kind: "failed", cause: { code: "ENOENT" } }),
    });
    expect(result.stderr).toBe(
      "Could not run git to check that eval/ is committed (ENOENT). Run the harness from a git checkout with git on the PATH.\n",
    );
  });

  it("refuses a --lock outside eval/locks, which git would not see", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const outside = path.join(tempDir("elsewhere"), "gate1.lock.json");
    fs.copyFileSync(path.join(repoRoot, DEFAULT_LOCK_PATH), outside);
    const result = run(repoRoot, ["--data", datasetPath, "--lock", outside]);
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      `Locks live under eval/locks/, so git can show they are committed. Refused: ${outside}\n`,
    );
  });

  it("refuses a --lock elsewhere in the repo", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const result = run(repoRoot, ["--data", datasetPath, "--lock", "gate1.lock.json"]);
    expect(result.stderr).toBe(
      "Locks live under eval/locks/, so git can show they are committed. Refused: gate1.lock.json\n",
    );
  });

  it("lists at most ten uncommitted paths", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const lines = Array.from({ length: 12 }, (_, index) => `?? eval/new-${String(index)}.ts`);
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      gitStatus: () => ok(`${lines.join("\r\n")}\r\n`),
    });
    const printed = result.stderr.split("\n");
    expect(printed[0]).toContain("eval/ has 12 uncommitted changes");
    expect(printed.slice(1, -1)).toEqual([
      ...lines.slice(0, 10).map((line) => `  ${line}`),
      "  and 2 more",
    ]);
  });

  it("strips control characters from the paths git reports", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      gitStatus: () => ok("?? eval/\u001b[31mred.ts\n"),
    });
    expect(result.stderr.split("\n")).toEqual([
      "eval/ has 1 uncommitted change, so the harness may not match a commit. Commit or remove it first:",
      "  ?? eval/red.ts",
      "",
    ]);
  });

  it("refuses to run when git status fails", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      gitStatus: () =>
        err({ kind: "failed", cause: { status: 128, stderr: "fatal: not a git repository\n" } }),
    });
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toBe(
      "Could not run git to check that eval/ is committed (exit 128: fatal: not a git repository). Run the harness from a git checkout with git on the PATH.\n",
    );
  });

  it("excludes abstention questions from the results", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const result = run(repoRoot, ["--data", datasetPath]);
    expect(result.stdout).not.toContain("q-pet_abs");
    expect(result.stdout).toContain('"abstentionExcluded": 1');
  });

  it("refuses a dataset whose hash does not match the lock", () => {
    const { repoRoot } = lockedRepo();
    const result = run(repoRoot, ["--data", writeDataset(syntheticDataset().slice(0, 2))]);
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(
      new RegExp(
        `^The dataset does not match the lock\\. Expected sha256 ${SHA}, got ${SHA}\\. Nothing was run\\. Pass the dataset file the lock was made from\\.\\n$`,
      ),
    );
  });

  it("checks the dataset hash before parsing the file", () => {
    const { repoRoot } = lockedRepo();
    const broken = path.join(tempDir("data"), "broken.json");
    fs.writeFileSync(broken, "{not json");
    const result = run(repoRoot, ["--data", broken]);
    expect(result.stderr).toContain("The dataset does not match the lock.");
    expect(result.stderr).not.toContain("not valid JSON");
  });

  it("refuses to run when the tokenizer differs from the lock", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      tokenizer: createEvalTokenizer((thaiRun) => [thaiRun]),
    });
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toContain("The eval config does not match the lock.");
  });

  it("refuses to run when the frozen config differs from the lock", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const locked = frozenConfig(createEvalTokenizer(null));
    const smallerBudget: FrozenConfig = {
      ...locked,
      lomet: { ...locked.lomet, budgetTokens: locked.lomet.budgetTokens - 1 },
    };
    let lometQuestions = 0;
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      config: smallerBudget,
      lomet: {
        name: "lomet",
        retrieve: () => {
          lometQuestions++;
          return { sessionIds: [], turnIds: [], contextChars: 0 };
        },
      },
    });
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(
      new RegExp(
        `^The eval config does not match the lock\\. Expected config sha256 ${SHA}, got ${SHA}\\. Nothing was run\\.`,
      ),
    );
    expect(lometQuestions).toBe(0);
  });

  it("refuses to run when the report's bootstrap seed differs from the lock", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const locked = frozenConfig(createEvalTokenizer(null));
    const otherSeed: FrozenConfig = {
      ...locked,
      report: {
        ...locked.report,
        bootstrap: { ...locked.report.bootstrap, seed: locked.report.bootstrap.seed + 1 },
      },
    };
    const result = invoke(runEvalCommand, {
      repoRoot,
      argv: ["--data", datasetPath],
      config: otherSeed,
    });
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toContain("The eval config does not match the lock.");
  });

  it("asks for a lock when there is none", () => {
    const result = run(tempDir("repo"), ["--data", writeDataset()]);
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toBe(
      "No lock at eval/locks/gate1.lock.json. Run npm run eval:lock first.\n",
    );
  });

  it("reports a dataset path it cannot read", () => {
    const { repoRoot } = lockedRepo();
    const missing = path.join(tempDir("data"), "absent.json");
    expect(run(repoRoot, ["--data", missing]).stderr).toBe(
      `Could not read the dataset at ${missing} (ENOENT). Check the --data path.\n`,
    );
  });

  it("reports a lock that is not valid", () => {
    const repoRoot = tempDir("repo");
    const lockPath = path.join(repoRoot, "eval", "locks", "custom.lock.json");
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, '{"lockVersion": 2}');
    const result = run(repoRoot, [
      "--data",
      writeDataset(),
      "--lock",
      "eval/locks/custom.lock.json",
    ]);
    expect(result.stderr).toBe(`The lock at ${lockPath} is not valid: lockVersion must be 1.\n`);
  });

  it("reports a lock path it cannot read", () => {
    const repoRoot = tempDir("repo");
    const lockPath = path.join(repoRoot, "eval", "locks", "a-directory");
    fs.mkdirSync(lockPath, { recursive: true });
    const result = run(repoRoot, ["--data", writeDataset(), "--lock", "eval/locks/a-directory"]);
    expect(result.stderr).toBe(`Could not read the lock at ${lockPath} (EISDIR).\n`);
  });

  it("refuses to write results inside the repo outside eval/data", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const result = run(repoRoot, ["--data", datasetPath, "--out", "results.json"]);
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toBe(
      "Results hold dataset ids, so they go outside the repo or under eval/data/. Refused: results.json\n",
    );
    expect(fs.existsSync(path.join(repoRoot, "results.json"))).toBe(false);
  });

  it("writes results under the gitignored eval/data", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const result = run(repoRoot, ["--data", datasetPath, "--out", "eval/data/results.json"]);
    const outPath = path.join(repoRoot, "eval", "data", "results.json");
    expect(result.stdout).toBe(`Wrote results to ${outPath}.\n`);
    expect(record(JSON.parse(fs.readFileSync(outPath, "utf8"))).kind).toBe("lomet-eval-results");
  });

  it("reports results it cannot write", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const taken = path.join(tempDir("out"), "taken");
    fs.mkdirSync(taken);
    const result = run(repoRoot, ["--data", datasetPath, "--out", taken]);
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toMatch(/^Could not write results to .*taken \(E[A-Z]+\)\.\n$/);
  });

  it("never writes dataset content under the repo", () => {
    const { repoRoot, datasetPath } = lockedRepo();
    const outside = path.join(tempDir("out"), "results.json");
    expect(run(repoRoot, ["--data", datasetPath]).code).toBe(EXIT_OK);
    expect(run(repoRoot, ["--data", datasetPath, "--out", outside]).code).toBe(EXIT_OK);
    const files = listFiles(repoRoot);
    expect(files).toEqual([path.join("eval", "locks", "gate1.lock.json")]);
    for (const file of files) {
      const content = fs.readFileSync(path.join(repoRoot, file), "utf8");
      expect(content).not.toContain(CANARY);
      expect(content).not.toContain("q-bike");
    }
    expect(fs.readFileSync(outside, "utf8")).not.toContain(CANARY);
  });

  it("refuses a locked dataset that is not in LongMemEval shape", () => {
    // eval:lock never locks such a file, so the lock is made by hand here.
    const repoRoot = tempDir("repo");
    const bytes = Buffer.from("[1]");
    const datasetPath = path.join(tempDir("data"), "broken.json");
    fs.writeFileSync(datasetPath, bytes);
    const handMade = createLock({
      datasetFileName: "broken.json",
      dataset: { bytes, sha256: sha256Hex(bytes) },
      questions: [],
      config: frozenConfig(createEvalTokenizer(null)),
      harness: { bundleSha256: bundleHash(BUNDLE_DIR), esbuildVersion: ESBUILD },
      createdAt: NOW,
    });
    fs.mkdirSync(path.join(repoRoot, "eval", "locks"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, DEFAULT_LOCK_PATH), serializeLock(handMade));
    const result = run(repoRoot, ["--data", datasetPath]);
    expect(result.code).toBe(EXIT_REFUSED);
    expect(result.stderr).toBe(
      "The dataset is not in LongMemEval shape: $[0] must be an object.\n",
    );
  });
});
