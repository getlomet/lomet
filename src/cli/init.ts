// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet init` (docs/architecture.md D4): writes the commented default lomet.yaml at
// the root. Never overwrites without --force; an existing file is exit 2.

import { CONFIG_FILE_NAME, renderDefaultConfig } from "../config/load.js";
import { writeRootFile } from "../fs/safe-fs.js";
import { initCreatedLines } from "../messages.js";
import type { ToolError } from "./tool-error.js";

export type InitOutcome =
  | { readonly kind: "ok"; readonly lines: readonly string[] }
  | { readonly kind: "error"; readonly error: ToolError };

export function runInit(rootDir: string, force: boolean): InitOutcome {
  const outcome = writeRootFile(rootDir, CONFIG_FILE_NAME, renderDefaultConfig(), force);
  switch (outcome.kind) {
    case "created":
    case "replaced":
      return { kind: "ok", lines: initCreatedLines(outcome.kind === "replaced") };
    case "exists":
      return { kind: "error", error: { code: "config-exists" } };
    case "not-a-file":
    case "invalid-path":
    case "unreadable":
      return { kind: "error", error: { code: "config-write-failed", path: CONFIG_FILE_NAME } };
  }
}
