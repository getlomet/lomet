// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Lessons into Me (docs/memory-design.md section 10, migration 7).
//
// - An AI proposes a lesson from cards of the project it works in
//   (brain_propose_lesson). Lomet checks it against the project's private
//   words and for secrets and paths, then keeps it as a pending Me card with
//   a `lessons` row and a `derived_from` edge to each source card, all in one
//   transaction. Nothing an AI does makes a lesson current.
// - The same lesson proposed again, from this project or another, adds its
//   sources to the lesson already waiting. When the lesson is already in Me,
//   a new card waits instead, carrying every source and replacing the one in
//   Me when the user approves it, so a new source reaches Me only with a
//   person's keypress too.
// - Only a person approves, keeps a lesson in its project, or discards it
//   (`lomet review`, cli/review.ts). Each is an `approve` or `reject` op by
//   the user, so `lomet undo` reverses it as for any card; an undo that
//   puts a lesson in Me counts as an approval (ops.ts).
// - Making a project secret drops the lessons waiting from it, lets the user
//   remove or keep the lessons in Me, and deletes every `derived_from` edge
//   into it, in the transaction that flips the flag: no lesson names a
//   secret project as its source. The origin of every lesson with a source
//   there (in Me, kept or removed, and paused ones, which are kept) goes
//   into `lessons_kept_from`, which only `lomet privacy` at a terminal
//   reads. A waiting lesson cancelled then is never put back by undo.

import { codePointsOver } from "../core/code-points.js";
import { err, ok, type Result } from "../core/result.js";
import type { Database, TransactionError } from "../store/db.js";
import { FACT_COLUMNS, factFromRow, factVersion, readFact } from "./fact-row.js";
import {
  approveInTransaction,
  editInTransaction,
  rejectInTransaction,
  type Changed,
  type EditRequest,
  type LifecycleError,
} from "./lifecycle.js";
import { comparableText } from "./normalize.js";
import { findProjectById, setProjectSecretInTransaction, type Project } from "./projects.js";
import { findSensitive, type SensitiveKind } from "./redact.js";
import {
  cardText,
  DEFAULT_SCOPE,
  hasVisibleText,
  writeLessonCard,
  type CorrectionStaleReason,
  type WriteContext,
} from "./remember.js";
import { isoTime, type Fact, type FactKind } from "./types.js";
import { layerProjectId, type SessionLayer } from "./visible.js";

/** The most items `left_out` keeps, and the longest one, in code points. */
export const LEFT_OUT_LIMITS = { items: 20, chars: 200 } as const;

// ------------------------------------------------------------ text checks

/**
 * The longest lesson text, in code points. `lomet review` prints a lesson in
 * full, and approving it covers every word, so it must fit one screen with
 * its sources: about eight lines of 77 columns.
 */
export const LESSON_TEXT_MAX_CHARS = 600;

/** Why a lesson's text may not go to Me. */
export type LessonTextProblem =
  | { readonly kind: "private-word" }
  | { readonly kind: "sensitive"; readonly found: SensitiveKind }
  | { readonly kind: "too-long"; readonly maxChars: number };

const WORD_CHARACTER = /[\p{L}\p{N}\p{M}_]/u;
const THAI = /[\u0E00-\u0E7F]/u;

/**
 * Whether `text` holds the private word or phrase `term`, compared as
 * comparableText folds both (case, width, white space). The term must
 * stand as whole words: "Client A" is not found in "Client Alpha". Thai is
 * written without spaces, so next to Thai any position is a word edge. A
 * plain substring search, never a pattern built from input.
 */
export function containsPrivateWord(text: string, term: string): boolean {
  const haystack = comparableText(text);
  const needle = comparableText(term);
  if (needle === "") return false;
  for (let from = 0; ;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return false;
    const before = haystack.charAt(at - 1);
    const after = haystack.charAt(at + needle.length);
    if (isWordEdge(before, needle.charAt(0)) && isWordEdge(after, needle.charAt(needle.length - 1)))
      return true;
    from = at + 1;
  }
}

function isWordEdge(neighbour: string, edge: string): boolean {
  if (neighbour === "" || !WORD_CHARACTER.test(neighbour)) return true;
  return THAI.test(neighbour) || THAI.test(edge);
}

/**
 * The first reason the text may not go to Me: too long to read on one
 * screen, then a private word, then a secret or a path.
 */
