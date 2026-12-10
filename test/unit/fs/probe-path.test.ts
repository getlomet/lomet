// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { probePath } from "../../../src/fs/safe-fs.js";
import { makeBase, makeRepo, removeBase, trySymlink } from "../fixture-repo.js";

const base = makeBase("probe");
afterAll(() => {
  removeBase(base);
});

describe("probePath", () => {
  const repo = makeRepo(base, { "src/a.ts": "", "docs/guide.md": "" });

  it("reports a file", () => {
    expect(probePath(repo.repoFs, "src/a.ts")).toBe("file");
  });

  it("reports a directory", () => {
    expect(probePath(repo.repoFs, "docs")).toBe("directory");
  });

  it("reports a missing path, including one under a missing directory", () => {
    expect(probePath(repo.repoFs, "src/b.ts")).toBe("missing");
    expect(probePath(repo.repoFs, "nope/b.ts")).toBe("missing");
  });

  it("reports an invalid path as unreadable", () => {
    expect(probePath(repo.repoFs, "../x")).toBe("unreadable");
  });

  it("reports a symlink that leads outside the root", (context) => {
    const outside = path.join(base, "outside.md");
    fs.writeFileSync(outside, "");
    if (!trySymlink(outside, path.join(repo.root, "linked.md"))) return context.skip();
    expect(probePath(repo.repoFs, "linked.md")).toBe("outside-root");
  });

  it("reports a symlink to a directory inside the root as a directory", (context) => {
    if (!trySymlink("docs", path.join(repo.root, "docs-link"), "dir")) return context.skip();
    expect(probePath(repo.repoFs, "docs-link")).toBe("directory");
  });

  it("counts a dangling symlink as present, by lstat", (context) => {
    if (!trySymlink("gone.md", path.join(repo.root, "dangling.md"))) return context.skip();
    expect(probePath(repo.repoFs, "dangling.md")).toBe("file");
  });
});
