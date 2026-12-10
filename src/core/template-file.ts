// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Instruction files that describe some other project (docs/architecture.md D18): a
// project template, a test fixture or an example app. Pure; no disk access.

import type { InstructionFile } from "./types.js";

/** Directory names, matched case-sensitively as whole path segments. */
export const TEMPLATE_DIRECTORY_NAMES: readonly string[] = [
  "template",
  "templates",
  "fixture",
  "fixtures",
  "example",
  "examples",
];

/**
 * True for a file the walk found under a template, fixture or example
 * directory. Such a file describes the project it generates or stands in
 * for, not this repo, so its path and script claims are not checked. A file
 * the user named (a config `include` or a file argument) is checked normally.
 */
export function isTemplateFile(file: InstructionFile): boolean {
  if (file.origin !== "discovered") return false;
  const dirs = file.scopeDir === "." ? [] : file.scopeDir.split("/");
  return dirs.some((segment) => TEMPLATE_DIRECTORY_NAMES.includes(segment));
}
