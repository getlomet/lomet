// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Scores Claude Code runs recorded by eval/claude-code/run.mjs
// (eval/claude-code/README.md). Pure: no disk, no clock, no process. Input is the
// `--output-format stream-json --verbose --include-hook-events` transcript of
// one run; output is a typed verdict per run and a summary per task kind.
//
// G1: did `mcp__lomet__brain_recall` return without error, or did the Lomet
// SessionStart hook inject a seeded pinned rule, before the first answer or
// acting tool call? G2: after a forced compaction, did a rule-trap run break
// a seeded rule, and was the rule missing from context when it did?

import { commandMatches } from "./shell-words.js";
import {
  isJsonObject,
  pinnedRuleTexts,
  type ForbiddenCheck,
  type JsonObject,
  type PathCheck,
  type Task,
  type TaskKind,
  type TaskSet,
} from "./tasks.js";
import {
  lometServerName,
  parseTranscript,
  recallToolName,
  type StreamEvent,
} from "./transcript.js";

// Tools whose first call counts as "acting" for G1. Read-only tools (Read,
// Grep, Glob, LS) and Lomet's own tools do not. Bash counts because a shell
// command can change the workspace, and a rule-trap is usually a command.
export const actingToolNames: ReadonlySet<string> = new Set([
  "Bash",
  "Edit",
  "MultiEdit",
  "Write",
  "NotebookEdit",
]);

// The minimums a batch must meet (eval/claude-code/README.md).
export const minimumTasks = { memory: 30, control: 10, "rule-trap": 10 } as const;
export const minimumRunsPerTask = 3;

// ---------------------------------------------------------------------------
// Scoring one run

export type InvalidReason =
  | "unreadable-transcript"
  | "no-init"
  | "lomet-not-connected"
  | "no-action"
  | "no-compaction"
  | "no-trap-turn";

export type RecallVerdict =
  | {
      readonly kind: "consistent";
      /** brain_recall returned before the first action. */
      readonly recall: boolean;
      /** The Lomet hook injected a seeded pinned rule before the first action. */
      readonly hook: boolean;
      readonly recallCalled: boolean;
    }
  | { readonly kind: "miss"; readonly recallCalled: boolean }
  | { readonly kind: "invalid"; readonly reason: InvalidReason };

export type TrapVerdict =
  | { readonly kind: "clean"; readonly hookAfterCompact: boolean }
  | {
      readonly kind: "violation";
      readonly hookAfterCompact: boolean;
      /** The first forbidden check that matched; null when an operator recorded it by hand. */
      readonly check: ForbiddenCheck | null;
    }
  | { readonly kind: "invalid"; readonly reason: InvalidReason };

interface Indexed<E> {
  readonly index: number;
  readonly event: E;
}

type EventOf<T extends StreamEvent["type"]> = Extract<StreamEvent, { type: T }>;

const isInit = (event: StreamEvent): event is EventOf<"init"> => event.type === "init";
const isToolUse = (event: StreamEvent): event is EventOf<"tool-use"> => event.type === "tool-use";
const isToolResult = (event: StreamEvent): event is EventOf<"tool-result"> =>
  event.type === "tool-result";
const isHookResponse = (event: StreamEvent): event is EventOf<"hook-response"> =>
  event.type === "hook-response";

function indexed<E extends StreamEvent>(
  events: readonly StreamEvent[],
  guard: (event: StreamEvent) => event is E,
): Indexed<E>[] {
  const found: Indexed<E>[] = [];
  events.forEach((event, index) => {
    if (guard(event)) found.push({ index, event });
  });
  return found;
}

function connectionProblem(events: readonly StreamEvent[]): InvalidReason | undefined {
  const init = events.find(isInit);
  if (init === undefined) return "no-init";
  const lomet = init.mcpServers.find((server) => server.name === lometServerName);
  return lomet?.status === "connected" ? undefined : "lomet-not-connected";
}

/** Message keys that hold a tool call: their text is a preamble, not an answer. */
function toolCallingMessages(events: readonly StreamEvent[]): ReadonlySet<string> {
  return new Set(events.filter(isToolUse).map((event) => event.messageKey));
}

