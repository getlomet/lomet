// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import type { NodeVersionSpec } from "../../../src/core/types.js";
import { parseNodeVersionSpec } from "../../../src/repo/node-version-spec.js";

function range(minMajor: number, maxMajor: number | "unbounded"): NodeVersionSpec {
  return { kind: "range", minMajor, maxMajor };
}

describe("parseNodeVersionSpec", () => {
  const cases: readonly (readonly [string, NodeVersionSpec])[] = [
    ["20", range(20, 20)],
    ["v20.11.0", range(20, 20)],
    ["20.x", range(20, 20)],
    ["20.11", range(20, 20)],
    [" 22\t", range(22, 22)],
    [">=18", range(18, "unbounded")],
    [">= 18", range(18, "unbounded")],
    ["^20.10", range(20, 20)],
    ["~20.1.0", range(20, 20)],
    ["=20.1.0", range(20, 20)],
    [">=18 <23", range(18, 22)],
    [">=18 <23.0.0", range(18, 22)],
    [">=18 <22.5", range(18, 22)],
    [">=18 <=22", range(18, 22)],
    [">18", range(19, "unbounded")],
    [">18.2", range(18, "unbounded")],
    ["18 - 22", range(18, 22)],
    ["^18 || ^20", range(18, 20)],
    ["^18 || >=22", range(18, "unbounded")],
    [">=22 || ^18", range(18, "unbounded")],
    ["1 - x", range(1, "unbounded")],
  ];
  for (const [raw, expected] of cases) {
    it(`reads "${raw}"`, () => {
      expect(parseNodeVersionSpec(raw)).toEqual(expected);
    });
  }

  for (const alias of ["lts/*", "lts/iron", "node", "latest", "stable", "LTS/*"]) {
    it(`treats "${alias}" as an alias`, () => {
      expect(parseNodeVersionSpec(alias).kind).toBe("alias");
    });
  }

  for (const raw of [
    "",
    "*",
    "x",
    "<23",
    "<=22",
    "20.1.2-rc.1",
    "20.1.2.3",
    "banana",
    ">=18 <16",
    "x - 2",
    "1 - a",
    "^18 ||",
    "999999999",
  ]) {
    it(`returns unsupported for "${raw}" instead of guessing`, () => {
      expect(parseNodeVersionSpec(raw)).toEqual({ kind: "unsupported", raw: raw.trim() });
    });
  }
});
