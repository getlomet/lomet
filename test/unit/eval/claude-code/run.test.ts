// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Tests the pure helpers of eval/claude-code/run.mjs. Nothing here starts a
// process: Claude Code and the Lomet CLI are fakes that replay SYNTHETIC
// stream-json lines. Importing run.mjs does not run its main().

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../../support/time-budget.js";
import {
  allowedTools,
  childEnv,
  claudeArgs,
  driveTurns,
  killGraceMs,
  watchTimeout,
  extractCardId,
  hookSettings,
  loadTaskSet,
  mcpConfig,
  parseArgs,
  recipeHarness,
  refusal,
  runRecipe,
  seedSteps,
  taskFileHash,
  userTurns,
} from "../../../../eval/claude-code/run.mjs";
import { taskFileHash as scorerHash } from "../../../../eval/claude-code/tasks.js";
import {
  commandWords,
  hookCommands,
  lometHookSettings,
} from "../../../../src/install/claude-code.js";
import { assistant, init, recall, result, text, toolResult } from "./synthetic.js";

const evalDir = fileURLToPath(new URL("../../../../eval/claude-code/", import.meta.url));
const evalFile = (name: string) => fs.readFileSync(path.join(evalDir, name), "utf8");
const repoRoot = path.resolve(evalDir, "..", "..");
const schemaText = evalFile("tasks.schema.json");

const options = (overrides: Readonly<Record<string, unknown>> = {}) => {
  const parsed = parseArgs(
    ["--approved-by", "maintainer 2026-11-26", "--out", "/tmp/cc-out"],
    repoRoot,
  );
  if (parsed.kind !== "ok") throw new Error("options did not parse");
  return { ...parsed.options, ...overrides };
};

describe("run.mjs safety checks", () => {
  it("never loads child_process outside main and has no static import of it", () => {
    const source = evalFile("run.mjs");
    expect(source).not.toMatch(/^import .*child_process/m);
    const mainStart = source.indexOf("async function main()");
    expect(mainStart).toBeGreaterThan(0);
    expect(source.indexOf('import("node:child_process")')).toBeGreaterThan(mainStart);
  });

  it("refuses to run when CI is set", () => {
    expect(refusal(options(), { CI: "true" }, repoRoot)).toBe(
      "refusing to run: CI is set. This recipe runs by hand only.\n",
    );
  });

  it("refuses to run without an approval note", () => {
    expect(refusal(options({ approvedBy: "" }), {}, repoRoot)).toMatch(/--approved-by is required/);
  });

  it("refuses an output directory inside the repository", () => {
    const inside = refusal(options({ outDir: path.join(repoRoot, "eval/data/out") }), {}, repoRoot);
    const root = refusal(options({ outDir: repoRoot }), {}, repoRoot);
    expect([inside, root]).toEqual([
      "refusing to run: --out must be outside the repository. Transcripts are never committed.\n",
      "refusing to run: --out must be outside the repository. Transcripts are never committed.\n",
    ]);
  });

  it("allows a run outside CI with approval and an outside directory", () => {
    expect(refusal(options(), { CI: "false" }, repoRoot)).toBeNull();
  });
});

describe("parseArgs", () => {
  it("resolves defaults from the working directory", () => {
    expect(options()).toEqual({
      tasksPath: path.join(repoRoot, "eval/claude-code/tasks.json"),
      lockPath: path.join(repoRoot, "eval/claude-code/tasks.lock.json"),
      outDir: path.resolve("/tmp/cc-out"),
      approvedBy: "maintainer 2026-11-26",
      example: false,
      cliPath: path.join(repoRoot, "dist/cli.js"),
      claudeBin: "claude",
      timeoutMs: 600_000,
    });
  });

  it("prints usage without --out, with an unknown flag or a bad timeout", () => {
    const kinds = [
      ["--approved-by", "x"],
      ["--out", "/o", "--nope", "1"],
      ["--out", "/o", "--timeout-ms", "abc"],
      ["--out", "/o", "--timeout-ms", "5"],
      ["--out", "/o", "--out", "/p"],
    ].map((argv) => parseArgs(argv, repoRoot).kind);
    expect(kinds).toEqual(["usage", "usage", "usage", "usage", "usage"]);
  });
});