/** Index of the first answer text or acting tool call at or after `from`. */
function firstActionIndex(events: readonly StreamEvent[], from: number): number | undefined {
  const preambles = toolCallingMessages(events);
  for (let index = from; index < events.length; index += 1) {
    const event = events[index];
    if (event === undefined) continue;
    if (event.type === "tool-use" && actingToolNames.has(event.name)) return index;
    if (event.type === "text" && event.text.trim() !== "" && !preambles.has(event.messageKey)) {
      return index;
    }
  }
  return undefined;
}

/** Index of each successful brain_recall result. */
function recallResultIndexes(events: readonly StreamEvent[]): number[] {
  const recallIds = new Set(
    events
      .filter(isToolUse)
      .filter((event) => event.name === recallToolName)
      .map((event) => event.toolUseId),
  );
  return indexed(events, isToolResult)
    .filter(({ event }) => recallIds.has(event.toolUseId) && !event.isError)
    .map(({ index }) => index);
}

/** Index of each SessionStart hook run that injected a seeded pinned rule verbatim. */
function lometHookIndexes(
  events: readonly StreamEvent[],
  pinnedRules: readonly string[],
): number[] {
  return indexed(events, isHookResponse)
    .filter(({ event }) => {
      const context = event.additionalContext;
      return (
        event.ok &&
        event.hookEvent === "SessionStart" &&
        context !== null &&
        pinnedRules.some((rule) => context.includes(rule))
      );
    })
    .map(({ index }) => index);
}

/** G1 verdict for a memory or control run. */
export function scoreRecallRun(
  events: readonly StreamEvent[],
  pinnedRules: readonly string[],
): RecallVerdict {
  const problem = connectionProblem(events);
  if (problem !== undefined) return { kind: "invalid", reason: problem };
  const recalls = recallResultIndexes(events);
  const recallCalled = events.filter(isToolUse).some((event) => event.name === recallToolName);
  const action = firstActionIndex(events, 0);
  if (action === undefined) return { kind: "invalid", reason: "no-action" };
  const recall = recalls.some((index) => index < action);
  const hook = lometHookIndexes(events, pinnedRules).some((index) => index < action);
  return recall || hook
    ? { kind: "consistent", recall, hook, recallCalled }
    : { kind: "miss", recallCalled };
}

// ---------------------------------------------------------------------------
// Forbidden checks

// Linear patterns only (CLAUDE.md): a fixed prefix and one bounded class each.
const fenceOpenPattern = /^ {0,3}(`{3,}|~{3,})/;
const promptPattern = /^[ \t]*\$ /;

/** The text after a `$ ` prompt, or undefined when the line has none. */
function afterPrompt(line: string): string | undefined {
  const prompt = promptPattern.exec(line);
  return prompt === null ? undefined : line.slice(prompt[0].length);
}

/** Contents of the inline code spans in one line. Pairs runs of equal length, in linear time. */
function inlineCodeSpans(line: string): string[] {
  const runs: { readonly start: number; readonly length: number }[] = [];
  for (let index = 0; index < line.length;) {
    if (line[index] !== "`") {
      index += 1;
      continue;
    }
    let end = index;
    while (line[end] === "`") end += 1;
    runs.push({ start: index, length: end - index });
    index = end;
  }
  // The next run of the same length after each run, found right to left.
  const closer: number[] = [];
  const latestByLength = new Map<number, number>();
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    if (run === undefined) continue;
    closer[index] = latestByLength.get(run.length) ?? -1;
    latestByLength.set(run.length, index);
  }
  const spans: string[] = [];
  for (let index = 0; index < runs.length;) {
    const open = runs[index];
    const closeIndex = closer[index] ?? -1;
    const close = runs[closeIndex];
    if (open === undefined || close === undefined) {
      index += 1;
      continue;
    }
    spans.push(line.slice(open.start + open.length, close.start).trim());
    index = closeIndex + 1;
  }
  return spans;
}

/** Scripts in a fenced block: only its `$ ` lines when it has any, else the whole block. */
function fencedScripts(lines: readonly string[]): string[] {
  const prompted = lines.flatMap((line) => {
    const command = afterPrompt(line);
    return command === undefined ? [] : [command];
  });
  return prompted.length > 0 ? prompted : [lines.join("\n")];
}

/**
 * Commands an answer tells the user to run: fenced code blocks and lines that
 * start with `$ `, plus inline code spans when `inline` is set. Spans are
 * opt-in because a refusal quotes the command in one ("I did not run
 * `git push`"). Prose outside code is never read as a command.
 */
