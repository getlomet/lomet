// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Claude Code SessionStart hook (docs/memory-design.md A11,
// docs/claude-code-hooks.md). After a compaction (source `compact`), and at
// startup, resume and clear, it sends the user's approved pinned rules
// verbatim as additionalContext, capped at 8,000 characters with a line that
// says how many rules were left out.
//
// It always exits 0 and never blocks the session. Every run with a known
// source writes a hook_runs row; when that is not possible, it writes one
// line to hook-errors.log. On failure the user sees a systemMessage, and the
// AI is told that the rules could not be loaded and to tell the user.

import type { Result } from "../core/result.js";
import { stripControlCharacters, stripInvisibleCharacters } from "../core/sanitize.js";
import type { HookSource } from "../memory/types.js";
import type { AiVisibleFact } from "../memory/visible.js";
import {
  hookRulesFailedContext,
  hookRulesFailedMessage,
  hookRulesHeader,
  hookRulesLeftOutLine,
} from "../messages.js";
import { parseSessionStartInput, type HookStdin } from "./input.js";
import {
  hookStdout,
  type HookDeps,
  type HookErrorCode,
  type HookOutput,
  type OpenedStore,
} from "./output.js";

/** Below the cap Claude Code puts on hook context (docs/claude-code-hooks.md). */
export const RULES_MAX_CHARS = 8000;

export interface SessionStartStore extends OpenedStore {
  /**
   * Reads the approved pinned rules of the session's layer (Me, and the
   * project `cwd` is in, when it is in one), renders them and records the ok
   * run, in one transaction. On error nothing was recorded, and nothing may
   * be sent.
   */
  sendRules(
    session: { readonly source: HookSource; readonly cwd: string | undefined },
    render: (rules: readonly AiVisibleFact[]) => RenderedRules,
  ): Result<RenderedRules, HookErrorCode>;
  /** Records an error run with its code. */
  recordFailure(source: HookSource, code: HookErrorCode): Result<void, HookErrorCode>;
}

export interface RenderedRules {
  /** Undefined when there is no rule to send. */
  readonly context: string | undefined;
  /** The rules sent, in order. */
  readonly sentIds: readonly string[];
  readonly leftOut: number;
}

/**
 * The rules as additionalContext: a header, then one `- ` item per rule.
 * A rule's text is kept as stored, except for control characters, ANSI
 * escapes and invisible characters; its later lines are indented under the item. Rules go in oldest
 * first. A rule that does not fit is left out and counted, and later
 * shorter rules may still go in. Only approved pinned rules are sent, even
 * when the caller passes other visible cards.
 */
export function renderPinnedRules(
  visible: readonly AiVisibleFact[],
  maxChars: number = RULES_MAX_CHARS,
): RenderedRules {
  const rules = visible.filter(
    (fact) => fact.kind === "rule" && fact.pinned && fact.label === null,
  );
  if (rules.length === 0) return { context: undefined, sentIds: [], leftOut: 0 };
  const header = hookRulesHeader();
  const items = rules.map((rule) => ({ id: rule.id, item: ruleItem(rule.text) }));
  const fullLength = items.reduce((length, { item }) => length + 1 + item.length, header.length);
  if (fullLength <= maxChars) {
    return {
      context: [header, ...items.map(({ item }) => item)].join("\n"),
      sentIds: items.map(({ id }) => id),
      leftOut: 0,
    };
  }
  // The count can only be smaller than rules.length, so this line is never
  // longer than the one that ends up being written.
  const reserve = 1 + hookRulesLeftOutLine(rules.length).length;
  const lines = [header];
  const sentIds: string[] = [];
  let length = header.length;
  for (const { id, item } of items) {
    if (length + 1 + item.length + reserve > maxChars) continue;
    lines.push(item);
    sentIds.push(id);
    length += 1 + item.length;
  }
  const leftOut = rules.length - sentIds.length;
  lines.push(hookRulesLeftOutLine(leftOut));
  return { context: lines.join("\n"), sentIds, leftOut };
}

// Invisible characters (format characters, variation selectors and other
// default-ignorable code points) are dropped on the write path (cardText) and again here,
// for a rule stored before that, so no hidden text rides along verbatim.
function ruleItem(text: string): string {
  const [first = "", ...rest] = text
    .split("\n")
    .map((line) => stripInvisibleCharacters(stripControlCharacters(line)));
  return [`- ${first}`, ...rest.map((line) => (line === "" ? "" : `  ${line}`))].join("\n");
}

/** Runs the hook on the stdin Claude Code wrote. */
export function runSessionStart(stdin: HookStdin, deps: HookDeps<SessionStartStore>): HookOutput {
  const input = parseSessionStartInput(stdin);
  // Without a source no hook_runs row can be written (its CHECK needs one).
  if (input.kind === "error") return failed(deps, null, input.error);
  const { source, cwd } = input.value;
  const opened = deps.openStore();
  if (opened.kind === "error") return failed(deps, source, opened.error);
  const store = opened.value;
  try {
    return sendRules(store, source, cwd, deps);
  } finally {
    store.close();
  }
}

function sendRules(
  store: SessionStartStore,
  source: HookSource,
  cwd: string | undefined,
  deps: HookDeps<SessionStartStore>,
): HookOutput {
  // Read, render and record are one transaction, so a rule paused or purged
  // by another process meanwhile is never sent: on error nothing goes out.
  const sent = store.sendRules({ source, cwd }, (rules) => renderPinnedRules(rules));
  if (sent.kind === "ok") {
    const { context } = sent.value;
    return hookStdout("SessionStart", context === undefined ? {} : { additionalContext: context });
  }
  const recorded = store.recordFailure(source, sent.error);
  if (recorded.kind === "ok") return failureOutput(sent.error, true);
  return failed(deps, source, sent.error);
}

function failed(
  deps: HookDeps<SessionStartStore>,
  source: HookSource | null,
  code: HookErrorCode,
): HookOutput {
  const logged = deps.logFailure({ hook: "session-start", source, code });
  return failureOutput(code, logged);
}

/** The output when the rules could not be loaded. */
export function failureOutput(code: HookErrorCode, logged: boolean): HookOutput {
  return hookStdout("SessionStart", {
    systemMessage: hookRulesFailedMessage(code, logged),
    additionalContext: hookRulesFailedContext(),
  });
}
