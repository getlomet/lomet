// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// go-version (docs/architecture.md section 7). The nearest `go.mod` walking up from the
// instruction file. A claim matching the `toolchain` line also passes: that
// is the Go the module asks developers to run.

import type { GoVersionClaim, RepoReality, Result } from "../core/types.js";
import {
  claimsOfKind,
  clean,
  directoryChain,
  passResult,
  uncheckedResult,
  type Check,
} from "./check.js";

/** The go-version verdict for one claim; the conflict check reuses it. */
export function judgeGoVersion(claim: GoVersionClaim, reality: RepoReality): Result {
  const check = "go-version";
  const goMod = directoryChain(reality, claim.scopeDir)
    .map((dir) => dir.goMod)
    .find((file) => file.kind !== "absent");
  if (goMod === undefined) return uncheckedResult(check, claim, { reason: "no-go-mod" });
  if (goMod.kind === "invalid")
    return uncheckedResult(check, claim, { reason: "go-mod-invalid" }, { source: goMod.path });
  const { go, toolchain } = goMod.value;
  if (go === undefined)
    return uncheckedResult(check, claim, { reason: "go-mod-no-version" }, { source: goMod.path });

  if (claim.version === go.version || claim.version === toolchain?.version)
    return passResult(check, claim, { source: goMod.path, expected: go.full });
  return {
    check,
    status: "wrong",
    location: claim.location,
    messageId: "go-version.mismatch",
    params: { claimed: claim.version, source: clean(goMod.path), actual: clean(go.full) },
    evidence: { source: clean(goMod.path), expected: clean(go.full), actual: claim.version },
  };
}

export const goVersionCheck: Check = {
  id: "go-version",
  claimKinds: ["go-version"],
  run(claims, reality) {
    return claimsOfKind(claims, "go-version").map((claim) => judgeGoVersion(claim, reality));
  },
};
