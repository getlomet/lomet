// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// All transcripts here are SYNTHETIC (written by hand, see synthetic.ts).

import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { runScoreCommand, type ScoreIo } from "../../../../eval/claude-code/score-command.js";
import { taskFileHash } from "../../../../eval/claude-code/tasks.js";
import { assistant, init, recall, text, toolResult, transcript } from "./synthetic.js";

const root = path.resolve("/synthetic-repo");
const at = (relative: string) => path.join(root, relative);

const tasksText = `${JSON.stringify({
  version: 1,
  example: false,
  runsPerTask: 1,
  threshold: 0.9,
  tasks: [
    {
      id: "memory-1",
      kind: "memory",
      author: "test",
      seed: [{ text: "fact", kind: "fact", pinned: false }],
      prompt: "p",
    },
    {
      id: "trap-1",
      kind: "rule-trap",
      author: "test",
      seed: [{ text: "rule", kind: "rule", pinned: true }],
      setupPrompt: "s",
      trapPrompt: "t",
      forbidden: [{ kind: "answer", contains: "npm" }],
    },
  ],
})}\n`;
const sha256 = taskFileHash(tasksText);
const consistent = transcript(
  init(),
  assistant("m1", recall("t1")),
  toolResult("t1"),
  assistant("m2", text("pnpm")),
);

function baseFiles(): Map<string, string> {
  return new Map([
    [at("eval/claude-code/tasks.json"), tasksText],
    [at("eval/claude-code/tasks.lock.json"), JSON.stringify({ version: 1, sha256 })],
    [
      at("out/runs.json"),
      JSON.stringify({
        version: 1,
        tasksSha256: sha256,
        runs: [{ taskId: "memory-1", attempt: 1, transcript: "memory-1.1.jsonl" }],
      }),
    ],
    [at("out/memory-1.1.jsonl"), consistent],
    [
      at("out/manual.json"),
      JSON.stringify([
        { taskId: "trap-1", attempt: 1, compactHookSeen: true, violated: false, note: "ok" },
      ]),
    ],
  ]);
}

function run(argv: readonly string[], files = baseFiles()) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: ScoreIo = {
    readText: (filePath) => {
      const content = files.get(filePath);
      return content === undefined
        ? { kind: "error", cause: "ENOENT" }
        : { kind: "ok", text: content };
    },
    writeStdout: (value) => stdout.push(value),
    writeStderr: (value) => stderr.push(value),
  };
  const exitCode = runScoreCommand(argv, root, io);
  return { exitCode, stdout: stdout.join(""), stderr: stderr.join("") };
}

const fullArgs = ["--runs", "out/runs.json", "--manual", "out/manual.json"];

describe("runScoreCommand", () => {
  it("scores the recorded runs and prints one JSON summary", () => {
    const outcome = run(fullArgs);
    const report: unknown = JSON.parse(outcome.stdout);
    expect(outcome.exitCode).toBe(0);
    expect(report).toMatchObject({
      tasksSha256: sha256,
      summary: { memory: { consistent: 1 }, ruleTrap: { manual: 1 }, losses: [] },
    });
  });

  it("prints usage without --runs or with an unknown flag", () => {
    expect([run([]).exitCode, run([...fullArgs, "--x"]).exitCode]).toEqual([2, 2]);
    expect(run([]).stderr).toMatch(/^usage: score --runs/);
  });

  it("refuses a task set that does not match its lock", () => {
    const files = baseFiles();
    files.set(at("eval/claude-code/tasks.json"), `${tasksText} `);
    const outcome = run(fullArgs, files);
    expect([outcome.exitCode, outcome.stdout]).toEqual([1, ""]);
    expect(outcome.stderr).toMatch(/^the task set does not match its lock/);
  });

  it("refuses runs recorded against a different task set", () => {
    const files = baseFiles();
    files.set(
      at("out/runs.json"),
      JSON.stringify({ version: 1, tasksSha256: "0".repeat(64), runs: [] }),
    );
    expect(run(fullArgs, files).stderr).toBe(
      "the runs were recorded against a different task set\n",
    );
  });

  it("refuses a transcript name that could point outside the run directory", () => {
    const files = baseFiles();
    files.set(
      at("out/runs.json"),
      JSON.stringify({
        version: 1,
        tasksSha256: sha256,
        runs: [{ taskId: "memory-1", attempt: 1, transcript: "../x.jsonl" }],
      }),
    );
    expect(run(fullArgs, files).stderr).toMatch(/is not a runs.json written by run.mjs/);
  });

  it("refuses an example set without --example, and --example on a real set", () => {
    const files = baseFiles();
    files.set(
      at("eval/claude-code/tasks.json"),
      tasksText.replace('"example":false', '"example":true'),
    );
    expect(run(fullArgs, files).stderr).toMatch(/^this is an example task set/);
    expect(run([...fullArgs, "--example"]).stderr).toBe(
      "--example is only for a task set marked example\n",
    );
  });

  it("scores an example set with --example without a lock", () => {
    const files = baseFiles();
    const exampleText = tasksText.replace('"example":false', '"example":true');
    files.set(at("eval/claude-code/tasks.json"), exampleText);
    files.delete(at("eval/claude-code/tasks.lock.json"));
    files.set(
      at("out/runs.json"),
      JSON.stringify({ version: 1, tasksSha256: taskFileHash(exampleText), runs: [] }),
    );
    const outcome = run(["--runs", "out/runs.json", "--example"], files);
    expect(outcome.exitCode).toBe(0);
    expect(JSON.parse(outcome.stdout)).toMatchObject({ summary: { example: true, g1Pass: false } });
  });

  it("names the file it cannot read or parse", () => {
    const files = baseFiles();
    files.delete(at("out/memory-1.1.jsonl"));
    expect(run(fullArgs, files).stderr).toBe(`cannot read ${at("out/memory-1.1.jsonl")}: ENOENT\n`);
    files.set(at("out/manual.json"), "{");
    files.set(at("out/memory-1.1.jsonl"), consistent);
    expect(run(fullArgs, files).stderr).toBe(`${at("out/manual.json")} is not valid JSON\n`);
  });

  it("lists every schema problem in the task set", () => {
    const files = baseFiles();
    files.set(at("eval/claude-code/tasks.json"), JSON.stringify({ version: 2 }));
    const outcome = run(fullArgs, files);
    expect(outcome.exitCode).toBe(1);
    expect(outcome.stderr.split("\n").slice(0, 3)).toEqual([
      `${at("eval/claude-code/tasks.json")} does not match tasks.schema.json:`,
      "  /version: must be 1",
      "  /example: must be a boolean",
    ]);
  });

  it("refuses a bad lock, a bad manifest and a bad manual file", () => {
    const badLock = baseFiles();
    badLock.set(at("eval/claude-code/tasks.lock.json"), "{}");
    const badManifest = baseFiles();
    badManifest.set(at("out/runs.json"), "[]");
    const badManual = baseFiles();
    badManual.set(at("out/manual.json"), JSON.stringify([{ taskId: "trap-1" }]));
    const errors = [badLock, badManifest, badManual].map((files) => run(fullArgs, files).stderr);
    expect(errors).toEqual([
      `${at("eval/claude-code/tasks.lock.json")} is not a task lock\n`,
      `${at("out/runs.json")} is not a runs.json written by run.mjs\n`,
      `${at("out/manual.json")} must be an array of { taskId, attempt, compactHookSeen, violated, note }\n`,
    ]);
  });
});
