// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet doctor`: checks what Lomet memory needs
// on this machine and the health of the memory, and finishes a delete that
// is not finished (docs/memory-design.md section 8.4).
//
// - Node version, node:sqlite and the SQLite version, ICU and whether it can
//   split Thai into words (A1, A10), the schema version, config.toml.
// - Hook health per source, with the last run and the last failure (A11),
//   and the line in hook-errors.log, which holds a failure the hook could
//   not record in the database.
// - How many recent prompts are kept for the quote check.
// - A delete whose WAL checkpoint or markdown rewrite did not run: doctor
//   runs the steps left and reports finished only when both are done. It
//   never reports a delete finished that is not.
// - A purge_gate row the sweep had to clear, and pinned
//   rules an AI client paused (memory-design section 5), of Me and the
//   current project only, since their text is printed (section 10).
// - A data dir that group or others can access (memory-design A2). Lomet
//   never changes the mode of a dir that already exists, since LOMET_HOME
//   may name a folder the user keeps other things in, so doctor warns
//   instead. Not on Windows, where POSIX mode bits mean nothing.
// - A project whose saved folder is missing (memory-design section 9): a
//   session in the moved folder is in no project, so the AI saves to Me.
// - A view HMAC key file that group or others can open (memory-design
//   section 5). Opening the memory narrows it to 0600, so doctor reads its
//   mode first and says whether it is private now.
//
// It reports what it can even when the memory cannot be opened. Exit 1 when
// any line is a problem, 0 otherwise; 2 only when it could not run.

import * as path from "node:path";
import { MEMORY_CONFIG_FILE, type MemoryConfig } from "../config/memory-config.js";
import { err, ok, type Result } from "../core/result.js";
import { VIEW_HMAC_KEY_FILE } from "../fs/data-dir.js";
import {
  openDataFs,
  readDataDirMode,
  readDataFile,
  readDataFileMode,
  type DataFileMode,
  type DataFsError,
} from "../fs/data-fs.js";
import { quoteArgument } from "../install/claude-code.js";
import {
  hookHealth,
  purgeGateClearedAt,
  sqliteVersion,
  type AiPausedRule,
  type HookHealth,
} from "../memory/health.js";
import {
  countPinnedRules,
  recentPromptsSummary,
  type RecentPromptsSummary,
} from "../memory/hook-store.js";
import { rewriteViewForDelete } from "../memory/markdown-view.js";
import { listProjects, type Project } from "../memory/projects.js";
import { finishPendingPurge, type FinishOutcome, type ViewRewrite } from "../memory/purge.js";
import type { WriteContext } from "../memory/remember.js";
import { isoTime, type IsoTime } from "../memory/types.js";
import { viewKeySource } from "../memory/view-key.js";
import { aiPausedRulesInReach } from "../memory/viewer.js";
import { doctorLines } from "../messages.js";
import type { Environment } from "../output/env.js";
import { checkFullTextSearch } from "../store/db.js";
import { MIGRATIONS, userVersion } from "../store/migrations.js";
import { readStore, withSweptStore, type StoreRequest } from "./ask.js";
import { HOOK_ERRORS_LOG } from "./hook.js";
import { readMemoryConfig } from "./open-memory.js";
import { homeShortened } from "./project-commands.js";
import { projectFolderMissing } from "./session-project.js";
import { personAtKeyboard } from "./terminal-gate.js";
import type { ToolError } from "./tool-error.js";
import { resolveUserView, type UserPlace } from "./user-layer.js";

/**
 * The first Node 22 release whose node:sqlite has FTS5 with the trigram
 * tokenizer and secure-delete (memory-design A1).
 */
export const NODE_FLOOR: readonly [number, number, number] = [22, 16, 0];

/** hook-errors.log holds one short line; anything larger is not read. */
const HOOK_ERRORS_LOG_MAX_BYTES = 4096;

export type DoctorLevel = "ok" | "note" | "warn" | "fail";

export type PurgeCheck =
  | { readonly kind: "none" }
  | { readonly kind: "finished" }
  | {
      readonly kind: "not-finished";
      readonly checkpointLeft: boolean;
      readonly viewLeft: boolean;
      /** The view step is left because the view is off and old pages may hold the text. */
      readonly viewOff: boolean;
      /** The view step is left because config.toml could not be used. */
      readonly configFailed: boolean;
      /** Lomet could not write, read or record part of the view. */
      readonly writeFailed: boolean;
      /** OS paths of the files the user edited that still hold the text. */
      readonly editedFiles: readonly string[];
      /** OS paths of pages Lomet wrote that still hold the text (edited-files.ts, `page`). */
      readonly pageFiles: readonly string[];
      /** OS paths of the files the user edited that Lomet cannot check for the text. */
      readonly uncheckedFiles: readonly string[];
      /** Another delete changed the record while doctor ran, and left steps of its own. */
      readonly concurrent: boolean;
      /**
       * `<dataDir>/config.toml`, where the view is turned on again. With
       * neither step left, only recording that they ran failed.
       */
      readonly configPath: string;
    };

