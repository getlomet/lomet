// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Runs the built CLI at a pseudo terminal (python3 pty, POSIX only), for the
// commands only a person at the keyboard may run (memory-design section 10):
// `lomet review`, `lomet approve`, `lomet project create`, `lomet project
// secret`. The answers arrive in one write once `after` is on the screen;
// the line reader takes them in order. stdout and stderr share the
// terminal, so the output holds both, with CRLF made LF.

import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { builtCliPath } from "./cli-path.js";

const HELPER = path.resolve("test/e2e/pty_run.py");

export const POSIX = process.platform !== "win32";

export function python3(): string | undefined {
  for (const command of ["python3", "python"]) {
    const probe = spawnSync(command, ["-c", "import pty, sys; sys.exit(0)"], { encoding: "utf8" });
    if (probe.status === 0) return command;
  }
  return undefined;
}

export interface TerminalRun {
  readonly status: number | null;
  /** Everything the terminal showed: prompts, echoed answers, stdout and stderr. */
  readonly output: string;
  /** The helper's own stderr: `TIMEOUT` when the command did not end. */
  readonly helperStderr: string;
}

export function runAtTerminal(
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
    /** Typed in one write once `after` shows; nothing is typed without it. */
    readonly input?: string;
    readonly after?: string;
    /** The answer to the confirm code prompt: the code shown, or a fixed line. None by default. */
    readonly code?: "shown" | { readonly typed: string };
    /** Typed right after the code. */
    readonly afterCode?: string;
  },
): TerminalRun {
  const interpreter = python3();
  if (interpreter === undefined) throw new Error("python3 with the pty module is required");
  const result = spawnSync(interpreter, [HELPER, process.execPath, builtCliPath(), ...args], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
      TERM: "xterm-256color",
      NO_COLOR: "1",
      ...options.env,
      LOMET_PTY_CWD: options.cwd,
      LOMET_PTY_TIMEOUT: "8",
      LOMET_PTY_INPUT: options.input ?? "",
      LOMET_PTY_INPUT_AFTER: options.after ?? "",
      LOMET_PTY_CODE:
        options.code === undefined ? "" : options.code === "shown" ? "shown" : options.code.typed,
      LOMET_PTY_AFTER_CODE: options.afterCode ?? "",
    },
    timeout: 20_000,
  });
  return {
    status: result.status,
    output: result.stdout.replaceAll("\r\n", "\n"),
    helperStderr: result.stderr,
  };
}
