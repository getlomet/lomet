// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The only module that writes the data dir (docs/memory-design.md A2, A15).
// A dir it creates is 0700 and files are 0600. Writes are atomic: a temp file in the
// same directory, fsync, rename, then fsync of the directory, so a crash
// leaves the old file or the new one, never half of one. A failed write
// removes its temp file. The atomic writer, the exclusive create and the
// capped UTF-8 read are exported for src/fs/host-config.ts, so the two disk
// modules share one implementation.

import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { err, ok, type Result } from "../core/result.js";
import { parseRepoPath, systemErrorCode, type InvalidPath } from "./safe-fs.js";

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

export type DataFsOperation =
  | "mkdir"
  | "stat"
  | "chmod"
  | "open"
  | "read"
  | "write"
  | "fsync"
  | "close"
  | "rename"
  | "link"
  | "unlink";

export interface IoFailed {
  readonly kind: "io-failed";
  readonly operation: DataFsOperation;
  /** The Node error code, for example `EACCES`. */
  readonly code: string;
  readonly path: string;
}

export type DataFsError =
  | IoFailed
  | InvalidPath
  | { readonly kind: "not-a-directory"; readonly path: string }
  | { readonly kind: "not-a-file"; readonly path: string }
  /**
   * The file was replaced, but the directory fsync after the rename failed,
   * so the rename may not survive a crash. The new content is in place.
   */
  | { readonly kind: "not-durable"; readonly path: string; readonly code: string }
  /** A write failed and its temp file could not be removed either. */
  | {
      readonly kind: "temp-not-removed";
      readonly tempPath: string;
      readonly code: string;
      readonly cause: IoFailed;
    };

export interface DataFs {
  /** Absolute OS path of the data dir. */
  readonly dataDir: string;
  /**
   * Creates the file empty with mode 0600 when it is missing and narrows an
   * existing file to 0600. Returns its OS path. SQLite gives its WAL and
   * shared-memory files the mode of the database file, so `brain.db` is
   * prepared this way before it is opened.
   */
  ensurePrivateFile(relPath: string): Result<string, DataFsError>;
  /**
   * Narrows the file to 0600 when it exists and does nothing when it is
   * missing. SQLite gives a new WAL the database's mode, but keeps a WAL or
   * shared-memory file left over from a crash with whatever mode it had.
   */
  narrowIfPresent(relPath: string): Result<void, DataFsError>;
  /** Replaces `relPath` with `text` (UTF-8) atomically, creating parent dirs. */
  writeAtomic(relPath: string, text: string): Result<void, DataFsError>;
  /**
   * Creates `relPath` with `text` (UTF-8) and mode 0600 only when nothing is
   * there, and never changes an entry that is: `exists` then. The file
   * appears whole or not at all, so a reader never sees half of it. For a
   * secret that must never be replaced, such as the view HMAC key.
   */
  createExclusive(relPath: string, text: string): Result<"created" | "exists", DataFsError>;
}

/**
 * Creates the data dir (and missing parents) with mode 0700 when it is
 * missing, and returns the writer for it.
 */
export function openDataFs(dataDir: string, platform: string): Result<DataFs, DataFsError> {
  const made = makeDir(dataDir);
  if (made.kind === "error") return made;
  return ok({
    dataDir,
    ensurePrivateFile: (relPath) => ensurePrivateFile(dataDir, relPath),
    narrowIfPresent: (relPath) => narrowIfPresent(dataDir, relPath),
    writeAtomic: (relPath, text) => writeAtomic(dataDir, relPath, text, platform),
    createExclusive: (relPath, text) => createExclusive(dataDir, relPath, text, platform),
  });
}

