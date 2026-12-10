// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Claude Desktop extension end to end: scripts/build-mcpb.mjs packs the
// CLI built for this run into a temp directory, the archive is read back
// with an independent reader, extracted, and its server is started the way
// the manifest's mcp_config says, with ${__dirname} replaced by the
// extraction folder. Claude Desktop is not on this machine; what it does
// beyond that substitution is not tested here (docs/install-claude-desktop.md).

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProject } from "../../src/memory/projects.js";
import { remember } from "../../src/memory/remember.js";
import { openTestStore, typed, value } from "../unit/memory/write-context.js";
import { readZip, type ZipEntry } from "../unit/scripts/zip-reader.js";
import { builtCliPath } from "./cli-path.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-e2e-mcpb-")));
// A home folder that is itself a project, so the extension's folder (inside
// it, as Claude Desktop keeps extensions under the user's home) lies inside
// a project. The server must still read Me only.
const home = path.join(base, "home");
const dataDir = path.join(home, ".lomet");
const extracted = path.join(home, "extensions", "lomet");
const archivePath = path.join(base, "out", "lomet.mcpb");

const ME_CARD = "MCPB-ME the user writes in British English";
const PROJECT_CARD = "MCPB-PROJECT the home project invoices go out on Fridays";

interface Manifest {
  readonly manifest_version: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly author: { readonly name: string };
  readonly server: {
    readonly type: string;
    readonly entry_point: string;
    readonly mcp_config: { readonly command: string; readonly args: readonly string[] };
  };
  readonly tools: readonly { readonly name: string; readonly description: string }[];
  readonly compatibility: { readonly runtimes: { readonly node: string } };
}

let entries: readonly ZipEntry[] = [];
let manifest: Manifest;

function entry(name: string): ZipEntry {
  const found = entries.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`no ${name} in the bundle`);
  return found;
}

beforeAll(() => {
  const build = spawnSync(
    process.execPath,
    ["scripts/build-mcpb.mjs", "--cli", builtCliPath(), "--out", archivePath],
    { encoding: "utf8" },
  );
  if (build.status !== 0) throw new Error(`build-mcpb failed:\n${build.stdout}${build.stderr}`);
  entries = readZip(fs.readFileSync(archivePath));
  // Validated by the tests below; the cast only names the shape they check.
  manifest = JSON.parse(entry("manifest.json").data.toString("utf8")) as Manifest;
  for (const file of entries) {
    const target = path.join(extracted, ...file.name.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.data);
  }

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const store = openTestStore({ kind: "file", path: path.join(dataDir, "brain.db") });
  try {
    const project = value(
      createProject(store.context, {
        name: "Home",
        secret: false,
        privateWords: [],
        folder: fs.realpathSync.native(home),
      }),
    );
    value(remember(store.context, typed(ME_CARD, { projectId: null })));
    value(remember(store.context, typed(PROJECT_CARD, { projectId: project.id })));
  } finally {
    store.close();
  }
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const session = [
  {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "claude-ai", version: "0.0.0" },
    },
  },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", id: 2, method: "tools/list" },
  {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "brain_recall", arguments: { query: "MCPB", budget_tokens: 8000 } },
  },
];

interface Reply {
  readonly id?: number;
  readonly result?: {
    readonly instructions?: string;
    readonly tools?: readonly { readonly name: string; readonly description: string }[];
    readonly content?: readonly { readonly text: string }[];
  };
}

/** Starts the server as mcp_config says, from `cwd`, and returns its replies by id. */
function serve(
  cwd: string,
  args: readonly string[] = manifest.server.mcp_config.args,
): { status: number | null; stderr: string; replies: ReadonlyMap<number, Reply> } {
  const systemRoot = process.env.SystemRoot;
  const substituted = args.map((arg) => arg.replaceAll("${__dirname}", extracted));
  const run = spawnSync(process.execPath, substituted, {
    cwd,
    env: {
      HOME: home,
      USERPROFILE: home,
      ...(systemRoot === undefined ? {} : { SystemRoot: systemRoot }),
    },
    input: session.map((message) => `${JSON.stringify(message)}\n`).join(""),
    encoding: "utf8",
  });
  const replies = new Map<number, Reply>();
  for (const line of run.stdout.split("\n")) {
    if (line === "") continue;
    const reply = JSON.parse(line) as Reply;
    if (typeof reply.id === "number") replies.set(reply.id, reply);
  }
  return { status: run.status, stderr: run.stderr, replies };
}