export function lessonTextProblem(
  text: string,
  privateTerms: readonly string[],
): LessonTextProblem | undefined {
  if (codePointsOver(text, LESSON_TEXT_MAX_CHARS)) {
    return { kind: "too-long", maxChars: LESSON_TEXT_MAX_CHARS };
  }
  if (privateTerms.some((term) => containsPrivateWord(text, term))) return { kind: "private-word" };
  const found = findSensitive(text);
  return found === undefined ? undefined : { kind: "sensitive", found };
}

// ------------------------------------------------------------ propose

export interface ProposeLessonInput {
  /** The lesson, as the AI wrote it. */
  readonly text: string;
  /** Cards of the session's project the lesson came from; one or more. */
  readonly sourceIds: readonly string[];
  /** Short names of what the AI cut, such as "client names". */
  readonly leftOut: readonly string[];
  readonly kind: FactKind;
  readonly actor: `ai:${string}`;
  /** The session's layer; a lesson comes only from a session in a project. */
  readonly layer: SessionLayer;
}

export type Proposed =
  /** A new lesson waits for the user. */
  | { readonly kind: "new" }
  /** The same lesson was already waiting; the new sources were added to it. */
  | { readonly kind: "added-source" };

export type ProposeError =
  /** The session is in no project: there is no project lesson to send. */
  | { readonly kind: "no-project" }
  | { readonly kind: "secret-project" }
  /** A source id is missing, not current, or not a card of the session's project. */
  | { readonly kind: "not-found" }
  | { readonly kind: "empty-text" }
  | LessonTextProblem
  /** The user discarded this lesson before, and it is not proposed again. */
  | { readonly kind: "discarded-before" }
  | { readonly kind: "store"; readonly error: TransactionError };

export function proposeLesson(
  context: WriteContext,
  input: ProposeLessonInput,
): Result<Proposed, ProposeError> {
  const projectId = layerProjectId(input.layer);
  if (projectId === null) return err({ kind: "no-project" });
  const text = cardText(input.text);
  if (!hasVisibleText(text)) return err({ kind: "empty-text" });
  if (input.sourceIds.length === 0) return err({ kind: "not-found" });
  const leftOut = cleanLeftOut(input.leftOut);
  const { database } = context;
  const written = database.writeTransaction((): Result<Proposed, ProposeError> => {
    const project = findProjectById(database, projectId);
    // The session's project is read again here; one that is gone or secret sends nothing.
    if (project === undefined) return err({ kind: "no-project" });
    if (project.secret) return err({ kind: "secret-project" });
    const sourceIds = [...new Set(input.sourceIds)];
    for (const sourceId of sourceIds) {
      const source = readFact(database, sourceId);
      // A card the session cannot see, or another layer's, looks like a missing one.
      if (source?.status !== "current" || source.projectId !== project.id) {
        return err({ kind: "not-found" });
      }
    }
    const problem = lessonTextProblem(text, project.privateTerms);
    if (problem !== undefined) return err(problem);

    const at = isoTime(context.nowMs());
    const same = lessonsWithText(database, text);
    const waiting = same.find((lesson) => lesson.fact.status === "pending");
    if (waiting !== undefined) {
      addSources(database, waiting.fact.id, sourceIds, at);
      mergeLeftOut(database, waiting.fact.id, leftOut);
      return ok({ kind: "added-source" });
    }
    const inMe = same.find((lesson) => lesson.fact.status === "current");
    // Any discard counts, not only the newest: a lesson cancelled or kept
    // later does not undo the user's "no".
    const discarded = same.some((lesson) => lesson.fact.status === "rejected" && !lesson.kept);
    if (inMe === undefined && discarded) return err({ kind: "discarded-before" });
    const remembered = writeLessonCard(
      context,
      {
        text,
        kind: input.kind,
        scope: DEFAULT_SCOPE,
        projectId: null,
        origin: "ai_inferred",
        actor: input.actor,
        quote: null,
        sourceRef: null,
      },
      inMe?.fact ?? null,
    );
    database.run(
      "INSERT INTO lessons (fact_id, left_out, proposed_by, proposed_at) VALUES (?, ?, ?, ?)",
      [remembered.factId, JSON.stringify(leftOut), input.actor, at],
    );
    if (inMe !== undefined) {
      // The waiting card replaces the one in Me when approved, so it carries
      // that card's sources, kept origins and left-out list as well as the new ones.
      addSources(database, remembered.factId, sourceIdsOf(database, inMe.fact.id), at);
      database.run(
        `INSERT INTO lessons_kept_from (fact_id, project_id)
         SELECT ?, project_id FROM lessons_kept_from WHERE fact_id = ?`,
        [remembered.factId, inMe.fact.id],
      );
      mergeLeftOut(database, remembered.factId, inMe.leftOut);
    }
    addSources(database, remembered.factId, sourceIds, at);
    return ok({ kind: "new" });
  });
  if (written.kind === "error") return err({ kind: "store", error: written.error });
  return written.value;
}

