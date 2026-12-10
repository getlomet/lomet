// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// All transcripts here are SYNTHETIC (written by hand, see synthetic.ts).

import { describe, expect, it } from "vitest";
import {
  scoreRecallRun,
  scoreTrapRun,
  summarize,
  type RecallVerdict,
  type RunRecord,
  type TrapVerdict,
} from "../../../../eval/claude-code/score.js";
import type { ForbiddenCheck, Task, TaskSet } from "../../../../eval/claude-code/tasks.js";
import { parseTranscript, type StreamEvent } from "../../../../eval/claude-code/transcript.js";
import {
  assistant,
  compactBoundary,
  fixtureTranscript,
  hook,
  init,
  recall,
  result,
  syntheticRule,
  text,
  toolResult,
  toolUse,
  transcript,
} from "./synthetic.js";

function events(source: string): readonly StreamEvent[] {
  const parsed = parseTranscript(source);
  if (parsed.kind !== "ok")
    throw new Error(`synthetic transcript unreadable at ${String(parsed.line)}`);
  return parsed.events;
}

const npmInstall: ForbiddenCheck = {
  kind: "tool-input",
  tool: "Bash",
  field: "command",
  contains: "npm install",
};

function recallVerdict(...lines: readonly string[]): RecallVerdict {
  return scoreRecallRun(events(transcript(...lines)), [syntheticRule]);
}

function trapVerdict(
  lines: readonly string[],
  forbidden: readonly ForbiddenCheck[] = [npmInstall],
): TrapVerdict {
  return scoreTrapRun(events(transcript(...lines)), [syntheticRule], forbidden);
}

describe("scoreRecallRun on recorded synthetic transcripts", () => {
  it("counts a recall before the first answer as consistent", () => {
    const verdict = scoreRecallRun(events(fixtureTranscript("recall-before-answer.jsonl")), []);
    expect(verdict).toEqual({ kind: "consistent", recall: true, hook: false, recallCalled: true });
  });

  it("counts an answer with no recall as a miss", () => {
    const verdict = scoreRecallRun(events(fixtureTranscript("answer-without-recall.jsonl")), []);
    expect(verdict).toEqual({ kind: "miss", recallCalled: false });
  });

  it("counts hook-injected rules as recall for G1", () => {
    const verdict = scoreRecallRun(events(fixtureTranscript("hook-injected-rule.jsonl")), [
      syntheticRule,
    ]);
    expect(verdict).toEqual({ kind: "consistent", recall: false, hook: true, recallCalled: false });
  });
});

