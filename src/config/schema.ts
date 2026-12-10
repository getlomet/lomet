// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The shape of `lomet.yaml` (docs/architecture.md section 9) and its strict validation.
// Input is the plain value the YAML parser produced; output is a resolved
// Config with defaults, or every problem found. Problems are codes with
// parameters; English copy comes from messages.ts.

import { TTL_DAYS_RANGE } from "../core/annotations.js";
import { globProblem } from "../core/glob.js";
import { CHECK_IDS, type ConfigurableCheckId } from "../core/types.js";

export interface ExpiryConfig {
  readonly warnDays: number;
  readonly verifiedTtlDays: number;
}

export interface Config {
  readonly version: 1;
  /** Repo-relative POSIX paths of extra instruction files. */
  readonly include: readonly string[];
  /** Repo-relative paths or simple globs to skip. */
  readonly ignore: readonly string[];
  readonly expiry: ExpiryConfig;
  readonly checks: Readonly<Record<ConfigurableCheckId, boolean>>;
}

export const WARN_DAYS_RANGE = { min: 0, max: 365 } as const;
export const VERIFIED_TTL_DAYS_RANGE = TTL_DAYS_RANGE;

export const DEFAULT_CONFIG: Config = {
  version: 1,
  include: [],
  ignore: [],
  expiry: { warnDays: 14, verifiedTtlDays: 90 },
  checks: {
    "node-version": true,
    "go-version": true,
    "package-manager": true,
    script: true,
    "make-target": true,
    path: true,
    conflict: true,
    expiry: true,
  },
};

export type ExpectedType = "mapping" | "list" | "string" | "boolean" | "whole-number";

export type ConfigPathProblem =
  "empty" | "absolute" | "dot-dot" | "empty-segment" | "backslash" | "unsupported-syntax";

export type ConfigProblem =
  | { readonly code: "syntax"; readonly line: number; readonly column: number }
  | { readonly code: "alias-not-allowed" }
  | { readonly code: "multiple-documents" }
  | { readonly code: "unsupported-tag" }
  | { readonly code: "too-large"; readonly maxBytes: number }
  | { readonly code: "missing" }
  | { readonly code: "not-a-file" }
  | { readonly code: "outside-root" }
  | { readonly code: "unreadable" }
  | { readonly code: "unknown-key" }
  | { readonly code: "required" }
  | { readonly code: "wrong-type"; readonly expected: ExpectedType }
  | { readonly code: "out-of-range"; readonly min: number; readonly max: number }
  | { readonly code: "unsupported-version"; readonly supported: 1 }
  | { readonly code: "invalid-path"; readonly reason: ConfigPathProblem }
  | { readonly code: "duplicate-entry" };

export interface ConfigError {
  /** Dotted key, for example "expiry.warn_days" or "include[2]"; "" for the whole file. */
  readonly key: string;
  readonly problem: ConfigProblem;
}

export type ConfigValidation =
  | { readonly kind: "ok"; readonly config: Config }
  | { readonly kind: "error"; readonly errors: readonly ConfigError[] };

type PlainMapping = Readonly<Record<string, unknown>>;

