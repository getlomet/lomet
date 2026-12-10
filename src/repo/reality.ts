// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Reads the repo's sources of truth once into a RepoReality snapshot
// (docs/architecture.md sections 3 and 7). Only directories on the path from an
// instruction file up to the root are read. Repo files are data: package.json
// goes through JSON.parse and a typed guard, never a module loader.

import { ancestorDirs, compareCodeUnits, joinRepoPath } from "../core/repo-path.js";
import type {
  DirectoryReality,
  GoModFacts,
  GoVersion,
  Lockfile,
  NodeVersionSpec,
  PackageJsonFacts,
  PackageManager,
  PackageManagerField,
  RepoReality,
  ScriptsField,
  SourceFile,
  SourceProblem,
} from "../core/types.js";
import { DEFAULT_MAX_BYTES, type RepoFs } from "../fs/safe-fs.js";
import { parseMakefile } from "./makefile.js";
import { parseNodeVersionSpec } from "./node-version-spec.js";

const LOCKFILES: readonly { readonly name: string; readonly manager: PackageManager }[] = [
  { name: "package-lock.json", manager: "npm" },
  { name: "npm-shrinkwrap.json", manager: "npm" },
  { name: "pnpm-lock.yaml", manager: "pnpm" },
  { name: "yarn.lock", manager: "yarn" },
  { name: "bun.lock", manager: "bun" },
  { name: "bun.lockb", manager: "bun" },
];

// GNU make's own lookup order.
const MAKEFILE_NAMES = ["GNUmakefile", "makefile", "Makefile"];

type Parsed<Value> =
  | { readonly kind: "ok"; readonly value: Value }
  | { readonly kind: "invalid"; readonly problem: SourceProblem; readonly detail: string };

export function readReality(repoFs: RepoFs, instructionFileDirs: readonly string[]): RepoReality {
  const dirs = new Set<string>(["."]);
  for (const dir of instructionFileDirs)
    for (const ancestor of ancestorDirs(dir)) dirs.add(ancestor);
  const directories = [...dirs].sort(compareCodeUnits).map((dir) => readDirectory(repoFs, dir));
  return { directories };
}

// A .gitignore is a list of patterns; anything larger than this is not one
// worth reading line by line for every path claim.
export const GITIGNORE_MAX_BYTES = 256 * 1024;

function readDirectory(repoFs: RepoFs, dir: string): DirectoryReality {
  const listing = repoFs.listDir(dir);
  const names = new Set(
    listing.kind === "ok"
      ? listing.entries.filter((entry) => entry.kind !== "directory").map((entry) => entry.name)
      : [],
  );
  const read = <Value>(
    name: string,
    parse: (text: string) => Parsed<Value>,
    maxBytes?: number,
  ): SourceFile<Value> =>
    readSource(repoFs, joinRepoPath(dir, name), names.has(name), parse, maxBytes);

  const lockfiles: Lockfile[] = LOCKFILES.filter((lockfile) => names.has(lockfile.name)).map(
    (lockfile) => ({ path: joinRepoPath(dir, lockfile.name), manager: lockfile.manager }),
  );
  const makefileName = MAKEFILE_NAMES.find((name) => names.has(name));
  return {
    dir,
    packageJson: read("package.json", parsePackageJson),
    nvmrc: read(".nvmrc", parseNodeVersionFile),
    nodeVersionFile: read(".node-version", parseNodeVersionFile),
    lockfiles,
    goMod: read("go.mod", parseGoMod),
    makefile:
      makefileName === undefined
        ? { kind: "absent" }
        : read(makefileName, (text) => ({ kind: "ok", value: parseMakefile(text) })),
    gitignore: read(".gitignore", parseGitignore, GITIGNORE_MAX_BYTES),
  };
}

function readSource<Value>(
  repoFs: RepoFs,
  sourcePath: string,
  listed: boolean,
  parse: (text: string) => Parsed<Value>,
  maxBytes: number = DEFAULT_MAX_BYTES,
): SourceFile<Value> {
  if (!listed) return { kind: "absent" };
  const read = repoFs.readText(sourcePath, maxBytes);
  const invalid = (problem: SourceProblem, detail: string): SourceFile<Value> => ({
    kind: "invalid",
    path: sourcePath,
    problem,
    detail,
  });
  switch (read.kind) {
    case "ok": {
      const parsed = parse(read.text);
      return parsed.kind === "ok"
        ? { kind: "ok", path: sourcePath, value: parsed.value }
        : invalid(parsed.problem, parsed.detail);
    }
    case "missing":
      // A dangling symlink is listed but has nothing behind it.
      return { kind: "absent" };
    case "too-large":
      return invalid("too-large", `larger than ${String(read.maxBytes)} bytes`);
    case "not-a-file":
      return invalid("not-a-file", "not a regular file");
    case "outside-root":
      return invalid("outside-root", "resolves outside the root");
    case "unreadable":
      return invalid("unreadable", read.code);
    case "invalid-path":
      return invalid("unreadable", read.reason);
  }
}

// ---------------------------------------------------------------- package.json

