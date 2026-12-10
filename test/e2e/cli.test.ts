// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderDefaultConfig } from "../../src/config/load.js";
import { HELP_CHECK, HELP_INIT, HELP_LOMET } from "../../src/messages.js";
import { builtCliPath } from "./cli-path.js";
import { emptyRoot, packageVersion, removeRoot, runLomet } from "./helpers.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) removeRoot(root);
});
function freshRoot(): string {
  const root = emptyRoot();
  roots.push(root);
  return root;
}

const lines = (...text: readonly string[]): string => `${text.join("\n")}\n`;

describe("the bundle under test", () => {
  it("is built into its own temp directory, never into the shared dist/", () => {
    const cliPath = builtCliPath();
    const fromDist = path.relative(path.resolve("dist"), cliPath);
    expect(fromDist.startsWith("..") || path.isAbsolute(fromDist)).toBe(true);
    expect(path.relative(fs.realpathSync.native(os.tmpdir()), cliPath).startsWith("..")).toBe(
      false,
    );
    expect(path.basename(path.dirname(cliPath)).startsWith("lomet-e2e-cli-")).toBe(true);
    expect(fs.existsSync(cliPath)).toBe(true);
  });

  it("refuses an empty --outdir, which would build into the repo root", () => {
    const build = spawnSync(process.execPath, ["scripts/build.mjs", "--outdir", ""], {
      encoding: "utf8",
    });
    expect({ status: build.status, stderr: build.stderr }).toEqual({
      status: 1,
      stderr: "build: --outdir must not be empty\n",
    });
  });
});

describe("help and version (D5)", () => {
  const cases: readonly (readonly [readonly string[], string])[] = [
    [[], HELP_LOMET],
    [["--help"], HELP_LOMET],
    [["-h"], HELP_LOMET],
    [["check", "--help"], HELP_CHECK],
    [["check", "-h"], HELP_CHECK],
    [["init", "--help"], HELP_INIT],
    [["init", "-h"], HELP_INIT],
  ];
  for (const [args, text] of cases) {
    it(`prints help for "lomet ${args.join(" ")}" and exits 0`, () => {
      expect(runLomet(args, { cwd: freshRoot() })).toEqual({ stdout: text, stderr: "", status: 0 });
    });
  }

  for (const args of [
    ["--version"],
    ["-v"],
    ["check", "-v"],
    ["check", "--version"],
    ["init", "-v"],
  ]) {
    it(`prints the bare version for "lomet ${args.join(" ")}"`, () => {
      expect(runLomet(args, { cwd: freshRoot() })).toEqual({
        stdout: `${packageVersion()}\n`,
        stderr: "",
        status: 0,
      });
    });
  }

  it("keeps every help line within 80 columns", () => {
    for (const text of [HELP_LOMET, HELP_CHECK, HELP_INIT]) {
      expect(text.split("\n").filter((line) => line.length > 80)).toEqual([]);
    }
  });
});

describe("usage errors (D6)", () => {
  it("rejects an unknown command", () => {
    expect(runLomet(["lint"], { cwd: freshRoot() })).toEqual({
      stdout: "",
      stderr: lines("lomet: unknown command `lint`.", "See `lomet --help`."),
      status: 2,
    });
  });

  it("rejects an unknown flag on check", () => {
    expect(runLomet(["check", "--fix"], { cwd: freshRoot() })).toEqual({
      stdout: "",
      stderr: lines(
        "lomet: unknown flag `--fix`.",
        "See `lomet check --help` for the flags you can use.",
      ),
      status: 2,
    });
  });

  it("points an unknown top-level flag at lomet --help", () => {
    expect(runLomet(["--fix"], { cwd: freshRoot() }).stderr).toBe(
      lines("lomet: unknown flag `--fix`.", "See `lomet --help` for the flags you can use."),
    );
  });

  it("rejects an invalid flag value", () => {
    expect(runLomet(["check", "--format", "xml"], { cwd: freshRoot() })).toEqual({
      stdout: "",
      stderr: lines(
        "lomet: `--format` has an invalid value `xml`.",
        "See `lomet check --help` for the flags you can use.",
      ),
      status: 2,
    });
  });

  it("rejects a flag with no value", () => {
    expect(runLomet(["check", "--theme"], { cwd: freshRoot() }).stderr).toBe(
      lines(
        "lomet: `--theme` needs a value.",
        "See `lomet check --help` for the flags you can use.",
      ),
    );
  });

  it("rejects an argument to init", () => {
    expect(runLomet(["init", "here"], { cwd: freshRoot() })).toEqual({
      stdout: "",
      stderr: lines("lomet: unexpected argument `here`.", "See `lomet init --help`."),
      status: 2,
    });
  });
});