function cleanLeftOut(items: readonly string[]): readonly string[] {
  return withoutCaseDuplicates(
    items
      .map((item) => cardText(item).replaceAll("\n", " "))
      .filter((item) => item !== "")
      .map((item) => Array.from(item).slice(0, LEFT_OUT_LIMITS.chars).join("")),
  ).slice(0, LEFT_OUT_LIMITS.items);
}

function withoutCaseDuplicates(items: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const folded = comparableText(item);
    if (seen.has(folded)) return false;
    seen.add(folded);
    return true;
  });
}

function addSources(
  database: Database,
  lessonId: string,
  sourceIds: readonly string[],
  at: string,
): void {
  for (const sourceId of sourceIds) {
    database.run(
      `INSERT OR IGNORE INTO edges (from_id, to_id, type, created_at)
       VALUES (?, ?, 'derived_from', ?)`,
      [lessonId, sourceId, at],
    );
  }
}

function mergeLeftOut(database: Database, lessonId: string, added: readonly string[]): void {
  const merged = withoutCaseDuplicates([...leftOutOf(database, lessonId), ...added]).slice(
    0,
    LEFT_OUT_LIMITS.items,
  );
  database.run("UPDATE lessons SET left_out = ? WHERE fact_id = ?", [
    JSON.stringify(merged),
    lessonId,
  ]);
}

function leftOutOf(database: Database, lessonId: string): readonly string[] {
  const stored = database.get("SELECT left_out FROM lessons WHERE fact_id = ?", [
    lessonId,
  ])?.left_out;
  // The CHECK on left_out makes it a JSON array; Lomet writes strings.
  const parsed: unknown = typeof stored === "string" ? JSON.parse(stored) : [];
  if (!Array.isArray(parsed)) throw new Error("lessons.left_out is not a JSON array");
  return parsed.filter((item): item is string => typeof item === "string");
}

function sourceIdsOf(database: Database, lessonId: string): readonly string[] {
  return database
    .all(
      `SELECT to_id FROM edges WHERE from_id = ? AND type = 'derived_from'
       ORDER BY created_at, rowid`,
      [lessonId],
    )
    .flatMap((row) => (typeof row.to_id === "string" ? [row.to_id] : []));
}

interface StoredLesson {
  readonly fact: Fact;
  readonly leftOut: readonly string[];
  /** Kept in the project only, or cancelled by a secret project: it may be proposed again. */
  readonly kept: boolean;
}

/** Every lesson whose text folds to the same as `text`, oldest first. */
function lessonsWithText(database: Database, text: string): readonly StoredLesson[] {
  const wanted = comparableText(text);
  return database
    .all(
      `SELECT ${prefixed("f")}, l.decision FROM facts f JOIN lessons l ON l.fact_id = f.id
       ORDER BY f.id`,
    )
    .map((row) => ({ row, fact: factFromRow(row) }))
    .filter(({ fact }) => comparableText(fact.text) === wanted)
    .map(({ row, fact }) => ({
      fact,
      leftOut: leftOutOf(database, fact.id),
      kept: row.decision === "kept" || row.decision === "cancelled",
    }));
}

/** FACT_COLUMNS of the table aliased `alias`, under their own names. */
function prefixed(alias: string): string {
  return FACT_COLUMNS.split(",")
    .map((column) => `${alias}.${column.trim()}`)
    .join(", ");
}

// ------------------------------------------------------------ review

/** One project card a lesson came from. */
export interface LessonSource {
  readonly cardId: string;
  readonly cardText: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly projectSecret: boolean;
}

