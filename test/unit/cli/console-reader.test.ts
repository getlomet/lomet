// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The reader of answers at a Windows console, with the console thread and
// the console replaced by fakes. A console read arrives as UTF-8: libuv
// reads the console as UTF-16 (ReadConsoleW) and converts it, which only a
// Windows run shows. The start of a thread that dies before it listens runs
// here with small worker scripts; the real thread runs in
// test/e2e/console-thread.test.ts.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  consoleRead,
  consoleReplyOf,
  createConsoleChunkReader,
  runConsoleThread,
  serveConsoleReads,
  startConsoleThread,
  type ConsoleReply,
  type ConsoleThreadStart,
} from "../../../src/cli/console-reader.js";
import { createLineReader, type ChunkRead } from "../../../src/cli/line-reader.js";

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** The worker side on a fake console: the replies, in order, for `requests` requests. */
async function served(writes: readonly (Uint8Array | "end" | Error)[], requests: number) {
  const input = new PassThrough();
  const replies: ConsoleReply[] = [];
  const request = serveConsoleReads(input, (reply) => replies.push(reply));
  for (let index = 0; index < requests; index++) request();
  for (const write of writes) {
    if (write === "end") input.end();
    else if (write instanceof Error) input.destroy(write);
    else input.write(write);
    await new Promise((resolve) => setImmediate(resolve));
  }
  await new Promise((resolve) => setImmediate(resolve));
  return { replies, input };
}

/** The main side with a thread that hands out `replies` in order. */
function mainSide(
  replies: readonly unknown[],
  options: { readonly start?: ConsoleThreadStart; readonly fallback?: readonly ChunkRead[] } = {},
) {
  const left = [...replies];
  const fallbackLeft = [...(options.fallback ?? [])];
  const reported: unknown[] = [];
  let starts = 0;
  const readChunk = createConsoleChunkReader({
    start: () => {
      starts++;
      return options.start ?? { kind: "started", thread: { read: () => left.shift() } };
    },
    fallback: () => () => fallbackLeft.shift() ?? { kind: "end" },
    report: (cause) => reported.push(cause),
  });
  return { nextLine: createLineReader(readChunk, 4096), reported, starts: () => starts };
}

describe("consoleRead", () => {
  it("keeps Thai text as UTF-8", () => {
    expect(consoleRead(utf8("ทดสอบ\r\n"))).toEqual({ kind: "bytes", bytes: utf8("ทดสอบ\r\n") });
  });

  it("takes Ctrl+Z at the start of a read as the end of input, as ReadFile does", () => {
    expect(consoleRead(utf8("\u001a\r\n"))).toEqual({ kind: "end" });
    expect(consoleRead(utf8("a\u001a\r\n"))).toEqual({ kind: "bytes", bytes: utf8("a\u001a\r\n") });
  });
});

describe("serveConsoleReads", () => {
  it("answers each request with the next console read, in order", async () => {
    const { replies } = await served([utf8("ทดสอบ\r\n"), utf8("y\r\n")], 2);

    expect(replies).toEqual([
      { kind: "bytes", bytes: utf8("ทดสอบ\r\n") },
      { kind: "bytes", bytes: utf8("y\r\n") },
    ]);
  });

  it("keeps a read that came before a request for the next request", async () => {
    const input = new PassThrough();
    const replies: ConsoleReply[] = [];
    const request = serveConsoleReads(input, (reply) => replies.push(reply));
    input.resume();
    input.write(utf8("ahead\r\n"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(replies).toEqual([]);

    request();

    expect(replies).toEqual([{ kind: "bytes", bytes: utf8("ahead\r\n") }]);
  });

  it("holds back data events while no request waits", async () => {
    const { input } = await served([utf8("one\r\n")], 1);

    expect(input.isPaused()).toBe(true);
  });

  it("answers every request after the end with the end", async () => {
    const { replies } = await served([utf8("last\r\n"), "end"], 3);

    expect(replies).toEqual([
      { kind: "bytes", bytes: utf8("last\r\n") },
      { kind: "end" },
      { kind: "end" },
    ]);
  });

  it("answers with a failure, and its cause, when the console stream fails", async () => {
    const { replies } = await served([new Error("console gone")], 1);

    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ kind: "failed" });
    expect(replies[0]?.kind === "failed" && replies[0].reason).toContain("console gone");
  });
});

describe("consoleReplyOf", () => {
  it.each([
    [{ kind: "end" }, { kind: "end" }],
    [
      { kind: "bytes", bytes: utf8("x") },
      { kind: "bytes", bytes: utf8("x") },
    ],
    [
      { kind: "unavailable", reason: "no tty" },
      { kind: "unavailable", reason: "no tty" },
    ],
    [
      { kind: "failed", reason: "gone" },
      { kind: "failed", reason: "gone" },
    ],
  ])("takes %j as it is", (message, reply) => {
    expect(consoleReplyOf(message)).toEqual(reply);
  });

  it.each([undefined, null, "end", {}, { kind: "bytes", bytes: "x" }, { kind: "failed" }])(
    "takes %j as a failed read",
    (message) => {
      expect(consoleReplyOf(message)).toMatchObject({ kind: "failed" });
    },
  );
});

