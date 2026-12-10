// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// In-memory builders for check tests: claims, RepoReality snapshots and a
// check context with a fake disk. All content is synthetic.

import type { CheckContext } from "../../../src/checks/check.js";
import { DEFAULT_CONFIG, type Config } from "../../../src/config/schema.js";
import type {
  DirectoryReality,
  ExpiryClaim,
  GoVersionClaim,
  InstructionFile,
  Lockfile,
  MakeTargetClaim,
  NodeVersionClaim,
  PackageManager,
  PackageManagerClaim,
  PathClaim,
  PathPresence,
  RepoReality,
  ScriptClaim,
  SourceFile,
  SourceProblem,
  ToolVersionClaim,
} from "../../../src/core/types.js";
import { parseMakefile } from "../../../src/repo/makefile.js";
import { parseGoMod, parseNodeVersionFile, parsePackageJson } from "../../../src/repo/reality.js";

// ---------------------------------------------------------------- reality

export interface DirFiles {
  /** An object is serialised; a string is used as raw file text. */
  readonly packageJson?: object | string;
  readonly nvmrc?: string;
  readonly nodeVersion?: string;
  readonly goMod?: string;
  readonly makefile?: string;
  readonly lockfiles?: readonly string[];
  /** Lines of this directory's .gitignore. */
  readonly gitignore?: readonly string[];
}

const LOCKFILE_MANAGERS: Readonly<Record<string, PackageManager>> = {
  "package-lock.json": "npm",
  "pnpm-lock.yaml": "pnpm",
  "yarn.lock": "yarn",
  "bun.lock": "bun",
};

function joinPath(dir: string, name: string): string {
  return dir === "." ? name : `${dir}/${name}`;
}

type Parsed<Value> =
  | { readonly kind: "ok"; readonly value: Value }
  | { readonly kind: "invalid"; readonly problem: SourceProblem };

function source<Value>(
  path: string,
  text: string | undefined,
  parse: (text: string) => Parsed<Value>,
): SourceFile<Value> {
  if (text === undefined) return { kind: "absent" };
  const parsed = parse(text);
  return parsed.kind === "ok"
    ? { kind: "ok", path, value: parsed.value }
    : { kind: "invalid", path, problem: parsed.problem, detail: "synthetic" };
}

/** A source file that exists but could not be read. */
export function unreadable<Value>(path: string): SourceFile<Value> {
  return { kind: "invalid", path, problem: "unreadable", detail: "EACCES" };
}

export function directory(dir: string, files: DirFiles = {}): DirectoryReality {
  const packageText =
    typeof files.packageJson === "object" ? JSON.stringify(files.packageJson) : files.packageJson;
  const lockfiles: Lockfile[] = (files.lockfiles ?? []).map((name) => {
    const manager = LOCKFILE_MANAGERS[name];
    if (manager === undefined) throw new Error(`unknown lockfile ${name}`);
    return { path: joinPath(dir, name), manager };
  });
  return {
    dir,
    packageJson: source(joinPath(dir, "package.json"), packageText, parsePackageJson),
    nvmrc: source(joinPath(dir, ".nvmrc"), files.nvmrc, parseNodeVersionFile),
    nodeVersionFile: source(
      joinPath(dir, ".node-version"),
      files.nodeVersion,
      parseNodeVersionFile,
    ),
    lockfiles,
    goMod: source(joinPath(dir, "go.mod"), files.goMod, parseGoMod),
    makefile: source(joinPath(dir, "Makefile"), files.makefile, (text) => ({
      kind: "ok",
      value: parseMakefile(text),
    })),
    gitignore:
      files.gitignore === undefined
        ? { kind: "absent" }
        : { kind: "ok", path: joinPath(dir, ".gitignore"), value: files.gitignore },
  };
}

export function reality(...directories: readonly DirectoryReality[]): RepoReality {
  const all = directories.some((entry) => entry.dir === ".")
    ? directories
    : [directory("."), ...directories];
  return { directories: all };
}

/** Sets the root .gitignore of a snapshot. */
export function withGitignore(base: RepoReality, lines: readonly string[]): RepoReality {
  return {
    directories: base.directories.map((entry) =>
      entry.dir === "."
        ? { ...entry, gitignore: { kind: "ok", path: ".gitignore", value: lines } }
        : entry,
    ),
  };
}

