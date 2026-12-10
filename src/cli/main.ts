// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Entry point and the only module that touches `process` (docs/architecture.md section
// 3). It builds the Environment, runs the CLI, writes the streams and sets
// process.exitCode. It never calls process.exit, so pending writes to a pipe
// are flushed before Node exits. The exception is `lomet mcp` after a
// failure, which exits once its output is flushed or after 2 s.

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import { fileURLToPath } from "node:url";
import { hostRealPath } from "../fs/host-config.js";
import type { LometInvocation } from "../install/claude-code.js";
import { usableTimeZone } from "../memory/ask-back.js";
import { queryBackgroundAsync } from "../output/osc11.js";
import { shouldQueryTheme, type Environment } from "../output/env.js";
import type { Theme } from "../output/tokens.js";
import { createSearchSegmenter, type SegmenterSource } from "../search/segment.js";
import { loadSqlite } from "../store/db.js";
import { runCli, type CliOutput } from "./app.js";
import { parseCommandLine } from "./args.js";
import type { MemoryRuntime } from "./ask.js";
import { HOOK_INPUT_MAX_BYTES, type HookStdin } from "../hooks/input.js";
import { HOOK_BUSY_TIMEOUT_MS, hookCrashOutput, runHookCommand, type HookEvent } from "./hook.js";
import { runMcpCommand } from "./mcp-command.js";
import { toolErrorLines } from "../messages.js";
import { createLineReader, type ChunkRead } from "./line-reader.js";
import { eventChunks } from "./event-chunks.js";
import {
  createConsoleChunkReader,
  runConsoleThread,
  startConsoleThread,
} from "./console-reader.js";
import { installSqliteWarningFilter } from "./warnings.js";

// First statement of the entry module. No module in the static import graph
// loads node:sqlite; store/db loads it with a literal import() when main()
// opens the store, which is always after this line (memory-design A1).
installSqliteWarningFilter(process);

