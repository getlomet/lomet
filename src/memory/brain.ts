// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The memory as an AI client reaches it (docs/memory-design.md A6 and
// section 4). src/mcp never imports the store,
// so the MCP tools call this facade instead. Every card it hands out is an
// AiVisibleFact of the session's layer (Me, or Me and its project; section
// 9). A hidden card, a card of another layer and a missing one give the same
// `not-found`. Recall scores stay here; they and the order of the cards
// come only from cards the session can see (src/search/fts.ts).
//
// An AI client may remember, correct, recall, expand, pause (forget) and
// propose a lesson for Me (section 10), which always waits for the user.
// Approval, pinning, undo and permanent delete are the user's, in the CLI.

import { err, ok, type Result } from "../core/result.js";
import { proposeLesson, type LessonTextProblem, type Proposed } from "./lessons.js";
import { pause } from "./lifecycle.js";
import { recall, recordFactUses } from "./recall.js";
import { correct, remember, type Remembered, type WriteContext } from "./remember.js";
import { aiActor, isoTime, type FactKind, type FactLabel } from "./types.js";
import {
  layerProjectId,
  ME_ONLY,
  visibleFactsByIds,
  type AiVisibleFact,
  type SessionLayer,
} from "./visible.js";

export { LEFT_OUT_LIMITS, LESSON_TEXT_MAX_CHARS } from "./lessons.js";

/**
 * Origins an AI client may claim. `user_typed` is the CLI's alone, and
 * `markdown_edit` is Lomet's own reading of the markdown view.
 */
export const AI_ORIGINS = ["user_stated", "ai_inferred", "tool", "web", "file", "agent"] as const;
export type AiOrigin = (typeof AI_ORIGINS)[number];

/**
 * The AI session as one call sees it (section 9). `layer`: Me alone, or Me
 * and the session's project; every read is filtered by it, and every new
 * card is written to its project, or to Me in a Me-only session.
 * `project-variable-unknown`: LOMET_PROJECT names no project. Reads see Me
 * only, and remember, correct and forget change nothing, so work meant for
 * a project never lands in Me.
 */
export type BrainSession =
  | { readonly kind: "layer"; readonly layer: SessionLayer }
  /** `name` as LOMET_PROJECT has it (a secret project outside its folder too). */
  | { readonly kind: "project-variable-unknown"; readonly name: string };

export interface BrainDeps extends WriteContext {
  /** The session, asked once per call. */
  readonly currentSession: () => BrainSession;
  /**
   * Runs after each committed change an AI client made, so the markdown
   * view follows the store. It reports its own failures.
   */
  readonly afterWrite: () => void;
}

export interface BrainRemember {
  readonly text: string;
  readonly kind: FactKind;
  readonly origin: AiOrigin;
  readonly quote: string | null;
  readonly sourceRef: string | null;
  /** `global` when left out. */
  readonly scope?: string;
}

export interface BrainCorrect {
  readonly factId: string;
  readonly text: string;
  /** The original's kind when left out. */
  readonly kind?: FactKind;
  readonly origin: AiOrigin;
  readonly quote: string | null;
  readonly sourceRef: string | null;
}

/**
 * What a client learns about a card it sent. A pending card's id is not
 * returned: the client could not use it, since every lookup of a hidden
 * card is `not-found`.
 */
export type Saved = (
  | {
      readonly status: "current";
      readonly factId: string;
      readonly label: FactLabel | null;
      /** The current card the new one replaced (a correction or an exact duplicate). */
      readonly replacedId: string | null;
    }
  | { readonly status: "pending" }
) & {
  /**
   * The layer the new card is in: Me, or the session's project. A session
   * in no known project writes to Me, so the result says so (section 9).
   */
  readonly place: "me" | "project";
};

/** A saved correction; `keptMeCard` as in remember.ts's Corrected. */
export type SavedCorrection = Saved & { readonly keptMeCard: boolean };

export interface BrainRecall {
  readonly query: string;
  readonly budgetTokens?: number;
  readonly scope?: string;
}

