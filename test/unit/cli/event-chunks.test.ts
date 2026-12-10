// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { PassThrough, Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { eventChunks, type EventChunkSource } from "../../../src/cli/event-chunks.js";

const decoder = new TextDecoder();

async function collect(chunks: AsyncIterable<Uint8Array>): Promise<string[]> {
  const texts: string[] = [];
  for await (const chunk of chunks) texts.push(decoder.decode(chunk));
  return texts;
}

/**
 * A stream whose methods are bound to another Readable, the way Claude
 * Desktop's built-in Node.js host rewires process.stdin. Its listeners run
 * with `this` set to the other stream.
 */
function reboundStream(): { readonly source: EventChunkSource; readonly feed: Readable } {
  const feed = new Readable({ read: () => undefined });
  const stand = new PassThrough();
  for (const method of ["on", "once", "removeListener", "pause", "resume", "destroy"] as const) {
    Object.defineProperty(stand, method, { value: feed[method].bind(feed) });
  }
  return { source: stand, feed };
}

describe("eventChunks", () => {
  it("gives the chunks in order and ends with the stream", async () => {
    const stream = new PassThrough();
    stream.write("one\n");
    stream.end("two\n");
    expect(await collect(eventChunks(stream))).toEqual(["one\n", "two\n"]);
  });

  it("gives string chunks as UTF-8 bytes", async () => {
    const stream = new PassThrough({ encoding: "utf8" });
    stream.end("ชอบกาแฟ\n");
    const chunks: Uint8Array[] = [];
    for await (const chunk of eventChunks(stream)) chunks.push(chunk);
    expect(chunks).toEqual([new TextEncoder().encode("ชอบกาแฟ\n")]);
  });

  it("reads a stream whose methods are bound to another stream", async () => {
    const { source, feed } = reboundStream();
    const read = collect(eventChunks(source));
    setTimeout(() => {
      feed.push('{"jsonrpc":"2.0","id":0,"method":"ping"}\n');
      feed.push(null);
    }, 10);
    expect(await read).toEqual(['{"jsonrpc":"2.0","id":0,"method":"ping"}\n']);
  });

  it("pauses the stream until the next chunk is wanted", async () => {
    const stream = new PassThrough();
    stream.write("one\n");
    stream.write("two\n");
    const chunks = eventChunks(stream)[Symbol.asyncIterator]();
    await chunks.next();
    expect(stream.isPaused()).toBe(true);
    const second = await chunks.next();
    expect(second.done === true ? undefined : decoder.decode(second.value)).toBe("two\n");
    await chunks.return?.();
  });

  it("throws a stream error after the chunks that came before it", async () => {
    const stream = new PassThrough();
    const texts: string[] = [];
    const read = (async () => {
      for await (const chunk of eventChunks(stream)) {
        texts.push(decoder.decode(chunk));
        stream.destroy(new Error("stdin failed"));
      }
    })();
    stream.write("one\n");
    await expect(read).rejects.toThrow("stdin failed");
    expect(texts).toEqual(["one\n"]);
  });

  it("destroys the stream and drops its listeners when the reader stops early", async () => {
    const stream = new PassThrough();
    stream.write("one\n");
    for await (const chunk of eventChunks(stream)) {
      expect(decoder.decode(chunk)).toBe("one\n");
      break;
    }
    expect(stream.destroyed).toBe(true);
    expect(stream.listenerCount("data")).toBe(0);
    expect(stream.listenerCount("end")).toBe(0);
  });

  it("ends when the stream is destroyed without an error", async () => {
    const stream = new PassThrough();
    stream.write("one\n");
    const read = collect(eventChunks(stream));
    setTimeout(() => stream.destroy(), 10);
    expect(await read).toEqual(["one\n"]);
  });

  it("does not throw a late error after the stream ended", async () => {
    const stream = new PassThrough();
    stream.end("one\n");
    expect(await collect(eventChunks(stream))).toEqual(["one\n"]);
    expect(() => stream.emit("error", new Error("late"))).not.toThrow();
  });
});
