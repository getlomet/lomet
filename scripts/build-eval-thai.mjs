// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Builds the Thai dataset runner (eval/bin/thai-set.ts) to dist/eval-thai/.
// It is kept out of dist/eval/ on purpose: the Gate 1 lock hashes every file
// there, so a Thai change must never change the Gate 1 bundle hash.

import { readdirSync, rmSync } from "node:fs";
import * as path from "node:path";
import { build } from "esbuild";

const outdir = path.resolve("dist/eval-thai");
const OUTPUTS = ["thai-set.js"];
let existing = [];
try {
  existing = readdirSync(outdir);
} catch (cause) {
  if (cause?.code !== "ENOENT") throw cause;
}
const unexpected = existing.filter((name) => !OUTPUTS.includes(name));
if (unexpected.length > 0) {
  process.stderr.write(
    `build-eval-thai: ${outdir} holds files this build did not write (${unexpected.join(", ")}).\n`,
  );
  process.exit(1);
}
for (const name of existing) rmSync(path.join(outdir, name), { force: true });

await build({
  entryPoints: { "thai-set": "eval/bin/thai-set.ts" },
  outdir,
  platform: "node",
  format: "esm",
  target: "node22",
  bundle: true,
  minify: false,
  sourcemap: false,
  legalComments: "none",
  logLevel: "warning",
});
