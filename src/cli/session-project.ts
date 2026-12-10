// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The project of an AI session, for `lomet mcp` and the SessionStart hook
// (docs/memory-design.md section 9): LOMET_PROJECT, then the working folder.
// Neither has a `--project` flag; `lomet now` passes its own.

import { isAbsoluteOn } from "../fs/data-dir.js";
import { realDirectory } from "../fs/safe-fs.js";
import {
  PROJECT_VARIABLE,
  resolveCurrentProject,
  type CurrentProject,
} from "../memory/current-project.js";
import type { Database } from "../store/db.js";

export interface SessionPlace {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
  /** The working folder as given: the process's, or the hook input's `cwd`. */
  readonly cwd: string | undefined;
  /** A user command with no person at the keyboard: see CurrentProjectInputs. */
  readonly everyNameNeedsFolder?: boolean;
}

/**
 * The real path of a working folder, or undefined when there is none, it is
 * not an absolute path, or it is not a folder Lomet can resolve. The project
 * is then unknown, which means Me only.
 */
export function realWorkingFolder(platform: string, cwd: string | undefined): string | undefined {
  if (cwd === undefined || !isAbsoluteOn(platform, cwd)) return undefined;
  const real = realDirectory(cwd);
  return real.kind === "ok" ? real.path : undefined;
}

/**
 * Whether a project's saved folder is gone or no longer resolves to itself
 * (moved, renamed, a link put in its place, a drive not mounted). Folders
 * are stored as real paths, so no session can be in the project through its
 * folder then; it is in no project, and the AI saves to Me.
 */
export function projectFolderMissing(folder: string | null): boolean {
  if (folder === null) return false;
  const real = realDirectory(folder);
  return real.kind !== "ok" || real.path !== folder;
}

export function resolveSessionProject(database: Database, place: SessionPlace): CurrentProject {
  const resolved = resolveCurrentProject(database, {
    flagName: undefined,
    envName: place.env[PROJECT_VARIABLE],
    workingFolder: realWorkingFolder(place.platform, place.cwd),
    platform: place.platform,
    everyNameNeedsFolder: place.everyNameNeedsFolder === true,
  });
  // Only a `--project` name can be refused, and none is passed here.
  if (resolved.kind === "error") throw new Error("a session project was refused without a flag");
  return resolved.value;
}
