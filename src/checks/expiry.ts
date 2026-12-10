// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// expiry (docs/architecture.md section 8). Dates are calendar days in UTC. An expiry
// before today is wrong; from today up to `expiry.warn_days` days ahead
// (inclusive) is warn; later is pass. `verified D` expires at D plus the
// annotation's ttl, or `expiry.verified_ttl_days`.

import type { ExpiryConfig } from "../config/schema.js";
import { addDays, daysBetween } from "../core/dates.js";
import type { ExpiryClaim, Result } from "../core/types.js";
import { claimsOfKind, passResult, uncheckedResult, type Check } from "./check.js";

export function judgeExpiry(claim: ExpiryClaim, today: string, expiry: ExpiryConfig): Result {
  const check = "expiry";
  if (claim.form === "malformed")
    return uncheckedResult(check, claim, {
      reason: "annotation-malformed",
      problem: claim.malformed,
    });
  const date =
    claim.form === "expires"
      ? claim.date
      : addDays(
          claim.verified,
          claim.ttlDays === "default" ? expiry.verifiedTtlDays : claim.ttlDays,
        );
  // A real date whose expiry falls after 9999-12-31, the last date that can
  // be written, and so after any today: it has not expired.
  if (date === undefined) return passResult(check, claim);
  const days = daysBetween(today, date);
  if (days < 0)
    return {
      check,
      status: "wrong",
      location: claim.location,
      messageId: "expiry.expired",
      params: { date },
    };
  if (days <= expiry.warnDays)
    return {
      check,
      status: "warn",
      location: claim.location,
      messageId: "expiry.expires-soon",
      params: { date, days },
    };
  return passResult(check, claim);
}

export const expiryCheck: Check = {
  id: "expiry",
  claimKinds: ["expiry"],
  run(claims, _reality, ctx) {
    return claimsOfKind(claims, "expiry").map((claim) =>
      judgeExpiry(claim, ctx.today, ctx.config.expiry),
    );
  },
};
