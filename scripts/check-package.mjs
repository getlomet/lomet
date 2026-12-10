// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Checks what `npm publish` would ship: no production dependencies (so the
// installed tree is only lomet itself) and only the expected files.

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const problems = [];
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
for (const field of [
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
  "bundleDependencies",
]) {
  if (pkg[field] !== undefined && Object.keys(pkg[field]).length > 0) {
    problems.push(`package.json has ${field}; the CLI must ship with none (bundle instead)`);
  }
}

// Run through `npm run package:check` so npm_execpath points at npm's own CLI;
// that avoids spawning npm.cmd through a shell on Windows.
const npmCli = process.env.npm_execpath;
if (npmCli === undefined) {
  console.error("Run this through `npm run package:check`.");
  process.exit(2);
}
const [packed] = JSON.parse(
  execFileSync(process.execPath, [npmCli, "pack", "--dry-run", "--json", "--ignore-scripts"], {
    encoding: "utf8",
  }),
);
const allowed = [
  /^dist\/cli\.js$/,
  /^schema\/[a-z0-9.-]+\.json$/,
  /^(LICENSE|LICENSE-BRAND|NOTICE|README\.md|THIRD_PARTY_NOTICES\.md|package\.json)$/,
];
for (const { path } of packed.files) {
  if (!allowed.some((pattern) => pattern.test(path)))
    problems.push(`unexpected file in package: ${path}`);
}
for (const required of [
  "dist/cli.js",
  "LICENSE",
  "LICENSE-BRAND",
  "NOTICE",
  "README.md",
  "THIRD_PARTY_NOTICES.md",
]) {
  if (!packed.files.some((file) => file.path === required))
    problems.push(`missing from package: ${required}`);
}

// The Tenu art in dist/cli.js is brand, not Apache-2.0 (LICENSE-BRAND), so the
// file that ships must keep the notice esbuild puts right before it.
// test/e2e/brand.test.ts checks where the art sits in a bundle built the same way.
const BRAND_NOTICE = "/*! SPDX-License-Identifier: LicenseRef-Lomet-Brand";
if (!readFileSync("dist/cli.js", "utf8").includes(BRAND_NOTICE)) {
  problems.push("dist/cli.js has no LicenseRef-Lomet-Brand notice (LICENSE-BRAND)");
}

if (problems.length > 0) {
  console.error("Package check failed:");
  for (const line of problems) console.error(`  ${line}`);
  process.exit(1);
}
console.log(`package ok: ${packed.files.length} files, ${packed.size} bytes packed`);
