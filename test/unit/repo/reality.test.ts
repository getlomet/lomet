// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { DirectoryReality, RepoReality } from "../../../src/core/types.js";
import {
  GITIGNORE_MAX_BYTES,
  packageManagerField,
  parseGoMod,
  parseNodeVersionFile,
  parsePackageJson,
  readReality,
} from "../../../src/repo/reality.js";
import { makeBase, makeRepo, removeBase, trySymlink } from "../fixture-repo.js";

const base = makeBase("reality");
afterAll(() => {
  removeBase(base);
});

function read(
  files: Readonly<Record<string, string>>,
  dirs: readonly string[] = ["."],
): RepoReality {
  return readReality(makeRepo(base, files).repoFs, dirs);
}

function dirOf(reality: RepoReality, dir: string): DirectoryReality {
  const found = reality.directories.find((entry) => entry.dir === dir);
  if (found === undefined) throw new Error(`no directory ${dir}`);
  return found;
}

describe("parsePackageJson", () => {
  it("reads scripts, engines, volta, packageManager and workspaces", () => {
    const manifest = JSON.stringify({
      scripts: { build: "tsc", test: "vitest", broken: 3 },
      engines: { node: ">=20" },
      volta: { node: "20.11.0" },
      packageManager: "pnpm@9.1.0+sha512.abc",
      workspaces: ["packages/*"],
    });
    expect(parsePackageJson(manifest)).toEqual({
      kind: "ok",
      value: {
        name: undefined,
        dependencyNames: [],
        scripts: { kind: "ok", names: ["build", "test"] },
        engineNode: { kind: "range", minMajor: 20, maxMajor: "unbounded" },
        voltaNode: { kind: "range", minMajor: 20, maxMajor: 20 },
        packageManager: { kind: "ok", manager: "pnpm", major: 9 },
        hasWorkspaces: true,
      },
    });
  });

  it("reads dependency names from every dependency field, sorted and unique", () => {
    const manifest = JSON.stringify({
      dependencies: { zod: "1" },
      devDependencies: { nx: "^22", zod: "1" },
      optionalDependencies: { fsevents: "2" },
      peerDependencies: { react: "19" },
      scripts: { nx: "nx" },
    });
    expect(parsePackageJson(manifest)).toMatchObject({
      kind: "ok",
      value: { dependencyNames: ["fsevents", "nx", "react", "zod"] },
    });
    expect(parsePackageJson('{ "dependencies": [] }')).toMatchObject({
      value: { dependencyNames: [] },
    });
  });

  it("reads the package name", () => {
    expect(parsePackageJson('{ "name": "@n8n/cli" }')).toMatchObject({
      kind: "ok",
      value: { name: "@n8n/cli" },
    });
  });

  it("reports absent fields as absent", () => {
    expect(parsePackageJson("{}")).toEqual({
      kind: "ok",
      value: {
        name: undefined,
        dependencyNames: [],
        scripts: { kind: "absent" },
        engineNode: undefined,
        voltaNode: undefined,
        packageManager: undefined,
        hasWorkspaces: false,
      },
    });
  });

  it("returns malformed JSON as a typed outcome, not a crash", () => {
    expect(parsePackageJson('{ "scripts": ')).toMatchObject({
      kind: "invalid",
      problem: "invalid-json",
    });
  });

  it("rejects a top level that is not an object", () => {
    expect(parsePackageJson("[1, 2]")).toMatchObject({ kind: "invalid", problem: "not-an-object" });
  });

  it("marks fields with the wrong shape instead of guessing", () => {
    const manifest = JSON.stringify({
      scripts: ["build"],
      engines: { node: 20 },
      packageManager: 7,
      workspaces: "packages/*",
    });
    expect(parsePackageJson(manifest)).toMatchObject({
      kind: "ok",
      value: {
        scripts: { kind: "invalid" },
        engineNode: { kind: "unsupported" },
        packageManager: { kind: "unsupported" },
        hasWorkspaces: false,
      },
    });
  });

  it("does not read inherited properties such as __proto__", () => {
    expect(parsePackageJson('{"__proto__": {"scripts": {"x": "y"}}}')).toMatchObject({
      value: { scripts: { kind: "absent" } },
    });
  });
});

