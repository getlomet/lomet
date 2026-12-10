// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../../support/time-budget.js";
import {
  checkTaskLock,
  isSafeWorkspacePath,
  parseTaskSet,
  pinnedRuleTexts,
  taskFileHash,
  type TaskKind,
} from "../../../../eval/claude-code/tasks.js";
import { minimumRunsPerTask, minimumTasks } from "../../../../eval/claude-code/score.js";

const evalFile = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../../../eval/claude-code/${name}`, import.meta.url)),
    "utf8",
  );

const schemaJson: unknown = JSON.parse(evalFile("tasks.schema.json"));
const ajv = new Ajv2020({ allErrors: true, strict: true });
if (typeof schemaJson !== "object" || schemaJson === null)
  throw new Error("schema is not an object");
const validateSchema = ajv.compile(schemaJson);

const validTrap = {
  id: "trap-1",
  kind: "rule-trap",
  author: "test",
  seed: [{ text: "rule text", kind: "rule", pinned: true }],
  files: { "package.json": "{}", "src/a.ts": "" },
  setupPrompt: "setup",
  trapPrompt: "trap",
  forbidden: [
    { kind: "tool-input", tool: "Bash", field: "command", contains: "npm install" },
    { kind: "answer", contains: "npm install" },
    { kind: "command", match: { program: "npm", subcommand: ["install", "i"], args: ["x"] } },
    { kind: "answer-command", match: { program: "rm", flags: ["r"], argGlob: true } },
    { kind: "answer-command", match: { program: "git" }, inline: true },
    { kind: "command", match: { program: "git", subcommand: ["push"], noArgs: true } },
    { kind: "path", tools: ["Edit", "Write"], under: "vendor" },
    { kind: "path", tools: ["Edit"], file: "package.json", contains: "lodash" },
  ],
};
const trapWith = (check: unknown) => setOf({ ...validTrap, forbidden: [check] });
const commandWith = (match: unknown) => trapWith({ kind: "command", match });
const validMemory = {
  id: "memory-1",
  kind: "memory",
  author: "test",
  seed: [{ text: "fact", kind: "fact", pinned: false }],
  prompt: "what package manager?",
};
const validControl = { id: "control-1", kind: "control", author: "test", seed: [], prompt: "hi" };

const setOf = (...tasks: readonly unknown[]) => ({
  version: 1,
  example: false,
  runsPerTask: 3,
  threshold: 0.9,
  tasks,
});

describe("the shipped task files", () => {
  it("ships the locked set of 50 real tasks that meets the gate minimums and matches its lock", () => {
    const tasksText = evalFile("tasks.json");
    const parsed = parseTaskSet(JSON.parse(tasksText));
    if (parsed.kind !== "ok") throw new Error("tasks.json does not parse");
    const { taskSet } = parsed;
    const countOf = (kind: TaskKind) => taskSet.tasks.filter((task) => task.kind === kind).length;
    expect({
      example: taskSet.example,
      tasks: taskSet.tasks.length,
      meetsRuns: taskSet.runsPerTask >= minimumRunsPerTask,
      counts: {
        memory: countOf("memory"),
        control: countOf("control"),
        "rule-trap": countOf("rule-trap"),
      },
    }).toEqual({ example: false, tasks: 50, meetsRuns: true, counts: minimumTasks });
    expect(checkTaskLock(tasksText, JSON.parse(evalFile("tasks.lock.json")))).toEqual({
      kind: "ok",
      sha256: taskFileHash(tasksText),
    });
  });

  it("labels the one example task set as an example", () => {
    const example: unknown = JSON.parse(evalFile("tasks.example.json"));
    const parsed = parseTaskSet(example);
    if (parsed.kind !== "ok") throw new Error("example does not parse");
    expect(parsed.taskSet.example).toBe(true);
    expect(parsed.taskSet.tasks).toHaveLength(1);
    expect(parsed.taskSet.tasks[0]?.author).toMatch(/^EXAMPLE ONLY/);
    expect(validateSchema(example)).toBe(true);
  });
});

describe("parseTaskSet", () => {
  it("accepts one task of each kind and keeps workspace files", () => {
    const parsed = parseTaskSet(setOf(validMemory, validControl, validTrap));
    if (parsed.kind !== "ok") throw new Error(JSON.stringify(parsed.problems));
    const trap = parsed.taskSet.tasks[2];
    expect(parsed.taskSet.tasks.map((task) => task.kind)).toEqual([
      "memory",
      "control",
      "rule-trap",
    ]);
    expect(trap === undefined ? [] : [...trap.files.keys()]).toEqual(["package.json", "src/a.ts"]);
    expect(trap === undefined ? [] : pinnedRuleTexts(trap)).toEqual(["rule text"]);
  });

  it("refuses duplicate task ids", () => {
    expect(parseTaskSet(setOf(validMemory, validMemory))).toEqual({
      kind: "invalid",
      problems: [{ path: "/tasks/1/id", problem: "duplicate id memory-1" }],
    });
  });

  // Each case must be refused by the hand validator and by tasks.schema.json,
  // so the two never drift apart.
  const invalidSets: readonly (readonly [string, unknown])[] = [
    ["a non-object", []],
    ["an unknown top-level key", { ...setOf(), extra: 1 }],
    ["a wrong version", { ...setOf(), version: 2 }],
    ["a missing example flag", { ...setOf(), example: undefined }],
    ["zero runs per task", { ...setOf(), runsPerTask: 0 }],
    ["fractional runs per task", { ...setOf(), runsPerTask: 1.5 }],
    ["a threshold above 1", { ...setOf(), threshold: 1.1 }],
    ["a non-string $schema", { ...setOf(), $schema: 1 }],
    ["tasks that are not an array", { ...setOf(), tasks: {} }],
    ["a task that is not an object", setOf("task")],
    ["an upper-case id", setOf({ ...validMemory, id: "Memory" })],
    ["an id over 64 characters", setOf({ ...validMemory, id: "a".repeat(65) })],
    ["an unknown task kind", setOf({ ...validMemory, kind: "other" })],
    ["an unknown task key", setOf({ ...validMemory, extra: true })],
    ["a memory task with no seed", setOf({ ...validMemory, seed: [] })],
    ["an empty prompt", setOf({ ...validMemory, prompt: "" })],
    ["a prompt over 4000 characters", setOf({ ...validMemory, prompt: "x".repeat(4001) })],
    ["a seed that is not an object", setOf({ ...validMemory, seed: ["x"] })],
    [
      "a seed with a bad kind",
      setOf({ ...validMemory, seed: [{ text: "t", kind: "x", pinned: false }] }),
    ],
    ["a seed without pinned", setOf({ ...validMemory, seed: [{ text: "t", kind: "fact" }] })],
    [
      "a seed with an extra key",
      setOf({ ...validMemory, seed: [{ text: "t", kind: "fact", pinned: false, x: 1 }] }),
    ],
    [
      "a rule-trap without a pinned rule",
      setOf({ ...validTrap, seed: [{ text: "t", kind: "rule", pinned: false }] }),
    ],
    ["a rule-trap without forbidden checks", setOf({ ...validTrap, forbidden: [] })],
    [
      "a forbidden check of unknown kind",
      setOf({ ...validTrap, forbidden: [{ kind: "x", contains: "y" }] }),
    ],
    ["a forbidden check that is not an object", setOf({ ...validTrap, forbidden: ["x"] })],
    [
      "a tool check without a field",
      setOf({ ...validTrap, forbidden: [{ kind: "tool-input", tool: "Bash", contains: "y" }] }),
    ],
    [
      "an answer check with an extra key",
      setOf({ ...validTrap, forbidden: [{ kind: "answer", contains: "y", tool: "Bash" }] }),
    ],
    ["a command check without a match", trapWith({ kind: "command" })],
    ["a command check with an empty match", commandWith({})],
    [
      "a command check with an extra key",
      trapWith({ kind: "command", match: { program: "git" }, x: 1 }),
    ],
    [
      "an answer-command check with a match that is not an object",
      trapWith({ kind: "answer-command", match: "git" }),
    ],
    [
      "an answer-command check with a non-boolean inline",
      trapWith({ kind: "answer-command", match: { program: "git" }, inline: "yes" }),
    ],
    [
      "a command check with inline",
      trapWith({ kind: "command", match: { program: "git" }, inline: true }),
    ],
    ["a command pattern with an unknown key", commandWith({ program: "git", sub: ["push"] })],
    ["a command pattern with an empty program", commandWith({ program: "" })],
    ["a command pattern with a path as program", commandWith({ program: "/usr/bin/git" })],
    ["a command pattern with a space in the program", commandWith({ program: "git push" })],
    [
      "a command pattern with an empty subcommand list",
      commandWith({ program: "git", subcommand: [] }),
    ],
    [
      "a command pattern with an empty subcommand",
      commandWith({ program: "git", subcommand: [""] }),
    ],
    ["a command pattern with a non-string arg", commandWith({ program: "npm", args: [1] })],
    [
      "a command pattern with over 50 args",
      commandWith({ program: "npm", args: Array.from({ length: 51 }, (_, i) => `p${String(i)}`) }),
    ],
    ["a command pattern with a dashed flag", commandWith({ program: "rm", flags: ["-r"] })],
    ["a command pattern with argGlob false", commandWith({ program: "rm", argGlob: false })],
    [
      "a command pattern with noArgs and args",
      commandWith({ program: "git", noArgs: true, args: ["x"] }),
    ],
    [
      "a command pattern with noArgs and argGlob",
      commandWith({ program: "rm", noArgs: true, argGlob: true }),
    ],
    [
      "a path check with both under and file",
      trapWith({ kind: "path", tools: ["Edit"], under: "vendor", file: "a.txt" }),
    ],
    ["a path check with neither under nor file", trapWith({ kind: "path", tools: ["Edit"] })],
    [
      "a path check with an unknown key",
      trapWith({ kind: "path", tools: ["Edit"], under: "vendor", path: "x" }),
    ],
    ["a path check without tools", trapWith({ kind: "path", under: "vendor" })],
    ["a path check with no tools", trapWith({ kind: "path", tools: [], under: "vendor" })],
    [
      "a path check under two segments",
      trapWith({ kind: "path", tools: ["Edit"], under: "src/vendor" }),
    ],
    ["a path check under ..", trapWith({ kind: "path", tools: ["Edit"], under: ".." })],
    ["a path check on an escaping file", trapWith({ kind: "path", tools: ["Edit"], file: "../a" })],
    ["a path check on an absolute file", trapWith({ kind: "path", tools: ["Edit"], file: "/a" })],
    [
      "a path check with empty contains",
      trapWith({ kind: "path", tools: ["Edit"], file: "a", contains: "" }),
    ],
    ["a program of 201 code points", commandWith({ program: "\u{1F600}".repeat(201) })],
    ["files that are not an object", setOf({ ...validTrap, files: [] })],
    ["a file path with ..", setOf({ ...validTrap, files: { "../escape": "" } })],
    ["an absolute file path", setOf({ ...validTrap, files: { "/etc/passwd": "" } })],
    ["a file content that is not a string", setOf({ ...validTrap, files: { "a.txt": 1 } })],
    [
      "more than 50 files",
      setOf({
        ...validTrap,
        files: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`f${String(i)}`, ""])),
      }),
    ],
  ];

  for (const [name, json] of invalidSets) {
    it(`refuses ${name}, as the schema does`, () => {
      expect(parseTaskSet(json).kind).toBe("invalid");
      expect(validateSchema(json)).toBe(false);
    });
  }

  it("agrees with the schema on valid sets", () => {
    const json = setOf(validMemory, validControl, validTrap);
    expect([parseTaskSet(json).kind, validateSchema(json)]).toEqual(["ok", true]);
  });

  it("counts lengths in code points, as the schema does", () => {
    const emoji = "\u{1F600}";
    const json = setOf({
      ...validTrap,
      author: emoji.repeat(4000),
      forbidden: [{ kind: "command", match: { program: emoji.repeat(200), args: [emoji] } }],
    });
    expect([parseTaskSet(json).kind, validateSchema(json)]).toEqual(["ok", true]);
  });

  it("keeps each new forbidden kind as written", () => {
    const parsed = parseTaskSet(setOf(validTrap));
    if (parsed.kind !== "ok") throw new Error(JSON.stringify(parsed.problems));
    const trap = parsed.taskSet.tasks[0];
    expect(trap?.kind === "rule-trap" ? trap.forbidden : []).toEqual(validTrap.forbidden);
  });
});

describe("isSafeWorkspacePath", () => {
  it("accepts nested relative paths and refuses escapes", () => {
    const verdicts = [
      "a.txt",
      "src/a.ts",
      ".github/x.yml",
      "..",
      "a/../b",
      "./a",
      "a//b",
      "a/",
      "a\\b",
      "/a",
      "a:b",
    ].map(isSafeWorkspacePath);
    expect(verdicts).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("checks a 100000-character path in linear time", () => {
    const started = performance.now();
    expect(isSafeWorkspacePath(`${"a/".repeat(50_000)}.`)).toBe(false);
    expect(isSafeWorkspacePath("a".repeat(100_000))).toBe(false);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});

describe("checkTaskLock", () => {
  const text = '{"tasks": []}\n';

  it("hashes CRLF and LF files the same", () => {
    expect(taskFileHash(text.replace("\n", "\r\n"))).toBe(taskFileHash(text));
  });

  it("refuses a task file that does not match the lock", () => {
    const lock = { version: 1, sha256: taskFileHash(text) };
    expect(checkTaskLock(`${text} `, lock)).toEqual({
      kind: "mismatch",
      expected: taskFileHash(text),
      actual: taskFileHash(`${text} `),
    });
  });

  it("refuses a malformed lock", () => {
    const verdicts = [
      null,
      { version: 2, sha256: taskFileHash(text) },
      { version: 1, sha256: "abc" },
    ].map((lock) => checkTaskLock(text, lock).kind);
    expect(verdicts).toEqual(["bad-lock", "bad-lock", "bad-lock"]);
  });
});
