// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet project` and `lomet now` (docs/memory-design.md section 9).
//
// - `lomet project`: asks the name, whether the project is secret, and the
//   private words, at a terminal, and makes the project in the current
//   folder.
// - `lomet project create "<name>"`: the same from flags, with no questions,
//   still only at a terminal (memory-design section 10).
// - `lomet project list`: one line per project. Without a person at the
//   keyboard secret projects are left out, and nothing says so.
// - `lomet project secret "<name>"` and `lomet project not-secret "<name>"`:
//   change whether a project is secret, at a terminal, with a question. A
//   missing or unknown name, or no change to make, is said without one.
// - `lomet now`: which project this folder is, how many cards an AI
//   session here sees and does not see, and the lessons waiting for Me.
//
// Each opens the store through withSweptStore, like `lomet view`.
//
// Exit codes: 0 done, 1 refused (the name is taken, no terminal, and so on),
// 2 the command could not run.

import * as path from "node:path";
import { err, ok, type Result } from "../core/result.js";
import { countAddedByAi, type AddedByAiCounts } from "../memory/added-by-ai.js";
import { realDirectory } from "../fs/safe-fs.js";
import {
  PROJECT_VARIABLE,
  resolveCurrentProject,
  sessionLayer,
  type CurrentProject,
  type ProjectSource,
} from "../memory/current-project.js";
import {
  countPendingLessons,
  makeProjectNotSecret,
  makeProjectSecret,
  planMakeSecret,
  type ProjectSecretError,
} from "../memory/lessons.js";
import {
  cleanProjectText,
  createProject,
  findProjectByFolder,
  findProjectByName,
  listProjects,
  parsePrivateWords,
  type Project,
} from "../memory/projects.js";
import type { WriteContext } from "../memory/remember.js";
import { countVisibleFacts } from "../memory/visible.js";
import {
  isYesAnswer,
  nowLines,
  nowQuietLine,
  projectCreatedLines,
  projectIntroLines,
  projectListLines,
  projectMadeNotSecretLines,
  projectMadeSecretLines,
  projectMakeSecretKeyAgainPrompt,
  projectMakeSecretPrompt,
  projectNamePrompt,
  projectPrivateWordsPrompt,
  projectRefusalLines,
  projectSecretPrompt,
  toolErrorLines,
} from "../messages.js";
import type { Environment } from "../output/env.js";
import type { Database } from "../store/db.js";
import type { CliOutput } from "./app.js";
import type { ProjectAction } from "./args.js";
import { readStore, withSweptStore, type StoreRequest } from "./ask.js";
import { projectFolderMissing, realWorkingFolder } from "./session-project.js";
import {
  confirmWithTypedCode,
  personAtKeyboard,
  type ConfirmAction,
  type ConfirmRefusal,
} from "./terminal-gate.js";
import type { ToolError } from "./tool-error.js";
import { projectEnvWarning } from "./user-layer.js";

export interface ProjectCommandInput extends StoreRequest {
  readonly environment: Environment;
  /** Absolute current directory. */
  readonly cwd: string;
}

