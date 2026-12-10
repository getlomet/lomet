// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The main guard the scripts share (scripts/is-main.mjs), with the script
// started through a linked folder, as under /tmp on macOS.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isMain } from "../../../scripts/is-main.mjs";

let root = "";
let realScript = "";
let linkedScript = "";

beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-is-main-")));
  fs.mkdirSync(path.join(root, "real"));
  realScript = path.join(root, "real", "script.mjs");
  fs.writeFileSync(realScript, "");
  // A junction needs no special right on Windows; elsewhere the type is ignored.
  fs.symlinkSync(path.join(root, "real"), path.join(root, "link"), "junction");
  linkedScript = path.join(root, "link", "script.mjs");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("isMain", () => {
  it("is true when Node was started with the script through a linked folder", () => {
    const helper = pathToFileURL(path.resolve("scripts/is-main.mjs")).href;
    fs.writeFileSync(
      realScript,
      [
        `import { isMain } from ${JSON.stringify(helper)};`,
        'import { pathToFileURL } from "node:url";',
        "const plain = import.meta.url === pathToFileURL(process.argv[1]).href;",
        "console.log(JSON.stringify({ plain, isMain: isMain(import.meta.url) }));",
      ].join("\n"),
    );
    const run = spawnSync(process.execPath, [linkedScript], { encoding: "utf8" });
    // Node gives the module its real path and argv[1] the path as typed, so
    // the plain compare the scripts used to make is false here.
    expect(JSON.parse(run.stdout)).toEqual({ plain: false, isMain: true });
  });

  it("is false when Node was started with another script", () => {
    const other = path.join(root, "real", "other.mjs");
    fs.writeFileSync(other, "");
    expect(isMain(pathToFileURL(realScript).href, other)).toBe(false);
  });

  it("is false when there is no script path or it does not exist", () => {
    const moduleUrl = pathToFileURL(realScript).href;
    expect(isMain(moduleUrl, undefined)).toBe(false);
    expect(isMain(moduleUrl, path.join(root, "gone.mjs"))).toBe(false);
  });
});
