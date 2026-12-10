// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Projects (docs/memory-design.md sections 9 and 10, migration 6). A project
// is a layer of its own beside Me: its cards are read only by a session that
// is in it. A project is made, listed, and made secret or not; it is never
// deleted, and its private words are set once, when it is made.
//
// Making a project writes a `project_create` op by the user in the same
// transaction, with the project row as its payload; making it secret or not
// writes a `project_update` op. Project ops name no card, and `lomet undo`
// refuses them (ops.ts).

import { err, ok, type Result } from "../core/result.js";
import { stripControlCharacters, stripInvisibleCharacters } from "../core/sanitize.js";
import type { UlidFactory } from "../core/ulid.js";
import type { Database, SqlRow, TransactionError } from "../store/db.js";
import { insertOp } from "./fact-row.js";
import { isoTime, type ConfirmedBy, type IsoTime } from "./types.js";

export interface Project {
  readonly id: string;
  readonly name: string;
  /** A secret project sends nothing to Me, and no other project sees it. */
  readonly secret: boolean;
  /**
   * Words to keep out of lessons for Me. The project's own name is always
   * the first. Lomet refuses a lesson that holds one as a whole word
   * (lessons.ts); it does not catch other spellings.
   */
  readonly privateTerms: readonly string[];
  /** The absolute real path of the project's folder, or null when it has none. */
  readonly folder: string | null;
  readonly createdAt: IsoTime;
  readonly updatedAt: IsoTime;
}

/** The fewest characters a private word may have; a shorter one would match almost any text. */
export const PRIVATE_WORD_MIN_CHARS = 2;

const PROJECT_COLUMNS = "id, name, secret, private_terms, folder, created_at, updated_at";

/**
 * A typed name or private word as it is stored: one line, with no control
 * or invisible characters and no outer spaces.
 */
export function cleanProjectText(typed: string): string {
  return stripInvisibleCharacters(stripControlCharacters(typed)).trim();
}

export interface PrivateWordTooShort {
  readonly kind: "private-word-too-short";
  readonly word: string;
}

/**
 * The private words in a typed, comma-separated list: trimmed, empty ones
 * dropped, and one kept of words that differ only in case. A word under
 * PRIVATE_WORD_MIN_CHARS characters is refused.
 */
export function parsePrivateWords(typed: string): Result<readonly string[], PrivateWordTooShort> {
  const words = typed
    .split(",")
    .map(cleanProjectText)
    .filter((word) => word !== "");
  for (const word of words) {
    // Code points, so one emoji does not pass as two characters.
    if (Array.from(word).length < PRIVATE_WORD_MIN_CHARS) {
      return err({ kind: "private-word-too-short", word });
    }
  }
  return ok(withoutCaseDuplicates(words));
}

function withoutCaseDuplicates(words: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const word of words) {
    const folded = word.toLowerCase();
    if (seen.has(folded)) continue;
    seen.add(folded);
    kept.push(word);
  }
  return kept;
}

export interface ProjectWriteContext {
  readonly database: Database;
  readonly nowMs: () => number;
  readonly newId: UlidFactory;
  /** Set by the CLI only after the user typed the confirm code (cli/terminal-gate.ts). */
  readonly confirmedBy?: ConfirmedBy;
}

export interface NewProject {
  readonly name: string;
  readonly secret: boolean;
  /** As parsePrivateWords returned them. Not stored for a secret project. */
  readonly privateWords: readonly string[];
  /** The absolute real path of the project's folder, or null. */
  readonly folder: string | null;
}

export type CreateProjectError =
  | { readonly kind: "empty-name" }
  /** Another project has this name, whatever the case; `name` is that project's. */
  | { readonly kind: "name-taken"; readonly name: string }
  /** The folder is already another project's. */
  | { readonly kind: "folder-taken"; readonly project: Project }
  | { readonly kind: "store"; readonly error: TransactionError };

/**
 * Makes a project and its `project_create` op in one write transaction.
 * The folder is checked before the name, so making a project again in its
 * own folder says the folder is taken.
 */