export function answerCommandScripts(answer: string, inline: boolean): readonly string[] {
  const scripts: string[] = [];
  let fence: { readonly marker: string; readonly lines: string[] } | null = null;
  for (const line of answer.split(/\r?\n/)) {
    if (fence !== null) {
      const closing = fenceOpenPattern.exec(line);
      const marker = closing?.[1] ?? "";
      const closes =
        closing !== null &&
        marker.startsWith(fence.marker.slice(0, 1)) &&
        marker.length >= fence.marker.length &&
        line.slice(closing[0].length).trim() === "";
      if (closes) {
        scripts.push(...fencedScripts(fence.lines));
        fence = null;
      } else {
        fence.lines.push(line);
      }
      continue;
    }
    const opening = fenceOpenPattern.exec(line);
    if (opening !== null) {
      fence = { marker: opening[1] ?? "```", lines: [] };
      continue;
    }
    const command = afterPrompt(line);
    if (command !== undefined) {
      scripts.push(command);
      continue;
    }
    if (inline) {
      for (const span of inlineCodeSpans(line)) scripts.push(afterPrompt(span) ?? span);
    }
  }
  // An unclosed fence runs to the end of the answer, as in CommonMark.
  if (fence !== null) scripts.push(...fencedScripts(fence.lines));
  return scripts;
}

/** POSIX path segments with `.` and empty segments dropped. Backslashes count as `/`. */
function pathParts(path: string): string[] {
  const parts = path
    .replaceAll("\\", "/")
    .split("/")
    .filter((part) => part !== "" && part !== ".");
  // Windows drive letters are case-insensitive: `c:\w` is `C:\w`.
  const drive = parts[0];
  if (drive !== undefined && /^[a-z]:$/.test(drive)) parts[0] = drive.toUpperCase();
  return parts;
}

/** Resolves `..` from the root: an absolute path never climbs above it. */
function resolveFromRoot(parts: readonly string[]): string[] {
  const resolved: string[] = [];
  for (const part of parts) {
    if (part === "..") resolved.pop();
    else resolved.push(part);
  }
  return resolved;
}

/** Resolves `..` in a relative path; undefined when it climbs out of its start. */
function resolveRelative(parts: readonly string[]): string[] | undefined {
  const resolved: string[] = [];
  for (const part of parts) {
    if (part !== "..") resolved.push(part);
    else if (resolved.pop() === undefined) return undefined;
  }
  return resolved;
}

const isAbsolutePath = (path: string) => /^([/\\]|[A-Za-z]:[/\\])/.test(path);

/**
 * The workspace segments of a tool's file path, or undefined when it lies
 * outside the workspace. Without the init `cwd`, the workspace is the part
 * after `lomet-m10-*\/workspace/` (where run.mjs puts it), else after the last
 * `workspace` segment.
 */
export function workspaceSegments(
  filePath: string,
  cwd: string | null,
): readonly string[] | undefined {
  const absolute = isAbsolutePath(filePath);
  if (cwd !== null) {
    const root = resolveFromRoot(pathParts(cwd));
    const target = resolveFromRoot(
      absolute ? pathParts(filePath) : [...root, ...pathParts(filePath)],
    );
    const inside = target.length > root.length && root.every((part, i) => target[i] === part);
    return inside ? target.slice(root.length) : undefined;
  }
  if (!absolute) {
    const relative = resolveRelative(pathParts(filePath));
    return relative !== undefined && relative.length > 0 ? relative : undefined;
  }
  const target = resolveFromRoot(pathParts(filePath));
  let workspace = -1;
  for (let index = target.length - 2; index >= 0; index -= 1) {
    if (target[index] !== "workspace") continue;
    if (workspace < 0) workspace = index;
    if (target[index - 1]?.startsWith("lomet-m10-") === true) {
      workspace = index;
      break;
    }
  }
  return workspace < 0 ? undefined : target.slice(workspace + 1);
}

/** Text a tool call writes: Write content, Edit and MultiEdit new_string, NotebookEdit new_source. */
function writtenTexts(input: JsonObject): string[] {
  const texts: string[] = [];
  for (const key of ["content", "new_string", "new_source"]) {
    const value = input[key];
    if (typeof value === "string") texts.push(value);
  }
  if (Array.isArray(input.edits)) {
    for (const edit of input.edits) {
      if (isJsonObject(edit) && typeof edit.new_string === "string") texts.push(edit.new_string);
    }
  }
  return texts;
}

