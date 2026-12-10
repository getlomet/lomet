// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import {
  aiActor,
  isFactKind,
  isFactLabel,
  isFactStatus,
  isOpType,
  isOrigin,
  isoTime,
  parseActor,
} from "../../../src/memory/types.js";

describe("aiActor", () => {
  it.each(["claude-code", "Cursor", "a", "client_2.1", "x".repeat(64)])(
    "accepts the client name %j",
    (name) => {
      expect(aiActor(name)).toBe(`ai:${name}`);
    },
  );

  it.each(["", "-leading", "has space", "new\nline", "x".repeat(65), "ใช่"])(
    "refuses the client name %j",
    (name) => {
      expect(aiActor(name)).toBeUndefined();
    },
  );

  it("checks a 100000-char client name in under 250 ms", () => {
    const started = performance.now();
    expect(aiActor("a".repeat(100_000))).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});

describe("type guards", () => {
  it("accept the schema values and nothing else", () => {
    expect(isFactKind("rule")).toBe(true);
    expect(isFactKind("Rule")).toBe(false);
    expect(isFactStatus("superseded")).toBe(true);
    expect(isFactStatus(1)).toBe(false);
    expect(isFactLabel("unconfirmed")).toBe(true);
    expect(isFactLabel(null)).toBe(false);
    expect(isOrigin("markdown_edit")).toBe(true);
    expect(isOrigin("user")).toBe(false);
    expect(isOpType("archive")).toBe(true);
    expect(isOpType("purge")).toBe(false);
  });
});

describe("parseActor", () => {
  it("reads the actors Lomet writes and refuses anything else", () => {
    expect(["user", "system", "ai:claude-code"].map(parseActor)).toEqual([
      "user",
      "system",
      "ai:claude-code",
    ]);
    expect(["ai:", "ai:has space", "admin", 7, null].map(parseActor)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe("isoTime", () => {
  it("formats the injected clock as ISO 8601 UTC", () => {
    expect(isoTime(Date.UTC(2026, 10, 26, 3, 0, 0))).toBe("2026-11-26T03:00:00.000Z");
  });
});
