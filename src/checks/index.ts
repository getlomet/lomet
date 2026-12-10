// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The check registry (docs/architecture.md section 7). `checks.<id>: false` in
// lomet.yaml turns a check off.

import type { Claim, RepoReality, Result } from "../core/types.js";
import type { Check, CheckContext } from "./check.js";
import { conflictCheck } from "./conflict.js";
import { expiryCheck } from "./expiry.js";
import { goVersionCheck } from "./go-version.js";
import { makeTargetCheck } from "./make-target.js";
import { nodeVersionCheck } from "./node-version.js";
import { packageManagerCheck } from "./package-manager.js";
import { pathCheck } from "./path.js";
import { scriptCheck } from "./script.js";

export type { Check, CheckContext, ChildEntry } from "./check.js";

export const CHECKS: readonly Check[] = [
  nodeVersionCheck,
  goVersionCheck,
  packageManagerCheck,
  scriptCheck,
  makeTargetCheck,
  pathCheck,
  conflictCheck,
  expiryCheck,
];

/** The registered checks the config leaves on. */
export function enabledChecks(ctx: CheckContext): Check[] {
  return CHECKS.filter((check) => ctx.config.checks[check.id]);
}

/** Runs every enabled check over the claims of the kinds it reads. */
export function runChecks(
  claims: readonly Claim[],
  reality: RepoReality,
  ctx: CheckContext,
): Result[] {
  return enabledChecks(ctx).flatMap((check) =>
    check.run(
      claims.filter((claim) => check.claimKinds.includes(claim.kind)),
      reality,
      ctx,
    ),
  );
}
