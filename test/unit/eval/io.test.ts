// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  errorCode,
  isAllowedResultPath,
  readTextFile,
  writeTextFileAtomic,
} from "../../../eval/io.js";
import { listFiles, tempDir } from "./fixture.js";

describe("eval io", () => {
  it("allows results outside the repo", () => {
    const repoRoot = tempDir("repo");
    expect(isAllowedResultPath(path.join(tempDir("out"), "r.json"), repoRoot)).toBe(true);
    expect(isAllowedResultPath(path.join(repoRoot, "..", "r.json"), repoRoot)).toBe(true);
  });

  it("allows results under eval/data but not eval/data itself", () => {
    const repoRoot = tempDir("repo");
    expect(isAllowedResultPath("eval/data/r.json", repoRoot)).toBe(true);
    expect(isAllowedResultPath("eval/data", repoRoot)).toBe(false);
  });

  it("refuses results anywhere else in the repo", () => {
    const repoRoot = tempDir("repo");
    for (const target of ["r.json", "eval/locks/r.json", "eval/data/../r.json", "..r.json"]) {
      expect(isAllowedResultPath(target, repoRoot)).toBe(false);
    }
  });

  it("refuses an outside path that is a symlink into the repo", () => {
    const repoRoot = tempDir("repo");
    const link = path.join(tempDir("out"), "into-repo");
    fs.symlinkSync(repoRoot, link);
    expect(isAllowedResultPath(path.join(link, "r.json"), repoRoot)).toBe(false);
  });

  it("never replaces an existing file in exclusive mode", () => {
    const directory = tempDir("io");
    const target = path.join(directory, "gate1.lock.json");
    fs.writeFileSync(target, "first");
    const result = writeTextFileAtomic(target, "second", { exclusive: true });
    expect(!result.ok && result.error.kind).toBe("exists");
    expect(fs.readFileSync(target, "utf8")).toBe("first");
    expect(listFiles(directory)).toEqual(["gate1.lock.json"]);
  });

  it("writes a new file in exclusive mode", () => {
    const target = path.join(tempDir("io"), "gate1.lock.json");
    expect(writeTextFileAtomic(target, "{}", { exclusive: true }).ok).toBe(true);
    expect(fs.readFileSync(target, "utf8")).toBe("{}");
  });

  it("gives the errno code of a failed fs call", () => {
    expect(errorCode(Object.assign(new Error("x"), { code: "EACCES" }))).toBe("EACCES");
    expect(errorCode(new Error("x"))).toBeNull();
  });

  it("writes a file and creates its directory", () => {
    const target = path.join(tempDir("io"), "nested", "file.json");
    expect(writeTextFileAtomic(target, "{}\n").ok).toBe(true);
    expect(fs.readFileSync(target, "utf8")).toBe("{}\n");
  });

  it("writes files atomically and leaves no temp file on failure", () => {
    const directory = tempDir("io");
    fs.mkdirSync(path.join(directory, "taken"));
    const result = writeTextFileAtomic(path.join(directory, "taken"), "x");
    expect(!result.ok && result.error.kind).toBe("io");
    expect(listFiles(directory)).toEqual([]);
  });

  it("tells a missing file from one it cannot read", () => {
    const directory = tempDir("io");
    const missing = readTextFile(path.join(directory, "absent"));
    expect(!missing.ok && missing.error.kind).toBe("missing");
    const unreadable = readTextFile(directory);
    expect(!unreadable.ok && unreadable.error.kind).toBe("io");
  });
});
