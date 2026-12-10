// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// ULIDs for every memory id (docs/memory-design.md section 2): 48 bits of
// milliseconds and 80 random bits in Crockford base32, so ids sort by time.
// The clock and the random source are injected, so tests are deterministic.

const ENCODING = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const TIME_LENGTH = 10;
const RANDOM_LENGTH = 16;
const RANDOM_BYTES = 10;
const DIGIT_MAX = 31;
const TIME_MAX = 2 ** 48 - 1;

export interface UlidSources {
  /** Milliseconds since the Unix epoch. */
  readonly nowMs: () => number;
  /** Returns `length` random bytes. */
  readonly randomBytes: (length: number) => Uint8Array;
}

export type UlidFactory = () => string;

/**
 * Returns a factory whose ids strictly increase. Within one millisecond the
 * random part of the previous id is incremented instead of drawn again. A
 * clock that steps back keeps the last time, so order still holds.
 */
export function createUlidFactory(sources: UlidSources): UlidFactory {
  let lastTime = -1;
  let lastRandom: number[] = [];
  return () => {
    const now = sources.nowMs();
    if (!Number.isSafeInteger(now) || now < 0 || now > TIME_MAX) {
      throw new RangeError(`ulid clock must give 0 to 2^48-1 ms, got ${String(now)}`);
    }
    if (now > lastTime) {
      lastTime = now;
      lastRandom = randomDigits(sources.randomBytes(RANDOM_BYTES));
    } else {
      lastRandom = incremented(lastRandom);
    }
    return encodeTime(lastTime) + lastRandom.map((digit) => ENCODING.charAt(digit)).join("");
  };
}

// The first character holds only 3 of the 48 time bits, so it is 0 to 7.
const ULID_PATTERN = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

export function isUlid(text: string): boolean {
  return ULID_PATTERN.test(text);
}

function encodeTime(ms: number): string {
  let rest = ms;
  let encoded = "";
  for (let index = 0; index < TIME_LENGTH; index++) {
    encoded = ENCODING.charAt(rest % 32) + encoded;
    rest = Math.floor(rest / 32);
  }
  return encoded;
}

function randomDigits(bytes: Uint8Array): number[] {
  if (bytes.length !== RANDOM_BYTES) {
    throw new RangeError(`ulid random source must give ${String(RANDOM_BYTES)} bytes`);
  }
  let bits = 0n;
  for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
  const digits: number[] = [];
  for (let index = RANDOM_LENGTH - 1; index >= 0; index--) {
    digits.push(Number((bits >> BigInt(index * 5)) & 31n));
  }
  return digits;
}

function incremented(digits: readonly number[]): number[] {
  const next = [...digits];
  for (let index = next.length - 1; index >= 0; index--) {
    const digit = next[index] ?? 0;
    if (digit < DIGIT_MAX) {
      next[index] = digit + 1;
      return next;
    }
    next[index] = 0;
  }
  // 2^80 ids in one millisecond: the random source is broken.
  throw new RangeError("ulid random part overflowed within one millisecond");
}
