// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The answers typed at a Windows console. There a synchronous read of fd 0
// is ReadFile, which returns the typed text in the console input code page
// (874 on a Thai system) instead of UTF-8, so Thai answers were stored as
// U+FFFD. Node reads a console as UTF-16 (ReadConsoleW, turned into UTF-8
// by libuv) only through an async tty stream, while the CLI asks its
// questions synchronously (memory-design section 8.2). So a worker thread
// owns the tty stream, and the main thread blocks in Atomics.wait until the
// worker hands it the next read. The worker runs the same bundle: main.ts
// calls runConsoleThread when it is not the main thread.

import * as tty from "node:tty";
import type { Readable } from "node:stream";
// The one module in src/ allowed to use worker_threads (eslint.config.js,
// docs/architecture.md section 13): the worker runs Lomet's own bundle,
// never code from a repository.
import {
  isMainThread,
  MessageChannel,
  receiveMessageOnPort,
  Worker,
  workerData,
  type MessagePort,
} from "node:worker_threads";
import type { ChunkRead } from "./line-reader.js";

/** What the console thread sends for one read request. */
export type ConsoleReply =
  | { readonly kind: "bytes"; readonly bytes: Uint8Array }
  | { readonly kind: "end" }
  | { readonly kind: "failed"; readonly reason: string }
  /** The console could not be opened as a tty stream at all. */
  | { readonly kind: "unavailable"; readonly reason: string };

const CTRL_Z = 0x1a;

/**
 * One console read as a chunk. Ctrl+Z at the start of a read is the end of
 * input, as ReadFile reports it on a console; ReadConsoleW returns it as a
 * character instead.
 */
export function consoleRead(bytes: Uint8Array): ConsoleReply {
  return bytes[0] === CTRL_Z ? { kind: "end" } : { kind: "bytes", bytes };
}

/**
 * The worker side: returns the function to call for each read request.
 * Each request is answered with the next read of `input`, in the order the
 * reads came, and the end or a failure answers every request after it.
 *
 * The stream is paused while no request waits, but pause() only holds back
 * the data events: a tty.ReadStream keeps its console read outstanding
 * (only process.stdin stops the handle on pause) until it holds one more
 * chunk. So after each answer a read is pending, between prompts and at
 * exit. A line typed between two prompts waits in the stream for the next
 * request, as it waited in the console before. A complete line typed after
 * the last answer is consumed and discarded when the process exits; the old
 * synchronous reader left it for the shell. Stopping the handle after each
 * reply would cancel a pending ReadConsoleW at every prompt instead of once
 * at exit, which is less tested in libuv, so the read stays outstanding.
 */
export function serveConsoleReads(
  input: Readable,
  reply: (read: ConsoleReply) => void,
): () => void {
  const reads: ConsoleReply[] = [];
  let lastRead: ConsoleReply | undefined;
  let waiting = 0;
  const answer = (): void => {
    while (waiting > 0) {
      const next = reads.shift() ?? lastRead;
      if (next === undefined) return;
      waiting--;
      reply(next);
    }
    input.pause();
  };
  const finish = (read: ConsoleReply): void => {
    lastRead ??= read;
    answer();
  };
  input.on("data", (chunk: Uint8Array) => {
    reads.push(consoleRead(Uint8Array.from(chunk)));
    answer();
  });
  input.on("end", () => {
    finish({ kind: "end" });
  });
  input.on("close", () => {
    finish({ kind: "end" });
  });
  input.on("error", (error: Error) => {
    finish({ kind: "failed", reason: error.stack ?? error.message });
  });
  return () => {
    waiting++;
    answer();
    if (waiting > 0) input.resume();
  };
}

/** A reply from the other thread, checked: anything else is a failed read. */
export function consoleReplyOf(message: unknown): ConsoleReply {
  if (typeof message === "object" && message !== null && "kind" in message) {
    if (message.kind === "end") return { kind: "end" };
    if (message.kind === "bytes" && "bytes" in message && message.bytes instanceof Uint8Array)
      return { kind: "bytes", bytes: message.bytes };
    if (
      (message.kind === "failed" || message.kind === "unavailable") &&
      "reason" in message &&
      typeof message.reason === "string"
    )
      return { kind: message.kind, reason: message.reason };
  }
  return { kind: "failed", reason: "the console thread sent a message Lomet does not know" };
}

/** A started console thread: `read` asks for the next read and blocks until it comes. */
export interface ConsoleThread {
  readonly read: () => unknown;
}

export type ConsoleThreadStart =
  | { readonly kind: "started"; readonly thread: ConsoleThread }
  | { readonly kind: "failed"; readonly cause: unknown };

/**
 * The main side: a chunk reader for createLineReader that starts the
 * console thread on the first read. When the thread cannot start or cannot
 * open the console, every read goes to `fallback` instead (the byte reader
 * of fd 0, which is right for ASCII but not for text outside the console
 * code page), and `report` gets the cause. A failed read ends the input.
 */
