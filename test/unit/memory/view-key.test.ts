// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The per-machine HMAC key for edited-file fingerprints
// (docs/memory-design.md sections 5 and 8.4). Keys are made only in temp
// dirs.

import { createHmac } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { VIEW_HMAC_KEY_FILE } from "../../../src/fs/data-dir.js";
import { openDataFs, type DataFs } from "../../../src/fs/data-fs.js";
import { viewKeySource, type ViewKeyLoad } from "../../../src/memory/view-key.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-view-key-")));
const onWindows = process.platform === "win32";
let counter = 0;

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

function dataFs(): DataFs {
  counter++;
  const opened = openDataFs(path.join(base, `home-${String(counter)}`), process.platform);
  if (opened.kind !== "ok") throw new Error("data dir");
  return opened.value;
}

function keyPath(files: DataFs): string {
  return path.join(files.dataDir, VIEW_HMAC_KEY_FILE);
}

function filledWith(byte: number): (length: number) => Uint8Array {
  return (length) => new Uint8Array(length).fill(byte);
}

function hmacWith(keyHex: string, text: string): string {
  return createHmac("sha256", Buffer.from(keyHex, "hex")).update(text, "utf8").digest("hex");
}

function loaded(load: ViewKeyLoad) {
  if (load.kind !== "ok") throw new Error(`no key: ${JSON.stringify(load)}`);
  return load.key;
}

describe("the view HMAC key", () => {
  it("is not created by a read", () => {
    const files = dataFs();
    expect(viewKeySource(files).read()).toEqual({ kind: "missing" });
    expect(fs.existsSync(keyPath(files))).toBe(false);
  });

  it("is created on first need as 64 hex characters, 0600, in a 0700 folder", () => {
    const files = dataFs();
    const key = loaded(viewKeySource(files, filledWith(0xab)).readOrCreate());
    expect(fs.readFileSync(keyPath(files), "utf8")).toBe("ab".repeat(32));
    expect(key.hmacHex("we use pnpm here")).toBe(hmacWith("ab".repeat(32), "we use pnpm here"));
    if (!onWindows) {
      expect(fs.statSync(keyPath(files)).mode & 0o777).toBe(0o600);
      expect(fs.statSync(files.dataDir).mode & 0o777).toBe(0o700);
    }
  });

  it("keeps the first key when asked to create it again", () => {
    const files = dataFs();
    const first = loaded(viewKeySource(files, filledWith(1)).readOrCreate());
    const second = loaded(viewKeySource(files, filledWith(2)).readOrCreate());
    expect(second.id).toBe(first.id);
    expect(fs.readFileSync(keyPath(files), "utf8")).toBe("01".repeat(32));
  });

  it("uses a key that is already there as it is", () => {
    const files = dataFs();
    fs.writeFileSync(keyPath(files), "7e".repeat(32));
    const key = loaded(viewKeySource(files, filledWith(0)).readOrCreate());
    expect(key.hmacHex("PIN 4471 here")).toBe(hmacWith("7e".repeat(32), "PIN 4471 here"));
    expect(fs.readFileSync(keyPath(files), "utf8")).toBe("7e".repeat(32));
  });

  it("uses the key another process created between the read and the create", () => {
    const files = dataFs();
    const racing: DataFs = {
      ...files,
      createExclusive: (relPath, text) => {
        // The other process wins the race with its own key.
        files.createExclusive(relPath, "5c".repeat(32));
        return files.createExclusive(relPath, text);
      },
    };
    const key = loaded(viewKeySource(racing, filledWith(9)).readOrCreate());
    expect(key.hmacHex("we use pnpm here")).toBe(hmacWith("5c".repeat(32), "we use pnpm here"));
    expect(fs.readFileSync(keyPath(files), "utf8")).toBe("5c".repeat(32));
  });

  it("gives different key ids to different keys", () => {
    const first = loaded(viewKeySource(dataFs(), filledWith(1)).readOrCreate());
    const second = loaded(viewKeySource(dataFs(), filledWith(2)).readOrCreate());
    expect(first.id).toMatch(/^[0-9a-f]{32}$/);
    expect(first.id).not.toBe(second.id);
  });

  it.each([
    ["too short (a crash or a hand edit)", "ab".repeat(16)],
    ["too long", "ab".repeat(33)],
    ["with a newline", `${"ab".repeat(32)}\n`],
    ["upper case", "AB".repeat(32)],
    ["not hex", "zz".repeat(32)],
    ["empty", ""],
  ])("is unavailable, and never replaced, when the file is %s", (_label, text) => {
    const files = dataFs();
    fs.writeFileSync(keyPath(files), text);
    const source = viewKeySource(files, filledWith(3));
    expect(source.read().kind).toBe("unavailable");
    expect(source.readOrCreate().kind).toBe("unavailable");
    expect(fs.readFileSync(keyPath(files), "utf8")).toBe(text);
  });

  it("is unavailable, and never replaced, when the file is not UTF-8", () => {
    const files = dataFs();
    fs.writeFileSync(keyPath(files), Buffer.from([0xff, 0xfe, 0x00]));
    expect(viewKeySource(files, filledWith(3)).readOrCreate().kind).toBe("unavailable");
    expect(fs.readFileSync(keyPath(files))).toEqual(Buffer.from([0xff, 0xfe, 0x00]));
  });

  it("is unavailable when a folder is where the key goes", () => {
    const files = dataFs();
    fs.mkdirSync(keyPath(files));
    expect(viewKeySource(files, filledWith(3)).readOrCreate().kind).toBe("unavailable");
    expect(fs.statSync(keyPath(files)).isDirectory()).toBe(true);
  });

  it.skipIf(onWindows)("is unavailable when the key is a link, even to a good key", () => {
    const files = dataFs();
    const elsewhere = path.join(files.dataDir, "elsewhere");
    fs.writeFileSync(elsewhere, "ab".repeat(32));
    fs.symlinkSync(elsewhere, keyPath(files));
    expect(viewKeySource(files, filledWith(3)).readOrCreate().kind).toBe("unavailable");
  });

  it.skipIf(onWindows || process.getuid?.() === 0)(
    "is unavailable when Lomet may not read the key file",
    () => {
      const files = dataFs();
      fs.writeFileSync(keyPath(files), "ab".repeat(32), { mode: 0o000 });
      expect(viewKeySource(files, filledWith(3)).readOrCreate().kind).toBe("unavailable");
      fs.chmodSync(keyPath(files), 0o600);
      expect(fs.readFileSync(keyPath(files), "utf8")).toBe("ab".repeat(32));
    },
  );

  it("is unavailable when it cannot be created", () => {
    const files = dataFs();
    const failing: DataFs = {
      ...files,
      createExclusive: () => ({
        kind: "error",
        error: { kind: "io-failed", operation: "open", code: "EROFS", path: keyPath(files) },
      }),
    };
    expect(viewKeySource(failing, filledWith(3)).readOrCreate()).toMatchObject({
      kind: "unavailable",
      cause: { kind: "io-failed", code: "EROFS" },
    });
  });

  it("throws when the random source gives the wrong number of bytes", () => {
    expect(() => viewKeySource(dataFs(), () => new Uint8Array(4)).readOrCreate()).toThrow();
  });
});