export interface LessonForReview {
  readonly fact: Fact;
  /** The card's version (fact-row.ts), so an approval covers the text shown. */
  readonly version: number;
  readonly leftOut: readonly string[];
  /** In the order they were added. */
  readonly sources: readonly LessonSource[];
  /**
   * The same lesson is already in Me: approving this card replaces that one
   * and keeps every source of both.
   */
  readonly alreadyInMe: boolean;
}

/** Whether the card is a lesson (a Me card with a `lessons` row). */
export function isLesson(database: Database, factId: string): boolean {
  return database.get("SELECT 1 AS found FROM lessons WHERE fact_id = ?", [factId]) !== undefined;
}

/** The lessons waiting for Me, oldest first. */
export function pendingLessonIds(database: Database): readonly string[] {
  return database
    .all(
      `SELECT f.id FROM facts f JOIN lessons l ON l.fact_id = f.id
       WHERE f.status = 'pending' ORDER BY f.id`,
    )
    .flatMap((row) => (typeof row.id === "string" ? [row.id] : []));
}

export function countPendingLessons(database: Database): number {
  return pendingLessonIds(database).length;
}

/** A lesson as `lomet review` shows it, or undefined when the card is no lesson. */
export function readLessonForReview(
  database: Database,
  factId: string,
): LessonForReview | undefined {
  if (!isLesson(database, factId)) return undefined;
  const fact = readFact(database, factId);
  if (fact === undefined) return undefined;
  const sources = database
    .all(
      `SELECT f.id, f.text, p.id AS project_id, p.name, p.secret
       FROM edges e JOIN facts f ON f.id = e.to_id JOIN projects p ON p.id = f.project_id
       WHERE e.from_id = ? AND e.type = 'derived_from' ORDER BY e.created_at, e.rowid`,
      [factId],
    )
    .map((row): LessonSource => {
      const { id, text, name, secret } = row;
      const projectId = row.project_id;
      if (
        typeof id !== "string" ||
        typeof text !== "string" ||
        typeof projectId !== "string" ||
        typeof name !== "string"
      ) {
        throw new Error("a lesson source row does not match the schema");
      }
      return {
        cardId: id,
        cardText: text,
        projectId,
        projectName: name,
        projectSecret: secret === 1,
      };
    });
  const replaced = fact.correctsId === null ? undefined : readFact(database, fact.correctsId);
  return {
    fact,
    version: factVersion(database, factId),
    leftOut: leftOutOf(database, factId),
    sources,
    alreadyInMe: replaced?.status === "current" && isLesson(database, replaced.id),
  };
}

/** The projects a lesson came from, each once, in the order they were added. */
export function sourceProjects(lesson: LessonForReview): readonly LessonSource[] {
  const seen = new Set<string>();
  return lesson.sources.filter((source) => {
    if (seen.has(source.projectId)) return false;
    seen.add(source.projectId);
    return true;
  });
}

export type LessonDecisionError =
  /** No pending lesson has this id. */
  | { readonly kind: "not-found" }
  /**
   * No source card is left (deleted, or its project made secret), so there
   * is nothing to check the text against: it never goes to Me.
   */
  | { readonly kind: "no-source" }
  | LessonTextProblem
  | { readonly kind: "empty-text" }
  /** The new text is the text the lesson has. */
  | { readonly kind: "no-change" }
  /** The lesson in Me this one replaces changed meanwhile (section 3). */
  | { readonly kind: "correction-stale"; readonly reason: CorrectionStaleReason }
  /** The lesson changed after `lomet review` showed it (an edit, or an undo of one). */
  | { readonly kind: "changed-since-shown" }
  | { readonly kind: "store"; readonly error: TransactionError };

/**
 * The user approves a lesson. Its text is checked again against the private
 * words of every project it came from, and for secrets and paths: an edit
 * made outside `lomet review` is checked here too. Then it is the `approve`
 * of lifecycle.ts, one op that `lomet undo` reverses. `shownVersion`: the
 * version the user read; when the card has another now, nothing is approved.
 */
export function approveLesson(
  context: WriteContext,
  factId: string,
  shownVersion?: number,
): Result<Changed, LessonDecisionError> {
  return decide(context, factId, (lesson) => {
    if (shownVersion !== undefined && lesson.version !== shownVersion) {
      return err({ kind: "changed-since-shown" });
    }
    if (lesson.sources.length === 0) return err({ kind: "no-source" });
    const problem = problemAcrossSources(context.database, lesson, lesson.fact.text);
    if (problem !== undefined) return err(problem);
    return lifecycleOutcome(approveInTransaction(context, factId));
  });
}