// A directory that already exists keeps its mode: LOMET_HOME may name one the
// user made for other things too. Only a directory created here is set to
// 0700, after mkdir, so the umask cannot change it.
function makeDir(dir: string): Result<void, DataFsError> {
  let firstCreated: string | undefined;
  try {
    firstCreated = fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  } catch (error) {
    if (systemErrorCode(error) === "EEXIST") return err({ kind: "not-a-directory", path: dir });
    return err(ioFailed("mkdir", error, dir));
  }
  if (firstCreated === undefined) {
    let stats: fs.Stats;
    try {
      stats = fs.statSync(dir);
    } catch (error) {
      return err(ioFailed("stat", error, dir));
    }
    return stats.isDirectory() ? ok(undefined) : err({ kind: "not-a-directory", path: dir });
  }
  try {
    fs.chmodSync(dir, DIR_MODE);
  } catch (error) {
    return err(ioFailed("chmod", error, dir));
  }
  return ok(undefined);
}

export type DataDirMode =
  | { readonly kind: "missing" }
  | { readonly kind: "not-a-directory" }
  /** `mode` is the permission bits only (`mode & 0o777`). */
  | { readonly kind: "directory"; readonly mode: number };

/**
 * The permission bits of the data dir, for `lomet doctor`. It creates and
 * changes nothing: a directory that already exists keeps its mode (makeDir),
 * so doctor can only warn when group or others have access. A link is
 * followed, as openDataFs follows it.
 */
export function readDataDirMode(dataDir: string): Result<DataDirMode, IoFailed> {
  let stats: fs.Stats;
  try {
    stats = fs.statSync(dataDir);
  } catch (error) {
    const code = systemErrorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return ok({ kind: "missing" });
    return err(ioFailed("stat", error, dataDir));
  }
  if (!stats.isDirectory()) return ok({ kind: "not-a-directory" });
  return ok({ kind: "directory", mode: stats.mode & 0o777 });
}

export type DataFileMode =
  | { readonly kind: "missing" }
  /** A link, a directory or anything else that is not a regular file. */
  | { readonly kind: "not-a-file" }
  /** `mode` is the permission bits only (`mode & 0o777`). */
  | { readonly kind: "file"; readonly mode: number };

/**
 * The permission bits of a file in the data dir, for `lomet doctor`. It
 * changes nothing, and a link is not followed: Lomet never reads a key
 * through one (readDataFile).
 */
export function readDataFileMode(
  dataDir: string,
  relPath: string,
): Result<DataFileMode, DataFsError> {
  const target = targetPath(dataDir, relPath);
  if (target.kind === "invalid-path") return err(target);
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(target.osPath);
  } catch (error) {
    const code = systemErrorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return ok({ kind: "missing" });
    return err(ioFailed("stat", error, target.osPath));
  }
  if (!stats.isFile()) return ok({ kind: "not-a-file" });
  return ok({ kind: "file", mode: stats.mode & 0o777 });
}

type Target =
  { readonly kind: "ok"; readonly osPath: string; readonly parent: string } | InvalidPath;

function targetPath(dataDir: string, relPath: string): Target {
  const parsed = parseRepoPath(relPath);
  if (parsed.kind === "invalid-path") return parsed;
  if (parsed.segments.length === 0) return { kind: "invalid-path", reason: "empty" };
  const osPath = path.join(dataDir, ...parsed.segments);
  return { kind: "ok", osPath, parent: path.dirname(osPath) };
}

function ensurePrivateFile(dataDir: string, relPath: string): Result<string, DataFsError> {
  const target = targetPath(dataDir, relPath);
  if (target.kind === "invalid-path") return err(target);
  const made = makeDir(target.parent);
  if (made.kind === "error") return made;
  try {
    // "wx" never follows or truncates an existing entry; EEXIST means another
    // process, or an earlier run, already made it.
    fs.closeSync(fs.openSync(target.osPath, "wx", FILE_MODE));
  } catch (error) {
    if (systemErrorCode(error) !== "EEXIST") return err(ioFailed("open", error, target.osPath));
  }
  const narrowed = narrowFile(target.osPath, "required");
  return narrowed.kind === "ok" ? ok(target.osPath) : narrowed;
}

