// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  backupHostFile,
  claudeSettingsPath,
  hostRealPath,
  MAX_HOST_SETTINGS_BYTES,
  readHostFile,
  writeHostFile,
} from "../../../src/fs/host-config.js";
import { trySymlink } from "../../e2e/helpers.js";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-host-")));
  temps.push(dir);
  return dir;
}

const posixOnly = process.platform === "win32" ? it.skip : it;

describe("claudeSettingsPath", () => {
  it("uses ~/.claude/settings.json by default", () => {
    expect(claudeSettingsPath({ env: {}, platform: "linux", homeDir: "/home/u" })).toEqual({
      kind: "ok",
      value: "/home/u/.claude/settings.json",
    });
  });

  it("uses CLAUDE_CONFIG_DIR before the home directory", () => {
    expect(
      claudeSettingsPath({
        env: { CLAUDE_CONFIG_DIR: "/etc/claude/" },
        platform: "linux",
        homeDir: "/home/u",
      }),
    ).toEqual({ kind: "ok", value: "/etc/claude/settings.json" });
  });

  it("ignores an empty CLAUDE_CONFIG_DIR", () => {
    expect(
      claudeSettingsPath({ env: { CLAUDE_CONFIG_DIR: "" }, platform: "linux", homeDir: "/h" }),
    ).toEqual({ kind: "ok", value: "/h/.claude/settings.json" });
  });

  it("refuses a relative CLAUDE_CONFIG_DIR", () => {
    expect(
      claudeSettingsPath({ env: { CLAUDE_CONFIG_DIR: "cfg" }, platform: "linux", homeDir: "/h" }),
    ).toEqual({ kind: "error", error: { kind: "relative-claude-config-dir", value: "cfg" } });
  });

  it("needs a home directory when CLAUDE_CONFIG_DIR is not set", () => {
    expect(claudeSettingsPath({ env: {}, platform: "linux", homeDir: undefined })).toEqual({
      kind: "error",
      error: { kind: "no-home-dir" },
    });
    expect(claudeSettingsPath({ env: {}, platform: "linux", homeDir: "rel" })).toEqual({
      kind: "error",
      error: { kind: "no-home-dir" },
    });
  });

  it("joins Windows paths with backslashes", () => {
    expect(claudeSettingsPath({ env: {}, platform: "win32", homeDir: "C:\\Users\\u" })).toEqual({
      kind: "ok",
      value: "C:\\Users\\u\\.claude\\settings.json",
    });
  });
});

describe("readHostFile", () => {
  it("reports a missing file, or a missing parent, as missing", () => {
    const dir = tempDir();
    expect(readHostFile(path.join(dir, "settings.json"))).toEqual({
      kind: "ok",
      value: { kind: "missing" },
    });
    fs.writeFileSync(path.join(dir, "file"), "x");
    expect(readHostFile(path.join(dir, "file", "settings.json"))).toEqual({
      kind: "ok",
      value: { kind: "missing" },
    });
  });

  posixOnly("returns the text and the permission bits", () => {
    const file = path.join(tempDir(), "settings.json");
    fs.writeFileSync(file, "{}\n");
    fs.chmodSync(file, 0o640);
    expect(readHostFile(file)).toEqual({
      kind: "ok",
      value: { kind: "text", text: "{}\n", mode: 0o640 },
    });
  });

  it("refuses a directory", () => {
    const dir = tempDir();
    expect(readHostFile(dir)).toEqual({ kind: "error", error: { kind: "not-a-file", path: dir } });
  });

  it("refuses a file over 1 MiB", () => {
    const file = path.join(tempDir(), "settings.json");
    fs.writeFileSync(file, " ".repeat(MAX_HOST_SETTINGS_BYTES + 1));
    expect(readHostFile(file)).toEqual({
      kind: "error",
      error: { kind: "too-large", path: file, maxBytes: MAX_HOST_SETTINGS_BYTES },
    });
  });

  it("reads a file of exactly 1 MiB", () => {
    const file = path.join(tempDir(), "settings.json");
    fs.writeFileSync(file, " ".repeat(MAX_HOST_SETTINGS_BYTES));
    expect(readHostFile(file)).toMatchObject({ kind: "ok", value: { kind: "text" } });
  });

  it("refuses bytes that are not UTF-8", () => {
    const file = path.join(tempDir(), "settings.json");
    fs.writeFileSync(file, Buffer.from([0x7b, 0xff, 0x7d]));
    expect(readHostFile(file)).toEqual({ kind: "error", error: { kind: "not-utf8", path: file } });
  });

  posixOnly("reports a file it may not read", (context) => {
    // Permission bits do not stop root.
    if (process.getuid?.() === 0) return context.skip();
    const file = path.join(tempDir(), "settings.json");
    fs.writeFileSync(file, "{}");
    fs.chmodSync(file, 0o000);
    expect(readHostFile(file)).toMatchObject({
      kind: "error",
      error: { kind: "io-failed", operation: "open", code: "EACCES" },
    });
  });
});

