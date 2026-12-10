// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Node 22 prints an ExperimentalWarning when node:sqlite loads (memory-design
// A1). This bundles sqlite-warning-entry.ts the way scripts/build.mjs bundles
// the CLI and runs it in a fresh Node, so the warning (or its absence) is
// what a user would see on stderr. The CI job pinned to Node 22.16.0 is where
// the warning is real; Node 24 does not print it.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { builtCliPath } from "./cli-path.js";

const nodeMajor = Number(process.versions.node.split(".")[0]);
const outDir = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), "lomet-sqlite-warning-")),
);
const bundle = path.join(outDir, "entry.mjs");

beforeAll(async () => {
  await build({
    entryPoints: [path.resolve("test/e2e/sqlite-warning-entry.ts")],
    outfile: bundle,
    platform: "node",
    format: "esm",
    target: "node22",
    bundle: true,
    logLevel: "warning",
  });
});

afterAll(() => {
  fs.rmSync(outDir, { recursive: true, force: true });
});

function runEntry(args: readonly string[]): {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number | null;
} {
  const outcome = spawnSync(process.execPath, [bundle, ...args], {
    encoding: "utf8",
    env: process.env.SystemRoot === undefined ? {} : { SystemRoot: process.env.SystemRoot },
  });
  return { stdout: outcome.stdout, stderr: outcome.stderr, status: outcome.status };
}

describe("the node:sqlite ExperimentalWarning", () => {
  // lomet mcp opens the store from main.ts. The CLI bundle must load
  // node:sqlite only through import(); test/e2e/mcp-stdio.test.ts checks that
  // the real CLI leaves stderr empty while it serves.
  it("keeps the built cli.js free of a static node:sqlite import", () => {
    const code = fs.readFileSync(builtCliPath(), "utf8");
    expect(code).not.toMatch(/^import[^\n]*["']node:sqlite["']/mu);
  });

  it("keeps the test bundle free of a static node:sqlite import", () => {
    const code = fs.readFileSync(bundle, "utf8");
    expect(code).toContain('import("node:sqlite")');
    expect(code).not.toMatch(/^import[^\n]*["']node:sqlite["']/mu);
  });

  it("is not printed when the filter is installed before node:sqlite loads", () => {
    const run = runEntry([]);
    expect(run.status).toBe(0);
    expect(run.stdout).toBe('opened {"hits":0}\n');
    expect(run.stderr).not.toContain("ExperimentalWarning");
  });

  it("lets other warnings reach stderr", () => {
    expect(runEntry([]).stderr).toContain("TestWarning: a warning that is not about SQLite");
  });

  it.runIf(nodeMajor === 22)("is printed on Node 22 without the filter", () => {
    expect(runEntry(["--no-filter"]).stderr).toContain(
      "ExperimentalWarning: SQLite is an experimental feature",
    );
  });
});
