// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  createFileExclusive,
  openDataFs,
  readDataDirMode,
  readDataFile,
  replaceFileAtomically,
  type DataFs,
} from "../../../src/fs/data-fs.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-data-fs-")));
const onWindows = process.platform === "win32";
let counter = 0;

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

function freshDir(): string {
  counter++;
  return path.join(base, `case-${String(counter)}`);
}

function open(dataDir: string, platform: string = process.platform): DataFs {
  const opened = openDataFs(dataDir, platform);
  if (opened.kind !== "ok") throw new Error(`openDataFs failed: ${JSON.stringify(opened)}`);
  return opened.value;
}

function mode(osPath: string): number {
  return fs.statSync(osPath).mode & 0o777;
}

describe("openDataFs", () => {
  it.skipIf(onWindows)("creates the data dir with owner-only permissions", () => {
    const dataDir = path.join(freshDir(), "nested", ".lomet");
    open(dataDir);
    expect(fs.statSync(dataDir).isDirectory()).toBe(true);
    expect(mode(dataDir)).toBe(0o700);
  });

  it.skipIf(onWindows)("sets owner-only permissions even under a restrictive umask", () => {
    const dataDir = freshDir();
    const previous = process.umask(0o277);
    try {
      open(dataDir);
    } finally {
      process.umask(previous);
    }
    expect(mode(dataDir)).toBe(0o700);
  });

  it.skipIf(onWindows)("leaves the mode of an existing data dir alone", () => {
    const dataDir = freshDir();
    fs.mkdirSync(dataDir);
    fs.chmodSync(dataDir, 0o755);
    open(dataDir);
    expect(mode(dataDir)).toBe(0o755);
  });

  it.skipIf(onWindows)("leaves an existing data dir's mode alone when it writes in it", () => {
    const dataDir = freshDir();
    fs.mkdirSync(dataDir);
    fs.chmodSync(dataDir, 0o707);
    const dataFs = open(dataDir);
    dataFs.ensurePrivateFile("brain.db");
    dataFs.writeAtomic("config.toml", "[view]\n");
    expect(mode(dataDir)).toBe(0o707);
  });

  it("keeps the files already in an existing data dir", () => {
    const dataDir = freshDir();
    fs.mkdirSync(dataDir);
    fs.writeFileSync(path.join(dataDir, "brain.db"), "kept");
    open(dataDir);
    expect(fs.readFileSync(path.join(dataDir, "brain.db"), "utf8")).toBe("kept");
  });

  it("reports a file where the data dir should be", () => {
    const dataDir = freshDir();
    fs.writeFileSync(dataDir, "not a dir");
    expect(openDataFs(dataDir, process.platform)).toEqual({
      kind: "error",
      error: { kind: "not-a-directory", path: dataDir },
    });
  });

  it("reports a file in place of a parent directory as an io failure", () => {
    const blocker = freshDir();
    fs.writeFileSync(blocker, "not a dir");
    const opened = openDataFs(path.join(blocker, ".lomet"), process.platform);
    expect(opened).toMatchObject({
      kind: "error",
      error: { kind: "io-failed", operation: "mkdir", code: "ENOTDIR" },
    });
  });
});

