// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { hashBundle } from "../../../eval/bundle.js";
import { fakeBundle, tempDir } from "./fixture.js";

function hashOf(bundleDir: string): string {
  const hash = hashBundle(bundleDir);
  if (!hash.ok) throw new Error(`expected a hash, got ${hash.error.kind}`);
  return hash.value;
}

describe("harness bundle hash", () => {
  it("is a sha256 hex digest", () => {
    expect(hashOf(fakeBundle())).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is the same for the same files wherever they are and in whatever order they were written", () => {
    const first = fakeBundle({ "lock.js": "a", "run.js": "b", "chunks/x.js": "c" });
    const second = fakeBundle({ "chunks/x.js": "c", "run.js": "b", "lock.js": "a" });
    expect(hashOf(first)).toBe(hashOf(second));
  });

  it("changes when one byte of a file changes", () => {
    expect(hashOf(fakeBundle({ "run.js": "a" }))).not.toBe(hashOf(fakeBundle({ "run.js": "b" })));
  });

  it("changes when a file is added", () => {
    expect(hashOf(fakeBundle({ "run.js": "a" }))).not.toBe(
      hashOf(fakeBundle({ "run.js": "a", "extra.js": "" })),
    );
  });

  it("changes when a file is renamed", () => {
    expect(hashOf(fakeBundle({ "run.js": "a" }))).not.toBe(hashOf(fakeBundle({ "run2.js": "a" })));
  });

  it("refuses a bundle directory that does not exist", () => {
    const hash = hashBundle(path.join(tempDir("bundle"), "absent"));
    expect(hash.ok ? null : hash.error.kind).toBe("unreadable");
  });

  it("refuses a bundle directory with no files", () => {
    const bundleDir = tempDir("bundle");
    fs.mkdirSync(path.join(bundleDir, "empty-subdir"));
    const hash = hashBundle(bundleDir);
    expect(hash.ok ? null : hash.error.kind).toBe("empty");
  });

  it.skipIf(process.platform === "win32")("refuses a symlink instead of following it", () => {
    const bundleDir = fakeBundle();
    fs.symlinkSync(path.join(bundleDir, "run.js"), path.join(bundleDir, "link.js"));
    const hash = hashBundle(bundleDir);
    expect(hash.ok ? null : hash.error).toEqual({ kind: "not-a-file", entry: "link.js" });
  });
});
