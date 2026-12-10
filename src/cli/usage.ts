// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet usage`: the usage page. Counts measured
// from brain.db come first; eval results from the test set come after, in
// their own section, read from `eval/results.json` in the data dir when the
// user put one there with `npm run eval:run -- --out <that path>`.

import * as path from "node:path";
import { ok, type Result } from "../core/result.js";
import { readDataFile } from "../fs/data-fs.js";
import {
  EVAL_RESULTS_FILE,
  EVAL_RESULTS_MAX_BYTES,
  measureUsage,
  parseEvalResults,
  type EvalResults,
  type MeasuredUsage,
} from "../memory/usage.js";
import { usagePageLines } from "../messages.js";
import { readStore, withSweptStore, type StoreRequest } from "./ask.js";
import type { ToolError } from "./tool-error.js";

export type EvalSectionProblem =
  "unreadable" | "not-a-file" | "too-large" | "not-utf8" | "not-json" | "wrong-shape";

/** The test-set section of the page. `path` is the OS path of the results file. */
export type EvalSection =
  | { readonly kind: "missing"; readonly path: string }
  | { readonly kind: "invalid"; readonly path: string; readonly problem: EvalSectionProblem }
  | { readonly kind: "results"; readonly path: string; readonly results: EvalResults };

export interface UsagePage {
  readonly dataDir: string;
  readonly measured: MeasuredUsage;
  readonly evalSection: EvalSection;
}

/** The lines to print on stdout. */
export function runUsage(request: StoreRequest): Result<readonly string[], ToolError> {
  return withSweptStore(request, (context) => {
    const measured = readStore(context, () => measureUsage(context.database));
    if (measured.kind === "error") return measured;
    const page: UsagePage = {
      dataDir: request.dataDir,
      measured: measured.value,
      evalSection: readEvalSection(request.dataDir, request.platform),
    };
    return ok(usagePageLines(page));
  });
}

/** A results file that cannot be used is shown as such; the measured counts still print. */
function readEvalSection(dataDir: string, platform: string): EvalSection {
  const paths = platform === "win32" ? path.win32 : path.posix;
  const osPath = paths.join(dataDir, ...EVAL_RESULTS_FILE.split("/"));
  const read = readDataFile(dataDir, EVAL_RESULTS_FILE, EVAL_RESULTS_MAX_BYTES);
  if (read.kind === "error") {
    const problem: EvalSectionProblem =
      read.error.kind === "not-a-file" ||
      read.error.kind === "too-large" ||
      read.error.kind === "not-utf8"
        ? read.error.kind
        : "unreadable";
    return { kind: "invalid", path: osPath, problem };
  }
  if (read.value.kind === "missing") return { kind: "missing", path: osPath };
  const parsed = parseEvalResults(read.value.text);
  return parsed.kind === "ok"
    ? { kind: "results", path: osPath, results: parsed.results }
    : { kind: "invalid", path: osPath, problem: parsed.problem.kind };
}