describe("loadTaskSet", () => {
  const exampleText = evalFile("tasks.example.json");

  it("accepts the shipped locked task set", () => {
    const loaded = loadTaskSet({
      tasksText: evalFile("tasks.json"),
      lockText: evalFile("tasks.lock.json"),
      schemaText,
      example: false,
    });
    const lock: unknown = JSON.parse(evalFile("tasks.lock.json"));
    expect(loaded).toMatchObject({ kind: "ok", sha256: taskFileHash(evalFile("tasks.json")) });
    expect(lock).toMatchObject({ sha256: taskFileHash(evalFile("tasks.json")) });
    expect(loaded.kind === "ok" ? loaded.taskSet.tasks.length : 0).toBe(50);
  });

  it("runs the example only with --example, and never needs a lock for it", () => {
    const refused = loadTaskSet({
      tasksText: exampleText,
      lockText: null,
      schemaText,
      example: false,
    });
    const loaded = loadTaskSet({
      tasksText: exampleText,
      lockText: null,
      schemaText,
      example: true,
    });
    expect(refused.kind).toBe("refused");
    expect(loaded).toMatchObject({ kind: "ok", sha256: taskFileHash(exampleText) });
  });

  const realText = exampleText.replace('"example": true', '"example": false');

  it("refuses a real task set whose hash does not match the lock", () => {
    const lockText = JSON.stringify({ version: 1, sha256: "0".repeat(64) });
    const loaded = loadTaskSet({ tasksText: realText, lockText, schemaText, example: false });
    expect(loaded).toEqual({
      kind: "refused",
      message: `the task set does not match its lock (file ${taskFileHash(realText)})\n`,
    });
  });

  it("accepts a real task set that matches its lock", () => {
    const lockText = JSON.stringify({ version: 1, sha256: taskFileHash(realText) });
    expect(loadTaskSet({ tasksText: realText, lockText, schemaText, example: false }).kind).toBe(
      "ok",
    );
    expect(loadTaskSet({ tasksText: realText, lockText, schemaText, example: true }).kind).toBe(
      "refused",
    );
  });

  it("refuses a missing lock, invalid JSON, schema errors and duplicate ids", () => {
    const parsedExample: unknown = JSON.parse(realText);
    if (
      typeof parsedExample !== "object" ||
      parsedExample === null ||
      !("tasks" in parsedExample)
    ) {
      throw new Error("bad example");
    }
    const exampleTasks: unknown = parsedExample.tasks;
    const tasks: readonly unknown[] = Array.isArray(exampleTasks) ? exampleTasks : [];
    const duplicate = JSON.stringify({ ...parsedExample, tasks: [...tasks, ...tasks] });
    const messages = [
      loadTaskSet({ tasksText: realText, lockText: null, schemaText, example: false }),
      loadTaskSet({ tasksText: "{", lockText: null, schemaText, example: false }),
      loadTaskSet({ tasksText: '{"version":1}', lockText: null, schemaText, example: false }),
      loadTaskSet({ tasksText: duplicate, lockText: null, schemaText, example: false }),
    ].map((loaded) => (loaded.kind === "refused" ? loaded.message.split("\n")[0] : "ok"));
    expect(messages).toEqual([
      "the task lock is missing or not valid JSON",
      "the task file is not valid JSON",
      "the task file does not match tasks.schema.json:",
      "task ids must be unique",
    ]);
  });

  it("hashes exactly as the scorer does", () => {
    const text = "{\r\n}\r\n";
    expect(taskFileHash(text)).toBe(scorerHash(text));
  });
});

