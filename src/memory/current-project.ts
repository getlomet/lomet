// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Which project a session is in (docs/memory-design.md section 9). Every
// entry point asks here and nowhere else: `lomet now`, `lomet mcp` and the
// SessionStart hook. The order is:
//
// 1. `--project <name>` (only `lomet now` has the flag). A name that is no
//    project is an error.
// 2. LOMET_PROJECT, a project name. A name that is no project means Me
//    only, with a warning; the folder is not tried, so a wrong name never
//    lands the session in some other project.
// 3. The folder: the deepest project whose folder is the working folder or
//    holds it. Both are real paths.
//
// Otherwise the project is unknown, and the session reads Me only.
//
// A secret project is chosen by name only from inside its own folder
// (memory-design section 10): from anywhere else LOMET_PROJECT naming it
// counts as a name that is no project, so the session reads Me only and
// writes nothing. A user command with no person at the keyboard applies the
// same rule to every project, and to `--project` too, so an AI with a shell
// cannot read another project by setting one variable.

import { err, ok, type Result } from "../core/result.js";
import type { Database } from "../store/db.js";
import { findProjectByName, listProjects, type Project } from "./projects.js";
import { ME_ONLY, type SessionLayer } from "./visible.js";

/** The environment variable that names the current project. */
export const PROJECT_VARIABLE = "LOMET_PROJECT";

/** How the current project was found: `--project`, LOMET_PROJECT or the folder. */
export type ProjectSource = "flag" | "env" | "folder";

export interface CurrentProjectInputs {
  /** `--project <name>`, or undefined when the flag was not given. */
  readonly flagName: string | undefined;
  /** LOMET_PROJECT as set; undefined or empty when it is not. */
  readonly envName: string | undefined;
  /**
   * The real path of the working folder (the hook's `cwd`, or the process's
   * for `lomet mcp` and `lomet now`), or undefined when it is not known.
   */
  readonly workingFolder: string | undefined;
  /** `process.platform`; it sets the path separator. */
  readonly platform: string;
  /**
   * A user command with no person at the keyboard (cli/terminal-gate.ts):
   * `--project` and LOMET_PROJECT choose a project, secret or not, only from
   * inside its folder. `lomet mcp` and the hooks leave it out: their
   * LOMET_PROJECT comes from the user's own config, and only a secret
   * project needs the folder there.
   */
  readonly everyNameNeedsFolder?: boolean;
}

export type CurrentProject =
  | { readonly kind: "project"; readonly project: Project; readonly source: ProjectSource }
  | {
      readonly kind: "unknown";
      /**
       * LOMET_PROJECT when it is set and names no project, or names a project
       * it may not choose from outside its folder; otherwise null.
       */
      readonly unknownEnvName: string | null;
      /** LOMET_PROJECT names a secret project, and the working folder is outside it. */
      readonly secretOutsideFolder: boolean;
    };

/** `--project` named no project (or one outside its folder, when that counts). */
export interface NoSuchProject {
  readonly kind: "no-such-project";
  readonly name: string;
}

export function resolveCurrentProject(
  database: Database,
  inputs: CurrentProjectInputs,
): Result<CurrentProject, NoSuchProject> {
  const everyName = inputs.everyNameNeedsFolder === true;
  const outside = (project: Project): boolean =>
    !isInsideFolder(project, inputs.workingFolder, inputs.platform);
  if (inputs.flagName !== undefined) {
    const project = findProjectByName(database, inputs.flagName);
    if (project === undefined || (everyName && outside(project))) {
      return err({ kind: "no-such-project", name: inputs.flagName });
    }
    return ok({ kind: "project", project, source: "flag" });
  }
  const envName = inputs.envName ?? "";
  if (envName !== "") {
    const project = findProjectByName(database, envName);
    if (project === undefined) {
      return ok({ kind: "unknown", unknownEnvName: envName, secretOutsideFolder: false });
    }
    if ((everyName || project.secret) && outside(project)) {
      return ok({ kind: "unknown", unknownEnvName: envName, secretOutsideFolder: project.secret });
    }
    return ok({ kind: "project", project, source: "env" });
  }
  const project =
    inputs.workingFolder === undefined
      ? undefined
      : projectHolding(listProjects(database), inputs.workingFolder, inputs.platform);
  return ok(
    project === undefined
      ? { kind: "unknown", unknownEnvName: null, secretOutsideFolder: false }
      : { kind: "project", project, source: "folder" },
  );
}

/** Whether the working folder is the project's folder or inside it. */
function isInsideFolder(
  project: Project,
  workingFolder: string | undefined,
  platform: string,
): boolean {
  if (workingFolder === undefined) return false;
  return projectHolding([project], workingFolder, platform) !== undefined;
}

/** What a session in this project may read: Me and the project, or Me only when it is unknown. */
export function sessionLayer(current: CurrentProject): SessionLayer {
  return current.kind === "project" ? { kind: "project", projectId: current.project.id } : ME_ONLY;
}

/** The project with the longest folder that is `workingFolder` or holds it. */
function projectHolding(
  projects: readonly Project[],
  workingFolder: string,
  platform: string,
): Project | undefined {
  const separator = platform === "win32" ? "\\" : "/";
  let deepest: (Project & { readonly folder: string }) | undefined;
  for (const project of projects) {
    const { folder } = project;
    if (folder === null) continue;
    const prefix = folder.endsWith(separator) ? folder : folder + separator;
    if (workingFolder !== folder && !workingFolder.startsWith(prefix)) continue;
    if (deepest === undefined || folder.length > deepest.folder.length) {
      deepest = { ...project, folder };
    }
  }
  return deepest;
}
