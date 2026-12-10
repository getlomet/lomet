// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The node path that `lomet install` prints and writes. process.execPath has
// every link resolved: on a Homebrew Mac it is
// /opt/homebrew/Cellar/node/<version>/bin/node, which `brew upgrade` and
// `brew cleanup` remove. The `node` on PATH, /opt/homebrew/bin/node, is a
// link to that same file that Homebrew moves to each new version, so it is
// the path to print. A keg-only formula such as node@22 has no link in
// /opt/homebrew/bin; its stable path is /opt/homebrew/opt/node@22/bin/node.
// This module touches no disk: cli/main injects the probe.

import * as path from "node:path";
import type { Result } from "../core/result.js";
import { isAbsoluteOn } from "../fs/data-dir.js";
import type { LometInvocation } from "./claude-code.js";

/** Resolves links on the real disk. */
export interface PathProbe {
  readonly realpath: (osPath: string) => Result<string, unknown>;
}

export interface StablePathInputs {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
  readonly probe: PathProbe;
}

function samePath(left: string, right: string, platform: string): boolean {
  return platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/**
 * The path with every link resolved, or undefined when it does not resolve.
 * Any failure (missing, a loop, no permission) only means "not this node",
 * and the install then prints the running node's own path, so the cause is
 * not needed here.
 */
function resolvedPath(inputs: StablePathInputs, osPath: string): string | undefined {
  const resolved = inputs.probe.realpath(osPath);
  return resolved.kind === "ok" ? resolved.value : undefined;
}

/**
 * The absolute PATH folders that are real folders, in PATH order. A folder
 * that is itself a link is left out: it only names a folder by another name
 * (/bin to /usr/bin), or it is fnm's per-shell folder, which goes away when
 * the session ends. The link worth printing is a link to the file, in a
 * folder of its own.
 */
function realPathFolders(inputs: StablePathInputs): readonly string[] {
  const paths = inputs.platform === "win32" ? path.win32 : path.posix;
  const folders: string[] = [];
  for (const entry of (inputs.env.PATH ?? "").split(paths.delimiter)) {
    if (!isAbsoluteOn(inputs.platform, entry)) continue;
    const folder = paths.resolve(entry);
    const real = resolvedPath(inputs, folder);
    if (real !== undefined && samePath(real, folder, inputs.platform)) folders.push(folder);
  }
  return folders;
}

/**
 * For `<prefix>/Cellar/<formula>/<version>/bin/node`, Homebrew's link that
 * follows upgrades: `<prefix>/opt/<formula>/bin/node`. Undefined for any
 * other path. Homebrew exists on macOS and Linux only.
 */
function homebrewOptNode(running: string, platform: string): string | undefined {
  if (platform === "win32") return undefined;
  const parts = running.split("/");
  const cellarAt = parts.length - 5;
  if (cellarAt < 1 || parts[cellarAt] !== "Cellar") return undefined;
  if (parts[cellarAt + 3] !== "bin" || parts[cellarAt + 4] !== "node") return undefined;
  const formula = parts[cellarAt + 1] ?? "";
  return [...parts.slice(0, cellarAt), "opt", formula, "bin", "node"].join("/");
}

/**
 * The first `node` on PATH (`node.exe` on Windows) that resolves to the same
 * file as `execPath`, then Homebrew's opt link to it, else `execPath`. A
 * path that resolves to another file, such as another version, is never
 * taken.
 */
export function stableNodePath(execPath: string, inputs: StablePathInputs): string {
  const running = resolvedPath(inputs, execPath);
  if (running === undefined) return execPath;
  // On POSIX execPath is already resolved. On Windows it is not: one that
  // differs from its real path is itself a link, such as nvm-windows'
  // C:\Program Files\nodejs\node.exe, and a PATH folder could only offer a
  // versioned path in its place.
  if (!samePath(running, execPath, inputs.platform)) return execPath;
  const paths = inputs.platform === "win32" ? path.win32 : path.posix;
  const name = inputs.platform === "win32" ? "node.exe" : "node";
  for (const folder of realPathFolders(inputs)) {
    const candidate = paths.join(folder, name);
    const resolved = resolvedPath(inputs, candidate);
    if (resolved === undefined || !samePath(resolved, running, inputs.platform)) continue;
    // Keep execPath as it was when only the letter case differs (Windows).
    return samePath(candidate, execPath, inputs.platform) ? execPath : candidate;
  }
  const optNode = homebrewOptNode(running, inputs.platform);
  if (optNode !== undefined && resolvedPath(inputs, optNode) === running) return optNode;
  return execPath;
}

/** The invocation with the stable node path. cli.js stays as Node resolved it. */
export function stableInvocation(
  invocation: LometInvocation,
  inputs: StablePathInputs,
): LometInvocation {
  return { ...invocation, nodePath: stableNodePath(invocation.nodePath, inputs) };
}
