// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The only module that touches the disk (docs/architecture.md sections 3, 5 and 13).
// Every path is a POSIX path relative to the root. The real path of every
// target must stay inside realpath(root); anything else is an outcome value,
// never a read.

import * as fs from "node:fs";
import * as path from "node:path";

export const DEFAULT_MAX_BYTES = 1024 * 1024;

export type InvalidPathReason =
  "empty" | "absolute" | "empty-segment" | "dot-dot" | "backslash" | "nul";

export interface InvalidPath {
  readonly kind: "invalid-path";
  readonly reason: InvalidPathReason;
}

export interface OutsideRoot {
  readonly kind: "outside-root";
}

export interface Missing {
  readonly kind: "missing";
}

export interface Unreadable {
  readonly kind: "unreadable";
  /** The Node error code, for example `EACCES` or `ELOOP`. */
  readonly code: string;
}

export type ReadTextOutcome =
  | { readonly kind: "ok"; readonly text: string }
  | { readonly kind: "too-large"; readonly maxBytes: number }
  | { readonly kind: "not-a-file" }
  | Missing
  | OutsideRoot
  | InvalidPath
  | Unreadable;

/**
 * What the file system said of a file as it was read: its size, its change
 * and modification times in nanoseconds, its inode and its device. A write
 * to the file changes at least the change time.
 */
export interface FileStamp {
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  readonly ino: bigint;
  readonly dev: bigint;
}

export type StampedReadOutcome =
  | {
      readonly kind: "ok";
      readonly text: string;
      /**
       * The file's stamp, equal before and after the read; undefined when it
       * changed while it was read, so the text may match neither stamp.
       */
      readonly stamp: FileStamp | undefined;
    }
  | Exclude<ReadTextOutcome, { readonly kind: "ok" }>;

export type TargetKind = "file" | "directory" | "other";
export type EntryKind = TargetKind | "symlink";

export type SymlinkTarget =
  | {
      readonly kind: "inside";
      /** POSIX path of the resolved target, relative to the root. */
      readonly path: string;
      readonly targetKind: TargetKind;
    }
  | OutsideRoot
  /** A dangling link or a loop. */
  | { readonly kind: "broken" };

export type StatOutcome =
  | { readonly kind: "file"; readonly size: number }
  | { readonly kind: "directory" }
  | { readonly kind: "other" }
  | { readonly kind: "symlink"; readonly target: SymlinkTarget }
  | Missing
  | OutsideRoot
  | InvalidPath
  | Unreadable;

export interface DirEntry {
  readonly name: string;
  readonly kind: EntryKind;
}

export type ListDirOutcome =
  | { readonly kind: "ok"; readonly entries: readonly DirEntry[] }
  | { readonly kind: "not-a-directory" }
  | Missing
  | OutsideRoot
  | InvalidPath
  | Unreadable;

export interface RepoFs {
  /** Read a UTF-8 text file. BOM stripped, CRLF and lone CR become LF. */
  readText(relPath: string, maxBytes?: number): ReadTextOutcome;
  /** lstat semantics for the last segment; a symlink reports where it leads. */
  stat(relPath: string): StatOutcome;
  /** True for a file, directory or other entry, or a symlink that resolves inside the root. */
  exists(relPath: string): boolean;
  /** Entries sorted by name in code unit order, so the result is locale independent. */
  listDir(relPath: string): ListDirOutcome;
}

/** A RepoFs on the real disk, which can also say what a file's stamp was as it was read. */
export interface StampedRepoFs extends RepoFs {
  /** readText, with the file's stamp (for the delete check's "text" cache). */
  readTextStamped(relPath: string, maxBytes?: number): StampedReadOutcome;
}

export type CreateRepoFsOutcome =
  | { readonly kind: "ok"; readonly repoFs: StampedRepoFs }
  | { readonly kind: "not-a-directory" }
  | Missing
  | Unreadable;

