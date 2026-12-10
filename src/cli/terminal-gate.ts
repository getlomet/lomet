// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Commands that only a person at the keyboard may run (docs/memory-design.md
// section 10): approving a card or a lesson (`lomet approve`, `lomet ask
// yes`, `lomet review`), making a project or changing whether it is secret,
// and showing every layer (`--all`). An AI with a shell could otherwise
// approve its own lesson, or read a secret project's cards.
//
// The check is that stdin and stdout are terminals and the run is not inside
// a Claude Code session. CLAUDECODE=1 refuses on its own: an approval must
// not come from an AI's shell, and a person in an IDE terminal can run the
// command in another terminal.
//
// The commands that raise trust or show other projects' card text also ask
// for a typed code (confirmWithTypedCode): an approval, a pin or unpin, an
// edit of a rule or a lesson, an undo that raises trust (ops.ts), making a
// project not secret, `lomet list --all`, the delete plan or an undo
// prompt of another project's card, and a permanent delete after its
// delete code matched (section 8.6). The code is random, shown on the
// controlling terminal and read back from it, so a command started blind in
// a pseudo terminal, with answers typed ahead, cannot pass. A prompt that
// confirms a card change
// shows the card above the code, and the change is refused when the card
// changed after it was shown.
//
// This is not a sandbox. A program with the user's rights can open a pseudo
// terminal, read the code and type it (test/e2e/pty_run.py can), so the gate
// raises the bar and makes such a run visible. Every confirmed change is an
// op by the user marked as confirmed with a typed code, which `lomet undo`
// reverses.

import { err, ok, type Result } from "../core/result.js";
import { newTypedCode, normalizedTypedCode } from "../core/typed-code.js";
import type { ConfirmedBy, FactKind, FactStatus } from "../memory/types.js";
import { confirmCodePrompt } from "../messages.js";
import type { Environment } from "../output/env.js";

/** The terminal question function, when a person is at the keyboard; otherwise undefined. */
export function personAtKeyboard(
  environment: Environment,
): ((prompt: string) => string | undefined) | undefined {
  const { env, isTTY, isStdinTTY, ask } = environment;
  if (env.CLAUDE_CODE_CHILD_SESSION === "1" || env.CLAUDECODE === "1") return undefined;
  if (!isTTY || isStdinTTY !== true) return undefined;
  return ask;
}

/**
 * Whether CLAUDECODE=1 alone keeps a terminal from counting as a person at
 * the keyboard, as in an IDE terminal. The same command there refuses
 * again, so the refusal says to use a terminal outside the editor.
 */
export function inEditorTerminal(environment: Environment): boolean {
  const { env, isTTY, isStdinTTY } = environment;
  return (
    env.CLAUDECODE === "1" && env.CLAUDE_CODE_CHILD_SESSION !== "1" && isTTY && isStdinTTY === true
  );
}

/** Symbols in a confirm code: short to type, and a blind guess passes once in 24 million. */
export const CONFIRM_CODE_LENGTH = 5;

/**
 * A card as the code prompt shows it, above the code: what the person
 * confirms. `moment` says whether it is the card now, or as it will be after
 * the change (an edit, an undo). The command then refuses when the card
 * changed between the prompt and the write (its version).
 */
export interface CardPreview {
  readonly id: string;
  readonly moment: "now" | "after";
  readonly kind: FactKind;
  readonly status: FactStatus;
  readonly pinned: boolean;
  readonly text: string;
}

/** What a typed code confirms; the prompt and the refusal name it. */
export type ConfirmAction =
  | {
      readonly kind: "approve" | "pin" | "unpin" | "edit" | "ask-yes";
      readonly id: string;
      readonly card: CardPreview;
    }
  /** `a` in `lomet review`, asked once per run. */
  | { readonly kind: "review" }
  /**
   * An undo that raises trust (ops.ts): it makes a card current, changes the
   * text or kind of an approved card that is current or paused, pins or
   * unpins one, or reaches back past a later approval. `cards`: each card
   * as the undo leaves it.
   */
  | { readonly kind: "undo"; readonly opId: string; readonly cards: readonly CardPreview[] }
  | { readonly kind: "not-secret"; readonly name: string }
  | { readonly kind: "list-all" }
  /** A permanent delete, after its delete code matched (memory-design section 8.6). */
  | { readonly kind: "delete"; readonly id: string }
  /** The delete plan, or the undo code prompt, of another project's card: both show its text. */
  | { readonly kind: "show-elsewhere"; readonly id: string };

/** Why a typed code did not confirm. Each one changes and shows nothing. */
export type ConfirmRefusal =
  /** Not a person at the keyboard (personAtKeyboard). */
  | "no-keyboard"
  /** The controlling terminal could not be opened, or the input ended. */
  | "not-typed"
  | "wrong-code";

/** The mark a confirmed change carries in the op log. */
export type { ConfirmedBy };

/**
 * Shows a new random code on the controlling terminal and reads one line
 * typed back there. One prompt and no second try: a wrong code refuses.
 * The code never comes from argv, a flag, the environment or a piped stdin
 * (`readControllingTerminal` is set only when stdin and stdout are terminals,
 * and reads /dev/tty on POSIX).
 */
export function confirmWithTypedCode(
  environment: Environment,
  randomBytes: (length: number) => Uint8Array,
  action: ConfirmAction,
): Result<ConfirmedBy, ConfirmRefusal> {
  const read = environment.readControllingTerminal;
  if (personAtKeyboard(environment) === undefined || read === undefined) {
    return err("no-keyboard");
  }
  const code = newTypedCode(randomBytes, CONFIRM_CODE_LENGTH);
  let typed = read(confirmCodePrompt(action, code));
  // The delete code is often pasted with its newline and then Enter is
  // pressed, which leaves one empty line ahead of this prompt. That line is
  // skipped once, with no new prompt, so it does not cancel the delete.
  if (action.kind === "delete" && typed?.trim() === "") typed = read("");
  if (typed === undefined || typed.trim() === "") return err("not-typed");
  return normalizedTypedCode(typed) === code ? ok("typed-code") : err("wrong-code");
}
