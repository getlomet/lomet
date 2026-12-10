// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Thai params lock. Tuning on the tune split happens after the split
// lock (lock.ts); when it ends, `freeze` pins Lomet's parameters here, bound
// to that split lock. A test-split run needs both locks and uses only these
// parameters. Like the split lock, it is never replaced, and it lives only at
// its committed path (run.ts takes no lock path flags), so the test split can
// be scored with one set of parameters only.

import type { LometFrozenParams } from "../config.js";
import { configSha256 } from "../lock.js";
import { err, ok, type Result } from "../result.js";
import {
  invalidLock,
  isRecord,
  isSha256,
  parseLockJson,
  type LockFileError,
  type ThaiLock,
} from "./lock.js";

export const DEFAULT_THAI_PARAMS_LOCK_PATH = "eval/locks/thai-params.lock.json";

export interface ThaiParamsLock {
  readonly lockVersion: 1;
  readonly name: "thai-params";
  readonly createdAt: string;
  /** The split lock these parameters were frozen against. */
  readonly splitLock: { readonly testSplitSha256: string; readonly configSha256: string };
  readonly params: LometFrozenParams;
  readonly paramsSha256: string;
}

export type ParamsLockMismatch =
  | { readonly kind: "split-lock-mismatch" }
  | { readonly kind: "params-mismatch"; readonly expected: string; readonly actual: string };

export function createParamsLock(
  splitLock: ThaiLock,
  params: LometFrozenParams,
  createdAt: Date,
): ThaiParamsLock {
  return {
    lockVersion: 1,
    name: "thai-params",
    createdAt: createdAt.toISOString(),
    splitLock: {
      testSplitSha256: splitLock.set.testSplitSha256,
      configSha256: splitLock.configSha256,
    },
    params: { ...params },
    paramsSha256: configSha256(params),
  };
}

/** True when both locks freeze the same parameters against the same split lock. */
export function sameParamsLockTarget(left: ThaiParamsLock, right: ThaiParamsLock): boolean {
  return (
    left.paramsSha256 === right.paramsSha256 &&
    left.splitLock.testSplitSha256 === right.splitLock.testSplitSha256 &&
    left.splitLock.configSha256 === right.splitLock.configSha256
  );
}

/**
 * Checks that the params lock belongs to this split lock, and that this
 * checkout's Lomet parameters are the frozen ones.
 */
export function checkParamsLock(
  paramsLock: ThaiParamsLock,
  splitLock: ThaiLock,
  params: LometFrozenParams,
): Result<null, ParamsLockMismatch> {
  if (
    paramsLock.splitLock.testSplitSha256 !== splitLock.set.testSplitSha256 ||
    paramsLock.splitLock.configSha256 !== splitLock.configSha256
  ) {
    return err({ kind: "split-lock-mismatch" });
  }
  const actual = configSha256(params);
  return paramsLock.paramsSha256 === actual
    ? ok(null)
    : err({ kind: "params-mismatch", expected: paramsLock.paramsSha256, actual });
}

function isParamValue(value: unknown): value is LometFrozenParams[string] {
  return (
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

/** Parses and checks a params lock, including that its parameters still match their hash. */
export function parseParamsLock(text: string): Result<ThaiParamsLock, LockFileError> {
  const json = parseLockJson(text);
  if (!json.ok) return json;
  const parsed = json.value;
  if (!isRecord(parsed)) return invalidLock("the lock must be an object");
  if (parsed.lockVersion !== 1) return invalidLock("lockVersion must be 1");
  if (parsed.name !== "thai-params") return invalidLock('name must be "thai-params"');
  if (typeof parsed.createdAt !== "string") return invalidLock("createdAt must be a string");
  const splitLock = parsed.splitLock;
  if (
    !isRecord(splitLock) ||
    !isSha256(splitLock.testSplitSha256) ||
    !isSha256(splitLock.configSha256)
  ) {
    return invalidLock("splitLock must hold testSplitSha256 and configSha256 digests");
  }
  const rawParams = parsed.params;
  if (!isRecord(rawParams)) return invalidLock("params must be an object");
  const entries: [string, LometFrozenParams[string]][] = [];
  for (const [key, value] of Object.entries(rawParams)) {
    if (!isParamValue(value)) {
      return invalidLock(`params.${key} must be a string, number or boolean`);
    }
    entries.push([key, value]);
  }
  // fromEntries defines own properties, so a "__proto__" key stays data.
  const params: LometFrozenParams = Object.fromEntries(entries);
  if (!isSha256(parsed.paramsSha256)) {
    return invalidLock("paramsSha256 must be a sha256 hex digest");
  }
  if (configSha256(params) !== parsed.paramsSha256) {
    return invalidLock("paramsSha256 does not match params; the lock was edited");
  }
  return ok({
    lockVersion: 1,
    name: "thai-params",
    createdAt: parsed.createdAt,
    splitLock: {
      testSplitSha256: splitLock.testSplitSha256,
      configSha256: splitLock.configSha256,
    },
    params,
    paramsSha256: parsed.paramsSha256,
  });
}
