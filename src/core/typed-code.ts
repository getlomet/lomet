// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Short random codes a person reads on the screen and types back: the delete
// code (docs/memory-design.md section 8.6) and the code that confirms an
// approval, a pin or another trust change (section 10).

// No 0 or O, no 1, I or L, and no U, so a code read aloud or copied by hand
// is not mistaken. 30 symbols: a byte below 240 maps to one without bias.
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
const CODE_BYTE_LIMIT = 240;
const CODE_DRAW_ROUNDS = 64;

/** `length` symbols of CODE_ALPHABET, each equally likely. */
export function newTypedCode(randomBytes: (length: number) => Uint8Array, length: number): string {
  let code = "";
  for (let round = 0; round < CODE_DRAW_ROUNDS && code.length < length; round++) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < CODE_BYTE_LIMIT && code.length < length) {
        code += CODE_ALPHABET.charAt(byte % CODE_ALPHABET.length);
      }
    }
  }
  if (code.length < length) throw new Error("the random source gave no usable bytes");
  return code;
}

/** A typed code as compared: no end spaces, upper case, so lower case is accepted. */
export function normalizedTypedCode(typed: string): string {
  return typed.trim().toUpperCase();
}