describe("writeAtomic", () => {
  it("writes files atomically and leaves no temp file on failure", () => {
    const dataFs = open(freshDir());
    expect(dataFs.writeAtomic("notes.md", "first\n")).toEqual({ kind: "ok", value: undefined });
    // A non-empty directory at the target makes the rename fail on every OS.
    fs.mkdirSync(path.join(dataFs.dataDir, "blocked"));
    fs.writeFileSync(path.join(dataFs.dataDir, "blocked", "inner.txt"), "x");

    const failed = dataFs.writeAtomic("blocked", "second\n");

    expect(failed).toMatchObject({
      kind: "error",
      error: { kind: "io-failed", operation: "rename" },
    });
    expect(fs.readdirSync(dataFs.dataDir).sort()).toEqual(["blocked", "notes.md"]);
    expect(fs.readFileSync(path.join(dataFs.dataDir, "notes.md"), "utf8")).toBe("first\n");
  });

  it("replaces the whole file and leaves no temp file on success", () => {
    const dataFs = open(freshDir());
    dataFs.writeAtomic("view.md", "a much longer first version\n");
    dataFs.writeAtomic("view.md", "short\n");
    expect(fs.readFileSync(path.join(dataFs.dataDir, "view.md"), "utf8")).toBe("short\n");
    expect(fs.readdirSync(dataFs.dataDir)).toEqual(["view.md"]);
  });

  it("writes UTF-8 text unchanged", () => {
    const dataFs = open(freshDir());
    dataFs.writeAtomic("thai.md", "ใช้ pnpm มากกว่า npm\r\n");
    expect(fs.readFileSync(path.join(dataFs.dataDir, "thai.md"), "utf8")).toBe(
      "ใช้ pnpm มากกว่า npm\r\n",
    );
  });

  it.skipIf(onWindows)("creates files with owner-only permissions", () => {
    const dataFs = open(freshDir());
    dataFs.writeAtomic("private.md", "x");
    expect(mode(path.join(dataFs.dataDir, "private.md"))).toBe(0o600);
  });

  it.skipIf(onWindows)("creates missing parent directories with owner-only permissions", () => {
    const dataFs = open(freshDir());
    expect(dataFs.writeAtomic("export/lomet-wiki/index.md", "# Index\n").kind).toBe("ok");
    const wiki = path.join(dataFs.dataDir, "export", "lomet-wiki");
    expect(fs.readFileSync(path.join(wiki, "index.md"), "utf8")).toBe("# Index\n");
    expect(mode(wiki)).toBe(0o700);
  });

  it("skips the directory fsync on win32 and still writes", () => {
    const dataFs = open(freshDir(), "win32");
    expect(dataFs.writeAtomic("a.md", "a").kind).toBe("ok");
    expect(fs.readFileSync(path.join(dataFs.dataDir, "a.md"), "utf8")).toBe("a");
  });

  it("refuses paths that leave the data dir or name no file", () => {
    const dataFs = open(freshDir());
    const reasons = ["../escape.md", "/abs.md", "", ".", "a\\b.md", "a//b.md"].map((relPath) => {
      const outcome = dataFs.writeAtomic(relPath, "x");
      return outcome.kind === "error" && outcome.error.kind === "invalid-path"
        ? outcome.error.reason
        : outcome.kind;
    });
    expect(reasons).toEqual([
      "dot-dot",
      "absolute",
      "empty",
      "empty",
      "backslash",
      "empty-segment",
    ]);
    expect(fs.readdirSync(dataFs.dataDir)).toEqual([]);
  });

  it("reports a file in place of a parent directory", () => {
    const dataFs = open(freshDir());
    fs.writeFileSync(path.join(dataFs.dataDir, "export"), "file");
    expect(dataFs.writeAtomic("export/index.md", "x")).toMatchObject({
      kind: "error",
      error: { kind: "not-a-directory" },
    });
  });
});

describe("narrowIfPresent", () => {
  it.skipIf(onWindows)("narrows an existing file to owner-only permissions", () => {
    const dataFs = open(freshDir());
    const osPath = path.join(dataFs.dataDir, "brain.db-wal");
    fs.writeFileSync(osPath, "wal");
    fs.chmodSync(osPath, 0o644);
    expect(dataFs.narrowIfPresent("brain.db-wal")).toEqual({ kind: "ok", value: undefined });
    expect(mode(osPath)).toBe(0o600);
  });

  it("does nothing and creates nothing when the file is missing", () => {
    const dataFs = open(freshDir());
    expect(dataFs.narrowIfPresent("brain.db-wal")).toEqual({ kind: "ok", value: undefined });
    expect(fs.existsSync(path.join(dataFs.dataDir, "brain.db-wal"))).toBe(false);
  });

  it("refuses a directory in place of the file", () => {
    const dataFs = open(freshDir());
    const osPath = path.join(dataFs.dataDir, "brain.db-shm");
    fs.mkdirSync(osPath);
    expect(dataFs.narrowIfPresent("brain.db-shm")).toEqual({
      kind: "error",
      error: { kind: "not-a-file", path: osPath },
    });
  });

  it("refuses an invalid path", () => {
    expect(open(freshDir()).narrowIfPresent("../brain.db-wal")).toEqual({
      kind: "error",
      error: { kind: "invalid-path", reason: "dot-dot" },
    });
  });

  // Windows reports ENOENT, not ENOTDIR, for a path under a file.
  it.skipIf(onWindows)("reports a file in place of a parent directory as an io failure", () => {
    const dataFs = open(freshDir());
    fs.writeFileSync(path.join(dataFs.dataDir, "backups"), "file");
    expect(dataFs.narrowIfPresent("backups/brain.db-wal")).toMatchObject({
      kind: "error",
      error: { kind: "io-failed", operation: "stat", code: "ENOTDIR" },
    });
  });
});