describe("lomet init (D4)", () => {
  it("creates lomet.yaml at the root from a subdirectory", () => {
    const root = freshRoot();
    const subdir = path.join(root, "packages", "api");
    fs.mkdirSync(subdir, { recursive: true });
    expect(runLomet(["init"], { cwd: subdir })).toEqual({
      stdout: lines(
        "Created lomet.yaml",
        "Tenu will watch your facts from here. Run `lomet check` any time.",
      ),
      stderr: "",
      status: 0,
    });
    expect(fs.readFileSync(path.join(root, "lomet.yaml"), "utf8")).toBe(renderDefaultConfig());
  });

  it("refuses to overwrite an existing lomet.yaml", () => {
    const root = freshRoot();
    fs.writeFileSync(path.join(root, "lomet.yaml"), "version: 1\n");
    expect(runLomet(["init"], { cwd: root })).toEqual({
      stdout: "",
      stderr: lines(
        "lomet: lomet.yaml already exists.",
        "Leave the existing file as it is, or run `lomet init --force` to replace it.",
      ),
      status: 2,
    });
    expect(fs.readFileSync(path.join(root, "lomet.yaml"), "utf8")).toBe("version: 1\n");
  });

  it("replaces lomet.yaml with --force", () => {
    const root = freshRoot();
    fs.writeFileSync(path.join(root, "lomet.yaml"), "version: 1\n");
    expect(runLomet(["init", "--force"], { cwd: root })).toEqual({
      stdout: lines(
        "Replaced lomet.yaml",
        "Tenu will watch your facts from here. Run `lomet check` any time.",
      ),
      stderr: "",
      status: 0,
    });
    expect(fs.readFileSync(path.join(root, "lomet.yaml"), "utf8")).toBe(renderDefaultConfig());
  });

  it("writes a file that lomet check accepts", () => {
    const root = freshRoot();
    runLomet(["init"], { cwd: root });
    expect(runLomet(["check", "--today", "2026-11-20"], { cwd: root })).toEqual({
      stdout: lines(
        "lomet check is experimental. Some lines it flags may still be correct.",
        "Tenu found no facts to check.",
      ),
      stderr: "",
      status: 0,
    });
  });
});

// Skipped on Windows until it runs there: which error a write to a closed pipe
// gives on Windows has not been checked, and any code but EPIPE makes the CLI
// exit 2. Until then it is checked there by hand (docs/releasing.md, First
// release).
const posixOnly = process.platform === "win32" ? it.skip : it;

describe("a reader that stops early", () => {
  posixOnly("keeps the check's exit code and prints no stack trace", async () => {
    const root = freshRoot();
    const stale = Array.from({ length: 3000 }, (_, index) => `- \`src/gone-${String(index)}.ts\``);
    fs.writeFileSync(path.join(root, "AGENTS.md"), lines(...stale));
    // More than a pipe buffer of output; the reader closes after the first chunk.
    const child = spawn(process.execPath, [builtCliPath(), "check", "--today", "2026-11-20"], {
      cwd: root,
      env: { LANG: "en_US.UTF-8" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.stdout.once("data", () => child.stdout.destroy());
    const status = await new Promise<number | null>((resolve) => {
      child.on("close", resolve);
    });
    expect([status, stderr]).toEqual([1, ""]);
  });
});
