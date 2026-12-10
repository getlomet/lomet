// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Reads and parses `lomet.yaml` (docs/architecture.md section 9, D3). The file is
// optional at the root; an explicit `--config` path must exist.

import { parseAllDocuments, visit, type Document, type YAMLError } from "yaml";
import type { RepoFs } from "../fs/safe-fs.js";
import { DEFAULT_CONFIG_TEMPLATE } from "../messages.js";
import { DEFAULT_CONFIG, validateConfig, type Config, type ConfigError } from "./schema.js";

export const CONFIG_FILE_NAME = "lomet.yaml";
export const MAX_CONFIG_BYTES = 64 * 1024;

export type ConfigOutcome =
  | { readonly kind: "ok"; readonly config: Config; readonly source: "default" | "file" }
  | { readonly kind: "error"; readonly path: string; readonly errors: readonly ConfigError[] };

/**
 * Loads the config. With no explicit path, a missing root `lomet.yaml` means
 * defaults. `explicitPath` is a repo-relative POSIX path from `--config`.
 */
export function loadConfig(repoFs: RepoFs, explicitPath?: string): ConfigOutcome {
  const configPath = explicitPath ?? CONFIG_FILE_NAME;
  const read = repoFs.readText(configPath, MAX_CONFIG_BYTES);
  const fail = (error: ConfigError): ConfigOutcome => ({
    kind: "error",
    path: configPath,
    errors: [error],
  });
  switch (read.kind) {
    case "ok": {
      const parsed = parseConfigText(read.text);
      return parsed.kind === "ok"
        ? { kind: "ok", config: parsed.config, source: "file" }
        : { kind: "error", path: configPath, errors: parsed.errors };
    }
    case "missing":
      return explicitPath === undefined
        ? { kind: "ok", config: DEFAULT_CONFIG, source: "default" }
        : fail({ key: "", problem: { code: "missing" } });
    case "too-large":
      return fail({ key: "", problem: { code: "too-large", maxBytes: read.maxBytes } });
    case "not-a-file":
      return fail({ key: "", problem: { code: "not-a-file" } });
    case "outside-root":
      return fail({ key: "", problem: { code: "outside-root" } });
    case "invalid-path":
    case "unreadable":
      return fail({ key: "", problem: { code: "unreadable" } });
  }
}

export type ConfigParse =
  | { readonly kind: "ok"; readonly config: Config }
  | { readonly kind: "error"; readonly errors: readonly ConfigError[] };

const fail = (problem: ConfigError["problem"]): ConfigParse => ({
  kind: "error",
  errors: [{ key: "", problem }],
});

/**
 * Parses and validates config text. `parseAllDocuments` rather than `parse`,
 * with the same options, so syntax errors, aliases, unknown tags and extra
 * documents all become values without relying on exception types or
 * messages.
 */
export function parseConfigText(text: string): ConfigParse {
  const documents = parseAllDocuments(text, {
    customTags: [],
    uniqueKeys: true,
    prettyErrors: false,
    logLevel: "silent",
  });
  const [document, extra] = documents;
  // An empty or comment-only file holds no document: the same as `null`.
  if (document === undefined) return validated(null);
  const [firstError] = document.errors;
  if (firstError !== undefined) return fail(syntaxProblem(text, firstError));
  if (extra !== undefined) return fail({ code: "multiple-documents" });
  // Unknown tags (for example `!!js/function`) are warnings that quietly
  // turn into strings; reject them so the file means what it says.
  if (document.warnings.length > 0) return fail({ code: "unsupported-tag" });
  if (containsAlias(document)) return fail({ code: "alias-not-allowed" });
  return validated(document.toJS({ maxAliasCount: 0 }));
}

function validated(value: unknown): ConfigParse {
  const validation = validateConfig(value);
  return validation.kind === "ok"
    ? { kind: "ok", config: validation.config }
    : { kind: "error", errors: validation.errors };
}

// 1-based line and column of the error offset, counted by hand so the
// parser's pretty-printing (which quotes file content) stays off.
function syntaxProblem(text: string, error: YAMLError): ConfigError["problem"] {
  const offset = Math.min(error.pos[0], text.length);
  let line = 1;
  let lineStart = 0;
  for (let index = 0; index < offset; index++) {
    if (text.charCodeAt(index) === 0x0a) {
      line++;
      lineStart = index + 1;
    }
  }
  return { code: "syntax", line, column: offset - lineStart + 1 };
}

function containsAlias(document: Document): boolean {
  let found = false;
  visit(document, {
    Alias() {
      found = true;
      return visit.BREAK;
    },
  });
  return found;
}

/** The commented default `lomet.yaml` that `lomet init` writes. */
export function renderDefaultConfig(): string {
  return DEFAULT_CONFIG_TEMPLATE.replace(
    "{warnDays}",
    String(DEFAULT_CONFIG.expiry.warnDays),
  ).replace("{verifiedTtlDays}", String(DEFAULT_CONFIG.expiry.verifiedTtlDays));
}
