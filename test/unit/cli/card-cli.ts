// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Runs card commands through runCli against a temp LOMET_HOME, with an
// injected clock and a seeded random source. Nothing reads the real clock,
// the real home directory or a terminal.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runCli, type CliInput, type CliOutput } from "../../../src/cli/app.js";
import { createUlidFactory } from "../../../src/core/ulid.js";
import type { WriteContext } from "../../../src/memory/remember.js";
import { openDatabase, type Database } from "../../../src/store/db.js";
import { icuSegmenter } from "../search/test-segmenter.js";
import { sqlite, sqliteWithoutFts5 } from "../store/sqlite.js";

/** 2026-11-26T03:00:00.000Z */
export const START_MS = Date.UTC(2026, 10, 26, 3, 0, 0);
export const MINUTE_MS = 60 * 1000;

/** A ULID as the CLI prints it. */
export const ID = "[0-9A-HJKMNP-TV-Z]{26}";

export interface CardCli {
  readonly home: string;
  readonly dataDir: string;
  run(argv: readonly string[], options?: RunOptions): CliOutput;
  /** Runs and fails the test unless the exit code is 0; returns stdout. */
  ok(argv: readonly string[], options?: RunOptions): string;
  /** The first card id in a command's stdout. */
  idIn(stdout: string): string;
  /** The undo op id in a command's stdout. */
  opIn(stdout: string): string;
  advance(ms: number): void;
  /** A second connection to brain.db, for checks and for holding a reader. */
  openDatabase(): Database;
  /** A write context on a second connection, for what MCP clients write. */
  libraryContext(): WriteContext;
  close(): void;
}

export interface RunOptions {
  /** Answers for a terminal; each call to ask returns the next one. */
  readonly answers?: readonly (string | undefined)[];
  /** Receives each question as it is asked. */
  readonly asked?: string[];
  /** Runs at each question, before the answer is returned (a change made meanwhile). */
  readonly whileAsked?: (index: number) => void;
  /**
   * Lines typed at the delete code prompt; each read returns the next one.
   * Setting it makes stdin and stdout a terminal unless `stdinTTY` or
   * `stdoutTTY` says otherwise; the confirm code that follows a matching
   * delete code is typed as `code` says.
   */
  readonly typed?: readonly (string | undefined)[];
  /** Receives each delete code prompt as it is shown. */
  readonly prompted?: string[];
  /** Runs at each terminal prompt, before the typed line is returned (a change made meanwhile). */
  readonly whilePrompted?: () => void;
  /**
   * What is typed at the confirm code prompt of a terminal run: the code
   * shown (the default), a fixed line, or the end of input (undefined).
   * `none` leaves out the controlling terminal reader.
   */
  readonly code?:
    | { readonly kind: "shown" }
    | { readonly kind: "typed"; readonly line: string | undefined }
    | { readonly kind: "none" };
  /** Receives each confirm code prompt as it is shown. */
  readonly codePrompts?: string[];
  /** Runs at each confirm code prompt, before the code is typed (a change made meanwhile). */
  readonly whileCodePrompted?: () => void;
  /** Overrides whether stdin is a terminal. */
  readonly stdinTTY?: boolean;
  /** With `typed`: false runs with stdout piped. */
  readonly stdoutTTY?: boolean;
  readonly env?: Readonly<Record<string, string>>;
  /** The working folder; the temp home when left out. */
  readonly cwd?: string;
  /** Runs as on a Node without node:sqlite. */
  readonly noSqlite?: boolean;
  /** Runs as on Node 22.13 to 22.15: node:sqlite without FTS5. */
  readonly noFts5?: boolean;
}

