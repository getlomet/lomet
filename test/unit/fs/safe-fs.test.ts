// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createRepoFs,
  DEFAULT_MAX_BYTES,
  type RepoFs,
  type StampedRepoFs,
} from "../../../src/fs/safe-fs.js";

// Layout, built once:
//   <base>/outside/secret.txt
//   <base>/repo/                     <- root
//     AGENTS.md                      BOM + CRLF + lone CR
//     docs/guide.md
//     five.txt                       "12345"
//     link-file -> docs/guide.md
//     link-dir -> docs
//     link-outside -> ../outside/secret.txt
//     link-outside-dir -> ../outside
//     dangling -> nope.md
//     loop-a -> loop-b, loop-b -> loop-a
//     locked/inner.txt               mode 000 on the directory (POSIX, non-root)
//     locked-file.txt                mode 000
//     link-locked -> locked/inner.txt
//   <base>/repo-link -> repo

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-safe-fs-")));
const rootDir = path.join(base, "repo");
const outsideDir = path.join(base, "outside");
fs.mkdirSync(path.join(rootDir, "docs"), { recursive: true });
fs.mkdirSync(outsideDir);
fs.writeFileSync(path.join(outsideDir, "secret.txt"), "secret");
fs.writeFileSync(path.join(rootDir, "AGENTS.md"), "\uFEFFline one\r\nline two\rline three\n");
fs.writeFileSync(path.join(rootDir, "docs", "guide.md"), "# Guide\n");
fs.writeFileSync(path.join(rootDir, "five.txt"), "12345");

function trySymlink(target: string, linkPath: string, type: "file" | "dir"): boolean {
  try {
    fs.symlinkSync(target, linkPath, type);
    return true;
  } catch (error) {
    // Windows without Developer Mode or admin rights cannot create symlinks.
    if (error instanceof Error && "code" in error && error.code === "EPERM") return false;
    throw error;
  }
}

const symlinks = trySymlink(path.join("docs", "guide.md"), path.join(rootDir, "link-file"), "file");
if (symlinks) {
  trySymlink("docs", path.join(rootDir, "link-dir"), "dir");
  trySymlink(path.join("..", "outside", "secret.txt"), path.join(rootDir, "link-outside"), "file");
  trySymlink(path.join("..", "outside"), path.join(rootDir, "link-outside-dir"), "dir");
  trySymlink("nope.md", path.join(rootDir, "dangling"), "file");
  trySymlink("loop-b", path.join(rootDir, "loop-a"), "file");
  trySymlink("loop-a", path.join(rootDir, "loop-b"), "file");
  trySymlink("repo", path.join(base, "repo-link"), "dir");
}

// Permission bits do not stop root, and Windows ignores them.
const permissions = process.platform !== "win32" && process.getuid?.() !== 0;
if (permissions) {
  fs.mkdirSync(path.join(rootDir, "locked"));
  fs.writeFileSync(path.join(rootDir, "locked", "inner.txt"), "inner");
  fs.writeFileSync(path.join(rootDir, "locked-file.txt"), "locked");
  if (symlinks)
    trySymlink(path.join("locked", "inner.txt"), path.join(rootDir, "link-locked"), "file");
  fs.chmodSync(path.join(rootDir, "locked"), 0o000);
  fs.chmodSync(path.join(rootDir, "locked-file.txt"), 0o000);
}

const sockets = process.platform !== "win32";
let server: net.Server | undefined;

beforeAll(async () => {
  if (!sockets) return;
  const listening = net.createServer();
  server = listening;
  await new Promise<void>((resolve) => listening.listen(path.join(rootDir, "socket"), resolve));
});

afterAll(async () => {
  if (server !== undefined) {
    const closing = server;
    await new Promise<void>((resolve) =>
      closing.close(() => {
        resolve();
      }),
    );
  }
  if (permissions) {
    fs.chmodSync(path.join(rootDir, "locked"), 0o755);
    fs.chmodSync(path.join(rootDir, "locked-file.txt"), 0o644);
  }
  fs.rmSync(base, { recursive: true, force: true });
});