/** Why a project command did nothing (exit 1). Values only; messages.ts has the copy. */
export type ProjectRefusal =
  | { readonly kind: "name-taken"; readonly name: string }
  /** `name` is the project the folder belongs to. */
  | { readonly kind: "folder-taken"; readonly name: string }
  | { readonly kind: "needs-name" }
  | { readonly kind: "private-word-too-short"; readonly word: string }
  /** `lomet project` without a person at the keyboard. */
  | { readonly kind: "not-interactive" }
  /**
   * `lomet now --project <name>`, `lomet project secret <name>` and the
   * like: no project has the name. A person at the keyboard gets every
   * project's name, in list order; anyone else only the command that lists
   * them, the same for every name, so nothing tells whether, or how many,
   * secret projects exist.
   */
  | {
      readonly kind: "no-such-project";
      readonly name: string;
      readonly projects:
        | { readonly kind: "named"; readonly names: readonly string[] }
        | { readonly kind: "not-named" };
    }
  /** `lomet project create` without a person at the keyboard. */
  | { readonly kind: "needs-keyboard" }
  /** `lomet project secret` or `not-secret` of `name`, which would ask, without a person at the keyboard. */
  | {
      readonly kind: "change-needs-keyboard";
      readonly command: "secret" | "not-secret";
      readonly name: string;
    }
  /** `lomet project secret` of a secret project, or `not-secret` of one that is not. */
  | { readonly kind: "already"; readonly name: string; readonly secret: boolean }
  /** The lessons from the project changed while the question waited. */
  | { readonly kind: "lessons-changed"; readonly name: string }
  /** `lomet project secret` or `not-secret` without a name. */
  | { readonly kind: "needs-project-name"; readonly command: "secret" | "not-secret" }
  /** The question of `secret` or `not-secret` was cancelled. */
  | {
      readonly kind: "stopped-change";
      readonly command: "secret" | "not-secret";
      readonly name: string;
    }
  /** The confirm code of `not-secret` did not confirm (cli/terminal-gate.ts). */
  | {
      readonly kind: "confirm-refused";
      readonly refusal: ConfirmRefusal;
      readonly action: ConfirmAction;
    }
  /** The folder for the project is missing or is not a folder; `path` is as shown to the user. */
  | { readonly kind: "folder-missing"; readonly path: string }
  /** The input ended in the middle of the questions. */
  | { readonly kind: "stopped" };

/** A project as the copy shows it; `folder` has `~` for the home folder. */
export interface ShownProject {
  readonly name: string;
  readonly secret: boolean;
  readonly folder: string | null;
}

/** What `lomet now` reports. Counts are of AI-visible cards, and of the lessons waiting for Me. */
export type NowStatus = NowLayers & {
  /** Lessons waiting for Me (section 10). */
  readonly waiting: number;
  /** Cards the AI sees here that were added by AI, in Me and in this project. */
  readonly addedByAi: AddedByAiCounts;
};

type NowLayers =
  | {
      readonly kind: "project";
      readonly name: string;
      readonly secret: boolean;
      readonly source: ProjectSource;
      /** The project's folder, with `~` for the home folder; shown when the source is the folder. */
      readonly folder: string | null;
      readonly meCards: number;
      readonly projectCards: number;
      /**
       * Projects other than this one, and how many of them are secret. Without
       * a person at the keyboard secret projects are not counted at all:
       * `hidden` counts the others only and `hiddenSecret` is null.
       */
      readonly hidden: number;
      readonly hiddenSecret: number | null;
    }
  | {
      /** There are projects, and this session is in none Lomet can tell. */
      readonly kind: "unknown";
      readonly meCards: number;
      /** As for "project". */
      readonly hidden: number;
      readonly hiddenSecret: number | null;
      /** The first project by name, for the example command. */
      readonly exampleName: string;
      /**
       * The AI here saves to Me: no LOMET_PROJECT is set. When it names no
       * project, the AI's tools save nothing instead (section 9).
       */
      readonly savesToMe: boolean;
      /**
       * Projects counted in `hidden` whose saved folder is missing: if this
       * folder is one of them moved, the AI here saves to Me.
       */
      readonly missingFolders: number;
    }
  /** No project to count; `hiddenSecret` as for "project" (0 at the keyboard). */
  | { readonly kind: "none"; readonly meCards: number; readonly hiddenSecret: 0 | null };

type Outcome<T> =
  | { readonly kind: "done"; readonly value: T }
  | { readonly kind: "refused"; readonly refusal: ProjectRefusal };

function done<T>(value: T): Result<Outcome<T>, ToolError> {
  return ok({ kind: "done", value });
}

function refused<T>(refusal: ProjectRefusal): Result<Outcome<T>, ToolError> {
  return ok({ kind: "refused", refusal });
}