describe("packageManagerField", () => {
  it("reads a manager without a version", () => {
    expect(packageManagerField("yarn")).toEqual({ kind: "ok", manager: "yarn", major: undefined });
  });

  it("returns unsupported for an unknown manager", () => {
    expect(packageManagerField("cnpm@1.0.0")).toEqual({ kind: "unsupported", raw: "cnpm@1.0.0" });
  });

  it("leaves the major unknown when the version does not start with a number", () => {
    expect(packageManagerField("npm@latest")).toEqual({
      kind: "ok",
      manager: "npm",
      major: undefined,
    });
  });
});

describe("parseNodeVersionFile", () => {
  it("reads the first version line and skips comments", () => {
    expect(parseNodeVersionFile("# pinned\n\nv22.3.0\n")).toEqual({
      kind: "ok",
      value: { kind: "range", minMajor: 22, maxMajor: 22 },
    });
  });

  it("reads an alias", () => {
    expect(parseNodeVersionFile("lts/*\n")).toEqual({
      kind: "ok",
      value: { kind: "alias", alias: "lts/*" },
    });
  });

  it("reports an empty file", () => {
    expect(parseNodeVersionFile("\n# nothing\n")).toMatchObject({
      kind: "invalid",
      problem: "empty",
    });
  });
});

describe("parseGoMod", () => {
  it("reads the go and toolchain directives", () => {
    const goMod = "module corp.test/app // main module\n\ngo 1.26.0\n\ntoolchain go1.26.2\n";
    expect(parseGoMod(goMod)).toEqual({
      kind: "ok",
      value: {
        go: { version: "1.26", full: "1.26.0" },
        toolchain: { version: "1.26", full: "1.26.2" },
      },
    });
  });

  it("reads a pre-release go directive by major.minor", () => {
    expect(parseGoMod("go 1.27rc1\n")).toMatchObject({ value: { go: { version: "1.27" } } });
  });

  it("leaves malformed or missing directives undefined", () => {
    for (const text of [
      "module x\n",
      "go banana\n",
      "go 1\n",
      "go 1.x\n",
      "go 1.2.x\n",
      "toolchain local\n",
    ]) {
      expect(parseGoMod(text), text).toEqual({
        kind: "ok",
        value: { go: undefined, toolchain: undefined },
      });
    }
  });
});

