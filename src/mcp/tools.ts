// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The MCP tools (docs/memory-design.md A6): the five card tools and
// brain_propose_lesson (section 10). Their input schemas, a strict check of
// the arguments, and the call into the memory (src/memory/brain.ts). Unknown arguments are refused (section 5). Every
// problem becomes a tool result with isError set and fixed copy, never an
// exception and never SQLite text, so the AI can correct its call and the
// server keeps serving.

import { codePointsOver } from "../core/code-points.js";
import { err, ok, type Result } from "../core/result.js";
import { stripControlCharacters } from "../core/sanitize.js";
import {
  MCP_ARGUMENT_DESCRIPTIONS,
  MCP_RESULT_TEXT,
  MCP_TOOL_DESCRIPTIONS,
  mcpToolProblemText,
} from "../messages.js";
import {
  AI_ORIGINS,
  LEFT_OUT_LIMITS,
  LESSON_TEXT_MAX_CHARS,
  type AiOrigin,
  type Brain,
  type BrainError,
} from "../memory/brain.js";
import type { SensitiveKind } from "../memory/redact.js";
import { RECALL_PARAMS } from "../memory/recall.js";
import { SCOPE_MAX_CHARS } from "../memory/remember.js";
import { FACT_KINDS, type FactKind } from "../memory/types.js";
import { field, isJsonObject, type JsonObject } from "./jsonrpc.js";
import { renderCard, renderRecall } from "./render.js";

export const MCP_TOOL_NAMES = [
  "brain_remember",
  "brain_recall",
  "brain_expand",
  "brain_correct",
  "brain_forget",
  "brain_propose_lesson",
] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

/** Longest card text, quote and source reference an AI client may send, in code points. */
export const MCP_ARGUMENT_LIMITS = {
  text: 8000,
  quote: 8000,
  sourceRef: 2000,
  scope: SCOPE_MAX_CHARS,
  query: RECALL_PARAMS.maxQueryChars,
  /** Longest unknown argument name echoed back in an error. */
  echoedName: 64,
  /** Card ids a lesson may name. */
  sourceIds: 50,
  /** The longest card id taken (`id`, each of `source_ids`); a real one has 26 characters. */
  cardId: 64,
  /** Items of left_out, and the longest one (lessons.ts keeps the same). */
  leftOut: LEFT_OUT_LIMITS.items,
  leftOutItem: LEFT_OUT_LIMITS.chars,
  /** A lesson fits one screen of `lomet review` (lessons.ts keeps the same). */
  lessonText: LESSON_TEXT_MAX_CHARS,
} as const;

export type McpExpected = "string" | "whole-number" | "kind" | "origin" | "string-list";

export type McpToolProblem =
  | { readonly code: "not-found" }
  | { readonly code: "project-variable-unknown"; readonly name: string }
  | { readonly code: "no-current-project" }
  | { readonly code: "secret-project" }
  | { readonly code: "private-word" }
  | { readonly code: "sensitive"; readonly found: SensitiveKind }
  /** brain_propose_lesson's text is over the lesson cap: the words the AI relays, not the argument's name. */
  | { readonly code: "lesson-too-long"; readonly maxChars: number }
  | { readonly code: "discarded-before" }
  | { readonly code: "empty-list"; readonly argument: string }
  | { readonly code: "too-many-items"; readonly argument: string; readonly maxItems: number }
  | { readonly code: "store-failed" }
  | { readonly code: "empty-text" }
  | { readonly code: "invalid-scope" }
  | { readonly code: "empty-query" }
  | { readonly code: "query-too-long" }
  | { readonly code: "invalid-budget" }
  | { readonly code: "arguments-not-object" }
  | { readonly code: "missing-argument"; readonly tool: McpToolName; readonly argument: string }
  | { readonly code: "unknown-argument"; readonly tool: McpToolName; readonly argument: string }
  | { readonly code: "wrong-type"; readonly argument: string; readonly expected: McpExpected }
  | { readonly code: "too-long"; readonly argument: string; readonly maxChars: number };

interface ArgumentSpec {
  readonly type: McpExpected;
  readonly required: boolean;
  readonly description: string;
  /** For a string, its longest; for a string list, the longest item. */
  readonly maxChars?: number;
  /** For a string list: the most items. A required list needs at least one. */
  readonly maxItems?: number;
}

type ToolArguments = Readonly<Record<string, ArgumentSpec>>;

const D = MCP_ARGUMENT_DESCRIPTIONS;
const L = MCP_ARGUMENT_LIMITS;