function text(lines: readonly string[]): string {
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

function refusalOutput(refusal: ProjectRefusal): CliOutput {
  return { stdout: "", stderr: text(projectRefusalLines(refusal)), exitCode: 1 };
}

function failureOutput(error: ToolError): CliOutput {
  return { stdout: "", stderr: text(toolErrorLines(error)), exitCode: 2 };
}

/** A path with the home folder shown as `~`, as the copy shows folders. */
export function homeShortened(osPath: string, environment: Environment): string {
  const { homeDir, platform } = environment;
  if (homeDir === undefined || homeDir === "") return osPath;
  if (osPath === homeDir) return "~";
  const separator = platform === "win32" ? "\\" : "/";
  const prefix = homeDir.endsWith(separator) ? homeDir : homeDir + separator;
  return osPath.startsWith(prefix) ? `~${separator}${osPath.slice(prefix.length)}` : osPath;
}

function shown(project: Project, environment: Environment): ShownProject {
  return {
    name: project.name,
    secret: project.secret,
    folder: project.folder === null ? null : homeShortened(project.folder, environment),
  };
}

// ---------------------------------------------------------------- lomet now

export function runNow(
  options: { readonly project: string | undefined; readonly quiet: boolean },
  input: ProjectCommandInput,
): CliOutput {
  const { environment } = input;
  const read = withSweptStore(input, (context) =>
    readStore(context, (): Outcome<{ status: NowStatus; warning: readonly string[] }> => {
      const { database } = context;
      const current = resolveCurrentProject(database, {
        flagName: options.project,
        envName: environment.env[PROJECT_VARIABLE],
        workingFolder: realWorkingFolder(environment.platform, input.cwd),
        platform: environment.platform,
        // With no person at the keyboard no project is chosen from outside its folder.
        everyNameNeedsFolder: personAtKeyboard(environment) === undefined,
      });
      if (current.kind === "error") {
        return {
          kind: "refused",
          refusal: noSuchProject(database, current.error.name, environment),
        };
      }
      return {
        kind: "done",
        value: {
          status: nowStatus(database, current.value, environment),
          warning: projectEnvWarning(current.value, environment, "read"),
        },
      };
    }),
  );
  if (read.kind === "error") return failureOutput(read.error);
  if (read.value.kind === "refused") return refusalOutput(read.value.refusal);
  const { status, warning } = read.value.value;
  // A pipe or --quiet gets the one line; a person at the keyboard gets the
  // three, which may name a secret project as the example for --project.
  const lines =
    personAtKeyboard(environment) !== undefined && !options.quiet
      ? nowLines(status)
      : [nowQuietLine(status)];
  return {
    stdout: text(lines),
    // A warning, not a failure: the session reads Me only, and the exit code stays 0.
    stderr: text(warning),
    stderrFirst: true,
    exitCode: 0,
  };
}

/** What `lomet now` reports for the current project (and `lomet privacy` at its top). */
export function nowStatus(
  database: Database,
  current: CurrentProject,
  environment: Environment,
): NowStatus {
  // Without a person at the keyboard another secret project is not counted
  // at all, so a pipe cannot tell whether one exists.
  const atKeyboard = personAtKeyboard(environment) !== undefined;
  const projects = listProjects(database).filter((project) => atKeyboard || !project.secret);
  const secretCount = (counted: readonly Project[]): number | null =>
    atKeyboard ? counted.filter((project) => project.secret).length : null;
  const layer = sessionLayer(current);
  const counts = countVisibleFacts(database, layer);
  const waiting = countPendingLessons(database);
  // Only the layer an AI session here reads, never another project.
  const addedByAi = countAddedByAi(database, layer);
  if (current.kind === "project") {
    const { project, source } = current;
    const others = projects.filter((other) => other.id !== project.id);
    return {
      kind: "project",
      ...shown(project, environment),
      source,
      meCards: counts.me,
      projectCards: counts.project,
      hidden: others.length,
      hiddenSecret: secretCount(others),
      waiting,
      addedByAi,
    };
  }
  const [first] = projects;
  if (first === undefined) {
    return {
      kind: "none",
      meCards: counts.me,
      hiddenSecret: atKeyboard ? 0 : null,
      waiting,
      addedByAi,
    };
  }
  return {
    kind: "unknown",
    meCards: counts.me,
    hidden: projects.length,
    hiddenSecret: secretCount(projects),
    exampleName: (projects.find((project) => !project.secret) ?? first).name,
    savesToMe: current.unknownEnvName === null,
    missingFolders: projects.filter((project) => projectFolderMissing(project.folder)).length,
    waiting,
    addedByAi,
  };
}

/**
 * The refusal for a name that is no project. Only a person at the keyboard
 * gets the names (section 10).
 */
function noSuchProject(database: Database, name: string, environment: Environment): ProjectRefusal {
  return {
    kind: "no-such-project",
    name,
    projects:
      personAtKeyboard(environment) === undefined
        ? { kind: "not-named" }
        : { kind: "named", names: listProjects(database).map((project) => project.name) },
  };
}

// ---------------------------------------------------------------- lomet project

export function runProject(action: ProjectAction, input: ProjectCommandInput): CliOutput {
  switch (action.kind) {
    case "list":
      return runList(input);
    case "create":
      return runCreate(action, input);
    case "interactive":
      return runInteractive(input);
    case "secret":
    case "not-secret":
      return runSecretChange(action.kind, action.name, input);
  }
}

function runList(input: ProjectCommandInput): CliOutput {
  const listed = withSweptStore(input, (context) =>
    readStore(context, () => listProjects(context.database)),
  );
  if (listed.kind === "error") return failureOutput(listed.error);
  // Without a person at the keyboard a secret project is neither named nor
  // counted, and nothing says that one was left out (section 10).
  const atKeyboard = personAtKeyboard(input.environment) !== undefined;
  const projects = listed.value
    .filter((project) => atKeyboard || !project.secret)
    .map((project) => shown(project, input.environment));
  return {
    stdout: text(projectListLines(projects, atKeyboard ? "terminal" : "not-at-keyboard")),
    stderr: "",
    exitCode: 0,
  };
}

// ------------------------------------------- lomet project secret / not-secret

/**
 * Makes a project secret or not (memory-design section 10). The checks that
 * ask nothing come first and need no terminal: a name, a project with that
 * name, and one that is not already so. Only then does it need a person at
 * the keyboard, and ask. Making it secret asks what to do with the lessons
 * in Me learned from it; making it not secret asks for the typed confirm
 * code (cli/terminal-gate.ts). Each writes one `project_update` op, in one
 * transaction.
 */
function runSecretChange(
  kind: "secret" | "not-secret",
  typedName: string,
  input: ProjectCommandInput,
): CliOutput {
  const { environment } = input;
  const name = cleanProjectText(typedName);
  if (name === "") return refusalOutput({ kind: "needs-project-name", command: kind });
  const changed = withSweptStore(
    input,
    (context, _timeZone, randomBytes): Result<Outcome<readonly string[]>, ToolError> => {
      const { database } = context;
      const found = readStore(context, () => findProjectByName(database, name));
      if (found.kind === "error") return found;
      const project = found.value;
      // Without a person at the keyboard a secret project answers as a name
      // that is no project, so a pipe cannot test whether a secret project
      // has a given name.
      if (
        project === undefined ||
        (project.secret && personAtKeyboard(environment) === undefined)
      ) {
        return refused(noSuchProject(database, name, environment));
      }
      if ((kind === "secret") === project.secret) {
        return refused({ kind: "already", name: project.name, secret: project.secret });
      }
      const ask = personAtKeyboard(environment);
      if (ask === undefined) {
        return refused({ kind: "change-needs-keyboard", command: kind, name: project.name });
      }
      if (kind === "secret") return askMakeSecret(context, ask, project);
      return askMakeNotSecret(context, environment, randomBytes, project);
    },
  );
  if (changed.kind === "error") return failureOutput(changed.error);
  if (changed.value.kind === "refused") return refusalOutput(changed.value.refusal);
  return { stdout: text(changed.value.value), stderr: "", exitCode: 0 };
}

function askMakeSecret(
  context: WriteContext,
  ask: (prompt: string) => string | undefined,
  project: Project,
): Result<Outcome<readonly string[]>, ToolError> {
  const plan = readStore(context, () => planMakeSecret(context.database, project));
  if (plan.kind === "error") return plan;
  const lessonCount = plan.value.lessonsInMe.length;
  let prompt = projectMakeSecretPrompt(plan.value);
  let answer = secretAnswer(ask(prompt), lessonCount > 0);
  while (answer === "not-a-key") {
    prompt = projectMakeSecretKeyAgainPrompt(lessonCount);
    answer = secretAnswer(ask(prompt), lessonCount > 0);
  }
  if (answer === "cancel") {
    return refused({ kind: "stopped-change", command: "secret", name: project.name });
  }
  const made = makeProjectSecret(
    context,
    project.id,
    answer,
    plan.value.lessonsInMe.map((lesson) => lesson.id),
  );
  if (made.kind === "ok") return done(["", ...projectMadeSecretLines(made.value)]);
  return secretChangeRefusal(made.error, project, true);
}

/**
 * r or k with lessons in Me, y without; c cancels, and so does the end of
 * input. Anything else is not a key, and the question is asked again.
 */
function secretAnswer(
  typed: string | undefined,
  hasLessons: boolean,
): "remove" | "keep" | "cancel" | "not-a-key" {
  if (typed === undefined) return "cancel";
  const answer = typed.trim().toLowerCase();
  if (answer === "c" || answer === "cancel") return "cancel";
  if (hasLessons) {
    if (answer === "r" || answer === "remove") return "remove";
    if (answer === "k" || answer === "keep") return "keep";
    return "not-a-key";
  }
  // With no lesson in Me there is nothing to keep or remove: yes keeps nothing.
  return isYesAnswer(answer) ? "keep" : "not-a-key";
}

/**
 * Asks for the confirm code (cli/terminal-gate.ts): once a project is not
 * secret, its cards can feed lessons for Me. An empty line, the end of
 * input or a wrong code stops with nothing changed, and nothing is asked again.
 */
function askMakeNotSecret(
  context: WriteContext,
  environment: Environment,
  randomBytes: (length: number) => Uint8Array,
  project: Project,
): Result<Outcome<readonly string[]>, ToolError> {
  const action: ConfirmAction = { kind: "not-secret", name: project.name };
  const confirmed = confirmWithTypedCode(environment, randomBytes, action);
  if (confirmed.kind === "error") {
    // Enter alone is the cancel the prompt offers.
    return refused(
      confirmed.error === "not-typed"
        ? { kind: "stopped-change", command: "not-secret", name: project.name }
        : { kind: "confirm-refused", refusal: confirmed.error, action },
    );
  }
  const made = makeProjectNotSecret({ ...context, confirmedBy: confirmed.value }, project.id);
  if (made.kind === "ok") return done(["", ...projectMadeNotSecretLines(made.value.name)]);
  return secretChangeRefusal(made.error, project, false);
}

function secretChangeRefusal(
  error: ProjectSecretError,
  project: Project,
  makingSecret: boolean,
): Result<Outcome<readonly string[]>, ToolError> {
  switch (error.kind) {
    case "not-found":
      return refused({
        kind: "no-such-project",
        name: project.name,
        projects: { kind: "not-named" },
      });
    case "no-change":
      return refused({ kind: "already", name: project.name, secret: makingSecret });
    case "changed":
      return refused({ kind: "lessons-changed", name: project.name });
    case "store":
      return err({ code: "store-failed", cause: error.error });
  }
}

/** The real path of the folder a new project gets: `--folder`, or the current directory. */
function projectFolder(
  input: ProjectCommandInput,
  typed: string | undefined,
): Result<string, ProjectRefusal> {
  const osPath = typed === undefined ? input.cwd : path.resolve(input.cwd, typed);
  const real = realDirectory(osPath);
  return real.kind === "ok"
    ? ok(real.path)
    : err({ kind: "folder-missing", path: homeShortened(osPath, input.environment) });
}

function runCreate(
  action: Extract<ProjectAction, { kind: "create" }>,
  input: ProjectCommandInput,
): CliOutput {
  const name = cleanProjectText(action.name);
  if (name === "") return refusalOutput({ kind: "needs-name" });
  // Making a project needs a person at the keyboard (section 10).
  if (personAtKeyboard(input.environment) === undefined) {
    return refusalOutput({ kind: "needs-keyboard" });
  }
  // A secret project keeps no private words but its name, so --private is not read.
  const words = action.secret ? ok([]) : parsePrivateWords(action.privateWords ?? "");
  if (words.kind === "error") return refusalOutput(words.error);
  const folder = projectFolder(input, action.folder);
  if (folder.kind === "error") return refusalOutput(folder.error);
  const created = withSweptStore(input, (context) =>
    create(context, {
      name,
      secret: action.secret,
      privateWords: words.value,
      folder: folder.value,
    }),
  );
  return createdOutput(created, []);
}

function create(
  context: WriteContext,
  project: {
    readonly name: string;
    readonly secret: boolean;
    readonly privateWords: readonly string[];
    readonly folder: string;
  },
): Result<Outcome<Project>, ToolError> {
  const created = createProject(context, project);
  if (created.kind === "ok") return done(created.value);
  switch (created.error.kind) {
    case "empty-name":
      return refused({ kind: "needs-name" });
    case "name-taken":
      return refused({ kind: "name-taken", name: created.error.name });
    case "folder-taken":
      return refused({ kind: "folder-taken", name: created.error.project.name });
    case "store":
      return err({ code: "store-failed", cause: created.error.error });
  }
}

function createdOutput(
  created: Result<Outcome<Project>, ToolError>,
  lead: readonly string[],
): CliOutput {
  if (created.kind === "error") return failureOutput(created.error);
  if (created.value.kind === "refused") return refusalOutput(created.value.refusal);
  const project = created.value.value;
  return {
    stdout: text([
      ...lead,
      ...projectCreatedLines({
        name: project.name,
        secret: project.secret,
        privateWordCount: project.privateTerms.length,
      }),
    ]),
    stderr: "",
    exitCode: 0,
  };
}

function runInteractive(input: ProjectCommandInput): CliOutput {
  const { environment } = input;
  // The questions need a person at the keyboard (section 10): both streams
  // a terminal, outside an AI session.
  const ask = personAtKeyboard(environment);
  if (ask === undefined) return refusalOutput({ kind: "not-interactive" });
  const folder = projectFolder(input, undefined);
  if (folder.kind === "error") return refusalOutput(folder.error);
  const created = withSweptStore(input, (context) =>
    askAndCreate(context, ask, folder.value, environment),
  );
  // The blank line parts the answers above from the result.
  return createdOutput(created, [""]);
}

/**
 * The three questions, then the project. A question is asked again only
 * where the answer can be fixed on the spot: an empty name with no default,
 * and a private word that is too short. The end of input stops it with
 * nothing made.
 */
function askAndCreate(
  context: WriteContext,
  ask: (prompt: string) => string | undefined,
  folder: string,
  environment: Environment,
): Result<Outcome<Project>, ToolError> {
  const { database } = context;
  const owner = readStore(context, () => findProjectByFolder(database, folder));
  if (owner.kind === "error") return owner;
  if (owner.value !== undefined) return refused({ kind: "folder-taken", name: owner.value.name });

  const defaultName = cleanProjectText(path.basename(folder));
  let lead: readonly string[] = projectIntroLines(homeShortened(folder, environment));
  let name = "";
  while (name === "") {
    const answer = ask(projectNamePrompt(lead, defaultName === "" ? null : defaultName));
    if (answer === undefined) return refused({ kind: "stopped" });
    name = cleanProjectText(answer) || defaultName;
    lead = [...projectRefusalLines({ kind: "needs-name" }, "asking-again"), ""];
  }
  const sameName = readStore(context, () => findProjectByName(database, name));
  if (sameName.kind === "error") return sameName;
  if (sameName.value !== undefined) {
    return refused({ kind: "name-taken", name: sameName.value.name });
  }

  const secretAnswer = ask(projectSecretPrompt());
  if (secretAnswer === undefined) return refused({ kind: "stopped" });
  const secret = isYesAnswer(secretAnswer);

  let privateWords: readonly string[] = [];
  // Nothing leaves a secret project, so it is not asked for private words.
  if (!secret) {
    let again: readonly string[] = [];
    for (;;) {
      const answer = ask(projectPrivateWordsPrompt(again));
      if (answer === undefined) return refused({ kind: "stopped" });
      const parsed = parsePrivateWords(answer);
      if (parsed.kind === "ok") {
        privateWords = parsed.value;
        break;
      }
      again = projectRefusalLines(parsed.error, "asking-again");
    }
  }
  return create(context, { name, secret, privateWords, folder });
}
