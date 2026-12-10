// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Usage: npm run tokens:sync -- <path to brand cli-tokens.json>
//
// Validates a brand tokens file and copies it to src/output/tokens.json
// (docs/architecture.md D17) without its `tenu` group and `notes.tenu`: the Tenu
// colours are brand, not Apache-2.0, and live in src/brand/tenu.ts, which
// is changed by hand. Other extra keys such as `notes` are kept. Run by
// hand only; nothing calls this automatically.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const vendoredPath = new URL("../src/output/tokens.json", import.meta.url);
const shapePath = new URL("../src/output/tokens-shape.ts", import.meta.url);

// Bundle the TypeScript validator in memory so this script and the CLI share
// one definition of the shape.
async function loadShapeModule() {
  const bundled = await build({
    entryPoints: [fileURLToPath(shapePath)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    logLevel: "silent",
  });
  const source = bundled.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function fail(message) {
  console.error(`tokens:sync: ${message}`);
  process.exit(1);
}

const sourcePath = process.argv[2];
if (sourcePath === undefined || sourcePath === "") {
  fail("missing path. Usage: npm run tokens:sync -- <path to cli-tokens.json>");
}

const { validateTokens, diffTokens } = await loadShapeModule();

let sourceJson;
try {
  sourceJson = JSON.parse(readFileSync(sourcePath, "utf8"));
} catch (error) {
  fail(`cannot read ${sourcePath}: ${error instanceof Error ? error.message : String(error)}`);
}

const incoming = validateTokens(sourceJson);
if (incoming.kind === "invalid") {
  fail(`${sourcePath} is missing or has an invalid value at ${incoming.path}`);
}

let previous;
try {
  const current = validateTokens(readJson(vendoredPath));
  previous = current.kind === "ok" ? current.tokens : undefined;
} catch {
  // A missing or unparsable vendored copy is replaced in full; every value is
  // reported as added below.
  previous = undefined;
}

const { tenu, ...withoutTenu } = sourceJson;
if (typeof withoutTenu.notes === "object" && withoutTenu.notes !== null) {
  withoutTenu.notes = { ...withoutTenu.notes };
  delete withoutTenu.notes.tenu;
}
const changes = diffTokens(previous, incoming.tokens);
// Two-space JSON is also how prettier writes it, so check:format stays green.
writeFileSync(vendoredPath, `${JSON.stringify(withoutTenu, null, 2)}\n`);
if (tenu !== undefined) {
  console.log("Skipped the tenu group: Tenu colours are brand. Change them in src/brand/tenu.ts.");
}

if (changes.length === 0) {
  console.log("src/output/tokens.json is up to date. No values changed.");
} else {
  console.log(`Updated src/output/tokens.json (${String(changes.length)} values changed):`);
  for (const change of changes) {
    const before = change.before === undefined ? "(none)" : JSON.stringify(change.before);
    console.log(`  ${change.path}: ${before} -> ${JSON.stringify(change.after)}`);
  }
}