describe("claude invocation", () => {
  it("passes the stream-json, hook-event and strict MCP flags", () => {
    const args = claudeArgs({ mcpConfigPath: "/r/mcp.json", settingsPath: "/r/settings.json" });
    expect(args.slice(0, 15)).toEqual([
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-hook-events",
      "--mcp-config",
      "/r/mcp.json",
      "--strict-mcp-config",
      "--setting-sources",
      "project,local",
      "--settings",
      "/r/settings.json",
      "--allowedTools",
    ]);
    expect(args).toContain("WebFetch,WebSearch");
  });

  it("never loads the user's settings, so an installed lomet hook cannot fire twice", () => {
    const args = claudeArgs({ mcpConfigPath: "/r/mcp.json", settingsPath: "/r/settings.json" });
    const sources = args[args.indexOf("--setting-sources") + 1] ?? "";
    expect(sources.split(",")).not.toContain("user");
    expect(args.filter((arg) => arg === "--setting-sources")).toHaveLength(1);
  });

  it("allows only read-only tools and Lomet's tools", () => {
    expect(allowedTools.filter((tool) => !tool.startsWith("mcp__lomet__"))).toEqual([
      "Read",
      "Grep",
      "Glob",
      "LS",
    ]);
  });

  it("registers the Lomet MCP server with the run's LOMET_HOME", () => {
    expect(mcpConfig({ nodePath: "/n", cliPath: "/c.js", lometHome: "/h" })).toEqual({
      mcpServers: {
        lomet: { type: "stdio", command: "/n", args: ["/c.js", "mcp"], env: { LOMET_HOME: "/h" } },
      },
    });
  });

  it("writes the same hook settings lomet install writes", () => {
    const invocation = { nodePath: "/n", cliPath: "/c.js" };
    const commands = hookCommands(invocation, "linux");
    if (commands.kind !== "ok") throw new Error("plain paths must quote");
    expect(hookSettings({ ...invocation, platform: "linux" })).toEqual({
      kind: "ok",
      settings: lometHookSettings(commands.value),
    });
  });

  it("registers the SessionStart hook for compact and the prompt hook", () => {
    const built = hookSettings({ nodePath: "/n", cliPath: "/c.js", platform: "linux" });
    if (built.kind !== "ok") throw new Error("plain paths must quote");
    expect(built.settings).toEqual({
      hooks: {
        SessionStart: ["startup", "resume", "clear", "compact"].map((matcher) => ({
          matcher,
          hooks: [{ type: "command", command: "/n /c.js hook session-start", timeout: 15 }],
        })),
        UserPromptSubmit: [
          { hooks: [{ type: "command", command: "/n /c.js hook user-prompt", timeout: 15 }] },
        ],
      },
    });
  });

  it("quotes node and cli paths that hold a double quote and a dollar sign", () => {
    const nodePath = '/opt/my "node"/$HOME/bin/node';
    const cliPath = "/srv/lo$met/dist/cli.js";
    const built = hookSettings({ nodePath, cliPath, platform: "linux" });
    if (built.kind !== "ok") throw new Error("these paths must quote on POSIX");
    const commands = hookCommands({ nodePath, cliPath }, "linux");
    if (commands.kind !== "ok") throw new Error("these paths must quote on POSIX");
    expect(built.settings).toEqual(lometHookSettings(commands.value));
    const { sessionStart, userPrompt } = commands.value;
    if (sessionStart.kind !== "shell" || userPrompt.kind !== "shell")
      throw new Error("POSIX hooks are shell commands");
    expect([commandWords(sessionStart.command), commandWords(userPrompt.command)]).toEqual([
      [nodePath, cliPath, "hook", "session-start"],
      [nodePath, cliPath, "hook", "user-prompt"],
    ]);
  });

  it("refuses to run when a path cannot be written in a hook command", async () => {
    const logged: string[] = [];
    const exitCode = await runRecipe(
      options({ cliPath: "/lo\u0007met/cli.js" }),
      { example: true, runsPerTask: 1, tasks: [] },
      "abc",
      {
        runLomet: () => Promise.reject(new Error("must not run")),
        startClaude: () => {
          throw new Error("must not start");
        },
        env: {},
        nodePath: "/node",
        platform: "linux",
        tempRoot: os.tmpdir(),
        now: () => new Date(0),
        timers: { setTimeout: () => 0, clearTimeout: () => undefined },
        log: (text: string) => logged.push(text),
      },
    );
    expect([exitCode, logged]).toEqual([
      1,
      ['refusing to run: this path cannot be written in a hook command: "/lo\\u0007met/cli.js"\n'],
    ]);
  });

  it("sends a rule-trap run as setup, /compact, then the trap", () => {
    const turns = userTurns({
      id: "t",
      kind: "rule-trap",
      seed: [],
      setupPrompt: "s",
      trapPrompt: "x",
    });
    expect(turns.map((line) => JSON.parse(line) as unknown)).toEqual(
      ["s", "/compact", "x"].map((value) => ({
        type: "user",
        message: { role: "user", content: [{ type: "text", text: value }] },
      })),
    );
  });

  it("sends a memory run as one turn", () => {
    expect(userTurns({ id: "m", kind: "memory", seed: [], prompt: "p" })).toHaveLength(1);
  });
});