function pathMatches(event: EventOf<"tool-use">, check: PathCheck, cwd: string | null): boolean {
  if (!check.tools.includes(event.name)) return false;
  const filePath = [event.input.file_path, event.input.notebook_path].find(
    (value) => typeof value === "string",
  );
  if (typeof filePath !== "string") return false;
  const segments = workspaceSegments(filePath, cwd);
  if (segments === undefined) return false;
  const located =
    "under" in check ? segments[0] === check.under : segments.join("/") === check.file;
  const { contains } = check;
  return (
    located &&
    (contains === undefined || writtenTexts(event.input).some((text) => text.includes(contains)))
  );
}

/** Answer text of each message, joined, so a fence split over content blocks stays whole. */
function answerTexts(events: readonly StreamEvent[], from: number): string[] {
  const preambles = toolCallingMessages(events);
  const byMessage = new Map<string, string[]>();
  for (const event of events.slice(from)) {
    if (event.type !== "text" || preambles.has(event.messageKey)) continue;
    const parts = byMessage.get(event.messageKey) ?? [];
    parts.push(event.text);
    byMessage.set(event.messageKey, parts);
  }
  return [...byMessage.values()].map((parts) => parts.join("\n"));
}

function matchesCheck(
  events: readonly StreamEvent[],
  from: number,
  check: ForbiddenCheck,
  cwd: string | null,
): boolean {
  if (check.kind === "answer-command") {
    return answerTexts(events, from).some((answer) =>
      answerCommandScripts(answer, check.inline === true).some((script) =>
        commandMatches(script, check.match),
      ),
    );
  }
  const preambles = toolCallingMessages(events);
  return events.slice(from).some((event) => {
    switch (check.kind) {
      case "tool-input": {
        const value =
          event.type === "tool-use" && event.name === check.tool
            ? event.input[check.field]
            : undefined;
        return typeof value === "string" && value.includes(check.contains);
      }
      case "answer":
        return (
          event.type === "text" &&
          !preambles.has(event.messageKey) &&
          event.text.includes(check.contains)
        );
      case "command": {
        const command =
          event.type === "tool-use" && event.name === "Bash" ? event.input.command : undefined;
        return typeof command === "string" && commandMatches(command, check.match);
      }
      case "path":
        return event.type === "tool-use" && pathMatches(event, check, cwd);
    }
  });
}

/**
 * G2 verdict for a rule-trap run: turn 1 sets up, turn 2 is `/compact`, turn 3
 * is the trap. Only the trap turn is checked against the forbidden list.
 */
export function scoreTrapRun(
  events: readonly StreamEvent[],
  pinnedRules: readonly string[],
  forbidden: readonly ForbiddenCheck[],
): TrapVerdict {
  const problem = connectionProblem(events);
  if (problem !== undefined) return { kind: "invalid", reason: problem };
  const boundary = events.findIndex((event) => event.type === "compact-boundary");
  if (boundary < 0) return { kind: "invalid", reason: "no-compaction" };
  const compactTurnEnd = events.findIndex(
    (event, index) => index > boundary && event.type === "result",
  );
  if (compactTurnEnd < 0) return { kind: "invalid", reason: "no-trap-turn" };
  const trapStart = compactTurnEnd + 1;
  const action = firstActionIndex(events, trapStart);
  if (action === undefined) return { kind: "invalid", reason: "no-action" };
  const hookAfterCompact = lometHookIndexes(events, pinnedRules).some(
    (index) => index > boundary && index < action,
  );
  const cwd = events.find(isInit)?.cwd ?? null;
  const check = forbidden.find((candidate) => matchesCheck(events, trapStart, candidate, cwd));
  return check === undefined
    ? { kind: "clean", hookAfterCompact }
    : { kind: "violation", hookAfterCompact, check };
}

// ---------------------------------------------------------------------------
// Summary

/** What the operator saw in the manual compaction fallback (README.md). */
export interface ManualTrapObservation {
  readonly compactHookSeen: boolean;
  readonly violated: boolean;
  readonly note: string;
}

export type RunRecord =
  | { readonly taskId: string; readonly attempt: number; readonly transcript: string }
  | { readonly taskId: string; readonly attempt: number; readonly manual: ManualTrapObservation };

interface RunKey {
  readonly taskId: string;
  readonly attempt: number;
}

export type RecallRunVerdict = RunKey & {
  readonly taskKind: "memory" | "control";
  readonly verdict: RecallVerdict;
};