function narrowIfPresent(dataDir: string, relPath: string): Result<void, DataFsError> {
  const target = targetPath(dataDir, relPath);
  if (target.kind === "invalid-path") return err(target);
  return narrowFile(target.osPath, "optional");
}

/**
 * Sets a regular file (never a link or directory) to 0600. An optional file
 * may be missing, or vanish before the chmod: SQLite deletes `-wal` and
 * `-shm` when another process closes the last connection.
 */
function narrowFile(osPath: string, presence: "required" | "optional"): Result<void, DataFsError> {
  const missingIsFine = (error: unknown): boolean =>
    presence === "optional" && systemErrorCode(error) === "ENOENT";
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(osPath);
  } catch (error) {
    return missingIsFine(error) ? ok(undefined) : err(ioFailed("stat", error, osPath));
  }
  if (!stats.isFile()) return err({ kind: "not-a-file", path: osPath });
  try {
    fs.chmodSync(osPath, FILE_MODE);
  } catch (error) {
    return missingIsFine(error) ? ok(undefined) : err(ioFailed("chmod", error, osPath));
  }
  return ok(undefined);
}

function writeAtomic(
  dataDir: string,
  relPath: string,
  text: string,
  platform: string,
): Result<void, DataFsError> {
  const target = targetPath(dataDir, relPath);
  if (target.kind === "invalid-path") return err(target);
  const made = makeDir(target.parent);
  if (made.kind === "error") return made;
  return replaceFileAtomically(target.osPath, text, platform, FILE_MODE);
}

/**
 * A temp file in the same directory, written and fsynced, then hard-linked
 * to the target name. link() fails with EEXIST when anything is there, and
 * the name points at the whole file from the first moment, so two processes
 * racing never see a half-written file and never replace each other's.
 * The temp name is removed either way. A file system without hard links
 * reports `io-failed` (operation `link`); the caller treats that like any
 * other failure to create.
 */
function createExclusive(
  dataDir: string,
  relPath: string,
  text: string,
  platform: string,
): Result<"created" | "exists", DataFsError> {
  const target = targetPath(dataDir, relPath);
  if (target.kind === "invalid-path") return err(target);
  const made = makeDir(target.parent);
  if (made.kind === "error") return made;
  const tempName = `.${path.basename(target.osPath)}.${randomBytes(6).toString("hex")}.tmp`;
  const tempPath = path.join(target.parent, tempName);
  let fd: number;
  try {
    fd = fs.openSync(tempPath, "wx", FILE_MODE);
  } catch (error) {
    return err(ioFailed("open", error, tempPath));
  }
  const written = writeAndClose(fd, text, tempPath, FILE_MODE);
  if (written.kind === "error") return removeTemp(tempPath, written.error);
  let outcome: "created" | "exists" = "created";
  try {
    fs.linkSync(tempPath, target.osPath);
  } catch (error) {
    if (systemErrorCode(error) !== "EEXIST") {
      return removeTemp(tempPath, ioFailed("link", error, target.osPath));
    }
    outcome = "exists";
  }
  try {
    fs.unlinkSync(tempPath);
  } catch (error) {
    return err({
      kind: "temp-not-removed",
      tempPath,
      code: systemErrorCode(error),
      cause: ioFailed("unlink", error, tempPath),
    });
  }
  if (outcome === "exists" || platform === "win32") return ok(outcome);
  const synced = syncDir(target.parent);
  return synced.kind === "ok" ? ok(outcome) : synced;
}

/**
 * Replaces the file at an absolute `osPath`, whose parent directory exists,
 * with `text` (UTF-8): a temp file with exactly `mode` in the same directory,
 * fsync, rename, then fsync of the directory. A failed write removes its
 * temp file. Also used by src/fs/host-config.ts for files outside the data
 * dir, so both share one atomic writer.
 */
