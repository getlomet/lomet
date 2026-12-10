// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// What a terminal command shows (docs/memory-design.md section 10). Every
// user command finds the current project as `lomet now` does
// (LOMET_PROJECT, then the folder; unknown means Me only) and shows Me and
// that project only, the same layer an AI session in this place reads over
// MCP. So an AI with a shell sees no more through the CLI than through MCP.
// Only a person at the keyboard sees more: `--all` shows every layer, and a
// lesson that is not in Me shows only to them (memory/reach.ts).

import type { CurrentProject } from "../memory/current-project.js";
import { EVERY_LAYER, type CardReach } from "../memory/reach.js";
import { sessionLayer } from "../memory/current-project.js";
import { projectEnvSecretOutsideLines, projectEnvUnknownLines } from "../messages.js";
import type { Environment } from "../output/env.js";
import type { Database } from "../store/db.js";
import { resolveSessionProject } from "./session-project.js";
import { personAtKeyboard } from "./terminal-gate.js";

/** Where a terminal command runs: its environment and working folder. */
export interface UserPlace {
  readonly environment: Environment;
  /** Absolute current directory. */
  readonly cwd: string;
}

export interface UserView {
  readonly current: CurrentProject;
  /** The cards the command may show: Me and the current project, or every layer. */
  readonly reach: CardReach;
  /** stderr lines for a LOMET_PROJECT Lomet could not use; empty when there is none. */
  readonly warning: readonly string[];
}

/**
 * The current project of a user command. With no person at the keyboard,
 * LOMET_PROJECT chooses any project only from inside its folder
 * (memory/current-project.ts), so the variable alone reads no other project.
 */
export function resolveUserProject(
  database: Database,
  environment: Environment,
  cwd: string,
): CurrentProject {
  return resolveSessionProject(database, {
    env: environment.env,
    platform: environment.platform,
    cwd,
    everyNameNeedsFolder: personAtKeyboard(environment) === undefined,
  });
}

export function resolveUserView(
  database: Database,
  environment: Environment,
  cwd: string,
  options: { readonly everyLayer: boolean; readonly access: "read" | "write" },
): UserView {
  const current = resolveUserProject(database, environment, cwd);
  const atKeyboard = personAtKeyboard(environment) !== undefined;
  return {
    current,
    reach: options.everyLayer
      ? EVERY_LAYER
      : {
          kind: "layer",
          layer: sessionLayer(current),
          lessonsNotInMe: atKeyboard ? "shown" : "hidden",
          otherSecretProjects: atKeyboard ? "counted" : "not-counted",
        },
    warning: projectEnvWarning(current, environment, options.access),
  };
}

/**
 * The LOMET_PROJECT warning for a command. Without a person at the keyboard
 * a project named from outside its folder gets the same words as a name
 * that is no project, so a pipe cannot tell that a secret project has that
 * name.
 */
export function projectEnvWarning(
  current: CurrentProject,
  environment: Environment,
  access: "read" | "write",
): readonly string[] {
  if (current.kind !== "unknown" || current.unknownEnvName === null) return [];
  return current.secretOutsideFolder && personAtKeyboard(environment) !== undefined
    ? projectEnvSecretOutsideLines(current.unknownEnvName, access)
    : projectEnvUnknownLines(current.unknownEnvName, access);
}