export function cardCli(): CardCli {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-cards-")));
  const dataDir = path.join(home, ".lomet");
  let nowMs = START_MS;
  let seed = 0;
  const randomBytes = (length: number): Uint8Array =>
    Uint8Array.from({ length }, (_, index) => (seed++ * 7 + index * 13) % 256);
  const databases: Database[] = [];

  const run = (argv: readonly string[], options: RunOptions = {}): CliOutput => {
    const answers = [...(options.answers ?? [])];
    let questions = 0;
    const typed = options.typed === undefined ? undefined : [...options.typed];
    const terminal =
      options.answers !== undefined ||
      (typed !== undefined && options.stdinTTY !== false && options.stdoutTTY !== false);
    const input: CliInput = {
      argv,
      environment: {
        env: { LOMET_HOME: dataDir, ...options.env },
        isTTY: terminal,
        isStdinTTY: options.stdinTTY ?? (terminal || typed !== undefined),
        ...(typed === undefined
          ? {}
          : {
              readTerminalLine: (prompt: string) => {
                options.prompted?.push(prompt);
                options.whilePrompted?.();
                return typed.shift();
              },
            }),
        columns: undefined,
        platform: process.platform,
        homeDir: home,
        ...(terminal
          ? {
              ask: (prompt: string) => {
                options.asked?.push(prompt);
                options.whileAsked?.(questions++);
                return answers.shift();
              },
            }
          : {}),
        ...(terminal && options.code?.kind !== "none"
          ? {
              readControllingTerminal: codeTyper(
                options.code,
                options.codePrompts,
                options.whileCodePrompted,
              ),
            }
          : {}),
      },
      cwd: options.cwd ?? home,
      today: "2026-11-26",
      now: () => new Date(nowMs),
      invocation: { nodePath: "/usr/bin/node", cliPath: "/opt/lomet/dist/cli.js" },
      memory: {
        sqlite:
          options.noSqlite === true
            ? undefined
            : options.noFts5 === true
              ? sqliteWithoutFts5
              : sqlite,
        timeZone: "UTC",
        randomBytes,
        segmenter: icuSegmenter,
      },
    };
    return runCli(input);
  };

  const first = (stdout: string, pattern: RegExp, what: string): string => {
    const found = pattern.exec(stdout)?.[1];
    if (found === undefined) throw new Error(`no ${what} in:\n${stdout}`);
    return found;
  };

  const openSecond = (): Database => {
    const opened = openDatabase(sqlite, { kind: "file", path: path.join(dataDir, "brain.db") });
    if (opened.kind !== "ok") throw new Error(`open failed: ${JSON.stringify(opened)}`);
    databases.push(opened.value);
    return opened.value;
  };

  return {
    home,
    dataDir,
    run,
    libraryContext: () => ({
      database: openSecond(),
      nowMs: () => nowMs,
      newId: createUlidFactory({ nowMs: () => nowMs, randomBytes }),
      segmenter: icuSegmenter,
    }),
    ok: (argv, options) => {
      const output = run(argv, options);
      if (output.exitCode !== 0) {
        throw new Error(
          `lomet ${argv.join(" ")} exited ${String(output.exitCode)}:\n${output.stderr}`,
        );
      }
      return output.stdout;
    },
    // `lomet remember` in a pipe prints one key=value line (`card=<id>`).
    idIn: (stdout) => first(stdout, new RegExp(`(?:(?:card|rule) |card=)(${ID})`, "u"), "card id"),
    opIn: (stdout) => first(stdout, new RegExp(`lomet undo (${ID})`, "u"), "undo id"),
    advance: (ms) => {
      nowMs += ms;
    },
    openDatabase: openSecond,
    close: () => {
      for (const database of databases.splice(0)) database.close();
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

/** The code a confirm prompt shows (`Type <code> to ...`). */
export const SHOWN_CODE = /Type ([A-Z2-9]{5}) to /u;

/**
 * A controlling terminal reader for tests: each prompt goes to `prompts`,
 * and the answer is the code the prompt shows, or `code`'s fixed line.
 */
export function codeTyper(
  code:
    | { readonly kind: "shown" }
    | { readonly kind: "typed"; readonly line: string | undefined }
    | undefined,
  prompts: string[] | undefined,
  whilePrompted?: () => void,
): (prompt: string) => string | undefined {
  return (prompt) => {
    prompts?.push(prompt);
    whilePrompted?.();
    if (code?.kind === "typed") return code.line;
    const shown = SHOWN_CODE.exec(prompt)?.[1];
    if (shown === undefined) throw new Error(`no code in the prompt:\n${prompt}`);
    return shown;
  };
}