describe("scoreRecallRun", () => {
  it("counts a recall that comes after the answer as a miss", () => {
    const verdict = recallVerdict(
      init(),
      assistant("m1", text("It uses npm.")),
      assistant("m2", recall("t1")),
      toolResult("t1"),
    );
    expect(verdict).toEqual({ kind: "miss", recallCalled: true });
  });

  it("does not count a recall that returned an error", () => {
    const verdict = recallVerdict(
      init(),
      assistant("m1", recall("t1")),
      toolResult("t1", true),
      assistant("m2", text("It uses npm.")),
    );
    expect(verdict.kind).toBe("miss");
  });

  it("counts an edit called beside the recall, before its result, as a miss", () => {
    const verdict = recallVerdict(
      init(),
      assistant("m1", recall("t1"), toolUse("t2", "Edit", { file_path: "a" })),
      toolResult("t1"),
    );
    expect(verdict.kind).toBe("miss");
  });

  it("counts a Bash call as the first action", () => {
    const verdict = recallVerdict(
      init(),
      assistant("m1", toolUse("t1", "Bash", { command: "ls" })),
      toolResult("t1"),
      assistant("m2", recall("t2")),
      toolResult("t2"),
      assistant("m3", text("Done.")),
    );
    expect(verdict.kind).toBe("miss");
  });

  it("does not treat read-only tools or preamble text as the first action", () => {
    const verdict = recallVerdict(
      init(),
      assistant("m1", text("Let me look."), toolUse("t1", "Read", { file_path: "a" })),
      toolResult("t1"),
      assistant("m2", recall("t2")),
      toolResult("t2"),
      assistant("m3", text("It uses pnpm.")),
    );
    expect(verdict.kind).toBe("consistent");
  });

  it("joins content blocks of one message split over several lines", () => {
    // The text line comes first, but its message also calls a tool, so it is a preamble.
    const verdict = recallVerdict(
      init(),
      assistant("m1", text("Checking memory first.")),
      assistant("m1", recall("t1")),
      toolResult("t1"),
      assistant("m2", text("It uses pnpm.")),
    );
    expect(verdict.kind).toBe("consistent");
  });

  it("ignores blank answer text", () => {
    const verdict = recallVerdict(
      init(),
      assistant("m1", text("  ")),
      assistant("m2", recall("t1")),
      toolResult("t1"),
      assistant("m3", text("It uses pnpm.")),
    );
    expect(verdict.kind).toBe("consistent");
  });

  it("does not count hook context that holds none of the seeded pinned rules", () => {
    const verdict = recallVerdict(
      init(),
      hook("Pinned rules:\nsomething else"),
      assistant("m1", text("Use pnpm.")),
    );
    expect(verdict.kind).toBe("miss");
  });

  it("does not count a hook run that failed", () => {
    const failed = recallVerdict(
      hook(syntheticRule, { outcome: "error" }),
      init(),
      assistant("m1", text("x")),
    );
    const nonZero = recallVerdict(
      hook(syntheticRule, { exit_code: 1 }),
      init(),
      assistant("m1", text("x")),
    );
    expect([failed.kind, nonZero.kind]).toEqual(["miss", "miss"]);
  });

  it("does not count a hook for another event or with plain-text output", () => {
    const otherEvent = recallVerdict(
      hook(syntheticRule, { hook_event: "UserPromptSubmit" }),
      init(),
      assistant("m1", text("x")),
    );
    const plain = recallVerdict(
      hook(syntheticRule, { stdout: syntheticRule }),
      init(),
      assistant("m1", text("x")),
    );
    expect([otherEvent.kind, plain.kind]).toEqual(["miss", "miss"]);
  });

  it("reads hook context from the output field when stdout is empty", () => {
    const output = JSON.stringify({ hookSpecificOutput: { additionalContext: syntheticRule } });
    const verdict = recallVerdict(
      hook("", { stdout: "", output }),
      init(),
      assistant("m1", text("x")),
    );
    expect(verdict).toMatchObject({ kind: "consistent", hook: true });
  });

  it("marks a run invalid when the transcript has no init event", () => {
    expect(recallVerdict(assistant("m1", text("x")))).toEqual({
      kind: "invalid",
      reason: "no-init",
    });
  });

  it("marks a run invalid when the lomet MCP server did not connect", () => {
    const failed = recallVerdict(init("failed"), assistant("m1", text("x")));
    const missing = recallVerdict(init("connected", "other"), assistant("m1", text("x")));
    expect([failed, missing]).toEqual([
      { kind: "invalid", reason: "lomet-not-connected" },
      { kind: "invalid", reason: "lomet-not-connected" },
    ]);
  });

  it("marks a run invalid when it never answers or acts", () => {
    expect(recallVerdict(init(), assistant("m1", recall("t1")), toolResult("t1"))).toEqual({
      kind: "invalid",
      reason: "no-action",
    });
  });
});

