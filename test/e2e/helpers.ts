// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Runs the built CLI as a child process on a copy of a fixture repo. The
// child gets only the variables a test passes, so the developer's CI,
// NO_COLOR or TERM never leak in, and LANG is fixed (see baseEnv).

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import schema from "../../schema/lomet-check.v1.schema.json" with { type: "json" };
import { hostRealPath } from "../../src/fs/host-config.js";
import { stableNodePath } from "../../src/install/stable-path.js";
import type { JsonDocument } from "../../src/output/json.js";
import { builtCliPath } from "./cli-path.js";

const FIXTURES = path.resolve("test/fixtures");

export const TODAY = "2026-11-20";

export interface CliRun {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number | null;
}

/** Copies `test/fixtures/<name>` into a new temp directory with its own `.git`. */
export function fixtureRoot(name: string): string {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `lomet-e2e-${name}-`)));
  fs.cpSync(path.join(FIXTURES, name), root, { recursive: true });
  fs.mkdirSync(path.join(root, ".git"));
  return root;
}

/** An empty temp directory with a `.git`, for init tests. */
export function emptyRoot(): string {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-e2e-empty-")));
  fs.mkdirSync(path.join(root, ".git"));
  return root;
}

export function removeRoot(root: string): void {
  fs.rmSync(root, { recursive: true, force: true });
}

// Windows needs SystemRoot to start a process; it says nothing about output.
// LANG is fixed to a UTF-8 locale so the Unicode symbols do not depend on the
// platform default (Windows without a locale falls back to ASCII); a test can
// override it through its own `env`.
function baseEnv(): Record<string, string> {
  const systemRoot = process.env.SystemRoot;
  return systemRoot === undefined
    ? { LANG: "en_US.UTF-8" }
    : { LANG: "en_US.UTF-8", SystemRoot: systemRoot };
}

/**
 * The node path `lomet install` prints for the node that runs the tests, in a
 * child that has no PATH (see baseEnv). It is process.execPath, except on a
 * Homebrew install, where the printed path is the opt link that survives
 * `brew upgrade` (src/install/stable-path.ts).
 */
export function printedNodePath(): string {
  return stableNodePath(process.execPath, {
    env: {},
    platform: process.platform,
    probe: { realpath: hostRealPath },
  });
}

export function runLomet(
  args: readonly string[],
  options: { readonly cwd: string; readonly env?: Readonly<Record<string, string>> },
): CliRun {
  const result = spawnSync(process.execPath, [builtCliPath(), ...args], {
    cwd: options.cwd,
    env: { ...baseEnv(), ...options.env },
    encoding: "utf8",
  });
  return { stdout: result.stdout, stderr: result.stderr, status: result.status };
}

/** `lomet check --today 2026-11-20 ...` in a fresh copy of the fixture. */
export function checkFixture(
  name: string,
  args: readonly string[] = [],
  env: Readonly<Record<string, string>> = {},
): CliRun {
  const root = fixtureRoot(name);
  try {
    return runLomet(["check", "--today", TODAY, ...args], { cwd: root, env });
  } finally {
    removeRoot(root);
  }
}

/** Creates a symlink; false where the OS refuses (Windows without the right). */
export function trySymlink(
  target: string,
  linkPath: string,
  type: "file" | "dir" = "file",
): boolean {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  try {
    fs.symlinkSync(target, linkPath, type);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EPERM") return false;
    throw error;
  }
}

/** A Windows junction; usually does not need Developer Mode. False otherwise. */
export function tryJunction(target: string, linkPath: string): boolean {
  if (process.platform !== "win32") return false;
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  try {
    fs.symlinkSync(path.resolve(path.dirname(linkPath), target), linkPath, "junction");
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "EPERM" || error.code === "EACCES" || error.code === "EINVAL")
    )
      return false;
    throw error;
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
ajv.addFormat("date", /^\d{4}-\d{2}-\d{2}$/);
export const validateCheckJson = ajv.compile<JsonDocument>(schema);

/** Parses `--format json` output; throws unless it matches the schema. */
export function parseCheckJson(stdout: string): JsonDocument {
  const document: unknown = JSON.parse(stdout);
  if (!validateCheckJson(document)) {
    throw new Error(
      `output does not match the schema: ${JSON.stringify(validateCheckJson.errors)}`,
    );
  }
  return document;
}

/** The version in package.json, read so a version bump does not break the version tests. */
export function packageVersion(): string {
  const manifest: unknown = JSON.parse(fs.readFileSync("package.json", "utf8"));
  if (
    typeof manifest === "object" &&
    manifest !== null &&
    "version" in manifest &&
    typeof manifest.version === "string"
  )
    return manifest.version;
  throw new Error("package.json has no version string");
}
