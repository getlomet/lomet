// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The pure parts of scripts/build-mcpb.mjs: the zip writer, read back with
// an independent reader (zip-reader.ts), and the manifest builder. The
// packed bundle itself is tested end to end in test/e2e/mcpb.test.ts.
// Importing the script does not run its main().

import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import { buildManifest, zipArchive } from "../../../scripts/build-mcpb.mjs";
import { MCP_TOOLS } from "../../../src/mcp/tools.js";
import { readZip } from "./zip-reader.js";

const encoder = new TextEncoder();

const files = [
  { name: "server/lomet.js", data: encoder.encode("console.log('hi');\n".repeat(50)) },
  { name: "manifest.json", data: encoder.encode('{"name":"lomet"}\n') },
  { name: "LICENSE", data: encoder.encode("Apache License\n") },
  { name: "empty.txt", data: new Uint8Array(0) },
];

function readJson(file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${file} is not a JSON object`);
  }
  return Object.fromEntries(Object.entries(parsed));
}

const base = readJson("mcpb/manifest.base.json");
const realPackageJson = JSON.parse(fs.readFileSync("package.json", "utf8")) as {
  engines: { node: string };
};
const nodeRange = realPackageJson.engines.node;
const packageJson = {
  name: "@getlomet/lomet",
  version: "1.2.3",
  license: "Apache-2.0",
  homepage: "https://lomet.dev",
  repository: { url: "git+https://github.com/getlomet/lomet.git" },
  engines: { node: nodeRange },
};
const tools = MCP_TOOLS.map(({ name, description }) => ({ name, description }));

describe("zipArchive", () => {
  it("writes entries a strict reader accepts, sorted by name, with matching CRCs and sizes", () => {
    const entries = readZip(zipArchive(files));

    expect(entries.map((entry) => entry.name)).toEqual([
      "LICENSE",
      "empty.txt",
      "manifest.json",
      "server/lomet.js",
    ]);
    for (const entry of entries) {
      const source = files.find((file) => file.name === entry.name);
      expect(entry.data).toEqual(Buffer.from(source?.data ?? []));
    }
  });

  it("deflates every entry, marks names as UTF-8 and stamps one fixed time", () => {
    for (const entry of readZip(zipArchive(files))) {
      expect(entry.method).toBe(8);
      expect(entry.flags).toBe(0x0800);
      expect([entry.dosDate, entry.dosTime]).toEqual([0x21, 0]);
      expect(entry.mode).toBe(0o100644);
    }
  });

  it("gives the same bytes for the same files in any order", () => {
    expect(zipArchive([...files].reverse())).toEqual(zipArchive(files));
  });

  it("keeps a UTF-8 file name", () => {
    const [entry] = readZip(zipArchive([{ name: "ไทย.txt", data: encoder.encode("x") }]));
    expect(entry?.name).toBe("ไทย.txt");
  });

  it("writes an empty archive as a lone end record", () => {
    const archive = zipArchive([]);
    expect(archive.length).toBe(22);
    expect(readZip(archive)).toEqual([]);
  });
});

describe("buildManifest", () => {
  const manifest = buildManifest(base, packageJson, tools);

  it("has every field the 0.3 spec requires", () => {
    expect(manifest.manifest_version).toBe("0.3");
    expect(manifest.name).toBe("lomet");
    expect(manifest.version).toBe("1.2.3");
    expect(typeof manifest.description).toBe("string");
    expect(manifest.author).toEqual({ name: "Chawin Sumitra", url: "https://x.com/iwincws" });
    expect(manifest.server).toEqual({
      type: "node",
      entry_point: "server/lomet.js",
      mcp_config: {
        command: "node",
        args: ["${__dirname}/server/lomet.js", "mcp", "--me-only"],
      },
    });
  });

  it("takes name, version, license, homepage, repository and Node range from package.json", () => {
    expect({
      name: manifest.name,
      version: manifest.version,
      license: manifest.license,
      homepage: manifest.homepage,
      repository: manifest.repository,
      runtimes: manifest.compatibility.runtimes,
    }).toEqual({
      name: "lomet",
      version: "1.2.3",
      license: "Apache-2.0",
      homepage: "https://lomet.dev",
      repository: { type: "git", url: "https://github.com/getlomet/lomet.git" },
      runtimes: { node: nodeRange },
    });
  });

  it("lists exactly the tools lomet mcp serves, with their descriptions", () => {
    expect(manifest.tools).toEqual(
      MCP_TOOLS.map(({ name, description }) => ({ name, description })),
    );
    expect(manifest.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "brain_remember",
      "brain_recall",
      "brain_expand",
      "brain_correct",
      "brain_forget",
      "brain_propose_lesson",
    ]);
  });

  it("supports macOS and Windows, where Claude Desktop runs, and asks for no user settings or privacy policy", () => {
    expect(manifest.compatibility).toEqual({
      platforms: ["darwin", "win32"],
      runtimes: { node: nodeRange },
    });
    expect(manifest).not.toHaveProperty("user_config");
    expect(manifest).not.toHaveProperty("privacy_policies");
    expect(manifest).not.toHaveProperty("icon");
  });

  it("refuses a base file that sets a field taken from package.json", () => {
    expect(() => buildManifest({ ...base, version: "9.9.9" }, packageJson, tools)).toThrow(
      "mcpb/manifest.base.json must not set version",
    );
  });

  it("refuses a base file whose Node range differs from package.json engines", () => {
    const staleBase = { ...base, compatibility: { runtimes: { node: ">=20" } } };

    expect(() => buildManifest(staleBase, packageJson, tools)).toThrow(
      `mcpb/manifest.base.json compatibility.runtimes.node (>=20) must equal package.json engines.node (${nodeRange})`,
    );
  });

  it("refuses an empty tools list", () => {
    expect(() => buildManifest(base, packageJson, [])).toThrow("the server listed no tools");
  });
});

describe("mcpb/manifest.base.json copy", () => {
  it("states the same Node range as package.json engines", () => {
    expect(base.compatibility).toMatchObject({ runtimes: { node: nodeRange } });
  });

  it("keeps the description to one line and the long description under 900 characters", () => {
    expect(String(base.description).length).toBeLessThanOrEqual(100);
    expect(String(base.long_description).length).toBeLessThanOrEqual(900);
  });

  it("has no em or en dashes", () => {
    expect(JSON.stringify(base)).not.toMatch(/[–—]/u);
  });

  it("says Claude sees Me only in Claude Desktop and that approving cards needs the installed command", () => {
    const longDescription = String(base.long_description);

    expect(longDescription).toContain("In Claude Desktop, Claude sees Me only");
    expect(longDescription).not.toContain("Claude sees Me and the current project");
    expect(longDescription).toContain(
      "wait for your approval: install the Lomet command in a terminal",
    );
    expect(longDescription).toContain("then run `lomet ask`.");
  });

  it("says lomet privacy lists the cards Lomet's tools sent, not every card", () => {
    const longDescription = String(base.long_description);

    expect(longDescription).toContain("`lomet privacy` lists cards Lomet's tools sent.");
    expect(longDescription).not.toContain("every card sent");
  });

  it("describes a secret project without saying nothing leaves it", () => {
    const longDescription = String(base.long_description);

    expect(longDescription).toContain(
      "- **Secret**: cards in a secret project stay in that project. They never go to Me, and AI in other projects can't see them.",
    );
    expect(longDescription).not.toContain("nothing leaves");
  });
});
