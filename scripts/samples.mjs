// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Usage: npm run build && node scripts/samples.mjs
//
// Writes docs/samples/ from the test fixtures with --today 2026-11-20:
//   check-<name>.txt              the built CLI, piped (no TTY, no color)
//   check-<name>-interactive.txt  the same run as a TTY would show it, with
//                                 color off: interactive, Unicode, ASCII Tenu,
//                                 bold kept (raw ESC[1m ... ESC[0m, no color codes)
// The interactive view goes through the library (src/cli/app.ts), because a
// child process cannot be given a TTY here.

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const TODAY = "2026-11-20";
const SAMPLES = [
  ["wrong", "check-wrong"],
  ["near-expiry", "check-near"],
  ["pass", "check-pass"],
  ["unchecked", "check-unchecked"],
  ["mixed", "check-mixed"],
  ["warn-unchecked", "check-warn-unchecked"],
  ["empty", "check-empty"],
];

const packageJson = JSON.parse(readFileSync("package.json", "utf8"));

// Bundle the CLI core in memory so the interactive samples use the same code.
async function loadApp() {
  const bundled = await build({
    entryPoints: ["src/cli/app.ts"],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    logLevel: "silent",
    define: { __LOMET_VERSION__: JSON.stringify(packageJson.version) },
    banner: {
      js: 'import { createRequire as lometCreateRequire } from "node:module"; const require = lometCreateRequire(import.meta.url);',
    },
  });
  // A real file, so the bundled createRequire has a path to start from.
  const bundleDir = mkdtempSync(join(tmpdir(), "lomet-samples-bundle-"));
  const bundlePath = join(bundleDir, "app.mjs");
  writeFileSync(bundlePath, bundled.outputFiles[0].text);
  try {
    return await import(pathToFileURL(bundlePath).href);
  } finally {
    rmSync(bundleDir, { recursive: true, force: true });
  }
}

function fixtureCopy(name) {
  const root = mkdtempSync(join(tmpdir(), `lomet-sample-${name}-`));
  cpSync(join("test", "fixtures", name), root, { recursive: true });
  mkdirSync(join(root, ".git"));
  return root;
}

const { runCli } = await loadApp();
const cli = resolve("dist/cli.js");
mkdirSync(join("docs", "samples"), { recursive: true });

for (const [fixture, sample] of SAMPLES) {
  const root = fixtureCopy(fixture);
  try {
    const piped = spawnSync(process.execPath, [cli, "check", "--today", TODAY], {
      cwd: root,
      env: { LANG: "en_US.UTF-8" },
      encoding: "utf8",
    });
    if (piped.stderr !== "") throw new Error(`${fixture}: ${piped.stderr}`);
    writeFileSync(join("docs", "samples", `${sample}.txt`), piped.stdout);

    const interactive = runCli({
      argv: ["check", "--today", TODAY],
      cwd: root,
      today: TODAY,
      // A TTY with NO_COLOR: interactive and Unicode, color off.
      environment: {
        env: { NO_COLOR: "1", LANG: "en_US.UTF-8" },
        isTTY: true,
        columns: 80,
        platform: "linux",
      },
    });
    if (interactive.stderr !== "") throw new Error(`${fixture}: ${interactive.stderr}`);
    writeFileSync(join("docs", "samples", `${sample}-interactive.txt`), interactive.stdout);
    console.log(`docs/samples/${sample}.txt, docs/samples/${sample}-interactive.txt`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
