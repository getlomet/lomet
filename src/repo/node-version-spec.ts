// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Reduces a Node version source (`.nvmrc`, `.node-version`, `engines.node`,
// `volta.node`) to the majors it allows. A small hand-written subset of npm
// semver ranges: exact and partial versions with x wildcards, the operators
// `>= > <= < = ^ ~`, space-separated AND, `||` OR and `A - B` hyphen ranges.
// Everything else is `unsupported`, which later means unchecked: never a guess.

import type { NodeVersionSpec } from "../core/types.js";

const ALIASES = ["node", "latest", "stable", "current", "lts", "iojs", "system"];

interface PartialVersion {
  /** `undefined` for a wildcard. */
  readonly major: number | undefined;
  readonly minor: number | undefined;
  readonly patch: number | undefined;
}

interface Bounds {
  readonly lower: number | undefined;
  readonly upper: number | undefined;
}

const OPERATORS = [">=", "<=", ">", "<", "=", "^", "~"] as const;
type Operator = (typeof OPERATORS)[number] | "";

const MAX_PART_DIGITS = 6;

function parsePart(part: string): number | undefined | "invalid" {
  if (part === "x" || part === "X" || part === "*") return undefined;
  if (part === "" || part.length > MAX_PART_DIGITS) return "invalid";
  let value = 0;
  for (let index = 0; index < part.length; index++) {
    const code = part.charCodeAt(index);
    if (code < 0x30 || code > 0x39) return "invalid";
    value = value * 10 + (code - 0x30);
  }
  return value;
}

function parseVersion(text: string): PartialVersion | undefined {
  const body = text.startsWith("v") || text.startsWith("V") ? text.slice(1) : text;
  const parts = body.split(".");
  if (parts.length > 3) return undefined;
  const [major, minor, patch] = parts.map(parsePart);
  if (major === "invalid" || minor === "invalid" || patch === "invalid") return undefined;
  return { major, minor, patch };
}

function splitOperator(token: string): { operator: Operator; rest: string } {
  for (const operator of OPERATORS) {
    if (token.startsWith(operator)) return { operator, rest: token.slice(operator.length) };
  }
  return { operator: "", rest: token };
}

function comparatorBounds(operator: Operator, version: PartialVersion): Bounds | undefined {
  const { major, minor, patch } = version;
  if (major === undefined) {
    // `*`, `x`, `>=x`: no information about the major.
    return { lower: undefined, upper: undefined };
  }
  switch (operator) {
    case "":
    case "=":
    case "^":
    case "~":
      return { lower: major, upper: major };
    case ">=":
      return { lower: major, upper: undefined };
    case ">":
      // `>18` is above every 18.x; `>18.2` still allows 18.
      return { lower: minor === undefined ? major + 1 : major, upper: undefined };
    case "<=":
      return { lower: undefined, upper: major };
    case "<": {
      // `<23` and `<23.0.0` exclude 23; `<23.1` allows 23.0.
      const excludesMajor = (minor ?? 0) === 0 && (patch ?? 0) === 0;
      return { lower: undefined, upper: excludesMajor ? major - 1 : major };
    }
  }
}

function andBounds(tokens: readonly string[]): Bounds | undefined {
  let lower: number | undefined;
  let upper: number | undefined;
  const merge = (bounds: Bounds): void => {
    if (bounds.lower !== undefined)
      lower = lower === undefined ? bounds.lower : Math.max(lower, bounds.lower);
    if (bounds.upper !== undefined)
      upper = upper === undefined ? bounds.upper : Math.min(upper, bounds.upper);
  };

  // `A - B` hyphen range.
  if (tokens.length === 3 && tokens[1] === "-") {
    const from = parseVersion(tokens[0] ?? "");
    const to = parseVersion(tokens[2] ?? "");
    if (from === undefined || to === undefined) return undefined;
    const fromBounds = comparatorBounds(">=", from);
    const toBounds = comparatorBounds("<=", to);
    if (fromBounds === undefined || toBounds === undefined) return undefined;
    merge(fromBounds);
    merge(toBounds);
    return { lower, upper };
  }

  for (let index = 0; index < tokens.length; index++) {
    const split = splitOperator(tokens[index] ?? "");
    const operator = split.operator;
    let rest = split.rest;
    // `>= 18` with a space after the operator.
    if (rest === "" && operator !== "") {
      index++;
      rest = tokens[index] ?? "";
    }
    const version = parseVersion(rest);
    if (version === undefined) return undefined;
    const bounds = comparatorBounds(operator, version);
    if (bounds === undefined) return undefined;
    merge(bounds);
  }
  return { lower, upper };
}

function splitWords(text: string): string[] {
  return text
    .split(" ")
    .flatMap((part) => part.split("\t"))
    .filter((word) => word !== "");
}

export function parseNodeVersionSpec(raw: string): NodeVersionSpec {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (ALIASES.includes(lower) || lower.startsWith("lts/")) return { kind: "alias", alias: trimmed };
  const unsupported: NodeVersionSpec = { kind: "unsupported", raw: trimmed };
  if (trimmed === "") return unsupported;

  let minMajor: number | undefined;
  let maxMajor: number | "unbounded" | undefined;
  for (const alternative of trimmed.split("||")) {
    const tokens = splitWords(alternative);
    if (tokens.length === 0) return unsupported;
    const bounds = andBounds(tokens);
    // A range with no lower bound says nothing about the minimum major.
    if (bounds?.lower === undefined) return unsupported;
    if (bounds.upper !== undefined && bounds.upper < bounds.lower) return unsupported;
    minMajor = minMajor === undefined ? bounds.lower : Math.min(minMajor, bounds.lower);
    const upper = bounds.upper ?? "unbounded";
    if (maxMajor === undefined) maxMajor = upper;
    else if (maxMajor !== "unbounded")
      maxMajor = upper === "unbounded" ? upper : Math.max(maxMajor, upper);
  }
  if (minMajor === undefined || maxMajor === undefined) return unsupported;
  return { kind: "range", minMajor, maxMajor };
}
