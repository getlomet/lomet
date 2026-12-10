// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Bundles the CLI to dist/cli.js, or to cli.js in the directory given with
// --outdir. The end-to-end tests build into their own temp directory
// (test/e2e/global-setup.ts), so two test processes in one checkout never
// write the same file.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { cliBuildOptions } from "./cli-build-options.mjs";

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
if (typeof packageJson.version !== "string" || packageJson.version === "") {
  throw new Error("package.json has no version");
}

const { values } = parseArgs({
  options: { outdir: { type: "string", default: "dist" } },
  strict: true,
  allowPositionals: false,
});
// An empty value would resolve to the working directory, the repo root.
if (values.outdir.trim() === "") {
  process.stderr.write("build: --outdir must not be empty\n");
  process.exit(1);
}
const outdir = path.resolve(values.outdir);
mkdirSync(outdir, { recursive: true });
const outfile = path.join(outdir, "cli.js");

const result = await build(cliBuildOptions(outfile, packageJson.version));

// Read by scripts/check-licenses.mjs to see which packages end up in the bundle.
writeFileSync(path.join(outdir, "meta.json"), JSON.stringify(result.metafile, null, 2));

chmodSync(outfile, 0o755);
