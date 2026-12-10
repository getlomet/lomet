// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Arguments of the card commands: remember, list,
// show, edit, pause, resume, pin, unpin, approve, reject, delete, undo and
// rules. args.ts scans the flags; this module turns the scan into a typed
// command or a ToolError.

import { FACT_KINDS, FACT_STATUSES, type FactKind, type FactStatus } from "../memory/types.js";
import type { OptionSpec, Scanned } from "./args.js";
import type { ToolError } from "./tool-error.js";

export const CARD_COMMAND_NAMES = [
  "remember",
  "list",
  "show",
  "edit",
  "pause",
  "resume",
  "pin",
  "unpin",
  "approve",
  "reject",
  "delete",
  "undo",
  "rules",
] as const;
export type CardCommandName = (typeof CARD_COMMAND_NAMES)[number];

/** Commands that take one card id and change that card's state. */
export type CardChangeName = "pause" | "resume" | "pin" | "unpin" | "approve" | "reject";

/** `--status all` lists every status; without `--status`, hidden history is left out. */
export type StatusFilter = FactStatus | "all" | undefined;

export interface ListFilter {
  readonly status: StatusFilter;
  readonly kind: FactKind | undefined;
  readonly scope: string | undefined;
  /** `--added-by-ai`: only cards an AI saved, or that came from a pipe or script. */
  readonly addedByAi: boolean;
}

export type DeleteMode =
  /** Show the plan and issue a code; `also` names optional places without a terminal. */
  | { readonly kind: "plan"; readonly also: readonly string[] }
  /**
   * Delete with the code from the plan step. The code is typed at a prompt
   * in a terminal, never passed on the command line (memory-design section
   * 8.6), so an AI tool that ran the plan step cannot confirm.
   */
  | { readonly kind: "confirm" };

export type CardCommand =
  | {
      readonly name: "remember";
      readonly text: string;
      readonly kind: FactKind;
      readonly scope: string | undefined;
      /** `--quiet`: one line of key=value pairs, as in a pipe. */
      readonly quiet: boolean;
    }
  /** `all`: every project's cards, not only Me and the current project's (section 10). */
  | { readonly name: "list"; readonly filter: ListFilter; readonly all: boolean }
  | { readonly name: "show"; readonly id: string }
  | {
      readonly name: "edit";
      readonly id: string;
      readonly text: string | undefined;
      readonly kind: FactKind | undefined;
    }
  | { readonly name: CardChangeName; readonly id: string }
  | { readonly name: "delete"; readonly id: string; readonly mode: DeleteMode }
  /**
   * `lomet delete --finish --confirm-checked <path>`: the user confirms that
   * a file a delete waits on no longer holds the text (docs/memory-design.md
   * section 8.4). `path` is as typed: the data-dir path, or the path doctor shows. The
   * confirmation, the file's name, is typed at a prompt, never passed here.
   */
  | { readonly name: "confirm-checked"; readonly path: string }
  /** Without an op id, the newest change the user made that can still be undone. */
  | { readonly name: "undo"; readonly opId: string | undefined }
  | { readonly name: "rules" };

const COMMON: OptionSpec = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
};

export const CARD_OPTION_SPECS: Readonly<Record<CardCommandName, OptionSpec>> = {
  remember: {
    ...COMMON,
    kind: { type: "string" },
    scope: { type: "string" },
    quiet: { type: "boolean" },
  },
  list: {
    ...COMMON,
    status: { type: "string" },
    kind: { type: "string" },
    scope: { type: "string" },
    all: { type: "boolean" },
    "added-by-ai": { type: "boolean" },
  },
  show: COMMON,
  edit: { ...COMMON, kind: { type: "string" } },
  pause: COMMON,
  resume: COMMON,
  pin: COMMON,
  unpin: COMMON,
  approve: COMMON,
  reject: COMMON,
  delete: {
    ...COMMON,
    also: { type: "string" },
    confirm: { type: "boolean" },
    finish: { type: "boolean" },
    "confirm-checked": { type: "string" },
  },
  undo: COMMON,
  rules: COMMON,
};

function oneOf<Value extends string>(allowed: readonly Value[], text: string): Value | undefined {
  return allowed.find((candidate) => candidate === text);
}

/**
 * A card id as the store keeps it. Ids are ULIDs; Crockford base32 reads the
 * same in either case, and a typed id may carry stray spaces.
 */
export function normalizeId(text: string): string {
  return text.trim().toUpperCase();
}

function kindFlag(command: CardCommandName, scanned: Scanned): FactKind | undefined | ToolError {
  const text = scanned.strings.get("kind");
  if (text === undefined) return undefined;
  return oneOf(FACT_KINDS, text) ?? { code: "invalid-value", command, flag: "--kind", value: text };
}

function isError(value: unknown): value is ToolError {
  return typeof value === "object" && value !== null && "code" in value;
}

/** The card id and the words after it. */
function idAndRest(
  command: CardCommandName,
  scanned: Scanned,
): { readonly id: string; readonly rest: readonly string[] } | ToolError {
  const [first, ...rest] = scanned.positionals;
  if (first === undefined || first.trim() === "") {
    return { code: "missing-argument", command, argument: "card-id" };
  }
  return { id: normalizeId(first), rest };
}

