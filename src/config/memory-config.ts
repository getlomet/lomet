// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// ~/.lomet/config.toml (docs/memory-design.md A3). Keys:
// view.enabled, view.path and view.exclude_kinds. Unknown keys are errors.
// Pure: the caller reads and writes the file through src/fs/data-fs.ts.

import { err, ok, type Result } from "../core/result.js";
import { VIEW_HMAC_KEY_FILE } from "../fs/data-dir.js";
import { parseRepoPath } from "../fs/safe-fs.js";
import { FACT_KINDS, type FactKind } from "../memory/types.js";
import { MEMORY_CONFIG_VIEW_DISABLED_TEMPLATE } from "../messages.js";
import { parseToml, tomlLines, type TomlDocument, type TomlError } from "./toml-subset.js";

export const MEMORY_CONFIG_FILE = "config.toml";

/** Larger files are refused before parsing. */
export const MAX_MEMORY_CONFIG_BYTES = 1024 * 1024;

export interface ViewConfig {
  readonly enabled: boolean;
  /** POSIX path of the markdown view, relative to the data dir. */
  readonly path: string;
  /** Kinds left out of the view. Pending items are always left out. */
  readonly excludeKinds: readonly FactKind[];
}

export interface MemoryConfig {
  readonly view: ViewConfig;
}

export const DEFAULT_MEMORY_CONFIG: MemoryConfig = {
  view: { enabled: true, path: "export/lomet-wiki", excludeKinds: [] },
};

export type MemoryConfigExpected = "boolean" | "string" | "kind-list";

export type MemoryConfigProblem =
  | { readonly code: "toml"; readonly error: TomlError }
  | { readonly code: "unknown-key"; readonly key: string; readonly line: number }
  | {
      readonly code: "wrong-type";
      readonly key: string;
      readonly line: number;
      readonly expected: MemoryConfigExpected;
    }
  /** view.path is not a plain relative path, or names a file Lomet owns. */
  | { readonly code: "invalid-path"; readonly key: string; readonly line: number };

// Entries Lomet keeps at the top of the data dir (A2); the view must not
// write over or into them. Lower case, and compared lower-cased, because
// the default macOS and Windows file systems ignore case.
const RESERVED_TOP_LEVEL = new Set([
  "brain.db",
  "brain.db-wal",
  "brain.db-shm",
  "backups",
  "config.toml",
  "hook-errors.log",
  VIEW_HMAC_KEY_FILE,
]);

const VIEW_TABLE = "view";
const VIEW_ENABLED = "view.enabled";

/** Parses and checks config.toml. Every problem is reported, not just the first. */
export function parseMemoryConfig(
  text: string,
): Result<MemoryConfig, readonly MemoryConfigProblem[]> {
  const parsed = parseToml(text);
  if (parsed.kind === "error") return err([{ code: "toml", error: parsed.error }]);
  return memoryConfigFrom(parsed.document);
}

function memoryConfigFrom(
  document: TomlDocument,
): Result<MemoryConfig, readonly MemoryConfigProblem[]> {
  const problems: MemoryConfigProblem[] = [];
  for (const table of document.tables) {
    if (table.key !== VIEW_TABLE) problems.push({ code: "unknown-key", ...table });
  }
  let { enabled, path, excludeKinds } = DEFAULT_MEMORY_CONFIG.view;
  for (const { key, value, line } of document.entries) {
    switch (key) {
      case VIEW_ENABLED:
        if (typeof value === "boolean") enabled = value;
        else problems.push({ code: "wrong-type", key, line, expected: "boolean" });
        break;
      case "view.path": {
        if (typeof value !== "string") {
          problems.push({ code: "wrong-type", key, line, expected: "string" });
          break;
        }
        const normalized = viewRootPath(value);
        if (normalized === undefined) problems.push({ code: "invalid-path", key, line });
        else path = normalized;
        break;
      }
      case "view.exclude_kinds": {
        const kinds = factKinds(value);
        if (kinds === undefined)
          problems.push({ code: "wrong-type", key, line, expected: "kind-list" });
        else excludeKinds = kinds;
        break;
      }
      default:
        problems.push({ code: "unknown-key", key, line });
    }
  }
  return problems.length > 0 ? err(problems) : ok({ view: { enabled, path, excludeKinds } });
}

function viewRootPath(value: string): string | undefined {
  const parsed = parseRepoPath(value);
  if (parsed.kind === "invalid-path") return undefined;
  const [first] = parsed.segments;
  if (first === undefined || RESERVED_TOP_LEVEL.has(first.toLowerCase())) return undefined;
  return parsed.segments.join("/");
}

function factKinds(value: unknown): readonly FactKind[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kinds: FactKind[] = [];
  for (const item of value as readonly unknown[]) {
    const kind = FACT_KINDS.find((candidate) => candidate === item);
    if (kind === undefined) return undefined;
    if (!kinds.includes(kind)) kinds.push(kind);
  }
  return kinds;
}

export type ViewDisabledEdit =
  { readonly kind: "unchanged" } | { readonly kind: "changed"; readonly text: string };

/**
 * The config text with `view.enabled = false`, for
 * `lomet install --no-markdown-view`. `current` is undefined when there is no
 * config.toml yet. Only the one value or line changes; comments, other keys
 * and line endings stay as they were. An invalid config is refused, never
 * rewritten.
 */
export function withMarkdownViewDisabled(
  current: string | undefined,
): Result<ViewDisabledEdit, readonly MemoryConfigProblem[]> {
  if (current === undefined || current.trim() === "") {
    return ok({ kind: "changed", text: MEMORY_CONFIG_VIEW_DISABLED_TEMPLATE });
  }
  const parsed = parseToml(current);
  if (parsed.kind === "error") return err([{ code: "toml", error: parsed.error }]);
  const checked = memoryConfigFrom(parsed.document);
  if (checked.kind === "error") return checked;
  if (!checked.value.view.enabled) return ok({ kind: "unchanged" });
  const text = editedText(current, parsed.document);
  // The edit is ours, so a result that does not read back as disabled is a bug.
  const reread = parseMemoryConfig(text);
  if (reread.kind !== "ok" || reread.value.view.enabled) {
    throw new Error("config.toml edit did not disable the markdown view");
  }
  return ok({ kind: "changed", text });
}

function editedText(current: string, document: TomlDocument): string {
  const newline = current.includes("\r\n") ? "\r\n" : "\n";
  const bom = current.startsWith("﻿") ? "﻿" : "";
  const lines = [...tomlLines(current)];
  const entry = document.entries.find((candidate) => candidate.key === VIEW_ENABLED);
  if (entry !== undefined) {
    const index = entry.line - 1;
    const lineText = lines[index] ?? "";
    lines[index] = `${lineText.slice(0, entry.valueStart)}false${lineText.slice(entry.valueEnd)}`;
    return bom + lines.join(newline);
  }
  const table = document.tables.find((candidate) => candidate.key === VIEW_TABLE);
  if (table !== undefined) {
    lines.splice(table.line, 0, "enabled = false");
    return bom + lines.join(newline);
  }
  if (document.entries.some((candidate) => candidate.key.startsWith(`${VIEW_TABLE}.`))) {
    // Dotted view.* keys sit in the root table, which ends at the first
    // header, so the new key goes first.
    lines.unshift("view.enabled = false");
    return bom + lines.join(newline);
  }
  if (lines.at(-1) !== "") lines.push("");
  lines.push("[view]", "enabled = false", "");
  return bom + lines.join(newline);
}
