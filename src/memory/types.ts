// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Memory record types (docs/memory-design.md sections 2 and 3). Each list
// matches a CHECK constraint in migration 1; a test holds the two together.

export const FACT_KINDS = ["fact", "preference", "event", "rule"] as const;
export type FactKind = (typeof FACT_KINDS)[number];

/**
 * Only `current` is AI-visible (docs/memory-design.md section 4). `unclear`
 * is reserved: the schema and the review screens accept it, but nothing in
 * this release sets it.
 */
export const FACT_STATUSES = [
  "current",
  "unclear",
  "pending",
  "paused",
  "rejected",
  "superseded",
  "archived",
] as const;
export type FactStatus = (typeof FACT_STATUSES)[number];

export const FACT_LABELS = ["unconfirmed"] as const;
export type FactLabel = (typeof FACT_LABELS)[number];

export const ORIGINS = [
  "user_typed",
  "user_stated",
  "ai_inferred",
  "tool",
  "web",
  "file",
  "agent",
  "markdown_edit",
] as const;
export type Origin = (typeof ORIGINS)[number];

/** Who made a change: the user, Lomet itself, or an AI client by name. */
export type Actor = "user" | "system" | `ai:${string}`;

/**
 * How a change by the user was confirmed, when it was: `typed-code` after
 * the user typed the confirm code (cli/terminal-gate.ts). `ops.confirmed_by`.
 */
export type ConfirmedBy = "typed-code";

/**
 * Who made a change, as the change lists show it (`lomet changes`, the
 * morning card, the view log): an op's actor, except that the `remember` of
 * a card `lomet remember` saved with no person at the keyboard is `pipe`,
 * added by AI, never the user (src/memory/added-by-ai.ts).
 */
export type ChangeActor = Actor | "pipe";

export const OP_TYPES = [
  "remember",
  "edit",
  "pause",
  "resume",
  "approve",
  "reject",
  "pin",
  "unpin",
  "supersede",
  "archive",
  "undo",
  "delete",
  /**
   * The user confirmed at a terminal that a file a delete waits on no longer
   * holds the text (`lomet delete --finish --confirm-checked`). It names no
   * card; its after_json holds only the file's data-dir path. Not undoable.
   */
  "attest",
  /**
   * A project was made or changed (docs/memory-design.md section 9). These
   * name no card; before_json and after_json hold the project row. Not
   * undoable.
   */
  "project_create",
  "project_update",
] as const;
export type OpType = (typeof OP_TYPES)[number];

/**
 * `derived_from` goes from a lesson in Me to the project card it came from
 * (migration 6); a trigger refuses any other pair of layers.
 */
export const EDGE_TYPES = ["about", "supersedes", "derived_from"] as const;

export const USE_CHANNELS = ["mcp", "hook", "view"] as const;
export type UseChannel = (typeof USE_CHANNELS)[number];

/** Which tool sent a card (fact_uses.tool, migration 7), for `lomet privacy`. */
export const USE_TOOLS = ["recall", "expand", "hook"] as const;
export type UseTool = (typeof USE_TOOLS)[number];

export const HOOK_SOURCES = ["startup", "resume", "clear", "compact"] as const;
export type HookSource = (typeof HOOK_SOURCES)[number];

export const HOOK_OUTCOMES = ["ok", "error"] as const;
export type HookOutcome = (typeof HOOK_OUTCOMES)[number];

/** ISO 8601 UTC time from the injected clock, for example `2026-11-26T03:00:00.000Z`. */
export type IsoTime = string;

/** A memory card. */
export interface Fact {
  readonly id: string;
  readonly kind: FactKind;
  readonly text: string;
  readonly status: FactStatus;
  readonly label: FactLabel | null;
  readonly origin: Origin;
  readonly trust: number;
  readonly confidence: number;
  readonly firstSeenAt: IsoTime;
  readonly lastConfirmedAt: IsoTime | null;
  readonly lastUsedAt: IsoTime | null;
  readonly useCount: number;
  readonly pinned: boolean;
  readonly scope: string;
  /**
   * The project the card belongs to, or null for a Me card (migration 6).
   * It never changes: a card does not move to another layer.
   */
  readonly projectId: string | null;
  readonly episodeId: string;
  /**
   * The card this one corrects (migration 2). Null when it corrects nothing,
   * or when the original was deleted; `correctsVersion` stays set then.
   */
  readonly correctsId: string | null;
  /** The original's version when this correction was made. */
  readonly correctsVersion: number | null;
  readonly createdAt: IsoTime;
  readonly updatedAt: IsoTime;
}

// The CHECK on actor accepts `ai:` followed by at least one character; the
// client names Lomet accepts are narrower, so an actor never carries spaces,
// control characters or card text.
const AI_CLIENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * The actor for an AI client, or undefined when the client name is not a
 * plain name (1 to 64 letters, digits, dots, dashes or underscores, starting
 * with a letter or digit). Parse boundaries call this before any write.
 */
export function aiActor(clientName: string): `ai:${string}` | undefined {
  return AI_CLIENT_PATTERN.test(clientName) ? `ai:${clientName}` : undefined;
}

/** The actor stored in a row, or undefined when it is not one Lomet writes. */
export function parseActor(value: unknown): Actor | undefined {
  if (value === "user" || value === "system") return value;
  if (typeof value !== "string" || !value.startsWith("ai:")) return undefined;
  return aiActor(value.slice("ai:".length));
}

/** The injected clock's milliseconds as an IsoTime. */
export function isoTime(ms: number): IsoTime {
  return new Date(ms).toISOString();
}

export function isOpType(value: unknown): value is OpType {
  return OP_TYPES.some((type) => type === value);
}

export function isFactKind(value: unknown): value is FactKind {
  return FACT_KINDS.some((kind) => kind === value);
}

export function isFactStatus(value: unknown): value is FactStatus {
  return FACT_STATUSES.some((status) => status === value);
}

export function isFactLabel(value: unknown): value is FactLabel {
  return FACT_LABELS.some((label) => label === value);
}

export function isOrigin(value: unknown): value is Origin {
  return ORIGINS.some((origin) => origin === value);
}