function onlyId(command: CardCommandName, scanned: Scanned): string | ToolError {
  const parsed = idAndRest(command, scanned);
  if (isError(parsed)) return parsed;
  const [extra] = parsed.rest;
  if (extra !== undefined) return { code: "unexpected-argument", command, arg: extra };
  return parsed.id;
}

function noPositionals(command: CardCommandName, scanned: Scanned): ToolError | undefined {
  const [extra] = scanned.positionals;
  return extra === undefined ? undefined : { code: "unexpected-argument", command, arg: extra };
}

/**
 * `lomet delete --finish --confirm-checked <path>`. It takes no card id and
 * no other word: the file's name is typed at the prompt, so a word here is
 * refused. Checked before --confirm's own rules, so a code typed after
 * `--confirm` is never echoed back.
 */
function confirmCheckedCommand(scanned: Scanned): CardCommand | ToolError {
  const command = "delete";
  const finish = scanned.booleans.has("finish");
  const flag = finish ? "--finish" : "--confirm-checked";
  if (scanned.booleans.has("confirm")) {
    return { code: "conflicting-flags", command, flags: [flag, "--confirm"] };
  }
  if (scanned.stringLists.has("also")) {
    return { code: "conflicting-flags", command, flags: [flag, "--also"] };
  }
  const checkedPath = scanned.strings.get("confirm-checked");
  if (!finish || checkedPath === undefined) {
    return { code: "missing-argument", command, argument: "checked-path" };
  }
  if (checkedPath.trim() === "")
    return { code: "missing-value", command, flag: "--confirm-checked" };
  const [extra] = scanned.positionals;
  if (extra !== undefined) return { code: "unexpected-argument", command, arg: extra };
  return { name: "confirm-checked", path: checkedPath };
}

/** Words typed after the command, joined by single spaces, as one text. */
function joinedText(words: readonly string[]): string {
  return words.join(" ").trim();
}

export function cardCommand(command: CardCommandName, scanned: Scanned): CardCommand | ToolError {
  switch (command) {
    case "remember": {
      const kind = kindFlag(command, scanned);
      if (isError(kind)) return kind;
      const text = joinedText(scanned.positionals);
      if (text === "") return { code: "missing-argument", command, argument: "text" };
      return {
        name: command,
        text,
        kind: kind ?? "fact",
        scope: scanned.strings.get("scope"),
        quiet: scanned.booleans.has("quiet"),
      };
    }
    case "list": {
      const extra = noPositionals(command, scanned);
      if (extra !== undefined) return extra;
      const kind = kindFlag(command, scanned);
      if (isError(kind)) return kind;
      const statusText = scanned.strings.get("status");
      let status: StatusFilter;
      if (statusText !== undefined) {
        status = statusText === "all" ? "all" : oneOf(FACT_STATUSES, statusText);
        if (status === undefined) {
          return { code: "invalid-value", command, flag: "--status", value: statusText };
        }
      }
      return {
        name: command,
        filter: {
          status,
          kind,
          scope: scanned.strings.get("scope"),
          addedByAi: scanned.booleans.has("added-by-ai"),
        },
        all: scanned.booleans.has("all"),
      };
    }
    case "edit": {
      const parsed = idAndRest(command, scanned);
      if (isError(parsed)) return parsed;
      const kind = kindFlag(command, scanned);
      if (isError(kind)) return kind;
      const text = joinedText(parsed.rest);
      if (text === "" && kind === undefined) {
        return { code: "missing-argument", command, argument: "change" };
      }
      return { name: command, id: parsed.id, text: text === "" ? undefined : text, kind };
    }
    case "show": {
      const id = onlyId(command, scanned);
      return isError(id) ? id : { name: command, id };
    }
    case "pause":
    case "resume":
    case "pin":
    case "unpin":
    case "approve":
    case "reject": {
      const id = onlyId(command, scanned);
      return isError(id) ? id : { name: command, id };
    }
    case "delete": {
      if (scanned.booleans.has("finish") || scanned.strings.has("confirm-checked")) {
        return confirmCheckedCommand(scanned);
      }
      const confirm = scanned.booleans.has("confirm");
      // With --confirm, a word besides the id is a code typed on the command
      // line. Refused first, and never echoed back.
      if (confirm && scanned.positionals.length > 1) return { code: "confirm-code-in-args" };
      const id = onlyId(command, scanned);
      if (isError(id)) return id;
      const also = scanned.stringLists.get("also") ?? [];
      if (confirm && also.length > 0) {
        return { code: "conflicting-flags", command, flags: ["--confirm", "--also"] };
      }
      return { name: command, id, mode: confirm ? { kind: "confirm" } : { kind: "plan", also } };
    }
    case "undo": {
      const [first, extra] = scanned.positionals;
      if (extra !== undefined) return { code: "unexpected-argument", command, arg: extra };
      return {
        name: command,
        opId: first === undefined || first.trim() === "" ? undefined : normalizeId(first),
      };
    }
    case "rules": {
      const extra = noPositionals(command, scanned);
      return extra ?? { name: command };
    }
  }
}