export function createProject(
  context: ProjectWriteContext,
  input: NewProject,
): Result<Project, CreateProjectError> {
  const { database } = context;
  const name = cleanProjectText(input.name);
  if (name === "") return err({ kind: "empty-name" });
  const written = database.writeTransaction((): Result<Project, CreateProjectError> => {
    if (input.folder !== null) {
      const owner = findProjectByFolder(database, input.folder);
      if (owner !== undefined) return err({ kind: "folder-taken", project: owner });
    }
    const sameName = findProjectByName(database, name);
    if (sameName !== undefined) return err({ kind: "name-taken", name: sameName.name });
    const at = isoTime(context.nowMs());
    const project: Project = {
      id: context.newId(),
      name,
      secret: input.secret,
      // Nothing leaves a secret project, so it keeps no words but its name.
      privateTerms: withoutCaseDuplicates([name, ...(input.secret ? [] : input.privateWords)]),
      folder: input.folder,
      createdAt: at,
      updatedAt: at,
    };
    database.run(`INSERT INTO projects (${PROJECT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`, [
      project.id,
      project.name,
      project.secret ? 1 : 0,
      JSON.stringify(project.privateTerms),
      project.folder,
      project.createdAt,
      project.updatedAt,
    ]);
    insertOp(database, {
      id: context.newId(),
      at,
      actor: "user",
      type: "project_create",
      factId: null,
      before: null,
      after: JSON.stringify(project),
      undoes: null,
    });
    return ok(project);
  });
  if (written.kind === "error") return err({ kind: "store", error: written.error });
  return written.value;
}

/** Every project, by name (ASCII case folded, as the name's collation does), then id. */
export function listProjects(database: Database): readonly Project[] {
  return database
    .all(`SELECT ${PROJECT_COLUMNS} FROM projects ORDER BY name COLLATE NOCASE, id`)
    .map(projectFromRow);
}

/** The project with this name, whatever the case of its ASCII letters. */
export function findProjectByName(database: Database, name: string): Project | undefined {
  const row = database.get(
    `SELECT ${PROJECT_COLUMNS} FROM projects WHERE name = ? COLLATE NOCASE`,
    [cleanProjectText(name)],
  );
  return row === undefined ? undefined : projectFromRow(row);
}

export function findProjectById(database: Database, projectId: string): Project | undefined {
  const row = database.get(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = ?`, [projectId]);
  return row === undefined ? undefined : projectFromRow(row);
}

/**
 * Makes a project secret or not, with its `project_update` op by the user,
 * inside the caller's write transaction (memory-design section 10). The
 * private words stay as they are. Making a project secret aborts in the
 * schema while a lesson is still derived from it, so lessons.ts clears those
 * first, in the same transaction.
 */
export function setProjectSecretInTransaction(
  context: ProjectWriteContext,
  project: Project,
  secret: boolean,
): Project {
  const at = isoTime(context.nowMs());
  const after: Project = { ...project, secret, updatedAt: at };
  context.database.run("UPDATE projects SET secret = ?, updated_at = ? WHERE id = ?", [
    secret ? 1 : 0,
    at,
    project.id,
  ]);
  insertOp(context.database, {
    id: context.newId(),
    at,
    actor: "user",
    type: "project_update",
    factId: null,
    before: JSON.stringify(project),
    after: JSON.stringify(after),
    undoes: null,
    confirmedBy: context.confirmedBy,
  });
  return after;
}

/** The project this folder (an absolute real path) belongs to, if any. A folder inside it does not count. */
export function findProjectByFolder(database: Database, folder: string): Project | undefined {
  const row = database.get(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE folder = ?`, [folder]);
  return row === undefined ? undefined : projectFromRow(row);
}

function projectFromRow(row: SqlRow): Project {
  const { id, name, secret, folder } = row;
  const createdAt = row.created_at;
  const updatedAt = row.updated_at;
  if (
    typeof id !== "string" ||
    typeof name !== "string" ||
    (secret !== 0 && secret !== 1) ||
    (folder !== null && typeof folder !== "string") ||
    typeof createdAt !== "string" ||
    typeof updatedAt !== "string"
  ) {
    throw new Error("projects row does not match the schema");
  }
  return {
    id,
    name,
    secret: secret === 1,
    privateTerms: privateTermsOf(row.private_terms),
    folder,
    createdAt,
    updatedAt,
  };
}

function privateTermsOf(stored: unknown): readonly string[] {
  // The CHECK on private_terms makes it a JSON array; Lomet writes strings.
  const parsed: unknown = typeof stored === "string" ? JSON.parse(stored) : undefined;
  if (!Array.isArray(parsed)) throw new Error("projects.private_terms is not a JSON array");
  return parsed.filter((term): term is string => typeof term === "string");
}