function openRepo(dir: string = rootDir): RepoFs {
  const outcome = createRepoFs(dir);
  if (outcome.kind !== "ok") throw new Error(`fixture root did not open: ${outcome.kind}`);
  return outcome.repoFs;
}

describe("createRepoFs", () => {
  it("opens an existing directory", () => {
    expect(createRepoFs(rootDir).kind).toBe("ok");
  });

  it("reports a missing root", () => {
    expect(createRepoFs(path.join(base, "no-such-dir"))).toEqual({ kind: "missing" });
  });

  it("reports a root that is a file", () => {
    expect(createRepoFs(path.join(rootDir, "five.txt"))).toEqual({ kind: "not-a-directory" });
  });

  it.skipIf(!symlinks)("resolves a symlinked root and keeps reads inside it", () => {
    const repoFs = openRepo(path.join(base, "repo-link"));
    expect(repoFs.readText("five.txt")).toEqual({ kind: "ok", text: "12345" });
    expect(repoFs.readText("link-outside")).toEqual({ kind: "outside-root" });
  });

  // Windows reports a name that is too long as a missing file.
  it.skipIf(process.platform === "win32")("reports an unreadable root with its error code", () => {
    expect(createRepoFs(path.join(base, "x".repeat(300)))).toEqual({
      kind: "unreadable",
      code: "ENAMETOOLONG",
    });
  });
});

describe("path validation", () => {
  const repoFs = openRepo();

  it.each([
    ["", "empty"],
    ["/etc/passwd", "absolute"],
    ["C:/Windows/win.ini", "absolute"],
    ["c:relative", "absolute"],
    ["docs//guide.md", "empty-segment"],
    ["docs/", "empty-segment"],
    ["../outside/secret.txt", "dot-dot"],
    ["docs/../five.txt", "dot-dot"],
    ["docs\\guide.md", "backslash"],
    ["five.txt\0", "nul"],
  ])("rejects %j as %s before touching the disk", (relPath, reason) => {
    const expected = { kind: "invalid-path", reason };
    expect(repoFs.readText(relPath)).toEqual(expected);
    expect(repoFs.stat(relPath)).toEqual(expected);
    expect(repoFs.listDir(relPath)).toEqual(expected);
    expect(repoFs.exists(relPath)).toBe(false);
  });

  it("accepts single-dot segments", () => {
    expect(repoFs.readText("./docs/./guide.md")).toEqual({ kind: "ok", text: "# Guide\n" });
  });
});

