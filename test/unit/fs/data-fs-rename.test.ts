// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The atomic writer's rename on Windows, where a rename over a file another
// process has open fails for a moment with EPERM, EACCES or EBUSY. The
// failures are injected, so this runs the same on every OS.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { replaceFileAtomically } from "../../../src/fs/data-fs.js";

const failures = { left: 0, code: "EPERM" };

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    renameSync: (from: fs.PathLike, to: fs.PathLike): void => {
      if (failures.left > 0) {
        failures.left--;
        throw Object.assign(new Error(`${failures.code}: rename`), { code: failures.code });
      }
      actual.renameSync(from, to);
    },
  };
});

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-rename-")));

afterEach(() => {
  failures.left = 0;
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

function target(name: string): string {
  const file = path.join(base, name);
  fs.writeFileSync(file, "old\n");
  return file;
}

describe("replaceFileAtomically on Windows", () => {
  it.each(["EPERM", "EACCES", "EBUSY"])("tries the rename again after %s", (code) => {
    const file = target(`busy-${code}.txt`);
    Object.assign(failures, { left: 2, code });

    expect(replaceFileAtomically(file, "new\n", "win32", 0o600)).toEqual({
      kind: "ok",
      value: undefined,
    });
    expect(fs.readFileSync(file, "utf8")).toBe("new\n");
  });

  it("gives up after its last wait and removes the temp file", () => {
    const file = target("always-busy.txt");
    Object.assign(failures, { left: 100, code: "EPERM" });

    expect(replaceFileAtomically(file, "new\n", "win32", 0o600)).toEqual({
      kind: "error",
      error: { kind: "io-failed", operation: "rename", code: "EPERM", path: file },
    });
    expect(failures.left).toBe(100 - 9);
    expect(fs.readFileSync(file, "utf8")).toBe("old\n");
    expect(fs.readdirSync(base).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("does not try again on other systems", () => {
    const file = target("posix.txt");
    Object.assign(failures, { left: 1, code: "EPERM" });

    expect(replaceFileAtomically(file, "new\n", "linux", 0o600)).toMatchObject({
      kind: "error",
      error: { operation: "rename", code: "EPERM" },
    });
    expect(failures.left).toBe(0);
  });

  it("does not try again after an error a wait cannot clear", () => {
    const file = target("missing-dir.txt");
    Object.assign(failures, { left: 1, code: "ENOENT" });

    expect(replaceFileAtomically(file, "new\n", "win32", 0o600)).toMatchObject({
      kind: "error",
      error: { operation: "rename", code: "ENOENT" },
    });
    expect(failures.left).toBe(0);
  });
});
