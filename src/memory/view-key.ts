// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The per-machine key for the fingerprints of files the user edited that
// still held deleted text (docs/memory-design.md sections 5 and 8.4). A
// plain SHA-256 of a small file, or of a short line, can be guessed and
// checked by anyone who reads brain.db; an HMAC with a key kept outside the
// database cannot.
//
// The key is 32 random bytes, stored as 64 lowercase hex characters in
// `view-hmac.key` at the data-dir root, mode 0600. It is created on first
// need through data-fs's exclusive create, so it is never overwritten: when
// two processes create it at once, one wins and the other reads that key. A
// key file Lomet cannot read (wrong length, not hex, not a regular file, a
// permission error, not UTF-8) is never replaced either: a new key could not
// check the fingerprints made with the old one, so the check is impossible
// and the caller says so. The key never leaves this module except as HMAC
// values and a key id.

import { createHmac, randomBytes as cryptoRandomBytes } from "node:crypto";
import { VIEW_HMAC_KEY_FILE } from "../fs/data-dir.js";
import {
  readDataFile,
  type DataFileReadError,
  type DataFs,
  type DataFsError,
} from "../fs/data-fs.js";

const KEY_BYTES = 32;
const KEY_HEX = /^[0-9a-f]{64}$/;
// The key file holds exactly the hex digits; anything longer is not a key.
const KEY_FILE_MAX_BYTES = KEY_BYTES * 2;
// The input for the key id. A normalized line never starts with a space
// (edited-files.ts trims it), a window is 12 characters, and a short form is
// HMACed after a tag that starts with U+0000, so no line's, window's or short
// form's HMAC is the key id.
const KEY_ID_INPUT = " lomet view key id";
const KEY_ID_HEX_LENGTH = 32;

/** A loaded key. The key bytes stay inside; only HMAC values come out. */
export interface ViewKey {
  /**
   * Tells this key from another one, so fingerprints made with a key that
   * was lost and replaced are never compared with the new key's (they would
   * never match, and the file would look clean).
   */
  readonly id: string;
  /** HMAC-SHA256 over the UTF-8 bytes of `text`, as lowercase hex. */
  hmacHex(text: string): string;
}

export type ViewKeyProblem =
  | DataFileReadError
  | DataFsError
  /** The file is there but is not 64 lowercase hex characters. */
  | { readonly kind: "malformed" };

export type ViewKeyLoad =
  | { readonly kind: "ok"; readonly key: ViewKey }
  | { readonly kind: "missing" }
  /** There is a key file Lomet cannot use, or none could be created. */
  | { readonly kind: "unavailable"; readonly cause: ViewKeyProblem };

export interface ViewKeySource {
  /** The key, without creating one. */
  read(): ViewKeyLoad;
  /** The key, creating it when there is no key file. Never `missing`. */
  readOrCreate(): ViewKeyLoad;
}

export function viewKeySource(
  dataFs: DataFs,
  randomBytes: (length: number) => Uint8Array = cryptoRandomBytes,
): ViewKeySource {
  const read = (): ViewKeyLoad => readKey(dataFs.dataDir);
  return {
    read,
    readOrCreate: () => {
      const existing = read();
      if (existing.kind !== "missing") return existing;
      const keyHex = Buffer.from(randomBytes(KEY_BYTES)).toString("hex");
      if (!KEY_HEX.test(keyHex))
        throw new Error("the random source gave the wrong number of bytes");
      const created = dataFs.createExclusive(VIEW_HMAC_KEY_FILE, keyHex);
      if (created.kind === "ok" && created.value === "created") {
        return { kind: "ok", key: viewKey(keyHex) };
      }
      // Another process made it first, or the create failed after the file
      // was in place (a directory fsync, a temp name left): the file on disk
      // is the key, when it can be read.
      const after = read();
      if (after.kind !== "missing") return after;
      return {
        kind: "unavailable",
        cause: created.kind === "error" ? created.error : { kind: "malformed" },
      };
    },
  };
}

function readKey(dataDir: string): ViewKeyLoad {
  const read = readDataFile(dataDir, VIEW_HMAC_KEY_FILE, KEY_FILE_MAX_BYTES);
  if (read.kind === "error") return { kind: "unavailable", cause: read.error };
  if (read.value.kind === "missing") return { kind: "missing" };
  // A crash can never leave half a key (the create links a whole file), but
  // a file truncated or edited by hand is not a key, and is not replaced.
  const keyHex = read.value.text;
  if (!KEY_HEX.test(keyHex)) return { kind: "unavailable", cause: { kind: "malformed" } };
  return { kind: "ok", key: viewKey(keyHex) };
}

function viewKey(keyHex: string): ViewKey {
  const keyBytes = Buffer.from(keyHex, "hex");
  const hmacHex = (text: string): string =>
    createHmac("sha256", keyBytes).update(text, "utf8").digest("hex");
  return { id: hmacHex(KEY_ID_INPUT).slice(0, KEY_ID_HEX_LENGTH), hmacHex };
}