describe("readText", () => {
  const repoFs = openRepo();

  it("strips a leading BOM and turns CRLF and lone CR into LF", () => {
    expect(repoFs.readText("AGENTS.md")).toEqual({
      kind: "ok",
      text: "line one\nline two\nline three\n",
    });
  });

  it("reads a file exactly at the byte cap", () => {
    expect(repoFs.readText("five.txt", 5)).toEqual({ kind: "ok", text: "12345" });
  });

  it("refuses a file one byte over the cap", () => {
    expect(repoFs.readText("five.txt", 4)).toEqual({ kind: "too-large", maxBytes: 4 });
  });

  it("uses a 1 MiB cap by default", () => {
    expect(DEFAULT_MAX_BYTES).toBe(1024 * 1024);
    fs.writeFileSync(path.join(rootDir, "big.txt"), Buffer.alloc(DEFAULT_MAX_BYTES + 1, 0x61));
    expect(repoFs.readText("big.txt")).toEqual({ kind: "too-large", maxBytes: DEFAULT_MAX_BYTES });
    fs.truncateSync(path.join(rootDir, "big.txt"), DEFAULT_MAX_BYTES);
    const atCap = repoFs.readText("big.txt");
    expect(atCap.kind === "ok" ? atCap.text.length : -1).toBe(DEFAULT_MAX_BYTES);
    fs.rmSync(path.join(rootDir, "big.txt"));
  });

  it("decodes invalid UTF-8 with replacement characters instead of failing", () => {
    fs.writeFileSync(path.join(rootDir, "latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    expect(repoFs.readText("latin1.txt")).toEqual({ kind: "ok", text: "caf\uFFFD" });
    fs.rmSync(path.join(rootDir, "latin1.txt"));
  });

  it("throws on a negative cap, which is a programmer error", () => {
    expect(() => repoFs.readText("five.txt", -1)).toThrow(RangeError);
  });

  it("reports a missing file", () => {
    expect(repoFs.readText("nope.md")).toEqual({ kind: "missing" });
  });

  it("reports a path under a file as missing", () => {
    expect(repoFs.readText("five.txt/child")).toEqual({ kind: "missing" });
  });

  it("refuses to read a directory", () => {
    expect(repoFs.readText("docs")).toEqual({ kind: "not-a-file" });
  });

  it.skipIf(!sockets)("refuses to read a socket", () => {
    expect(repoFs.readText("socket").kind).toMatch(/^(not-a-file|unreadable)$/);
  });

  it.skipIf(process.platform === "win32")(
    "reports an over-long name as unreadable with its code",
    () => {
      expect(repoFs.readText("x".repeat(300))).toEqual({
        kind: "unreadable",
        code: "ENAMETOOLONG",
      });
    },
  );

  it.skipIf(!symlinks)("follows a symlink that stays inside the root", () => {
    expect(repoFs.readText("link-file")).toEqual({ kind: "ok", text: "# Guide\n" });
    expect(repoFs.readText("link-dir/guide.md")).toEqual({ kind: "ok", text: "# Guide\n" });
  });

  it.skipIf(!symlinks)("never reads through a symlink that leaves the root", () => {
    expect(repoFs.readText("link-outside")).toEqual({ kind: "outside-root" });
    expect(repoFs.readText("link-outside-dir/secret.txt")).toEqual({ kind: "outside-root" });
  });

  it.skipIf(!symlinks)("reports a dangling symlink as missing", () => {
    expect(repoFs.readText("dangling")).toEqual({ kind: "missing" });
  });

  it.skipIf(!symlinks)("reports a symlink loop as unreadable", () => {
    expect(repoFs.readText("loop-a")).toEqual({ kind: "unreadable", code: "ELOOP" });
  });

  it.skipIf(!permissions)("reports a file without read permission as unreadable", () => {
    expect(repoFs.readText("locked-file.txt")).toEqual({ kind: "unreadable", code: "EACCES" });
  });
});

describe("stat", () => {
  const repoFs = openRepo();

  it("reports a file with its size", () => {
    expect(repoFs.stat("five.txt")).toEqual({ kind: "file", size: 5 });
  });

  it("reports a directory", () => {
    expect(repoFs.stat("docs")).toEqual({ kind: "directory" });
  });

  it("reports the root as a directory", () => {
    expect(repoFs.stat(".")).toEqual({ kind: "directory" });
  });

  it("reports a missing entry", () => {
    expect(repoFs.stat("docs/nope.md")).toEqual({ kind: "missing" });
  });

  it("reports a missing parent as missing", () => {
    expect(repoFs.stat("nope/guide.md")).toEqual({ kind: "missing" });
  });

  it.skipIf(process.platform === "win32")("reports an over-long name as unreadable", () => {
    expect(repoFs.stat("x".repeat(300))).toEqual({ kind: "unreadable", code: "ENAMETOOLONG" });
  });

  it.skipIf(!sockets)("reports a socket as other", () => {
    expect(repoFs.stat("socket")).toEqual({ kind: "other" });
  });

  it.skipIf(!symlinks)("reports a symlink to a file inside the root with its target", () => {
    expect(repoFs.stat("link-file")).toEqual({
      kind: "symlink",
      target: { kind: "inside", path: "docs/guide.md", targetKind: "file" },
    });
  });

  it.skipIf(!symlinks)("reports a symlink to a directory inside the root", () => {
    expect(repoFs.stat("link-dir")).toEqual({
      kind: "symlink",
      target: { kind: "inside", path: "docs", targetKind: "directory" },
    });
  });

  it.skipIf(!symlinks)("reports a symlink that leaves the root without following it", () => {
    expect(repoFs.stat("link-outside")).toEqual({
      kind: "symlink",
      target: { kind: "outside-root" },
    });
  });

  it.skipIf(!symlinks)("refuses a path whose parent symlink leaves the root", () => {
    expect(repoFs.stat("link-outside-dir/secret.txt")).toEqual({ kind: "outside-root" });
  });

  it.skipIf(!symlinks)("follows a parent symlink that stays inside the root", () => {
    expect(repoFs.stat("link-dir/guide.md")).toEqual({ kind: "file", size: 8 });
  });

  it.skipIf(!symlinks)("reports a dangling symlink as broken", () => {
    expect(repoFs.stat("dangling")).toEqual({ kind: "symlink", target: { kind: "broken" } });
  });

  it.skipIf(!symlinks)("reports a symlink loop as broken", () => {
    expect(repoFs.stat("loop-a")).toEqual({ kind: "symlink", target: { kind: "broken" } });
  });

  it.skipIf(!symlinks || !permissions)(
    "reports a symlink into an unreadable directory as unreadable",
    () => {
      expect(repoFs.stat("link-locked")).toEqual({ kind: "unreadable", code: "EACCES" });
    },
  );
});

describe("exists", () => {
  const repoFs = openRepo();

  it("is true for files and directories", () => {
    expect(repoFs.exists("five.txt")).toBe(true);
    expect(repoFs.exists("docs")).toBe(true);
  });

  it("is false for a missing path", () => {
    expect(repoFs.exists("nope.md")).toBe(false);
  });

  it.skipIf(!sockets)("is true for other entries", () => {
    expect(repoFs.exists("socket")).toBe(true);
  });

  it.skipIf(!symlinks)("is true only for symlinks that resolve inside the root", () => {
    expect(repoFs.exists("link-file")).toBe(true);
    expect(repoFs.exists("link-outside")).toBe(false);
    expect(repoFs.exists("dangling")).toBe(false);
  });
});

describe("listDir", () => {
  const repoFs = openRepo();

  it("lists a directory", () => {
    expect(repoFs.listDir("docs")).toEqual({
      kind: "ok",
      entries: [{ name: "guide.md", kind: "file" }],
    });
  });

  it("lists the root sorted by name in code unit order", () => {
    const outcome = repoFs.listDir(".");
    const names = outcome.kind === "ok" ? outcome.entries.map((entry) => entry.name) : [];
    expect(names).toEqual([...names].sort());
    expect(names).toContain("AGENTS.md");
  });

  it.skipIf(!symlinks || !sockets)("reports each entry kind without following symlinks", () => {
    const outcome = repoFs.listDir(".");
    const kinds = new Map(
      outcome.kind === "ok" ? outcome.entries.map((entry) => [entry.name, entry.kind]) : [],
    );
    expect(kinds.get("five.txt")).toBe("file");
    expect(kinds.get("docs")).toBe("directory");
    expect(kinds.get("link-dir")).toBe("symlink");
    expect(kinds.get("socket")).toBe("other");
  });

  it("reports a file as not a directory", () => {
    expect(repoFs.listDir("five.txt")).toEqual({ kind: "not-a-directory" });
  });

  it("reports a missing directory", () => {
    expect(repoFs.listDir("nope")).toEqual({ kind: "missing" });
  });

  it.skipIf(!symlinks)("lists through a symlink that stays inside the root", () => {
    expect(repoFs.listDir("link-dir")).toEqual({
      kind: "ok",
      entries: [{ name: "guide.md", kind: "file" }],
    });
  });

  it.skipIf(!symlinks)("refuses a directory symlink that leaves the root", () => {
    expect(repoFs.listDir("link-outside-dir")).toEqual({ kind: "outside-root" });
  });

  it.skipIf(!permissions)("reports a directory without permission as unreadable", () => {
    expect(repoFs.listDir("locked")).toEqual({ kind: "unreadable", code: "EACCES" });
  });
});

describe("Windows junctions", () => {
  const repoFs = openRepo();

  function makeJunction(name: string, target: string): boolean {
    if (process.platform !== "win32") return false;
    const linkPath = path.join(rootDir, name);
    try {
      fs.symlinkSync(path.resolve(rootDir, target), linkPath, "junction");
      return true;
    } catch {
      return false;
    }
  }

  function removeLink(name: string): void {
    fs.rmSync(path.join(rootDir, name), { force: true });
  }

  it("reports a junction as a symlink to the directory inside the root", (context) => {
    if (!makeJunction("junction-docs", "docs")) return context.skip();
    try {
      expect(repoFs.stat("junction-docs")).toEqual({
        kind: "symlink",
        target: { kind: "inside", path: "docs", targetKind: "directory" },
      });
      const listing = repoFs.listDir(".");
      const kinds = new Map(
        listing.kind === "ok" ? listing.entries.map((entry) => [entry.name, entry.kind]) : [],
      );
      expect(kinds.get("junction-docs")).toBe("symlink");
    } finally {
      removeLink("junction-docs");
    }
  });

  it("lists through a junction that stays inside the root", (context) => {
    if (!makeJunction("junction-docs", "docs")) return context.skip();
    try {
      expect(repoFs.listDir("junction-docs")).toEqual({
        kind: "ok",
        entries: [{ name: "guide.md", kind: "file" }],
      });
    } finally {
      removeLink("junction-docs");
    }
  });

  it("refuses a junction that leaves the root", (context) => {
    if (!makeJunction("junction-outside", path.join(base, "outside"))) return context.skip();
    try {
      expect(repoFs.stat("junction-outside")).toEqual({
        kind: "symlink",
        target: { kind: "outside-root" },
      });
      expect(repoFs.listDir("junction-outside")).toEqual({ kind: "outside-root" });
    } finally {
      removeLink("junction-outside");
    }
  });
});

describe("readTextStamped", () => {
  function openStamped(): StampedRepoFs {
    const outcome = createRepoFs(rootDir);
    if (outcome.kind !== "ok") throw new Error(`fixture root did not open: ${outcome.kind}`);
    return outcome.repoFs;
  }

  it("reads the text as readText does, with the file's size, times, inode and device", () => {
    const stats = fs.statSync(path.join(rootDir, "five.txt"), { bigint: true });
    expect(openStamped().readTextStamped("five.txt")).toEqual({
      kind: "ok",
      text: "12345",
      stamp: {
        size: stats.size,
        mtimeNs: stats.mtimeNs,
        ctimeNs: stats.ctimeNs,
        ino: stats.ino,
        dev: stats.dev,
      },
    });
    expect(openStamped().readText("five.txt")).toEqual({ kind: "ok", text: "12345" });
  });

  it("gives every other outcome as readText does", () => {
    const repoFs = openStamped();
    for (const [relPath, maxBytes] of [
      ["missing.md", DEFAULT_MAX_BYTES],
      ["docs", DEFAULT_MAX_BYTES],
      ["five.txt", 4],
      ["../outside/secret.txt", DEFAULT_MAX_BYTES],
    ] as const) {
      expect(repoFs.readTextStamped(relPath, maxBytes)).toEqual(repoFs.readText(relPath, maxBytes));
    }
  });

  it("gives another stamp once the file is written again", () => {
    // In its own folder, so the fixture root is untouched; afterAll removes base.
    const dir = fs.mkdtempSync(path.join(base, "stamped-"));
    const filePath = path.join(dir, "stamped.txt");
    const open = (): StampedRepoFs => {
      const outcome = createRepoFs(dir);
      if (outcome.kind !== "ok") throw new Error(`folder did not open: ${outcome.kind}`);
      return outcome.repoFs;
    };
    fs.writeFileSync(filePath, "first");
    const first = open().readTextStamped("stamped.txt");
    fs.renameSync(filePath, `${filePath}.old`);
    fs.writeFileSync(filePath, "second text");
    const second = open().readTextStamped("stamped.txt");
    if (first.kind !== "ok" || second.kind !== "ok") throw new Error("not read");
    expect(first.stamp?.size).toBe(5n);
    expect(second.stamp?.size).toBe(11n);
    // A new file at the same path, as an editor saving through a temp file
    // makes, is another inode.
    expect(second.stamp?.ino).not.toBe(first.stamp?.ino);
  });
});