export function createRepoFs(rootDir: string): CreateRepoFsOutcome {
  const real = realDirectory(rootDir);
  return real.kind === "ok" ? { kind: "ok", repoFs: makeRepoFs(real.path) } : real;
}

export type RealDirectoryOutcome =
  | { readonly kind: "ok"; readonly path: string }
  | { readonly kind: "not-a-directory" }
  | Missing
  | Unreadable;

/**
 * The real path of a folder, with every link on the way resolved. `dir` is
 * an absolute OS path. Project folders are stored and compared as these
 * (docs/memory-design.md section 9).
 */
export function realDirectory(dir: string): RealDirectoryOutcome {
  let realPath: string;
  try {
    realPath = fs.realpathSync.native(dir);
  } catch (error) {
    return failure(error);
  }
  const entry = statEntry(realPath, "stat");
  if (entry.kind !== "found") return entry;
  if (!entry.stats.isDirectory()) return { kind: "not-a-directory" };
  return { kind: "ok", path: realPath };
}

type Resolved =
  { readonly kind: "inside"; readonly realPath: string } | OutsideRoot | Missing | Unreadable;

function makeRepoFs(realRoot: string): StampedRepoFs {
  const rootPrefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
  const isInside = (realTarget: string): boolean =>
    realTarget === realRoot || realTarget.startsWith(rootPrefix);
  const toRepoPath = (realTarget: string): string => {
    const relative = path.relative(realRoot, realTarget);
    return relative === "" ? "." : relative.split(path.sep).join("/");
  };

  // Resolve every symlink on the path and confirm the result is inside the root.
  const resolveInside = (segments: readonly string[]): Resolved => {
    let realTarget: string;
    try {
      realTarget = fs.realpathSync.native(path.join(realRoot, ...segments));
    } catch (error) {
      return failure(error);
    }
    return isInside(realTarget)
      ? { kind: "inside", realPath: realTarget }
      : { kind: "outside-root" };
  };

  const symlinkOutcome = (resolved: Resolved): StatOutcome => {
    const broken: StatOutcome = { kind: "symlink", target: { kind: "broken" } };
    switch (resolved.kind) {
      case "outside-root":
        return { kind: "symlink", target: resolved };
      case "missing":
        return broken;
      case "unreadable":
        return resolved.code === "ELOOP" ? broken : resolved;
      case "inside": {
        const target = statEntry(resolved.realPath, "stat");
        if (target.kind === "missing") return broken;
        if (target.kind === "unreadable") return target;
        return {
          kind: "symlink",
          target: {
            kind: "inside",
            path: toRepoPath(resolved.realPath),
            targetKind: targetKind(target.stats),
          },
        };
      }
    }
  };

  const readInside = (relPath: string, maxBytes: number, stamped: boolean): StampedReadOutcome => {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
      throw new RangeError(`maxBytes must be a non-negative safe integer, got ${String(maxBytes)}`);
    }
    const parsed = parseRepoPath(relPath);
    if (parsed.kind === "invalid-path") return parsed;
    const resolved = resolveInside(parsed.segments);
    if (resolved.kind !== "inside") return resolved;
    return readContained(resolved.realPath, maxBytes, stamped);
  };

  const readText = (relPath: string, maxBytes: number = DEFAULT_MAX_BYTES): ReadTextOutcome => {
    const outcome = readInside(relPath, maxBytes, false);
    return outcome.kind === "ok" ? { kind: "ok", text: outcome.text } : outcome;
  };

  const readTextStamped = (
    relPath: string,
    maxBytes: number = DEFAULT_MAX_BYTES,
  ): StampedReadOutcome => readInside(relPath, maxBytes, true);

  const stat = (relPath: string): StatOutcome => {
    const parsed = parseRepoPath(relPath);
    if (parsed.kind === "invalid-path") return parsed;
    const last = parsed.segments.at(-1);
    if (last === undefined) return { kind: "directory" };
    // lstat follows symlinks in parent segments, so the parent chain is
    // resolved and checked for containment first; only the last segment is
    // lstat'ed.
    const parent = resolveInside(parsed.segments.slice(0, -1));
    if (parent.kind !== "inside") return parent;
    const osPath = path.join(parent.realPath, last);
    const entry = statEntry(osPath, "lstat");
    if (entry.kind !== "found") return entry;
    if (isSymlinkOrJunction(osPath, entry.stats))
      return symlinkOutcome(resolveInside(parsed.segments));
    if (entry.stats.isFile()) return { kind: "file", size: entry.stats.size };
    return { kind: targetKind(entry.stats) === "directory" ? "directory" : "other" };
  };

  const exists = (relPath: string): boolean => {
    const outcome = stat(relPath);
    switch (outcome.kind) {
      case "file":
      case "directory":
      case "other":
        return true;
      case "symlink":
        return outcome.target.kind === "inside";
      default:
        return false;
    }
  };

  const listDir = (relPath: string): ListDirOutcome => {
    const parsed = parseRepoPath(relPath);
    if (parsed.kind === "invalid-path") return parsed;
    const resolved = resolveInside(parsed.segments);
    if (resolved.kind !== "inside") return resolved;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(resolved.realPath, { withFileTypes: true });
    } catch (error) {
      if (systemErrorCode(error) === "ENOTDIR") return { kind: "not-a-directory" };
      return failure(error);
    }
    const entries = dirents
      .map((dirent): DirEntry => ({
        name: dirent.name,
        kind: direntKind(dirent, path.join(resolved.realPath, dirent.name)),
      }))
      .sort((left, right) => compareCodeUnits(left.name, right.name));
    return { kind: "ok", entries };
  };

  return { readText, readTextStamped, stat, exists, listDir };
}

