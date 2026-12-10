// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The only module that touches Claude Code's settings.json
// (docs/memory-design.md A12, A15, section 5 "Host config edits"). It reads
// the file, writes a backup next to it, and replaces it atomically. What to
// change is decided in src/install/claude-code.ts, which never touches the
// disk itself. It also resolves the links of the node binaries on PATH for
// `lomet install`, which reads nothing else from them.

import * as fs from "node:fs";
import * as path from "node:path";
import { err, ok, type Result } from "../core/result.js";
import { isAbsoluteOn } from "./data-dir.js";
import {
  createFileExclusive,
  ioFailed,
  readUtf8File,
  replaceFileAtomically,
  type DataFsError,
  type IoFailed,
} from "./data-fs.js";
import { systemErrorCode } from "./safe-fs.js";

export const CLAUDE_DIR_NAME = ".claude";
export const CLAUDE_SETTINGS_FILE = "settings.json";
/** Claude Code reads its config dir from this variable when it is set. */
export const CLAUDE_CONFIG_DIR_VARIABLE = "CLAUDE_CONFIG_DIR";
export const MAX_HOST_SETTINGS_BYTES = 1024 * 1024;

const NEW_FILE_MODE = 0o600;
const NEW_DIR_MODE = 0o700;
const PERMISSION_BITS = 0o777;
/** Backups made in the same millisecond get -2 up to this suffix. */
const MAX_BACKUP_ATTEMPTS = 9;

export interface HostPathInputs {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
  readonly homeDir: string | undefined;
}

export type HostPathError =
  | { readonly kind: "no-home-dir" }
  | { readonly kind: "relative-claude-config-dir"; readonly value: string };

/** `$CLAUDE_CONFIG_DIR/settings.json` when set, else `<home>/.claude/settings.json`. */
export function claudeSettingsPath(inputs: HostPathInputs): Result<string, HostPathError> {
  const paths = inputs.platform === "win32" ? path.win32 : path.posix;
  const override = inputs.env[CLAUDE_CONFIG_DIR_VARIABLE];
  if (override !== undefined && override !== "") {
    if (!isAbsoluteOn(inputs.platform, override))
      return err({ kind: "relative-claude-config-dir", value: override });
    return ok(paths.join(override, CLAUDE_SETTINGS_FILE));
  }
  if (inputs.homeDir === undefined || !isAbsoluteOn(inputs.platform, inputs.homeDir))
    return err({ kind: "no-home-dir" });
  return ok(paths.join(inputs.homeDir, CLAUDE_DIR_NAME, CLAUDE_SETTINGS_FILE));
}

export type HostFileRead =
  | { readonly kind: "missing" }
  /** `mode` holds the permission bits, kept when the file is replaced. */
  | { readonly kind: "text"; readonly text: string; readonly mode: number };

export type HostConfigError =
  | DataFsError
  | { readonly kind: "too-large"; readonly path: string; readonly maxBytes: number }
  | { readonly kind: "not-utf8"; readonly path: string }
  /** Every backup name for this moment is taken. */
  | { readonly kind: "backup-exists"; readonly path: string };

/** Reads settings.json, following a link (dotfile managers link it). */
export function readHostFile(osPath: string): Result<HostFileRead, HostConfigError> {
  let stats: fs.Stats;
  try {
    stats = fs.statSync(osPath);
  } catch (error) {
    const code = systemErrorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return ok({ kind: "missing" });
    return err(ioFailed("stat", error, osPath));
  }
  if (!stats.isFile()) return err({ kind: "not-a-file", path: osPath });
  const read = readUtf8File(osPath, MAX_HOST_SETTINGS_BYTES);
  if (read.kind === "error") return read;
  return ok({ kind: "text", text: read.value, mode: stats.mode & PERMISSION_BITS });
}

/**
 * Writes `text` (the file as it was read) to a new
 * `<file>.lomet-backup-<stamp>` next to it, mode 0600, and returns that
 * path. An existing backup is never replaced. `stamp` comes from the
 * injected clock.
 */
export function backupHostFile(
  osPath: string,
  text: string,
  stamp: string,
): Result<string, HostConfigError> {
  const base = `${osPath}.lomet-backup-${stamp}`;
  for (let attempt = 1; attempt <= MAX_BACKUP_ATTEMPTS; attempt++) {
    const backupPath = attempt === 1 ? base : `${base}-${String(attempt)}`;
    const created = createFileExclusive(backupPath, text, NEW_FILE_MODE);
    if (created.kind === "error") return created;
    if (created.value === "created") return ok(backupPath);
  }
  return err({ kind: "backup-exists", path: base });
}

/**
 * Replaces settings.json atomically. A link is followed and its target is
 * replaced, so a settings file kept in a dotfiles repo stays linked. A new
 * file gets mode 0600; an existing one keeps `mode`. A missing parent
 * directory is created 0700.
 */
export function writeHostFile(
  osPath: string,
  text: string,
  platform: string,
  mode: number | undefined,
): Result<void, HostConfigError> {
  const target = resolveTarget(osPath);
  if (target.kind === "error") return target;
  if (target.value.kind === "missing") {
    try {
      fs.mkdirSync(path.dirname(osPath), { recursive: true, mode: NEW_DIR_MODE });
    } catch (error) {
      return err(ioFailed("mkdir", error, path.dirname(osPath)));
    }
  }
  const destination = target.value.kind === "found" ? target.value.realPath : osPath;
  return replaceFileAtomically(destination, text, platform, mode ?? NEW_FILE_MODE);
}

type Target = { readonly kind: "found"; readonly realPath: string } | { readonly kind: "missing" };

function resolveTarget(osPath: string): Result<Target, IoFailed> {
  try {
    return ok({ kind: "found", realPath: fs.realpathSync(osPath) });
  } catch (error) {
    if (systemErrorCode(error) === "ENOENT") return ok({ kind: "missing" });
    return err(ioFailed("stat", error, osPath));
  }
}

/**
 * `osPath` with every link resolved. `lomet install` compares the node
 * binaries on PATH with the running one through it
 * (src/install/stable-path.ts).
 */
export function hostRealPath(osPath: string): Result<string, IoFailed> {
  try {
    return ok(fs.realpathSync.native(osPath));
  } catch (error) {
    return err(ioFailed("stat", error, osPath));
  }
}
