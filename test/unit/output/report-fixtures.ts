// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Small hand-built reports for renderer tests. Content is synthetic.

import { buildReport } from "../../../src/core/report.js";
import type { FileAlias, Report, Result } from "../../../src/core/types.js";

export function passAt(file: string, line: number): Result {
  return {
    check: "path",
    status: "pass",
    location: { file, line },
    messageId: "fact.current",
    params: {},
  };
}

export function nodeWrongAt(file: string, line: number): Result {
  return {
    check: "node-version",
    status: "wrong",
    location: { file, line },
    messageId: "node-version.mismatch",
    params: { claimed: "18", source: ".nvmrc", actual: "20" },
    evidence: { source: ".nvmrc", expected: "20", actual: "18" },
  };
}

export function expiresAt(file: string, line: number, days: number): Result {
  return {
    check: "expiry",
    status: "warn",
    location: { file, line },
    messageId: "expiry.expires-soon",
    params: { date: "2026-11-23", days },
  };
}

export function uncheckedAt(file: string, line: number): Result {
  return {
    check: "script",
    status: "unchecked",
    location: { file, line },
    messageId: "fact.unchecked",
    params: { reason: "no-package-json" },
  };
}

export function report(
  results: readonly Result[],
  options: { truncated?: boolean; aliases?: readonly FileAlias[]; strict?: boolean } = {},
): Report {
  const files = [...new Set(results.map((result) => result.location.file))];
  return buildReport(results, {
    files,
    aliases: options.aliases ?? [],
    truncated: options.truncated ?? false,
    strict: options.strict ?? false,
  });
}

/** Fourteen passing facts in AGENTS.md. */
export function allPass(): Report {
  return report(Array.from({ length: 14 }, (_, index) => passAt("AGENTS.md", index + 1)));
}
