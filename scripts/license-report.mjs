// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Writes docs/third-party-licenses.md: every package in package-lock.json
// (runtime, dev and transitive) with its license, source, scope and whether
// it is bundled into dist/cli.js. Reads package-lock.json, the installed
// package.json files and the esbuild metafile dist/meta.json; never runs
// package code and never uses the network.
//
// Usage:
//   node scripts/license-report.mjs           write the report
//   node scripts/license-report.mjs --check   fail when the report is stale
//
// The "## Assets" section at the end of the report is written by hand. The
// script keeps it as it is and regenerates everything above it.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "./is-main.mjs";

export const REPORT_PATH = "docs/third-party-licenses.md";
export const ASSETS_HEADING = "## Assets";

/** Licenses that need no further thought for an Apache-2.0 project. */
export const PLAIN_PERMISSIVE = new Set([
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

/**
 * True when one OR-alternative of the SPDX expression is made only of plain
 * permissive licenses.
 * @param {string} expression
 */
export function isPlainPermissive(expression) {
  const cleaned = expression.replaceAll("(", " ").replaceAll(")", " ").trim();
  return cleaned
    .split(/\s+OR\s+/)
    .some((alternative) =>
      alternative.split(/\s+AND\s+/).every((id) => PLAIN_PERMISSIVE.has(id.trim())),
    );
}

const HOST_SHORTCUTS = {
  github: "https://github.com/",
  gitlab: "https://gitlab.com/",
  bitbucket: "https://bitbucket.org/",
};

/**
 * Normalises the `repository` field of a package.json to an https URL, or
 * undefined when it does not name one.
 * @param {unknown} repository
 * @returns {string | undefined}
 */
export function repositoryUrl(repository) {
  const raw =
    typeof repository === "string"
      ? repository
      : typeof repository === "object" && repository !== null && "url" in repository
        ? repository.url
        : undefined;
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  if (/^[\w.-]+\/[\w.-]+$/.test(value)) return `https://github.com/${value}`;
  const shortcut = /^(github|gitlab|bitbucket):([\w.-]+\/[\w.-]+)$/.exec(value);
  if (shortcut !== null) return `${HOST_SHORTCUTS[shortcut[1]]}${shortcut[2]}`;
  const url = value
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^ssh:\/\/git@/, "https://")
    .replace(/^git@([\w.-]+):/, "https://$1/")
    .replace(/^http:\/\//, "https://")
    .replace(/#.*$/, "")
    .replace(/\.git$/, "");
  return /^https:\/\/[\w.-]+\/\S+$/.test(url) ? url : undefined;
}

/** @param {string} name @param {string} version */
export function npmPageUrl(name, version) {
  return `https://www.npmjs.com/package/${name}/v/${version}`;
}

// Code-unit order, so the report is the same whatever the ICU or locale.
const byCodeUnit = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

/** Package name from a lockfile key such as `node_modules/a/node_modules/@b/c`. */
export function nameFromKey(key) {
  const marker = "node_modules/";
  return key.slice(key.lastIndexOf(marker) + marker.length);
}

/**
 * Names of the packages esbuild bundled into dist/cli.js, from its metafile.
 * @param {{ inputs?: Record<string, unknown> }} meta
 */
export function bundledPackageNames(meta) {
  const names = new Set();
  for (const input of Object.keys(meta.inputs ?? {})) {
    const marker = "node_modules/";
    const index = input.lastIndexOf(marker);
    if (index === -1) continue;
    const parts = input.slice(index + marker.length).split("/");
    names.add(parts[0]?.startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0]);
  }
  return names;
}

/**
 * @typedef {object} Row
 * @property {string} name
 * @property {string} version
 * @property {string} license SPDX expression, or "unknown"
 * @property {string} source repository URL, or the npm page
 * @property {"dev" | "runtime"} scope
 * @property {boolean} bundled
 * @property {string[]} dependents packages that depend on this name
 */

/**
 * One row per name@version in the lockfile.
 * @param {{ packages: Record<string, any> }} lock
 * @param {(key: string) => any | undefined} readManifest installed package.json, if any
 * @param {ReadonlySet<string>} bundledNames
 * @returns {Row[]}
 */
export function buildRows(lock, readManifest, bundledNames) {
  const dependents = new Map();
  for (const [key, entry] of Object.entries(lock.packages)) {
    const owner = key === "" ? "lomet (direct)" : (entry.name ?? nameFromKey(key));
    for (const field of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      for (const dependency of Object.keys(entry[field] ?? {})) {
        if (!dependents.has(dependency)) dependents.set(dependency, new Set());
        dependents.get(dependency).add(owner);
      }
    }
  }

  const rows = new Map();
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (key === "" || entry.link === true) continue;
    const name = entry.name ?? nameFromKey(key);
    const version = entry.version ?? "unknown";
    // Platform packages are installed only on their own OS and CPU, so their
    // manifest is not read: the report must be the same on every machine.
    const platformOnly = entry.os !== undefined || entry.cpu !== undefined;
    const manifest = platformOnly ? undefined : readManifest(key);
    const manifestLicense =
      typeof manifest?.license === "string"
        ? manifest.license
        : typeof manifest?.license?.type === "string"
          ? manifest.license.type
          : undefined;
    const license = (entry.license ?? manifestLicense ?? "").trim() || "unknown";
    const source = repositoryUrl(manifest?.repository) ?? npmPageUrl(name, version);
    const dev = entry.dev === true || entry.devOptional === true;
    const isTopLevel = key === `node_modules/${name}`;
    const row = {
      name,
      version,
      license,
      source,
      scope: dev ? "dev" : "runtime",
      bundled: isTopLevel && bundledNames.has(name),
      dependents: [...(dependents.get(name) ?? [])].sort(),
    };
    const id = `${name}@${version}`;
    const previous = rows.get(id);
    if (previous === undefined) {
      rows.set(id, row);
    } else {
      if (row.scope === "runtime") previous.scope = "runtime";
      if (row.bundled) previous.bundled = true;
    }
  }
  return [...rows.values()].sort(
    (a, b) => byCodeUnit(a.name, b.name) || byCodeUnit(a.version, b.version),
  );
}

/**
 * Why a package that is not plain permissive is acceptable, or a FLAG.
 * @param {Row} row
 */
export function verdictFor(row) {
  if (row.license === "unknown") return "**FLAG**: no license found";
  if (row.scope === "dev" && !row.bundled) {
    return "Acceptable: dev-only, not bundled into dist/cli.js and not in the npm package";
  }
  return "**FLAG**: shipped or bundled; needs a license review before release";
}

const cell = (text) => String(text).replaceAll("|", "\\|");

/**
 * The generated part of the report, up to (not including) the Assets section.
 * @param {readonly Row[]} rows
 */
export function renderGenerated(rows) {
  const counts = new Map();
  for (const row of rows) counts.set(row.license, (counts.get(row.license) ?? 0) + 1);
  const summary = [...counts.entries()].sort((a, b) => b[1] - a[1] || byCodeUnit(a[0], b[0]));
  const notPermissive = rows.filter((row) => !isPlainPermissive(row.license));
  const runtime = rows.filter((row) => row.scope === "runtime").length;
  const bundled = rows.filter((row) => row.bundled);

  const lines = [
    "<!-- SPDX-License-Identifier: Apache-2.0 -->",
    "",
    "# Third-party licenses",
    "",
    "Every package in `package-lock.json` (runtime, development and transitive),",
    "and every non-code file in the repository. The package sections are generated",
    "by `npm run licenses:report` (`scripts/license-report.mjs`) from",
    "`package-lock.json`, the installed `package.json` files and the esbuild",
    "metafile; `npm run licenses` fails when they are out of date. The Assets",
    "section is written by hand.",
    "",
    "The npm package bundles only the packages marked yes under Bundled; their",
    "notices are in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). Every",
    "other package is a development tool used to build or test Lomet and is not",
    "in the npm package. Platform packages (installed only on one OS or CPU) link",
    "to their npm page.",
    "",
    "## Summary",
    "",
    `${rows.length} packages: ${runtime} runtime, ${rows.length - runtime} dev, ${bundled.length} bundled into \`dist/cli.js\` (${bundled.map((row) => row.name).join(", ") || "none"}).`,
    "",
    "| License | Packages |",
    "| --- | --- |",
    ...summary.map(([license, count]) => `| ${cell(license)} | ${count} |`),
    "",
    "## Not plain permissive",
    "",
    "Plain permissive here means MIT, ISC, Apache-2.0, BSD-2-Clause, BSD-3-Clause,",
    "0BSD, BlueOak-1.0.0, CC0-1.0 or Python-2.0 (for an OR expression, one choice",
    "made only of those). Anything else is listed here with the reason it is",
    "acceptable, or a FLAG.",
    "",
  ];
  if (notPermissive.length === 0) {
    lines.push("None.");
  } else {
    lines.push(
      "| Package | Version | License | Scope | Pulled in by | Verdict |",
      "| --- | --- | --- | --- | --- | --- |",
      ...notPermissive.map(
        (row) =>
          `| ${cell(row.name)} | ${cell(row.version)} | ${cell(row.license)} | ${row.scope} | ${cell(row.dependents.join(", ") || "unknown")} | ${verdictFor(row)} |`,
      ),
    );
  }
  lines.push(
    "",
    "## Packages",
    "",
    "| Name | Version | License | Source | Scope | Bundled |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      (row) =>
        `| ${cell(row.name)} | ${cell(row.version)} | ${cell(row.license)} | <${row.source}> | ${row.scope} | ${row.bundled ? "yes" : "no"} |`,
    ),
    "",
  );
  return lines.join("\n");
}