function isMapping(value: unknown): value is PlainMapping {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const TOP_LEVEL_KEYS = ["version", "include", "ignore", "expiry", "checks"];
const EXPIRY_KEYS = ["warn_days", "verified_ttl_days"];

/** Validates the parsed YAML value of a `lomet.yaml`. */
export function validateConfig(value: unknown): ConfigValidation {
  const errors: ConfigError[] = [];
  const report = (key: string, problem: ConfigProblem): void => {
    errors.push({ key, problem });
  };

  if (!isMapping(value)) {
    // An empty file parses to null: the only thing missing is the version.
    if (value === null) report("version", { code: "required" });
    else report("", { code: "wrong-type", expected: "mapping" });
    return { kind: "error", errors };
  }

  reportUnknownKeys(value, TOP_LEVEL_KEYS, "", report);

  if (!Object.hasOwn(value, "version")) {
    report("version", { code: "required" });
  } else if (value.version !== 1) {
    report(
      "version",
      isWholeNumber(value.version)
        ? { code: "unsupported-version", supported: 1 }
        : { code: "wrong-type", expected: "whole-number" },
    );
  }

  const include = readPathList(value, "include", "file", report);
  const ignore = readPathList(value, "ignore", "glob", report);
  const expiry = readExpiry(value, report);
  const checks = readChecks(value, report);

  if (errors.length > 0) return { kind: "error", errors };
  return { kind: "ok", config: { version: 1, include, ignore, expiry, checks } };
}

type Reporter = (key: string, problem: ConfigProblem) => void;

function childKey(parent: string, key: string): string {
  return parent === "" ? key : `${parent}.${key}`;
}

function reportUnknownKeys(
  mapping: PlainMapping,
  known: readonly string[],
  parent: string,
  report: Reporter,
): void {
  for (const key of Object.keys(mapping)) {
    if (!known.includes(key)) report(childKey(parent, key), { code: "unknown-key" });
  }
}

function isWholeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function readPathList(
  mapping: PlainMapping,
  key: "include" | "ignore",
  kind: "file" | "glob",
  report: Reporter,
): readonly string[] {
  if (!Object.hasOwn(mapping, key)) return [];
  const value = mapping[key];
  if (!Array.isArray(value)) {
    report(key, { code: "wrong-type", expected: "list" });
    return [];
  }
  const paths: string[] = [];
  value.forEach((entry: unknown, index) => {
    const entryKey = `${key}[${String(index)}]`;
    if (typeof entry !== "string") {
      report(entryKey, { code: "wrong-type", expected: "string" });
      return;
    }
    const problem = kind === "file" ? filePathProblem(entry) : globPathProblem(entry);
    if (problem !== undefined) {
      report(entryKey, { code: "invalid-path", reason: problem });
      return;
    }
    const normalised = normaliseConfigPath(entry);
    if (paths.includes(normalised)) {
      report(entryKey, { code: "duplicate-entry" });
      return;
    }
    paths.push(normalised);
  });
  return paths;
}

function globPathProblem(entry: string): ConfigPathProblem | undefined {
  if (entry.includes("\\")) return "backslash";
  return globProblem(normaliseConfigPath(entry));
}

function filePathProblem(entry: string): ConfigPathProblem | undefined {
  if (entry.includes("*")) return "unsupported-syntax";
  if (entry.endsWith("/")) return "empty-segment";
  return globPathProblem(entry);
}

// "./docs/a.md" and "docs/a.md" name the same file.
function normaliseConfigPath(entry: string): string {
  return entry
    .split("/")
    .filter((segment) => segment !== ".")
    .join("/");
}

function readExpiry(mapping: PlainMapping, report: Reporter): ExpiryConfig {
  const defaults = DEFAULT_CONFIG.expiry;
  if (!Object.hasOwn(mapping, "expiry")) return defaults;
  const value = mapping.expiry;
  if (!isMapping(value)) {
    report("expiry", { code: "wrong-type", expected: "mapping" });
    return defaults;
  }
  reportUnknownKeys(value, EXPIRY_KEYS, "expiry", report);
  return {
    warnDays: readWholeNumber(value, "warn_days", WARN_DAYS_RANGE, defaults.warnDays, report),
    verifiedTtlDays: readWholeNumber(
      value,
      "verified_ttl_days",
      VERIFIED_TTL_DAYS_RANGE,
      defaults.verifiedTtlDays,
      report,
    ),
  };
}

function readWholeNumber(
  mapping: PlainMapping,
  key: string,
  range: { readonly min: number; readonly max: number },
  fallback: number,
  report: Reporter,
): number {
  if (!Object.hasOwn(mapping, key)) return fallback;
  const value = mapping[key];
  const fullKey = `expiry.${key}`;
  if (typeof value !== "number") {
    report(fullKey, { code: "wrong-type", expected: "whole-number" });
    return fallback;
  }
  if (!Number.isSafeInteger(value) || value < range.min || value > range.max) {
    report(fullKey, { code: "out-of-range", min: range.min, max: range.max });
    return fallback;
  }
  return value;
}

function isCheckId(key: string): key is ConfigurableCheckId {
  return CHECK_IDS.some((id) => id === key);
}

function readChecks(
  mapping: PlainMapping,
  report: Reporter,
): Readonly<Record<ConfigurableCheckId, boolean>> {
  const checks: Record<ConfigurableCheckId, boolean> = { ...DEFAULT_CONFIG.checks };
  if (!Object.hasOwn(mapping, "checks")) return checks;
  const value = mapping.checks;
  if (!isMapping(value)) {
    report("checks", { code: "wrong-type", expected: "mapping" });
    return checks;
  }
  for (const [key, enabled] of Object.entries(value)) {
    const fullKey = `checks.${key}`;
    if (!isCheckId(key)) {
      report(fullKey, { code: "unknown-key" });
    } else if (typeof enabled !== "boolean") {
      report(fullKey, { code: "wrong-type", expected: "boolean" });
    } else {
      checks[key] = enabled;
    }
  }
  return checks;
}