describe("readReality", () => {
  it("reads every source in the root", () => {
    const reality = read({
      "package.json": JSON.stringify({ scripts: { lint: "eslint ." } }),
      ".nvmrc": "20\n",
      ".node-version": "lts/iron\n",
      "pnpm-lock.yaml": "",
      "go.mod": "go 1.26\n",
      Makefile: "verify:\n\ttrue\n",
      ".gitignore": "# comment\n\ndist/\n*.log  \n",
    });
    const root = dirOf(reality, ".");
    expect(root.packageJson).toMatchObject({ kind: "ok", path: "package.json" });
    expect(root.nvmrc).toMatchObject({ kind: "ok", path: ".nvmrc", value: { minMajor: 20 } });
    expect(root.nodeVersionFile).toMatchObject({ value: { kind: "alias" } });
    expect(root.lockfiles).toEqual([{ path: "pnpm-lock.yaml", manager: "pnpm" }]);
    expect(root.goMod).toMatchObject({ value: { go: { version: "1.26" } } });
    expect(root.makefile).toMatchObject({ path: "Makefile", value: { targets: ["verify"] } });
    expect(root.gitignore).toEqual({
      kind: "ok",
      path: ".gitignore",
      value: ["dist/", "*.log"],
    });
  });

  it("reads the .gitignore of every directory on the path up to the root", () => {
    const reality = read(
      {
        ".gitignore": "*.log\n",
        "apps/docs/.gitignore": "/.search-store/\n",
        "apps/web/.gitignore": "never-read/\n",
      },
      ["apps/docs"],
    );
    expect(dirOf(reality, "apps/docs").gitignore).toEqual({
      kind: "ok",
      path: "apps/docs/.gitignore",
      value: ["/.search-store/"],
    });
    expect(dirOf(reality, "apps").gitignore).toEqual({ kind: "absent" });
    expect(reality.directories.map((entry) => entry.dir)).not.toContain("apps/web");
  });

  it("reports a .gitignore over its size cap as invalid", () => {
    const reality = read({ ".gitignore": "x\n".repeat(GITIGNORE_MAX_BYTES / 2 + 1) });
    expect(dirOf(reality, ".").gitignore).toMatchObject({ kind: "invalid", problem: "too-large" });
  });

  it("reads only directories on the path from each instruction file up to the root", () => {
    const reality = read(
      {
        "package.json": "{}",
        "packages/web/package.json": "{}",
        "packages/api/package.json": "{}",
      },
      ["packages/web"],
    );
    expect(reality.directories.map((entry) => entry.dir)).toEqual([
      ".",
      "packages",
      "packages/web",
    ]);
    expect(dirOf(reality, "packages").packageJson).toEqual({ kind: "absent" });
    expect(dirOf(reality, "packages/web").packageJson.kind).toBe("ok");
  });

  it("reports every source as absent in an empty repo", () => {
    const reality = read({});
    expect(reality.directories).toEqual([
      {
        dir: ".",
        packageJson: { kind: "absent" },
        nvmrc: { kind: "absent" },
        nodeVersionFile: { kind: "absent" },
        lockfiles: [],
        goMod: { kind: "absent" },
        makefile: { kind: "absent" },
        gitignore: { kind: "absent" },
      },
    ]);
  });

  it("returns a malformed package.json as an invalid source with the cause", () => {
    const reality = read({ "package.json": "{ nope" });
    expect(dirOf(reality, ".").packageJson).toMatchObject({
      kind: "invalid",
      path: "package.json",
      problem: "invalid-json",
    });
  });

  it("lists every lockfile, so the check can see when they disagree", () => {
    const reality = read({ "package-lock.json": "{}", "yarn.lock": "", "bun.lockb": "" });
    expect(dirOf(reality, ".").lockfiles.map((lockfile) => lockfile.manager)).toEqual([
      "npm",
      "yarn",
      "bun",
    ]);
  });

  it("prefers GNUmakefile, then makefile, then Makefile", () => {
    const reality = read({ GNUmakefile: "a:\n", Makefile: "b:\n" });
    expect(dirOf(reality, ".").makefile).toMatchObject({
      path: "GNUmakefile",
      value: { targets: ["a"] },
    });
  });

  it("reports a source that is too large", () => {
    const reality = read({ "go.mod": `go 1.26\n${"/".repeat(1024 * 1024)}` });
    expect(dirOf(reality, ".").goMod).toMatchObject({ kind: "invalid", problem: "too-large" });
  });

  it("treats a dangling symlink as absent and a link outside the root as invalid", (context) => {
    const repo = makeRepo(base, {});
    const outside = path.join(base, "outside.nvmrc");
    fs.writeFileSync(outside, "20\n");
    if (
      !trySymlink("missing.json", path.join(repo.root, "package.json")) ||
      !trySymlink(outside, path.join(repo.root, ".nvmrc"))
    ) {
      return context.skip();
    }
    const reality = readReality(repo.repoFs, ["."]);
    expect(dirOf(reality, ".").packageJson).toEqual({ kind: "absent" });
    expect(dirOf(reality, ".").nvmrc).toMatchObject({ kind: "invalid", problem: "outside-root" });
  });
});