function randomBytes(length: number): Uint8Array {
  return new Uint8Array(crypto.randomBytes(length));
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function internalError(error: unknown): CliOutput {
  const lines = [...toolErrorLines({ code: "internal" })];
  if (process.env.LOMET_DEBUG === "1") {
    lines.push(errorText(error));
  }
  return { stdout: "", stderr: `${lines.join("\n")}\n`, exitCode: 2 };
}

/**
 * The user's home directory, or undefined when there is none: os.homedir()
 * throws when the OS has no home for the user, and may return "". Callers
 * turn undefined into a typed outcome (the hook reports "data-dir").
 */
function homeDirectory(): string | undefined {
  let home: string;
  try {
    home = os.homedir();
  } catch {
    // The cause (a uv error naming the missing passwd entry) adds nothing
    // the caller's "no home directory" outcome does not already say.
    return undefined;
  }
  return home === "" ? undefined : home;
}

function processEnvironment(): Environment {
  const homeDir = homeDirectory();
  const interactive = process.stdout.isTTY && process.stdin.isTTY;
  // One reader for every question of the run, so lines typed ahead or
  // pasted together answer the questions in order.
  const nextLine = createLineReader(stdinChunkReader(), MAX_ANSWER_BYTES);
  const askOnTerminal = (prompt: string, output: NodeJS.WriteStream): string | undefined => {
    output.write(prompt);
    return nextLine();
  };
  const readControllingTerminal =
    process.platform === "win32"
      ? (prompt: string) => askOnTerminal(prompt, process.stderr)
      : devTtyReader();
  return {
    env: process.env,
    isTTY: process.stdout.isTTY,
    isStdinTTY: process.stdin.isTTY,
    columns: process.stdout.isTTY ? process.stdout.columns : undefined,
    platform: process.platform,
    ...(homeDir === undefined ? {} : { homeDir }),
    ...(interactive
      ? { ask: (prompt: string) => askOnTerminal(prompt, process.stdout), readControllingTerminal }
      : {}),
    // Offered when stdin is a terminal. The file name for `--confirm-checked`
    // needs only that, so its prompt goes to stderr and shows when stdout is
    // piped. The delete code also needs stdout to be a terminal, since a fresh
    // code follows it (memory-design section 8.6).
    ...(process.stdin.isTTY
      ? { readTerminalLine: (prompt: string) => askOnTerminal(prompt, process.stderr) }
      : {}),
  };
}

const MAX_ANSWER_BYTES = 4096;
const RETRY_WAIT_MS = 20;
/** How long `lomet mcp` waits for its last output to flush before it exits anyway. */
const EXIT_FALLBACK_MS = 2000;

/**
 * The reader of typed answers on stdin. A Windows console is read through
 * the console thread (src/cli/console-reader.ts), so text outside the
 * console code page, such as Thai on a code page 874 console, arrives as
 * typed. Everywhere else, and for piped stdin, the bytes of fd 0 are read
 * as they are.
 */
function stdinChunkReader(): () => ChunkRead {
  if (process.platform !== "win32" || !process.stdin.isTTY) return readTerminalChunk(0);
  return createConsoleChunkReader({
    start: () => startConsoleThread(new URL(import.meta.url), 0, { report: debugCause }),
    fallback: () => readTerminalChunk(0),
    report: debugCause,
  });
}

/**
 * The reader of the confirm code on POSIX: it opens /dev/tty, the process's
 * controlling terminal, on the first prompt and prints and reads there. So
 * stdin, even a terminal, never answers it; a run with no controlling
 * terminal gets undefined, which refuses. A program that holds the terminal
 * (a pty script) can still type the code: this raises the bar, it is not a
 * sandbox (memory-design section 10).
 */
function devTtyReader(): (prompt: string) => string | undefined {
  let terminal: { readonly fd: number; readonly nextLine: () => string | undefined } | undefined;
  return (prompt) => {
    try {
      if (terminal === undefined) {
        const fd = fs.openSync("/dev/tty", "r+");
        terminal = { fd, nextLine: createLineReader(readTerminalChunk(fd), MAX_ANSWER_BYTES) };
      }
      fs.writeSync(terminal.fd, prompt);
    } catch (error) {
      // Undefined is "nothing typed": the command refuses and changes nothing.
      debugCause(error);
      return undefined;
    }
    return terminal.nextLine();
  };
}

function debugCause(error: unknown): void {
  if (process.env.LOMET_DEBUG === "1") process.stderr.write(`${errorText(error)}\n`);
}

/** The stack of an error, for LOMET_DEBUG=1. */
function errorText(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

/**
 * Reads the terminal on `fd` synchronously, so the CLI stays a plain function of its
 * input (memory-design section 8.2). A TTY whose descriptor is in
 * non-blocking mode answers EAGAIN until a key is pressed, so the read waits
 * a little and tries again. Any other read error ends the input, which every
 * question takes as no; with LOMET_DEBUG=1 the cause goes to stderr.
 */
function readTerminalChunk(fd: number): () => ChunkRead {
  const chunk = Buffer.alloc(MAX_ANSWER_BYTES);
  const waitCell = new Int32Array(new SharedArrayBuffer(4));
  return () => {
    for (;;) {
      let count: number;
      try {
        count = fs.readSync(fd, chunk, 0, chunk.length, null);
      } catch (error) {
        const code = error instanceof Error && "code" in error ? error.code : undefined;
        if (code === "EAGAIN") {
          Atomics.wait(waitCell, 0, 0, RETRY_WAIT_MS);
          continue;
        }
        if (code === "EOF") return { kind: "end" };
        debugCause(error);
        return { kind: "failed" };
      }
      // A copy: the chunk buffer is reused by the next read.
      return count === 0
        ? { kind: "end" }
        : { kind: "bytes", bytes: Uint8Array.from(chunk.subarray(0, count)) };
    }
  };
}

// The node binary and this bundle (dist/cli.js), which the ES module loader
// has already resolved through any npm bin link. `lomet install` swaps in
// the node on PATH when it is the same file (src/install/stable-path.ts).
function invocation(): LometInvocation {
  return { nodePath: process.execPath, cliPath: fileURLToPath(import.meta.url) };
}

// The system time zone (from TZ or the OS) sets the local day of the
// ask-back cap. Intl reads it here, in main, like the clock. The card
// commands ignore it. A zone Intl cannot use means UTC on every OS.
async function memoryRuntime(): Promise<MemoryRuntime> {
  const loaded = await loadSqlite();
  return {
    sqlite: loaded.kind === "ok" ? loaded.value : undefined,
    timeZone: usableTimeZone(new Intl.DateTimeFormat().resolvedOptions().timeZone),
    randomBytes,
    // Thai word splitting comes from this Node's ICU; the version is
    // recorded so that a Node upgrade rebuilds the search index.
    segmenter: createSearchSegmenter(segmenterSource()),
  };
}

/**
 * OSC 11 is async (stdin data events plus a 100 ms timer). A synchronous
 * read would block the timeout when the terminal does not reply, and
 * resume()+read() in flowing mode would drop the reply. After the query,
 * stdin is always taken out of raw mode, paused and unref'd so the process
 * can exit.
 */
async function detectBackground(): Promise<Theme | undefined> {
  const stdin = process.stdin;
  if (typeof stdin.setRawMode !== "function") return undefined;
  if (typeof stdin.unref !== "function") return undefined;
  return queryBackgroundAsync(stdin, (text) => {
    process.stdout.write(text);
  });
}

/**
 * Reads stdin to the end, but stops once it holds more than `maxBytes`; the
 * hook then reports the input as too large.
 */
function readStdin(maxBytes: number): Promise<HookStdin> {
  return new Promise((resolve) => {
    let stdin: NodeJS.ReadStream;
    try {
      // The getter opens fd 0 and throws when it is bad or closed.
      stdin = process.stdin;
    } catch {
      resolve({ kind: "unreadable" });
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    const done = (result: HookStdin): void => {
      stdin.removeAllListeners("data");
      stdin.removeAllListeners("end");
      // A late error after destroy() must not become an uncaught exception.
      stdin.removeAllListeners("error");
      stdin.on("error", () => undefined);
      resolve(result);
    };
    stdin.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      total += chunk.length;
      if (total > maxBytes) {
        stdin.destroy();
        done({ kind: "bytes", bytes: Buffer.concat(chunks) });
      }
    });
    stdin.on("end", () => {
      done({ kind: "bytes", bytes: Buffer.concat(chunks) });
    });
    stdin.on("error", () => {
      done({ kind: "unreadable" });
    });
  });
}

/**
 * A hook always exits 0 (memory-design A11): exit 2 from UserPromptSubmit
 * would block the user's prompt. So any throw here becomes the hook's
 * visible failure output, never main's exit 2.
 */
async function runHook(event: HookEvent): Promise<CliOutput> {
  // Claude Code may close the pipe before Lomet writes. No write error may
  // become an uncaught error and a nonzero exit; there is no one to tell.
  process.stdout.on("error", () => undefined);
  process.stderr.on("error", () => undefined);
  try {
    const stdin = await readStdin(HOOK_INPUT_MAX_BYTES);
    const sqlite = await loadSqlite();
    return runHookCommand({
      event,
      stdin,
      env: process.env,
      platform: process.platform,
      homeDir: homeDirectory(),
      sqlite,
      nowMs: () => Date.now(),
      randomBytes,
      busyTimeoutMs: HOOK_BUSY_TIMEOUT_MS,
    });
  } catch (error) {
    return hookCrashOutput(event, error, false, process.env);
  }
}

/** `lomet mcp`: the streams, clock, random source and ICU it needs. */
function runMcp(environment: Environment, meOnly: boolean): Promise<CliOutput> {
  return runMcpCommand({
    environment,
    cwd: process.cwd(),
    meOnly,
    stdio: {
      input: eventChunks(process.stdin),
      write: (text) => {
        process.stdout.write(text);
      },
    },
    writeStderr: (text) => {
      process.stderr.write(text);
    },
    nowMs: () => Date.now(),
    randomBytes,
    segmenterSource: segmenterSource(),
  });
}

/** What this Node offers for Thai search words (src/search/segment.ts). */
function segmenterSource(): SegmenterSource {
  return { segmenter: Intl.Segmenter, icuVersion: process.versions.icu ?? null };
}

/**
 * A reader that stops early (`lomet list | head -1`, `grep -q`) closes the
 * pipe: that EPIPE must not become an uncaught error with a stack trace and
 * exit 1, which `lomet check` uses for "stale fact found". Any other write
 * error, such as a full disk, means the output was not written: exit 2.
 */
function onOutputError(error: Error): void {
  if ("code" in error && error.code === "EPIPE") return;
  process.exitCode = 2;
}

async function main(): Promise<void> {
  let output: CliOutput;
  let serving = false;
  try {
    const argv = process.argv.slice(2);
    const parsed = parseCommandLine(argv);
    if (parsed.kind === "hook") {
      output = await runHook(parsed.event);
      writeOutput(output);
      return;
    }
    process.stdout.on("error", onOutputError);
    process.stderr.on("error", onOutputError);
    const environment = processEnvironment();
    let queryBackground: Environment["queryBackground"];
    if (parsed.kind === "mcp") {
      serving = true;
      output = await runMcp(environment, parsed.meOnly);
      writeServerOutput(output);
      return;
    }
    // Help, init and version need no background query. Honour --theme,
    // LOMET_THEME or COLORFGBG when those commands do pick a theme.
    if (parsed.kind === "check" && shouldQueryTheme(environment, parsed.options)) {
      const theme = await detectBackground();
      if (theme !== undefined) queryBackground = () => theme;
    }
    // Only the memory commands listed here load node:sqlite, after the
    // warning filter above (memory-design A1).
    const memory =
      parsed.kind === "project" ||
      parsed.kind === "now" ||
      parsed.kind === "review" ||
      parsed.kind === "privacy" ||
      parsed.kind === "ask" ||
      parsed.kind === "morning" ||
      parsed.kind === "usage" ||
      parsed.kind === "card" ||
      parsed.kind === "view" ||
      parsed.kind === "where" ||
      parsed.kind === "changes" ||
      parsed.kind === "doctor"
        ? await memoryRuntime()
        : undefined;
    output = runCli({
      argv,
      environment:
        queryBackground === undefined ? environment : { ...environment, queryBackground },
      cwd: process.cwd(),
      today: todayUtc(),
      now: () => new Date(),
      invocation: invocation(),
      pathProbe: { realpath: hostRealPath },
      nodeVersion: process.versions.node,
      ...(memory === undefined ? {} : { memory }),
    });
  } catch (error) {
    // Any throw here is a Lomet bug: report it as exit 2, never as a pass.
    output = internalError(error);
  }
  if (serving) writeServerOutput(output);
  else writeOutput(output);
}

/**
 * `lomet mcp` after the server stops. Claude Desktop's built-in Node.js host
 * keeps the event loop alive, so a server that could not start (a bad
 * config.toml, a newer brain.db, no FTS5) would stay running and never
 * answer: on a failure, flush the output and exit. A normal shutdown only
 * sets the exit code, as every other command does.
 *
 * The host replaces process.stdout.write and may never call the write
 * callback, so a timer exits anyway. It is unref'd: in a plain Node.js
 * process that ends on its own, it never fires.
 */
function writeServerOutput(output: CliOutput): void {
  if (output.exitCode === 0) {
    writeOutput(output);
    return;
  }
  const exit = (): never => process.exit(output.exitCode);
  process.exitCode = output.exitCode;
  setTimeout(exit, EXIT_FALLBACK_MS).unref();
  // Two streams, so stderr does not wait on a stdout callback that may not come.
  let unflushed = 2;
  const flushed = (): void => {
    unflushed -= 1;
    if (unflushed === 0) exit();
  };
  process.stdout.write(output.stdout, flushed);
  process.stderr.write(output.stderr, flushed);
}

function writeOutput(output: CliOutput): void {
  if (output.stderrFirst === true && output.stderr !== "") process.stderr.write(output.stderr);
  if (output.stdout !== "") process.stdout.write(output.stdout);
  if (output.stderrFirst !== true && output.stderr !== "") process.stderr.write(output.stderr);
  process.exitCode = output.exitCode;
}

// In the console thread (src/cli/console-reader.ts) this bundle only serves
// console reads; everywhere else it runs the CLI.
if (!runConsoleThread((listener) => process.once("exit", listener))) void main();