/** What is at a repo path; the same shape as `PathPresence` in core/types. */
export type PathPresence = "file" | "directory" | "missing" | "outside-root" | "unreadable";

/**
 * The path check's view of the disk (docs/architecture.md section 7): lstat on the last
 * segment, so a dangling symlink still counts as present, while a symlink
 * that escapes the root is reported as outside it.
 */
export function probePath(repoFs: RepoFs, relPath: string): PathPresence {
  const outcome = repoFs.stat(relPath);
  switch (outcome.kind) {
    case "file":
    case "other":
      return "file";
    case "directory":
      return "directory";
    case "symlink":
      if (outcome.target.kind === "outside-root") return "outside-root";
      return outcome.target.kind === "inside" && outcome.target.targetKind === "directory"
        ? "directory"
        : "file";
    case "missing":
    case "outside-root":
      return outcome.kind;
    case "invalid-path":
    case "unreadable":
      return "unreadable";
  }
}

// O_NONBLOCK keeps open() from waiting forever on a FIFO; fstat then rejects
// it before any read. Windows has no FIFOs and leaves the constant undefined,
// which a bitwise OR treats as 0.
const openFlags = fs.constants.O_RDONLY | fs.constants.O_NONBLOCK;

function readContained(realPath: string, maxBytes: number, stamped: boolean): StampedReadOutcome {
  let outcome: StampedReadOutcome;
  try {
    const fd = fs.openSync(realPath, openFlags);
    try {
      outcome = stamped ? readStampedFile(fd, maxBytes) : readOpenFile(fd, maxBytes);
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    // Windows refuses to open a directory instead of letting fstat report it.
    if (systemErrorCode(error) === "EISDIR") return { kind: "not-a-file" };
    return failure(error);
  }
  return outcome;
}

function readOpenFile(fd: number, maxBytes: number): StampedReadOutcome {
  const stats = fs.fstatSync(fd);
  if (!stats.isFile()) return { kind: "not-a-file" };
  if (stats.size > maxBytes) return { kind: "too-large", maxBytes };
  // One byte past the cap detects a file that grew after fstat.
  const bytes = readAtMost(fd, maxBytes + 1, stats.size + 1);
  if (bytes.length > maxBytes) return { kind: "too-large", maxBytes };
  return { kind: "ok", text: decodeText(bytes), stamp: undefined };
}

/**
 * readOpenFile, with the file's stamp from fstat on the same descriptor
 * before and after the read. A stamp that differs means the file was
 * written while it was read, and no stamp is given.
 */
function readStampedFile(fd: number, maxBytes: number): StampedReadOutcome {
  const before = stampOf(fs.fstatSync(fd, { bigint: true }));
  const outcome = readOpenFile(fd, maxBytes);
  if (outcome.kind !== "ok") return outcome;
  const after = stampOf(fs.fstatSync(fd, { bigint: true }));
  return { ...outcome, stamp: sameStamp(before, after) ? after : undefined };
}

function stampOf(stats: fs.BigIntStats): FileStamp {
  return {
    size: stats.size,
    mtimeNs: stats.mtimeNs,
    ctimeNs: stats.ctimeNs,
    ino: stats.ino,
    dev: stats.dev,
  };
}

function sameStamp(left: FileStamp, right: FileStamp): boolean {
  return (
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs &&
    left.ino === right.ino &&
    left.dev === right.dev
  );
}

/**
 * Up to `limit` bytes. The buffer starts at `expected` (the size fstat gave,
 * plus one) and grows only for a file that grew, so a high cap, such as the
 * markdown view's, costs nothing for small files.
 */
function readAtMost(fd: number, limit: number, expected: number): Buffer {
  let buffer = Buffer.alloc(Math.max(1, Math.min(limit, expected)));
  let filled = 0;
  while (filled < limit) {
    if (filled === buffer.length) {
      const larger = Buffer.alloc(Math.min(limit, buffer.length * 2));
      buffer.copy(larger, 0, 0, filled);
      buffer = larger;
    }
    const bytesRead = fs.readSync(fd, buffer, filled, buffer.length - filled, null);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}

// TextDecoder strips a leading UTF-8 BOM by default (ignoreBOM: false).
const utf8 = new TextDecoder("utf-8");

function decodeText(bytes: Uint8Array): string {
  return utf8.decode(bytes).replace(/\r\n?/g, "\n");
}

export type ParsedPath =
  { readonly kind: "ok"; readonly segments: readonly string[] } | InvalidPath;

// Validates a POSIX relative path before any disk access. "." alone is the
// root; "." segments elsewhere are dropped. Backslashes are rejected because
// Windows treats them as separators, so they could smuggle in a ".." segment.
// Also used by data-fs for paths under the data dir.
export function parseRepoPath(relPath: string): ParsedPath {
  if (relPath === "") return invalid("empty");
  if (relPath.includes("\0")) return invalid("nul");
  if (relPath.includes("\\")) return invalid("backslash");
  if (relPath.startsWith("/") || /^[A-Za-z]:/.test(relPath)) return invalid("absolute");
  const segments: string[] = [];
  for (const segment of relPath.split("/")) {
    if (segment === "") return invalid("empty-segment");
    if (segment === "..") return invalid("dot-dot");
    if (segment !== ".") segments.push(segment);
  }
  return { kind: "ok", segments };
}

function invalid(reason: InvalidPathReason): InvalidPath {
  return { kind: "invalid-path", reason };
}

type StatEntry = { readonly kind: "found"; readonly stats: fs.Stats } | Missing | Unreadable;

function statEntry(osPath: string, mode: "stat" | "lstat"): StatEntry {
  try {
    const stats = mode === "lstat" ? fs.lstatSync(osPath) : fs.statSync(osPath);
    return { kind: "found", stats };
  } catch (error) {
    return failure(error);
  }
}

function targetKind(stats: fs.Stats): TargetKind {
  if (stats.isFile()) return "file";
  if (stats.isDirectory()) return "directory";
  return "other";
}

/**
 * Windows junctions are reparse points, but libuv only flags
 * IO_REPARSE_TAG_SYMLINK as a symbolic link, so lstat and readdir often
 * report a junction as a directory. readlinkSync succeeds on both, and
 * fails quickly on a real directory, so this stays platform-neutral
 * (src/cli/main.ts is the only module allowed to read `process`).
 */
function isSymlinkOrJunction(
  osPath: string,
  entry: { isSymbolicLink(): boolean; isDirectory(): boolean },
): boolean {
  if (entry.isSymbolicLink()) return true;
  if (!entry.isDirectory()) return false;
  try {
    fs.readlinkSync(osPath);
    return true;
  } catch {
    return false;
  }
}

function direntKind(dirent: fs.Dirent, osPath: string): EntryKind {
  if (isSymlinkOrJunction(osPath, dirent)) return "symlink";
  if (dirent.isFile()) return "file";
  if (dirent.isDirectory()) return "directory";
  return "other";
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

// Converts a system error into an outcome. ENOTDIR means a parent segment is
// a file, so the path cannot exist: that is "missing", not "unreadable".
function failure(error: unknown): Missing | Unreadable {
  const code = systemErrorCode(error);
  return code === "ENOENT" || code === "ENOTDIR"
    ? { kind: "missing" }
    : { kind: "unreadable", code };
}

/** The Node error code of a system error. Any other throw is a bug and is rethrown. */
export function systemErrorCode(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }
  // Not a system error, so it is a bug: let it surface.
  throw error;
}

/**
 * True when `dir` (an absolute OS path) has a `.git` entry of any kind: a
 * directory, or the file a worktree or submodule uses (docs/architecture.md D2). lstat
 * only; the entry is never read. An entry that cannot be inspected counts as
 * absent, so the search moves on to the parent.
 */
export function hasGitEntry(dir: string): boolean {
  return statEntry(path.join(dir, ".git"), "lstat").kind === "found";
}

export type WriteOutcome =
  | { readonly kind: "created" }
  | { readonly kind: "replaced" }
  /** The file exists and `overwrite` was false. */
  | { readonly kind: "exists" }
  /** Something other than a regular file is in the way (a symlink, a directory). */
  | { readonly kind: "not-a-file" }
  | InvalidPath
  | Unreadable;

// O_NOFOLLOW keeps a symlink swapped in after the lstat from redirecting the
// write outside the root. Windows leaves it undefined, which ORs as 0.
const createFlags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL;
// Replacing opens read-write and truncates afterwards: O_TRUNC without O_CREAT
// is refused on Windows, where the same open with an explicit ftruncate works.
const replaceFlags = fs.constants.O_RDWR | fs.constants.O_NOFOLLOW;

/**
 * Writes `text` to `fileName` directly inside `rootDir` (`lomet init`,
 * docs/architecture.md D4). Never follows a symlink and never replaces anything but a
 * regular file; without `overwrite` an existing file is left alone.
 */
export function writeRootFile(
  rootDir: string,
  fileName: string,
  text: string,
  overwrite: boolean,
): WriteOutcome {
  const parsed = parseRepoPath(fileName);
  if (parsed.kind === "invalid-path") return parsed;
  if (parsed.segments.length !== 1) return invalid("empty-segment");
  const target = path.join(rootDir, fileName);
  const existing = statEntry(target, "lstat");
  if (existing.kind === "unreadable") return existing;
  if (existing.kind === "found") {
    if (!existing.stats.isFile()) return { kind: "not-a-file" };
    if (!overwrite) return { kind: "exists" };
  }
  const replacing = existing.kind === "found";
  try {
    const fd = fs.openSync(target, replacing ? replaceFlags : createFlags, 0o644);
    try {
      if (replacing) fs.ftruncateSync(fd, 0);
      fs.writeFileSync(fd, text, "utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    // Another process created the file between the lstat and the open.
    if (systemErrorCode(error) === "EEXIST") return { kind: "exists" };
    const outcome = failure(error);
    return outcome.kind === "missing" ? { kind: "unreadable", code: "ENOENT" } : outcome;
  }
  return { kind: replacing ? "replaced" : "created" };
}