/** One line of the report. Values only; messages.ts writes the copy. */
export type DoctorFinding =
  | {
      readonly level: "ok" | "fail" | "note";
      readonly subject: "node";
      readonly version: string | undefined;
    }
  | { readonly level: "fail"; readonly subject: "sqlite-unavailable" }
  /** node:sqlite is there but has no FTS5 with trigrams (Node 22.13 to 22.15). */
  | { readonly level: "fail"; readonly subject: "fts5-unavailable" }
  | { readonly level: "ok"; readonly subject: "sqlite"; readonly version: string }
  | {
      readonly level: "ok" | "warn";
      readonly subject: "thai";
      readonly thai: "icu" | "unavailable";
      readonly icuVersion: string | null;
    }
  | { readonly level: "fail"; readonly subject: "store-failed"; readonly error: ToolError }
  | {
      readonly level: "ok";
      readonly subject: "schema";
      readonly version: number;
      readonly latest: number;
    }
  /**
   * `mode` is the data dir's permission bits, with some group or other bit
   * set. `shellPath` is the data dir as one POSIX shell word for the chmod
   * advice, or null when it cannot be written safely.
   */
  | {
      readonly level: "warn";
      readonly subject: "data-dir-open";
      readonly mode: number;
      readonly shellPath: string | null;
    }
  | { readonly level: "warn"; readonly subject: "data-dir-unreadable"; readonly path: string }
  /**
   * The view HMAC key file (memory-design section 5) had some group or other
   * bit set (`mode`) before the store opened. `narrowed`: it is 0600 now,
   * since opening the memory narrows it. `path` is its OS path; `shellPath`
   * the same as one POSIX shell word, or null.
   */
  | {
      readonly level: "warn";
      readonly subject: "view-key-open";
      readonly mode: number;
      readonly path: string;
      readonly shellPath: string | null;
      readonly narrowed: boolean;
    }
  | { readonly level: "warn"; readonly subject: "view-key-unreadable"; readonly path: string }
  /** `viewPath` is the OS path of the markdown view, or null when it is off. */
  | {
      readonly level: "ok";
      readonly subject: "config";
      readonly configPath: string;
      readonly viewPath: string | null;
    }
  | { readonly level: "fail"; readonly subject: "config-failed"; readonly error: ToolError }
  | { readonly level: "warn"; readonly subject: "hooks-never-ran" }
  | {
      readonly level: "ok" | "note" | "fail";
      readonly subject: "hook";
      readonly health: HookHealth;
      /**
       * Pinned rules in use now. hook_runs does not keep the count at the
       * time of a run, so this stands in for it.
       */
      readonly pinnedRules: number;
    }
  | { readonly level: "warn"; readonly subject: "hook-errors-log"; readonly line: string }
  | {
      readonly level: "warn";
      readonly subject: "hook-errors-log-unreadable";
      readonly path: string;
    }
  | {
      readonly level: "note";
      readonly subject: "recent-prompts";
      readonly summary: RecentPromptsSummary;
    }
  | { readonly level: "ok" | "fail"; readonly subject: "purge"; readonly purge: PurgeCheck }
  | { readonly level: "warn"; readonly subject: "purge-gate-cleared"; readonly at: IsoTime }
  /**
   * A project whose saved folder is gone or is no longer a folder at that
   * path (moved, renamed, a drive not mounted). A session in the moved
   * folder is in no project, so the AI reads Me only and saves to Me
   * (memory-design section 9). `folder` has `~` for the home folder.
   */
  | {
      readonly level: "warn";
      readonly subject: "project-folder-missing";
      readonly name: string;
      readonly secret: boolean;
      readonly folder: string;
    }
  | {
      readonly level: "warn";
      readonly subject: "ai-paused-rules";
      readonly rules: readonly AiPausedRule[];
    };

export interface DoctorReport {
  readonly dataDir: string;
  readonly findings: readonly DoctorFinding[];
}

