// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet project` at a real terminal (python3 pty, POSIX only): answers
// typed ahead or pasted arrive in one write, and every question still gets
// its own line, in order.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { builtCliPath } from "./cli-path.js";

const HELPER = path.resolve("test/e2e/pty_run.py");
const POSIX = process.platform !== "win32";

const base = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), "lomet-e2e-project-pty-")),
);
const home = path.join(base, "home");
const dataDir = path.join(home, ".lomet");

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

function python3(): string | undefined {
  for (const command of ["python3", "python"]) {
    const probe = spawnSync(command, ["-c", "import pty, sys; sys.exit(0)"], { encoding: "utf8" });
    if (probe.status === 0) return command;
  }
  return undefined;
}

/** Runs `lomet project` in `folder` and writes `answers` once `after` is on the screen. */
function runProjectAtTerminal(
  folder: string,
  answers: string,
  after: string,
): { status: number | null; stdout: string; stderr: string } {
  const interpreter = python3();
  if (interpreter === undefined) throw new Error("python3 with the pty module is required");
  const result = spawnSync(interpreter, [HELPER, process.execPath, builtCliPath(), "project"], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      LOMET_HOME: dataDir,
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
      TERM: "xterm-256color",
      NO_COLOR: "1",
      LOMET_PTY_CWD: folder,
      LOMET_PTY_TIMEOUT: "5",
      LOMET_PTY_INPUT: answers,
      LOMET_PTY_INPUT_AFTER: after,
    },
    timeout: 15_000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe.skipIf(!POSIX)("lomet project at a terminal", () => {
  it.each([
    ["typed ahead, before the first question", "New project in"],
    ["pasted at the first question", "Name (press Enter"],
  ])("answers every question in order when all answers arrive in one write, %s", (_, after) => {
    const folder = path.join(home, "Work", after.startsWith("New") ? "typed-ahead" : "pasted");
    fs.mkdirSync(folder, { recursive: true });
    const name = after.startsWith("New") ? "Typed Ahead" : "Pasted";

    const run = runProjectAtTerminal(folder, `${name}\nn\nAcme, Globex\n`, after);

    expect(run.stderr).not.toContain("TIMEOUT");
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(`Done. ${name} is ready.`);
    expect(run.stdout).toContain("Private words: 3 (the project name is always included)");
  });

  it("keeps a Thai project name typed at the terminal as it was typed", () => {
    const folder = path.join(home, "Work", "thai");
    fs.mkdirSync(folder, { recursive: true });

    const run = runProjectAtTerminal(folder, "ทดสอบ\nn\nAcme\n", "Name (press Enter");

    expect(run.stderr).not.toContain("TIMEOUT");
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("Done. ทดสอบ is ready.");
    const listed = spawnSync(process.execPath, [builtCliPath(), "project", "list"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: home, LOMET_HOME: dataDir, NO_COLOR: "1" },
    });
    expect(listed.stdout).toContain("ทดสอบ");
    expect(listed.stdout).not.toContain("\uFFFD");
  });
});