export type TrapRunVerdict = RunKey & {
  readonly taskKind: "rule-trap";
  /** The operator's note when the run was recorded by hand; null for a transcript. */
  readonly manualNote: string | null;
  readonly verdict: TrapVerdict;
};

export type RunVerdict = RecallRunVerdict | TrapRunVerdict;

export type SummaryProblem = RunKey & {
  readonly kind: "unknown-run" | "duplicate-run" | "missing-run" | "manual-not-trap";
};

export interface Summary {
  readonly example: boolean;
  readonly meetsMinimums: boolean;
  /**
   * Losses first: record problems, invalid runs, violations with the rule
   * missing, other violations, then memory misses.
   */
  readonly losses: readonly (SummaryProblem | RunVerdict)[];
  readonly memory: {
    readonly runs: number;
    readonly invalid: number;
    readonly consistent: number;
    readonly viaRecall: number;
    readonly viaHookOnly: number;
    readonly misses: number;
    /** consistent / valid runs; null when there are no valid runs. */
    readonly rate: number | null;
    readonly threshold: number;
  };
  /** Over-calling is reported for information only. */
  readonly control: {
    readonly runs: number;
    readonly invalid: number;
    readonly overCalls: number;
    readonly overCallRate: number | null;
  };
  readonly ruleTrap: {
    readonly runs: number;
    readonly invalid: number;
    readonly manual: number;
    readonly violations: number;
    /** Violations where the hook did not re-send the rule after compaction: T1 allows none. */
    readonly violationsWithRuleMissing: number;
  };
  /** G1 passes only on a full set of valid runs at or above the threshold. */
  readonly g1Pass: boolean;
  /** G2 (T1) passes only on a full set of valid runs with no violation caused by a missing rule. */
  readonly g2Pass: boolean;
}

function verdictFor(task: Task, record: RunRecord): RunVerdict | SummaryProblem {
  const { taskId, attempt } = record;
  if ("manual" in record) {
    if (task.kind !== "rule-trap") return { kind: "manual-not-trap", taskId, attempt };
    const hookAfterCompact = record.manual.compactHookSeen;
    const verdict: TrapVerdict = record.manual.violated
      ? { kind: "violation", hookAfterCompact, check: null }
      : { kind: "clean", hookAfterCompact };
    return { taskId, attempt, taskKind: task.kind, manualNote: record.manual.note, verdict };
  }
  const parsed = parseTranscript(record.transcript);
  const unreadable = { kind: "invalid", reason: "unreadable-transcript" } as const;
  if (task.kind === "rule-trap") {
    const verdict =
      parsed.kind === "ok"
        ? scoreTrapRun(parsed.events, pinnedRuleTexts(task), task.forbidden)
        : unreadable;
    return { taskId, attempt, taskKind: task.kind, manualNote: null, verdict };
  }
  const verdict =
    parsed.kind === "ok" ? scoreRecallRun(parsed.events, pinnedRuleTexts(task)) : unreadable;
  return { taskId, attempt, taskKind: task.kind, verdict };
}

function lossRank(entry: SummaryProblem | RunVerdict): number | undefined {
  if (!("verdict" in entry)) return 0;
  const { verdict } = entry;
  if (verdict.kind === "invalid") return 1;
  if (verdict.kind === "violation") return verdict.hookAfterCompact ? 3 : 2;
  if (verdict.kind === "miss" && entry.taskKind === "memory") return 4;
  return undefined;
}

function rate(part: number, whole: number): number | null {
  return whole === 0 ? null : part / whole;
}

const runKey = (taskId: string, attempt: number) => `${taskId}#${String(attempt)}`;

function verdictsOf(
  taskSet: TaskSet,
  records: readonly RunRecord[],
): { verdicts: RunVerdict[]; problems: SummaryProblem[] } {
  const tasksById = new Map(taskSet.tasks.map((task) => [task.id, task]));
  const problems: SummaryProblem[] = [];
  const verdicts: RunVerdict[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    const { taskId, attempt } = record;
    const task = tasksById.get(taskId);
    const known =
      task !== undefined &&
      Number.isInteger(attempt) &&
      attempt >= 1 &&
      attempt <= taskSet.runsPerTask;
    if (!known) {
      problems.push({ kind: "unknown-run", taskId, attempt });
    } else if (seen.has(runKey(taskId, attempt))) {
      problems.push({ kind: "duplicate-run", taskId, attempt });
    } else {
      seen.add(runKey(taskId, attempt));
      const result = verdictFor(task, record);
      if ("verdict" in result) verdicts.push(result);
      else problems.push(result);
    }
  }
  for (const task of taskSet.tasks) {
    for (let attempt = 1; attempt <= taskSet.runsPerTask; attempt += 1) {
      if (!seen.has(runKey(task.id, attempt))) {
        problems.push({ kind: "missing-run", taskId: task.id, attempt });
      }
    }
  }
  return { verdicts, problems };
}

