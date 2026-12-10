// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The tuning flag of the Thai runner: `--params key=value,key=value`
// overrides Lomet's parameters for a tune-split run. The test split refuses
// it (run.ts), so test-split numbers always come from the frozen parameters.

import type { LometFrozenParams } from "../config.js";
import { err, ok, type Result } from "../result.js";

export type ParamValue = LometFrozenParams[string];

export type ParamsError =
  | { readonly kind: "malformed"; readonly entry: string }
  | { readonly kind: "duplicate"; readonly key: string }
  | { readonly kind: "unknown"; readonly key: string }
  | { readonly kind: "wrong-type"; readonly key: string; readonly expected: string };

// Both anchored, with one unbounded run each, so linear in the input.
const PARAM_KEY = /^[A-Za-z][A-Za-z0-9_.]*$/;
const DECIMAL = /^-?\d+(?:\.\d+)?$/;

function inferValue(raw: string): ParamValue {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (!DECIMAL.test(raw)) return raw;
  // A digit run too long for a double becomes Infinity, which JSON writes as null.
  const number = Number(raw);
  return Number.isFinite(number) ? number : raw;
}

// With a frozen value to compare against, the override must have its type.
function typedValue(raw: string, frozen: ParamValue | undefined): ParamValue | null {
  if (frozen === undefined) return inferValue(raw);
  if (typeof frozen === "string") return raw;
  const value = inferValue(raw);
  return typeof value === typeof frozen ? value : null;
}

/**
 * Parses the overrides and lays them over the frozen parameters. Keys must
 * already exist when the parameters are frozen, so a typo cannot be ignored.
 */
export function parseTuneParams(
  text: string,
  frozen: LometFrozenParams | null,
): Result<LometFrozenParams, ParamsError> {
  const overrides = new Map<string, ParamValue>();
  for (const entry of text.split(",")) {
    const equals = entry.indexOf("=");
    const key = equals === -1 ? entry : entry.slice(0, equals);
    const raw = entry.slice(equals + 1);
    if (equals === -1 || raw === "" || !PARAM_KEY.test(key)) {
      return err({ kind: "malformed", entry });
    }
    if (overrides.has(key)) return err({ kind: "duplicate", key });
    // Own keys only: "constructor" must not find Object.prototype.constructor.
    const frozenValue = frozen !== null && Object.hasOwn(frozen, key) ? frozen[key] : undefined;
    if (frozen !== null && frozenValue === undefined) return err({ kind: "unknown", key });
    const value = typedValue(raw, frozenValue);
    if (value === null) {
      return err({ kind: "wrong-type", key, expected: typeof frozenValue });
    }
    overrides.set(key, value);
  }
  return ok({ ...frozen, ...Object.fromEntries(overrides) });
}
