// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// License gate for the full dependency tree. Reads package-lock.json and each
// installed package.json; never runs package code or the network.
//
// Policy (since 2026-11-20; the full report is docs/third-party-licenses.md):
// - Shipped tree (non-dev packages, and every package bundled into dist):
//   only PERMISSIVE licenses.
// - Dev-only packages: PERMISSIVE, plus MPL-2.0 (lightningcss via vitest).
// - GPL, LGPL, AGPL, SSPL, missing, UNLICENSED, "SEE LICENSE IN" and anything
//   else unrecognised fail. Unclear means not allowed until a maintainer
//   reviews it.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PERMISSIVE = new Set([
  "MIT",
  "ISC",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "0BSD",
  "BlueOak-1.0.0",
  "CC0-1.0",
  "Python-2.0",
]);
const DEV_ONLY_EXTRA = new Set(["MPL-2.0"]);
const ALWAYS_DENIED = /^(A?GPL|LGPL|SSPL)/;

const root = process.cwd();
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
if (lock.lockfileVersion < 2 || typeof lock.packages !== "object") {
  fail(["package-lock.json must be lockfileVersion 2 or later"]);
}

/** Split an SPDX expression into OR-alternatives of AND-terms (no nesting beyond one level). */
function parseExpression(expr) {
  const cleaned = expr.replaceAll("(", " ").replaceAll(")", " ").trim();
  return cleaned
    .split(/\s+OR\s+/)
    .map((alt) => alt.split(/\s+AND\s+/).map((id) => id.trim().replace(/\+$/, "")));
}

function licenseOf(key, entry) {
  let value = entry.license;
  if (value === undefined) {
    const manifest = join(root, key, "package.json");
    if (existsSync(manifest)) {
      const pkg = JSON.parse(readFileSync(manifest, "utf8"));
      value =
        pkg.license ??
        (Array.isArray(pkg.licenses) ? pkg.licenses.map((l) => l.type).join(" OR ") : undefined);
      if (typeof value === "object" && value !== null) value = value.type;
    }
  }
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function verdict(license, isDev) {
  if (license === undefined) return "no license field";
  const allowed = new Set([...PERMISSIVE, ...(isDev ? DEV_ONLY_EXTRA : [])]);
  const alternatives = parseExpression(license);
  for (const terms of alternatives) {
    if (terms.every((id) => allowed.has(id))) return undefined;
  }
  if (alternatives.flat().some((id) => ALWAYS_DENIED.test(id))) return `denied license ${license}`;
  return `license ${license} is not on the ${isDev ? "dev" : "shipped"} allowlist`;
}

const problems = [];
const table = [];
for (const [key, entry] of Object.entries(lock.packages)) {
  if (key === "" || entry.link === true) continue;
  const name = entry.name ?? key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
  const isDev = entry.dev === true || entry.devOptional === true;
  const license = licenseOf(key, entry);
  table.push({
    name,
    version: entry.version ?? "?",
    license: license ?? "(none)",
    scope: isDev ? "dev" : "shipped",
  });
  const why = verdict(license, isDev);
  if (why !== undefined)
    problems.push(`${name}@${entry.version ?? "?"} (${isDev ? "dev" : "shipped"}): ${why}`);
}

// Packages actually bundled into dist/cli.js (esbuild metafile written by scripts/build.mjs).
const metaPath = join(root, "dist", "meta.json");
if (existsSync(metaPath)) {
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  const notices = readFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "utf8");
  const bundled = new Set();
  for (const input of Object.keys(meta.inputs ?? {})) {
    const idx = input.lastIndexOf("node_modules/");
    if (idx === -1) continue;
    const rest = input.slice(idx + "node_modules/".length).split("/");
    bundled.add(rest[0].startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0]);
  }
  for (const name of bundled) {
    const entry = lock.packages[`node_modules/${name}`];
    if (entry === undefined) {
      problems.push(`${name} (bundled): not found in package-lock.json`);
      continue;
    }
    const why = verdict(licenseOf(`node_modules/${name}`, entry), false);
    if (why !== undefined) problems.push(`${name} (bundled): ${why}`);
    if (!notices.includes(`## ${name} `))
      problems.push(`${name} (bundled): missing from THIRD_PARTY_NOTICES.md`);
  }
  console.log(`bundled into dist: ${[...bundled].sort().join(", ") || "(none)"}`);
} else if (process.argv.includes("--require-bundle")) {
  problems.push("dist/meta.json is missing; run npm run build first");
}

if (process.argv.includes("--list")) {
  for (const row of table.sort((a, b) => a.name.localeCompare(b.name))) {
    console.log(`${row.scope}\t${row.name}@${row.version}\t${row.license}`);
  }
}

if (problems.length > 0) fail(problems);
const shipped = table.filter((r) => r.scope === "shipped").length;
console.log(
  `licenses ok: ${table.length} packages (${shipped} shipped, ${table.length - shipped} dev)`,
);

function fail(lines) {
  console.error("License check failed. A maintainer must review it before adding an exception:");
  for (const line of lines) console.error(`  ${line}`);
  process.exit(1);
}