describe("createConsoleChunkReader", () => {
  it("gives Thai typed at the console to every question as it was typed", () => {
    const { nextLine, reported } = mainSide([
      { kind: "bytes", bytes: utf8("ทดสอบ\r\n") },
      { kind: "bytes", bytes: utf8("Acme, บริษัท\r\n") },
      { kind: "end" },
    ]);

    expect([nextLine(), nextLine(), nextLine()]).toEqual(["ทดสอบ", "Acme, บริษัท", undefined]);
    expect(reported).toEqual([]);
  });

  it("answers typed-ahead lines in order from one console read", () => {
    const { nextLine } = mainSide([{ kind: "bytes", bytes: utf8("ทดสอบ\r\nn\r\n") }]);

    expect([nextLine(), nextLine()]).toEqual(["ทดสอบ", "n"]);
  });

  it("starts the console thread once, at the first read", () => {
    const side = mainSide([
      { kind: "bytes", bytes: utf8("a\r\n") },
      { kind: "bytes", bytes: utf8("b\r\n") },
    ]);
    expect(side.starts()).toBe(0);

    side.nextLine();
    side.nextLine();

    expect(side.starts()).toBe(1);
  });

  it("ends the input at Ctrl+Z, so the question takes it as no", () => {
    const { nextLine } = mainSide([consoleRead(utf8("\u001a\r\n"))]);

    expect(nextLine()).toBeUndefined();
  });

  it("ends the input at a failed read and reports its cause", () => {
    const { nextLine, reported } = mainSide([
      { kind: "bytes", bytes: utf8("par") },
      { kind: "failed", reason: "console gone" },
    ]);

    expect([nextLine(), nextLine()]).toEqual([undefined, undefined]);
    expect(reported).toEqual(["console gone"]);
  });

  it("falls back to the byte reader when the thread cannot start", () => {
    const { nextLine, reported } = mainSide([], {
      start: { kind: "failed", cause: "no threads" },
      fallback: [{ kind: "bytes", bytes: utf8("yes\n") }],
    });

    expect([nextLine(), nextLine()]).toEqual(["yes", undefined]);
    expect(reported).toEqual(["no threads"]);
  });

  it("falls back to the byte reader when the console cannot be opened", () => {
    const { nextLine, reported } = mainSide([{ kind: "unavailable", reason: "not a tty" }], {
      fallback: [{ kind: "bytes", bytes: utf8("yes\n") }],
    });

    expect([nextLine(), nextLine()]).toEqual(["yes", undefined]);
    expect(reported).toEqual(["not a tty"]);
  });
});

describe("runConsoleThread", () => {
  it("does nothing outside the console thread", () => {
    const listeners: (() => void)[] = [];
    const register = (listener: () => void): void => {
      listeners.push(listener);
    };

    expect(runConsoleThread(register)).toBe(false);
    expect(runConsoleThread(register, { other: 1 })).toBe(false);
    expect(runConsoleThread(register, { lometConsoleThread: { fd: "0" } })).toBe(false);
    expect(listeners).toEqual([]);
  });

  it("wakes the main thread once when it listens, so the start can be awaited", () => {
    const { port1, port2 } = new MessageChannel();
    const signal = new Int32Array(new SharedArrayBuffer(4));

    const started = runConsoleThread(() => undefined, {
      lometConsoleThread: { fd: -1, port: port2, signal },
    });

    expect(started).toBe(true);
    expect(Atomics.load(signal, 0)).toBe(1);
    port1.close();
    port2.close();
  });

  it("answers a failure when the thread exits, so no read waits for ever", async () => {
    const { port1, port2 } = new MessageChannel();
    const signal = new Int32Array(new SharedArrayBuffer(4));
    const listeners: (() => void)[] = [];
    runConsoleThread((listener) => listeners.push(listener), {
      lometConsoleThread: { fd: -1, port: port2, signal },
    });
    const listening = Atomics.load(signal, 0);
    const reply = new Promise<unknown>((resolve) => port1.once("message", resolve));

    listeners.forEach((listener) => {
      listener();
    });

    expect(consoleReplyOf(await reply)).toMatchObject({ kind: "failed" });
    expect(Atomics.load(signal, 0)).toBe(listening + 1);
    port1.close();
  });

  it("answers unavailable when the console cannot be opened", async () => {
    const { port1, port2 } = new MessageChannel();
    const signal = new Int32Array(new SharedArrayBuffer(4));
    runConsoleThread(() => undefined, { lometConsoleThread: { fd: -1, port: port2, signal } });
    const reply = new Promise<unknown>((resolve) => port1.once("message", resolve));

    port1.postMessage("read");

    expect(consoleReplyOf(await reply)).toMatchObject({ kind: "unavailable" });
    port1.close();
  });
});

describe("startConsoleThread", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lomet-console-thread-"));
  const throwingScript = path.join(scratch, "throws.mjs");
  fs.writeFileSync(throwingScript, 'throw new Error("broken console thread");\n');

  afterAll(() => {
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  /** Starts `script` as the console thread with short waits; a read that never comes fails. */
  function startOf(script: string, reported: unknown[]): ConsoleThreadStart {
    return startConsoleThread(pathToFileURL(script), 0, {
      report: (cause) => reported.push(cause),
      startWaitMs: 1000,
      replyWaitMs: 2000,
    });
  }

  it("falls back to the byte reader when the thread throws before it listens", () => {
    const reported: unknown[] = [];
    const nextLine = createLineReader(
      createConsoleChunkReader({
        start: () => startOf(throwingScript, reported),
        fallback: () => () => ({ kind: "bytes", bytes: utf8("from the fallback\n") }),
        report: (cause) => reported.push(cause),
      }),
      4096,
    );

    expect(nextLine()).toBe("from the fallback");
    expect(reported).toContain("the console thread did not start");
  });

  it("fails to start when the thread script is missing", () => {
    const started = startOf(path.join(scratch, "missing.mjs"), []);

    expect(started).toEqual({ kind: "failed", cause: "the console thread did not start" });
  });

  it("reports the error of a thread that died instead of letting it end the process", async () => {
    const reported: unknown[] = [];
    startOf(throwingScript, reported);

    await vi.waitFor(() => {
      expect(reported).toContainEqual(
        expect.objectContaining({ message: "broken console thread" }),
      );
    });
  });
});