export interface DoctorRequest extends StoreRequest {
  /** `process.versions.node`, from cli/main; undefined when it was not passed. */
  readonly nodeVersion: string | undefined;
  /** Where doctor runs: it names AI-paused rules of Me and this place's project only. */
  readonly place: UserPlace;
}

export interface DoctorOutput {
  readonly stdout: string;
  readonly exitCode: 0 | 1;
}

export function runDoctor(request: DoctorRequest): DoctorOutput {
  const report = doctorReport(request);
  const failed = report.findings.some((finding) => finding.level === "fail");
  return { stdout: `${doctorLines(report).join("\n")}\n`, exitCode: failed ? 1 : 0 };
}

export function doctorReport(request: DoctorRequest): DoctorReport {
  const { memory } = request;
  // Before the store opens, which creates a missing data dir with 0700.
  const findings: DoctorFinding[] = [nodeFinding(request.nodeVersion), ...dataDirFindings(request)];
  // Before the store opens too, which narrows the key file.
  const keyModeBefore = viewKeyMode(request);
  const config = readMemoryConfig(request.dataDir, request.platform);
  if (memory?.sqlite === undefined) {
    findings.push({ level: "fail", subject: "sqlite-unavailable" });
  } else if (checkFullTextSearch(memory.sqlite).kind === "error") {
    findings.push({ level: "fail", subject: "fts5-unavailable" });
  } else {
    const opened = withSweptStore(request, (context) => storeFindings(request, context, config));
    if (opened.kind === "error") {
      findings.push({ level: "fail", subject: "store-failed", error: opened.error });
    } else {
      findings.push(...opened.value);
    }
  }
  if (memory !== undefined) {
    const { thai, icuVersion } = memory.segmenter;
    findings.push({ level: thai === "icu" ? "ok" : "warn", subject: "thai", thai, icuVersion });
  }
  findings.push(
    ...viewKeyFindings(request, keyModeBefore),
    configFinding(request, config),
    ...hookErrorsLogFindings(request),
  );
  return { dataDir: request.dataDir, findings: ordered(findings) };
}

const SUBJECT_ORDER: readonly DoctorFinding["subject"][] = [
  "node",
  "sqlite-unavailable",
  "fts5-unavailable",
  "sqlite",
  "thai",
  "store-failed",
  "schema",
  "data-dir-open",
  "data-dir-unreadable",
  "view-key-open",
  "view-key-unreadable",
  "config",
  "config-failed",
  "hooks-never-ran",
  "hook",
  "hook-errors-log",
  "hook-errors-log-unreadable",
  "recent-prompts",
  "purge",
  "purge-gate-cleared",
  "ai-paused-rules",
  "project-folder-missing",
];

// A stable sort, so hooks keep their HOOK_SOURCES order.
function ordered(findings: readonly DoctorFinding[]): readonly DoctorFinding[] {
  return [...findings].sort(
    (first, second) => SUBJECT_ORDER.indexOf(first.subject) - SUBJECT_ORDER.indexOf(second.subject),
  );
}

function nodeFinding(version: string | undefined): DoctorFinding {
  if (version === undefined) return { level: "note", subject: "node", version };
  return { level: atLeastFloor(version) ? "ok" : "fail", subject: "node", version };
}

/** `22.16.0` or `v22.16.0` against NODE_FLOOR; a version Lomet cannot read fails. */
export function atLeastFloor(version: string): boolean {
  const parts = (version.startsWith("v") ? version.slice(1) : version).split(".");
  const numbers = NODE_FLOOR.map((_, index) => Number.parseInt(parts[index] ?? "", 10));
  for (const [index, floor] of NODE_FLOOR.entries()) {
    const part = numbers[index];
    if (part === undefined || Number.isNaN(part)) return false;
    if (part !== floor) return part > floor;
  }
  return true;
}