function recalled(replies: ReadonlyMap<number, Reply>): string {
  return replies.get(3)?.result?.content?.[0]?.text ?? "";
}

describe("dist/lomet.mcpb", () => {
  it("holds exactly the manifest, the server and the license files", () => {
    expect(entries.map((file) => file.name)).toEqual([
      "LICENSE",
      "LICENSE-BRAND",
      "NOTICE",
      "THIRD_PARTY_NOTICES.md",
      "manifest.json",
      "server/lomet.js",
      "server/package.json",
    ]);
  });

  it("marks the server as an ES module, so a parent folder's commonjs package.json does not break it", () => {
    expect(JSON.parse(entry("server/package.json").data.toString("utf8"))).toEqual({
      type: "module",
    });
    const parentPackage = path.join(path.dirname(extracted), "package.json");
    fs.writeFileSync(parentPackage, '{ "type": "commonjs" }\n');
    try {
      const run = serve(extracted);
      expect(run.stderr).toBe("");
      expect(run.status).toBe(0);
      expect(run.replies.get(2)?.result?.tools?.length).toBe(manifest.tools.length);
    } finally {
      fs.rmSync(parentPackage);
    }
  });

  it("carries the CLI bundle and the license files byte for byte", () => {
    expect(entry("server/lomet.js").data).toEqual(fs.readFileSync(builtCliPath()));
    for (const name of ["LICENSE", "LICENSE-BRAND", "NOTICE", "THIRD_PARTY_NOTICES.md"]) {
      expect(entry(name).data).toEqual(fs.readFileSync(name));
    }
  });

  it("has a manifest with every required field, pointing at a server entry that exists", () => {
    const packageJson = JSON.parse(fs.readFileSync("package.json", "utf8")) as {
      version: string;
      engines: { node: string };
    };
    expect(manifest.manifest_version).toBe("0.3");
    expect(manifest.name).toBe("lomet");
    expect(manifest.version).toBe(packageJson.version);
    expect(manifest.description).not.toBe("");
    expect(manifest.author.name).toBe("Chawin Sumitra");
    expect(manifest.server.type).toBe("node");
    expect(manifest.compatibility.runtimes.node).toBe(packageJson.engines.node);
    expect(manifest.server.entry_point).toBe("server/lomet.js");
    expect(manifest.server.mcp_config.command).toBe("node");
    expect(manifest.server.mcp_config.args[0]).toBe("${__dirname}/server/lomet.js");
    expect(fs.statSync(path.join(extracted, "server", "lomet.js")).isFile()).toBe(true);
  });

  it("starts the extracted server, which lists the tools the manifest names", () => {
    const run = serve(extracted);

    expect(run.status).toBe(0);
    expect(run.stderr).toBe("");
    expect(
      run.replies.get(2)?.result?.tools?.map(({ name, description }) => ({ name, description })),
    ).toEqual(manifest.tools);
  });

  it("keeps the memory in ~/.lomet, the same place as the terminal", () => {
    const run = serve(extracted);
    expect(run.replies.get(1)?.result?.instructions).toContain(
      `Lomet keeps this memory on this computer, in ${dataDir}`,
    );
  });

  it("shows Me only from the extension folder, though a project holds it", () => {
    const text = recalled(serve(extracted).replies);
    expect(text).toContain(ME_CARD);
    expect(text).not.toContain("invoices go out on Fridays");
  });

  it("shows Me only from the filesystem root", () => {
    const text = recalled(serve(path.parse(extracted).root).replies);
    expect(text).toContain(ME_CARD);
    expect(text).not.toContain("invoices go out on Fridays");
  });

  it("would show the project from that folder without --me-only", () => {
    const withoutMeOnly = manifest.server.mcp_config.args.filter((arg) => arg !== "--me-only");
    expect(recalled(serve(extracted, withoutMeOnly).replies)).toContain(
      "invoices go out on Fridays",
    );
  });
});