/** Recall without scores. */
export interface BrainRecalled {
  /** Best first. */
  readonly facts: readonly AiVisibleFact[];
  readonly budgetTokens: number;
  readonly usedTokens: number;
  /** Matching cards that did not fit; a lower bound (see Recalled). */
  readonly omitted: number;
}

export interface BrainProposeLesson {
  readonly text: string;
  readonly sourceIds: readonly string[];
  readonly leftOut: readonly string[];
  /** The MCP tool passes `rule` when the client leaves the kind out. */
  readonly kind: FactKind;
}

/** What a client learns about a proposed lesson: never an id, since it waits for the user. */
export type LessonProposed = Proposed;

export type BrainError =
  /** Missing, not AI-visible, or in another layer; they are never told apart. */
  | { readonly kind: "not-found" }
  /** LOMET_PROJECT names no project, so nothing was saved. */
  | { readonly kind: "project-variable-unknown"; readonly name: string }
  /** brain_propose_lesson from a session in no project. */
  | { readonly kind: "no-current-project" }
  /** brain_propose_lesson from a secret project. */
  | { readonly kind: "secret-project" }
  | LessonTextProblem
  /** The user discarded the same lesson before. */
  | { readonly kind: "discarded-before" }
  | { readonly kind: "empty-text" }
  | { readonly kind: "invalid-scope" }
  | { readonly kind: "invalid-query"; readonly reason: "empty" | "too-long" }
  | { readonly kind: "invalid-budget" }
  /** The store could not finish the write (busy past the timeout, a full disk). */
  | { readonly kind: "store-failed"; readonly cause: unknown };

export interface Brain {
  remember(client: string, input: BrainRemember): Result<Saved, BrainError>;
  correct(client: string, input: BrainCorrect): Result<SavedCorrection, BrainError>;
  recall(client: string, request: BrainRecall): Result<BrainRecalled, BrainError>;
  expand(client: string, factId: string): Result<AiVisibleFact, BrainError>;
  /** Pauses the card. Nothing is deleted; the user can resume it. */
  forget(client: string, factId: string): Result<{ readonly factId: string }, BrainError>;
  /** Proposes a lesson for Me from cards of the session's project; it waits for the user. */
  proposeLesson(client: string, input: BrainProposeLesson): Result<LessonProposed, BrainError>;
}

