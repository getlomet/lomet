// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Merges check results into a Report (docs/architecture.md sections 4 and 11): one
// result per check per line, except a check that names its claims (path),
// which gets one per claim. Worst status first (wrong, warn, unchecked,
// pass), sorted by file, line, then check id, with counts and the exit code.

import { compareCodeUnits } from "./repo-path.js";
import type { FileAlias, Report, Result, Status, Summary } from "./types.js";

export interface ReportMeta {
  /** Instruction files that were checked, POSIX paths relative to the root. */
  readonly files: readonly string[];
  /** Symlinked instruction files checked through their target. Defaults to none. */
  readonly aliases?: readonly FileAlias[];
  /** A discovery cap was hit. */
  readonly truncated: boolean;
  /** `--strict`: warn and unchecked results fail the run too. */
  readonly strict: boolean;
}

const SEVERITY: Readonly<Record<Status, number>> = { wrong: 3, warn: 2, unchecked: 1, pass: 0 };

function resultKey(result: Result): string {
  return `${result.check}\n${result.location.file}\n${String(result.location.line)}\n${result.claimKey ?? ""}`;
}

/**
 * One result per check per line, or per claim when the check sets a
 * `claimKey`. The worst status wins; between equals the first one stays, so
 * evidence names the first offender.
 */
export function dedupeResults(results: readonly Result[]): Result[] {
  const kept = new Map<string, Result>();
  for (const result of results) {
    const key = resultKey(result);
    const current = kept.get(key);
    if (current === undefined || SEVERITY[result.status] > SEVERITY[current.status])
      kept.set(key, result);
  }
  return [...kept.values()];
}

export function compareResults(left: Result, right: Result): number {
  return (
    compareCodeUnits(left.location.file, right.location.file) ||
    left.location.line - right.location.line ||
    compareCodeUnits(left.check, right.check)
  );
}

export function summarize(results: readonly Result[]): Summary {
  const count = (status: Status): number =>
    results.filter((result) => result.status === status).length;
  return {
    facts: results.length,
    wrong: count("wrong"),
    warn: count("warn"),
    pass: count("pass"),
    unchecked: count("unchecked"),
  };
}

/** docs/architecture.md section 11. Tool errors (2) never reach a report. */
export function exitCodeFor(summary: Summary, strict: boolean): 0 | 1 {
  if (summary.wrong > 0) return 1;
  if (strict && summary.warn + summary.unchecked > 0) return 1;
  return 0;
}

export function buildReport(results: readonly Result[], meta: ReportMeta): Report {
  const merged = dedupeResults(results).sort(compareResults);
  const summary = summarize(merged);
  return {
    results: merged,
    summary,
    files: [...meta.files].sort(compareCodeUnits),
    aliases: [...(meta.aliases ?? [])].sort((left, right) =>
      compareCodeUnits(left.path, right.path),
    ),
    truncated: meta.truncated,
    exitCode: exitCodeFor(summary, meta.strict),
  };
}
