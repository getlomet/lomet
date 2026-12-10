// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Writes dist/lomet.mcpb, the Claude Desktop extension (an MCP Bundle,
// manifest_version 0.3; docs/install-claude-desktop.md). A bundle is a zip
// with manifest.json at its root. This one holds the manifest, the CLI
// bundle as server/lomet.js with a server/package.json that marks it as an
// ES module, and the license files; nothing else.
//
// The manifest is mcpb/manifest.base.json (the descriptions and the server
// entry) plus what must match the rest of the repo: name, version, license,
// homepage, repository and the Node range come from package.json, and the
// tools list comes from the server itself, by asking the CLI being packed
// for tools/list in a temp LOMET_HOME.
//
// No zip program and no zip library: the archive is written here with
// node:zlib. Entries are sorted by name and carry one fixed timestamp, so
// the same inputs give the same bytes.
//
// `npm run mcpb` builds dist/cli.js first. Tests pass --cli and --out to
// pack a bundle of their own into a temp directory.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";
import { parseArgs } from "node:util";
import { crc32, deflateRawSync } from "node:zlib";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** Files copied from the repo root into the bundle, under the same names. */
export const LICENSE_FILES = ["LICENSE", "LICENSE-BRAND", "NOTICE", "THIRD_PARTY_NOTICES.md"];

/** Where the manifest's server entry points; the CLI bundle is copied there. */
export const SERVER_ENTRY = "server/lomet.js";

// 1980-01-01 00:00:00, the first moment an MS-DOS date can hold: year 0
// (from 1980) in bits 9 to 15, month 1 in bits 5 to 8, day 1 in bits 0 to 4.
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
const DOS_TIME = 0;
// Made by "Unix" (3) with zip 2.0, so the external attributes carry a mode.
const MADE_BY_UNIX = (3 << 8) | 20;
const NEEDS_DEFLATE = 20;
const UTF8_NAMES = 0x0800;
const METHOD_DEFLATE = 8;
const REGULAR_FILE_644 = 0o100644;
const ZIP32_MAX = 0xffffffff;

/**
 * A zip archive of `files`, sorted by name, deflated, with no directory
 * entries, no extra fields and no comment. Zip64 is not written: every size
 * and offset must fit 32 bits and there may be at most 65535 entries.
 *
 * @param {readonly { readonly name: string, readonly data: Uint8Array }[]} files
 * @returns {Buffer}
 */
