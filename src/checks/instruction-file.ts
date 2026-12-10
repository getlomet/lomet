// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// An instruction file found by the walk or named in `include` that cannot be
// read is one unchecked result at line 1 (docs/architecture.md section 11). Files named
// on the command line are a tool error instead; core/run decides which.

import type { Result } from "../core/types.js";
import { clean, uncheckedResult } from "./check.js";

export type FileProblem =
  "file-unreadable" | "file-too-large" | "file-missing" | "file-outside-root";

export function instructionFileResult(filePath: string, problem: FileProblem): Result {
  return uncheckedResult(
    "instruction-file",
    { location: { file: clean(filePath), line: 1 } },
    { reason: problem },
  );
}
