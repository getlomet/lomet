// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// One line reader for a whole terminal conversation (`lomet project`, the
// delete code, a confirmed file name). A read can return more than one line
// when answers are typed ahead or pasted, so the bytes after the first
// newline are kept for the next question instead of being dropped; the
// answers are then taken in the order they were typed.

/** One read: some bytes, the end of input, or a read that failed. */
export type ChunkRead =
  | { readonly kind: "bytes"; readonly bytes: Uint8Array }
  | { readonly kind: "end" }
  | { readonly kind: "failed" };

const NEWLINE = 0x0a;

/**
 * Returns a function that gives the next line each time it is called, as
 * UTF-8 without the newline or a final CR, or undefined at the end of input.
 * A line longer than `maxLineBytes` is cut there, but the rest of it is
 * still read, so it never becomes the answer to the next question. A last
 * line with no newline is still a line. A failed read ends the input, and
 * the line it cut short is dropped, so every question takes it as no.
 */
export function createLineReader(
  readChunk: () => ChunkRead,
  maxLineBytes: number,
): () => string | undefined {
  let buffered: Uint8Array = new Uint8Array(0);
  let offset = 0;
  let ended = false;
  return () => {
    const line: number[] = [];
    for (;;) {
      if (offset < buffered.length) {
        const value = buffered[offset++];
        if (value === NEWLINE) return decoded(line);
        if (value !== undefined && line.length < maxLineBytes) line.push(value);
        continue;
      }
      if (ended) return line.length === 0 ? undefined : decoded(line);
      const read = readChunk();
      if (read.kind === "failed") {
        ended = true;
        return undefined;
      }
      if (read.kind === "end" || read.bytes.length === 0) {
        ended = true;
        continue;
      }
      buffered = read.bytes;
      offset = 0;
    }
  };
}

function decoded(line: readonly number[]): string {
  return new TextDecoder("utf-8").decode(Uint8Array.from(line)).replace(/\r$/u, "");
}
