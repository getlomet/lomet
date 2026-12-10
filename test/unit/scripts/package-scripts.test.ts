// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// npm runs these scripts when someone installs the package, and npm 11.16
// and newer warn about each one that allowScripts does not cover. prepack
// and prepublishOnly run only for the person who packs or publishes.

import * as fs from "node:fs";
import { describe, expect, it } from "vitest";

const INSTALL_TIME_SCRIPTS = ["preinstall", "install", "postinstall", "prepare"];

function packageScripts(): Record<string, unknown> {
  const parsed: unknown = JSON.parse(fs.readFileSync("package.json", "utf8"));
  if (typeof parsed !== "object" || parsed === null || !("scripts" in parsed))
    throw new Error("package.json has no scripts");
  const { scripts } = parsed;
  if (typeof scripts !== "object" || scripts === null)
    throw new Error("package.json scripts is not an object");
  return { ...scripts };
}

describe("package.json scripts", () => {
  it("has no script that runs when the package is installed", () => {
    const names = Object.keys(packageScripts());
    expect(names.filter((name) => INSTALL_TIME_SCRIPTS.includes(name))).toEqual([]);
  });

  it("keeps the Git hook setup as a script contributors run by hand", () => {
    expect(packageScripts().hooks).toBe("node scripts/install-hooks.mjs");
  });
});
