// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// stdin for `lomet mcp` as the byte chunks serveStdio reads, taken from the
// stream's data, end, close and error events. Node's own async iterator over a
// Readable is not used: it listens with stream.on("readable") and ignores an
// event whose `this` is not the stream. A host that replaces the methods of
// process.stdin with methods bound to another stream, as Claude Desktop's
// built-in Node.js for MCP does, then never wakes it, and the server never
// sees a message. Data events reach a listener whatever `this` is.

/** The part of a Readable that eventChunks uses. */
export interface EventChunkSource {
  on(event: "data", listener: (chunk: Uint8Array | string) => void): unknown;
  on(event: "end" | "close", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  removeListener(event: "data", listener: (chunk: Uint8Array | string) => void): unknown;
  removeListener(event: "end" | "close", listener: () => void): unknown;
  removeListener(event: "error", listener: (error: Error) => void): unknown;
  pause(): unknown;
  resume(): unknown;
  destroy(): unknown;
}

const encoder = new TextEncoder();

/** What the stream said, in the order it said it. */
type StreamEvent =
  | { readonly kind: "chunk"; readonly bytes: Uint8Array }
  | { readonly kind: "end" }
  | { readonly kind: "error"; readonly error: Error };

/**
 * The chunks of `source` in order, until it ends. The stream is paused after
 * each chunk and resumed only when the next one is wanted, so a fast client
 * waits for the server instead of filling memory. A stream error is thrown
 * after the chunks that came before it, as Node's iterator does. A reader
 * that stops early (the server stopped) leaves the stream destroyed and
 * without these listeners, so it holds the process open no longer.
 */
export function eventChunks(source: EventChunkSource): AsyncIterable<Uint8Array> {
  return {
    async *[Symbol.asyncIterator]() {
      const events: StreamEvent[] = [];
      let wake: (() => void) | undefined;
      const queue = (event: StreamEvent): void => {
        events.push(event);
        const waiting = wake;
        wake = undefined;
        waiting?.();
      };
      const onData = (chunk: Uint8Array | string): void => {
        source.pause();
        queue({ kind: "chunk", bytes: typeof chunk === "string" ? encoder.encode(chunk) : chunk });
      };
      // A stream destroyed without an error emits close and no end.
      const onEnd = (): void => {
        queue({ kind: "end" });
      };
      const onError = (error: Error): void => {
        queue({ kind: "error", error });
      };
      source.on("data", onData);
      source.on("end", onEnd);
      source.on("close", onEnd);
      source.on("error", onError);
      let ended = false;
      try {
        for (;;) {
          const event = events.shift();
          if (event === undefined) {
            await new Promise<void>((resolve) => {
              wake = resolve;
              source.resume();
            });
            continue;
          }
          switch (event.kind) {
            case "chunk":
              yield event.bytes;
              break;
            case "end":
              ended = true;
              return;
            case "error":
              throw event.error;
          }
        }
      } finally {
        source.removeListener("data", onData);
        source.removeListener("end", onEnd);
        source.removeListener("close", onEnd);
        source.removeListener("error", onError);
        // A late error, after the end or after destroy(), must not become an
        // uncaught exception.
        source.on("error", () => undefined);
        if (!ended) source.destroy();
      }
    },
  };
}
