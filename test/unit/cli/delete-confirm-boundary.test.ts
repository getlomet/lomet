// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// A permanent delete is confirmed only by a person typing the code in a
// terminal (memory-design section 8, 8.6 rework), so confirmDelete must never
// be reachable over MCP or from a hook. This walks the value imports of src/
// (type imports are erased) and checks that no MCP or hook module can load
// the purge code or the CLI runner that calls it. src/mcp and src/hooks are
// not on this branch yet, so the last test guards the code that lands there.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve("src");
const PURGE = "memory/purge.ts";
const RUNNER = "cli/memory-commands.ts";
/** Trees whose code an AI can drive. */
const AI_FACING = ["mcp/", "hooks/"];

function sourceFiles(): readonly string[] {
  return fs
    .readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts"))
    .map((name) => name.split(path.sep).join("/"));
}

const VALUE_IMPORT = /^(?:import|export)\s+(?!type\s)[^;]*?\sfrom\s+"(\.{1,2}\/[^"]+)";/gmu;
const SIDE_EFFECT_IMPORT = /^import\s+"(\.{1,2}\/[^"]+)";/gmu;
const DYNAMIC_IMPORT = /\bimport\(\s*"(\.{1,2}\/[^"]+)"\s*\)/gu;

/** Relative value imports of one module, as paths under src/. */
function valueImports(file: string): readonly string[] {
  const text = fs.readFileSync(path.join(SRC, file), "utf8");
  const specifiers = [VALUE_IMPORT, SIDE_EFFECT_IMPORT, DYNAMIC_IMPORT].flatMap((pattern) =>
    [...text.matchAll(pattern)].map((found) => found[1] ?? ""),
  );
  return specifiers.map((specifier) =>
    path.posix.normalize(
      path.posix.join(path.posix.dirname(file), specifier.replace(/\.js$/u, ".ts")),
    ),
  );
}

/** Every module `entry` loads at run time, itself included. */
function reachable(entry: string): ReadonlySet<string> {
  const seen = new Set<string>();
  const queue = [entry];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    if (seen.has(next)) continue;
    seen.add(next);
    queue.push(...valueImports(next));
  }
  return seen;
}

describe("the delete confirm boundary", () => {
  it("finds the path from the CLI to the purge code, so the walk is not empty", () => {
    const loaded = reachable("cli/app.ts");
    expect(loaded.has(RUNNER)).toBe(true);
    expect(loaded.has(PURGE)).toBe(true);
  });

  it("calls confirmDelete only from the CLI runner", () => {
    const callers = sourceFiles().filter(
      (file) =>
        file !== PURGE && fs.readFileSync(path.join(SRC, file), "utf8").includes("confirmDelete"),
    );
    expect(callers).toEqual([RUNNER]);
  });

  it("never loads the purge code or the CLI runner from MCP or hook modules", () => {
    const aiFacing = sourceFiles().filter((file) =>
      AI_FACING.some((tree) => file.startsWith(tree)),
    );
    const leaks = aiFacing.filter((file) => {
      const loaded = reachable(file);
      return loaded.has(PURGE) || loaded.has(RUNNER);
    });
    expect(leaks).toEqual([]);
  });
});