/**
 * The user turns a lesson down, as one `reject` op. "kept": keep it in its
 * project only; the source cards stay, and the lesson may be proposed again.
 * "discarded": the source cards stay too, but the same lesson is not
 * proposed again (`lomet reject` of a lesson is this).
 */
export function declineLesson(
  context: WriteContext,
  factId: string,
  decision: "kept" | "discarded",
): Result<Changed, LessonDecisionError> {
  return decide(context, factId, () => {
    const rejected = lifecycleOutcome(rejectInTransaction(context, factId));
    if (rejected.kind === "ok") {
      context.database.run("UPDATE lessons SET decision = ? WHERE fact_id = ?", [
        decision === "kept" ? "kept" : null,
        factId,
      ]);
    }
    return rejected;
  });
}

/**
 * The user rewrites a waiting lesson. The new text is checked as an
 * approval checks it; the lesson stays pending, and the original cards are
 * not changed.
 */
export function editLessonText(
  context: WriteContext,
  factId: string,
  newText: string,
): Result<Changed, LessonDecisionError> {
  const text = cardText(newText);
  if (!hasVisibleText(text)) return err({ kind: "empty-text" });
  return decide(context, factId, (lesson) => {
    const problem = problemAcrossSources(context.database, lesson, text);
    if (problem !== undefined) return err(problem);
    return lifecycleOutcome(editInTransaction(context, { factId, text }));
  });
}

/**
 * `lomet edit` of a lesson, of any status (the caller needs a person at the
 * keyboard). New text passes the checks an approval makes; a lesson in Me
 * is checked against the projects it was kept from too. A change of kind
 * alone is not checked.
 */
export function editLesson(
  context: WriteContext,
  request: EditRequest,
): Result<Changed, LessonDecisionError> {
  const text = "text" in request ? cardText(request.text) : undefined;
  if (text !== undefined && !hasVisibleText(text)) return err({ kind: "empty-text" });
  const { database } = context;
  const written = database.writeTransaction((): Result<Changed, LessonDecisionError> => {
    const lesson = readLessonForReview(database, request.factId);
    if (lesson === undefined) return err({ kind: "not-found" });
    if (text !== undefined) {
      const problem = problemAcrossSources(database, lesson, text);
      if (problem !== undefined) return err(problem);
    }
    return lifecycleOutcome(editInTransaction(context, request));
  });
  if (written.kind === "error") return err({ kind: "store", error: written.error });
  return written.value;
}

function decide(
  context: WriteContext,
  factId: string,
  apply: (lesson: LessonForReview) => Result<Changed, LessonDecisionError>,
): Result<Changed, LessonDecisionError> {
  const written = context.database.writeTransaction((): Result<Changed, LessonDecisionError> => {
    const lesson = readLessonForReview(context.database, factId);
    if (lesson?.fact.status !== "pending") return err({ kind: "not-found" });
    return apply(lesson);
  });
  if (written.kind === "error") return err({ kind: "store", error: written.error });
  return written.value;
}

/**
 * The lesson text check against the private words of every project the
 * lesson came from: by a source card, or kept from a project made secret
 * (which has no edge left to name it).
 */
function problemAcrossSources(
  database: Database,
  lesson: LessonForReview,
  text: string,
): LessonTextProblem | undefined {
  const keptFrom = database
    .all("SELECT project_id FROM lessons_kept_from WHERE fact_id = ?", [lesson.fact.id])
    .flatMap((row) => (typeof row.project_id === "string" ? [row.project_id] : []));
  const projectIds = new Set([
    ...sourceProjects(lesson).map((source) => source.projectId),
    ...keptFrom,
  ]);
  const terms = [...projectIds].flatMap(
    (projectId) => findProjectById(database, projectId)?.privateTerms ?? [],
  );
  return lessonTextProblem(text, terms);
}

