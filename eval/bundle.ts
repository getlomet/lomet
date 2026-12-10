// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The sha256 of the built harness (dist/eval/), pinned in the lock so a run
// uses the exact code that was locked. The bundle holds
// the eval code and every src module it imports, so a change to either
// changes the hash. scripts/build-eval.mjs removes its earlier output before
// each build (and stops on any other file), so a stale file from an older
// build cannot change it.
//
// The hash covers file names and contents: sha256 over the lines
// "<posix relative path>\0<sha256 of the file>\n", sorted by path. It does not
// depend on the OS, the checkout location or file times.

import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { sha256Hex } from "./longmemeval/load.js";
import { err, ok, type Result } from "./result.js";

export type BundleError =
  | { readonly kind: "unreadable"; readonly cause: unknown }
  | { readonly kind: "empty" }
  | { readonly kind: "not-a-file"; readonly entry: string };

export function hashBundle(bundleDir: string): Result<string, BundleError> {
  const lines: string[] = [];
  try {
    const entries = readdirSync(bundleDir, { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      const relative = path
        .relative(bundleDir, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join("/");
      if (entry.isDirectory()) continue;
      // A symlink could point anywhere, so it is refused rather than followed.
      if (!entry.isFile()) return err({ kind: "not-a-file", entry: relative });
      const fileHash = sha256Hex(readFileSync(path.join(entry.parentPath, entry.name)));
      lines.push(`${relative}\0${fileHash}\n`);
    }
  } catch (cause) {
    return err({ kind: "unreadable", cause });
  }
  if (lines.length === 0) return err({ kind: "empty" });
  lines.sort();
  return ok(sha256Hex(lines.join("")));
}
