// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The console thread of the built bundle (src/cli/console-reader.ts), which
// reads answers at a Windows console. There is no Windows console here, so
// a FIFO stands in for it (POSIX only): this covers what is not Windows
// only. The bundle starts as the worker, the main thread blocks until each
// read comes, Thai arrives as it was written, and the end of input ends it.
// The UTF-16 console read itself (ReadConsoleW in libuv) runs only on
// Windows.
//
// On macOS the FIFO never ends: kqueue reports no event when a FIFO's last
// writer closes (libuv src/unix/kqueue.c, uv__io_check_fd, says so), and
// after a short read libuv waits for one before it reads again. So the end
// of input is checked on the other POSIX systems only. The product starts
// the console thread only on Windows, where a console ends with Ctrl+Z
// (test/unit/cli/console-reader.test.ts).

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { createConsoleChunkReader, startConsoleThread } from "../../src/cli/console-reader.js";
import { createLineReader, type ChunkRead } from "../../src/cli/line-reader.js";
import { builtCliPath } from "./cli-path.js";

const POSIX = process.platform !== "win32";
const FIFO_ENDS = POSIX && process.platform !== "darwin";
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-console-")));

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

/** A FIFO that already holds `text` and then ends; returns its read end. */
function consoleHolding(text: string): number {
  const fifo = path.join(base, `console-${String(Date.now())}-${String(Math.random())}`);
  expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
  const readFd = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  const writeFd = fs.openSync(fifo, fs.constants.O_WRONLY);
  fs.writeSync(writeFd, text);
  fs.closeSync(writeFd);
  return readFd;
}

function lineReaderOn(fd: number, fallbackLine?: string) {
  const reported: unknown[] = [];
  const fallbackReads: ChunkRead[] =
    fallbackLine === undefined
      ? []
      : [{ kind: "bytes", bytes: new TextEncoder().encode(`${fallbackLine}\n`) }];
  const nextLine = createLineReader(
    createConsoleChunkReader({
      // A broken thread fails the read after 10 s instead of blocking the run.
      start: () =>
        startConsoleThread(pathToFileURL(builtCliPath()), fd, {
          report: (cause) => reported.push(cause),
          replyWaitMs: 10_000,
        }),
      fallback: () => () => fallbackReads.shift() ?? { kind: "end" },
      report: (cause) => reported.push(cause),
    }),
    4096,
  );
  return { nextLine, reported };
}

describe.skipIf(!POSIX)("the console thread of the built bundle", () => {
  it("hands Thai answers to the line reader as they were typed", () => {
    const { nextLine, reported } = lineReaderOn(consoleHolding("ทดสอบ\r\nAcme, บริษัท\n"));

    expect([nextLine(), nextLine()]).toEqual(["ทดสอบ", "Acme, บริษัท"]);
    expect(reported).toEqual([]);
  });

  it.skipIf(!FIFO_ENDS)("ends the input when the console ends, after the last answer", () => {
    const { nextLine, reported } = lineReaderOn(consoleHolding("ทดสอบ\r\nAcme, บริษัท\n"));

    expect([nextLine(), nextLine(), nextLine()]).toEqual(["ทดสอบ", "Acme, บริษัท", undefined]);
    expect(reported).toEqual([]);
  });

  it("falls back to the byte reader when the input is not a console", () => {
    const file = path.join(base, "not-a-console.txt");
    fs.writeFileSync(file, "ignored\n");
    const { nextLine, reported } = lineReaderOn(fs.openSync(file, "r"), "from the fallback");

    expect([nextLine(), nextLine()]).toEqual(["from the fallback", undefined]);
    expect(reported).toHaveLength(1);
  });
});
