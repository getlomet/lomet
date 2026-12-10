// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// What `lomet privacy` shows (docs/memory-design.md section 10): evidence,
// not a promise. Which projects are secret and what an AI sees in each, the
// lessons in Me by the project they were learned from, and the log of cards
// sent to an AI (`fact_uses`, with the card's project and the session's
// project since migration 6). A card of a secret project recorded as sent
// in a session of another layer is counted as a warning; the layer filter
// should make that impossible, so the page shows it if it ever happens.
//
// For the user's terminal only; nothing here reaches an AI.

import type { Database } from "../store/db.js";
import { lessonsInMe, type LessonsInMe } from "./lessons.js";
import { listProjects, type Project } from "./projects.js";
import { USE_CHANNELS, USE_TOOLS, type IsoTime, type UseChannel, type UseTool } from "./types.js";
import { countVisibleFacts } from "./visible.js";

/** What an AI session in one project sees. */
export interface ProjectSight {
  readonly project: Project;
  readonly meCards: number;
  readonly projectCards: number;
}

/** One card sent to an AI, as fact_uses recorded it. */
export interface CardSent {
  readonly at: IsoTime;
  readonly factId: string;
  /** The card's project, or null for a Me card. */
  readonly cardProjectId: string | null;
  /** The session's project, or null for a session with Me only. */
  readonly sessionProjectId: string | null;
  readonly client: string;
  readonly channel: UseChannel;
  /** Null for a send recorded before migration 7. */
  readonly tool: UseTool | null;
}

export interface PrivacyRecord {
  /** Every project, by name. */
  readonly sights: readonly ProjectSight[];
  readonly lessons: LessonsInMe;
  /** The newest sends first, at most the limit asked for. */
  readonly sends: readonly CardSent[];
  /** Every send recorded. */
  readonly sentTotal: number;
  /** Sends of a secret project's card in a session of another layer. */
  readonly secretSentOutside: number;
}

export function readPrivacyRecord(database: Database, sendLimit: number): PrivacyRecord {
  const sights = listProjects(database).map((project) => {
    const counts = countVisibleFacts(database, { kind: "project", projectId: project.id });
    return { project, meCards: counts.me, projectCards: counts.project };
  });
  const sends = database
    .all(
      `SELECT used_at, fact_id, card_project_id, session_project_id, client, channel, tool
       FROM fact_uses ORDER BY used_at DESC, rowid DESC LIMIT ?`,
      [Number.isFinite(sendLimit) ? sendLimit : -1],
    )
    .map(sentFromRow);
  return {
    sights,
    lessons: lessonsInMe(database),
    sends,
    sentTotal: count(database.get("SELECT count(*) AS n FROM fact_uses")?.n),
    secretSentOutside: count(
      database.get(
        `SELECT count(*) AS n FROM fact_uses u JOIN projects p ON p.id = u.card_project_id
         WHERE p.secret = 1 AND u.session_project_id IS NOT u.card_project_id`,
      )?.n,
    ),
  };
}

/** Whether a send put a secret project's card in a session of another layer. */
export function isSecretSentOutside(send: CardSent, projects: readonly Project[]): boolean {
  if (send.cardProjectId === null || send.sessionProjectId === send.cardProjectId) return false;
  return projects.some((project) => project.id === send.cardProjectId && project.secret);
}

function sentFromRow(row: Readonly<Record<string, unknown>>): CardSent {
  const channel = USE_CHANNELS.find((candidate) => candidate === row.channel);
  const tool = row.tool === null ? null : USE_TOOLS.find((candidate) => candidate === row.tool);
  const {
    used_at: at,
    fact_id: factId,
    card_project_id: cardProjectId,
    session_project_id: sessionProjectId,
    client,
  } = row;
  if (
    typeof at !== "string" ||
    typeof factId !== "string" ||
    typeof client !== "string" ||
    channel === undefined ||
    tool === undefined ||
    (cardProjectId !== null && typeof cardProjectId !== "string") ||
    (sessionProjectId !== null && typeof sessionProjectId !== "string")
  ) {
    throw new Error("a fact_uses row does not match the schema");
  }
  return { at, factId, cardProjectId, sessionProjectId, client, channel, tool };
}

function count(value: unknown): number {
  if (typeof value !== "number") throw new Error("count(*) returned no number");
  return value;
}
