// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Machine output (docs/architecture.md D7). The document conforms to
// schema/lomet-check.v1.schema.json. Never colored, never Tenu.

import { compareCodeUnits } from "../core/repo-path.js";
import { stripControlCharacters } from "../core/sanitize.js";
import type { CheckId, Report, Result, Status, UncheckedReason } from "../core/types.js";
import { resultMessages, type ResultMessage } from "../messages.js";

export const SCHEMA_VERSION = 1;

export interface JsonFile {
  readonly path: string;
  readonly aliasOf?: string;
}

export interface JsonEvidence {
  readonly source: string;
  readonly expected?: string;
  readonly actual?: string;
}

export interface JsonResult {
  readonly check: CheckId;
  readonly status: Status;
  readonly file: string;
  readonly line: number;
  readonly message: string;
  readonly reason?: UncheckedReason;
  readonly evidence?: JsonEvidence;
  readonly related?: readonly { readonly file: string; readonly line: number }[];
}

export interface JsonDocument {
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly tool: { readonly name: "lomet"; readonly version: string };
  readonly today: string;
  readonly root: ".";
  readonly truncated: boolean;
  readonly summary: {
    readonly facts: number;
    readonly wrong: number;
    readonly warn: number;
    readonly pass: number;
    readonly unchecked: number;
    readonly exitCode: 0 | 1;
  };
  readonly files: readonly JsonFile[];
  readonly results: readonly JsonResult[];
}

export interface JsonMeta {
  readonly version: string;
  readonly today: string;
}

const clean = stripControlCharacters;

function jsonEvidence(result: Result): { readonly evidence?: JsonEvidence } {
  const evidence = result.evidence;
  if (evidence === undefined) return {};
  return {
    evidence: {
      source: clean(evidence.source),
      ...(evidence.expected === undefined ? {} : { expected: clean(evidence.expected) }),
      ...(evidence.actual === undefined ? {} : { actual: clean(evidence.actual) }),
    },
  };
}

function jsonResult({ result, message }: ResultMessage): JsonResult {
  return {
    check: result.check,
    status: result.status,
    file: clean(result.location.file),
    line: result.location.line,
    message,
    ...(result.messageId === "fact.unchecked" ? { reason: result.params.reason } : {}),
    ...jsonEvidence(result),
    ...(result.related === undefined
      ? {}
      : {
          related: result.related.map((location) => ({
            file: clean(location.file),
            line: location.line,
          })),
        }),
  };
}

function jsonFiles(report: Report): JsonFile[] {
  const files: JsonFile[] = [
    ...report.files.map((path) => ({ path: clean(path) })),
    ...report.aliases.map((alias) => ({ path: clean(alias.path), aliasOf: clean(alias.aliasOf) })),
  ];
  return files.sort((left, right) => compareCodeUnits(left.path, right.path));
}

export function buildJsonDocument(report: Report, meta: JsonMeta): JsonDocument {
  const { summary } = report;
  return {
    schemaVersion: SCHEMA_VERSION,
    tool: { name: "lomet", version: meta.version },
    today: meta.today,
    root: ".",
    truncated: report.truncated,
    summary: {
      facts: summary.facts,
      wrong: summary.wrong,
      warn: summary.warn,
      pass: summary.pass,
      unchecked: summary.unchecked,
      exitCode: report.exitCode,
    },
    files: jsonFiles(report),
    results: resultMessages(report.results).map(jsonResult),
  };
}

/** The stdout text: one pretty-printed document and a newline. */
export function renderJson(report: Report, meta: JsonMeta): string {
  return `${JSON.stringify(buildJsonDocument(report, meta), null, 2)}\n`;
}
