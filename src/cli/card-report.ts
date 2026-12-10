// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// What a card command did, as values. The command
// runner builds these; messages.ts turns them into copy. These are shown to
// the user in the terminal only, never to the AI, so they may hold cards of
// every status. Every text that came from a card is sanitized in messages.ts.

import type { LessonTextProblem } from "../memory/lessons.js";
import type { NotUndoableOpType } from "../memory/ops.js";
import type { HiddenCards } from "../memory/reach.js";
import type { DeletePlan, Deleted, FinishOutcome } from "../memory/purge.js";
import type { CorrectionStaleReason } from "../memory/remember.js";
import type {
  Actor,
  Fact,
  FactKind,
  FactStatus,
  IsoTime,
  OpType,
  Origin,
} from "../memory/types.js";
import type { CardChangeName } from "./card-args.js";
import type { ConfirmAction, ConfirmRefusal } from "./terminal-gate.js";

/** Where a card came from: its episode, without the content. */
export interface CardSource {
  readonly origin: Origin;
  readonly actor: Actor;
  readonly quote: string | null;
  readonly sourceRef: string | null;
}

export type ChangeName = CardChangeName | "edit";

/** The commands that need a person at the keyboard to change a card in Me. */
export type MeCardCommand = "edit" | "delete" | "undo" | "pause" | "resume" | "pin" | "unpin";

/**
 * What the database log may still hold when its checkpoint is left: deleted
 * text, or, after a confirm (`checked`), only the confirmed file's HMACs.
 */
export type LogHolds = "text" | "fingerprints";

/** The layer a new card was saved in, as the copy names it. */
export type SavedPlace =
  | { readonly kind: "me" }
  | { readonly kind: "project"; readonly name: string; readonly secret: boolean };

/**
 * Another project, as a refusal names it. A secret one is named only to a
 * person at the keyboard; elsewhere its card is refused as a missing card.
 */
export interface ShownElsewhere {
  readonly name: string;
  readonly secret: boolean;
}

export type CardReport =
  | {
      readonly kind: "remembered";
      readonly factId: string;
      readonly cardKind: FactKind;
      readonly status: "current" | "pending";
      /** The card with the same text that this one replaced, or null. */
      readonly supersededId: string | null;
      readonly opId: string;
      readonly place: SavedPlace;
      /** A pipe or `--quiet`: one line of key=value pairs. */
      readonly quiet: boolean;
      /** Saved without a person at the keyboard, so marked as added by AI. */
      readonly addedByAi: boolean;
    }
  | {
      readonly kind: "changed";
      readonly change: ChangeName;
      readonly factId: string;
      readonly opId: string;
      /** Set when an approval swapped a correction in for this card. */
      readonly replacedId: string | null;
      /** The status before the change, to tell a confirm from an approval. */
      readonly statusBefore: FactStatus;
    }
  /** The card already was what the change asked for. */
  | { readonly kind: "unchanged"; readonly change: ChangeName; readonly factId: string }
  | {
      readonly kind: "list";
      readonly cards: readonly Fact[];
      /** A filter was given, so an empty list means "none match". */
      readonly filtered: boolean;
      /** Superseded, rejected and archived cards left out by default. */
      readonly hiddenCount: number;
      /** Superseded cards in reach, for the one-line summary of a pipe. */
      readonly supersededCount: number;
      /** Not a terminal: the summary line is `cards=<n> superseded=<n>`. */
      readonly piped: boolean;
      /** Cards of other projects left out (section 10); secret ones only at a keyboard. */
      readonly elsewhere: HiddenCards;
    }
  | {
      readonly kind: "show";
      readonly card: Fact;
      readonly source: CardSource;
      readonly version: number;
    }
  | {
      readonly kind: "rules";
      /** Current rules, pinned first: the AI can use these. */
      readonly approved: readonly Fact[];
      readonly pending: readonly Fact[];
    }
  | {
      readonly kind: "undone";
      readonly opId: string;
      readonly undoneOpId: string;
      readonly undoneType: OpType;
      readonly factIds: readonly string[];
    }
  | {
      readonly kind: "delete-plan";
      readonly plan: DeletePlan;
      readonly code: string;
      readonly expiresAt: IsoTime;
      readonly backupsDir: string;
    }
  | {
      readonly kind: "deleted";
      readonly deleted: Deleted;
      /** `<dataDir>/config.toml`, named when the view must be turned on to finish. */
      readonly configPath: string;
      /** OS paths of the files the user edited that still hold the text. */
      readonly editedFiles: readonly string[];
      /** OS paths of pages Lomet wrote that still hold the text (edited-files.ts, `page`). */
      readonly pageFiles: readonly string[];
      /** OS paths of the files the user edited that Lomet cannot check for the text. */
      readonly uncheckedFiles: readonly string[];
    }
  /**
   * `lomet delete --finish --confirm-checked`: the user confirmed one file,
   * and the finish steps ran (docs/memory-design.md section 8.4).
   */
  | {
      readonly kind: "checked";
      /** The confirmed file, as an OS path. */
      readonly filePath: string;
      /** The `attest` op. */
      readonly opId: string;
      readonly finish: FinishOutcome;
      readonly configPath: string;
      /** As in `deleted`: the files still left, as OS paths. */
      readonly editedFiles: readonly string[];
      readonly pageFiles: readonly string[];
      readonly uncheckedFiles: readonly string[];
      /** What a checkpoint left may still hold: deleted text, or only the file's HMACs. */
      readonly logHolds: LogHolds;
    };