function storeFindings(
  request: DoctorRequest,
  context: WriteContext,
  config: Result<MemoryConfig, ToolError>,
): Result<readonly DoctorFinding[], ToolError> {
  const { database } = context;
  // First, before the reads below: finishing runs the checkpoint, which
  // must not run inside a transaction.
  const purge = purgeCheck(
    request,
    finishPendingPurge(database, viewRewrite(request, context, config), context.nowMs()),
    config.kind === "error",
  );
  const read = readStore(context, () => ({
    sqlite: sqliteVersion(database),
    schema: userVersion(database),
    hooks: hookHealth(database),
    pinnedRules: countPinnedRules(database),
    prompts: recentPromptsSummary(database),
    gateClearedAt: purgeGateClearedAt(database),
    // Their text is printed, so only Me and the current project's, as `lomet view` (section 10).
    pausedRules: aiPausedRulesInReach(
      database,
      resolveUserView(database, request.place.environment, request.place.cwd, {
        everyLayer: false,
        access: "read",
      }).reach,
    ),
    projects: listProjects(database),
  }));
  if (read.kind === "error") return read;
  const state = read.value;
  const latest = MIGRATIONS.at(-1)?.version ?? 0;
  const findings: DoctorFinding[] = [
    { level: "ok", subject: "sqlite", version: state.sqlite },
    { level: "ok", subject: "schema", version: state.schema, latest },
    ...hookFindings(state.hooks, state.pinnedRules),
    { level: "note", subject: "recent-prompts", summary: state.prompts },
    { level: purge.kind === "not-finished" ? "fail" : "ok", subject: "purge", purge },
  ];
  if (state.gateClearedAt !== null) {
    findings.push({ level: "warn", subject: "purge-gate-cleared", at: state.gateClearedAt });
  }
  if (state.pausedRules.length > 0) {
    findings.push({ level: "warn", subject: "ai-paused-rules", rules: state.pausedRules });
  }
  findings.push(...projectFolderFindings(state.projects, request.place.environment));
  return ok(findings);
}

/**
 * One warning per project whose saved folder is missing. Without a person
 * at the keyboard a secret project is left out, so a pipe cannot tell
 * whether one exists (section 10).
 */
function projectFolderFindings(
  projects: readonly Project[],
  environment: Environment,
): readonly DoctorFinding[] {
  const atKeyboard = personAtKeyboard(environment) !== undefined;
  return projects.flatMap((project): DoctorFinding[] => {
    if (project.folder === null || (project.secret && !atKeyboard)) return [];
    if (!projectFolderMissing(project.folder)) return [];
    return [
      {
        level: "warn",
        subject: "project-folder-missing",
        name: project.name,
        secret: project.secret,
        folder: homeShortened(project.folder, environment),
      },
    ];
  });
}

/**
 * `configFailed`: config.toml could not be used, so `viewRewrite` returned
 * its error and a view step left is owed to that, not to a failed write.
 */
function purgeCheck(
  request: DoctorRequest,
  outcome: FinishOutcome,
  configFailed: boolean,
): PurgeCheck {
  switch (outcome.kind) {
    case "nothing-pending":
      return { kind: "none" };
    case "finished":
      return { kind: "finished" };
    case "not-finished":
      return {
        kind: "not-finished",
        checkpointLeft: outcome.checkpointLeft,
        viewLeft: outcome.viewLeft,
        viewOff: outcome.failures.some((failure) => failure.step === "view-off"),
        configFailed: outcome.viewLeft && configFailed,
        // A config.toml Lomet cannot use is a "view" failure too; it is not a write.
        writeFailed: !configFailed && outcome.failures.some((failure) => failure.step === "view"),
        editedFiles: outcome.edited
          .filter((check) => check.found === "text" && check.file.page !== true)
          .map((check) => osPath(request, check.file.path)),
        pageFiles: outcome.edited
          .filter((check) => check.found === "text" && check.file.page === true)
          .map((check) => osPath(request, check.file.path)),
        uncheckedFiles: outcome.edited
          .filter((check) => check.found === "unknown")
          .map((check) => osPath(request, check.file.path)),
        concurrent: outcome.failures.some((failure) => failure.step === "concurrent"),
        configPath: osPath(request, MEMORY_CONFIG_FILE),
      };
  }
}

/**
 * The markdown view rewrite a delete still needs. A config.toml Lomet
 * cannot use, a view that is turned off, a page it could not write, a store
 * error, or a file the user edited that still holds the text leaves the step
 * not done, so the delete stays not finished. Doctor does not know the
 * deleted text, so it checks only the edited files the delete recorded,
 * against their line HMACs; it never creates the HMAC key, since a new key
 * could not check them.
 */
function viewRewrite(
  request: DoctorRequest,
  context: WriteContext,
  config: Result<MemoryConfig, ToolError>,
): ViewRewrite {
  return (edited) => {
    if (config.kind === "error") return err(config.error);
    const dataFs = openDataFs(request.dataDir, request.platform);
    if (dataFs.kind === "error") return err(dataFs.error);
    try {
      // The step stays left while the view is off: purge.ts's
      // offViewStepDone, the rule the delete confirm uses too
      // (memory-design section 8.4).
      return rewriteViewForDelete(
        {
          database: context.database,
          dataFs: dataFs.value,
          config: config.value.view,
          now: () => isoTime(context.nowMs()),
          newId: context.newId,
          segmenter: context.segmenter,
        },
        [],
        edited,
        viewKeySource(dataFs.value),
      );
    } catch (error) {
      // A SQLite read error thrown from the view's store reads.
      return err(error);
    }
  };
}

