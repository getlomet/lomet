// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet view`, `where`, `changes` and `doctor` through the real
// bundle global-setup built into its own temp dir (never dist/), so main's
// literal import() of node:sqlite, its Node version and its ICU are used.
// LOMET_HOME points into a temp dir per test.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { builtCliPath } from "./cli-path.js";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
});

function newHome(): string {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-viewer-e2e-")));
  homes.push(home);
  return home;
}

function run(
  home: string,
  args: readonly string[],
): { readonly stdout: string; readonly stderr: string; readonly status: number | null } {
  const systemRoot = process.env.SystemRoot;
  const outcome = spawnSync(process.execPath, [builtCliPath(), ...args], {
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

describe("viewer commands (bundle)", () => {
  it("where prints the data path and that the memory stays on this machine", () => {
    const home = newHome();
    const output = run(home, ["where"]);
    expect([output.status, output.stderr, output.stdout.split("\n").slice(0, 4)]).toEqual([
      0,
      "",
      [
        "Stored on this machine only.",
        "Lomet sends nothing over the network.",
        "An AI tool sends the cards it is given to its own service.",
        `Data folder: ${path.join(home, ".lomet")}`,
      ],
    ]);
  });

  it("view and changes run on a new memory", () => {
    const home = newHome();
    const view = run(home, ["view"]);
    const changes = run(home, ["changes"]);
    expect([view.status, view.stdout.split("\n")[0], changes.status, changes.stdout]).toEqual([
      0,
      "Lomet memory",
      0,
      "No changes by Lomet or an AI tool yet.\nChanges you make yourself are not listed here.\n",
    ]);
  });

  it("doctor reports this Node and no problems on a new memory", () => {
    const home = newHome();
    const output = run(home, ["doctor"]);
    const lines = output.stdout.split("\n");
    expect([output.status, output.stderr, lines[3], lines.at(-2)]).toEqual([
      0,
      "",
      `ok    Node ${process.versions.node}.`,
      // No hook has run on a new memory, which is a warning.
      expect.stringMatching(/^No problems found\. \d+ warnings?\.$/u),
    ]);
  });
});
