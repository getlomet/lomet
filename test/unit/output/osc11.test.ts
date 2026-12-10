// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import {
  OSC11_QUERY,
  parseOsc11Reply,
  queryBackgroundAsync,
  relativeLuminance,
  shouldQueryBackground,
  themeFromRgb,
} from "../../../src/output/osc11.js";

describe("parseOsc11Reply", () => {
  it("reads a ST-terminated 16-bit reply", () => {
    expect(parseOsc11Reply("\u001b]11;rgb:ffff/ffff/ffff\u001b\\")).toEqual({
      red: 1,
      green: 1,
      blue: 1,
    });
  });

  it("reads a BEL-terminated 8-bit reply", () => {
    expect(parseOsc11Reply("\u001b]11;rgb:00/00/00\u0007")).toEqual({
      red: 0,
      green: 0,
      blue: 0,
    });
  });

  it("ignores noise before the reply", () => {
    const rgb = parseOsc11Reply("junk\u001b]11;rgb:8080/0000/0000\u001b\\more");
    expect(rgb?.red).toBeCloseTo(0x8080 / 0xffff);
  });

  it("returns undefined when the reply is missing or incomplete", () => {
    expect(parseOsc11Reply("")).toBeUndefined();
    expect(parseOsc11Reply("\u001b]11;rgb:ffff/ffff/ffff")).toBeUndefined();
    expect(parseOsc11Reply("\u001b]11;rgb:zzzz/0000/0000\u0007")).toBeUndefined();
  });
});

describe("themeFromRgb", () => {
  it("picks light when luminance is above 0.5", () => {
    expect(themeFromRgb({ red: 1, green: 1, blue: 1 })).toBe("light");
    expect(relativeLuminance(1, 1, 1)).toBeCloseTo(1);
  });

  it("picks dark when luminance is 0.5 or below", () => {
    expect(themeFromRgb({ red: 0, green: 0, blue: 0 })).toBe("dark");
    expect(themeFromRgb({ red: 0.2, green: 0.2, blue: 0.2 })).toBe("dark");
  });
});

describe("shouldQueryBackground", () => {
  const ok = {
    isTTY: true,
    isStdinTTY: true,
    platform: "darwin",
    term: "xterm-256color",
    ci: false,
  };

  it("allows a POSIX interactive terminal", () => {
    expect(shouldQueryBackground(ok)).toBe(true);
    expect(shouldQueryBackground({ ...ok, platform: "linux" })).toBe(true);
  });

  it("skips pipes, CI, Windows and TERM=dumb", () => {
    expect(shouldQueryBackground({ ...ok, isTTY: false })).toBe(false);
    expect(shouldQueryBackground({ ...ok, isStdinTTY: false })).toBe(false);
    expect(shouldQueryBackground({ ...ok, ci: true })).toBe(false);
    expect(shouldQueryBackground({ ...ok, platform: "win32" })).toBe(false);
    expect(shouldQueryBackground({ ...ok, term: "dumb" })).toBe(false);
  });
});

class FakeStdin extends EventEmitter {
  readonly calls: string[] = [];
  isRaw = false;

  setRawMode(mode: boolean): void {
    this.isRaw = mode;
    this.calls.push(`raw:${String(mode)}`);
  }

  resume(): void {
    this.calls.push("resume");
  }

  pause(): void {
    this.calls.push("pause");
  }

  unref(): void {
    this.calls.push("unref");
  }
}

function expectReleased(stdin: FakeStdin): void {
  expect(stdin.isRaw).toBe(false);
  expect(stdin.calls).toContain("raw:false");
  expect(stdin.calls).toContain("pause");
  expect(stdin.calls).toContain("unref");
  expect(stdin.listenerCount("data")).toBe(0);
}

describe("queryBackgroundAsync", () => {
  it("parses a reply and always releases stdin", async () => {
    const stdin = new FakeStdin();
    const writes: string[] = [];
    const pending = queryBackgroundAsync(stdin, (text) => writes.push(text), 200);
    expect(writes).toEqual([OSC11_QUERY]);
    expect(stdin.calls).toContain("raw:true");
    expect(stdin.calls).toContain("resume");
    stdin.emit("data", "\u001b]11;rgb:ffff/ffff/ffff\u001b\\");
    await expect(pending).resolves.toBe("light");
    expectReleased(stdin);
  });

  it("returns undefined on timeout and still releases stdin", async () => {
    const stdin = new FakeStdin();
    await expect(queryBackgroundAsync(stdin, () => undefined, 20)).resolves.toBeUndefined();
    expectReleased(stdin);
  });

  it("returns undefined and releases stdin when writing throws", async () => {
    const stdin = new FakeStdin();
    await expect(
      queryBackgroundAsync(
        stdin,
        () => {
          throw new Error("device gone");
        },
        200,
      ),
    ).resolves.toBeUndefined();
    expectReleased(stdin);
  });
});