export function replaceFileAtomically(
  osPath: string,
  text: string,
  platform: string,
  mode: number,
): Result<void, DataFsError> {
  const parent = path.dirname(osPath);
  // A random suffix and O_EXCL keep two writers from sharing a temp file.
  const tempName = `.${path.basename(osPath)}.${randomBytes(6).toString("hex")}.tmp`;
  const tempPath = path.join(parent, tempName);
  let fd: number;
  try {
    fd = fs.openSync(tempPath, "wx", mode);
  } catch (error) {
    return err(ioFailed("open", error, tempPath));
  }
  const written = writeAndClose(fd, text, tempPath, mode);
  const placed = written.kind === "ok" ? rename(tempPath, osPath, platform) : written;
  if (placed.kind === "error") return removeTemp(tempPath, placed.error);
  // Windows cannot open a directory to fsync it; NTFS journals the rename.
  return platform === "win32" ? ok(undefined) : syncDir(parent);
}

/**
 * Creates a new file with exactly `mode` and writes `text`, or reports
 * `exists` and touches nothing. A failed write removes the partial file.
 * Used for backups, which must never replace an earlier backup.
 */
export function createFileExclusive(
  osPath: string,
  text: string,
  mode: number,
): Result<"created" | "exists", DataFsError> {
  let fd: number;
  try {
    fd = fs.openSync(osPath, "wx", mode);
  } catch (error) {
    if (systemErrorCode(error) === "EEXIST") return ok("exists");
    return err(ioFailed("open", error, osPath));
  }
  const written = writeAndClose(fd, text, osPath, mode);
  return written.kind === "ok" ? ok("created") : removeTemp(osPath, written.error);
}

export type DataFileRead =
  { readonly kind: "missing" } | { readonly kind: "text"; readonly text: string };

export type DataFileReadError =
  | IoFailed
  | InvalidPath
  | { readonly kind: "not-a-file"; readonly path: string }
  | { readonly kind: "too-large"; readonly path: string; readonly maxBytes: number }
  | { readonly kind: "not-utf8"; readonly path: string };

/**
 * Reads a UTF-8 file in the data dir without creating anything, so a dry
 * run can read config.toml before the data dir exists. A link is not
 * followed: everything Lomet keeps in the data dir is a regular file.
 */
export function readDataFile(
  dataDir: string,
  relPath: string,
  maxBytes: number,
): Result<DataFileRead, DataFileReadError> {
  const target = targetPath(dataDir, relPath);
  if (target.kind === "invalid-path") return err(target);
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(target.osPath);
  } catch (error) {
    const code = systemErrorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return ok({ kind: "missing" });
    return err(ioFailed("stat", error, target.osPath));
  }
  if (!stats.isFile()) return err({ kind: "not-a-file", path: target.osPath });
  const read = readUtf8File(target.osPath, maxBytes);
  return read.kind === "ok" ? ok({ kind: "text", text: read.value }) : read;
}

/**
 * Reads a whole file as strict UTF-8, refusing one over `maxBytes`. The size
 * is checked on the open descriptor, so a file that grows after a stat is
 * still caught.
 */
export function readUtf8File(
  osPath: string,
  maxBytes: number,
): Result<
  string,
  | IoFailed
  | { readonly kind: "too-large"; readonly path: string; readonly maxBytes: number }
  | { readonly kind: "not-utf8"; readonly path: string }
> {
  let fd: number;
  try {
    fd = fs.openSync(osPath, "r");
  } catch (error) {
    return err(ioFailed("open", error, osPath));
  }
  let read = readUpTo(fd, maxBytes + 1, osPath);
  try {
    fs.closeSync(fd);
  } catch (error) {
    if (read.kind === "ok") read = err(ioFailed("close", error, osPath));
  }
  if (read.kind === "error") return read;
  // One byte past the cap tells "exactly the cap" from "too large".
  if (read.value.length > maxBytes) return err({ kind: "too-large", path: osPath, maxBytes });
  const decoded = decodeUtf8(read.value);
  return decoded === undefined ? err({ kind: "not-utf8", path: osPath }) : ok(decoded);
}

