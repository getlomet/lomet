// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Where the memory data lives (docs/memory-design.md A2). Pure: the caller
// passes the environment variables, the platform and the home directory that
// cli/main read from `process` and `os`; nothing here touches the disk.

import * as path from "node:path";
import { err, ok, type Result } from "../core/result.js";

export const DATA_DIR_NAME = ".lomet";
export const BRAIN_DB_FILE = "brain.db";
/**
 * The per-machine key for the fingerprints of files the user edited after a
 * delete (docs/memory-design.md section 8.4). Its own file, never in the
 * database.
 */
export const VIEW_HMAC_KEY_FILE = "view-hmac.key";

export interface DataDirInputs {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** `process.platform`; "win32" selects Windows path rules. */
  readonly platform: string;
  /** `os.homedir()`, or undefined when it is not known. */
  readonly homeDir: string | undefined;
}

export type DataDirError =
  /** LOMET_HOME is set to a relative path, which would move with the cwd. */
  | { readonly kind: "relative-lomet-home"; readonly value: string }
  | { readonly kind: "no-home-dir" };

/** LOMET_HOME when set and non-empty, otherwise `<home>/.lomet`. */
export function resolveDataDir(inputs: DataDirInputs): Result<string, DataDirError> {
  const paths = inputs.platform === "win32" ? path.win32 : path.posix;
  const override = inputs.env.LOMET_HOME;
  const isAbsolute = (value: string): boolean => isAbsoluteOn(inputs.platform, value);
  if (override !== undefined && override !== "") {
    if (!isAbsolute(override)) return err({ kind: "relative-lomet-home", value: override });
    return ok(paths.normalize(override));
  }
  if (inputs.homeDir === undefined || !isAbsolute(inputs.homeDir)) {
    return err({ kind: "no-home-dir" });
  }
  return ok(paths.join(inputs.homeDir, DATA_DIR_NAME));
}

// path.win32.isAbsolute accepts "\data", which is relative to the current
// drive. A data dir needs a drive letter (C:\) or a UNC root (\\server).
const WINDOWS_ROOT = /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/;

/** An absolute path on `platform`; on Windows it needs a drive or UNC root. */
export function isAbsoluteOn(platform: string, value: string): boolean {
  return platform === "win32" ? WINDOWS_ROOT.test(value) : path.posix.isAbsolute(value);
}
