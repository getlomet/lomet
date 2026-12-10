// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Problems that stop the tool before or instead of a report (exit 2,
// docs/architecture.md section 11, D6), and the answers `lomet ask` refuses (exit 1,
// marked below). Values only; messages.ts turns them into copy.

import type { MemoryConfigProblem } from "../config/memory-config.js";
import type { ConfigError } from "../config/schema.js";
import type { SettingsProblem } from "../install/claude-code.js";
import type { PrintOnlyTarget } from "../install/client-config.js";
import type { CorrectionStaleReason } from "../memory/remember.js";
import type { TransactionError } from "../store/db.js";
import type { CardCommandName } from "./card-args.js";

export type CommandName =
  | "lomet"
  | "check"
  | "init"
  | "install"
  | "uninstall"
  | "ask"
  | "mcp"
  | "morning"
  | "usage"
  | "view"
  | "where"
  | "changes"
  | "doctor"
  | "project"
  | "now"
  | "review"
  | "privacy"
  | CardCommandName;

/** Why the memory store could not be opened. Never SQLite text. */
export type StoreOpenReason =
  | "sqlite-unavailable"
  | "fts5-unavailable"
  | "data-dir-failed"
  | "open-failed"
  | "wal-unavailable"
  | "newer-schema"
  | "migration-failed";

/** Why the memory store could not be opened or used. */
export type StoreProblem =
  /** The data dir or brain.db could not be created or opened. */
  | "data-dir"
  /** The file is not a database Lomet can open. */
  | "open-failed"
  /** The file system refused WAL mode. */
  | "wal-unavailable"
  /** A newer Lomet wrote this database. */
  | "newer-schema"
  /** Another process held the database past the busy timeout. */
  | "busy"
  /** Any other SQLite error. */
  | "failed";

/** Why a file Lomet needed could not be read. */
export type FileReadReason = "unreadable" | "not-a-file" | "too-large" | "not-utf8";

export type ToolError =
  | { readonly code: "unknown-command"; readonly name: string }
  | { readonly code: "unknown-flag"; readonly command: CommandName; readonly flag: string }
  | {
      readonly code: "invalid-value";
      readonly command: CommandName;
      readonly flag: string;
      readonly value: string;
    }
  | { readonly code: "missing-value"; readonly command: CommandName; readonly flag: string }
  | { readonly code: "unexpected-argument"; readonly command: CommandName; readonly arg: string }
  /** `path` is as the user typed it. */
  | { readonly code: "path-missing"; readonly path: string }
  | { readonly code: "path-outside-root"; readonly path: string }
  | { readonly code: "path-unreadable"; readonly path: string }
  | { readonly code: "path-too-large"; readonly path: string }
  | { readonly code: "root-unreadable"; readonly path: string }
  | { readonly code: "config"; readonly path: string; readonly errors: readonly ConfigError[] }
  | { readonly code: "config-exists" }
  | { readonly code: "config-write-failed"; readonly path: string }
  /** `lomet install` or `lomet uninstall` without a target. */
  | { readonly code: "missing-target"; readonly command: CommandName }
  | { readonly code: "unknown-target"; readonly command: CommandName; readonly target: string }
  /** `--yes` or `--no-markdown-view` on a target that only prints (codex, antigravity). */
  | {
      readonly code: "print-only-flag";
      readonly command: "install" | "uninstall";
      readonly target: string;
      readonly flag: string;
    }
  /**
   * `target`: the `lomet install` or `uninstall` target that needed the
   * home folder, whose advice names that client's own variable. Unset for
   * the memory commands.
   */
  | { readonly code: "no-home-dir"; readonly target?: "claude-code" | PrintOnlyTarget }
  /** LOMET_HOME or CLAUDE_CONFIG_DIR set to a relative path. */
  | { readonly code: "relative-env-path"; readonly variable: string; readonly value: string }
  /** The node or cli.js path cannot be written as a shell word. */
  | { readonly code: "unquotable-path"; readonly path: string }
  | {
      readonly code: "host-settings-invalid";
      readonly path: string;
      readonly problem: SettingsProblem;
    }
  | {
      readonly code: "memory-config";
      readonly path: string;
      readonly problems: readonly MemoryConfigProblem[];
    }
  | { readonly code: "file-read-failed"; readonly path: string; readonly reason: FileReadReason }
  /** `not-durable`: the file was replaced, but the save was not confirmed. */
  | {
      readonly code: "file-write-failed";
      readonly path: string;
      readonly reason: "failed" | "not-durable";
    }
  /** No backup could be made, so settings.json was left alone. */
  | { readonly code: "backup-failed"; readonly path: string }
  /** `lomet ask yes` or `lomet ask no` without a card id. */
  | { readonly code: "missing-card-id"; readonly command: CommandName }
  /** `path` is the data dir. */
  | { readonly code: "store-open-failed"; readonly path: string; readonly reason: StoreOpenReason }
  /** A read or write of the store failed after it opened (busy, a constraint). */
  | { readonly code: "store-failed"; readonly cause: TransactionError }
  /** The system time zone is not one Intl knows, so there is no local day. */
  | { readonly code: "invalid-time-zone"; readonly timeZone: string }
  /** Exit 1: no open card in the ask-back box has this id. */
  | { readonly code: "not-in-box"; readonly id: string }
  /** Exit 1: `lomet ask yes` without a person at the keyboard (section 10). */
  | {
      readonly code: "approve-needs-keyboard";
      readonly id: string;
      /** terminal-gate.ts's inEditorTerminal. */
      readonly editorTerminal: boolean;
    }
  /** Exit 1: the card in the box was edited between the read and the yes. */
  | { readonly code: "card-changed"; readonly id: string }
  /** Exit 1: the card a correction replaces changed after it was made. */
  | {
      readonly code: "correction-stale";
      readonly id: string;
      readonly reason: CorrectionStaleReason;
    }
  /** Exit 1: the card a markdown change rewrites changed after it was read. */
  | {
      readonly code: "change-stale";
      readonly id: string;
      readonly reason: CorrectionStaleReason;
    }
  /** A card command without the card id, the text or the change it needs. */
  | {
      readonly code: "missing-argument";
      readonly command: CommandName;
      /** `checked-path`: `--finish` and `--confirm-checked <path>` go together. */
      readonly argument: "card-id" | "text" | "change" | "checked-path";
    }
  /** Two flags that cannot be used together. */
  | {
      readonly code: "conflicting-flags";
      readonly command: CommandName;
      readonly flags: readonly [string, string];
    }
  /**
   * `lomet delete --confirm` given a code in argv. The code is typed at a
   * prompt in a terminal instead (memory-design section 8.6).
   */
  | { readonly code: "confirm-code-in-args" }
  /** This Node has no node:sqlite (older than the engines floor). */
  | { readonly code: "sqlite-unavailable" }
  /** This node:sqlite has no FTS5 with trigrams (Node 22.13 to 22.15). */
  | { readonly code: "fts5-unavailable" }
  /** A card command could not open or use brain.db in `path` (the data dir). */
  | { readonly code: "store-unavailable"; readonly path: string; readonly problem: StoreProblem }
  /** `lomet mcp` could not open, migrate or tidy brain.db in `path` (the data dir). */
  | {
      readonly code: "memory-open-failed";
      readonly path: string;
      readonly reason: "newer-schema" | "wal-unavailable" | "failed";
    }
  | { readonly code: "internal" };
