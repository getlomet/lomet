// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { extractPackageManagers } from "../../../../src/core/extract/package-manager.js";
import { bash, run } from "./helpers.js";

function managers(markdown: string): string[] {
  return run(extractPackageManagers, markdown).map((claim) => claim.manager);
}

describe("extractPackageManagers", () => {
  it("reads install commands for every manager", () => {
    expect(managers(bash("npm install", "pnpm i", "yarn", "bun install"))).toEqual([
      "npm",
      "pnpm",
      "yarn",
      "bun",
    ]);
  });

  it("reads script commands", () => {
    expect(managers(bash("npm run build", "pnpm lint"))).toEqual(["npm", "pnpm"]);
  });

  it("reads inline code commands", () => {
    expect(managers("Install with `pnpm install`.")).toEqual(["pnpm"]);
  });

  it("does not read a bare manager name in inline code", () => {
    expect(managers("The `yarn` cache lives in the home folder.")).toEqual([]);
  });

  it("skips npx and bunx", () => {
    expect(managers(bash("npx tsc", "bunx tsc"))).toEqual([]);
  });

  it("skips global installs", () => {
    expect(managers(bash("npm install -g some-cli"))).toEqual([]);
  });

  it("skips commands that work in any project, like publish", () => {
    expect(managers(bash("npm publish", "npm login", "pnpm dlx x", "bun x y"))).toEqual([]);
  });

  it("skips commands after cd", () => {
    expect(managers(bash("cd docs && npm install"))).toEqual([]);
  });

  it("reads prose that says to use a manager", () => {
    expect(managers("We use pnpm for everything.")).toEqual(["pnpm"]);
  });

  it("reads prose with the manager in backticks", () => {
    expect(managers("This repo uses `yarn`.")).toEqual(["yarn"]);
  });

  it("skips prose that says not to use a manager", () => {
    expect(managers("Do not use npm here.")).toEqual([]);
  });

  it("skips prose that offers a choice of managers", () => {
    expect(managers("You can use npm or yarn.")).toEqual([]);
  });

  it("does not read the word use inside another word", () => {
    expect(managers("Reuse npm caches.")).toEqual([]);
  });
});