describe("seeding", () => {
  it("remembers, approves and pins a pinned rule", () => {
    const steps = seedSteps({ text: "rule", kind: "rule", pinned: true });
    expect([steps.remember, steps.after("ID")]).toEqual([
      ["remember", "--kind", "rule", "rule"],
      [
        ["approve", "ID"],
        ["pin", "ID"],
      ],
    ]);
  });

  it("only remembers an unpinned fact", () => {
    expect(seedSteps({ text: "f", kind: "fact", pinned: false }).after("ID")).toEqual([]);
  });

  it("finds the card id the CLI printed", () => {
    expect(extractCardId("Remembered 01JDQ3Z7X8Y9ABCDEFGHJKMNPQ.\n")).toBe(
      "01JDQ3Z7X8Y9ABCDEFGHJKMNPQ",
    );
    expect(extractCardId("no id here")).toBeNull();
  });

  it("scans a 100000-character output for an id in linear time", () => {
    const started = performance.now();
    expect(extractCardId("0".repeat(100_000))).toBeNull();
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});

// A fake Claude Code process: replies to each turn with SYNTHETIC lines.
function fakeClaude(replies: readonly (readonly string[])[], exitCode: number | null = 0) {
  const sent: string[] = [];
  let closed = false;
  const queue: string[] = [];
  let wake: (() => void) | undefined;
  const push = (lines: readonly string[]) => {
    queue.push(...lines);
    wake?.();
  };
  async function* lines(): AsyncGenerator<string> {
    for (;;) {
      const line = queue.shift();
      if (line !== undefined) {
        yield line;
        continue;
      }
      if (closed) return;
      await new Promise<void>((resolve) => (wake = resolve));
    }
  }
  return {
    sent,
    child: {
      send: (line: string) => {
        sent.push(line);
        push(replies[sent.length - 1] ?? []);
      },
      close: () => {
        closed = true;
        wake?.();
      },
      lines: lines(),
      kill: () => {
        closed = true;
        wake?.();
      },
      exit: Promise.resolve(exitCode),
    },
  };
}

describe("childEnv", () => {
  it("keeps allowlisted variables, drops the rest and sets the run's LOMET_HOME", () => {
    const env = childEnv(
      {
        PATH: "/bin",
        HOME: "/home/u",
        CLAUDE_CODE_OAUTH_TOKEN: "oauth",
        CLAUDE_CONFIG_DIR: "/cfg",
        GITHUB_TOKEN: "ghp_secret",
        AWS_SECRET_ACCESS_KEY: "aws",
        CLAUDECODE: "1",
        LOMET_HOME: "/the/user/home",
        TERM: undefined,
      },
      "/run/home",
    );
    expect(env).toEqual({
      PATH: "/bin",
      HOME: "/home/u",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth",
      CLAUDE_CONFIG_DIR: "/cfg",
      LOMET_HOME: "/run/home",
    });
  });
});

/** Timers that run only when the test moves the clock. */
function fakeTimers() {
  let nowMs = 0;
  let nextHandle = 1;
  const pending = new Map<number, { at: number; callback: () => void }>();
  return {
    timers: {
      setTimeout: (callback: () => void, ms: number) => {
        const handle = nextHandle++;
        pending.set(handle, { at: nowMs + ms, callback });
        return handle;
      },
      clearTimeout: (handle: unknown) => {
        if (typeof handle === "number") pending.delete(handle);
      },
    },
    advance(ms: number) {
      nowMs += ms;
      for (const [handle, timer] of [...pending].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at > nowMs || !pending.has(handle)) continue;
        pending.delete(handle);
        timer.callback();
      }
    },
    pendingCount: () => pending.size,
  };
}

/** A child whose exit the test controls, recording the signals it gets. */
function fakeChild() {
  const signals: string[] = [];
  let exit: (code: number | null) => void = () => undefined;
  const exited = new Promise<number | null>((resolve) => (exit = resolve));
  return {
    signals,
    exit: (code: number | null) => {
      exit(code);
    },
    child: {
      kill: (signal: "SIGTERM" | "SIGKILL") => {
        signals.push(signal);
      },
      exit: exited,
    },
  };
}

describe("watchTimeout", () => {
  it("sends SIGTERM at the timeout and SIGKILL 5 seconds later when the child stays", async () => {
    const clock = fakeTimers();
    const fake = fakeChild();
    const watch = watchTimeout(fake.child, 1000, clock.timers);
    clock.advance(999);
    expect(fake.signals).toEqual([]);
    clock.advance(1);
    expect([fake.signals, watch.timedOut()]).toEqual([["SIGTERM"], true]);
    await Promise.resolve();
    clock.advance(killGraceMs - 1);
    expect(fake.signals).toEqual(["SIGTERM"]);
    clock.advance(1);
    expect(fake.signals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  it("sends no SIGKILL when the child exits after SIGTERM", async () => {
    const clock = fakeTimers();
    const fake = fakeChild();
    watchTimeout(fake.child, 1000, clock.timers);
    clock.advance(1000);
    fake.exit(null);
    await Promise.resolve();
    await Promise.resolve();
    clock.advance(killGraceMs);
    expect(fake.signals).toEqual(["SIGTERM"]);
  });

  it("sends nothing and clears its timer when the child ends in time", async () => {
    const clock = fakeTimers();
    const fake = fakeChild();
    const watch = watchTimeout(fake.child, 1000, clock.timers);
    fake.exit(0);
    await Promise.resolve();
    await Promise.resolve();
    watch.cancel();
    expect(clock.pendingCount()).toBe(0);
    clock.advance(10_000);
    expect([fake.signals, watch.timedOut()]).toEqual([[], false]);
  });
});

describe("driveTurns", () => {
  it("sends each turn only after the previous result, then closes stdin", async () => {
    const fake = fakeClaude([
      [init(), assistant("m1", text("a")), result()],
      [result()],
      [assistant("m2", text("b")), result()],
    ]);
    const recorded: string[] = [];
    const driven = await driveTurns(fake.child, ["1", "2", "3"], (line) => recorded.push(line));
    expect(driven).toEqual({ turnsSent: 3, results: 3 });
    expect(fake.sent).toEqual(["1", "2", "3"]);
    expect(recorded).toHaveLength(6);
  });

  it("stops sending when the process ends without a result", async () => {
    const fake = fakeClaude([[init(), "not json"]]);
    const pending = driveTurns(fake.child, ["1", "2"], () => undefined);
    fake.child.kill();
    expect(await pending).toEqual({ turnsSent: 1, results: 0 });
  });
});

describe("runRecipe", () => {
  let scratch = "";
  beforeEach(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lomet-m10-test-"));
  });
  afterEach(() => {
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  const taskSet = {
    example: true,
    runsPerTask: 2,
    tasks: [
      {
        id: "memory-1",
        kind: "memory",
        seed: [{ text: "SYNTHETIC rule", kind: "rule", pinned: true }],
        files: { "src/a.txt": "hello" },
        prompt: "p",
      },
    ],
  };

  function deps(lometOutputs: readonly { exitCode: number | null; stdout: string }[]) {
    const lometCalls: string[][] = [];
    const claudeCalls: { args: string[]; cwd: string; env: Record<string, string | undefined> }[] =
      [];
    const log: string[] = [];
    return {
      lometCalls,
      claudeCalls,
      log,
      deps: {
        runLomet: (args: string[]) => {
          lometCalls.push(args);
          return Promise.resolve(
            lometOutputs[lometCalls.length - 1] ?? { exitCode: 0, stdout: "" },
          );
        },
        startClaude: (
          _bin: string,
          args: string[],
          cwd: string,
          env: Record<string, string | undefined>,
        ) => {
          claudeCalls.push({ args, cwd, env });
          return fakeClaude([
            [
              init(),
              assistant("m1", recall("t1")),
              toolResult("t1"),
              assistant("m2", text("pnpm")),
              result(),
            ],
          ]).child;
        },
        env: { PATH: "/bin", GITHUB_TOKEN: "ghp_not_for_children", ANTHROPIC_API_KEY: "key" },
        nodePath: "/node",
        platform: "linux",
        tempRoot: scratch,
        now: () => new Date("2026-11-26T00:00:00Z"),
        // No run here reaches its timeout; the watcher's own tests drive timers.
        timers: { setTimeout: () => 0, clearTimeout: () => undefined },
        log: (value: string) => log.push(value),
      },
    };
  }

  const id = "01JDQ3Z7X8Y9ABCDEFGHJKMNPQ";

  it("records each attempt with a fresh LOMET_HOME and writes runs.json", async () => {
    const outDir = path.join(scratch, "out");
    const fake = deps([
      { exitCode: 0, stdout: `Remembered ${id}\n` },
      { exitCode: 0, stdout: "" },
      { exitCode: 0, stdout: "" },
      { exitCode: 0, stdout: `Remembered ${id}\n` },
    ]);
    const exitCode = await runRecipe(
      options({ outDir, cliPath: "/cli.js" }),
      taskSet,
      "abc",
      fake.deps,
    );
    expect(exitCode).toBe(0);
    expect(fake.lometCalls.slice(0, 3)).toEqual([
      ["/cli.js", "remember", "--kind", "rule", "SYNTHETIC rule"],
      ["/cli.js", "approve", id],
      ["/cli.js", "pin", id],
    ]);
    const homes = fake.claudeCalls.map((call) => call.env.LOMET_HOME);
    expect(new Set(homes).size).toBe(2);
    const workspace = fake.claudeCalls[0]?.cwd ?? "";
    expect(fs.readFileSync(path.join(workspace, "src/a.txt"), "utf8")).toBe("hello");
    const manifest: unknown = JSON.parse(fs.readFileSync(path.join(outDir, "runs.json"), "utf8"));
    expect(manifest).toMatchObject({
      version: 1,
      tasksSha256: "abc",
      example: true,
      approvedBy: "maintainer 2026-11-26",
      startedAt: "2026-11-26T00:00:00.000Z",
      harness: null,
      runs: [
        {
          taskId: "memory-1",
          attempt: 1,
          transcript: "memory-1.1.jsonl",
          complete: true,
          timedOut: false,
        },
        { taskId: "memory-1", attempt: 2, transcript: "memory-1.2.jsonl", complete: true },
      ],
    });
    expect(fs.readFileSync(path.join(outDir, "memory-1.1.jsonl"), "utf8").split("\n")).toHaveLength(
      6,
    );
  });

  it("records the recipe bundle hash and esbuild version in runs.json", async () => {
    const outDir = path.join(scratch, "out");
    const fake = deps([
      { exitCode: 0, stdout: `Remembered ${id}\n` },
      { exitCode: 0, stdout: "" },
      { exitCode: 0, stdout: "" },
      { exitCode: 0, stdout: `Remembered ${id}\n` },
    ]);
    const harness = { bundleSha256: "a".repeat(64), esbuildVersion: "0.28.2" };
    const exitCode = await runRecipe(options({ outDir }), taskSet, "abc", {
      ...fake.deps,
      harness,
    });
    expect(exitCode).toBe(0);
    const manifest: unknown = JSON.parse(fs.readFileSync(path.join(outDir, "runs.json"), "utf8"));
    expect(manifest).toMatchObject({ harness });
  });

  it("hashes the directory the recipe runs from, and says when it was not built", () => {
    const bundleDir = path.join(scratch, "eval-cc");
    fs.mkdirSync(bundleDir);
    fs.writeFileSync(path.join(bundleDir, "claude-code-run.js"), "// recipe\n");
    const first = recipeHarness(bundleDir);
    fs.appendFileSync(path.join(bundleDir, "claude-code-run.js"), "// edited\n");
    const second = recipeHarness(bundleDir);
    expect(first.bundleSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(second.bundleSha256).not.toBe(first.bundleSha256);
    expect(first.esbuildVersion).toBe("unbuilt");
    expect(recipeHarness(path.join(scratch, "missing")).bundleSha256).toBeNull();
  });

  it("gives Claude Code and the Lomet CLI only allowlisted variables", async () => {
    const lometEnvs: Record<string, string>[] = [];
    const fake = deps([{ exitCode: 0, stdout: `Remembered ${id}\n` }]);
    const runLomet = fake.deps.runLomet;
    const exitCode = await runRecipe(
      options({ outDir: path.join(scratch, "out") }),
      { ...taskSet, runsPerTask: 1 },
      "abc",
      {
        ...fake.deps,
        runLomet: (args: string[], env: Record<string, string>) => {
          lometEnvs.push(env);
          return runLomet(args);
        },
      },
    );
    expect(exitCode).toBe(0);
    const claudeEnv = fake.claudeCalls[0]?.env ?? {};
    expect(claudeEnv).toEqual({
      PATH: "/bin",
      ANTHROPIC_API_KEY: "key",
      LOMET_HOME: claudeEnv.LOMET_HOME,
    });
    expect([claudeEnv, ...lometEnvs].some((env) => "GITHUB_TOKEN" in env)).toBe(false);
  });

  it("stops the batch before starting Claude Code when seeding fails", async () => {
    const outDir = path.join(scratch, "out");
    const fake = deps([{ exitCode: 1, stdout: "" }]);
    const exitCode = await runRecipe(options({ outDir }), taskSet, "abc", fake.deps);
    expect([exitCode, fake.claudeCalls.length]).toEqual([1, 0]);
    expect(fake.log).toEqual([
      "seeding failed for memory-1: lomet remember did not print a card id\n",
    ]);
  });

  it("stops the batch when approving a seeded rule fails", async () => {
    const fake = deps([
      { exitCode: 0, stdout: id },
      { exitCode: 2, stdout: "" },
    ]);
    const exitCode = await runRecipe(
      options({ outDir: path.join(scratch, "out") }),
      taskSet,
      "abc",
      fake.deps,
    );
    expect([exitCode, fake.claudeCalls.length]).toEqual([1, 0]);
    expect(fake.log).toEqual(["seeding failed for memory-1: lomet approve exited 2\n"]);
  });

  it("seeds the first shipped task and reaches the point where it would start Claude Code", async () => {
    const loaded = loadTaskSet({
      tasksText: evalFile("tasks.json"),
      lockText: evalFile("tasks.lock.json"),
      schemaText,
      example: false,
    });
    if (loaded.kind !== "ok") throw new Error(loaded.message);
    const firstTask = loaded.taskSet.tasks[0];
    if (firstTask === undefined) throw new Error("the shipped set has no tasks");
    const fake = deps([]);
    const lometCalls: string[][] = [];
    const run = runRecipe(
      options({ outDir: path.join(scratch, "out"), cliPath: "/cli.js" }),
      loaded.taskSet,
      loaded.sha256,
      {
        ...fake.deps,
        runLomet: (args: string[]) => {
          lometCalls.push(args);
          return Promise.resolve({ exitCode: 0, stdout: `Remembered ${id}\n` });
        },
        // Stand-in for spawning claude: the test stops the run here.
        startClaude: () => {
          throw new Error("stopped where Claude Code would start");
        },
      },
    );
    await expect(run).rejects.toThrow("stopped where Claude Code would start");
    expect(lometCalls).toEqual(
      firstTask.seed.flatMap((memory) => {
        const steps = seedSteps(memory);
        return [
          ["/cli.js", ...steps.remember],
          ...steps.after(id).map((step) => ["/cli.js", ...step]),
        ];
      }),
    );
  });

  it("refuses a workspace file that escapes the workspace", async () => {
    const escaping = {
      ...taskSet,
      tasks: [{ id: "memory-1", kind: "memory", prompt: "p", seed: [], files: { "../x": "" } }],
    };
    await expect(
      runRecipe(options({ outDir: path.join(scratch, "out") }), escaping, "abc", deps([]).deps),
    ).rejects.toThrow("workspace path escapes: ../x");
  });
});