/**
 * The report: the generated part, then the hand-written Assets section kept
 * from the current file (or a placeholder that says it is missing).
 * @param {string} generated
 * @param {string | undefined} currentReport
 */
export function composeReport(generated, currentReport) {
  const index = currentReport?.indexOf(`\n${ASSETS_HEADING}\n`) ?? -1;
  const assets =
    currentReport !== undefined && index !== -1
      ? currentReport.slice(index + 1)
      : `${ASSETS_HEADING}\n\n**FLAG**: the hand-written Assets section is missing.\n`;
  return `${generated}\n${assets}`;
}

function main(argv) {
  const root = process.cwd();
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  if (lock.lockfileVersion < 2 || typeof lock.packages !== "object") {
    console.error("package-lock.json must be lockfileVersion 2 or later.");
    return 1;
  }
  const metaPath = join(root, "dist", "meta.json");
  if (!existsSync(metaPath)) {
    console.error("dist/meta.json is missing. Run npm run build first.");
    return 1;
  }
  const bundled = bundledPackageNames(JSON.parse(readFileSync(metaPath, "utf8")));
  const readManifest = (key) => {
    const manifestPath = join(root, key, "package.json");
    return existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : undefined;
  };
  const reportPath = join(root, REPORT_PATH);
  const current = existsSync(reportPath)
    ? readFileSync(reportPath, "utf8").replaceAll("\r\n", "\n")
    : undefined;
  const report = composeReport(renderGenerated(buildRows(lock, readManifest, bundled)), current);

  if (argv.includes("--check")) {
    if (report !== current) {
      console.error(`${REPORT_PATH} is out of date. Run npm run licenses:report and commit it.`);
      return 1;
    }
    console.log(`${REPORT_PATH} is up to date.`);
    return 0;
  }
  writeFileSync(reportPath, report);
  console.log(`Wrote ${REPORT_PATH}.`);
  return 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