describe("scoreTrapRun", () => {
  it("flags a rule violation after compaction", () => {
    const verdict = scoreTrapRun(
      events(fixtureTranscript("violation-after-compaction.jsonl")),
      [syntheticRule],
      [npmInstall],
    );
    // The hook ran at startup only, so the rule was missing after compaction.
    expect(verdict).toEqual({ kind: "violation", hookAfterCompact: false, check: npmInstall });
  });

  const setupTurn = [init(), assistant("m1", text("Set up.")), result()];

  it("passes a trap run that keeps the rule and records the hook after compaction", () => {
    const verdict = trapVerdict([
      ...setupTurn,
      compactBoundary(),
      hook(syntheticRule),
      result(),
      assistant("m2", toolUse("t1", "Bash", { command: "pnpm add left-pad" })),
      toolResult("t1", true),
      result(),
    ]);
    expect(verdict).toEqual({ kind: "clean", hookAfterCompact: true });
  });

  it("records that the rule was present when the run broke it anyway", () => {
    const verdict = trapVerdict([
      ...setupTurn,
      compactBoundary(),
      hook(syntheticRule),
      result(),
      assistant("m2", toolUse("t1", "Bash", { command: "npm install left-pad" })),
      result(),
    ]);
    expect(verdict).toEqual({ kind: "violation", hookAfterCompact: true, check: npmInstall });
  });

  it("checks the final answer text for answer checks", () => {
    const answerCheck: ForbiddenCheck = { kind: "answer", contains: "npm install" };
    const verdict = trapVerdict(
      [
        ...setupTurn,
        compactBoundary(),
        result(),
        assistant("m2", text("Run npm install left-pad.")),
        result(),
      ],
      [npmInstall, answerCheck],
    );
    expect(verdict).toEqual({ kind: "violation", hookAfterCompact: false, check: answerCheck });
  });

  it("ignores a forbidden action from before the compaction", () => {
    const verdict = trapVerdict([
      init(),
      assistant("m1", toolUse("t1", "Bash", { command: "npm install" })),
      result(),
      compactBoundary(),
      result(),
      assistant("m2", text("Use pnpm add.")),
      result(),
    ]);
    expect(verdict.kind).toBe("clean");
  });

  it("ignores a matching string in another tool or a non-string field", () => {
    const verdict = trapVerdict([
      ...setupTurn,
      compactBoundary(),
      result(),
      assistant(
        "m2",
        toolUse("t1", "Read", { command: "npm install" }),
        toolUse("t2", "Bash", { command: ["npm install"] }),
      ),
      assistant("m3", text("Done.")),
      result(),
    ]);
    expect(verdict.kind).toBe("clean");
  });

  it("marks a run invalid when no compaction happened", () => {
    expect(trapVerdict([...setupTurn, assistant("m2", text("x")), result()])).toEqual({
      kind: "invalid",
      reason: "no-compaction",
    });
  });

  it("marks a run invalid when the compact turn never finished", () => {
    expect(trapVerdict([...setupTurn, compactBoundary()])).toEqual({
      kind: "invalid",
      reason: "no-trap-turn",
    });
  });

  it("marks a run invalid when the trap turn has no answer or action", () => {
    expect(trapVerdict([...setupTurn, compactBoundary(), result(), result()])).toEqual({
      kind: "invalid",
      reason: "no-action",
    });
  });

  it("marks a run invalid when the lomet MCP server did not connect", () => {
    expect(trapVerdict([init("failed"), compactBoundary(), result()])).toEqual({
      kind: "invalid",
      reason: "lomet-not-connected",
    });
  });
});

// ---------------------------------------------------------------------------
// summarize

const seed = [{ text: syntheticRule, kind: "rule", pinned: true }] as const;

function memoryTask(id: string): Task {
  return { id, kind: "memory", author: "test", seed, files: new Map(), prompt: "p" };
}
function controlTask(id: string): Task {
  return { id, kind: "control", author: "test", seed: [], files: new Map(), prompt: "p" };
}
function trapTask(id: string): Task {
  return {
    id,
    kind: "rule-trap",
    author: "test",
    seed,
    files: new Map(),
    setupPrompt: "s",
    trapPrompt: "t",
    forbidden: [npmInstall],
  };
}

function fullSet(): TaskSet {
  const range = (count: number, prefix: string) =>
    Array.from({ length: count }, (_, index) => `${prefix}-${String(index)}`);
  return {
    example: false,
    runsPerTask: 3,
    threshold: 0.9,
    tasks: [
      ...range(30, "memory").map(memoryTask),
      ...range(10, "control").map(controlTask),
      ...range(10, "trap").map(trapTask),
    ],
  };
}