// ---------------------------------------------------------------- claims

export interface At {
  readonly file?: string;
  readonly line?: number;
}

function base(at: At = {}): {
  location: { file: string; line: number };
  text: string;
  scopeDir: string;
} {
  const file = at.file ?? "AGENTS.md";
  const slash = file.lastIndexOf("/");
  return {
    location: { file, line: at.line ?? 1 },
    text: "synthetic claim",
    scopeDir: slash === -1 ? "." : file.slice(0, slash),
  };
}

export function nodeClaim(
  major: number,
  comparator: "exact" | "min" = "exact",
  at?: At,
): NodeVersionClaim {
  return { kind: "node-version", ...base(at), major, comparator };
}

export function goClaim(version: string, at?: At): GoVersionClaim {
  return { kind: "go-version", ...base(at), version };
}

export function toolClaim(tool: string, major: number, at?: At): ToolVersionClaim {
  return { kind: "tool-version", ...base(at), tool, major };
}

export function managerClaim(manager: PackageManager, at?: At): PackageManagerClaim {
  return { kind: "package-manager", ...base(at), manager };
}

export function scriptClaim(scriptName: string, at?: At, workspaceScoped = false): ScriptClaim {
  return { kind: "script", ...base(at), manager: "npm", scriptName, workspaceScoped };
}

export function makeClaim(target: string, at?: At): MakeTargetClaim {
  return { kind: "make-target", ...base(at), target };
}

export function pathClaim(
  path: string,
  at?: At,
  options: {
    readonly via?: "code" | "link";
    readonly trailingSlash?: boolean;
    readonly optionalContext?: boolean;
    readonly extraScopeDirs?: readonly string[];
    readonly branchContext?: boolean;
    readonly negatedMention?: boolean;
    readonly packageHints?: readonly string[];
    readonly generatedFrom?: readonly string[];
  } = {},
): PathClaim {
  return {
    kind: "path",
    ...base(at),
    path,
    via: options.via ?? "code",
    trailingSlash: options.trailingSlash ?? false,
    optionalContext: options.optionalContext ?? false,
    extraScopeDirs: options.extraScopeDirs ?? [],
    branchContext: options.branchContext ?? false,
    negatedMention: options.negatedMention ?? false,
    packageHints: options.packageHints ?? [],
    generatedFrom: options.generatedFrom ?? [],
  };
}

export function expiresClaim(date: string, at?: At): ExpiryClaim {
  return { kind: "expiry", ...base(at), form: "expires", date };
}

export function verifiedClaim(
  verified: string,
  ttlDays: number | "default" = "default",
  at?: At,
): ExpiryClaim {
  return { kind: "expiry", ...base(at), form: "verified", verified, ttlDays };
}

// ---------------------------------------------------------------- context

export const TODAY = "2026-11-20";

export function context(
  options: {
    readonly paths?: Readonly<Record<string, PathPresence>>;
    readonly config?: Config;
    readonly today?: string;
    readonly instructionFiles?: readonly InstructionFile[];
  } = {},
): CheckContext {
  const paths = options.paths ?? {};
  return {
    today: options.today ?? TODAY,
    config: options.config ?? DEFAULT_CONFIG,
    instructionFiles: options.instructionFiles ?? [],
    pathExists: (relPath) => paths[relPath] ?? "missing",
    listChildDirs: (relDir) =>
      Object.entries(paths)
        .filter(([path, presence]) => {
          if (presence !== "directory") return false;
          const slash = path.lastIndexOf("/");
          return (slash === -1 ? "." : path.slice(0, slash)) === relDir;
        })
        .map(([path]) => path.slice(path.lastIndexOf("/") + 1))
        .sort(),
    listChildren: (relDir) =>
      Object.entries(paths)
        .flatMap(([path, presence]) => {
          if (presence !== "file" && presence !== "directory") return [];
          const slash = path.lastIndexOf("/");
          if ((slash === -1 ? "." : path.slice(0, slash)) !== relDir) return [];
          return [{ name: path.slice(path.lastIndexOf("/") + 1), kind: presence }];
        })
        .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)),
  };
}
