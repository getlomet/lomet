// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// A strict reader for the zip archives scripts/build-mcpb.mjs writes, kept
// apart from the writer so the tests check the bytes against the format
// (PKWARE APPNOTE 4.3), not against the writer's own idea of it. It reads
// the end record, every central directory entry and the local header each
// one points to, checks that the two agree, inflates the data and checks the
// CRC-32 and both sizes. Anything else is a thrown error.

import { crc32, inflateRawSync } from "node:zlib";

export interface ZipEntry {
  readonly name: string;
  readonly data: Buffer;
  readonly method: number;
  readonly flags: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly dosTime: number;
  readonly dosDate: number;
  /** The Unix mode in the high 16 bits of the external attributes. */
  readonly mode: number;
}

const END_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(`zip: ${message}`);
}

export function readZip(archive: Buffer): readonly ZipEntry[] {
  // This writer adds no archive comment, so the end record is the last 22 bytes.
  const endAt = archive.length - 22;
  check(endAt >= 0 && archive.readUInt32LE(endAt) === END_SIGNATURE, "no end record");
  check(archive.readUInt16LE(endAt + 4) === 0 && archive.readUInt16LE(endAt + 6) === 0, "disk");
  const count = archive.readUInt16LE(endAt + 8);
  check(archive.readUInt16LE(endAt + 10) === count, "entry counts differ");
  const centralSize = archive.readUInt32LE(endAt + 12);
  const centralAt = archive.readUInt32LE(endAt + 16);
  check(archive.readUInt16LE(endAt + 20) === 0, "archive comment");
  check(centralAt + centralSize === endAt, "central directory does not end at the end record");

  const entries: ZipEntry[] = [];
  let at = centralAt;
  let expectedLocalAt = 0;
  for (let index = 0; index < count; index += 1) {
    check(archive.readUInt32LE(at) === CENTRAL_SIGNATURE, `central entry ${String(index)}`);
    const flags = archive.readUInt16LE(at + 8);
    const method = archive.readUInt16LE(at + 10);
    const dosTime = archive.readUInt16LE(at + 12);
    const dosDate = archive.readUInt16LE(at + 14);
    const crc = archive.readUInt32LE(at + 16);
    const compressedSize = archive.readUInt32LE(at + 20);
    const size = archive.readUInt32LE(at + 24);
    const nameLength = archive.readUInt16LE(at + 28);
    const extraLength = archive.readUInt16LE(at + 30);
    const commentLength = archive.readUInt16LE(at + 32);
    const mode = archive.readUInt32LE(at + 38) >>> 16;
    const localAt = archive.readUInt32LE(at + 42);
    const name = archive.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    at += 46 + nameLength + extraLength + commentLength;

    // Local entries are packed one after another, in central directory order.
    check(localAt === expectedLocalAt, `${name}: local header not where expected`);
    check(archive.readUInt32LE(localAt) === LOCAL_SIGNATURE, `${name}: local signature`);
    check(archive.readUInt16LE(localAt + 6) === flags, `${name}: flags differ`);
    check(archive.readUInt16LE(localAt + 8) === method, `${name}: method differs`);
    check(archive.readUInt16LE(localAt + 10) === dosTime, `${name}: time differs`);
    check(archive.readUInt16LE(localAt + 12) === dosDate, `${name}: date differs`);
    check(archive.readUInt32LE(localAt + 14) === crc, `${name}: CRC differs`);
    check(archive.readUInt32LE(localAt + 18) === compressedSize, `${name}: compressed size`);
    check(archive.readUInt32LE(localAt + 22) === size, `${name}: size differs`);
    const localNameLength = archive.readUInt16LE(localAt + 26);
    const localExtraLength = archive.readUInt16LE(localAt + 28);
    const localName = archive.subarray(localAt + 30, localAt + 30 + localNameLength);
    check(localName.toString("utf8") === name, `${name}: local name differs`);
    const dataAt = localAt + 30 + localNameLength + localExtraLength;
    const stored = archive.subarray(dataAt, dataAt + compressedSize);
    check(stored.length === compressedSize, `${name}: data runs past the archive`);
    expectedLocalAt = dataAt + compressedSize;

    check(method === 8 || method === 0, `${name}: method ${String(method)}`);
    const data = method === 8 ? inflateRawSync(stored) : Buffer.from(stored);
    check(data.length === size, `${name}: inflated size differs`);
    check(crc32(data) === crc, `${name}: CRC does not match the data`);
    entries.push({ name, data, method, flags, crc, compressedSize, size, dosTime, dosDate, mode });
  }
  check(at === endAt, "bytes between the central directory and the end record");
  check(expectedLocalAt === centralAt, "bytes between the last entry and the central directory");
  return entries;
}