describe("ensurePrivateFile", () => {
  it.skipIf(onWindows)("creates an empty file with owner-only permissions", () => {
    const dataFs = open(freshDir());
    const prepared = dataFs.ensurePrivateFile("brain.db");
    const osPath = path.join(dataFs.dataDir, "brain.db");
    expect(prepared).toEqual({ kind: "ok", value: osPath });
    expect(fs.readFileSync(osPath, "utf8")).toBe("");
    expect(mode(osPath)).toBe(0o600);
  });

  it.skipIf(onWindows)("keeps an existing file's content and narrows its permissions", () => {
    const dataFs = open(freshDir());
    const osPath = path.join(dataFs.dataDir, "brain.db");
    fs.writeFileSync(osPath, "data", { mode: 0o644 });
    fs.chmodSync(osPath, 0o644);
    expect(dataFs.ensurePrivateFile("brain.db").kind).toBe("ok");
    expect(fs.readFileSync(osPath, "utf8")).toBe("data");
    expect(mode(osPath)).toBe(0o600);
  });

  it("refuses a directory in place of the file", () => {
    const dataFs = open(freshDir());
    const osPath = path.join(dataFs.dataDir, "brain.db");
    fs.mkdirSync(osPath);
    expect(dataFs.ensurePrivateFile("brain.db")).toEqual({
      kind: "error",
      error: { kind: "not-a-file", path: osPath },
    });
  });

  it("refuses an invalid path", () => {
    const dataFs = open(freshDir());
    expect(dataFs.ensurePrivateFile("../brain.db")).toEqual({
      kind: "error",
      error: { kind: "invalid-path", reason: "dot-dot" },
    });
  });

  it("reports a file in place of a parent directory", () => {
    const dataFs = open(freshDir());
    fs.writeFileSync(path.join(dataFs.dataDir, "backups"), "file");
    expect(dataFs.ensurePrivateFile("backups/brain.db")).toMatchObject({
      kind: "error",
      error: { kind: "not-a-directory" },
    });
  });
});

describe("readDataFile", () => {
  it("reads a file without creating the data dir", () => {
    const dataDir = freshDir();
    expect(readDataFile(dataDir, "config.toml", 100)).toEqual({
      kind: "ok",
      value: { kind: "missing" },
    });
    expect(fs.existsSync(dataDir)).toBe(false);
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "config.toml"), "[view]\n");
    expect(readDataFile(dataDir, "config.toml", 100)).toEqual({
      kind: "ok",
      value: { kind: "text", text: "[view]\n" },
    });
  });

  it("treats a file in place of a parent folder as missing", () => {
    const dataDir = freshDir();
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "export"), "x");
    expect(readDataFile(dataDir, "export/a.md", 100)).toEqual({
      kind: "ok",
      value: { kind: "missing" },
    });
  });

  it("refuses an invalid path, a folder, a large file and non UTF-8 bytes", () => {
    const dataDir = freshDir();
    fs.mkdirSync(path.join(dataDir, "dir"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "big"), "x".repeat(11));
    fs.writeFileSync(path.join(dataDir, "bin"), Buffer.from([0xc3, 0x28]));
    expect(readDataFile(dataDir, "../x", 10)).toMatchObject({
      kind: "error",
      error: { kind: "invalid-path" },
    });
    expect(readDataFile(dataDir, "dir", 10)).toEqual({
      kind: "error",
      error: { kind: "not-a-file", path: path.join(dataDir, "dir") },
    });
    expect(readDataFile(dataDir, "big", 10)).toEqual({
      kind: "error",
      error: { kind: "too-large", path: path.join(dataDir, "big"), maxBytes: 10 },
    });
    expect(readDataFile(dataDir, "bin", 10)).toEqual({
      kind: "error",
      error: { kind: "not-utf8", path: path.join(dataDir, "bin") },
    });
  });

  it.skipIf(onWindows)("does not follow a link", () => {
    const dataDir = freshDir();
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "real"), "x");
    fs.symlinkSync(path.join(dataDir, "real"), path.join(dataDir, "config.toml"));
    expect(readDataFile(dataDir, "config.toml", 10)).toMatchObject({
      kind: "error",
      error: { kind: "not-a-file" },
    });
  });

  it.skipIf(onWindows || process.getuid?.() === 0)("reports a folder it may not list", () => {
    const dataDir = freshDir();
    fs.mkdirSync(path.join(dataDir, "locked"), { recursive: true });
    fs.chmodSync(path.join(dataDir, "locked"), 0o000);
    try {
      expect(readDataFile(dataDir, "locked/config.toml", 10)).toMatchObject({
        kind: "error",
        error: { kind: "io-failed", operation: "stat", code: "EACCES" },
      });
    } finally {
      fs.chmodSync(path.join(dataDir, "locked"), 0o700);
    }
  });
});

