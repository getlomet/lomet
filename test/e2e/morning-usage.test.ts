// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet morning` and `lomet usage` through a real bundle of
// src/cli/main.ts, so main's literal import() of node:sqlite runs. The
// bundle is built into its own temp dir, never into dist/, and LOMET_HOME
// points into another temp dir.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ME_ONLY } from "../../src/memory/visible.js";
import { createUlidFactory } from "../../src/core/ulid.js";
import { openDataFs } from "../../src/fs/data-fs.js";
import { pause } from "../../src/memory/lifecycle.js";
import { remember } from "../../src/memory/remember.js";
import { openBrainDatabase } from "../../src/store/db.js";
import { sqlite } from "../unit/store/sqlite.js";
import { typed, value } from "../unit/memory/write-context.js";
import { icuSegmenter } from "../unit/search/test-segmenter.js";

const outDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-morning-out-")));
const bundle = path.join(outDir, "cli.mjs");
const homes: string[] = [];

beforeAll(async () => {
  // The same options as scripts/build.mjs, so the bundle behaves like dist/cli.js.
  await build({
    entryPoints: [path.resolve("src/cli/main.ts")],
    outfile: bundle,
    platform: "node",
    format: "esm",
    target: "node22",
    bundle: true,
    banner: {
      js: [
        'import { createRequire as lometCreateRequire } from "node:module";',
        "const require = lometCreateRequire(import.meta.url);",
      ].join("\n"),
    },
    define: { __LOMET_VERSION__: JSON.stringify("0.0.0-test") },
    logLevel: "warning",
  });
});

afterAll(() => {
  for (const home of homes) fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(outDir, { recursive: true, force: true });
});

function newHome(): string {
  const home = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "lomet-morning-home-")),
  );
  homes.push(home);
  return home;
}

function run(
  home: string,
  args: readonly string[],
): { readonly stdout: string; readonly stderr: string; readonly status: number | null } {
  const systemRoot = process.env.SystemRoot;
  const outcome = spawnSync(process.execPath, [bundle, ...args], {
    cwd: home,
    encoding: "utf8",
    env: {
      LANG: "en_US.UTF-8",
      HOME: home,
      USERPROFILE: home,
      LOMET_HOME: path.join(home, ".lomet"),
      ...(systemRoot === undefined ? {} : { SystemRoot: systemRoot }),
    },
  });
  return { stdout: outcome.stdout, stderr: outcome.stderr, status: outcome.status };
}

describe("lomet morning and lomet usage (bundle)", () => {
  it("prints nothing for a quiet morning on a new memory", () => {
    expect(run(newHome(), ["morning"])).toEqual({ stdout: "", stderr: "", status: 0 });
  });

  it("lists an AI change made just now with its undo command", () => {
    const home = newHome();
    const dataFs = value(openDataFs(path.join(home, ".lomet"), process.platform));
    const database = value(openBrainDatabase(sqlite, dataFs));
    try {
      // The real clock: the bundle reads it, and the card covers 24 hours.
      const nowMs = (): number => Date.now();
      let seed = 0;
      const context = {
        database,
        nowMs,
        newId: createUlidFactory({
          nowMs,
          randomBytes: (length: number) =>
            Uint8Array.from({ length }, (_, index) => (seed++ + index) % 256),
        }),
        segmenter: icuSegmenter,
      };
      const factId = value(remember(context, typed("We deploy on Fridays"))).factId;
      value(pause(context, { factId, actor: "ai:claude-code", layer: ME_ONLY }));
    } finally {
      database.close();
    }
    const output = run(home, ["morning"]);
    expect([output.status, output.stderr]).toEqual([0, ""]);
    expect(output.stdout).toMatch(
      /^Changes by Lomet or an AI tool in the last 24 hours: 1\n\n.* UTC {2}AI tool claude-code set aside a card\.\n {2}Card \w+, now set aside: We deploy on Fridays\n {2}Undo: lomet undo \w{26}\n$/,
    );
  });

  it("prints the usage page with measured counts and no test set section without results", () => {
    const home = newHome();
    const output = run(home, ["usage"]);
    expect([output.status, output.stderr]).toEqual([0, ""]);
    const lines = output.stdout.split("\n");
    expect(lines.indexOf("Measured on this machine")).toBe(3);
    expect(lines).not.toContain("From the test set, not from your use");
    expect(lines.slice(4, 6)).toEqual([
      "Cards: 0 in use, 0 waiting for your approval, 0 unclear, 0 set aside,",
      "       0 turned down, 0 replaced, 0 archived",
    ]);
  });
});