function lifecycleOutcome(
  outcome: Result<Changed, LifecycleError>,
): Result<Changed, LessonDecisionError> {
  if (outcome.kind === "ok") return outcome;
  const problem = outcome.error;
  switch (problem.kind) {
    case "correction-stale":
    case "empty-text":
    case "no-change":
    case "not-found":
    case "changed-since-shown":
      return err(problem);
    case "store":
      return err({ kind: "store", error: problem.error });
    default:
      // The lesson was read as pending in this transaction, and the actor is the user.
      throw new Error(`a lesson decision was refused as ${problem.kind}`);
  }
}

// ------------------------------------------------------------ secret projects

export interface MakeSecretPlan {
  readonly project: Project;
  /** Lessons in Me learned from this project, oldest first. */
  readonly lessonsInMe: readonly Fact[];
  /** Lessons waiting for Me with a source in this project; making it secret drops them. */
  readonly waiting: number;
}

/** What making the project secret would touch, for the question the user answers. */
export function planMakeSecret(database: Database, project: Project): MakeSecretPlan {
  return {
    project,
    lessonsInMe: lessonsFromProject(database, project.id, "current"),
    waiting: lessonsFromProject(database, project.id, "pending").length,
  };
}

export type ProjectSecretError =
  | { readonly kind: "not-found" }
  /** The project already is what was asked. */
  | { readonly kind: "no-change" }
  /** The lessons in Me from the project are not the ones the user was shown. */
  | { readonly kind: "changed" }
  | { readonly kind: "store"; readonly error: TransactionError };

export interface MadeSecret {
  readonly project: Project;
  /** Lessons in Me the user removed. */
  readonly removed: number;
  /** Lessons in Me the user kept. */
  readonly kept: number;
  /** Lessons that were waiting for Me and were cancelled. */
  readonly cancelled: number;
}

/**
 * Makes a project secret, in one write transaction: every lesson waiting
 * with a source in it is cancelled (a `reject` op that undo refuses), the
 * lessons in Me from it are removed ("remove", a `reject` op each, undone
 * only by a person at the keyboard) or kept ("keep"), each with a
 * `lessons_kept_from` row naming the project, every
 * `derived_from` edge into it is deleted, and then the flag flips with its
 * `project_update` op. `shownLessonIds` are the lessons in Me the user was
 * asked about; when they changed meanwhile, nothing is written.
 */
export function makeProjectSecret(
  context: WriteContext,
  projectId: string,
  lessons: "remove" | "keep",
  shownLessonIds: readonly string[],
): Result<MadeSecret, ProjectSecretError> {
  const { database } = context;
  const written = database.writeTransaction((): Result<MadeSecret, ProjectSecretError> => {
    const project = findProjectById(database, projectId);
    if (project === undefined) return err({ kind: "not-found" });
    if (project.secret) return err({ kind: "no-change" });
    const inMe = lessonsFromProject(database, projectId, "current").map((fact) => fact.id);
    if (inMe.join(",") !== [...shownLessonIds].join(",")) return err({ kind: "changed" });
    // Every lesson with a source here but a waiting one (which is cancelled
    // below, for good) keeps its origin: in Me, paused (kept, not asked
    // about), replaced or turned down. So a removal undone, a resume, or an
    // undo that brings one back to Me later still shows where it came from.
    database.run(
      `INSERT OR IGNORE INTO lessons_kept_from (fact_id, project_id)
       SELECT DISTINCT e.from_id, ? FROM edges e
       JOIN facts s ON s.id = e.to_id JOIN facts f ON f.id = e.from_id
       WHERE e.type = 'derived_from' AND s.project_id = ? AND f.status <> 'pending'`,
      [projectId, projectId],
    );
    const waiting = lessonsFromProject(database, projectId, "pending").map((fact) => fact.id);
    for (const lessonId of waiting) {
      mustChange(rejectInTransaction(context, lessonId));
      database.run("UPDATE lessons SET decision = 'cancelled' WHERE fact_id = ?", [lessonId]);
    }
    for (const lessonId of inMe) {
      if (lessons === "remove") {
        mustChange(rejectInTransaction(context, lessonId, { alsoCurrent: true }));
        database.run("UPDATE lessons SET decision = NULL WHERE fact_id = ?", [lessonId]);
      }
      // Removed ones too, so a removal undone later still shows where it came from.
      database.run("INSERT OR IGNORE INTO lessons_kept_from (fact_id, project_id) VALUES (?, ?)", [
        lessonId,
        projectId,
      ]);
    }
    database.run(
      `DELETE FROM edges WHERE type = 'derived_from'
       AND to_id IN (SELECT id FROM facts WHERE project_id = ?)`,
      [projectId],
    );
    const after = setProjectSecretInTransaction(context, project, true);
    return ok({
      project: after,
      removed: lessons === "remove" ? inMe.length : 0,
      kept: lessons === "keep" ? inMe.length : 0,
      cancelled: waiting.length,
    });
  });
  if (written.kind === "error") return err({ kind: "store", error: written.error });
  return written.value;
}

