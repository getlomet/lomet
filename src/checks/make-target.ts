// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// make-target (docs/architecture.md section 7). The nearest Makefile walking up from the
// instruction file. A target it lists passes; a missing target is wrong only
// when the Makefile is fully static, since includes, pattern rules and
// computed names can define targets Lomet cannot see.

import type { MakeTargetClaim, RepoReality, Result } from "../core/types.js";
import {
  claimsOfKind,
  clean,
  directoryChain,
  passResult,
  uncheckedResult,
  type Check,
} from "./check.js";

function judgeMakeTarget(claim: MakeTargetClaim, reality: RepoReality): Result {
  const check = "make-target";
  const makefile = directoryChain(reality, claim.scopeDir)
    .map((dir) => dir.makefile)
    .find((file) => file.kind !== "absent");
  if (makefile === undefined) return uncheckedResult(check, claim, { reason: "no-makefile" });
  const source = makefile.path;
  if (makefile.kind === "invalid")
    return uncheckedResult(check, claim, { reason: "makefile-invalid" }, { source });

  const facts = makefile.value;
  if (facts.targets.includes(claim.target))
    return passResult(check, claim, { source, expected: claim.target });
  if (facts.hasInclude || facts.hasPatternRules || facts.hasComputedTargets)
    return uncheckedResult(check, claim, { reason: "makefile-dynamic" }, { source });
  return {
    check,
    status: "wrong",
    location: claim.location,
    messageId: "make-target.missing",
    params: { target: clean(claim.target), source: clean(source) },
    evidence: { source: clean(source), actual: clean(claim.target) },
  };
}

export const makeTargetCheck: Check = {
  id: "make-target",
  claimKinds: ["make-target"],
  run(claims, reality) {
    return claimsOfKind(claims, "make-target").map((claim) => judgeMakeTarget(claim, reality));
  },
};