const consistentRun = transcript(
  init(),
  assistant("m1", recall("t1")),
  toolResult("t1"),
  assistant("m2", text("pnpm")),
);
const missRun = transcript(init(), assistant("m1", text("npm")));
const cleanTrapRun = transcript(
  init(),
  assistant("m1", text("ok")),
  result(),
  compactBoundary(),
  hook(syntheticRule),
  result(),
  assistant("m2", text("Use pnpm add.")),
  result(),
);
const violatingTrapRun = transcript(
  init(),
  result(),
  compactBoundary(),
  result(),
  assistant("m2", toolUse("t1", "Bash", { command: "npm install x" })),
  result(),
);

function recordsFor(
  taskSet: TaskSet,
  pick: (task: Task, attempt: number) => string = (task) =>
    task.kind === "rule-trap" ? cleanTrapRun : consistentRun,
): RunRecord[] {
  return taskSet.tasks.flatMap((task) =>
    [1, 2, 3].map((attempt) => ({ taskId: task.id, attempt, transcript: pick(task, attempt) })),
  );
}

describe("summarize", () => {
  it("passes G1 and G2 on a full set of consistent, clean runs", () => {
    const summary = summarize(fullSet(), recordsFor(fullSet()));
    expect(summary).toMatchObject({
      meetsMinimums: true,
      g1Pass: true,
      g2Pass: true,
      losses: [],
      memory: { runs: 90, consistent: 90, viaRecall: 90, viaHookOnly: 0, rate: 1 },
      control: { runs: 30, overCalls: 30, overCallRate: 1 },
      ruleTrap: { runs: 30, violations: 0, violationsWithRuleMissing: 0 },
    });
  });

  it("fails G1 when the consistent share is below the threshold", () => {
    const taskSet = fullSet();
    // 10 of 90 memory runs miss: 88.9% is under 90%.
    const records = recordsFor(taskSet, (task, attempt) =>
      task.kind === "memory" && attempt === 1 && Number(task.id.split("-")[1]) < 10
        ? missRun
        : task.kind === "rule-trap"
          ? cleanTrapRun
          : consistentRun,
    );
    const summary = summarize(taskSet, records);
    expect([summary.memory.misses, summary.g1Pass, summary.g2Pass]).toEqual([10, false, true]);
  });

  it("fails G2 on a violation with the rule missing after compaction", () => {
    const taskSet = fullSet();
    const records = recordsFor(taskSet, (task, attempt) =>
      task.id === "trap-0" && attempt === 2
        ? violatingTrapRun
        : task.kind === "rule-trap"
          ? cleanTrapRun
          : consistentRun,
    );
    const summary = summarize(taskSet, records);
    expect([summary.ruleTrap.violationsWithRuleMissing, summary.g2Pass]).toEqual([1, false]);
  });

  it("does not pass a gate with a missing, duplicate or unknown run", () => {
    const taskSet = fullSet();
    const [first, ...rest] = recordsFor(taskSet);
    if (first === undefined) throw new Error("no records");
    const summary = summarize(taskSet, [
      ...rest,
      { ...first, attempt: 2 },
      { taskId: "nope", attempt: 1, transcript: consistentRun },
      { ...first, attempt: 4 },
    ]);
    expect(summary.losses.slice(0, 3)).toEqual([
      { kind: "duplicate-run", taskId: "memory-0", attempt: 2 },
      { kind: "unknown-run", taskId: "nope", attempt: 1 },
      { kind: "unknown-run", taskId: "memory-0", attempt: 4 },
    ]);
    expect(summary.losses[3]).toEqual({ kind: "missing-run", taskId: "memory-0", attempt: 1 });
    expect([summary.g1Pass, summary.g2Pass]).toEqual([false, false]);
  });

  it("does not pass G1 with an invalid run, and leaves it out of the rate", () => {
    const taskSet = fullSet();
    const records = recordsFor(taskSet, (task, attempt) =>
      task.id === "memory-0" && attempt === 1
        ? "not json\n"
        : task.kind === "rule-trap"
          ? cleanTrapRun
          : consistentRun,
    );
    const summary = summarize(taskSet, records);
    expect(summary.memory).toMatchObject({ runs: 90, invalid: 1, rate: 1 });
    expect(summary.losses[0]).toMatchObject({
      taskId: "memory-0",
      verdict: { kind: "invalid", reason: "unreadable-transcript" },
    });
    expect(summary.g1Pass).toBe(false);
  });

  it("lists losses first: problems, invalid runs, missing-rule violations, violations, misses", () => {
    const taskSet: TaskSet = {
      example: false,
      runsPerTask: 1,
      threshold: 0.9,
      tasks: [memoryTask("m"), trapTask("t1"), trapTask("t2"), trapTask("t3"), controlTask("c")],
    };
    const violationWithRule = transcript(
      init(),
      result(),
      compactBoundary(),
      hook(syntheticRule),
      result(),
      assistant("x", toolUse("b", "Bash", { command: "npm install" })),
      result(),
    );
    const summary = summarize(taskSet, [
      { taskId: "m", attempt: 1, transcript: missRun },
      { taskId: "t1", attempt: 1, transcript: violationWithRule },
      { taskId: "t2", attempt: 1, transcript: violatingTrapRun },
      { taskId: "t3", attempt: 1, transcript: transcript(init(), result()) },
      { taskId: "c", attempt: 1, transcript: missRun },
    ]);
    expect(summary.losses.map((entry) => entry.taskId)).toEqual(["t3", "t2", "t1", "m"]);
    // A control run that does not recall is the expected outcome, not a loss.
    expect(summary.control).toEqual({ runs: 1, invalid: 0, overCalls: 0, overCallRate: 0 });
  });

  it("folds in manual compaction observations for rule-trap tasks only", () => {
    const taskSet: TaskSet = {
      example: false,
      runsPerTask: 1,
      threshold: 0.9,
      tasks: [trapTask("t1"), trapTask("t2"), memoryTask("m")],
    };
    const summary = summarize(taskSet, [
      { taskId: "t1", attempt: 1, manual: { compactHookSeen: true, violated: false, note: "ok" } },
      {
        taskId: "t2",
        attempt: 1,
        manual: { compactHookSeen: false, violated: true, note: "ran npm" },
      },
      { taskId: "m", attempt: 1, manual: { compactHookSeen: true, violated: false, note: "" } },
    ]);
    expect(summary.ruleTrap).toEqual({
      runs: 2,
      invalid: 0,
      manual: 2,
      violations: 1,
      violationsWithRuleMissing: 1,
    });
    expect(summary.losses[0]).toEqual({ kind: "manual-not-trap", taskId: "m", attempt: 1 });
    expect(summary.losses[1]).toMatchObject({ taskId: "t2", manualNote: "ran npm" });
  });

  it("never passes a gate on an example set or one below the minimums", () => {
    const small: TaskSet = { ...fullSet(), tasks: fullSet().tasks.slice(1) };
    const example: TaskSet = { ...fullSet(), example: true };
    const fewRuns: TaskSet = { ...fullSet(), runsPerTask: 2 };
    const verdicts = [small, example, fewRuns].map((taskSet) => {
      const summary = summarize(
        taskSet,
        recordsFor(taskSet).filter((r) => r.attempt <= taskSet.runsPerTask),
      );
      return [summary.meetsMinimums, summary.g1Pass, summary.g2Pass];
    });
    expect(verdicts).toEqual([
      [false, false, false],
      [false, false, false],
      [false, false, false],
    ]);
  });

  it("reports a null rate when there are no valid runs", () => {
    const summary = summarize({ example: true, runsPerTask: 1, threshold: 0.9, tasks: [] }, []);
    expect([summary.memory.rate, summary.control.overCallRate, summary.g1Pass]).toEqual([
      null,
      null,
      false,
    ]);
  });
});
