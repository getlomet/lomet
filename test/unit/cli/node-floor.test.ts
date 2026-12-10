// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import { NODE_FLOOR } from "../../../src/cli/doctor.js";

describe("the Node floor", () => {
  it("is the one engines names in package.json", () => {
    const manifest: unknown = JSON.parse(fs.readFileSync("package.json", "utf8"));
    expect(manifest).toMatchObject({ engines: { node: `>=${NODE_FLOOR.join(".")}` } });
  });
});