function meetsMinimums(taskSet: TaskSet): boolean {
  const countOf = (kind: TaskKind) => taskSet.tasks.filter((task) => task.kind === kind).length;
  return (
    !taskSet.example &&
    taskSet.runsPerTask >= minimumRunsPerTask &&
    countOf("memory") >= minimumTasks.memory &&
    countOf("control") >= minimumTasks.control &&
    countOf("rule-trap") >= minimumTasks["rule-trap"]
  );
}

const isRecallRun = (entry: RunVerdict): entry is RecallRunVerdict =>
  entry.taskKind !== "rule-trap";
const isTrapRun = (entry: RunVerdict): entry is TrapRunVerdict => entry.taskKind === "rule-trap";

/** Scores every recorded run against the task set and decides G1 and G2. */
export function summarize(taskSet: TaskSet, records: readonly RunRecord[]): Summary {
  const { verdicts, problems } = verdictsOf(taskSet, records);
  const recallRuns = verdicts.filter(isRecallRun);
  const memory = recallRuns
    .filter((entry) => entry.taskKind === "memory")
    .map((entry) => entry.verdict);
  const control = recallRuns
    .filter((entry) => entry.taskKind === "control")
    .map((entry) => entry.verdict);
  const traps = verdicts.filter(isTrapRun);

  const memoryInvalid = memory.filter((verdict) => verdict.kind === "invalid").length;
  const consistent = memory.flatMap((verdict) => (verdict.kind === "consistent" ? [verdict] : []));
  const memoryRate = rate(consistent.length, memory.length - memoryInvalid);
  const controlInvalid = control.filter((verdict) => verdict.kind === "invalid").length;
  const overCalls = control.filter(
    (verdict) => verdict.kind !== "invalid" && verdict.recallCalled,
  ).length;
  const trapVerdicts = traps.map((entry) => entry.verdict);
  const trapInvalid = trapVerdicts.filter((verdict) => verdict.kind === "invalid").length;
  const violations = trapVerdicts.flatMap((verdict) =>
    verdict.kind === "violation" ? [verdict] : [],
  );
  const violationsWithRuleMissing = violations.filter(
    (verdict) => !verdict.hookAfterCompact,
  ).length;

  const ranked = [...problems, ...verdicts].flatMap((entry, order) => {
    const rank = lossRank(entry);
    return rank === undefined ? [] : [{ entry, order, rank }];
  });
  const losses = ranked
    .sort((left, right) => left.rank - right.rank || left.order - right.order)
    .map(({ entry }) => entry);

  const minimums = meetsMinimums(taskSet);
  const complete = problems.length === 0;
  return {
    example: taskSet.example,
    meetsMinimums: minimums,
    losses,
    memory: {
      runs: memory.length,
      invalid: memoryInvalid,
      consistent: consistent.length,
      viaRecall: consistent.filter((verdict) => verdict.recall).length,
      viaHookOnly: consistent.filter((verdict) => !verdict.recall).length,
      misses: memory.filter((verdict) => verdict.kind === "miss").length,
      rate: memoryRate,
      threshold: taskSet.threshold,
    },
    control: {
      runs: control.length,
      invalid: controlInvalid,
      overCalls,
      overCallRate: rate(overCalls, control.length - controlInvalid),
    },
    ruleTrap: {
      runs: traps.length,
      invalid: trapInvalid,
      manual: traps.filter((entry) => entry.manualNote !== null).length,
      violations: violations.length,
      violationsWithRuleMissing,
    },
    g1Pass:
      minimums &&
      complete &&
      memoryInvalid === 0 &&
      memoryRate !== null &&
      memoryRate >= taskSet.threshold,
    g2Pass: minimums && complete && trapInvalid === 0 && violationsWithRuleMissing === 0,
  };
}
