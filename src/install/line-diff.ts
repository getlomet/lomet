// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// A small unified line diff, for showing what `lomet install` would change
// in a settings or config file. The common head and tail are trimmed first;
// the middle is diffed by longest common subsequence when it is small, and
// otherwise shown as removed then added, so the work stays bounded.

export type DiffLineKind = "context" | "removed" | "added";

export interface DiffLine {
  readonly kind: DiffLineKind;
  readonly text: string;
}

export interface DiffHunk {
  /** 1-based first line in the old text, or 0 when the old side is empty. */
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
  readonly lines: readonly DiffLine[];
}

/** Above this many cells the middle is shown as one replacement. */
const MAX_LCS_CELLS = 1_000_000;
const DEFAULT_CONTEXT = 3;

interface Op {
  readonly kind: DiffLineKind;
  readonly text: string;
}

/** Splits text into lines; CRLF counts as one break, a final break adds no line. */
export function splitLines(text: string): readonly string[] {
  if (text === "") return [];
  const lines = text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export function diffLines(
  before: readonly string[],
  after: readonly string[],
  context = DEFAULT_CONTEXT,
): readonly DiffHunk[] {
  return hunks(operations(before, after), context);
}

function operations(before: readonly string[], after: readonly string[]): readonly Op[] {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++;
  const oldMiddle = before.slice(head, before.length - tail);
  const newMiddle = after.slice(head, after.length - tail);
  const context = (text: string): Op => ({ kind: "context", text });
  return [
    ...before.slice(0, head).map(context),
    ...middleOperations(oldMiddle, newMiddle),
    ...before.slice(before.length - tail).map(context),
  ];
}

function middleOperations(before: readonly string[], after: readonly string[]): readonly Op[] {
  const removed = (text: string): Op => ({ kind: "removed", text });
  const added = (text: string): Op => ({ kind: "added", text });
  if (before.length === 0 || after.length === 0 || before.length * after.length > MAX_LCS_CELLS)
    return [...before.map(removed), ...after.map(added)];
  // lengths[i][j]: LCS length of before[i..] and after[j..], in one flat array.
  const width = after.length + 1;
  const lengths = new Uint32Array((before.length + 1) * width);
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      lengths[i * width + j] =
        before[i] === after[j]
          ? (lengths[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(lengths[(i + 1) * width + j] ?? 0, lengths[i * width + j + 1] ?? 0);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    const oldLine = before[i] ?? "";
    const newLine = after[j] ?? "";
    if (oldLine === newLine) {
      ops.push({ kind: "context", text: oldLine });
      i++;
      j++;
    } else if ((lengths[(i + 1) * width + j] ?? 0) >= (lengths[i * width + j + 1] ?? 0)) {
      ops.push(removed(oldLine));
      i++;
    } else {
      ops.push(added(newLine));
      j++;
    }
  }
  return [...ops, ...before.slice(i).map(removed), ...after.slice(j).map(added)];
}

function hunks(ops: readonly Op[], context: number): readonly DiffHunk[] {
  const changed: number[] = [];
  ops.forEach((op, index) => {
    if (op.kind !== "context") changed.push(index);
  });
  const result: DiffHunk[] = [];
  let start = 0;
  while (start < changed.length) {
    let end = start;
    // Changes with at most two contexts of kept lines between them share a hunk.
    while (
      end + 1 < changed.length &&
      (changed[end + 1] ?? 0) - (changed[end] ?? 0) <= 2 * context + 1
    )
      end++;
    const from = Math.max(0, (changed[start] ?? 0) - context);
    const to = Math.min(ops.length, (changed[end] ?? 0) + context + 1);
    result.push(hunk(ops, from, to));
    start = end + 1;
  }
  return result;
}

function hunk(ops: readonly Op[], from: number, to: number): DiffHunk {
  let oldLine = 1;
  let newLine = 1;
  for (const op of ops.slice(0, from)) {
    if (op.kind !== "added") oldLine++;
    if (op.kind !== "removed") newLine++;
  }
  const lines = ops.slice(from, to);
  const oldCount = lines.filter((line) => line.kind !== "added").length;
  const newCount = lines.filter((line) => line.kind !== "removed").length;
  return {
    oldStart: oldCount === 0 ? oldLine - 1 : oldLine,
    oldCount,
    newStart: newCount === 0 ? newLine - 1 : newLine,
    newCount,
    lines,
  };
}

const MARKERS: Readonly<Record<DiffLineKind, string>> = { context: " ", removed: "-", added: "+" };

/** `--- path`, `+++ path`, then `@@ -a,b +c,d @@` hunks, as `diff -u` prints them. */
export function unifiedDiff(osPath: string, before: string, after: string): readonly string[] {
  const found = diffLines(splitLines(before), splitLines(after));
  if (found.length === 0) return [];
  const lines = [`--- ${osPath}`, `+++ ${osPath}`];
  for (const { oldStart, oldCount, newStart, newCount, lines: body } of found) {
    lines.push(
      `@@ -${String(oldStart)},${String(oldCount)} +${String(newStart)},${String(newCount)} @@`,
    );
    for (const line of body) lines.push(`${MARKERS[line.kind]}${line.text}`);
  }
  return lines;
}