const optional = (type: McpExpected, description: string, maxChars?: number): ArgumentSpec => ({
  type,
  required: false,
  description,
  ...(maxChars === undefined ? {} : { maxChars }),
});
const required = (type: McpExpected, description: string, maxChars?: number): ArgumentSpec => ({
  ...optional(type, description, maxChars),
  required: true,
});

const TOOL_ARGUMENTS: Readonly<Record<McpToolName, ToolArguments>> = {
  brain_remember: {
    text: required("string", D.text, L.text),
    kind: optional("kind", D.kind),
    origin: optional("origin", D.origin),
    quote: optional("string", D.quote, L.quote),
    source_ref: optional("string", D.sourceRef, L.sourceRef),
    scope: optional("string", D.scope, L.scope),
  },
  brain_recall: {
    query: required("string", D.query, L.query),
    budget_tokens: optional("whole-number", D.budgetTokens),
    scope: optional("string", D.recallScope, L.scope),
  },
  brain_expand: { id: required("string", D.id, L.cardId) },
  brain_correct: {
    id: required("string", D.id, L.cardId),
    text: required("string", D.correctedText, L.text),
    kind: optional("kind", D.correctedKind),
    origin: optional("origin", D.origin),
    quote: optional("string", D.quote, L.quote),
    source_ref: optional("string", D.sourceRef, L.sourceRef),
  },
  brain_forget: { id: required("string", D.id, L.cardId) },
  brain_propose_lesson: {
    text: required("string", D.lessonText, L.lessonText),
    source_ids: { ...required("string-list", D.sourceIds, L.cardId), maxItems: L.sourceIds },
    left_out: { ...optional("string-list", D.leftOut, L.leftOutItem), maxItems: L.leftOut },
    kind: optional("kind", D.lessonKind),
  },
};

/** MCP tool annotations: hints for the client, set only where they plainly hold. */
export interface ToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint: boolean;
}