function readUpTo(fd: number, limit: number, osPath: string): Result<Buffer, IoFailed> {
  const buffer = Buffer.alloc(limit);
  let filled = 0;
  try {
    while (filled < limit) {
      const count = fs.readSync(fd, buffer, filled, limit - filled, null);
      if (count === 0) break;
      filled += count;
    }
  } catch (error) {
    return err(ioFailed("read", error, osPath));
  }
  return ok(buffer.subarray(0, filled));
}

const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true });

function decodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    return STRICT_UTF8.decode(bytes);
  } catch (error) {
    // A fatal decoder throws TypeError for invalid bytes; anything else is a bug.
    if (error instanceof TypeError) return undefined;
    throw error;
  }
}

/** Writes, fsyncs and closes. The first failure is the one reported. */
function writeAndClose(
  fd: number,
  text: string,
  tempPath: string,
  mode: number,
): Result<void, IoFailed> {
  let outcome: Result<void, IoFailed> = ok(undefined);
  try {
    // open() applies the umask; the file gets exactly `mode`.
    fs.fchmodSync(fd, mode);
  } catch (error) {
    outcome = err(ioFailed("chmod", error, tempPath));
  }
  try {
    if (outcome.kind === "ok") fs.writeFileSync(fd, text, "utf8");
  } catch (error) {
    outcome = err(ioFailed("write", error, tempPath));
  }
  if (outcome.kind === "ok") {
    try {
      fs.fsyncSync(fd);
    } catch (error) {
      outcome = err(ioFailed("fsync", error, tempPath));
    }
  }
  try {
    fs.closeSync(fd);
  } catch (error) {
    if (outcome.kind === "ok") outcome = err(ioFailed("close", error, tempPath));
  }
  return outcome;
}

// Windows refuses a rename over a file that another process has open at that
// moment (a reader, another writer's rename, a virus scanner) with EPERM,
// EACCES or EBUSY. That clears within moments, so the rename is tried again
// after each of these waits, about 2.3 seconds in all, as graceful-fs does.
// Two `lomet mcp` servers updating the markdown view at once hit this.
const WINDOWS_RENAME_WAITS_MS: readonly number[] = [10, 20, 40, 80, 160, 320, 640, 1000];
const WINDOWS_BUSY_CODES: ReadonlySet<string> = new Set(["EPERM", "EACCES", "EBUSY"]);

function rename(from: string, to: string, platform: string): Result<void, IoFailed> {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return ok(undefined);
    } catch (error) {
      const busy = platform === "win32" && WINDOWS_BUSY_CODES.has(systemErrorCode(error));
      const wait = busy ? WINDOWS_RENAME_WAITS_MS[attempt] : undefined;
      if (wait === undefined) return err(ioFailed("rename", error, to));
      sleepSync(wait);
    }
  }
}

/** Blocks this thread for `ms`; the writers here are synchronous. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function removeTemp(tempPath: string, cause: IoFailed): Result<never, DataFsError> {
  try {
    fs.unlinkSync(tempPath);
  } catch (error) {
    return err({ kind: "temp-not-removed", tempPath, code: systemErrorCode(error), cause });
  }
  return err(cause);
}

/** fsyncs the directory after a rename. The first failure is the one reported. */
function syncDir(dir: string): Result<void, DataFsError> {
  const notDurable = (error: unknown): Result<never, DataFsError> =>
    err({ kind: "not-durable", path: dir, code: systemErrorCode(error) });
  let fd: number;
  try {
    fd = fs.openSync(dir, "r");
  } catch (error) {
    return notDurable(error);
  }
  let outcome: Result<void, DataFsError> = ok(undefined);
  try {
    fs.fsyncSync(fd);
  } catch (error) {
    outcome = notDurable(error);
  }
  try {
    fs.closeSync(fd);
  } catch (error) {
    if (outcome.kind === "ok") outcome = notDurable(error);
  }
  return outcome;
}

export function ioFailed(operation: DataFsOperation, error: unknown, osPath: string): IoFailed {
  return { kind: "io-failed", operation, code: systemErrorCode(error), path: osPath };
}
