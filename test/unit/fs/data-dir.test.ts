// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import { resolveDataDir } from "../../../src/fs/data-dir.js";

describe("resolveDataDir", () => {
  it("resolves the data dir from LOMET_HOME before the home directory", () => {
    const resolved = resolveDataDir({
      env: { LOMET_HOME: "/srv/lomet-data" },
      platform: "linux",
      homeDir: "/home/win",
    });
    expect(resolved).toEqual({ kind: "ok", value: "/srv/lomet-data" });
  });

  it("uses .lomet in the home directory when LOMET_HOME is unset", () => {
    const resolved = resolveDataDir({ env: {}, platform: "linux", homeDir: "/home/win" });
    expect(resolved).toEqual({ kind: "ok", value: "/home/win/.lomet" });
  });

  it("treats an empty LOMET_HOME as unset", () => {
    const resolved = resolveDataDir({
      env: { LOMET_HOME: "" },
      platform: "darwin",
      homeDir: "/Users/win",
    });
    expect(resolved).toEqual({ kind: "ok", value: "/Users/win/.lomet" });
  });

  it("uses Windows path rules on win32", () => {
    const resolved = resolveDataDir({ env: {}, platform: "win32", homeDir: "C:\\Users\\win" });
    expect(resolved).toEqual({ kind: "ok", value: "C:\\Users\\win\\.lomet" });
  });

  it("accepts an absolute Windows LOMET_HOME", () => {
    const resolved = resolveDataDir({
      env: { LOMET_HOME: "D:/lomet/../data" },
      platform: "win32",
      homeDir: "C:\\Users\\win",
    });
    expect(resolved).toEqual({ kind: "ok", value: "D:\\data" });
  });

  it("accepts a UNC LOMET_HOME on win32", () => {
    const resolved = resolveDataDir({
      env: { LOMET_HOME: "\\\\server\\share\\lomet" },
      platform: "win32",
      homeDir: undefined,
    });
    expect(resolved).toEqual({ kind: "ok", value: "\\\\server\\share\\lomet" });
  });

  it("refuses a Windows LOMET_HOME without a drive letter or UNC root", () => {
    for (const value of ["\\data", "/data", "C:data"]) {
      const resolved = resolveDataDir({
        env: { LOMET_HOME: value },
        platform: "win32",
        homeDir: "C:\\Users\\win",
      });
      expect(resolved).toEqual({ kind: "error", error: { kind: "relative-lomet-home", value } });
    }
  });

  it("checks a 100000-char Windows LOMET_HOME in under 250 ms", () => {
    const value = "\\".repeat(100_000);
    const started = performance.now();
    const resolved = resolveDataDir({
      env: { LOMET_HOME: value },
      platform: "win32",
      homeDir: undefined,
    });
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
    expect(resolved.kind).toBe("error");
  });

  it("refuses a relative LOMET_HOME", () => {
    const resolved = resolveDataDir({
      env: { LOMET_HOME: "data/lomet" },
      platform: "linux",
      homeDir: "/home/win",
    });
    expect(resolved).toEqual({
      kind: "error",
      error: { kind: "relative-lomet-home", value: "data/lomet" },
    });
  });

  it("reports a missing home directory when LOMET_HOME is unset", () => {
    expect(resolveDataDir({ env: {}, platform: "linux", homeDir: undefined })).toEqual({
      kind: "error",
      error: { kind: "no-home-dir" },
    });
    expect(resolveDataDir({ env: {}, platform: "linux", homeDir: "relative" })).toEqual({
      kind: "error",
      error: { kind: "no-home-dir" },
    });
  });
});
