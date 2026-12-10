// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The OSC 11 query must not leave stdin referenced, or the process hangs
// after it has already printed its report. These cases spawn the built CLI
// under a real PTY (python3 pty), skip on Windows where Lomet never queries,
// and fail if the child is still running after 1 second.

import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { builtCliPath } from "./cli-path.js";
import { fixtureRoot, removeRoot, TODAY } from "./helpers.js";

const HELPER = path.resolve("test/e2e/pty_run.py");
const LIGHT_REPLY = "\u001b]11;rgb:ffff/ffff/ffff\u001b\\";

const POSIX = process.platform !== "win32";

function python3(): string | undefined {
  for (const command of ["python3", "python"]) {
    const probe = spawnSync(command, ["-c", "import pty, sys; sys.exit(0)"], { encoding: "utf8" });
    if (probe.status === 0) return command;
  }
  return undefined;
}

function ptyEnv(options: {
  readonly cwd: string;
  readonly columns?: number;
  readonly reply?: string;
  readonly timeoutSec?: number;
}): Record<string, string> {
  const pathValue = process.env.PATH ?? "";
  const home = process.env.HOME ?? "";
  return {
    PATH: pathValue,
    HOME: home,
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    LOMET_PTY_CWD: options.cwd,
    LOMET_PTY_COLS: String(options.columns ?? 80),
    LOMET_PTY_TIMEOUT: String(options.timeoutSec ?? 2),
    LOMET_PTY_REPLY: options.reply ?? "",
  };
}

function runPty(
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly columns?: number;
    readonly reply?: string;
    readonly env?: Readonly<Record<string, string>>;
  },
): { status: number | null; stdout: string; stderr: string } {
  const interpreter = python3();
  if (interpreter === undefined) throw new Error("python3 with the pty module is required");
  const result = spawnSync(interpreter, [HELPER, process.execPath, builtCliPath(), ...args], {
    encoding: "utf8",
    env: { ...ptyEnv(options), ...options.env },
    timeout: 15_000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe.skipIf(!POSIX)("OSC 11 query does not hang the process", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) removeRoot(root);
  });

  it("exits after a check when the terminal sends no reply", () => {
    const cwd = fixtureRoot("wrong");
    roots.push(cwd);
    const started = Date.now();
    const run = runPty(["check", "--today", TODAY], { cwd });
    expect(run.stderr).not.toContain("TIMEOUT");
    expect(run.status).toBe(1);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(run.stdout).toContain("Tenu spotted 5 stale facts.");
  });

  it("exits after a check when the terminal replies with a light background", () => {
    const cwd = fixtureRoot("wrong");
    roots.push(cwd);
    const started = Date.now();
    const run = runPty(["check", "--today", TODAY], { cwd, reply: LIGHT_REPLY });
    expect(run.stderr).not.toContain("TIMEOUT");
    expect(run.status).toBe(1);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(run.stdout).toContain("Tenu spotted 5 stale facts.");
  });

  it("does not query for check --help and exits", () => {
    const cwd = fixtureRoot("wrong");
    roots.push(cwd);
    const started = Date.now();
    const run = runPty(["check", "--help"], { cwd });
    expect(run.stderr).not.toContain("TIMEOUT");
    expect(run.status).toBe(0);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(run.stdout).not.toContain("]11;?");
    expect(run.stdout).toContain("Usage:");
  });

  it("does not query for lomet --help and exits", () => {
    const cwd = fixtureRoot("wrong");
    roots.push(cwd);
    const started = Date.now();
    const run = runPty(["--help"], { cwd });
    expect(run.stderr).not.toContain("TIMEOUT");
    expect(run.status).toBe(0);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(run.stdout).not.toContain("]11;?");
    expect(run.stdout).toContain("Usage:");
  });

  it("exits for check --quiet when the terminal sends no reply", () => {
    const cwd = fixtureRoot("wrong");
    roots.push(cwd);
    const started = Date.now();
    const run = runPty(["check", "--today", TODAY, "--quiet"], { cwd });
    expect(run.stderr).not.toContain("TIMEOUT");
    expect(run.status).toBe(1);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