describe("readDataDirMode", () => {
  it.skipIf(onWindows)("reports the permission bits of an existing dir and leaves them", () => {
    const dataDir = freshDir();
    fs.mkdirSync(dataDir);
    fs.chmodSync(dataDir, 0o750);
    expect([readDataDirMode(dataDir), mode(dataDir)]).toEqual([
      { kind: "ok", value: { kind: "directory", mode: 0o750 } },
      0o750,
    ]);
  });

  it("reports a missing dir and does not create it", () => {
    const dataDir = path.join(freshDir(), ".lomet");
    expect([readDataDirMode(dataDir), fs.existsSync(dataDir)]).toEqual([
      { kind: "ok", value: { kind: "missing" } },
      false,
    ]);
  });

  it("reports a path that is a file, not a directory", () => {
    const dataDir = freshDir();
    fs.writeFileSync(dataDir, "x");
    expect(readDataDirMode(dataDir)).toEqual({ kind: "ok", value: { kind: "not-a-directory" } });
  });

  it.skipIf(onWindows || process.getuid?.() === 0)("reports a dir it may not stat", () => {
    const parent = freshDir();
    fs.mkdirSync(path.join(parent, "locked", ".lomet"), { recursive: true });
    fs.chmodSync(path.join(parent, "locked"), 0o000);
    try {
      expect(readDataDirMode(path.join(parent, "locked", ".lomet"))).toMatchObject({
        kind: "error",
        error: { kind: "io-failed", operation: "stat", code: "EACCES" },
      });
    } finally {
      fs.chmodSync(path.join(parent, "locked"), 0o700);
    }
  });
});

describe("createFileExclusive", () => {
  it("creates a new file and never replaces an existing one", () => {
    const dir = freshDir();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "backup");
    expect(createFileExclusive(file, "one", 0o600)).toEqual({ kind: "ok", value: "created" });
    expect(createFileExclusive(file, "two", 0o600)).toEqual({ kind: "ok", value: "exists" });
    expect(fs.readFileSync(file, "utf8")).toBe("one");
    if (!onWindows) expect(mode(file)).toBe(0o600);
  });
});

describe("DataFs.createExclusive", () => {
  it("creates the file 0600 and never replaces an existing one", () => {
    const dataFs = open(freshDir());
    expect(dataFs.createExclusive("secret.key", "one")).toEqual({ kind: "ok", value: "created" });
    expect(dataFs.createExclusive("secret.key", "two")).toEqual({ kind: "ok", value: "exists" });
    const file = path.join(dataFs.dataDir, "secret.key");
    expect(fs.readFileSync(file, "utf8")).toBe("one");
    if (!onWindows) expect(mode(file)).toBe(0o600);
  });

  it("leaves no temp file behind, whether it created the file or found one", () => {
    const dataFs = open(freshDir());
    dataFs.createExclusive("secret.key", "one");
    dataFs.createExclusive("secret.key", "two");
    expect(fs.readdirSync(dataFs.dataDir)).toEqual(["secret.key"]);
  });

  it("counts a folder or a link at the name as existing, and changes neither", () => {
    const dataFs = open(freshDir());
    fs.mkdirSync(path.join(dataFs.dataDir, "taken"));
    expect(dataFs.createExclusive("taken", "x")).toEqual({ kind: "ok", value: "exists" });
    expect(fs.statSync(path.join(dataFs.dataDir, "taken")).isDirectory()).toBe(true);
    if (onWindows) return;
    fs.symlinkSync(path.join(dataFs.dataDir, "elsewhere"), path.join(dataFs.dataDir, "link"));
    expect(dataFs.createExclusive("link", "x")).toEqual({ kind: "ok", value: "exists" });
    expect(fs.existsSync(path.join(dataFs.dataDir, "elsewhere"))).toBe(false);
  });

  it("reports a failed create and leaves nothing", () => {
    const dataFs = open(freshDir());
    fs.writeFileSync(path.join(dataFs.dataDir, "blocked"), "a file where a folder goes");
    expect(dataFs.createExclusive("blocked/secret.key", "x").kind).toBe("error");
    expect(fs.readdirSync(dataFs.dataDir)).toEqual(["blocked"]);
  });

  it("skips the directory fsync on win32 and still creates", () => {
    const dataFs = open(freshDir(), "win32");
    expect(dataFs.createExclusive("secret.key", "one")).toEqual({ kind: "ok", value: "created" });
  });
});

describe("replaceFileAtomically", () => {
  it.skipIf(onWindows)("gives the file exactly the mode asked for, whatever the umask", () => {
    const dir = freshDir();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "settings.json");
    const previous = process.umask(0o077);
    try {
      expect(replaceFileAtomically(file, "{}", "linux", 0o644).kind).toBe("ok");
    } finally {
      process.umask(previous);
    }
    expect(mode(file)).toBe(0o644);
    expect(fs.readdirSync(dir)).toEqual(["settings.json"]);
  });

  it("reports a missing parent folder", () => {
    const dir = freshDir();
    expect(replaceFileAtomically(path.join(dir, "x", "f"), "{}", "linux", 0o600)).toMatchObject({
      kind: "error",
      error: { kind: "io-failed", operation: "open", code: "ENOENT" },
    });
  });
});
