// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Claude Code UserPromptSubmit hook (docs/memory-design.md A8 ★,
// docs/claude-code-hooks.md). It keeps each prompt in recent_prompts for 24
// hours, so `brain_remember` can check that a quote is the user's own words,
// and prunes older prompts. Prompts stay local: this hook prints nothing on
// success, because Claude Code adds a UserPromptSubmit hook's plain stdout
// to the AI's context.
//
// It always exits 0 and never blocks the prompt. On failure the user sees a
// systemMessage and hook-errors.log gets one line with a code, never the
// prompt.

import type { Result } from "../core/result.js";
import { hookPromptFailedMessage } from "../messages.js";
import { parseUserPromptInput, type HookStdin } from "./input.js";
import {
  hookStdout,
  type HookDeps,
  type HookErrorCode,
  type HookOutput,
  type OpenedStore,
} from "./output.js";

export interface UserPromptStore extends OpenedStore {
  recordPrompt(prompt: {
    readonly sessionId: string;
    readonly text: string;
    /** The working folder from the input; it picks the prompt's project. */
    readonly cwd: string | undefined;
  }): Result<void, HookErrorCode>;
}

/** Runs the hook on the stdin Claude Code wrote. */
export function runUserPrompt(stdin: HookStdin, deps: HookDeps<UserPromptStore>): HookOutput {
  const input = parseUserPromptInput(stdin);
  if (input.kind === "error") return failed(deps, input.error);
  const opened = deps.openStore();
  if (opened.kind === "error") return failed(deps, opened.error);
  const store = opened.value;
  let recorded: Result<void, HookErrorCode>;
  try {
    recorded = store.recordPrompt({
      sessionId: input.value.sessionId,
      text: input.value.prompt,
      cwd: input.value.cwd,
    });
  } finally {
    store.close();
  }
  if (recorded.kind === "error") return failed(deps, recorded.error);
  return { stdout: "" };
}

function failed(deps: HookDeps<UserPromptStore>, code: HookErrorCode): HookOutput {
  const logged = deps.logFailure({ hook: "user-prompt", source: null, code });
  return failureOutput(code, logged);
}

/** The output when the prompt could not be kept. */
export function failureOutput(code: HookErrorCode, logged: boolean): HookOutput {
  return hookStdout("UserPromptSubmit", { systemMessage: hookPromptFailedMessage(code, logged) });
}
