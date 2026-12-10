// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { expiryCheck } from "../../../src/checks/expiry.js";
import { DEFAULT_CONFIG } from "../../../src/config/schema.js";
import type { ExpiryClaim, MalformedAnnotationReason, Result } from "../../../src/core/types.js";
import { context, expiresClaim, reality, verifiedClaim } from "./helpers.js";

function judge(claim: ExpiryClaim, today = "2026-11-20", warnDays = 14): Result {
  const config = { ...DEFAULT_CONFIG, expiry: { ...DEFAULT_CONFIG.expiry, warnDays } };
  const [result] = expiryCheck.run([claim], reality(), context({ today, config }));
  if (result === undefined) throw new Error("no result");
  return result;
}

describe("expiry check", () => {
  it("flags a date before today as expired", () => {
    expect(judge(expiresClaim("2026-11-19", { line: 6 }))).toEqual({
      check: "expiry",
      status: "wrong",
      location: { file: "AGENTS.md", line: 6 },
      messageId: "expiry.expired",
      params: { date: "2026-11-19" },
    });
  });

  it("warns on a date that is today, with zero days left", () => {
    expect(judge(expiresClaim("2026-11-20"))).toMatchObject({
      status: "warn",
      messageId: "expiry.expires-soon",
      params: { date: "2026-11-20", days: 0 },
    });
  });

  it("warns on the last day of the warning window", () => {
    expect(judge(expiresClaim("2026-12-04")).params).toEqual({ date: "2026-12-04", days: 14 });
  });

  it("passes the day after the warning window", () => {
    expect(judge(expiresClaim("2026-12-05")).status).toBe("pass");
  });

  it("warns only on the day itself when warn_days is 0", () => {
    expect(judge(expiresClaim("2026-11-21"), "2026-11-20", 0).status).toBe("pass");
    expect(judge(expiresClaim("2026-11-20"), "2026-11-20", 0).status).toBe("warn");
  });

  it("adds the default ttl of 90 days to a verified date", () => {
    // 2026-08-22 + 90 days = 2026-11-20.
    expect(judge(verifiedClaim("2026-08-22")).params).toEqual({ date: "2026-11-20", days: 0 });
    expect(judge(verifiedClaim("2026-08-21")).status).toBe("wrong");
  });

  it("passes a real verified date that expires after 9999-12-31, without a crash", () => {
    expect(judge(verifiedClaim("9999-12-31"))).toMatchObject({ status: "pass" });
    expect(judge(verifiedClaim("9999-12-01", 30)).status).toBe("pass");
  });

  it("uses the annotation ttl over the default", () => {
    expect(judge(verifiedClaim("2026-11-01", 30)).params).toEqual({ date: "2026-12-01", days: 11 });
  });

  it("counts calendar days across a leap day", () => {
    expect(judge(expiresClaim("2028-03-01"), "2028-02-28").params).toEqual({
      date: "2028-03-01",
      days: 2,
    });
  });

  it("uses expiry.verified_ttl_days from the config", () => {
    const config = { ...DEFAULT_CONFIG, expiry: { warnDays: 14, verifiedTtlDays: 10 } };
    const [result] = expiryCheck.run([verifiedClaim("2026-11-01")], reality(), context({ config }));
    expect(result?.status).toBe("wrong");
  });

  const malformed: readonly MalformedAnnotationReason[] = [
    "missing-verb",
    "unknown-verb",
    "missing-date",
    "bad-date",
    "bad-ttl",
    "unexpected-argument",
    "no-target",
  ];
  for (const problem of malformed) {
    it(`is unchecked for a malformed annotation (${problem})`, () => {
      const claim: ExpiryClaim = {
        ...expiresClaim("2026-12-31"),
        form: "malformed",
        malformed: problem,
      };
      expect(judge(claim)).toMatchObject({
        status: "unchecked",
        params: { reason: "annotation-malformed", problem },
      });
    });
  }
});