export function createBrain(deps: BrainDeps): Brain {
  const afterWrite = <T>(outcome: Result<T, BrainError>): Result<T, BrainError> => {
    if (outcome.kind === "ok") deps.afterWrite();
    return outcome;
  };
  /** The layer reads use: Me only when LOMET_PROJECT names no project. */
  const readLayer = (): SessionLayer => {
    const session = deps.currentSession();
    return session.kind === "layer" ? session.layer : ME_ONLY;
  };
  return {
    remember: (client, input) => {
      const session = deps.currentSession();
      if (session.kind !== "layer") return err(session);
      const written = remember(deps, {
        text: input.text,
        kind: input.kind,
        origin: input.origin,
        actor: actorOf(client),
        quote: input.quote,
        sourceRef: input.sourceRef,
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        projectId: layerProjectId(session.layer),
      });
      if (written.kind === "ok") return afterWrite(ok(saved(written.value, session.layer)));
      switch (written.error.kind) {
        case "empty-text":
        case "invalid-scope":
          return err({ kind: written.error.kind });
        case "store":
          return err({ kind: "store-failed", cause: written.error.error });
        case "invalid-actor":
        case "origin-not-allowed":
          throw new Error(`brain.remember: ${written.error.kind}`);
      }
    },
    correct: (client, input) => {
      const session = deps.currentSession();
      if (session.kind !== "layer") return err(session);
      const written = correct(deps, {
        factId: input.factId,
        text: input.text,
        ...(input.kind === undefined ? {} : { kind: input.kind }),
        origin: input.origin,
        actor: actorOf(client),
        quote: input.quote,
        sourceRef: input.sourceRef,
        layer: session.layer,
      });
      if (written.kind === "ok") {
        const { keptMeCard } = written.value;
        return afterWrite(ok({ ...saved(written.value, session.layer), keptMeCard }));
      }
      switch (written.error.kind) {
        case "empty-text":
        case "not-found":
          return err({ kind: written.error.kind });
        case "store":
          return err({ kind: "store-failed", cause: written.error.error });
        case "invalid-scope":
        case "invalid-actor":
        case "origin-not-allowed":
          throw new Error(`brain.correct: ${written.error.kind}`);
      }
    },
    recall: (client, request) => {
      actorOf(client);
      const recalled = recall(deps, {
        query: request.query,
        client,
        channel: "mcp",
        layer: readLayer(),
        ...(request.budgetTokens === undefined ? {} : { budgetTokens: request.budgetTokens }),
        ...(request.scope === undefined ? {} : { scope: request.scope }),
      });
      if (recalled.kind === "ok") {
        const { facts, budgetTokens, usedTokens, omitted } = recalled.value;
        return ok({ facts: facts.map(({ fact }) => fact), budgetTokens, usedTokens, omitted });
      }
      switch (recalled.error.kind) {
        case "invalid-query":
          return err({ kind: "invalid-query", reason: recalled.error.reason });
        case "invalid-budget":
          return err({ kind: "invalid-budget" });
        case "store":
          return err({ kind: "store-failed", cause: recalled.error.error });
        case "invalid-max-cards":
        case "invalid-client":
          throw new Error(`brain.recall: ${recalled.error.kind}`);
      }
    },
    expand: (client, factId) => {
      actorOf(client);
      const { database } = deps;
      const layer = readLayer();
      const read = database.writeTransaction(() => {
        const [fact] = visibleFactsByIds(database, layer, [factId]);
        if (fact !== undefined) {
          recordFactUses(
            database,
            [fact.id],
            { client, channel: "mcp", layer, tool: "expand" },
            isoTime(deps.nowMs()),
          );
        }
        return fact;
      });
      if (read.kind === "error") return err({ kind: "store-failed", cause: read.error });
      return read.value === undefined ? err({ kind: "not-found" }) : ok(read.value);
    },
    proposeLesson: (client, input) => {
      const session = deps.currentSession();
      if (session.kind !== "layer") return err(session);
      const proposed = proposeLesson(deps, {
        text: input.text,
        sourceIds: input.sourceIds,
        leftOut: input.leftOut,
        kind: input.kind,
        actor: actorOf(client),
        layer: session.layer,
      });
      if (proposed.kind === "ok") return afterWrite(ok(proposed.value));
      switch (proposed.error.kind) {
        case "no-project":
          return err({ kind: "no-current-project" });
        case "store":
          return err({ kind: "store-failed", cause: proposed.error.error });
        default:
          return err(proposed.error);
      }
    },
    forget: (client, factId) => {
      const session = deps.currentSession();
      if (session.kind !== "layer") return err(session);
      const paused = pause(deps, { factId, actor: actorOf(client), layer: session.layer });
      if (paused.kind === "ok") return afterWrite(ok({ factId: paused.value.factId }));
      switch (paused.error.kind) {
        case "not-found":
          return err({ kind: "not-found" });
        case "store":
          return err({ kind: "store-failed", cause: paused.error.error });
        default:
          // An AI pause of a card it cannot see is not-found (lifecycle.ts);
          // any other refusal is a bug in that contract.
          throw new Error(`brain.forget: ${paused.error.kind}`);
      }
    },
  };
}

/** The server checks client names at initialize, so a bad one here is a bug. */
function actorOf(client: string): `ai:${string}` {
  const actor = aiActor(client);
  if (actor === undefined) throw new Error("brain: client name is not a plain name");
  return actor;
}

function saved(remembered: Remembered, layer: SessionLayer): Saved {
  // Both write paths put the new card in the session's layer.
  const place = layerProjectId(layer) === null ? "me" : "project";
  if (remembered.status === "pending") return { status: "pending", place };
  return {
    status: "current",
    factId: remembered.factId,
    label: remembered.label,
    replacedId: remembered.supersededId,
    place,
  };
}