/** Makes a secret project not secret, with its `project_update` op, in one write transaction. */
export function makeProjectNotSecret(
  context: WriteContext,
  projectId: string,
): Result<Project, ProjectSecretError> {
  const { database } = context;
  const written = database.writeTransaction((): Result<Project, ProjectSecretError> => {
    const project = findProjectById(database, projectId);
    if (project === undefined) return err({ kind: "not-found" });
    if (!project.secret) return err({ kind: "no-change" });
    return ok(setProjectSecretInTransaction(context, project, false));
  });
  if (written.kind === "error") return err({ kind: "store", error: written.error });
  return written.value;
}

/** A change read as possible in this same transaction; a refusal here is a bug. */
function mustChange(outcome: Result<Changed, LifecycleError>): void {
  if (outcome.kind === "error") throw new Error(`a lesson change failed: ${outcome.error.kind}`);
}

/**
 * The lessons with this status that have a source in the project, oldest
 * first. A lesson in Me counts too when its origin there was kept the last
 * time the project was made secret.
 */
function lessonsFromProject(
  database: Database,
  projectId: string,
  status: "current" | "pending",
): readonly Fact[] {
  return database
    .all(
      `SELECT ${prefixed("f")} FROM facts f JOIN lessons l ON l.fact_id = f.id
       WHERE f.status = ? AND (EXISTS (
         SELECT 1 FROM edges e JOIN facts s ON s.id = e.to_id
         WHERE e.from_id = f.id AND e.type = 'derived_from' AND s.project_id = ?
       ) OR (f.status = 'current' AND EXISTS (
         SELECT 1 FROM lessons_kept_from k WHERE k.fact_id = f.id AND k.project_id = ?
       ))) ORDER BY f.id`,
      [status, projectId, projectId],
    )
    .map(factFromRow);
}

// ------------------------------------------------------------ privacy

/** Lessons in Me and the projects they were learned from (`lomet privacy`). */
export interface LessonsInMe {
  /** Current lessons in Me. */
  readonly total: number;
  /**
   * Per source project, how many current lessons came from it, by a
   * `derived_from` edge or kept when it was made secret; most first, then
   * by name. A secret project's lessons are all kept ones: no edge points
   * into a secret project.
   */
  readonly byProject: readonly {
    readonly projectId: string;
    readonly name: string;
    readonly secret: boolean;
    readonly lessons: number;
  }[];
}

export function lessonsInMe(database: Database): LessonsInMe {
  const total = database.get(
    `SELECT count(*) AS n FROM facts f JOIN lessons l ON l.fact_id = f.id
     WHERE f.status = 'current'`,
  )?.n;
  if (typeof total !== "number") throw new Error("count(*) returned no number");
  const byProject = database
    .all(
      `WITH origins (lesson_id, project_id) AS (
         SELECT e.from_id, s.project_id FROM edges e JOIN facts s ON s.id = e.to_id
         WHERE e.type = 'derived_from'
         UNION
         SELECT fact_id, project_id FROM lessons_kept_from
       )
       SELECT p.id, p.name, p.secret, count(DISTINCT o.lesson_id) AS lessons
       FROM origins o
       JOIN facts f ON f.id = o.lesson_id
       JOIN lessons l ON l.fact_id = f.id
       JOIN projects p ON p.id = o.project_id
       WHERE f.status = 'current'
       GROUP BY p.id ORDER BY lessons DESC, p.name COLLATE NOCASE, p.id`,
    )
    .map((row) => {
      const { id, name, secret, lessons } = row;
      if (typeof id !== "string" || typeof name !== "string" || typeof lessons !== "number") {
        throw new Error("a lesson source count does not match the schema");
      }
      return { projectId: id, name, secret: secret === 1, lessons };
    });
  return { total, byProject };
}