// Every tool works only on the local memory, so none is open-world. recall
// and expand are read-only: they change no card. The rows they add, which
// cards were sent and how often each was used, are Lomet's own record. They
// show in `lomet privacy`, `where` and `usage`, and nudge the order of later
// recalls, but they are not a change to the user's memory. propose_lesson changes no
// card's text or status either, but it adds a lesson for review, so it is
// not read-only. correct and forget change the status of a card that
// exists. A second forget of the same card is refused and writes nothing,
// so forget is idempotent. remember gets no destructiveHint: it adds a
// card, but replaces a current card with the same text.
const TOOL_ANNOTATIONS: Readonly<Record<McpToolName, ToolAnnotations>> = {
  brain_remember: { readOnlyHint: false, openWorldHint: false },
  brain_recall: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  brain_expand: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  brain_correct: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  brain_forget: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  brain_propose_lesson: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

export interface ToolDefinition {
  readonly name: McpToolName;
  readonly description: string;
  readonly inputSchema: JsonObject;
  readonly annotations: ToolAnnotations;
}

function propertySchema(spec: ArgumentSpec): JsonObject {
  const base = { description: spec.description };
  switch (spec.type) {
    case "string":
      return {
        type: "string",
        ...(spec.maxChars === undefined ? {} : { maxLength: spec.maxChars }),
        ...base,
      };
    case "whole-number":
      return {
        type: "integer",
        minimum: 1,
        maximum: RECALL_PARAMS.maxBudgetTokens,
        ...base,
      };
    case "kind":
      return { type: "string", enum: [...FACT_KINDS], ...base };
    case "origin":
      return { type: "string", enum: [...AI_ORIGINS], ...base };
    case "string-list":
      return {
        type: "array",
        items: {
          type: "string",
          ...(spec.maxChars === undefined ? {} : { maxLength: spec.maxChars }),
        },
        ...(spec.required ? { minItems: 1 } : {}),
        ...(spec.maxItems === undefined ? {} : { maxItems: spec.maxItems }),
        ...base,
      };
  }
}

/** The tools/list result entries, in a fixed order. */
export const MCP_TOOLS: readonly ToolDefinition[] = MCP_TOOL_NAMES.map((name) => {
  const specs = Object.entries(TOOL_ARGUMENTS[name]);
  return {
    name,
    description: MCP_TOOL_DESCRIPTIONS[name],
    inputSchema: {
      type: "object",
      properties: Object.fromEntries(specs.map(([key, spec]) => [key, propertySchema(spec)])),
      required: specs.filter(([, spec]) => spec.required).map(([key]) => key),
      additionalProperties: false,
    },
    annotations: TOOL_ANNOTATIONS[name],
  };
});

export function isToolName(name: string): name is McpToolName {
  return MCP_TOOL_NAMES.some((known) => known === name);
}

/** A tools/call result (MCP CallToolResult) with one text block. */
export interface ToolResult {
  readonly content: readonly [{ readonly type: "text"; readonly text: string }];
  readonly isError: boolean;
}

function textResult(text: string, isError: boolean): ToolResult {
  return { content: [{ type: "text", text }], isError };
}

function problemResult(problem: McpToolProblem): ToolResult {
  return textResult(mcpToolProblemText(problem), true);
}

/** Runs one tool for `client`, the name the client gave at initialize. */
export function callTool(
  brain: Brain,
  client: string,
  tool: McpToolName,
  rawArguments: unknown,
): ToolResult {
  const checked = checkArguments(tool, rawArguments ?? {});
  if (checked.kind === "error") return problemResult(checked.error);
  const args = checked.value;
  switch (tool) {
    case "brain_remember": {
      const scope = stringArgument(args, "scope");
      const saved = brain.remember(client, {
        text: stringArgument(args, "text") ?? "",
        kind: kindArgument(args) ?? "fact",
        origin: originArgument(args),
        quote: stringArgument(args, "quote") ?? null,
        sourceRef: stringArgument(args, "source_ref") ?? null,
        ...(scope === undefined ? {} : { scope }),
      });
      if (saved.kind === "error") return brainProblem(saved.error);
      const { value } = saved;
      return textResult(
        value.status === "pending"
          ? MCP_RESULT_TEXT.savedPending(value.place)
          : MCP_RESULT_TEXT.saved(
              value.factId,
              value.label === "unconfirmed",
              value.replacedId,
              value.place,
            ),
        false,
      );
    }
    case "brain_correct": {
      const factId = stringArgument(args, "id") ?? "";
      const kind = kindArgument(args);
      const saved = brain.correct(client, {
        factId,
        text: stringArgument(args, "text") ?? "",
        ...(kind === undefined ? {} : { kind }),
        origin: originArgument(args),
        quote: stringArgument(args, "quote") ?? null,
        sourceRef: stringArgument(args, "source_ref") ?? null,
      });
      if (saved.kind === "error") return brainProblem(saved.error);
      const { value } = saved;
      // The correction went in, so factId names a card the client can see.
      const correctedId = stripControlCharacters(factId);
      if (value.keptMeCard) {
        // A Me card corrected from inside a project is not replaced: the new
        // card is the project's own (memory-design section 9).
        return textResult(
          value.status === "pending"
            ? MCP_RESULT_TEXT.projectCorrectionPending(correctedId)
            : MCP_RESULT_TEXT.projectCorrectionSaved(
                value.factId,
                value.label === "unconfirmed",
                correctedId,
              ),
          false,
        );
      }
      return textResult(
        value.status === "pending"
          ? MCP_RESULT_TEXT.correctionPending(correctedId, value.place)
          : MCP_RESULT_TEXT.saved(
              value.factId,
              value.label === "unconfirmed",
              value.replacedId,
              value.place,
            ),
        false,
      );
    }
    case "brain_recall": {
      const budgetTokens = numberArgument(args, "budget_tokens");
      const scope = stringArgument(args, "scope");
      const recalled = brain.recall(client, {
        query: stringArgument(args, "query") ?? "",
        ...(budgetTokens === undefined ? {} : { budgetTokens }),
        ...(scope === undefined ? {} : { scope }),
      });
      if (recalled.kind === "error") return brainProblem(recalled.error);
      return textResult(renderRecall(recalled.value), false);
    }
    case "brain_expand": {
      const expanded = brain.expand(client, stringArgument(args, "id") ?? "");
      if (expanded.kind === "error") return brainProblem(expanded.error);
      return textResult(renderCard(expanded.value), false);
    }
    case "brain_forget": {
      const paused = brain.forget(client, stringArgument(args, "id") ?? "");
      if (paused.kind === "error") return brainProblem(paused.error);
      return textResult(MCP_RESULT_TEXT.paused(paused.value.factId), false);
    }
    case "brain_propose_lesson": {
      const proposed = brain.proposeLesson(client, {
        text: stringArgument(args, "text") ?? "",
        sourceIds: stringListArgument(args, "source_ids"),
        leftOut: stringListArgument(args, "left_out"),
        kind: kindArgument(args) ?? "rule",
      });
      if (proposed.kind === "error") return brainProblem(proposed.error);
      return textResult(
        proposed.value.kind === "new"
          ? MCP_RESULT_TEXT.lessonWaiting
          : MCP_RESULT_TEXT.lessonSourceAdded,
        false,
      );
    }
  }
}

function brainProblem(error: BrainError): ToolResult {
  switch (error.kind) {
    case "not-found":
    case "empty-text":
    case "invalid-scope":
    case "invalid-budget":
    case "no-current-project":
    case "secret-project":
    case "private-word":
    case "discarded-before":
      return problemResult({ code: error.kind });
    case "project-variable-unknown":
      return problemResult({ code: error.kind, name: error.name });
    case "sensitive":
      return problemResult({ code: error.kind, found: error.found });
    case "too-long":
      // The schema refuses a longer text first; the same words if one gets here.
      return problemResult({ code: "lesson-too-long", maxChars: error.maxChars });
    case "invalid-query":
      return problemResult({ code: error.reason === "empty" ? "empty-query" : "query-too-long" });
    case "store-failed":
      // The cause stays on the server side: SQLite text never reaches the AI.
      return problemResult({ code: "store-failed" });
  }
}

/**
 * Checks every argument against the tool's table: unknown names first, then
 * missing required ones, then types and lengths, each in a fixed order.
 */
function checkArguments(tool: McpToolName, raw: unknown): Result<JsonObject, McpToolProblem> {
  if (!isJsonObject(raw)) return err({ code: "arguments-not-object" });
  const specs = TOOL_ARGUMENTS[tool];
  for (const name of Object.keys(raw)) {
    if (!Object.hasOwn(specs, name)) {
      return err({ code: "unknown-argument", tool, argument: echoedName(name) });
    }
  }
  for (const [name, spec] of Object.entries(specs)) {
    const value = field(raw, name);
    if (value === undefined || value === null) {
      if (spec.required) return err({ code: "missing-argument", tool, argument: name });
      continue;
    }
    const problem = typeProblem(name, spec, value);
    if (problem?.code === "too-long" && tool === "brain_propose_lesson" && name === "text") {
      return err({ code: "lesson-too-long", maxChars: problem.maxChars });
    }
    if (problem !== undefined) return err(problem);
  }
  return ok(raw);
}

function typeProblem(name: string, spec: ArgumentSpec, value: unknown): McpToolProblem | undefined {
  const wrong: McpToolProblem = { code: "wrong-type", argument: name, expected: spec.type };
  switch (spec.type) {
    case "whole-number":
      return typeof value === "number" && Number.isSafeInteger(value) ? undefined : wrong;
    case "kind":
      return FACT_KINDS.some((kind) => kind === value) ? undefined : wrong;
    case "origin":
      return AI_ORIGINS.some((origin) => origin === value) ? undefined : wrong;
    case "string":
      if (typeof value !== "string") return wrong;
      if (spec.maxChars !== undefined && codePointsOver(value, spec.maxChars)) {
        return { code: "too-long", argument: name, maxChars: spec.maxChars };
      }
      return undefined;
    case "string-list": {
      if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return wrong;
      if (spec.required && value.length === 0) return { code: "empty-list", argument: name };
      if (spec.maxItems !== undefined && value.length > spec.maxItems) {
        return { code: "too-many-items", argument: name, maxItems: spec.maxItems };
      }
      const { maxChars } = spec;
      if (maxChars !== undefined && value.some((item) => codePointsOver(item, maxChars))) {
        return { code: "too-long", argument: name, maxChars };
      }
      return undefined;
    }
  }
}

function echoedName(name: string): string {
  return stripControlCharacters(name).slice(0, MCP_ARGUMENT_LIMITS.echoedName);
}

// The getters below read arguments checkArguments already accepted; null
// counts as left out.
function stringArgument(args: JsonObject, name: string): string | undefined {
  const value = field(args, name);
  return typeof value === "string" ? value : undefined;
}

function stringListArgument(args: JsonObject, name: string): readonly string[] {
  const value = field(args, name);
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

function numberArgument(args: JsonObject, name: string): number | undefined {
  const value = field(args, name);
  return typeof value === "number" ? value : undefined;
}

function kindArgument(args: JsonObject): FactKind | undefined {
  const value = field(args, "kind");
  return FACT_KINDS.find((kind) => kind === value);
}

/** ai_inferred when left out: the gate then keeps the card pending (section 3). */
function originArgument(args: JsonObject): AiOrigin {
  const value = field(args, "origin");
  return AI_ORIGINS.find((origin) => origin === value) ?? "ai_inferred";
}