/** Any read, write or search bit for group or others. */
const GROUP_OR_OTHER_BITS = 0o077;

// A warn, not a fail: the memory still works, as with the other warn lines.
function dataDirFindings(request: DoctorRequest): readonly DoctorFinding[] {
  if (request.platform === "win32") return [];
  const read = readDataDirMode(request.dataDir);
  if (read.kind === "error") {
    return [{ level: "warn", subject: "data-dir-unreadable", path: request.dataDir }];
  }
  // A missing dir is created 0700 when the store opens; a path that is not
  // a directory fails on the store line.
  if (read.value.kind !== "directory") return [];
  const { mode } = read.value;
  if ((mode & GROUP_OR_OTHER_BITS) === 0) return [];
  const shellPath = quoteArgument(request.dataDir, request.platform) ?? null;
  return [{ level: "warn", subject: "data-dir-open", mode, shellPath }];
}

/** The key file's mode, or undefined on Windows, where POSIX mode bits mean nothing. */
function viewKeyMode(request: DoctorRequest): Result<DataFileMode, DataFsError> | undefined {
  if (request.platform === "win32") return undefined;
  return readDataFileMode(request.dataDir, VIEW_HMAC_KEY_FILE);
}

/**
 * A warn when group or others could open the view HMAC key file before the
 * store opened, as for the data dir. A key
 * that is missing, or is not a regular file, gets no line here: view-key.ts
 * never uses such a file, and a delete says it cannot check.
 */
function viewKeyFindings(
  request: DoctorRequest,
  before: Result<DataFileMode, DataFsError> | undefined,
): readonly DoctorFinding[] {
  if (before === undefined) return [];
  const keyPath = osPath(request, VIEW_HMAC_KEY_FILE);
  if (before.kind === "error") {
    return [{ level: "warn", subject: "view-key-unreadable", path: keyPath }];
  }
  if (before.value.kind !== "file" || (before.value.mode & GROUP_OR_OTHER_BITS) === 0) return [];
  const now = viewKeyMode(request);
  const narrowed =
    now?.kind === "ok" && now.value.kind === "file" && (now.value.mode & GROUP_OR_OTHER_BITS) === 0;
  return [
    {
      level: "warn",
      subject: "view-key-open",
      mode: before.value.mode,
      path: keyPath,
      shellPath: quoteArgument(keyPath, request.platform) ?? null,
      narrowed,
    },
  ];
}

function hookFindings(hooks: readonly HookHealth[], pinnedRules: number): readonly DoctorFinding[] {
  if (hooks.every((health) => health.last === null)) {
    return [{ level: "warn", subject: "hooks-never-ran" }];
  }
  return hooks.map((health): DoctorFinding => {
    const level = health.last === null ? "note" : health.last.outcome === "ok" ? "ok" : "fail";
    return { level, subject: "hook", health, pinnedRules };
  });
}

function configFinding(
  request: DoctorRequest,
  config: Result<MemoryConfig, ToolError>,
): DoctorFinding {
  if (config.kind === "error") {
    return { level: "fail", subject: "config-failed", error: config.error };
  }
  const { view } = config.value;
  return {
    level: "ok",
    subject: "config",
    configPath: osPath(request, MEMORY_CONFIG_FILE),
    viewPath: view.enabled ? osPath(request, view.path) : null,
  };
}

function hookErrorsLogFindings(request: DoctorRequest): readonly DoctorFinding[] {
  const read = readDataFile(request.dataDir, HOOK_ERRORS_LOG, HOOK_ERRORS_LOG_MAX_BYTES);
  if (read.kind === "error") {
    return [
      {
        level: "warn",
        subject: "hook-errors-log-unreadable",
        path: osPath(request, HOOK_ERRORS_LOG),
      },
    ];
  }
  if (read.value.kind === "missing") return [];
  // The hook writes one line; a CRLF file keeps its "\r", which trimEnd drops.
  const line = (read.value.text.split("\n")[0] ?? "").trimEnd();
  if (line === "") return [];
  return [{ level: "warn", subject: "hook-errors-log", line }];
}

/** A POSIX path relative to the data dir, as a path on this OS. */
export function osPath(request: StoreRequest, relative: string): string {
  const paths = request.platform === "win32" ? path.win32 : path.posix;
  return paths.join(request.dataDir, ...relative.split("/"));
}