describe("backupHostFile", () => {
  it("writes the text next to the file with mode 0600", () => {
    const file = path.join(tempDir(), "settings.json");
    const outcome = backupHostFile(file, "old", "2026-11-26T10-09-00-000Z");
    expect(outcome).toEqual({
      kind: "ok",
      value: `${file}.lomet-backup-2026-11-26T10-09-00-000Z`,
    });
    if (outcome.kind !== "ok") return;
    expect(fs.readFileSync(outcome.value, "utf8")).toBe("old");
    if (process.platform !== "win32") expect(fs.statSync(outcome.value).mode & 0o777).toBe(0o600);
  });

  it("never replaces an earlier backup made at the same moment", () => {
    const file = path.join(tempDir(), "settings.json");
    const first = backupHostFile(file, "one", "t");
    const second = backupHostFile(file, "two", "t");
    expect(second).toEqual({ kind: "ok", value: `${file}.lomet-backup-t-2` });
    if (first.kind !== "ok") return;
    expect(fs.readFileSync(first.value, "utf8")).toBe("one");
  });

  it("gives up after nine backups in the same moment", () => {
    const file = path.join(tempDir(), "settings.json");
    for (let index = 0; index < 9; index++) backupHostFile(file, "x", "t");
    expect(backupHostFile(file, "x", "t")).toEqual({
      kind: "error",
      error: { kind: "backup-exists", path: `${file}.lomet-backup-t` },
    });
  });

  it("reports a folder it cannot write to", () => {
    const file = path.join(tempDir(), "missing", "settings.json");
    expect(backupHostFile(file, "x", "t")).toMatchObject({
      kind: "error",
      error: { kind: "io-failed", operation: "open", code: "ENOENT" },
    });
  });
});

describe("writeHostFile", () => {
  posixOnly("creates a missing folder 0700 and a new file 0600", () => {
    const dir = path.join(tempDir(), ".claude");
    const file = path.join(dir, "settings.json");
    expect(writeHostFile(file, "{}\n", "linux", undefined)).toEqual({
      kind: "ok",
      value: undefined,
    });
    expect(fs.readFileSync(file, "utf8")).toBe("{}\n");
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  posixOnly("keeps the mode it is given, whatever the umask", () => {
    const file = path.join(tempDir(), "settings.json");
    fs.writeFileSync(file, "{}");
    const previous = process.umask(0o077);
    try {
      writeHostFile(file, "{ }", "linux", 0o644);
    } finally {
      process.umask(previous);
    }
    expect(fs.statSync(file).mode & 0o777).toBe(0o644);
  });

  it("replaces the target of a link and keeps the link", (context) => {
    const dir = tempDir();
    const real = path.join(dir, "dotfiles", "settings.json");
    fs.mkdirSync(path.dirname(real));
    fs.writeFileSync(real, "{}");
    const link = path.join(dir, ".claude", "settings.json");
    if (!trySymlink(real, link)) return context.skip();
    expect(writeHostFile(link, '{"a":1}', process.platform, undefined).kind).toBe("ok");
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(real, "utf8")).toBe('{"a":1}');
    expect(fs.readdirSync(path.dirname(real))).toEqual(["settings.json"]);
  });

  it("reports a parent that is a file", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "blocker"), "x");
    expect(
      writeHostFile(path.join(dir, "blocker", "settings.json"), "{}", "linux", undefined),
    ).toMatchObject({
      kind: "error",
      error: { kind: "io-failed" },
    });
  });

  posixOnly("reports a parent folder it cannot create", (context) => {
    // Permission bits do not stop root.
    if (process.getuid?.() === 0) return context.skip();
    const dir = tempDir();
    fs.chmodSync(dir, 0o500);
    try {
      expect(
        writeHostFile(path.join(dir, ".claude", "settings.json"), "{}", "linux", undefined),
      ).toMatchObject({ kind: "error", error: { kind: "io-failed", operation: "mkdir" } });
    } finally {
      fs.chmodSync(dir, 0o700);
    }
  });
});

describe("hostRealPath", () => {
  it("resolves a link to the file it names", (context) => {
    const dir = tempDir();
    const real = path.join(dir, "real-node");
    fs.writeFileSync(real, "");
    const link = path.join(dir, "bin", "node");
    if (!trySymlink(real, link)) return context.skip();
    expect(hostRealPath(link)).toEqual({ kind: "ok", value: real });
  });

  it("returns an io-failed error for a path that does not exist, instead of throwing", () => {
    const missing = path.join(tempDir(), "missing", "node");
    expect(hostRealPath(missing)).toEqual({
      kind: "error",
      error: { kind: "io-failed", operation: "stat", code: "ENOENT", path: missing },
    });
  });
});