export function createConsoleChunkReader(options: {
  readonly start: () => ConsoleThreadStart;
  readonly fallback: () => () => ChunkRead;
  readonly report: (cause: unknown) => void;
}): () => ChunkRead {
  let thread: ConsoleThread | undefined;
  let fallbackRead: (() => ChunkRead) | undefined;
  const fallBack = (cause: unknown): ChunkRead => {
    options.report(cause);
    const read = options.fallback();
    fallbackRead = read;
    return read();
  };
  return () => {
    if (fallbackRead !== undefined) return fallbackRead();
    if (thread === undefined) {
      const started = options.start();
      if (started.kind === "failed") return fallBack(started.cause);
      thread = started.thread;
    }
    const reply = consoleReplyOf(thread.read());
    switch (reply.kind) {
      case "unavailable":
        return fallBack(reply.reason);
      case "failed":
        options.report(reply.reason);
        return { kind: "failed" };
      default:
        return reply;
    }
  };
}

// The key in workerData that marks the console thread.
const CONSOLE_THREAD = "lometConsoleThread";

/** How long the console thread may take to start before the byte reader is used. */
const START_WAIT_MS = 10_000;

/**
 * Starts the console thread: `script` (this bundle) in a worker that reads
 * `fd`. The worker is unref'd, so it never keeps the process alive after
 * the last question. A reply is a message on a port, received with
 * receiveMessageOnPort; the worker bumps a shared counter after each one,
 * which wakes the Atomics.wait of the main thread.
 *
 * The worker also bumps the counter once when it listens. A worker that
 * fails to load or throws before that reports it only as an `error` event,
 * which the blocked main thread cannot see, so it waits at most
 * `startWaitMs` for that first bump; without it the worker is stopped and
 * the start fails, which falls back to the byte reader. The `error` event
 * goes to `report` when the main thread is free again; without a listener
 * Node would throw it there and end the process.
 *
 * A person may take any time to answer, so the CLI waits for a reply as
 * long as it takes; a test passes `replyWaitMs`, and no reply by then is a
 * failed read.
 */
export function startConsoleThread(
  script: URL,
  fd: number,
  options: {
    readonly report: (cause: unknown) => void;
    readonly startWaitMs?: number;
    readonly replyWaitMs?: number;
  },
): ConsoleThreadStart {
  const { report, startWaitMs = START_WAIT_MS, replyWaitMs = Infinity } = options;
  const signal = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  let worker: Worker;
  try {
    worker = new Worker(script, {
      workerData: { [CONSOLE_THREAD]: { fd, port: port2, signal } },
      transferList: [port2],
    });
  } catch (cause) {
    port1.close();
    return { kind: "failed", cause };
  }
  worker.on("error", report);
  worker.unref();
  if (Atomics.wait(signal, 0, 0, startWaitMs) === "timed-out") {
    // terminate() settles on the event loop; the worker is unref'd, so the
    // process does not wait for it.
    void worker.terminate();
    port1.close();
    return { kind: "failed", cause: "the console thread did not start" };
  }
  let seen = Atomics.load(signal, 0);
  return {
    kind: "started",
    thread: {
      read: () => {
        port1.postMessage("read");
        for (;;) {
          const received = receiveMessageOnPort(port1);
          // The message is checked by consoleReplyOf.
          const message: unknown = received?.message;
          if (received !== undefined) return message;
          // Returns at once when the counter moved since `seen`, so a reply
          // posted between the check above and this wait is not missed.
          if (Atomics.wait(signal, 0, seen, replyWaitMs) === "timed-out")
            return { kind: "failed", reason: "the console thread did not answer" };
          seen = Atomics.load(signal, 0);
        }
      },
    },
  };
}

interface ConsoleThreadData {
  readonly fd: number;
  readonly port: MessagePort;
  readonly signal: Int32Array;
}

function consoleThreadData(workerData: unknown): ConsoleThreadData | undefined {
  if (typeof workerData !== "object" || workerData === null) return undefined;
  if (!(CONSOLE_THREAD in workerData)) return undefined;
  const data: unknown = workerData[CONSOLE_THREAD];
  if (typeof data !== "object" || data === null) return undefined;
  if (!("fd" in data && "port" in data && "signal" in data)) return undefined;
  const { fd, port, signal } = data;
  if (typeof fd !== "number" || !(signal instanceof Int32Array)) return undefined;
  if (typeof port !== "object" || port === null || !("postMessage" in port)) return undefined;
  // Checked above as far as structured clone lets a port be checked.
  return { fd, port: port as MessagePort, signal };
}

/**
 * The worker side of startConsoleThread: true when this thread is the
 * console thread and now serves reads, false on the main thread (and in
 * any other worker). `onExit` registers a listener for the thread's exit:
 * a thread that dies answers the waiting read with a failure, so the main
 * thread never waits for a reply that cannot come. `threadData` is this
 * thread's workerData; tests pass their own.
 */
export function runConsoleThread(
  onExit: (listener: () => void) => void,
  threadData: unknown = isMainThread ? undefined : workerData,
): boolean {
  const data = consoleThreadData(threadData);
  if (data === undefined) return false;
  const wake = (): void => {
    Atomics.add(data.signal, 0, 1);
    Atomics.notify(data.signal, 0);
  };
  const reply = (read: ConsoleReply): void => {
    data.port.postMessage(read);
    wake();
  };
  onExit(() => {
    reply({ kind: "failed", reason: "the console thread stopped" });
  });
  let request: () => void;
  try {
    request = serveConsoleReads(new tty.ReadStream(data.fd), reply);
  } catch (error) {
    const reason = error instanceof Error ? (error.stack ?? error.message) : String(error);
    request = () => {
      reply({ kind: "unavailable", reason });
    };
  }
  data.port.on("message", request);
  // The first bump says the thread listens: startConsoleThread waits for it.
  wake();
  return true;
}