/** Why a card command changed nothing (exit 1). */
export type CardRefusal =
  /** No such card, or no such op. */
  | { readonly kind: "card-not-found"; readonly id: string }
  | {
      readonly kind: "wrong-status";
      readonly change: ChangeName;
      readonly id: string;
      readonly status: FactStatus;
    }
  | { readonly kind: "empty-text" }
  | { readonly kind: "invalid-scope" }
  | {
      readonly kind: "correction-stale";
      readonly id: string;
      readonly reason: CorrectionStaleReason;
    }
  | { readonly kind: "unknown-place"; readonly id: string; readonly ref: string }
  | { readonly kind: "no-code"; readonly id: string }
  | { readonly kind: "code-mismatch"; readonly id: string }
  | { readonly kind: "code-expired"; readonly id: string }
  /**
   * The last wrong code; the pending code is gone (purge.ts).
   * `wrongTries` is purge.ts's DELETE_CODE_MAX_WRONG, carried here because
   * messages.ts must not load the purge code (delete-confirm-boundary test).
   */
  | { readonly kind: "code-locked"; readonly id: string; readonly wrongTries: number }
  | { readonly kind: "plan-changed"; readonly id: string }
  /** `lomet delete --confirm` run inside a Claude Code session (CLAUDE_CODE_CHILD_SESSION=1). */
  | { readonly kind: "confirm-in-ai-session"; readonly id: string }
  /**
   * `lomet delete --confirm` at a terminal with CLAUDECODE=1 set, as in an
   * IDE terminal; the person runs it in a terminal outside the editor.
   */
  | { readonly kind: "confirm-claudecode" }
  /**
   * `lomet delete --confirm` with stdin not a terminal, so no one can type
   * the code. `looksLikeAi` is set when CLAUDECODE=1 is set too.
   */
  | {
      readonly kind: "confirm-without-terminal";
      readonly id: string;
      readonly looksLikeAi: boolean;
    }
  /** The prompt for the delete code got an empty line or the end of input. */
  | { readonly kind: "code-not-typed"; readonly id: string }
  | { readonly kind: "op-not-found"; readonly opId: string }
  | { readonly kind: "nothing-to-undo" }
  | { readonly kind: "undo-of-undo"; readonly opId: string }
  /** A permanent delete, a file confirmed after one (`attest`), or a project op. */
  | { readonly kind: "not-undoable"; readonly opId: string; readonly type: NotUndoableOpType }
  /** The op cancelled a waiting lesson when its project was made secret. */
  | { readonly kind: "lesson-cancelled"; readonly opId: string }
  /** The undo would put a lesson in Me without a person at the keyboard. */
  | { readonly kind: "lesson-needs-keyboard"; readonly opId: string }
  /**
   * The undo would raise trust in `cardId` (memory/ops.ts) without a person
   * at the keyboard. `oneLine` for a pipe.
   */
  | {
      readonly kind: "undo-needs-keyboard";
      readonly opId: string;
      readonly cardId: string;
      readonly oneLine: boolean;
    }
  /**
   * The card changed between the confirm prompt that showed it and the
   * write; nothing was changed.
   */
  | { readonly kind: "changed-since-shown"; readonly change: ChangeName; readonly id: string }
  /** `lomet edit` of a lesson without a person at the keyboard. */
  | { readonly kind: "lesson-edit-needs-keyboard" }
  /**
   * A command that would change a card in Me, without a person at the
   * keyboard. `id` is what the command names (a card, or for undo
   * a change), `cardId` the Me card; `oneLine` for a pipe.
   */
  | {
      readonly kind: "me-card-needs-keyboard";
      readonly command: MeCardCommand;
      readonly id: string;
      readonly cardId: string;
      readonly oneLine: boolean;
    }
  /**
   * `lomet edit` of a project's rule, or into a rule, without a person at the
   * keyboard: a pinned rule is sent at every session start, so no rule's
   * text may come from a pipe unapproved. `oneLine` for a pipe.
   */
  | { readonly kind: "rule-edit-needs-keyboard"; readonly id: string; readonly oneLine: boolean }
  /**
   * `lomet edit`, without a person at the keyboard, of a project's card that
   * was not added by AI: an edit keeps the card's "added by AI" mark, so a
   * pipe's text would pass as the user's own. `oneLine` for a pipe.
   */
  | {
      readonly kind: "own-card-edit-needs-keyboard";
      readonly id: string;
      readonly oneLine: boolean;
    }
  /**
   * `lomet pin` or `unpin` of a project's card without a person at the
   * keyboard: a pinned rule is sent at every session start. `oneLine` for a pipe.
   */
  | {
      readonly kind: "pin-needs-keyboard";
      readonly command: "pin" | "unpin";
      readonly id: string;
      readonly oneLine: boolean;
    }
  /** The confirm code was not typed, or did not match (cli/terminal-gate.ts). */
  | {
      readonly kind: "confirm-refused";
      readonly refusal: ConfirmRefusal;
      readonly action: ConfirmAction;
    }
  /** `lomet approve` of a lesson with no source card left. */
  | { readonly kind: "lesson-no-source"; readonly id: string }
  /** `lomet delete --finish --confirm-checked` inside a Claude Code session. */
  | { readonly kind: "checked-in-ai-session" }
  /** The same with stdin not a terminal; `looksLikeAi` when CLAUDECODE=1 is set too. */
  | { readonly kind: "checked-without-terminal"; readonly looksLikeAi: boolean }
  /** No delete waits on this path; `path` is as typed. */
  | { readonly kind: "checked-not-waiting"; readonly path: string }
  /** Lomet's own check still finds the text in the file (an OS path). */
  | { readonly kind: "checked-still-has-text"; readonly path: string }
  /** Lomet's own check finds the file clean or gone, so doctor drops it. */
  | { readonly kind: "checked-now-clean"; readonly path: string }
  /** The path names more than one waiting file once hidden characters are escaped. */
  | { readonly kind: "checked-ambiguous"; readonly path: string }
  /** Another delete changed the file's entry while the prompt waited. */
  | { readonly kind: "checked-record-changed" }
  /** The prompt for the file's name got an empty line or the end of input. */
  | { readonly kind: "checked-name-not-typed" }
  /**
   * `lomet remember` with LOMET_PROJECT set to a name that is no project
   * (`name` as set), or a secret project outside its folder (`secret`, only
   * said at a terminal). Nothing is saved, so a card meant for a project
   * never lands in Me.
   */
  | { readonly kind: "project-variable-unknown"; readonly name: string; readonly secret: boolean }
  /** `lomet approve` or `lomet ask yes` without a person at the keyboard. */
  | {
      readonly kind: "approve-needs-keyboard";
      readonly id: string;
      readonly command: "approve" | "ask";
      /** The card is a lesson waiting for Me: point to `lomet review`. */
      readonly lesson: boolean;
      /** terminal-gate.ts's inEditorTerminal. */
      readonly editorTerminal: boolean;
    }
  /** `lomet list --all` or `lomet privacy --all` without a person at the keyboard. */
  | { readonly kind: "all-needs-keyboard"; readonly command: "list" | "privacy" }
  /** `lomet show` or `lomet delete` of a card of another project (section 10). */
  | {
      readonly kind: "card-elsewhere";
      readonly id: string;
      readonly command: "show" | "delete";
      readonly project: ShownElsewhere;
    }
  /** A lesson approved with `lomet approve` has a private word, a secret or a path. */
  | { readonly kind: "lesson-text"; readonly problem: LessonTextProblem }
  /** The typed name is not the file's name, `name`. */
  | { readonly kind: "checked-name-mismatch"; readonly name: string }
  | { readonly kind: "already-undone"; readonly opId: string; readonly undoneBy: string }
  | { readonly kind: "content-deleted"; readonly opId: string }
  | { readonly kind: "card-changed"; readonly opId: string; readonly factId: string }
  | { readonly kind: "undo-swap-first"; readonly opId: string; readonly swapOpId: string };

/** Why a write committed but the markdown view was not brought up to date. */
export interface ViewProblem {
  readonly failures: number;
  readonly storeErrors: number;
}