export function zipArchive(files) {
  if (files.length > 0xffff) throw new Error("zip: too many entries for a zip without Zip64");
  const sorted = [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  /** @type {Buffer[]} */
  const parts = [];
  /** @type {Buffer[]} */
  const central = [];
  let offset = 0;
  for (const file of sorted) {
    const name = Buffer.from(file.name, "utf8");
    const data = Buffer.from(file.data);
    const compressed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    if (data.length > ZIP32_MAX || compressed.length > ZIP32_MAX || offset > ZIP32_MAX) {
      throw new Error(`zip: ${file.name} is too large for a zip without Zip64`);
    }

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(NEEDS_DEFLATE, 4);
    local.writeUInt16LE(UTF8_NAMES, 6);
    local.writeUInt16LE(METHOD_DEFLATE, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(MADE_BY_UNIX, 4);
    header.writeUInt16LE(NEEDS_DEFLATE, 6);
    header.writeUInt16LE(UTF8_NAMES, 8);
    header.writeUInt16LE(METHOD_DEFLATE, 10);
    header.writeUInt16LE(DOS_TIME, 12);
    header.writeUInt16LE(DOS_DATE, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(compressed.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt16LE(0, 30); // extra field length
    header.writeUInt16LE(0, 32); // comment length
    header.writeUInt16LE(0, 34); // disk number start
    header.writeUInt16LE(0, 36); // internal attributes
    header.writeUInt32LE((REGULAR_FILE_644 << 16) >>> 0, 38);
    header.writeUInt32LE(offset, 42);

    parts.push(local, name, compressed);
    central.push(header, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralSize = central.reduce((total, part) => total + part.length, 0);
  if (offset > ZIP32_MAX || centralSize > ZIP32_MAX) {
    throw new Error("zip: archive too large for a zip without Zip64");
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4); // this disk
  end.writeUInt16LE(0, 6); // disk with the central directory
  end.writeUInt16LE(sorted.length, 8);
  end.writeUInt16LE(sorted.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20); // comment length
  return Buffer.concat([...parts, ...central, end]);
}

/**
 * The bundle's manifest.json: the base file, with the fields that must match
 * package.json taken from it, and the tools the server lists.
 *
 * @param {Record<string, unknown>} base mcpb/manifest.base.json
 * @param {{ name: string, version: string, license: string, homepage: string,
 *   repository: { url: string }, engines: { node: string } }} packageJson
 * @param {readonly { name: string, description: string }[]} tools
 */
export function buildManifest(base, packageJson, tools) {
  for (const key of ["name", "version", "license", "homepage", "repository", "tools"]) {
    if (key in base) throw new Error(`mcpb/manifest.base.json must not set ${key}`);
  }
  if (tools.length === 0) throw new Error("the server listed no tools");
  const compatibility = /** @type {{ runtimes?: { node?: unknown } }} */ (base.compatibility ?? {});
  // The base file states the Node range so it reads as a complete manifest,
  // but package.json engines is the source of truth: a stale copy fails the
  // build instead of shipping a bundle that disagrees with npm.
  const baseNodeRange = compatibility.runtimes?.node;
  if (baseNodeRange !== undefined && baseNodeRange !== packageJson.engines.node) {
    throw new Error(
      `mcpb/manifest.base.json compatibility.runtimes.node (${String(baseNodeRange)}) must equal package.json engines.node (${packageJson.engines.node})`,
    );
  }
  return {
    manifest_version: base.manifest_version,
    // The extension is named lomet. The npm package is scoped (@getlomet/lomet),
    // so the scope is left off.
    name: packageJson.name.replace(/^@[^/]+\//, ""),
    display_name: base.display_name,
    version: packageJson.version,
    description: base.description,
    long_description: base.long_description,
    author: base.author,
    repository: { type: "git", url: packageJson.repository.url.replace(/^git\+/, "") },
    homepage: packageJson.homepage,
    documentation: base.documentation,
    support: base.support,
    license: packageJson.license,
    keywords: base.keywords,
    server: base.server,
    tools: tools.map(({ name, description }) => ({ name, description })),
    compatibility: { ...compatibility, runtimes: { node: packageJson.engines.node } },
  };
}

/**
 * Starts `node <cliPath> mcp --me-only` in a temp LOMET_HOME and returns its
 * tools/list. Throws when the server does not answer as expected.
 *
 * @param {string} cliPath
 * @returns {{ name: string, description: string }[]}
 */
export function listServerTools(cliPath) {
  const home = mkdtempSync(path.join(os.tmpdir(), "lomet-mcpb-tools-"));
  try {
    const messages = [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "lomet-mcpb-build", version: "0" },
        },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ];
    const systemRoot = process.env.SystemRoot;
    const run = spawnSync(process.execPath, [cliPath, "mcp", "--me-only"], {
      env: { LOMET_HOME: home, ...(systemRoot === undefined ? {} : { SystemRoot: systemRoot }) },
      input: messages.map((message) => `${JSON.stringify(message)}\n`).join(""),
      encoding: "utf8",
    });
    if (run.status !== 0) {
      throw new Error(`lomet mcp exited ${String(run.status)}:\n${run.stderr}`);
    }
    const reply = run.stdout
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line))
      .find((message) => message.id === 2);
    const tools = reply?.result?.tools;
    if (!Array.isArray(tools)) throw new Error(`lomet mcp gave no tools/list:\n${run.stdout}`);
    return tools.map((tool) => {
      if (typeof tool?.name !== "string" || typeof tool?.description !== "string") {
        throw new Error("lomet mcp listed a tool without a name or description");
      }
      return { name: tool.name, description: tool.description };
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/**
 * Beside the server, so Node loads server/lomet.js as an ES module by this
 * file, not by guessing from its syntax; a guess fails under a parent folder
 * whose package.json says "type": "commonjs".
 */
export const SERVER_PACKAGE_JSON = "server/package.json";

/**
 * The bundle's files, unsorted: manifest.json, the server with its
 * package.json, and the license files.
 *
 * @param {string} cliPath
 * @returns {{ name: string, data: Uint8Array }[]}
 */
export function bundleFiles(cliPath) {
  const readRepoFile = (/** @type {string} */ name) => readFileSync(path.join(repoRoot, name));
  const base = JSON.parse(readRepoFile("mcpb/manifest.base.json").toString("utf8"));
  const packageJson = JSON.parse(readRepoFile("package.json").toString("utf8"));
  const manifest = buildManifest(base, packageJson, listServerTools(cliPath));
  return [
    { name: "manifest.json", data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) },
    { name: SERVER_ENTRY, data: readFileSync(cliPath) },
    { name: SERVER_PACKAGE_JSON, data: Buffer.from('{ "type": "module" }\n') },
    ...LICENSE_FILES.map((name) => ({ name, data: readRepoFile(name) })),
  ];
}

function main() {
  const { values } = parseArgs({
    options: {
      cli: { type: "string", default: path.join(repoRoot, "dist", "cli.js") },
      out: { type: "string", default: path.join(repoRoot, "dist", "lomet.mcpb") },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.cli.trim() === "" || values.out.trim() === "") {
    process.stderr.write("build-mcpb: --cli and --out must not be empty\n");
    process.exit(1);
  }
  const outPath = path.resolve(values.out);
  const archive = zipArchive(bundleFiles(path.resolve(values.cli)));
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, archive);
  process.stdout.write(
    `Wrote ${path.relative(process.cwd(), outPath)} (${archive.length} bytes)\n`,
  );
}

if (isMain(import.meta.url)) {
  main();
}