type JsonObject = Readonly<Record<string, unknown>>;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ownField(object: JsonObject, key: string): unknown {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

function parseJson(text: string): Parsed<unknown> {
  try {
    return { kind: "ok", value: JSON.parse(text) };
  } catch (error) {
    // JSON.parse on a string only throws SyntaxError; anything else is a bug.
    if (error instanceof SyntaxError)
      return { kind: "invalid", problem: "invalid-json", detail: error.message };
    throw error;
  }
}

/** Parses package.json text; malformed JSON is an outcome, not an exception. */
export function parsePackageJson(text: string): Parsed<PackageJsonFacts> {
  const parsed = parseJson(text);
  if (parsed.kind === "invalid") return parsed;
  const manifest = parsed.value;
  if (!isJsonObject(manifest)) {
    return {
      kind: "invalid",
      problem: "not-an-object",
      detail: "top-level value is not an object",
    };
  }
  return {
    kind: "ok",
    value: {
      name: packageName(ownField(manifest, "name")),
      dependencyNames: dependencyNames(manifest),
      scripts: scriptsField(ownField(manifest, "scripts")),
      engineNode: nodeField(ownField(manifest, "engines")),
      voltaNode: nodeField(ownField(manifest, "volta")),
      packageManager: packageManagerField(ownField(manifest, "packageManager")),
      hasWorkspaces: workspacesPresent(ownField(manifest, "workspaces")),
    },
  };
}

function scriptsField(value: unknown): ScriptsField {
  if (value === undefined) return { kind: "absent" };
  if (!isJsonObject(value)) return { kind: "invalid" };
  const names = Object.keys(value)
    .filter((name) => typeof value[name] === "string")
    .sort(compareCodeUnits);
  return { kind: "ok", names };
}

// `engines.node` and `volta.node` share a shape: an object with a `node` string.
function nodeField(container: unknown): NodeVersionSpec | undefined {
  if (!isJsonObject(container)) return undefined;
  const value = ownField(container, "node");
  if (value === undefined) return undefined;
  if (typeof value !== "string") return { kind: "unsupported", raw: "" };
  return parseNodeVersionSpec(value);
}

const MANAGER_NAMES: readonly PackageManager[] = ["npm", "pnpm", "yarn", "bun"];

function leadingNumber(text: string): number | undefined {
  let end = 0;
  while (
    end < text.length &&
    end < 6 &&
    text.charCodeAt(end) >= 0x30 &&
    text.charCodeAt(end) <= 0x39
  )
    end++;
  return end === 0 ? undefined : Number(text.slice(0, end));
}

/** `"pnpm@9.1.0+sha512..."` to `{ manager: "pnpm", major: 9 }`. */
export function packageManagerField(value: unknown): PackageManagerField | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") return { kind: "unsupported", raw: "" };
  const at = value.indexOf("@");
  const name = at === -1 ? value : value.slice(0, at);
  const manager = MANAGER_NAMES.find((candidate) => candidate === name);
  if (manager === undefined) return { kind: "unsupported", raw: value };
  return { kind: "ok", manager, major: at === -1 ? undefined : leadingNumber(value.slice(at + 1)) };
}

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

function dependencyNames(manifest: Readonly<Record<string, unknown>>): string[] {
  const names = new Set<string>();
  for (const field of DEPENDENCY_FIELDS) {
    const value = ownField(manifest, field);
    if (!isJsonObject(value)) continue;
    for (const name of Object.keys(value)) names.add(name);
  }
  return [...names].sort(compareCodeUnits);
}

function packageName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  return name === "" ? undefined : name;
}

function workspacesPresent(value: unknown): boolean {
  return Array.isArray(value) || isJsonObject(value);
}

// ---------------------------------------------------------------- version files

/** `.nvmrc` and `.node-version`: the first line that is not blank or a comment. */
export function parseNodeVersionFile(text: string): Parsed<NodeVersionSpec> {
  for (const line of text.split("\n")) {
    const hash = line.indexOf("#");
    const content = (hash === -1 ? line : line.slice(0, hash)).trim();
    if (content !== "") return { kind: "ok", value: parseNodeVersionSpec(content) };
  }
  return { kind: "invalid", problem: "empty", detail: "no version in file" };
}

// ---------------------------------------------------------------- go.mod

function isDigits(text: string): boolean {
  if (text === "") return false;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x30 || code > 0x39) return false;
  }
  return true;
}

/** `1.26`, `1.26.1` or `1.26rc1` to `{ version: "1.26", full }`. */
function goVersion(text: string): GoVersion | undefined {
  const [major, minorWithSuffix, patch] = text.split(".");
  if (major === undefined || minorWithSuffix === undefined || !isDigits(major)) return undefined;
  let minorEnd = 0;
  while (minorEnd < minorWithSuffix.length && isDigits(minorWithSuffix.charAt(minorEnd)))
    minorEnd++;
  if (minorEnd === 0) return undefined;
  if (patch !== undefined && !isDigits(patch)) return undefined;
  return { version: `${major}.${minorWithSuffix.slice(0, minorEnd)}`, full: text };
}

export function parseGoMod(text: string): Parsed<GoModFacts> {
  let go: GoVersion | undefined;
  let toolchain: GoVersion | undefined;
  for (const rawLine of text.split("\n")) {
    const comment = rawLine.indexOf("//");
    const words = (comment === -1 ? rawLine : rawLine.slice(0, comment)).trim().split(/[ \t]+/);
    if (words.length !== 2) continue;
    const [directive, value = ""] = words;
    if (directive === "go") go ??= goVersion(value);
    else if (directive === "toolchain" && value.startsWith("go"))
      toolchain ??= goVersion(value.slice(2));
  }
  return { kind: "ok", value: { go, toolchain } };
}

// ---------------------------------------------------------------- .gitignore

export function parseGitignore(text: string): Parsed<readonly string[]> {
  const lines = text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line !== "" && !line.startsWith("#"));
  return { kind: "ok", value: lines };
}
