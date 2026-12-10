// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Every user-visible string (CLAUDE.md, docs/architecture.md D12). Copy follows
// docs/voice.md.

import type { CardCommandName } from "./cli/card-args.js";
import type {
  CardRefusal,
  CardReport,
  CardSource,
  ChangeName,
  LogHolds,
  ShownElsewhere,
  ViewProblem,
} from "./cli/card-report.js";
import type {
  LessonForReview,
  LessonsInMe,
  LessonTextProblem,
  MakeSecretPlan,
} from "./memory/lessons.js";
import type { HiddenCards } from "./memory/reach.js";
import { isAddedFromPipe } from "./memory/added-by-ai.js";
import type {
  CommandName,
  FileReadReason,
  StoreOpenReason,
  StoreProblem,
  ToolError,
} from "./cli/tool-error.js";
import type { DoctorFinding, DoctorLevel, DoctorReport, PurgeCheck } from "./cli/doctor.js";
import type { NowStatus, ProjectRefusal, ShownProject } from "./cli/project-commands.js";
import type { ProjectSource } from "./memory/current-project.js";
import type { EvalSection, EvalSectionProblem, UsagePage } from "./cli/usage.js";
import type { ViewerPage, WherePage } from "./cli/view.js";
import type { HookErrorCode } from "./hooks/output.js";
import type { AiPausedRule, HookHealth } from "./memory/health.js";
import type { RecentPromptsSummary } from "./memory/hook-store.js";
import type {
  DeletePlan,
  Deleted,
  FinishOutcome,
  OptionalPlace,
  PlanCard,
} from "./memory/purge.js";
import type { CardSend, CardSends } from "./memory/where.js";
import type { MemoryConfigExpected, MemoryConfigProblem } from "./config/memory-config.js";
import type { TomlExpected, TomlFeature, TomlProblem } from "./config/toml-subset.js";
import type { FileChange, InstallReport, SettingsProblem } from "./install/claude-code.js";
import type { ClientConfig, PrintOnlyTarget } from "./install/client-config.js";
import type {
  ConfigError,
  ConfigPathProblem,
  ConfigProblem,
  ExpectedType,
} from "./config/schema.js";
import {
  escapeHiddenCharacters,
  stripControlCharacters,
  stripInvisibleCharacters,
} from "./core/sanitize.js";
import { displayWidth } from "./output/width.js";
import type {
  CheckId,
  MalformedAnnotationReason,
  MessageParamsById,
  PlainUncheckedReason,
  Result,
  Summary,
  UncheckedParams,
} from "./core/types.js";
import type { RpcErrorId } from "./mcp/jsonrpc.js";
import type { McpExpected, McpToolName, McpToolProblem } from "./mcp/tools.js";
import type { Answered, AskBox, BoxItem } from "./memory/ask-back.js";
import type { MorningCard, MorningItem } from "./memory/morning.js";
import type { AttestedFile, NotUndoableOpType } from "./memory/ops.js";
import type { CorrectionStaleReason } from "./memory/remember.js";
import type { ClientUse, EvalRetrieverScore, HookSourceRuns } from "./memory/usage.js";
import type { TransactionError } from "./store/db.js";
import type {
  ChangeActor,
  Fact,
  FactKind,
  FactStatus,
  HookSource,
  IsoTime,
  OpType,
  Origin,
  UseChannel,
} from "./memory/types.js";
import type { CardPreview, ConfirmAction, ConfirmRefusal } from "./cli/terminal-gate.js";

// ---------------------------------------------------------------- lomet.yaml

/**
 * The `lomet.yaml` that `lomet init` writes. `{warnDays}` and
 * `{verifiedTtlDays}` are filled from the default config, so the numbers have
 * one source.
 */
export const DEFAULT_CONFIG_TEMPLATE = `# Lomet configuration. Docs: https://github.com/getlomet/lomet/blob/main/docs/check.md
# Every key is optional except version.
version: 1

# Extra instruction files to check, relative to the repo root.
# Files under a folder named template, templates, fixture, fixtures, example
# or examples usually describe another project, so Lomet skips their paths
# and scripts. List a file here to check it fully.
include: []

# Paths to skip, relative to the repo root. Simple globs work: * and **.
ignore: []

expiry:
  # Warn this many days before an expiry date.
  warn_days: {warnDays}
  # A "verified" date expires after this many days, unless it sets ttl.
  verified_ttl_days: {verifiedTtlDays}

# Every check is on. Set one to false to turn it off.
checks:
  node-version: true
  go-version: true
  package-manager: true
  script: true
  make-target: true
  path: true
  conflict: true
  expiry: true
`;

// ---------------------------------------------------------------- config.toml

/**
 * The `~/.lomet/config.toml` that `lomet install --no-markdown-view` writes
 * when there is none yet (docs/memory-design.md A3, A12).
 */
export const MEMORY_CONFIG_VIEW_DISABLED_TEMPLATE = `# Lomet memory settings.
[view]
# Write a readable markdown copy of your memory. Set to true to turn it on.
enabled = false
`;

// ---------------------------------------------------------------- helpers

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/**
 * What to do when Lomet itself keeps failing. A D6 action line carries only
 * this sentence so it fits 80 columns; the issues link goes on its own line
 * in REPORT_HINT_LINES.
 */
export const REPORT_HINT = "If it keeps happening, run `lomet doctor`.";

const ISSUES_URL = "https://github.com/getlomet/lomet/issues";

/**
 * REPORT_HINT, the LOMET_DEBUG=1 sentence and where to report a bug, one a
 * line, for output that may take more than one line (doctor, `lomet mcp`
 * stderr, an internal error). LOMET_DEBUG=1 adds the cause only to an
 * internal error (cli/main.ts, cli/mcp-command.ts).
 */
const REPORT_HINT_LINES = [
  REPORT_HINT,
  "For an internal error, LOMET_DEBUG=1 shows details.",
  `To report a bug: ${ISSUES_URL}`,
] as const;

// Repo- or argv-derived text inside copy: no control characters reach a terminal.
function safe(text: string): string {
  return stripControlCharacters(text);
}

// An episode's quote and source are kept as sent, and a card stored by an
// older Lomet kept its invisible characters (a bidi override can reorder
// the line in a terminal, and an AI that runs the CLI reads them). Strip
// them as card text is stripped now.
function safeEpisodeText(text: string): string {
  return stripInvisibleCharacters(safe(text));
}

// ---------------------------------------------------------------- unchecked reasons

/** Short reasons, shown as "not checked: ...". */
export const UNCHECKED_REASON_TEXT: Readonly<Record<PlainUncheckedReason, string>> = {
  "no-node-source": "no Node version set in repo",
  "node-source-alias": "Node version is an alias",
  "node-range-unsupported": "Node range Lomet cannot read",
  "node-source-invalid": "Node version could not be read",
  "node-sources-disagree": "Node version sources disagree",
  "no-go-mod": "no go.mod",
  "go-mod-invalid": "go.mod could not be read",
  "go-mod-no-version": "go.mod has no go line",
  "no-package-json": "no package.json",
  "package-json-invalid": "package.json could not be read",
  "no-package-manager-source": "no lockfile or packageManager",
  "package-manager-unsupported": "unknown packageManager tool",
  "lockfiles-disagree": "lockfiles from several managers",
  "workspace-scoped-command": "workspace commands are skipped",
  "bin-command": "command comes from a dependency",
  "no-makefile": "no Makefile",
  "makefile-invalid": "Makefile could not be read",
  "makefile-dynamic": "Makefile targets are dynamic",
  "path-outside-root": "path is outside the repo",
  "path-unreadable": "path could not be read",
  "gitignored-path": "path is in .gitignore",
  "optional-path": "path is optional",
  placeholder: "path is a placeholder",
  "branch-name": "looks like a branch name",
  negation: "text does not say the path exists",
  "template-file": "in a template or example folder",
  "file-unreadable": "file could not be read",
  "file-too-large": "file is over 1 MiB",
  "file-missing": "file does not exist",
  "file-outside-root": "file is outside the repo",
};

/** Reasons for a `<!-- lomet: ... -->` comment Lomet could not understand. */
export const MALFORMED_ANNOTATION_TEXT: Readonly<Record<MalformedAnnotationReason, string>> = {
  "missing-verb": "no directive",
  "unknown-verb": "unknown directive",
  "missing-date": "no expires or verified date",
  "bad-date": "not a real YYYY-MM-DD date",
  "bad-ttl": "ttl must be days, like 30d",
  "unexpected-argument": "extra words",
  "no-target": "nothing after it to check",
};

/**
 * The reason after "not checked:" or "bad lomet comment:". `check` is set
 * only when another result on the same line would print the same text; the
 * check id then tells them apart, for example "package-manager: no package.json".
 */
function uncheckedText(params: UncheckedParams, check: CheckId | undefined): string {
  const reason =
    params.reason === "annotation-malformed"
      ? MALFORMED_ANNOTATION_TEXT[params.problem]
      : UNCHECKED_REASON_TEXT[params.reason];
  return check === undefined ? reason : `${check}: ${reason}`;
}

// ---------------------------------------------------------------- result lines

// Display names for conflict subjects. Other names are shown as written.
const SUBJECT_NAMES = new Map<string, string>([
  ["node", "Node"],
  ["go", "Go"],
  ["python", "Python"],
  ["typescript", "TypeScript"],
  ["deno", "Deno"],
  ["java", "Java"],
  ["rust", "Rust"],
  ["ruby", "Ruby"],
  ["php", "PHP"],
  ["terraform", "Terraform"],
]);

function conflictValue(subject: string, value: string): string {
  if (subject === "package-manager") return value;
  return `${SUBJECT_NAMES.get(subject) ?? subject} ${value}`;
}

// The evidence after "is out of date: ".
function staleEvidence(result: Result): string | undefined {
  switch (result.messageId) {
    case "node-version.mismatch": {
      const { claimed, source, actual } = result.params;
      return `says Node ${claimed}, ${source} says ${actual}`;
    }
    case "go-version.mismatch": {
      const { claimed, source, actual } = result.params;
      return `says Go ${claimed}, ${source} says ${actual}`;
    }
    case "package-manager.mismatch": {
      const { claimed, source, actual } = result.params;
      return `uses ${claimed}, the repo uses ${actual} (${source})`;
    }
    case "script.missing": {
      const { manager, scriptName, source } = result.params;
      return `\`${manager} run ${scriptName}\` but there is no ${scriptName} script in ${source}`;
    }
    case "make-target.missing": {
      const { target, source } = result.params;
      return `\`make ${target}\` but there is no ${target} target in ${source}`;
    }
    case "path.missing":
      return `${result.params.path} does not exist`;
    case "expiry.expired":
      return `expired on ${result.params.date}`;
    default:
      return undefined;
  }
}

function conflictWords(params: MessageParamsById["conflict.differs"]): string {
  const { subject, claimed, other, otherFile, otherLine } = params;
  return `conflicts with ${otherFile} line ${String(otherLine)}: ${conflictValue(subject, claimed)} vs ${conflictValue(subject, other)}`;
}

function expiresSoonWords(days: number): string {
  if (days === 0) return "expires today";
  return `expires in ${plural(days, "day", "days")}`;
}

/**
 * One result as plain text without the marker, for example
 * "line 12 is out of date: says Node 18, .nvmrc says 20". With `tagged`, an
 * unchecked reason starts with the check id. Renderers use
 * `resultMessages`, which decides when to tag.
 */
export function resultLine(result: Result, tagged = false): string {
  const line = `line ${String(result.location.line)}`;
  const words = ((): string => {
    switch (result.messageId) {
      case "fact.current":
        return "is current";
      case "conflict.differs":
        return conflictWords(result.params);
      case "expiry.expires-soon":
        return expiresSoonWords(result.params.days);
      case "fact.unchecked": {
        const tag = tagged ? result.check : undefined;
        const reason = uncheckedText(result.params, tag);
        return result.params.reason === "annotation-malformed"
          ? `bad lomet comment: ${reason}`
          : `not checked: ${reason}`;
      }
      default:
        return `is out of date: ${staleEvidence(result) ?? ""}`;
    }
  })();
  return safe(`${line} ${words}`);
}

/**
 * The message for each result, in the same order. A result whose plain text
 * is printed more than once for the same file and line is tagged with its
 * check id so the lines can be told apart. The text and GitHub renderers and
 * the JSON `message` field all use this, so they agree byte for byte.
 */
export function resultMessages(results: readonly Result[]): readonly ResultMessage[] {
  const plain = results.map((result) => ({ result, text: resultLine(result) }));
  const key = (file: string, text: string): string => JSON.stringify([file, text]);
  const counts = new Map<string, number>();
  for (const { result, text } of plain) {
    const textKey = key(result.location.file, text);
    counts.set(textKey, (counts.get(textKey) ?? 0) + 1);
  }
  return plain.map(({ result, text }) => {
    const duplicated = (counts.get(key(result.location.file, text)) ?? 0) > 1;
    return { result, message: duplicated ? resultLine(result, true) : text };
  });
}

export interface ResultMessage {
  readonly result: Result;
  readonly message: string;
}

/** The folded pass line (D10). */
export function passFoldLine(passCount: number, allPassed: boolean): string {
  if (passCount === 1) {
    return allPassed ? "1 fact checked, all current" : "1 fact current";
  }
  return allPassed
    ? `${String(passCount)} facts checked, all current`
    : `${String(passCount)} facts current`;
}

/** The `-` line when discovery stopped at a cap (docs/architecture.md section 5). */
export function truncatedLine(): string {
  return "some instruction files were not checked (a file, depth or folder limit was reached)";
}

/**
 * The first line of `lomet check` text output (D20). JSON output never
 * carries it.
 */
export function experimentalLine(): string {
  return "lomet check is experimental. Some lines it flags may still be correct.";
}

// ---------------------------------------------------------------- hooks

// Claude Code hooks (docs/claude-code-hooks.md). The `additionalContext` lines
// go to the AI; `systemMessage` lines go to the user. `code` is a fixed error
// code from src/hooks, never card or prompt text.

/** The first line of the rules the SessionStart hook sends to the AI. */
export function hookRulesHeader(): string {
  return "Pinned rules from Lomet. The user approved each one. Follow them in this session.";
}

/** The last line when the size cap left rules out. */
export function hookRulesLeftOutLine(count: number): string {
  return count === 1
    ? "1 more pinned rule was left out because of the size limit."
    : `${String(count)} more pinned rules were left out because of the size limit.`;
}

/** Tells the AI that the rules are missing, so it can tell the user. */
export function hookRulesFailedContext(): string {
  return "Lomet could not load the user's pinned rules for this session. Tell the user that their pinned rules were not loaded.";
}

/** Shown to the user when the SessionStart hook could not send the rules. */
export function hookRulesFailedMessage(code: HookErrorCode, logged: boolean): string {
  return withLogNote(
    `Lomet could not load your pinned rules (${safe(code)}). Claude Code will continue without them.${hookNodeAction(code)}`,
    logged,
  );
}

/** Shown to the user when the UserPromptSubmit hook could not keep the prompt. */
export function hookPromptFailedMessage(code: HookErrorCode, logged: boolean): string {
  return withLogNote(
    `Lomet could not save this prompt for quote checks (${safe(code)}). Your prompt was sent as usual.${hookNodeAction(code)}`,
    logged,
  );
}

// Only a newer Node fixes these two, so the user is told so, not just the code.
function hookNodeAction(code: HookErrorCode): string {
  return code === "sqlite-unavailable" || code === "fts5-unavailable"
    ? " Update to Node.js 22.16 or newer."
    : "";
}

function withLogNote(message: string, logged: boolean): string {
  return logged ? message : `${message} Lomet could not write hook-errors.log either.`;
}

// ---------------------------------------------------------------- summary

/** Tenu's one summary line (docs/voice.md, D16). Counts pluralize independently. */
export function summaryLine(summary: Summary): string {
  const { facts, wrong, warn, unchecked } = summary;
  if (facts === 0) return "Tenu found no facts to check.";
  const notChecked = `could not check ${String(unchecked)}`;
  if (wrong > 0) {
    const stale = plural(wrong, "stale fact", "stale facts");
    const expiring = `${String(warn)} expiring soon`;
    if (warn > 0 && unchecked > 0) {
      return `Tenu spotted ${stale} and ${expiring}, and ${notChecked}.`;
    }
    if (warn > 0) return `Tenu spotted ${stale} and ${expiring}.`;
    if (unchecked > 0) return `Tenu spotted ${stale} and ${notChecked}.`;
    return `Tenu spotted ${stale}.`;
  }
  if (warn > 0) {
    const expiring = `${plural(warn, "fact", "facts")} expiring soon`;
    if (unchecked > 0) return `Tenu found ${expiring} and ${notChecked}.`;
    return `Tenu found ${expiring}.`;
  }
  if (unchecked > 0) return `Tenu could not check ${plural(unchecked, "fact", "facts")}.`;
  return "Tenu found nothing stale. All facts still true.";
}

// ---------------------------------------------------------------- init

export function initCreatedLines(replaced: boolean): readonly [string, string] {
  return [
    replaced ? "Replaced lomet.yaml" : "Created lomet.yaml",
    "Tenu will watch your facts from here. Run `lomet check` any time.",
  ];
}

// ---------------------------------------------------------------- markdown view

/**
 * The header on every generated markdown file (edits wait for the user's
 * approval). Used exactly as written.
 */
export const MARKDOWN_VIEW_HEADER =
  "ไฟล์นี้ Lomet สร้างอัตโนมัติ แก้ได้ แต่การแก้จะรอคุณกดยืนยันก่อน ยังไม่เข้าความจำจนกว่าจะยืนยัน";

/** Section headings on topic pages; edits.ts maps a heading back to its kind. */
export const MARKDOWN_VIEW_KIND_HEADINGS: Readonly<Record<FactKind, string>> = {
  fact: "Facts",
  preference: "Preferences",
  event: "Events",
  rule: "Rules",
};

/** The label marker after a card's text. Card text can never end with it (line.ts). */
export const MARKDOWN_VIEW_UNCONFIRMED = "unconfirmed";

const OP_TYPE_WORDS: Readonly<Record<OpType, string>> = {
  remember: "Saved",
  edit: "Edited",
  pause: "Set aside",
  resume: "Put back",
  approve: "Approved",
  reject: "Rejected",
  pin: "Pinned",
  unpin: "Unpinned",
  supersede: "Replaced",
  archive: "Archived",
  undo: "Undone",
  delete: "Deleted",
  // Not shown today: the view log leaves attest out.
  attest: "File confirmed after a delete",
  // Not shown today: the view log leaves project ops out.
  project_create: "Project made",
  project_update: "Project changed",
};

// Who saved a card from a pipe, in the change lists and the view log.
const PIPE_CHANGED_BY = "A pipe or script (added by AI)";

function actorWords(actor: ChangeActor): string {
  if (actor === "user") return "you";
  if (actor === "system") return "Lomet";
  if (actor === "pipe") return "a pipe or script (added by AI)";
  return `AI tool ${safe(actor.slice("ai:".length))}`;
}

/**
 * Copy for the generated files. Parameters that came from memory are
 * escaped for markdown by the caller (src/view/markdown/line.ts).
 */
export const MARKDOWN_VIEW_TEXT = {
  readmeTitle: "# Lomet memory",
  readmeLines: (dataDir: string): readonly string[] => [
    "Lomet made these files from the memory on this machine. Lomet does not send these files anywhere.",
    "",
    `Data folder: ${safe(dataDir)}`,
    "",
    "Lomet writes these files again after each change. You can delete them at any time. Your memory stays.",
    "",
    "If you edit a file, Lomet keeps your edit and stops writing to that file. Each changed line waits for your approval before it enters memory. Delete the file to let Lomet write it again.",
    "",
    "Lomet still removes a card's line from an edited file when the card is set aside, deleted or left out of the view. If the card was not deleted, text you wrote on that line waits for your approval first.",
    "",
    "Items that wait for your approval are never written here. The index shows only how many there are.",
    "",
    "Put your own notes in mine/. Lomet never writes to that folder.",
  ],
  indexLink: "- [Index](index.md)",
  rulesLink: "- [Rules](rules.md)",
  logLink: "- [Recent changes](log.md)",

  indexTitle: "# Memory index",
  shownCount: (count: number): string =>
    count === 1
      ? "1 card is shown in these files."
      : `${String(count)} cards are shown in these files.`,
  pendingCount: (count: number): string =>
    count === 0
      ? "No items wait for your approval."
      : `${plural(count, "item waits", "items wait")} for your approval. ${count === 1 ? "It is" : "They are"} not shown here.`,
  topicsHeading: "## Topics",
  noTopics: "No topics yet.",
  topicLine: (scope: string, link: string, cards: number, lastUsed: string | undefined): string =>
    `- [${scope}](${link}): ${plural(cards, "card", "cards")}, ${lastUsed === undefined ? "not used yet" : `last used ${lastUsed}`}`,
  rulesHeading: "## Rules",
  rulesLine: (rules: number, pinned: number): string =>
    `- [Rules](rules.md): ${plural(rules, "rule", "rules")}, ${String(pinned)} pinned`,
  changesHeading: "## Changes",

  rulesTitle: "# Rules",
  rulesIntro:
    "Rules you approved. Pinned rules are sent to Claude Code when a session starts, resumes or is cleared, and again after compaction.",
  pinnedHeading: "## Pinned rules",
  noPinned: "No pinned rules.",
  otherRulesHeading: "## Other rules",
  noOtherRules: "No other rules.",

  topicTitle: (scope: string): string => `# ${scope}`,
  unconfirmedNote:
    "Cards marked unconfirmed came from an AI that said you told it. Lomet could not check this.",
  emptyTopic: "No cards in this topic now.",

  logTitle: "# Recent changes",
  logIntro: "Newest first. Only changes to cards shown in these files are listed.",
  noChanges: "No changes yet.",
  logLine: (
    date: string,
    type: OpType,
    actor: ChangeActor,
    link: string,
    codeTyped: boolean,
  ): string =>
    `- ${date} ${OP_TYPE_WORDS[type]} by ${actorWords(actor)}${codeTyped ? " (code typed)" : ""}: [see card](${link})`,
  hiddenChanges: (count: number): string =>
    `${plural(count, "more change was", "more changes were")} made to cards that are not shown here.`,
} as const;

// ---------------------------------------------------------------- ask-back box
// The ask-back box, with HELP_ASK. The box has no Tenu name: the voice rules allow Tenu only in the
// check summary and `lomet init` (docs/voice.md).

const ORIGIN_WORDS: Readonly<Record<Origin, string>> = {
  user_typed: "You typed it.",
  user_stated: "The AI says you said it. Lomet could not check this.",
  ai_inferred: "The AI inferred it.",
  tool: "From a tool result",
  web: "From the web",
  file: "From a file",
  agent: "From another agent",
  // Any program that can write the view's files makes the same change, so
  // the label does not say the user made it.
  markdown_edit: "A change in the markdown view",
};

const MARKDOWN_EDIT_WHO = "Lomet cannot tell who made it.";

const MARKDOWN_VIEW_SOURCE_PREFIX = "markdown-view:";

/** A card from a pipe is never "typed by you". */
const ADDED_BY_AI_ORIGIN_LINE = "Added by AI. It came from a pipe or script.";

function originLine(item: BoxItem): string {
  if (isAddedFromPipe(item)) return ADDED_BY_AI_ORIGIN_LINE;
  const words = ORIGIN_WORDS[item.origin];
  if (item.origin === "markdown_edit") {
    const page = item.sourceRef?.startsWith(MARKDOWN_VIEW_SOURCE_PREFIX)
      ? `, ${safeEpisodeText(item.sourceRef.slice(MARKDOWN_VIEW_SOURCE_PREFIX.length))}`
      : "";
    return `${words}${page}. ${MARKDOWN_EDIT_WHO}`;
  }
  if (words.endsWith(".")) return words;
  return item.sourceRef === null ? `${words}.` : `${words}: ${safeEpisodeText(item.sourceRef)}.`;
}

function questionLine(item: BoxItem): string | undefined {
  switch (item.question) {
    case "unclear":
      return "Two sources do not match. Lomet does not use it until you answer.";
    case "correction":
      return item.replaces === null
        ? "A change to a card that has changed or gone since."
        : `A change to a card you have. It would replace: ${safeEpisodeText(item.replaces.text)}`;
    case "rule":
      return "A new rule. Every rule waits for your yes once.";
    case "markdown-change":
      return item.replaces === null
        ? "It changes a card that has changed or gone since."
        : `It changes a card you have: ${safeEpisodeText(item.replaces.text)}`;
    case "pending":
    case "markdown-edit":
      return undefined;
  }
}

// One command per line: both on one line run past 80 columns, and a
// terminal would wrap inside an id.
function answerLines(item: BoxItem): readonly [string, string] {
  const id = safe(item.factId);
  return [`Yes: lomet ask yes ${id}`, `No:  lomet ask no ${id}`];
}

function boxItemLines(item: BoxItem, number: number): readonly string[] {
  const indent = " ".repeat(`${String(number)}. `.length);
  const question = questionLine(item);
  return [
    `${String(number)}. ${safeEpisodeText(item.text)}`,
    ...(question === undefined ? [] : [`${indent}${question}`]),
    `${indent}${originLine(item)}`,
    ...answerLines(item).map((line) => `${indent}${line}`),
  ];
}

function itemList(items: readonly BoxItem[]): readonly string[] {
  return items.flatMap((item, index) => ["", ...boxItemLines(item, index + 1)]);
}

export interface AskBoxOptions {
  /** `--all`: list the waiting cards too. */
  readonly all: boolean;
}

/**
 * The ask-back box as stdout lines. Card text and sources are stripped of
 * control and invisible characters.
 */
export function askBoxLines(box: AskBox, options: AskBoxOptions): readonly string[] {
  const lines: string[] = [`Asked ${String(box.askedToday)} of ${String(box.cap)} today`];
  // Said once under the header, not on every item.
  if (box.questions.length + box.edits.length + box.waiting.length > 0) {
    lines.push("Not sent to the AI until you say yes.");
  }
  if (box.questions.length === 0) lines.push("", "Nothing to ask today.");
  else {
    lines.push(...itemList(box.questions));
    lines.push("", "To skip a question, do nothing. Lomet does not ask about a card twice.");
  }
  if (box.edits.length > 0) {
    lines.push(
      "",
      // One sentence a line, so it fits 80 columns.
      `Markdown view changes: ${plural(box.edits.length, "change waits", "changes wait")} for your answer.`,
      `They do not count toward the ${String(box.cap)}.`,
      ...itemList(box.edits),
    );
  }
  if (box.waiting.length > 0) {
    // "more" only when questions are shown above to compare with.
    const waitingWord = box.questions.length === 0 ? "waiting" : "more waiting";
    lines.push("", `${String(box.waiting.length)} ${waitingWord}. No repeat reminders.`);
    if (box.askedToday >= box.cap) {
      lines.push(`That is ${String(box.cap)} for today. The rest stay in the box.`);
    }
    if (options.all) lines.push(...itemList(box.waiting));
    else lines.push("See them any time with `lomet ask --all`.");
  }
  return lines;
}

/**
 * What `lomet ask yes|no <id>` prints when the answer was taken. The op id
 * is not printed: `lomet undo` with no id undoes the newest change.
 */
export function askAnsweredLines(answered: Answered): readonly string[] {
  if (answered.answer === "no") return ["Turned down. It stays hidden from the AI."];
  return [
    answered.replacedId === null
      ? "Approved. The AI can use it now."
      : `Approved. It replaces ${safe(answered.replacedId)}. The AI can use it now.`,
  ];
}

// SQLITE_BUSY and SQLITE_LOCKED, in the low byte of an extended result code.
const SQLITE_BUSY_CODES: readonly number[] = [5, 6];

function isBusy(cause: TransactionError): boolean {
  const failure = cause.kind === "rollback-failed" ? cause.cause : cause;
  return SQLITE_BUSY_CODES.includes(failure.errcode % 256);
}

const STORE_OPEN_ACTION: Readonly<Record<StoreOpenReason, string>> = {
  "sqlite-unavailable": "This Node has no node:sqlite. Use Node.js 22.16 or newer.",
  "fts5-unavailable":
    "This Node's SQLite has no full-text search. Update to Node.js 22.16 or newer.",
  "data-dir-failed": "Check that you can read and write this folder, or set LOMET_HOME.",
  "open-failed": "Check that brain.db in this folder is a Lomet database and that you can read it.",
  "wal-unavailable": "The file system has no write-ahead log. Set LOMET_HOME to a local disk.",
  "newer-schema": "A newer version of Lomet wrote this memory. Update Lomet.",
  "migration-failed":
    "Could not update the memory to this version. Try again or run `lomet doctor`.",
};

const STALE_REASON_WORDS: Readonly<Record<CorrectionStaleReason, string>> = {
  deleted: "it was deleted",
  "not-current": "it is no longer current",
  edited: "it was edited",
};

type AskToolError = Extract<
  ToolError,
  {
    readonly code:
      | "missing-card-id"
      | "store-open-failed"
      | "store-failed"
      | "invalid-time-zone"
      | "not-in-box"
      | "approve-needs-keyboard"
      | "card-changed"
      | "correction-stale"
      | "change-stale";
  }
>;

function askErrorLines(error: AskToolError): readonly string[] {
  switch (error.code) {
    case "missing-card-id":
      return [
        "lomet: `lomet ask yes` and `lomet ask no` need a card id.",
        "Run `lomet ask` to see the ids.",
      ];
    case "store-open-failed":
      return [
        `lomet: could not open your memory in ${error.path}.`,
        STORE_OPEN_ACTION[error.reason],
      ];
    case "store-failed":
      return [
        "lomet: could not read or write your memory.",
        isBusy(error.cause)
          ? "Another Lomet process is busy with it. Try again in a moment."
          : `Try again. ${REPORT_HINT}`,
      ];
    case "invalid-time-zone":
      return [
        `lomet: unknown time zone \`${error.timeZone}\`.`,
        "Set TZ to a time zone name, like Asia/Bangkok.",
      ];
    case "not-in-box":
      return [
        `lomet: no card with id \`${error.id}\` is waiting in the box.`,
        "Run `lomet ask --all` to see the cards and their ids.",
      ];
    case "approve-needs-keyboard":
      return approveNeedsKeyboardLines("ask", error.id, false, error.editorTerminal);
    case "card-changed":
      return [
        `lomet: card \`${error.id}\` was edited after Lomet read it. Nothing was changed.`,
        "Run `lomet ask --all` to see it as it is now, then answer again.",
      ];
    case "correction-stale":
      return [
        `lomet: the card this change would replace has changed (${STALE_REASON_WORDS[error.reason]}).`,
        `Run \`lomet ask no ${error.id}\`, then correct the card again.`,
      ];
    case "change-stale":
      return [
        `lomet: the card this edit would replace has changed (${STALE_REASON_WORDS[error.reason]}).`,
        `Run \`lomet ask no ${error.id}\`, then edit the card again.`,
      ];
  }
}

// ---------------------------------------------------------------- MCP server

// Copy the AI reads (docs/memory-design.md A6). Card text never appears in
// these strings except through the card renderers below, whose callers pass
// it sanitized (src/mcp/render.ts). Error copy is fixed: a hidden card and a
// missing one get the same bytes.

/** The `instructions` field of the initialize result. Shows where the data is (A2). */
export function mcpInstructions(dataDir: string): string {
  return [
    "Lomet is this user's local memory. It keeps cards: facts, preferences, events and rules the user wants you to know.",
    "Call brain_recall before you answer or edit when what the user told you before may matter.",
    "When the user asks you to keep something they said or wrote, such as a note, call brain_remember with origin user_stated and their own words in quote. If it is something you concluded or found, use ai_inferred or its source (tool, web, file, agent); it waits for their approval.",
    "Rules, and cards from your own inference, tools, files, the web or other agents, wait for the user's approval. You do not see them until the user approves them.",
    "Call brain_correct when a card is wrong, and brain_forget when the user asks you to stop using one. Only the user can delete a card for good, in the terminal.",
    "Propose only a lesson that holds for any project. Write it without private words, names, prices, file paths or other details of this job. Do not propose from a secret project. Tell the user to run lomet review. Do not say the lesson is saved in Me until they approve it.",
    `Lomet keeps this memory on this computer, in ${safe(dataDir)}`,
  ].join("\n");
}

export const MCP_TOOL_DESCRIPTIONS: Readonly<Record<McpToolName, string>> = {
  brain_remember:
    "Save one memory card. Use it when the user asks you to keep something, such as a fact, a preference, a rule or a note. Use origin user_stated only for what the user said or wrote; for what you concluded or found, use ai_inferred or its source. Rules, and cards that did not come from the user, wait for the user's approval before they are used.",
  brain_recall:
    "Find the current memory cards that match a query. Call it before you answer when what the user told you before may matter. Returns the best matches that fit in budget_tokens.",
  brain_expand: "Show one memory card in full, by its id from brain_recall.",
  brain_correct:
    "Replace a memory card with corrected text. The old card stays in use until the correction is accepted. A correction of a card the user approved waits for the user, unless quote holds the user's own words.",
  brain_forget:
    "Pause a memory card so it is no longer used. Nothing is deleted, and the user can resume it.",
  brain_propose_lesson:
    "Suggest a lesson for Me, the memory every project shares, from cards of the current project. Write it so it holds for any project, and list in left_out what you cut. Do not include private words. A secret project refuses this tool, and its lessons stay in the project. The lesson waits until the user approves it with lomet review; you will not see it in Me before then.",
};

export const MCP_ARGUMENT_DESCRIPTIONS = {
  text: "The card: one short statement that makes sense on its own.",
  correctedText: "The corrected card: one short statement that makes sense on its own.",
  kind: "fact, preference, event or rule. Default: fact.",
  correctedKind: "fact, preference, event or rule. Default: the kind of the card you correct.",
  origin:
    "Where the text comes from. user_stated: the user said or wrote it in this conversation, such as a note they ask you to keep. ai_inferred: you concluded it. tool, web, file, agent: it came from that source. Default: ai_inferred.",
  quote: "The user's own words, copied exactly from their message, when origin is user_stated.",
  sourceRef: "Where the text came from, such as a URL or a file path.",
  scope:
    "A short topic name for the card: letters, digits, -, _, . and /, with single spaces between words, at most 64 characters. A scope of more than one word that reads like an instruction is refused. Default: global.",
  query: "Words to search for, in any language.",
  budgetTokens: "The most tokens of cards to return, from 1 to 8000. Default: 1000.",
  recallScope: "Only cards in this scope, plus global cards. Default: every scope.",
  id: "A card id from brain_recall.",
  lessonText:
    "The lesson: one short statement that holds for any project, with no client names, prices, file paths or other details of this job.",
  sourceIds: "Ids of the cards in this project the lesson comes from, from brain_recall.",
  leftOut: "Short names of what you cut, such as client names or file paths.",
  lessonKind: "fact, preference, event or rule. Default: rule.",
} as const;

/** JSON-RPC error messages (src/mcp/jsonrpc.ts). */
export const MCP_RPC_ERROR_TEXT: Readonly<Record<RpcErrorId, string>> = {
  "parse-error": "Parse error: the message is not valid JSON.",
  "invalid-request": "Invalid request: the message is not a JSON-RPC 2.0 request.",
  "message-too-large": "Message too large: the limit is 1 MiB per message.",
  "method-not-found": "Method not found.",
  "invalid-params": "Invalid params.",
  "unknown-tool": "Unknown tool. Call tools/list to see the tools.",
  internal: "Internal error.",
};

const MCP_EXPECTED_TEXT: Readonly<Record<McpExpected, string>> = {
  string: "a string",
  "whole-number": "a whole number",
  kind: "one of fact, preference, event or rule",
  origin: "one of user_stated, ai_inferred, tool, web, file or agent",
  "string-list": "a list of strings",
};

/** Text of a tool result with isError set. */
export function mcpToolProblemText(problem: McpToolProblem): string {
  switch (problem.code) {
    case "not-found":
      return "No current card has that id. Call brain_recall to find card ids.";
    case "project-variable-unknown":
      return `LOMET_PROJECT is set to ${quotedName(problem.name)}, but there's no project with that name. Nothing was saved, so the card did not go to Me. Ask the user to fix the name; lomet project list shows the names.`;
    case "no-current-project":
      return "There's no current project, so no project lesson was sent to Me. Ask the user to pick a project; lomet project list shows the names.";
    case "secret-project":
      return "This project is secret, so its lessons stay here. Nothing was sent to Me.";
    case "private-word":
      return "This lesson wasn't sent to Me: it contains a private word from this project. Rewrite it without private words, or keep it in this project only.";
    case "sensitive":
      return problem.found === "secret"
        ? "This lesson wasn't sent to Me: it contains what looks like a key or a password. Rewrite it without it, or keep it in this project only."
        : "This lesson wasn't sent to Me: it contains a file path. Rewrite it without file paths, or keep it in this project only.";
    case "lesson-too-long":
      return `This lesson wasn't sent to Me: it is longer than ${String(problem.maxChars)} characters. Rewrite it shorter, or keep it in this project only.`;
    case "discarded-before":
      return "The user discarded this lesson before, so it was not sent to Me again.";
    case "empty-list":
      return `${problem.argument} needs at least one item.`;
    case "too-many-items":
      return `${problem.argument} has more than ${String(problem.maxItems)} items.`;
    case "store-failed":
      return "The memory is busy or could not be written. Nothing was changed. Try again in a moment.";
    case "empty-text":
      return "text is empty. Send the card text.";
    case "invalid-scope":
      return "scope must be a short topic name of 1 to 64 characters: letters, digits, -, _, . and /, with single spaces between words. A scope of more than one word that reads like an instruction is refused. Leave it out to use global.";
    case "empty-query":
      return "query is empty. Send words to search for.";
    case "query-too-long":
      return "query is longer than 1000 characters. Send a shorter query.";
    case "invalid-budget":
      return "budget_tokens must be a whole number from 1 to 8000.";
    case "arguments-not-object":
      return "Tool arguments must be a JSON object.";
    case "missing-argument":
      return `${problem.tool} needs the argument ${problem.argument}.`;
    case "unknown-argument":
      return `${problem.tool} does not take the argument ${safe(problem.argument)}.`;
    case "wrong-type":
      return `${problem.argument} must be ${MCP_EXPECTED_TEXT[problem.expected]}.`;
    case "too-long":
      return `${problem.argument} is longer than ${String(problem.maxChars)} characters.`;
  }
}

/**
 * Where a new card went: Me, or the session's project. A session in no known
 * project writes to Me, so the AI and the user can see that it did.
 */
type McpSavedPlace = "me" | "project";

const MCP_SAVED_IN: Readonly<Record<McpSavedPlace, string>> = {
  me: "in Me, which every project shares",
  project: "in this project",
};

const MCP_SAVED_FOR_REVIEW: Readonly<Record<McpSavedPlace, string>> = {
  me: "Saved in Me for the user to review.",
  project: "Saved in this project for the user to review.",
};

/** Results of the tools that change memory. Ids are ULIDs the server made. */
export const MCP_RESULT_TEXT = {
  saved: (
    factId: string,
    unconfirmed: boolean,
    replacedId: string | null,
    place: McpSavedPlace,
  ): string =>
    [
      `Saved as card ${factId} ${MCP_SAVED_IN[place]}.`,
      ...(unconfirmed ? ["It is marked unconfirmed until the user confirms it."] : []),
      ...(replacedId === null ? [] : [`It replaces card ${replacedId}.`]),
    ].join(" "),
  savedPending: (place: McpSavedPlace): string =>
    `${MCP_SAVED_FOR_REVIEW[place]} It is not used until the user approves it, and you will not see it before then.`,
  correctionPending: (factId: string, place: McpSavedPlace): string =>
    `${MCP_SAVED_FOR_REVIEW[place]} Card ${factId} stays in use until the user approves the change.`,
  // A session in a project corrected a Me
  // card: the new card is the project's, and the Me card is not replaced.
  projectCorrectionSaved: (factId: string, unconfirmed: boolean, meCardId: string): string =>
    [
      `Saved as card ${factId} in this project.`,
      ...(unconfirmed ? ["It is marked unconfirmed until the user confirms it."] : []),
      `Card ${meCardId} belongs to Me, which every project shares, so it was not replaced.`,
    ].join(" "),
  projectCorrectionPending: (meCardId: string): string =>
    `Saved in this project for the user to review. Card ${meCardId} belongs to Me, which every project shares, so it stays in use.`,
  paused: (factId: string): string =>
    `Card ${factId} is paused and will not be used. Nothing was deleted, and the user can resume it.`,
  lessonWaiting:
    "This lesson is waiting for the user to review. Nothing has been added to Me yet. Tell them to run lomet review.",
  lessonSourceAdded:
    "This lesson is already waiting for review, and a new source was added. Nothing has been added to Me yet. Tell them to run lomet review.",
  noMatches: "No memory cards match.",
  matchesHeading: "Memory cards that match, best first:",
  omitted: (count: number): string =>
    `${plural(count, "more matching card", "more matching cards")} did not fit in budget_tokens.`,
} as const;

const MCP_CARD_KIND: Readonly<Record<FactKind, string>> = {
  fact: "fact",
  preference: "preference",
  event: "event",
  rule: "rule",
};

/** The parts of a card the renderer shows. Text values arrive sanitized. */
export interface McpCardFields {
  readonly id: string;
  readonly kind: FactKind;
  readonly pinned: boolean;
  readonly unconfirmed: boolean;
  /**
   * A scope name, or null for a scope stored before scopes had to be plain
   * names (remember.ts isScopeName); that one is not shown.
   */
  readonly scope: string | null;
  readonly origin: Origin;
  readonly firstSeenAt: string;
  readonly lastConfirmedAt: string | null;
}

function mcpCardTags(card: McpCardFields): string {
  return [
    MCP_CARD_KIND[card.kind],
    ...(card.pinned ? ["pinned"] : []),
    ...(card.unconfirmed ? ["unconfirmed"] : []),
  ].join(", ");
}

/**
 * The scope after the tag list, in its own brackets, so it never reads as a
 * tag. A scope name holds no bracket, comma or colon, so it cannot end the
 * brackets or the line's prefix early.
 */
function mcpScopePart(card: McpCardFields, defaultScope: string): string {
  if (card.scope === null) return " [older scope, not shown]";
  return card.scope === defaultScope ? "" : ` [scope ${card.scope}]`;
}

// A user_typed card is unconfirmed only when `lomet remember` saved it with
// no person at the keyboard (memory/trust.ts).
function mcpUnconfirmedWords(card: McpCardFields): string {
  if (!card.unconfirmed) return "no";
  return card.origin === "user_typed"
    ? "yes, a command saved it with no person at the keyboard, and Lomet could not check that the user typed it"
    : "yes, an AI said the user told it, and Lomet could not check this";
}

export const MCP_CARD_TEXT = {
  /** One line of a recall list. `text` is already on one line. */
  line: (card: McpCardFields, text: string, defaultScope: string): string =>
    `- ${card.id} (${mcpCardTags(card)})${mcpScopePart(card, defaultScope)}: ${text}`,
  /** brain_expand: every field the AI may see, then the text. */
  full: (card: McpCardFields, text: string): string =>
    [
      `Card ${card.id}`,
      `Kind: ${MCP_CARD_KIND[card.kind]}`,
      `Scope: ${card.scope ?? "(an older scope, not shown)"}`,
      `Pinned: ${card.pinned ? "yes" : "no"}`,
      `Unconfirmed: ${mcpUnconfirmedWords(card)}`,
      `Origin: ${card.origin}`,
      `First seen: ${card.firstSeenAt}`,
      `Last confirmed: ${card.lastConfirmedAt ?? "never"}`,
      "Text:",
      text,
    ].join("\n"),
} as const;

/**
 * stderr when `lomet mcp` cannot start because this Node lacks what the
 * memory needs. Claude Desktop runs the extension with its own built-in Node
 * by default, and whether that Node has node:sqlite is not verified yet
 * (docs/releasing.md lists it). Wrapped to 80 columns, 3-space indent.
 */
export const MCP_START_FAILED_LINES = {
  // The label of "Use built-in Node.js for MCP" is not verified in Claude Desktop yet
  // (docs/releasing.md lists it).
  "sqlite-unavailable": [
    "Lomet could not start. This Node.js does not include node:sqlite,",
    "   which Lomet needs (Node.js 22.16 or newer).",
    '   If you are in Claude Desktop, try turning off "Use built-in',
    '   Node.js for MCP" in Settings > Extensions > Advanced, and install',
    "   Node.js 22.16 or newer on this computer.",
  ],
  // With the version named: Node 22.13 to
  // 22.15 have node:sqlite without FTS5, so their users read this too.
  "fts5-unavailable": [
    "Lomet could not start. The SQLite in this Node.js has no full-text",
    "   search (FTS5 with trigrams), which Lomet needs (Node.js 22.16 or newer).",
    '   If you are in Claude Desktop, try turning off "Use built-in',
    '   Node.js for MCP" in Settings > Extensions > Advanced, and install',
    "   Node.js 22.16 or newer on this computer.",
  ],
} as const;

/** Lines `lomet mcp` writes to stderr while it serves. Never card text. */
export const MCP_STDERR_TEXT = {
  // Each wrapped to 80 columns (CLI-LOOK), same words.
  viewNotUpdated: [
    "lomet mcp: the markdown view could not be updated. Your memory is not affected.",
    "The view may be out of date until the next change.",
  ].join("\n"),
  internal: [
    "lomet mcp: internal error while handling a message. The server keeps running.",
    ...REPORT_HINT_LINES,
  ].join("\n"),
  // It does not say the saved memory is
  // safe: a COMMIT that fails may or may not have written the change, and
  // doctor keeps no record of this case, so it does not point to doctor.
  // One sentence a line.
  storeClosed: [
    "lomet mcp: a memory change failed and could not be undone.",
    "The server stopped.",
    "To keep using Lomet, reconnect it in your AI tool.",
    "In Claude Code, run /mcp, or start a new session.",
  ].join("\n"),
} as const;

/** `2026-11-26T03:00:00.000Z` as `2026-11-26 03:00 UTC`. */
function utcMinute(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return safe(iso);
  const normalized = new Date(ms).toISOString();
  return `${normalized.slice(0, 10)} ${normalized.slice(11, 16)} UTC`;
}

// ---------------------------------------------------------------- morning card
// The morning card, with HELP_MORNING. A card in the `paused` status reads "set aside" wherever a person
// reads it; the command names and status values stay pause, resume and
// paused. Tenu does not speak here (docs/voice.md).

const OP_TYPE_VERBS: Readonly<Record<OpType, string>> = {
  remember: "saved",
  edit: "edited",
  pause: "set aside",
  resume: "put back",
  approve: "approved",
  reject: "turned down",
  pin: "pinned",
  unpin: "unpinned",
  supersede: "replaced",
  archive: "archived",
  undo: "undid a change to",
  delete: "deleted",
  // Not shown today: only the user confirms a file.
  // "after a delete" so a later morning line cannot read "after deleting a card."
  attest: "confirmed a file after a delete",
  // Not shown today: only the user makes or changes a project.
  project_create: "made a project",
  project_update: "changed a project",
};

const STATUS_WORDS: Readonly<Record<FactStatus, string>> = {
  current: "in use",
  unclear: "unclear",
  pending: "waiting for your approval",
  paused: "set aside",
  rejected: "turned down",
  superseded: "replaced",
  archived: "archived",
};

/** The command that undoes a change, printed whole so it can be copied and run. */
function undoCommand(opId: string): string {
  return `lomet undo ${safe(opId)}`;
}

function changedBy(actor: Exclude<ChangeActor, "user">): string {
  if (actor === "pipe") return PIPE_CHANGED_BY;
  return actor === "system" ? "Lomet" : `AI tool ${safe(actor.slice("ai:".length))}`;
}

function morningItemLines(item: MorningItem): readonly string[] {
  const lines = [
    `${utcMinute(item.at)}  ${changedBy(item.actor)} ${OP_TYPE_VERBS[item.type]} a card.`,
  ];
  const { card } = item;
  if (card.kind === "deleted") lines.push(`  Card ${safe(card.factId)} was deleted later.`);
  if (card.kind === "card") {
    lines.push(`  Card ${safe(card.factId)}, now ${STATUS_WORDS[card.status]}: ${safe(card.text)}`);
    if (
      item.type === "pause" &&
      card.status === "paused" &&
      card.cardKind === "rule" &&
      card.pinned
    ) {
      lines.push("  The AI does not get this pinned rule while it is set aside.");
    }
  }
  switch (item.undo.kind) {
    case "undo-id":
      lines.push(`  Undo: ${undoCommand(item.undo.opId)}`);
      break;
    case "undone":
      lines.push("  You undid this change already.");
      break;
    case "not-undoable":
      lines.push("  This change cannot be undone.");
      break;
  }
  return lines;
}

/**
 * The morning card as stdout lines, at most `shown` items. No lines at all
 * when nothing changed: the card stays quiet. Card text is stripped of
 * control characters.
 */
export function morningCardLines(card: MorningCard, shown: number): readonly string[] {
  const { items } = card;
  if (items.length === 0) return [];
  const lines = [`Changes by Lomet or an AI tool in the last 24 hours: ${String(items.length)}`];
  for (const item of items.slice(0, shown)) lines.push("", ...morningItemLines(item));
  const hidden = items.length - shown;
  if (hidden > 0) {
    lines.push("", `${String(hidden)} more not shown. See them all with \`lomet morning --all\`.`);
  }
  return lines;
}

// ---------------------------------------------------------------- usage page
// The usage page, with HELP_USAGE. Measured counts and test-set results stay in separate
// sections, and the test-set section says where its numbers come from.

const CHANNEL_WORDS: Readonly<
  Record<UseChannel, { readonly via: string; readonly one: string; readonly many: string }>
> = {
  mcp: { via: "over MCP", one: "recall", many: "recalls" },
  hook: { via: "through the hook", one: "send", many: "sends" },
  view: { via: "in the view", one: "send", many: "sends" },
};

function clientUseLine(use: ClientUse): string {
  const words = CHANNEL_WORDS[use.channel];
  return `  ${safe(use.client)} ${words.via}: ${plural(use.sends, words.one, words.many)}, ${plural(use.cardsSent, "card", "cards")} sent, last ${utcMinute(use.lastUsedAt)}`;
}

const HOOK_SOURCE_WORDS: Readonly<Record<HookSource, string>> = {
  compact: "after compaction",
  startup: "at startup",
  resume: "on resume",
  clear: "after clear",
};

function hookRunsLines(runs: HookSourceRuns): readonly string[] {
  const label = `  ${HOOK_SOURCE_WORDS[runs.source]}:`;
  if (runs.last === null) return [`${label} not run yet`];
  const last =
    runs.last.outcome === "ok"
      ? `last ${utcMinute(runs.last.at)}, worked`
      : `last ${utcMinute(runs.last.at)}, failed (${safe(runs.last.errorCode)})`;
  const counts = `${label} ${String(runs.ok)} worked, ${String(runs.failed)} failed,`;
  const line = `${counts} ${last}`;
  // Past 80 columns (a failed run), the last run goes under the counts, as
  // the Cards line does.
  return line.length <= 80 ? [line] : [counts, `${" ".repeat(label.length + 1)}${last}`];
}

const EVAL_PROBLEM_WORDS: Readonly<Record<EvalSectionProblem, string>> = {
  unreadable: "the file could not be read",
  "not-a-file": "it is not a file",
  "too-large": "the file is too large",
  "not-utf8": "the file is not UTF-8 text",
  "not-json": "the file is not JSON",
  "wrong-shape": "the file is not a Lomet test set results file",
};

function evalScoreLine(score: EvalRetrieverScore): string {
  const role =
    score.role === "claim-baseline" ? " (baseline)" : score.role === "floor" ? " (floor only)" : "";
  const recall =
    score.sessionRecall5 === null
      ? "no score"
      : `session Recall@5 ${(score.sessionRecall5 * 100).toFixed(1)}%`;
  return `  ${safe(score.retriever)}${role}: ${recall} over ${plural(score.scored, "question", "questions")}`;
}

/**
 * Only the eval harness writes the results file, and it is not shipped, so
 * a missing file says nothing to a user: the section is left out.
 */
function evalSectionLines(section: EvalSection): readonly string[] {
  switch (section.kind) {
    case "missing":
      return [];
    case "invalid":
      return [
        `Lomet could not use the test set results in ${safe(section.path)}: ${EVAL_PROBLEM_WORDS[section.problem]}.`,
      ];
    case "results": {
      const { results } = section;
      return [
        // One sentence a line, so it fits 80 columns.
        "These numbers come from the LongMemEval-cleaned test set, retrieval only.",
        "They do not measure your own use.",
        `Run ${utcMinute(results.generatedAt)}, data sha256 ${results.datasetSha256.slice(0, 12)}.`,
        ...results.scores.map(evalScoreLine),
      ];
    }
  }
}

/** The usage page as stdout lines. Client names and file text are stripped of control characters. */
export function usagePageLines(page: UsagePage): readonly string[] {
  const { measured } = page;
  const cards = measured.cardsByStatus;
  const evalLines = evalSectionLines(page.evalSection);
  return [
    "Lomet usage",
    `Data folder: ${safe(page.dataDir)}`,
    "",
    "Measured on this machine",
    // Two lines, so the list fits in 80 columns; the second lines up after "Cards: ".
    `Cards: ${String(cards.current)} in use, ${String(cards.pending)} waiting for your approval, ${String(cards.unclear)} unclear, ${String(cards.paused)} set aside,`,
    `       ${String(cards.rejected)} turned down, ${String(cards.superseded)} replaced, ${String(cards.archived)} archived`,
    `Pinned rules in use: ${String(measured.pinnedRules)}`,
    "AI tools:",
    ...(measured.clients.length === 0
      ? ["  No AI tool has been sent a card yet."]
      : measured.clients.map(clientUseLine)),
    "Hook runs:",
    ...measured.hookRuns.flatMap(hookRunsLines),
    ...(evalLines.length === 0 ? [] : ["", "From the test set, not from your use", ...evalLines]),
  ];
}

// ---------------------------------------------------------------- viewer
// `lomet view`, `lomet where`, `lomet changes` and `lomet doctor`, with their
// help. They are terminal pages for
// the user. Card text is stripped of control characters. Tenu does not
// speak here (docs/voice.md).

// Lomet has no sync, so the line names no sync setting.
const ON_THIS_MACHINE_LINE = "Stored on this machine only.";

const SHORT_ORIGIN_WORDS: Readonly<Record<Origin, string>> = {
  user_typed: "you typed it",
  user_stated: "the AI says you said it",
  ai_inferred: "the AI inferred it",
  tool: "from a tool",
  web: "from the web",
  file: "from a file",
  agent: "from another agent",
  // As in ORIGIN_WORDS: any program that can write the view's files makes the same change.
  markdown_edit: "a change in the markdown view",
};

function moreLine(hidden: number, command: string): readonly string[] {
  return hidden > 0
    ? [`  ${String(hidden)} more not shown. See them all with \`lomet ${command} --all\`.`]
    : [];
}

function cardTags(card: Fact): string {
  const tags: string[] = [MCP_CARD_KIND[card.kind]];
  if (card.pinned) tags.push("pinned");
  if (card.label === "unconfirmed") tags.push("unconfirmed");
  return tags.join(", ");
}

function viewerCardLine(card: Fact): string {
  return `  ${safe(card.id)}  ${cardTags(card)}: ${safe(card.text)}`;
}

const SHORT_ADDED_BY_AI = "added by AI";

function waitingCardLine(card: Fact, fromPipe: boolean): string {
  const origin = fromPipe ? SHORT_ADDED_BY_AI : SHORT_ORIGIN_WORDS[card.origin];
  return `  ${safe(card.id)}  ${cardTags(card)}, ${STATUS_WORDS[card.status]}, ${origin}: ${safe(card.text)}`;
}

function cardSection(
  heading: string,
  cards: readonly Fact[],
  shown: number,
  line: (card: Fact) => string,
): readonly string[] {
  return [
    `${heading}: ${String(cards.length)}`,
    ...(cards.length === 0 ? ["  None."] : cards.slice(0, shown).map(line)),
    ...moreLine(cards.length - shown, "view"),
  ];
}

/** A set-aside card is sent nowhere: not at session start, not over MCP, not after compaction. */
function aiSetAsideLines(count: number): readonly [string, string] {
  return [
    `An AI tool set aside ${plural(count, "pinned rule", "pinned rules")}.`,
    count === 1
      ? "The AI does not get it until you put it back."
      : "The AI does not get them until you put them back.",
  ];
}

/** `lomet view`, at most `shown` cards per section. */
export function viewerLines(page: ViewerPage, shown: number): readonly string[] {
  const { screen } = page;
  const notices: string[] = [];
  if (screen.pendingPurge !== undefined) {
    notices.push("A delete is not finished. Run `lomet doctor` to see what is left.");
  }
  if (screen.aiPausedRules.length > 0) {
    const [setAside, notSent] = aiSetAsideLines(screen.aiPausedRules.length);
    notices.push(setAside, `${notSent} See \`lomet doctor\`.`);
  }
  const { rejected, superseded, archived } = screen.notInUse;
  return [
    "Lomet memory",
    `Data folder: ${safe(page.dataDir)}`,
    ON_THIS_MACHINE_LINE,
    ...(notices.length === 0 ? [] : ["", ...notices]),
    "",
    ...cardSection("In use", screen.inUse, shown, viewerCardLine),
    "",
    ...cardSection("Waiting for you, not sent to the AI", screen.waiting, shown, (card) =>
      waitingCardLine(card, screen.waitingFromPipe.has(card.id)),
    ),
    ...(screen.waiting.length === 0 ? [] : ["  Answer them with `lomet ask --all`."]),
    "",
    ...cardSection("Set aside, not sent to the AI", screen.paused, shown, viewerCardLine),
    "",
    `Not in use: ${String(rejected)} turned down, ${String(superseded)} replaced, ${String(archived)} archived`,
    "",
    "Hook runs:",
    ...screen.hooks.flatMap(hookRunsLines),
    ...(screen.elsewhere.cards === 0
      ? []
      : ["", ...hiddenElsewhereLines(screen.elsewhere, "view")]),
  ];
}

function sendLine(send: CardSend): string {
  const words = CHANNEL_WORDS[send.channel];
  return `    ${safe(send.client)} ${words.via}: ${plural(send.times, "time", "times")}, last ${utcMinute(send.lastAt)}`;
}

function sentCardLines(card: CardSends): readonly string[] {
  return [
    `  ${safe(card.factId)}  ${MCP_CARD_KIND[card.kind]}, ${STATUS_WORDS[card.status]}: ${safe(card.text)}`,
    ...card.sends.map(sendLine),
  ];
}

function viewPlaceLine(view: WherePage["view"]): string {
  switch (view.kind) {
    case "on":
      return `Markdown view: ${safe(view.path)}`;
    case "off":
      return "Markdown view: off";
    case "unknown":
      return "Markdown view: unknown, config.toml could not be used. Run `lomet doctor`.";
  }
}

/** `lomet where`, at most `shown` cards. */
export function whereLines(page: WherePage, shown: number): readonly string[] {
  const { cards, neverSent } = page.sent;
  return [
    ON_THIS_MACHINE_LINE,
    "Lomet sends nothing over the network.",
    "An AI tool sends the cards it is given to its own service.",
    `Data folder: ${safe(page.dataDir)}`,
    `Database: ${safe(page.databasePath)}`,
    viewPlaceLine(page.view),
    `Backups folder: ${safe(page.backupsPath)}`,
    "",
    `Cards sent to an AI tool: ${String(cards.length)}`,
    ...(cards.length === 0
      ? ["  No AI tool has been sent a card yet."]
      : cards.slice(0, shown).flatMap(sentCardLines)),
    ...moreLine(cards.length - shown, "where"),
    `Cards never sent to an AI tool: ${String(neverSent)}`,
  ];
}

/**
 * `lomet changes`, at most `shown` items, newest first. `attested` are the
 * files the user confirmed after a delete (`attest` ops), newest first, with
 * OS paths: the only changes of the user's own listed here, and only by path.
 */
export function changesLines(
  items: readonly MorningItem[],
  shown: number,
  attested: readonly AttestedFile[] = [],
): readonly string[] {
  const ownLine =
    attested.length === 0
      ? "Changes you make yourself are not listed here."
      : "Of your own changes, only files you confirmed after a delete are listed.";
  const lines =
    items.length === 0
      ? ["No changes by Lomet or an AI tool yet.", ownLine]
      : [`Changes by Lomet or an AI tool: ${String(items.length)}`, ownLine];
  for (const item of items.slice(0, shown)) lines.push("", ...morningItemLines(item));
  const hidden = items.length - shown;
  if (hidden > 0) {
    lines.push("", `${String(hidden)} more not shown. See them all with \`lomet changes --all\`.`);
  }
  if (attested.length > 0) {
    lines.push("", `Files you confirmed after a delete: ${String(attested.length)}`);
    for (const file of attested.slice(0, shown)) {
      lines.push(
        "",
        `${utcMinute(file.at)}  You confirmed this file no longer has the deleted text:`,
        // A later card delete can clear the op's path (purge.ts scrubs any
        // op whose payload names the card's id); the op is still listed.
        file.path === null
          ? file.missingPath === "not-kept"
            ? "  (path not kept)"
            : "  (path removed by a delete)"
          : `  ${shownFilePath(file.path)}`,
        "  This change cannot be undone.",
      );
    }
    const hiddenFiles = attested.length - shown;
    if (hiddenFiles > 0) {
      lines.push(
        "",
        `${String(hiddenFiles)} more not shown. See them all with \`lomet changes --all\`.`,
      );
    }
  }
  return lines;
}

// ---------------------------------------------------------------- doctor

const DOCTOR_LEVEL_WORDS: Readonly<Record<DoctorLevel, string>> = {
  ok: "ok",
  note: "note",
  warn: "warn",
  fail: "fail",
};

const DOCTOR_INDENT = "      ";

// What a failed SessionStart run meant for that session, per source. The hook
// sends nothing when it fails (docs/claude-code-hooks.md).
const HOOK_FAILED_EFFECT: Readonly<Record<HookSource, string>> = {
  compact: "The AI went on after compaction without your pinned rules.",
  startup: "That session started without your pinned rules.",
  resume: "That session resumed without your pinned rules.",
  clear: "After clear, that session went on without your pinned rules.",
};

/**
 * `pinnedRules` is the count now. hook_runs does not keep the count at the
 * time of the run, so with no pinned rules now the effect line is left out,
 * even if there were some then.
 */
function hookHealthText(health: HookHealth, pinnedRules: number): readonly string[] {
  const label = `Hook ${HOOK_SOURCE_WORDS[health.source]}`;
  const { last, lastFailure } = health;
  if (last === null) return [`${label}: not run yet.`];
  const counts = `${String(health.ok)} worked, ${String(health.failed)} failed.`;
  // The run, its outcome and the counts are wrapped to 80 columns after the
  // level word; the effect and an earlier failure are each on their own line.
  if (last.outcome === "error") {
    return [
      `${label}: the last run, ${utcMinute(last.at)},`,
      `failed (${safe(last.errorCode)}). ${counts}`,
      ...(pinnedRules === 0 ? [] : [HOOK_FAILED_EFFECT[health.source]]),
    ];
  }
  return [
    `${label}: the last run, ${utcMinute(last.at)}, worked.`,
    counts,
    ...(lastFailure === null
      ? []
      : [`Last failure ${utcMinute(lastFailure.at)} (${safe(lastFailure.errorCode)}).`]),
  ];
}

function purgeText(purge: PurgeCheck): readonly string[] {
  switch (purge.kind) {
    case "none":
      return ["No delete is waiting to finish."];
    case "finished":
      return [
        "Finished an earlier delete.",
        "Its text is gone from brain.db and the markdown view.",
        "Copies of brain.db made before it may still hold the text.",
      ];
    case "not-finished": {
      const view = !purge.viewLeft
        ? "done"
        : purge.viewOff
          ? "off"
          : purge.configFailed
            ? "config"
            : purge.writeFailed
              ? "write"
              : "done";
      return [
        "A delete is still not finished. Still left:",
        ...deleteLeftLines(
          {
            view,
            editedFiles: purge.editedFiles,
            pageFiles: purge.pageFiles,
            uncheckedFiles: purge.uncheckedFiles,
            concurrent: purge.concurrent,
            checkpoint: purge.checkpointLeft,
            // Doctor does not know whether a confirm left the checkpoint.
            logHolds: "text",
            configPath: purge.configPath,
          },
          {
            step: "Run `lomet doctor` again",
            alone: "Run `lomet doctor` again to finish the delete.",
          },
        ),
      ];
    }
  }
}

// The card first, as on the morning card; who set it aside on a line of its
// own, since id, client and time alone fill 80 columns.
function pausedRuleLines(rule: AiPausedRule): readonly string[] {
  return [
    `Card ${safe(rule.factId)}: ${safe(rule.text)}`,
    `Set aside by ${safe(rule.client)} ${utcMinute(rule.pausedAt)}.`,
    rule.undoOpId === null
      ? `No undo for this one. Run \`lomet resume ${safe(rule.factId)}\`.`
      : `Undo: ${undoCommand(rule.undoOpId)}`,
  ];
}

// One sentence a line, so it fits 80 columns after the level word.
function promptsLines(summary: RecentPromptsSummary): readonly string[] {
  if (summary.count === 0) return ["Recent prompts kept for the quote check: none."];
  return [
    `Recent prompts kept for the quote check: ${String(summary.count)}.`,
    ...(summary.oldestAt === null ? [] : [`The oldest is from ${utcMinute(summary.oldestAt)}.`]),
    "Each is removed 24 hours after it was recorded.",
  ];
}

/** Permission bits as `chmod` writes them: 0o755 as `0755`. */
function octalMode(mode: number): string {
  return mode.toString(8).padStart(4, "0");
}

function findingText(finding: DoctorFinding): readonly string[] {
  switch (finding.subject) {
    case "node":
      if (finding.version === undefined) return ["Lomet could not tell which Node this is."];
      return finding.level === "ok"
        ? [`Node ${safe(finding.version)}.`]
        : [
            `Node ${safe(finding.version)} is older than 22.16, which Lomet memory needs. Update Node.`,
          ];
    // Wrapped to 80 columns after the level word, same words.
    case "sqlite-unavailable":
      return [
        "This Node has no node:sqlite, so Lomet memory cannot run.",
        "Use Node.js 22.16 or newer.",
      ];
    case "fts5-unavailable":
      return [
        "This Node's SQLite has no full-text search, so Lomet memory cannot run.",
        "Update to Node.js 22.16 or newer.",
      ];
    case "sqlite":
      return [`SQLite ${safe(finding.version)}, with full-text and trigram search.`];
    case "thai": {
      const icu = finding.icuVersion === null ? "ICU" : `ICU ${safe(finding.icuVersion)}`;
      return finding.thai === "icu"
        ? [`${icu} splits Thai text into words for search.`]
        : [
            // Wrapped to 80 columns after the level word, same words.
            "Thai word splitting is not available:",
            `this Node's ${icu} has no Thai data.`,
            "Thai search uses the trigram index only and finds less.",
            "Use a Node built with full ICU.",
          ];
    }
    case "store-failed":
      return toolErrorLines(finding.error);
    case "schema":
      return finding.version === finding.latest
        ? [`Memory schema version ${String(finding.version)}, the latest.`]
        : [
            `Memory schema version ${String(finding.version)}; this Lomet knows ${String(finding.latest)}.`,
          ];
    case "config": {
      // The view path on its own line, as in `lomet where`: both paths on
      // one line run past 80 columns.
      const configPath = safe(finding.configPath);
      return finding.viewPath === null
        ? [`${configPath}: the markdown view is off.`]
        : [`${configPath}: the markdown view is on.`, `Markdown view: ${safe(finding.viewPath)}`];
    }
    case "config-failed":
      return toolErrorLines(finding.error);
    case "hooks-never-ran":
      return [
        "No Lomet hook has run yet, so no pinned rules were sent",
        "at session start or after compaction.",
        "To connect Claude Code, run `lomet install claude-code`.",
      ];
    case "hook":
      return hookHealthText(finding.health, finding.pinnedRules);
    case "hook-errors-log":
      return ["The last hook failure Lomet could not record in the database:", safe(finding.line)];
    case "hook-errors-log-unreadable":
    case "data-dir-unreadable":
    case "view-key-unreadable":
      return [`Lomet could not read ${safe(finding.path)}.`];
    // The path on its own line: with it in the sentence, a typical data dir
    // runs past 80 columns.
    case "view-key-open":
      // Name the file, not "this file".
      return finding.narrowed
        ? [
            `Other users on this machine could open the view check key (mode ${octalMode(finding.mode)}):`,
            safe(finding.path),
            "Lomet made it private.",
          ]
        : [
            `Other users on this machine can open the view check key (mode ${octalMode(finding.mode)}):`,
            safe(finding.path),
            finding.shellPath === null
              ? "To make it private, run `chmod 600` on it."
              : `To make it private, run \`chmod 600 ${safe(finding.shellPath)}\`.`,
          ];
    // One sentence a line so it fits 80 columns.
    // The path is a shell word that doctor.ts quoted; without one, "on it".
    case "data-dir-open":
      return [
        `Other users on this machine can open the data folder (mode ${octalMode(finding.mode)}).`,
        "Lomet does not change folders that already existed.",
        finding.shellPath === null
          ? "To make it private, run `chmod 700` on it."
          : `To make it private, run \`chmod 700 ${safe(finding.shellPath)}\`.`,
      ];
    case "recent-prompts":
      return promptsLines(finding.summary);
    case "purge":
      return purgeText(finding.purge);
    case "purge-gate-cleared":
      // One sentence a line, so it fits 80 columns after the level word.
      return [
        `${utcMinute(finding.at)}: Lomet found a delete guard left open and closed it.`,
        "This is a Lomet bug.",
        ...REPORT_HINT_LINES,
      ];
    case "ai-paused-rules":
      return [...aiSetAsideLines(finding.rules.length), ...finding.rules.flatMap(pausedRuleLines)];
    case "project-folder-missing": {
      const variable = `LOMET_PROJECT=${commandName(finding.name)}`;
      // One sentence a line, so it fits 80 columns after the level word.
      return [
        `The folder of project ${quotedName(finding.name)}${finding.secret ? " [secret]" : ""} is missing:`,
        safe(finding.folder),
        "An AI session in a folder of no project saves its cards to Me.",
        ...(finding.secret
          ? [
              `Move the folder back. Set ${variable} when you work on it,`,
              "so an AI outside its folder saves nothing.",
            ]
          : [`Move the folder back, or set ${variable} when you work on it.`]),
      ];
    }
  }
}

function doctorSummary(findings: readonly DoctorFinding[]): string {
  const problems = findings.filter((finding) => finding.level === "fail").length;
  const warnings = findings.filter((finding) => finding.level === "warn").length;
  if (problems === 0) {
    return warnings === 0
      ? "No problems found."
      : `No problems found. ${plural(warnings, "warning", "warnings")}.`;
  }
  const warned = warnings === 0 ? "" : ` and ${plural(warnings, "warning", "warnings")}`;
  return `Found ${plural(problems, "problem", "problems")}${warned}. See the lines marked fail.`;
}

/** `lomet doctor`: one block per finding, its level word first, then a summary line. */
export function doctorLines(report: DoctorReport): readonly string[] {
  const lines = ["Lomet doctor", `Data folder: ${safe(report.dataDir)}`, ""];
  for (const finding of report.findings) {
    const [first = "", ...rest] = findingText(finding);
    lines.push(`${DOCTOR_LEVEL_WORDS[finding.level].padEnd(4)}  ${first}`);
    for (const line of rest) lines.push(`${DOCTOR_INDENT}${line}`);
  }
  lines.push("", doctorSummary(report.findings));
  return lines;
}

// ---------------------------------------------------------------- projects
// `lomet project` and `lomet now` (memory-design section 9). Words a person reads here: Me,
// project, secret, private words, card, lesson, "AI sees", "AI can't see".
// A line that continues a message is indented three spaces.

const PROJECT_INDENT = "   ";

/** A project name or a typed word, safe to print on one line. */
function safeName(name: string): string {
  return stripInvisibleCharacters(safe(name));
}

/** A name in double quotes, escaped as JSON, so it can be told apart from the words around it. */
function quotedName(name: string): string {
  return JSON.stringify(safeName(name));
}

// A shell reads these inside double quotes; cmd.exe also expands `%NAME%`.
const SHELL_ACTIVE = /[$`\\"!%]/u;

/**
 * A project name inside a command the reader may copy and run. A name with
 * a character a shell acts on inside double quotes is not echoed into the
 * command: the line then shows a placeholder to fill in by hand.
 */
function commandName(name: string): string {
  const shown = safeName(name);
  return SHELL_ACTIVE.test(shown) ? '"<name>"' : `"${shown}"`;
}

const FIRST_PROJECT_HINT = `${PROJECT_INDENT}To make your first project, go to your work folder and run: lomet project`;

/**
 * stderr at a terminal when LOMET_PROJECT names a secret project and the
 * folder is outside it (section 10): the same shape as the lines below.
 * Outside a terminal the lines below are used instead, so a pipe cannot
 * tell a secret project's name from a name that is no project.
 */
export function projectEnvSecretOutsideLines(
  name: string,
  access: "read" | "write",
): readonly string[] {
  return [
    `LOMET_PROJECT is set to ${quotedName(name)}, a secret project, but this folder is outside it.`,
    access === "read"
      ? `${PROJECT_INDENT}AI can still see cards from Me only.`
      : `${PROJECT_INDENT}Nothing was saved, so the card did not go to Me by mistake.`,
    `${PROJECT_INDENT}Open the project's folder, or see your projects: lomet project list`,
  ];
}

/**
 * stderr when LOMET_PROJECT names no project. A "read" still runs, on Me only;
 * a "write" was refused. Only the second line differs.
 */
export function projectEnvUnknownLines(
  name: string,
  access: "read" | "write" = "read",
): readonly string[] {
  return [
    `LOMET_PROJECT is set to ${quotedName(name)}, but there's no project with that name.`,
    access === "read"
      ? `${PROJECT_INDENT}AI can still see cards from Me only.`
      : `${PROJECT_INDENT}Nothing was saved, so the card did not go to Me by mistake.`,
    `${PROJECT_INDENT}Fix the name, or see your projects: lomet project list`,
  ];
}

/**
 * stderr of a project command that did nothing. With "asking-again" the lines
 * lead a repeated question instead, so they give no command to run.
 */
export function projectRefusalLines(
  refusal: ProjectRefusal,
  after: "exit" | "asking-again" = "exit",
): readonly string[] {
  switch (refusal.kind) {
    case "name-taken":
      return [
        `A project named ${quotedName(refusal.name)} already exists.`,
        `${PROJECT_INDENT}Pick another name, or see your projects: lomet project list`,
      ];
    case "folder-taken":
      return [
        `This folder already belongs to ${safeName(refusal.name)}. Nothing changed.`,
        `${PROJECT_INDENT}See what AI sees: lomet now`,
      ];
    case "needs-name":
      return [
        "A project needs a name.",
        after === "asking-again"
          ? `${PROJECT_INDENT}Type one, or press Ctrl+C to stop.`
          : `${PROJECT_INDENT}Give it a name: lomet project create "<name>"`,
      ];
    case "private-word-too-short":
      return [
        `${quotedName(refusal.word)} is too short to be a private word (2 characters or more).`,
        `${PROJECT_INDENT}Short words would block almost every lesson.`,
        ...(after === "asking-again"
          ? []
          : [`${PROJECT_INDENT}Use a word of 2 characters or more, or omit --private.`]),
      ];
    case "not-interactive":
      return [
        "lomet project asks questions, but this isn't an interactive terminal.",
        `${PROJECT_INDENT}Run it in a terminal: lomet project`,
      ];
    case "no-such-project":
      // Without a person at the
      // keyboard the next line names and counts nothing, the same for any name.
      return [
        `There's no project called ${quotedName(refusal.name)}.`,
        refusal.projects.kind === "not-named"
          ? `${PROJECT_INDENT}See your projects: lomet project list`
          : refusal.projects.names.length === 0
            ? // No project to list yet
              FIRST_PROJECT_HINT
            : `${PROJECT_INDENT}Your projects: ${refusal.projects.names.map(safeName).join(", ")}`,
      ];
    case "needs-keyboard":
      return [
        "Making a project needs you at the keyboard. Nothing was made.",
        `${PROJECT_INDENT}Run this in a terminal: lomet project create "<name>"`,
      ];
    case "change-needs-keyboard":
      return refusal.command === "secret"
        ? [
            "lomet project secret asks questions, but this isn't an interactive",
            `${PROJECT_INDENT}terminal. Run it in a terminal:`,
            `${PROJECT_INDENT}lomet project secret ${commandName(refusal.name)}`,
          ]
        : [
            "lomet project not-secret asks questions, but this isn't an",
            `${PROJECT_INDENT}interactive terminal. Run it in a terminal:`,
            `${PROJECT_INDENT}lomet project not-secret ${commandName(refusal.name)}`,
          ];
    case "needs-project-name":
      return [
        "A project needs a name.",
        `${PROJECT_INDENT}Give it a name: lomet project ${refusal.command} "<name>"`,
      ];
    case "already":
      return [
        refusal.secret
          ? `${safeName(refusal.name)} is already secret. Nothing changed.`
          : `${safeName(refusal.name)} is not secret. Nothing changed.`,
        `${PROJECT_INDENT}See what AI sees now: lomet now`,
      ];
    case "lessons-changed":
      return [
        `The lessons in Me from ${safeName(refusal.name)} changed while you were deciding. Nothing changed.`,
        `${PROJECT_INDENT}To see them again, run: lomet project secret ${commandName(refusal.name)}`,
      ];
    case "confirm-refused":
      return confirmRefusalLines(refusal.refusal, refusal.action);
    case "stopped-change":
      return [
        "Stopped. Nothing changed.",
        `${PROJECT_INDENT}To start again, run: lomet project ${refusal.command} ${commandName(refusal.name)}`,
      ];
    case "folder-missing":
      return [
        `There's no folder at ${safeName(refusal.path)}. Nothing changed.`,
        `${PROJECT_INDENT}Check the path, or go to your work folder and run: lomet project`,
      ];
    case "stopped":
      return ["Stopped. Nothing changed.", `${PROJECT_INDENT}To start again, run: lomet project`];
  }
}

/** The first lines of `lomet project`; `folder` has `~` for the home folder. */
export function projectIntroLines(folder: string): readonly string[] {
  return [`New project in ${safeName(folder)}`, ""];
}

/**
 * The name question, after `lead` (the intro, or why it is asked again).
 * The answer is typed after `> `. Without a default name there is nothing
 * to press Enter for.
 */
export function projectNamePrompt(lead: readonly string[], defaultName: string | null): string {
  return [
    ...lead,
    defaultName === null
      ? // A folder with no name to offer
        "Name:"
      : `Name (press Enter for ${quotedName(defaultName)}):`,
    "> ",
  ].join("\n");
}

export function projectSecretPrompt(): string {
  return [
    "",
    "Is this project secret?",
    `${PROJECT_INDENT}A secret project keeps everything inside it. It never sends`,
    `${PROJECT_INDENT}lessons to Me, and AI in other projects can't see it.`,
    `${PROJECT_INDENT}[y] yes, secret   [n] no   (default: n)`,
    "> ",
  ].join("\n");
}

/** The private words question; `again` says why it is asked again, when it is. */
export function projectPrivateWordsPrompt(again: readonly string[]): string {
  return [
    "",
    ...(again.length === 0 ? [] : [...again, ""]),
    "Private words (optional)",
    `${PROJECT_INDENT}Words to keep out of lessons for Me, like the client's name.`,
    `${PROJECT_INDENT}Lomet refuses a lesson that contains one as an exact whole word,`,
    `${PROJECT_INDENT}whatever its case. Other spellings get past it, so read each lesson.`,
    `${PROJECT_INDENT}Separate with commas, or press Enter to skip.`,
    "> ",
  ].join("\n");
}

/** stdout after a project is made, by the questions or by `lomet project create`. */
export function projectCreatedLines(created: {
  readonly name: string;
  readonly secret: boolean;
  /** The words kept, the project's name among them. */
  readonly privateWordCount: number;
}): readonly string[] {
  const name = safeName(created.name);
  if (created.secret) {
    return [
      `Done. ${name} is ready [secret].`,
      `${PROJECT_INDENT}Nothing from it goes to Me, and AI in other projects can't see it.`,
      `${PROJECT_INDENT}See what AI sees now: lomet now`,
    ];
  }
  return [
    `Done. ${name} is ready.`,
    `${PROJECT_INDENT}Lessons from it can go to Me, but only after you approve them.`,
    `${PROJECT_INDENT}Private words: ${String(created.privateWordCount)} (the project name is always included)`,
    `${PROJECT_INDENT}See what AI sees now: lomet now`,
  ];
}

/**
 * stdout of `lomet project list`: one line per project, by name. Without a
 * person at the keyboard the caller leaves secret projects out, and nothing
 * here says so: an empty list reads the same whether or not any exist.
 */
export function projectListLines(
  projects: readonly ShownProject[],
  reader: "terminal" | "not-at-keyboard",
): readonly string[] {
  if (projects.length === 0) {
    return reader === "terminal"
      ? // At a terminal, say how to make the first one
        ["No projects yet.", FIRST_PROJECT_HINT]
      : [
          "No projects to show here.",
          `${PROJECT_INDENT}Run this in a terminal: lomet project list`,
        ];
  }
  return projects.map(
    (project) =>
      `${safeName(project.name)}${project.secret ? " [secret]" : ""}${
        project.folder === null ? "" : `  ${safeName(project.folder)}`
      }`,
  );
}

// `lomet project secret` and `not-secret`.

/** The keys of `lomet project secret`: r, k and c with lessons in Me, y and c without. */
function makeSecretKeysLine(lessonsInMe: number): string {
  if (lessonsInMe === 0) return `${PROJECT_INDENT}[y] yes, secret   [c] cancel`;
  return lessonsInMe === 1
    ? `${PROJECT_INDENT}[r] remove it from Me   [k] keep it in Me   [c] cancel`
    : `${PROJECT_INDENT}[r] remove them from Me   [k] keep them in Me   [c] cancel`;
}

/** The lessons waiting for Me from the project, which making it secret cancels; none says nothing. */
function waitingCancelledLines(waiting: number, when: "will" | "done"): readonly string[] {
  if (waiting === 0) return [];
  const verb = when === "will" ? "will be" : waiting === 1 ? "was" : "were";
  return [
    `${PROJECT_INDENT}${plural(waiting, "lesson", "lessons")} waiting for Me from this project ${verb} canceled.`,
  ];
}

/**
 * The question of `lomet project secret`: every lesson in Me learned from
 * the project, each wrapped at 80 columns with a 3-space indent, or what a
 * secret project means when there is none.
 */
export function projectMakeSecretPrompt(plan: MakeSecretPlan): string {
  const { lessonsInMe, waiting } = plan;
  const body =
    lessonsInMe.length === 0
      ? [
          `${PROJECT_INDENT}A secret project keeps everything inside it. It never sends`,
          `${PROJECT_INDENT}lessons to Me, and AI in other projects can't see it.`,
        ]
      : [
          `${PROJECT_INDENT}Me has ${plural(lessonsInMe.length, "lesson", "lessons")} learned from this project:`,
          ...lessonsInMe.flatMap((lesson, index) =>
            wrappedLines(
              `${String(index + 1)}. "${oneLine(lesson.text, Number.POSITIVE_INFINITY)}"`,
              PROJECT_INDENT,
              Number.POSITIVE_INFINITY,
            ),
          ),
        ];
  return [
    `Make ${safeName(plan.project.name)} secret?`,
    ...body,
    ...waitingCancelledLines(waiting, "will"),
    makeSecretKeysLine(lessonsInMe.length),
    "> ",
  ].join("\n");
}

/** The keys of `lomet project secret` again, after a key that is none of them. */
export function projectMakeSecretKeyAgainPrompt(lessonsInMe: number): string {
  return [
    lessonsInMe === 0 ? "That's not a key. Use y or c." : "That's not a key. Use r, k, or c.",
    makeSecretKeysLine(lessonsInMe),
    "> ",
  ].join("\n");
}

/** After `lomet project secret`. */
export function projectMadeSecretLines(made: {
  readonly project: { readonly name: string };
  readonly removed: number;
  readonly kept: number;
  readonly cancelled: number;
}): readonly string[] {
  const { removed, kept } = made;
  const removedLines =
    removed === 0
      ? []
      : [`${PROJECT_INDENT}${plural(removed, "lesson was", "lessons were")} removed from Me.`];
  const keptLines =
    kept === 0
      ? []
      : kept === 1
        ? // "It ... it" for one lesson
          [
            `${PROJECT_INDENT}1 lesson was kept in Me. It still shows this project`,
            `${PROJECT_INDENT}as where it came from.`,
          ]
        : [
            `${PROJECT_INDENT}${String(kept)} lessons were kept in Me. They still show this project`,
            `${PROJECT_INDENT}as where they came from.`,
          ];
  // "Nothing more" when kept lessons from it are still in Me.
  const nothingLines =
    kept === 0
      ? [`${PROJECT_INDENT}Nothing from it goes to Me, and AI in other projects can't see it.`]
      : [
          `${PROJECT_INDENT}Nothing more from it goes to Me, and AI in other projects`,
          `${PROJECT_INDENT}can't see it.`,
        ];
  return [
    `Done. ${safeName(made.project.name)} is now secret.`,
    ...removedLines,
    ...keptLines,
    ...waitingCancelledLines(made.cancelled, "done"),
    ...nothingLines,
    `${PROJECT_INDENT}See what AI sees now: lomet now`,
  ];
}

/** After `lomet project not-secret`. */
export function projectMadeNotSecretLines(projectName: string): readonly string[] {
  return [
    `Done. ${safeName(projectName)} is not secret anymore.`,
    `${PROJECT_INDENT}Lomet can suggest lessons from it for Me, after you approve them.`,
    `${PROJECT_INDENT}See what AI sees now: lomet now`,
  ];
}

/** "24 cards", "1 card", and "no cards" for none. */
function cardCount(count: number): string {
  return count === 0 ? "no cards" : plural(count, "card", "cards");
}

/** " (2 secret)"; nothing for none, or where secret projects are not counted (null). */
function secretNote(secretCount: number | null): string {
  return secretCount === null || secretCount === 0 ? "" : ` (${String(secretCount)} secret)`;
}

const NOW_NOTHING_HIDDEN = "AI can't see: nothing else yet";
// There is no `lomet import` yet. Once there is, "AI sees: no cards yet"
// should be followed by
// "   To add your old memory, run: lomet import".
const NOW_NO_CARDS = "AI sees: no cards yet";

/** stdout of `lomet now` in a terminal, with the lessons waiting for Me when there are any. */
export function nowLines(status: NowStatus): readonly string[] {
  return [
    ...nowLayerLines(status),
    ...savesToMeLines(status),
    ...addedByAiNowLines(addedByAiTotal(status)),
    ...waitingLessonsLines(status.waiting),
  ];
}

/**
 * In a folder of no project, where there are projects: the AI's cards go to
 * Me (unless LOMET_PROJECT is set), and a project whose folder is missing
 * may be this one moved.
 */
function savesToMeLines(status: NowStatus): readonly string[] {
  if (status.kind !== "unknown") return [];
  const missing = status.missingFolders;
  return [
    ...(status.savesToMe
      ? [`${PROJECT_INDENT}What the AI saves here goes to Me, which every project shares.`]
      : []),
    ...(missing === 0
      ? []
      : [
          `${PROJECT_INDENT}${
            missing === 1 ? "1 project's folder is" : `${String(missing)} projects' folders are`
          } missing. See which: lomet doctor`,
        ]),
  ];
}

function addedByAiTotal(status: NowStatus): number {
  return status.addedByAi.me + status.addedByAi.project;
}

/** Only when a card the AI sees was added by AI. */
function addedByAiNowLines(count: number): readonly string[] {
  if (count === 0) return [];
  const cards = count === 1 ? "1 of these cards was" : `${String(count)} of these cards were`;
  return [`${PROJECT_INDENT}${cards} added by AI. See which: lomet privacy`];
}

function waitingLessonsLines(waiting: number): readonly string[] {
  if (waiting === 0) return [];
  return [
    `${PROJECT_INDENT}${plural(waiting, "lesson", "lessons")} waiting for Me. ${
      // "Review it" for one lesson
      waiting === 1 ? "Review it" : "Review them"
    }: lomet review`,
  ];
}

function nowLayerLines(status: NowStatus): readonly string[] {
  switch (status.kind) {
    case "project": {
      const name = safeName(status.name);
      const from =
        status.source === "flag"
          ? "from --project"
          : status.source === "env"
            ? "from LOMET_PROJECT"
            : `from folder ${safeName(status.folder ?? "")}`;
      return [
        `Project: ${name}${status.secret ? " [secret]" : ""}  (${from})`,
        status.meCards === 0 && status.projectCards === 0
          ? NOW_NO_CARDS
          : `AI sees: ${cardCount(status.meCards)} from Me, ${
              status.projectCards === 0 ? "no cards" : String(status.projectCards)
            } from ${name}`,
        status.hidden === 0
          ? NOW_NOTHING_HIDDEN
          : `AI can't see: ${plural(status.hidden, "other project", "other projects")}${secretNote(status.hiddenSecret)}`,
      ];
    }
    case "unknown":
      return [
        "Project: not sure which project this is",
        status.meCards === 0 ? NOW_NO_CARDS : `AI sees: ${cardCount(status.meCards)} from Me only`,
        // For exactly one project, "your 1 project".
        `AI can't see: ${
          status.hidden === 1 ? "your 1 project" : `any of your ${String(status.hidden)} projects`
        }${secretNote(status.hiddenSecret)}`,
        `${PROJECT_INDENT}To pick one, open your work folder and run lomet now again,`,
        `${PROJECT_INDENT}or run: lomet now --project ${commandName(status.exampleName)}`,
      ];
    case "none":
      return [
        "Project: none yet",
        status.meCards === 0 ? NOW_NO_CARDS : `AI sees: ${cardCount(status.meCards)} from Me`,
        NOW_NOTHING_HIDDEN,
        FIRST_PROJECT_HINT,
      ];
  }
}

const NOW_SOURCE_WORDS: Readonly<Record<ProjectSource, string>> = {
  folder: "folder",
  flag: "flag",
  env: "env",
};

/** stdout of `lomet now` in a pipe or with --quiet: one line of key=value pairs. */
export function nowQuietLine(status: NowStatus): string {
  return [...nowQuietFields(status), `waiting=${String(status.waiting)}`].join(" ");
}

/**
 * The project keys of the quiet lines. Where secret projects are not counted
 * (no person at the keyboard), `hidden_secret` is left out.
 */
function nowQuietFields(status: NowStatus): readonly string[] {
  const known = status.kind === "project";
  const { hiddenSecret } = status;
  return [
    `project=${known ? quotedName(status.name) : "none"}`,
    `source=${known ? NOW_SOURCE_WORDS[status.source] : "unknown"}`,
    `me=${String(status.meCards)}`,
    `project_cards=${String(known ? status.projectCards : 0)}`,
    `hidden=${String(status.kind === "none" ? 0 : status.hidden)}`,
    ...(hiddenSecret === null ? [] : [`hidden_secret=${String(hiddenSecret)}`]),
    // Cards the AI sees here only, so never another project's.
    `added_by_ai=${String(addedByAiTotal(status))}`,
  ];
}

// ---------------------------------------------------------------- lomet privacy
// Evidence, not a promise.

/** A card sent to an AI, as the page shows it. */
export interface ShownSend {
  readonly at: IsoTime;
  readonly factId: string;
  readonly from:
    | { readonly kind: "me" }
    | { readonly kind: "project"; readonly name: string; readonly secret: boolean };
  /** recall, expand or hook; the channel for a send recorded before migration 7. */
  readonly tool: string;
  readonly client: string;
  /** Set when a secret project's card was sent in a session of another layer: that session. */
  readonly outside: ShownSend["from"] | null;
}

export interface PrivacyPage {
  readonly status: NowStatus;
  readonly sights: readonly {
    readonly name: string;
    readonly secret: boolean;
    readonly meCards: number;
    readonly projectCards: number;
  }[];
  readonly lessons: LessonsInMe;
  /** Newest first. */
  readonly sends: readonly ShownSend[];
  /** Sends not listed. */
  readonly moreSends: number;
}

/** Source projects named under "Lessons in Me"; the rest are counted. */
const PRIVACY_SHOWN_SOURCES = 3;

function placeName(place: ShownSend["from"]): string {
  return place.kind === "me" ? "Me" : `${safeName(place.name)}${place.secret ? " [secret]" : ""}`;
}

/** What the sends list cannot show: Lomet records only its own hooks and MCP tools. */
const PRIVACY_NOT_RECORDED = [
  "Only cards sent by Lomet's hooks and MCP tools are listed. Not listed:",
  `${PROJECT_INDENT}cards an AI reads in the markdown view or from lomet commands it`,
  `${PROJECT_INDENT}runs, and cards you deleted for good.`,
] as const;

/** `lomet privacy` at a terminal. */
export function privacyLines(page: PrivacyPage): readonly string[] {
  const { status, lessons } = page;
  const sees = (meCards: number, projectCards: number): string =>
    `${cardCount(meCards)} from Me, ${projectCards === 0 ? "no cards" : String(projectCards)} from this project`;
  const top: string[] = ["What AI sees in each project"];
  if (status.kind === "none") {
    top.push(
      `${PROJECT_INDENT}No projects yet.`,
      `${PROJECT_INDENT}${status.meCards === 0 ? NOW_NO_CARDS : `AI sees: ${cardCount(status.meCards)} from Me`}`,
      FIRST_PROJECT_HINT,
    );
  } else {
    for (const sight of page.sights) {
      top.push(
        `${PROJECT_INDENT}${safeName(sight.name)}${sight.secret ? " [secret]" : ""}: ${sees(sight.meCards, sight.projectCards)}`,
      );
      if (sight.secret) {
        top.push(
          "      Closed. Nothing from it goes to Me, and AI in other",
          "      projects can't see it.",
        );
      }
    }
    top.push("", ...privacyCurrentLines(status), "", ...lessonsInMeLines(lessons));
  }
  return [
    ...top,
    "",
    ...addedByAiPrivacyLines(status),
    "",
    "Lomet keeps everything on this computer. Cards sent to an AI reach",
    `${PROJECT_INDENT}that AI's provider in the usual way.`,
    "",
    "Recent cards sent to an AI",
    ...(page.sends.length === 0 ? [`${PROJECT_INDENT}None yet.`] : page.sends.flatMap(sendLines)),
    ...(page.moreSends > 0
      ? [
          `${PROJECT_INDENT}${String(page.moreSends)} more not shown. See them all: lomet privacy --all`,
        ]
      : []),
    "",
    ...PRIVACY_NOT_RECORDED,
  ];
}

/** The current project, as `lomet now` says it. */
function privacyCurrentLines(status: NowStatus): readonly string[] {
  if (status.kind !== "project") {
    // Project, AI sees, and how to pick one: `lomet now` without its "AI can't see" line.
    const [project = "", sees = "", , ...pick] = nowLayerLines(status);
    return [project, sees, ...pick];
  }
  const [first = ""] = nowLayerLines(status);
  return [first.replace(/^Project: /u, "Current project: ")];
}

function lessonsInMeLines(lessons: LessonsInMe): readonly string[] {
  if (lessons.total === 0) {
    return ["Lessons in Me: none yet"];
  }
  const sources = lessons.byProject;
  const shown = sources.slice(0, PRIVACY_SHOWN_SOURCES);
  const more = sources.length - shown.length;
  return [
    `Lessons in Me: ${String(lessons.total)}${
      sources.length === 0 ? "" : `, learned from ${plural(sources.length, "project", "projects")}`
    }`,
    // A secret project's lessons in Me are only ever ones the user kept when it was made secret.
    ...shown.map(
      (source) =>
        `${PROJECT_INDENT}${safeName(source.name)}: ${String(source.lessons)}${
          !source.secret
            ? ""
            : source.lessons === 1
              ? // "it" for one lesson
                "  (you kept it when it was made secret)"
              : "  (you kept them when it was made secret)"
        }`,
    ),
    ...(more === 0 ? [] : [`${PROJECT_INDENT}(${plural(more, "more project", "more projects")})`]),
  ];
}

/**
 * The cards the AI sees here that were added by AI, in Me and in the current
 * project.
 */
function addedByAiPrivacyLines(status: NowStatus): readonly string[] {
  if (addedByAiTotal(status) === 0) return ["Cards added by AI", `${PROJECT_INDENT}None yet.`];
  return [
    "Cards added by AI",
    `${PROJECT_INDENT}Me: ${String(status.addedByAi.me)}`,
    ...(status.kind === "project"
      ? [
          `${PROJECT_INDENT}${placeName({ kind: "project", name: status.name, secret: status.secret })}: ${String(status.addedByAi.project)}`,
        ]
      : []),
    `${PROJECT_INDENT}Cards an AI saves, and cards from a pipe or script, count as`,
    `${PROJECT_INDENT}added by AI. See them: lomet list --added-by-ai`,
  ];
}

function sendLines(send: ShownSend): readonly string[] {
  const client = safe(send.client);
  const lines = [
    `${PROJECT_INDENT}${utcMinute(send.at)}  card ${send.factId}`,
    `      from ${placeName(send.from)}  ${send.tool}${client === "" ? "" : `, ${client}`}`,
  ];
  if (send.outside !== null) {
    lines.push(
      ...wrappedLines(
        send.outside.kind === "me"
          ? // Sent in a session with Me only
            "Warning: this card was sent outside its project, in a session with Me only."
          : `Warning: this card was sent in ${placeName(send.outside)}, outside its project.`,
        "      ",
        3,
      ),
    );
  }
  return lines;
}

/**
 * `lomet privacy` in a pipe or with --quiet: one line of key=value pairs.
 * `secretSentOutside` is null without a person at the keyboard: a count
 * above 0 would say that a secret project exists, so the key is left out,
 * as `hidden_secret` is.
 */
export function privacyQuietLine(
  status: NowStatus,
  counts: {
    readonly meLessons: number;
    readonly sent: number;
    readonly secretSentOutside: number | null;
  },
): string {
  const { secretSentOutside } = counts;
  return [
    ...nowQuietFields(status),
    `me_lessons=${String(counts.meLessons)}`,
    `sent=${String(counts.sent)}`,
    ...(secretSentOutside === null ? [] : [`secret_sent_outside=${String(secretSentOutside)}`]),
    `added_by_ai_me=${String(status.addedByAi.me)}`,
    `added_by_ai_project=${String(status.addedByAi.project)}`,
    `waiting=${String(status.waiting)}`,
  ].join(" ");
}

// ---------------------------------------------------------------- lomet review
// Lines wrap at 80 columns with a 3-space indent.

const REVIEW_WIDTH = 80;

/**
 * Words of `text` on lines of at most `width` columns, each line starting
 * with `indent`; at most `maxLines` lines, the last ending in "..." when
 * the text is cut. A word longer than a line stays whole. Lines, and the cut
 * before "...", are measured in display columns (output/width.ts), so wide
 * characters count as two.
 */
function wrappedLines(text: string, indent: string, maxLines: number): readonly string[] {
  const room = REVIEW_WIDTH - indent.length;
  const lines: string[] = [];
  let line = "";
  // Split on single spaces, so a run of two (before a count) stays as it is.
  for (const word of text.split(" ")) {
    if (line === "" && word === "") continue;
    const next = line === "" ? word : `${line} ${word}`;
    if (line !== "" && displayWidth(next) > room) {
      lines.push(line.trimEnd());
      line = word;
    } else {
      line = next;
    }
  }
  if (line !== "") lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let cutLine = "";
    let cutWidth = 0;
    for (const character of kept[maxLines - 1] ?? "") {
      cutWidth += displayWidth(character);
      if (cutWidth > room - 3) break;
      cutLine += character;
    }
    kept[maxLines - 1] = `${cutLine}...`;
    return kept.map((part) => `${indent}${part}`);
  }
  return lines.map((part) => `${indent}${part}`);
}

/** Card text in double quotes, on wrapped lines under `indent`. */
function quotedLines(cardText: string, maxLines: number): readonly string[] {
  return wrappedLines(`"${oneLine(cardText, Number.POSITIVE_INFINITY)}"`, PROJECT_INDENT, maxLines);
}

/** "MV Client A", "A, B  (2 projects)", "A, B  (and 2 more)". */
function learnedFromText(names: readonly string[]): string {
  const [first, second, ...more] = names.map(safeName);
  if (first === undefined) return "";
  if (second === undefined) return first;
  if (more.length === 0) return `${first}, ${second}  (2 projects)`;
  return `${first}, ${second}  (and ${String(more.length)} more)`;
}

/** One lesson waiting for Me, `position` of `total`, with the keys. */
export function reviewCardLines(
  lesson: LessonForReview,
  position: number,
  total: number,
): readonly string[] {
  const projects = sourceProjectNames(lesson);
  const learnedFrom = learnedFromText(projects);
  const byProject = new Map<string, string[]>();
  for (const source of lesson.sources) {
    const texts = byProject.get(source.projectName) ?? [];
    texts.push(source.cardText);
    byProject.set(source.projectName, texts);
  }
  return [
    `New lesson for Me  (${String(position)} of ${String(total)})`,
    "",
    // In full: approving covers every word (lessons.ts caps a lesson at one screen).
    ...quotedLines(lesson.fact.text, Number.POSITIVE_INFINITY),
    "",
    ...(lesson.alreadyInMe
      ? [`${PROJECT_INDENT}This lesson is already in Me. A new source was added.`]
      : []),
    ...(learnedFrom === "" ? [] : wrappedLines(`Learned from: ${learnedFrom}`, PROJECT_INDENT, 3)),
    ...(lesson.leftOut.length === 0
      ? []
      : wrappedLines(
          `Left out: ${lesson.leftOut.map((item) => oneLine(item, 100, safeEpisodeText)).join(", ")}`,
          PROJECT_INDENT,
          3,
        )),
    ...[...byProject].flatMap(([name, texts]) =>
      texts.flatMap((sourceText) => [
        `${PROJECT_INDENT}Original in ${safeName(name)}:`,
        ...quotedLines(sourceText, 4),
      ]),
    ),
    "",
    `${PROJECT_INDENT}[a] approve  [e] edit  [k] keep in project only`,
    `${PROJECT_INDENT}[d] discard  [s] skip  [u] undo`,
  ];
}

function sourceProjectNames(lesson: LessonForReview): readonly string[] {
  const names: string[] = [];
  for (const source of lesson.sources) {
    if (!names.includes(source.projectName)) names.push(source.projectName);
  }
  return names;
}

/** The question of key e; the answer is typed after `> `. */
export function reviewEditPrompt(): string {
  return [
    "",
    "Edit this lesson",
    `${PROJECT_INDENT}It still needs your approval before it goes to Me.`,
    "> ",
  ].join("\n");
}

/** What happened after a key of `lomet review`. */
export type ReviewFeedback =
  | { readonly kind: "saved" | "discarded" | "skipped" | "undone" | "nothing-to-undo" }
  | { readonly kind: "kept"; readonly projectNames: readonly string[] }
  | { readonly kind: "edited" | "edit-stopped" | "not-a-key" | "stopped" | "finish" }
  | { readonly kind: "in-me-changed" | "unchanged" | "no-source" | "changed-since-shown" }
  | { readonly kind: "cannot-undo"; readonly opId: string };

const UNDO_KEY_LINE = `${PROJECT_INDENT}Undo: press u`;

export function reviewFeedbackLines(feedback: ReviewFeedback): readonly string[] {
  switch (feedback.kind) {
    case "saved":
      return ["Saved in Me. The AI can see it in every project.", UNDO_KEY_LINE];
    case "kept": {
      const [only, second] = feedback.projectNames;
      return [
        only !== undefined && second === undefined
          ? `Kept in ${safeName(only)} only. It was not added to Me.`
          : "Kept in the projects only. It was not added to Me.",
        UNDO_KEY_LINE,
      ];
    }
    case "discarded":
      return ["Discarded. This lesson was not added to Me.", UNDO_KEY_LINE];
    case "skipped":
      return ["Skipped. You can review it later."];
    case "undone":
      return ["Undone. This lesson is waiting again."];
    case "nothing-to-undo":
      return ["There's nothing to undo yet."];
    case "edited":
      return ["Edited. This lesson is not in Me yet."];
    case "edit-stopped":
      return ["Stopped. Nothing changed."];
    case "not-a-key":
      return ["That's not a key. Use a, e, k, d, s, or u."];
    case "stopped":
      return [
        "Stopped. Nothing more was changed.",
        `${PROJECT_INDENT}To review the rest, run: lomet review`,
      ];
    case "finish":
      // After the last card, so u still works.
      return [`${PROJECT_INDENT}Press Enter to finish, or u to undo.`];
    case "in-me-changed":
      return [
        "The lesson in Me this one replaces has changed, so it was not saved.",
        `${PROJECT_INDENT}Keep it in the project, or discard it.`,
      ];
    case "unchanged":
      return [
        "This lesson changed elsewhere. Nothing changed here.",
        `${PROJECT_INDENT}Read it again before you decide.`,
      ];
    case "changed-since-shown":
      return [
        "This lesson changed after it was shown, so it was not saved.",
        `${PROJECT_INDENT}Read it again before you decide.`,
      ];
    case "no-source":
      return [
        "This lesson has no source card left, so it can't go to Me.",
        `${PROJECT_INDENT}Discard it, or keep it in the project only.`,
      ];
    case "cannot-undo":
      return [
        "That can't be undone here. Nothing changed.",
        `${PROJECT_INDENT}To see why, run: lomet undo ${feedback.opId}`,
      ];
  }
}

/** What one `lomet review` decided. */
export interface ReviewTally {
  readonly saved: number;
  readonly kept: number;
  readonly discarded: number;
  readonly skipped: number;
}

/** The end of `lomet review`, or the only lines when nothing waits. */
export function reviewSummaryLines(tally: ReviewTally): readonly string[] {
  const seeNow = `${PROJECT_INDENT}See what AI sees now: lomet now`;
  const decided = tally.saved + tally.kept + tally.discarded;
  const later = (count: number): string =>
    `Review ${count === 1 ? "it" : "them"} later: lomet review`;
  if (decided === 0) {
    if (tally.skipped === 0) return ["No lessons waiting for Me.", seeNow];
    return [
      `Reviewed no lessons: ${String(tally.skipped)} skipped. ${later(tally.skipped)}`,
      seeNow,
    ];
  }
  const parts = [
    ...(tally.saved === 0 ? [] : [`${String(tally.saved)} saved in Me`]),
    ...(tally.kept === 0
      ? []
      : [tally.kept === 1 ? "1 kept in a project" : `${String(tally.kept)} kept in projects`]),
    ...(tally.discarded === 0 ? [] : [`${String(tally.discarded)} discarded`]),
  ];
  return [
    `Reviewed ${plural(decided, "lesson", "lessons")}: ${parts.join(", ")}.`,
    ...(tally.skipped === 0
      ? []
      : [`${PROJECT_INDENT}${String(tally.skipped)} skipped. ${later(tally.skipped)}`]),
    seeNow,
  ];
}

/** `lomet review` without a person at the keyboard. */
export function reviewNeedsKeyboardLines(): readonly string[] {
  return [
    "lomet review needs you at the keyboard. Nothing was reviewed.",
    `${PROJECT_INDENT}Run it in a terminal.`,
  ];
}

// ---------------------------------------------------------------- help

/**
 * In the help of every command the keyboard gate guards. The gate refuses
 * Claude Code by its variables, a pipe and a script without a terminal; an
 * AI that runs a terminal of its own can still pass it (terminal-gate.ts).
 */
const KEYBOARD_GATE_CAVEAT = "The keyboard check makes this harder for an AI, not impossible.";

export const HELP_LOMET = `Lomet keeps your AI's memory on this machine.

Usage:
  lomet <command> [flags]

Commands:
  check        Check facts in this repository
  init         Create lomet.yaml at the repository root
  install      Connect Lomet memory to an AI tool
  uninstall    Remove Lomet memory from an AI tool
  ask          Answer what Lomet wants to double-check in your memory
  mcp          Serve Lomet memory to an AI tool (the tool starts it)
  morning      Show what Lomet or an AI changed in the last 24 hours
  usage        Show how your memory is used, with test set results kept apart
  view         Show your memory in the terminal
  where        Show where your memory is and which AI tools got each card
  changes      List the changes Lomet or an AI made to your memory
  doctor       Check that Lomet memory works on this machine
  project      Make a project in this folder, or list your projects
  now          Show which project this is and what the AI sees here
  review       Review the lessons waiting for Me, one at a time
  privacy      Show what each project's AI sees and what was sent

Memory commands:
  remember     Save a memory card
  list         List your cards
  show         Show one card with its source, dates and status
  edit         Change the text or kind of a card
  pause        Set a card aside so the AI stops using it
  resume       Put a set-aside card back in use
  pin          Pin a card; pinned rules are sent at start and after compaction
  unpin        Unpin a card
  approve      Approve a pending card so the AI can use it
  reject       Turn down a pending card
  delete       Delete a card for good, in two steps
  undo         Undo a change
  rules        List your rules and the ones waiting for approval

Flags:
  -h, --help       Show this help
  -v, --version    Print the version

Run \`lomet <command> --help\` for flags and exit codes.
`;

export const HELP_CHECK = `Check facts in this repository.

lomet check runs offline on your machine. It reads AGENTS.md, CLAUDE.md,
Cursor rules and other AI instruction files, and checks them against the
repository: Node.js and Go versions, package manager, script names, make
targets, and referenced paths. It also reports contradictions between
instruction files, and facts that are out of date or expiring soon.

Usage:
  lomet check [path...] [flags]

If you pass no path, the whole current repository is checked.
Each path must be a file or folder inside the repository.

Flags:
  --strict             Treat expiring facts, and facts that could not be
                       checked, as failures (exit 1)
  --quiet              Print only per-line results. No summary line.
  --verbose            List every current fact, not only the count
  --format <format>    text, json or github (default: text, or github when
                       GITHUB_ACTIONS=true). The JSON schema ships in
                       schema/lomet-check.v1.schema.json
  --color <when>       auto, always or never (default: auto). always keeps
                       color even when stdout is not a TTY
  --no-color           Same as --color never
  --no-unicode         Use ASCII symbols (\`ok\` instead of ✓)
  --theme <theme>      Color theme for your terminal background: dark or
                       light (default: dark). Also LOMET_THEME.
  --config <file>      Read this file instead of lomet.yaml at the
                       repository root
  --today <date>       Use this date (YYYY-MM-DD) as today, for runs that
                       must give the same result every day
  -h, --help           Show this help
  -v, --version        Print the version

Environment:
  NO_COLOR             If set and not empty, disable color (--color always
                       still turns it on)
  LOMET_THEME          dark or light
  CI                   If set and not false, print no summary line

Exit codes:
  0  All current, or only expiring or unchecked facts; also help or version
  1  Out-of-date facts; with --strict, also expiring or unchecked facts
  2  The tool could not run (bad arguments, an invalid lomet.yaml, missing
     or unreadable files, or a path outside the repository)
`;

export const HELP_INIT = `Create lomet.yaml at the repository root.

Usage:
  lomet init [flags]

lomet init will not overwrite an existing lomet.yaml unless you pass --force.

Flags:
  --force          Replace lomet.yaml if it already exists
  -h, --help       Show this help
  -v, --version    Print the version

Exit codes:
  0  Created lomet.yaml; also help or version
  2  The tool could not run (lomet.yaml already exists without --force)
`;

export const HELP_INSTALL = `Connect Lomet memory to an AI tool.

Usage:
  lomet install claude-code [flags]
  lomet install codex
  lomet install antigravity

claude-code: without --yes, lomet install only shows what it would change
and writes nothing. With --yes it backs up ~/.claude/settings.json, then
adds the Lomet hooks to it. Other settings and hooks stay as they are.
Running it again changes nothing. Lomet does not run other programs, so it
prints the \`claude mcp add\` line for you to run once.

codex and antigravity: lomet install prints the MCP entry to paste, with
the full paths of Node.js and Lomet, and the file it goes in:
~/.codex/config.toml or ~/.gemini/config/mcp_config.json. It never writes,
so it takes no --yes. On macOS and Linux it also prints a
\`codex mcp add\` or \`agy mcp add\` line to run instead. The Codex
line does not set startup_timeout_sec.

Flags:
  -y, --yes             Write the changes (claude-code only)
  --no-markdown-view    Do not keep a markdown copy of your memory. Sets
                        view.enabled = false in ~/.lomet/config.toml
                        (claude-code only)
  -h, --help            Show this help
  -v, --version         Print the version

Environment:
  LOMET_HOME            Where Lomet keeps its data (default: ~/.lomet)
  CLAUDE_CONFIG_DIR     Where Claude Code keeps settings.json (default:
                        ~/.claude)
  CODEX_HOME            Where Codex keeps config.toml (default: ~/.codex)

Exit codes:
  0  Shown or written; also help or version
  2  The tool could not run (bad arguments, or a file that could not be read
     or written)
`;

export const HELP_UNINSTALL = `Remove Lomet memory from an AI tool.

Usage:
  lomet uninstall claude-code [flags]
  lomet uninstall codex
  lomet uninstall antigravity

claude-code: without --yes, lomet uninstall only shows what it would change
and writes nothing. With --yes it backs up ~/.claude/settings.json, then
removes the Lomet hooks from it.

codex and antigravity: Lomet wrote nothing for them, so there is nothing to
uninstall. lomet uninstall prints how to remove the entry yourself and
exits 0.

Your memory in ~/.lomet is not deleted.

Flags:
  -y, --yes        Write the change (claude-code only)
  -h, --help       Show this help
  -v, --version    Print the version

Exit codes:
  0  Shown or written; also help or version
  2  The tool could not run (bad arguments, or a file that could not be read
     or written)
`;

export const HELP_ASK = `Answer what Lomet wants to double-check in your memory.

Lomet asks about cards it is not sure of: AI changes to a card you have,
new rules, what an AI inferred, and cards from the web, tools, files or
other agents. Until you say yes, they are not sent to the AI.

Lomet asks at most 3 questions a day, by your local date, and never asks
about the same card twice. A question counts as asked only when you run
lomet ask at the keyboard, not from a pipe or script. The rest wait in the
box without reminders. A card nobody answers for 30 days is archived: not
used, not deleted.

Changes made in the markdown view wait here too. Lomet cannot tell who
made them. They do not count toward the 3.

Usage:
  lomet ask [--all]
  lomet ask yes <id>
  lomet ask no <id>

yes approves the card: the AI can use it, and a change replaces the card
it changes. A yes needs you at the keyboard, and asks you to type a code
it shows below the card's text. If the card changes before you type the
code, nothing is approved. no turns it down: it stays hidden from the AI.
To skip a question, do nothing.
${KEYBOARD_GATE_CAVEAT}

Flags:
  --all            Also list the cards waiting beyond today's questions
  -h, --help       Show this help
  -v, --version    Print the version

Environment:
  LOMET_HOME       Where Lomet keeps its data (default: ~/.lomet)
  TZ               Your time zone, which sets the local date

Exit codes:
  0  Shown or answered; also help or version
  1  The answer was not taken: no one is at the keyboard, the code was
     wrong, no such card in the box, the card was edited since, or the
     card a change would replace has changed since
  2  The tool could not run (bad arguments, an unknown time zone, or the
     memory could not be opened, read or written)
`;

const CARD_EXIT_REFUSED = "Lomet did not make the change, for example because no card has that id";

function cardExitCodes(exitOne: string): string {
  return `Exit codes:
  0  Done; also help or version
  1  ${exitOne}
  2  The tool could not run (bad arguments, or the memory could not be opened)
`;
}

const CARD_ENVIRONMENT = `Environment:
  LOMET_HOME       Where Lomet keeps its data (default: ~/.lomet)
  LOMET_PROJECT    The name of the project to use (only from inside its
                   folder for a secret project, or from a pipe)
`;

const CARD_COMMON_FLAGS = `  -h, --help         Show this help
  -v, --version      Print the version
`;

function cardHelp(
  summary: string,
  usage: string,
  body: string,
  flags = "",
  exitOne = CARD_EXIT_REFUSED,
): string {
  return [
    `${summary}\n`,
    `Usage:\n  ${usage}\n`,
    ...(body === "" ? [] : [`${body}\n`]),
    `Flags:\n${flags}${CARD_COMMON_FLAGS}`,
    CARD_ENVIRONMENT,
    cardExitCodes(exitOne),
  ].join("\n");
}

const DELETE_FINISH_HELP = `A delete can wait for a file you edited that Lomet cannot check. Once you
have removed the text from it, run \`lomet delete --finish --confirm-checked\`
with the path \`lomet doctor\` shows, and type the file's name when asked.
Lomet checks the file once more after you type the name. If it still cannot
tell, it takes your word, stops waiting for that file, and lists this in
\`lomet changes\`. This too runs only in a terminal, never inside Claude
Code, and cannot be undone.`;

const DELETE_FINISH_FLAGS = `  --finish           With --confirm-checked: stop waiting for a file
                     Lomet cannot check; asks for the file's name
  --confirm-checked <path>
                     The file, as \`lomet doctor\` shows it
`;

/** Help for each card command. */
export const CARD_HELP: Readonly<Record<CardCommandName, string>> = {
  remember: cardHelp(
    "Save a memory card.",
    "lomet remember <text> [flags]",
    `The words after the command are the card text. A card you type is used by
the AI at once. A rule waits until you approve it with \`lomet approve\`.
The card is saved in this folder's project, or in Me when there is none.
A card saved from a pipe or script is marked as added by AI.`,
    `  --kind <kind>      fact, preference, event or rule (default: fact)
  --scope <name>     A topic for the card (default: global)
  --quiet            Print one line of key=value pairs, as in a pipe
`,
  ),
  list: cardHelp(
    "List your memory cards.",
    "lomet list [flags]",
    `Without --status, superseded, rejected and archived cards are left out.
Only current cards reach the AI. Lomet lists cards in Me and in this
folder's project, what the AI sees here. Cards of other projects are
counted at the end.`,
    `  --status <status>  current, pending, unclear, paused, rejected,
                     superseded, archived, or all
  --kind <kind>      fact, preference, event or rule
  --scope <name>     Only cards with this scope
  --added-by-ai      Only cards an AI saved, or that came from a pipe or script
  --all              Cards of every project too; only in a terminal, and
                     after you type the code it shows
`,
  ),
  show: cardHelp(
    "Show one card with its source, dates and status.",
    "lomet show <id>",
    "A card of another project is not shown; open that project's folder.",
  ),
  edit: cardHelp(
    "Change the text or kind of a card.",
    "lomet edit <id> [new text] [flags]",
    `The earlier text is kept in the card's history, and \`lomet undo\` puts it back.
Changing a card in Me needs you at the keyboard. Changing a rule or a lesson,
or making a card a rule, also asks you to type a code it shows. So does
changing a card added by AI that you approved. From a pipe, Lomet changes
only a project's card added by AI that is not a rule; if you approved it,
it goes back to waiting for your approval.
${KEYBOARD_GATE_CAVEAT}`,
    `  --kind <kind>      fact, preference, event or rule
`,
  ),
  pause: cardHelp(
    "Set a card aside. The AI stops using it. Nothing is deleted.",
    "lomet pause <id>",
    "",
  ),
  resume: cardHelp("Put a set-aside card back in use.", "lomet resume <id>", ""),
  pin: cardHelp(
    "Pin a current card.",
    "lomet pin <id>",
    `Pinned rules are sent to Claude Code when a session starts, resumes or is
cleared, and again after compaction. Pinning needs you at the keyboard, and
asks you to type a code it shows.
${KEYBOARD_GATE_CAVEAT}`,
  ),
  unpin: cardHelp(
    "Unpin a card.",
    "lomet unpin <id>",
    `Unpinning needs you at the keyboard, and asks you to type a code it shows.
${KEYBOARD_GATE_CAVEAT}`,
  ),
  approve: cardHelp(
    "Approve a pending card so the AI can use it, or confirm a current one.",
    "lomet approve <id>",
    `Every rule waits for your approval once. If the card corrects another card,
approving it replaces that card. Approving needs you at the keyboard: Lomet
refuses it in a pipe or inside Claude Code, and asks you to type a short code
it shows on the terminal below the card's text. If the card changes before
you type the code, nothing is approved. The code makes it harder for an AI
to approve, not impossible. For lessons, use lomet review.`,
  ),
  reject: cardHelp(
    "Turn down a pending card. It stays hidden from the AI and is not deleted.",
    "lomet reject <id>",
    "",
  ),
  delete: cardHelp(
    "Delete a card for good, in two steps.",
    "lomet delete <id> [--also <ref>...]\n  lomet delete <id> --confirm\n  lomet delete --finish --confirm-checked <path>",
    `The first step lists every place in Lomet that holds the card's text and
prints a delete code, which works for 10 minutes. In a terminal it asks
about each optional place. With --also, or without a terminal, it asks
nothing and includes only the optional places named with --also. The second
step asks you to type the delete code, then a new short code it shows, then
deletes them. Run it yourself in a terminal. Lomet refuses it when stdin or
stdout is not a terminal or when it runs inside Claude Code, and never takes
a code on the command line. A delete cannot be undone. Lomet makes no
backups, but copies of brain.db you made before the delete still hold the
card. Deleting a card in Me needs you at the keyboard, from the first step.
${KEYBOARD_GATE_CAVEAT}

${DELETE_FINISH_HELP}`,
    `  --also <ref>       Also delete this optional place (repeatable)
  --confirm          Delete; asks for the delete code, then a new short code
${DELETE_FINISH_FLAGS}`,
    "Lomet did not delete, or the delete is not finished yet",
  ),
  undo: cardHelp(
    "Undo a change.",
    "lomet undo [<change id>]",
    `Every change prints its undo command. Without an id, Lomet undoes your
newest change that can still be undone. A permanent delete cannot be undone,
nor can confirming a file with \`lomet delete --finish --confirm-checked\`.
Undoing a change to a card in Me needs you at the keyboard.

Some undos also ask you to type a code, in every project: one that makes
a card current again, pins or unpins it, puts back the text or kind of a
current or paused card you typed, approved or pinned, or goes back past a
later approval. The prompt shows the whole card as the undo leaves it. If
that card is in another project, Lomet asks for another code before it
shows the card.

${KEYBOARD_GATE_CAVEAT}`,
  ),
  rules: cardHelp(
    "List your rules and the ones waiting for approval.",
    "lomet rules",
    "Approved rules reach the AI. Pinned rules are listed first.",
  ),
};

export const HELP_MCP = `Serve Lomet memory to an AI tool over stdio.

Usage:
  lomet mcp [--me-only]

AI tools start this command themselves. To connect Claude Code, run
\`lomet install claude-code\` and run the \`claude mcp add\` line it prints.
For Codex or Antigravity, run \`lomet install codex\` or
\`lomet install antigravity\` and paste the entry it prints.

lomet mcp reads MCP messages on stdin and writes replies on stdout until
stdin closes. Cards that wait for your approval are never sent.

Flags:
      --me-only    Use Me only, whatever the folder (Claude Desktop uses this)
  -h, --help       Show this help
  -v, --version    Print the version

Environment:
  LOMET_HOME       Where Lomet keeps its data (default: ~/.lomet)
  LOMET_PROJECT    The name of the project to use (a secret one only from
                   inside its folder; not with --me-only)

Exit codes:
  0  stdin closed; also help or version
  2  Memory could not be opened, or a failed change could not be undone
`;

export const HELP_MORNING = `Show what Lomet or an AI changed in the last 24 hours.

Usage:
  lomet morning [--all]

Lists each change to your memory that you did not make: cards Lomet
archived or replaced, cards an AI tool saved or set aside, and cards
saved from a pipe or script (added by AI). Most have an undo command.
When nothing changed, it prints nothing.

Flags:
  --all            List every change, not only the first 20
  -h, --help       Show this help
  -v, --version    Print the version

Environment:
  LOMET_HOME       Where Lomet keeps its data (default: ~/.lomet)

Exit codes:
  0  Shown, or nothing changed; also help or version
  2  The tool could not run (bad arguments, or the memory could not be
     opened or read)
`;

export const HELP_USAGE = `Show how your memory is used on this machine.

Usage:
  lomet usage

It first shows the counts Lomet measured on this machine: cards by status,
recalls and cards sent to each AI tool, and hook runs. Then, kept apart,
it shows test set results (retrieval only), if eval/results.json is in the
data folder. Test set results do not measure your own use.

Flags:
  -h, --help       Show this help
  -v, --version    Print the version

Environment:
  LOMET_HOME       Where Lomet keeps its data (default: ~/.lomet)

Exit codes:
  0  Shown; also help or version
  2  The tool could not run (bad arguments, or the memory could not be
     opened or read)
`;

export const HELP_VIEW = `Show your memory in the terminal.

Usage:
  lomet view [--all]

Shows where your memory is, then the cards in use, the cards waiting for
your answer and the cards set aside, then how the hooks ran. Cards waiting
for you are not sent to the AI until you approve them.

Flags:
  --all            List every card, not only the first 50 in each section
  -h, --help       Show this help
  -v, --version    Print the version

Environment:
  LOMET_HOME       Where Lomet keeps its data (default: ~/.lomet)

Exit codes:
  0  Shown; also help or version
  2  The tool could not run (bad arguments, or the memory could not be
     opened or read)
`;

export const HELP_WHERE = `Show where your memory is and which AI tools got each card.

Usage:
  lomet where [--all]

Your memory stays on this machine. Lomet sends nothing over the network;
an AI tool sends the cards it is given to its own service. For each
card an AI tool was sent, this lists the tool, how it got the card,
how many times, and when it last got it.

Flags:
  --all            List every card, not only the first 50
  -h, --help       Show this help
  -v, --version    Print the version

Environment:
  LOMET_HOME       Where Lomet keeps its data (default: ~/.lomet)

Exit codes:
  0  Shown; also help or version
  2  The tool could not run (bad arguments, or the memory could not be
     opened or read)
`;

export const HELP_CHANGES = `List the changes Lomet or an AI made to your memory.

Usage:
  lomet changes [--all]

Lists each change you did not make, newest first: cards Lomet archived or
replaced, cards an AI tool saved or set aside, and cards saved from a pipe
or script (added by AI). Most have an undo command. It also lists files
you confirmed after a delete. Those cannot be undone.

Flags:
  --all            List every change, not only the first 50
  -h, --help       Show this help
  -v, --version    Print the version

Environment:
  LOMET_HOME       Where Lomet keeps its data (default: ~/.lomet)

Exit codes:
  0  Shown; also help or version
  2  The tool could not run (bad arguments, or the memory could not be
     opened or read)
`;

export const HELP_DOCTOR = `Check that Lomet memory works on this machine.

Usage:
  lomet doctor

Checks Node.js, SQLite, Thai word splitting, the memory schema, config.toml
and how each hook ran. It warns when other users on this machine can
open the data folder (not on Windows). It says how many recent prompts
are kept for the quote check. When a delete is not finished, it tries to
finish it and says what is left.

Flags:
  -h, --help       Show this help
  -v, --version    Print the version

Environment:
  LOMET_HOME       Where Lomet keeps its data (default: ~/.lomet)

Exit codes:
  0  No problems found (there may be warnings); also help or version
  1  A problem was found, such as a delete that is still not finished
  2  The tool could not run (bad arguments, or no home folder)
`;

export const HELP_PROJECT = `Make a project in this folder, or list your projects.

Usage:
  lomet project
  lomet project create "<name>" [--secret] [--private "<words>"]
                       [--folder <path>]
  lomet project list
  lomet project secret "<name>"
  lomet project not-secret "<name>"

A project keeps its own cards. The AI sees them only while it works in
the project's folder, or in a folder inside it. Cards in Me are seen
everywhere. With no arguments, Lomet asks for the name, whether the
project is secret, and its private words. A secret project keeps
everything inside it, so it has no private words to set.

Lomet refuses a lesson for Me that contains a private word. The check is
an exact whole-word match that ignores case. It misses other spellings,
the word joined to another word, look-alike letters and translations, so
read each lesson in lomet review.

Making a project, and making it secret or not, need you at the
keyboard: Lomet refuses them in a pipe or inside Claude Code. Making a
project secret asks whether to keep the lessons in Me learned from it.
Making it not secret asks you to type a code it shows.
${KEYBOARD_GATE_CAVEAT}

Flags:
  --secret           Make the project secret
  --private <words>  Words to keep out of lessons for Me, separated by
                     commas. The project name is always included
  --folder <path>    The project's folder (default: the current folder)
  -h, --help         Show this help
  -v, --version      Print the version

Environment:
  LOMET_HOME       Where Lomet keeps its data (default: ~/.lomet)

Exit codes:
  0  Done, or listed; also help or version
  1  Nothing changed: the name or folder is taken, a private word is
     too short, no one is at the keyboard, or you stopped
  2  The tool could not run (bad arguments, or the memory could not be
     opened or read)
`;

export const HELP_NOW = `Show which project this is and what the AI sees here.

Usage:
  lomet now [--project <name>] [--quiet]

Shows the project of the current folder and how Lomet knows it, how
many cards the AI sees from Me and from the project, and how many other
projects it cannot see. Lomet picks the project from --project, then
from LOMET_PROJECT, then from the folder. When it cannot tell, the AI
sees Me only. A secret project is picked by name only from inside its
folder. Lessons waiting for Me are counted at the end.

Flags:
  --project <name>  Show what the AI would see in this project
  --quiet           Print one line of key=value pairs, as in a pipe
  -h, --help        Show this help
  -v, --version     Print the version

Environment:
  LOMET_HOME       Where Lomet keeps its data (default: ~/.lomet)
  LOMET_PROJECT    The name of the project to use (only from inside its
                   folder for a secret project, or from a pipe)

Exit codes:
  0  Shown; also help or version
  1  There is no project with the name given to --project
  2  The tool could not run (bad arguments, or the memory could not be
     opened or read)
`;

export const HELP_REVIEW = `Review the lessons waiting for Me, one at a time.

Usage:
  lomet review

An AI can suggest a lesson for Me from the cards of a project. It waits
here until you decide. Each lesson shows where it was learned, what was
left out, and the original cards. Press a key, then Enter:
  a  approve: save it in Me, where the AI sees it in every project
  e  edit the lesson; it still needs your approval
  k  keep it in the project only
  d  discard it
  s  skip it for now
  u  undo the last a, k or d
lomet review needs you at the keyboard: Lomet refuses it in a pipe or
inside Claude Code. The first approval of a run asks you to type a code
it shows; a wrong code stops the review.
${KEYBOARD_GATE_CAVEAT}

Flags:
  -h, --help       Show this help
  -v, --version    Print the version

Environment:
  LOMET_HOME       Where Lomet keeps its data (default: ~/.lomet)

Exit codes:
  0  Reviewed, or nothing was waiting; also help or version
  1  Refused: no one is at the keyboard, or the code was wrong or
     not typed
  2  The tool could not run (bad arguments, or the memory could not be
     opened or read)
`;

export const HELP_PRIVACY = `Show what each project's AI sees, and the cards sent to an AI.

Usage:
  lomet privacy [--all] [--quiet]

Lists your projects and what an AI sees in each, which are secret, the
lessons in Me by the project they came from, the cards added by AI, and
the newest cards sent to an AI. A secret project's card sent outside it is
shown as a warning.
In a pipe, or with --quiet, Lomet prints one line of counts.

A card counts as sent when Lomet's hooks or MCP tools (brain_recall,
brain_expand and the hook) gave it to an AI. Not counted: cards an AI
reads in the markdown view or from lomet commands it runs, such as
lomet list or lomet show. A permanent delete removes a card's send
records with it.

Flags:
  --all            Every card sent, not only the newest; only in a terminal
  --quiet          Print one line of key=value pairs, as in a pipe
  -h, --help       Show this help
  -v, --version    Print the version

Environment:
  LOMET_HOME       Where Lomet keeps its data (default: ~/.lomet)
  LOMET_PROJECT    The name of the project to use (only from inside its
                   folder for a secret project, or from a pipe)

Exit codes:
  0  Shown; also help or version
  1  --all without a terminal
  2  The tool could not run (bad arguments, or the memory could not be
     opened or read)
`;

export function helpText(command: CommandName): string {
  switch (command) {
    case "review":
      return HELP_REVIEW;
    case "privacy":
      return HELP_PRIVACY;
    case "project":
      return HELP_PROJECT;
    case "now":
      return HELP_NOW;
    case "view":
      return HELP_VIEW;
    case "where":
      return HELP_WHERE;
    case "changes":
      return HELP_CHANGES;
    case "doctor":
      return HELP_DOCTOR;
    case "lomet":
      return HELP_LOMET;
    case "check":
      return HELP_CHECK;
    case "init":
      return HELP_INIT;
    case "install":
      return HELP_INSTALL;
    case "uninstall":
      return HELP_UNINSTALL;
    case "ask":
      return HELP_ASK;
    case "mcp":
      return HELP_MCP;
    case "morning":
      return HELP_MORNING;
    case "usage":
      return HELP_USAGE;
    default:
      return CARD_HELP[command];
  }
}

// ---------------------------------------------------------------- install

function changeLines(
  change: FileChange,
  plannedLead: string,
  writtenLead: string,
  unchangedLine: string,
): readonly string[] {
  switch (change.kind) {
    case "unchanged":
      return [unchangedLine];
    case "planned":
      return [plannedLead, "", ...change.diff];
    case "written":
      return [
        ...(change.backupPath === undefined
          ? []
          : [`Backed up ${change.path} to ${change.backupPath}.`]),
        writtenLead,
      ];
  }
}

function settingsLines(report: InstallReport): readonly string[] {
  const { settings } = report;
  if (report.action === "install") {
    return changeLines(
      settings,
      `Lomet would add its Claude Code hooks to ${settings.path}:`,
      `Added the Lomet hooks to ${settings.path}.`,
      `The Lomet hooks are already in ${settings.path}.`,
    );
  }
  return changeLines(
    settings,
    `Lomet would remove its Claude Code hooks from ${settings.path}:`,
    `Removed the Lomet hooks from ${settings.path}.`,
    `There are no Lomet hooks in ${settings.path}.`,
  );
}

function configLines(config: FileChange): readonly string[] {
  return changeLines(
    config,
    `Lomet would turn off the markdown view in ${config.path}:`,
    `Turned off the markdown view in ${config.path}.`,
    `The markdown view is already off in ${config.path}.`,
  );
}

function rerunCommand(report: InstallReport): string {
  if (report.action === "uninstall") return "lomet uninstall claude-code --yes";
  return report.disableMarkdownView
    ? "lomet install claude-code --no-markdown-view --yes"
    : "lomet install claude-code --yes";
}

/** stdout of `lomet install claude-code` and `lomet uninstall claude-code`. */
export function installReportLines(report: InstallReport): readonly string[] {
  const blocks: (readonly string[])[] = [settingsLines(report)];
  if (report.config !== undefined) blocks.push(configLines(report.config));
  const planned = [report.settings, report.config].filter((change) => change?.kind === "planned");
  if (planned.length > 0) {
    // "them", not "these changes", so the line with --no-markdown-view fits
    // 80 columns with the command on one line.
    const what = planned.length > 1 ? "them" : "this change";
    // One sentence a line, so it fits 80 columns.
    blocks.push([
      "Nothing was written.",
      `To write ${what}, run \`${rerunCommand(report)}\`.`,
      "Lomet backs up settings.json first.",
    ]);
  }
  if (report.settings.kind === "written" && report.action === "install") {
    blocks.push(["Start a new Claude Code session to load the hooks."]);
  }
  if (report.action === "install") {
    blocks.push(["To connect the memory tools, run this once:", `  ${report.mcpLine}`]);
  } else {
    blocks.push(["To disconnect the memory tools, run:", `  ${report.mcpLine}`]);
    if (report.dataDir !== undefined) {
      // One sentence a line: with the path it runs past 80 columns.
      blocks.push([`Your memory stays in ${report.dataDir}.`, "Lomet does not delete it."]);
    }
  }
  return blocks.flatMap((block, index) => (index === 0 ? block : ["", ...block])).map(safe);
}

const CLIENT_NAMES: Readonly<Record<PrintOnlyTarget, string>> = {
  codex: "Codex",
  antigravity: "Antigravity",
};

/** Which apps read the file, as docs/install-codex.md and install-antigravity.md say. */
function clientReadersLines(config: ClientConfig): readonly string[] {
  switch (config.target) {
    case "codex":
      return [
        "Put it at the end of the file.",
        "If the file already has [mcp_servers.lomet], replace that entry.",
        "The Codex CLI, the Codex IDE extension and Codex in the ChatGPT desktop app",
        "read this file.",
      ];
    case "antigravity":
      return [
        'If the file already has "mcpServers", add only the "lomet" entry inside it.',
        'If it already has a "lomet" entry, replace it.',
        "The Antigravity CLI and IDE read this file. To see the file the App reads,",
        "use Customizations > Installed > MCP Servers > Copy Config File Path.",
      ];
  }
}

function clientAddLines(config: ClientConfig): readonly string[] {
  if (config.addLine === undefined) return [];
  const lines = ["Or run this once instead:", `  ${config.addLine}`];
  if (config.target === "codex") {
    lines.push(
      "It does not set startup_timeout_sec, so Codex waits the default 10 seconds.",
      "Adding startup_timeout_sec = 30 to the entry gives a slow start more time.",
    );
  }
  return [""].concat(lines);
}

/**
 * stdout of `lomet install codex` and `lomet install antigravity`. The entry
 * stands alone between blank lines, not indented, so it pastes as it is.
 */
export function clientConfigLines(config: ClientConfig): readonly string[] {
  return [
    `To connect ${CLIENT_NAMES[config.target]}, add this to ${config.configPath}:`,
    "",
    ...config.block,
    "",
    ...clientReadersLines(config),
    ...clientAddLines(config),
    "",
    "The paths are those of the Node.js and Lomet that ran this command.",
    "If you upgrade Node.js, run this again and replace the entry.",
    "",
    "Nothing was written.",
    "Lomet does not edit this file.",
  ].map(safe);
}

/** stdout of `lomet uninstall codex` and `lomet uninstall antigravity`. */
export function clientUninstallLines(
  config: ClientConfig,
  dataDir: string | undefined,
): readonly string[] {
  const entry = config.target === "codex" ? "[mcp_servers.lomet]" : '"lomet"';
  return [
    `Lomet wrote nothing for ${CLIENT_NAMES[config.target]}, so there is nothing to uninstall.`,
    "",
    "To disconnect the memory tools, run:",
    `  ${config.removeLine}`,
    `Or delete the ${entry} entry from ${config.configPath}.`,
    ...(dataDir === undefined
      ? []
      : ["", `Your memory stays in ${dataDir}.`, "Lomet does not delete it."]),
  ].map(safe);
}

// ---------------------------------------------------------------- card commands

// Card text comes from the memory, so it is sanitized like repo text before
// it reaches the terminal (memory-design section 5). Line breaks become
// spaces first, so the words of two lines do not run together.
function oneLine(cardText: string, maxLength = 100, clean = safe): string {
  const flat = clean(cardText.split("\n").join(" "));
  const characters = Array.from(flat);
  return characters.length <= maxLength
    ? flat
    : `${characters.slice(0, maxLength - 3).join("")}...`;
}

/** Each line of a card's text, sanitized, indented under a label. */
function indentedText(cardText: string, indent: string): readonly string[] {
  return cardText.split("\n").map((line) => `${indent}${safe(line)}`);
}

/** `2026-11-26 03:00 UTC` from an ISO 8601 UTC time. */
function shownTime(at: IsoTime): string {
  return `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;
}

function cardMarks(card: Pick<Fact, "pinned" | "label">): string {
  return `${card.pinned ? " [pinned]" : ""}${card.label === "unconfirmed" ? " [unconfirmed]" : ""}`;
}

function cardRow(card: Pick<Fact, "id" | "status" | "kind" | "text" | "pinned" | "label">): string {
  return `${card.id}  ${card.status.padEnd(10)} ${card.kind.padEnd(10)} ${oneLine(card.text)}${cardMarks(card)}`;
}

function planCardRow(card: PlanCard): string {
  return `  ${card.id}  ${card.status.padEnd(10)} ${oneLine(card.text)}`;
}

function cards(count: number): string {
  return plural(count, "card", "cards");
}

function idList(ids: readonly string[]): string {
  return ids.join(", ");
}

function sourceText(source: CardSource): string {
  if (isAddedFromPipe(source)) return ADDED_BY_AI_ORIGIN_LINE;
  const client = source.actor.startsWith("ai:") ? safe(source.actor.slice("ai:".length)) : "";
  const by = client === "" ? "" : ` by ${client}`;
  switch (source.origin) {
    case "user_typed":
      return "typed by you in the Lomet CLI";
    case "user_stated":
      return `your words, sent${by}`;
    case "ai_inferred":
      return `inferred${by}`;
    case "tool":
      return `a tool result, sent${by}`;
    case "web":
      return `a web page, sent${by}`;
    case "file":
      return `a file, sent${by}`;
    case "agent":
      return `another agent, sent${by}`;
    case "markdown_edit":
      return `a change in the markdown view. ${MARKDOWN_EDIT_WHO}`;
  }
}

function showLines(card: Fact, source: CardSource, version: number): readonly string[] {
  const [firstLine = "", ...moreLines] = card.text.split("\n");
  const label = (name: string): string => `  ${`${name}:`.padEnd(13)}`;
  const used =
    card.lastUsedAt === null
      ? "never"
      : `${shownTime(card.lastUsedAt)} (${plural(card.useCount, "time", "times")})`;
  return [
    `Card ${card.id}`,
    `${label("Text")}${safe(firstLine)}`,
    ...moreLines.map((line) => `${" ".repeat(15)}${safe(line)}`),
    `${label("Kind")}${card.kind}`,
    `${label("Status")}${card.status}${card.label === null ? "" : `, ${card.label}`}`,
    `${label("AI")}${card.status === "current" ? "can use it" : "cannot see it"}`,
    `${label("Pinned")}${card.pinned ? "yes" : "no"}`,
    `${label("Source")}${sourceText(source)}`,
    ...(source.quote === null
      ? []
      : [`${label("Quote")}"${oneLine(source.quote, 200, safeEpisodeText)}"`]),
    // A pipe's mark is said in the Source line, not shown as a place.
    ...(source.sourceRef === null || isAddedFromPipe(source)
      ? []
      : [`${label("From")}${oneLine(source.sourceRef, 200, safeEpisodeText)}`]),
    `${label("First seen")}${shownTime(card.firstSeenAt)}`,
    `${label("Confirmed")}${card.lastConfirmedAt === null ? "not yet" : shownTime(card.lastConfirmedAt)}`,
    `${label("Last used")}${used}`,
    `${label("Scope")}${safe(card.scope)}`,
    `${label("Version")}${String(version)}`,
    ...(card.correctsId === null ? [] : [`${label("Corrects")}${card.correctsId}`]),
  ];
}

function listLines(report: Extract<CardReport, { kind: "list" }>): readonly string[] {
  const { cards: listed, filtered, hiddenCount, elsewhere } = report;
  // A pipe gets one line per card, then the counts line, and no sentences,
  // even when the list is empty.
  if (report.piped) {
    return [
      ...listed.map(cardRow),
      `cards=${String(listed.length)} superseded=${String(report.supersededCount)}`,
    ];
  }
  const hidden =
    hiddenCount === 0
      ? []
      : [
          // One sentence a line, so it fits 80 columns.
          `${String(hiddenCount)} more ${hiddenCount === 1 ? "is" : "are"} superseded, rejected or archived.`,
          "Run `lomet list --status all` to see them.",
        ];
  const footer = elsewhere.cards === 0 ? [] : ["", ...hiddenElsewhereLines(elsewhere, "list")];
  if (listed.length === 0) {
    return [
      elsewhere.cards > 0
        ? "No cards to show here."
        : filtered
          ? "No cards match."
          : "No cards yet. Add one with `lomet remember <text>`.",
      ...hidden,
      ...footer,
    ];
  }
  return [...listed.map(cardRow), "", `${cards(listed.length)}.`, ...hidden, ...footer];
}

/**
 * The end of `lomet list` and `lomet view` when cards of other projects
 * were left out (memory-design section 10). Without a
 * person at the keyboard `hidden` holds no secret project (memory/reach.ts),
 * so secret projects are named and counted only at a terminal, and a pipe
 * gets no footer for them at all.
 */
export function hiddenElsewhereLines(
  hidden: HiddenCards,
  command: "list" | "view",
): readonly string[] {
  if (hidden.cards === 0) return [];
  const projectsLine = `${PROJECT_INDENT}See your projects: lomet project list`;
  const secretOnly = hidden.secretNames.length === hidden.projects;
  if (!secretOnly) {
    return [
      `${plural(hidden.cards, "card", "cards")} in ${plural(hidden.projects, "other project", "other projects")} not shown${secretNote(hidden.secretNames.length)}.`,
      `${PROJECT_INDENT}To see a project's cards, open its folder and run: lomet ${command}`,
      projectsLine,
    ];
  }
  const cardsHidden = plural(hidden.cards, "card hidden", "cards hidden");
  return [
    `${cardsHidden} from secret projects: ${hidden.secretNames.map(safeName).join(", ")}.`,
    hidden.projects === 1
      ? `${PROJECT_INDENT}To see them, open that project's folder and run: lomet ${command}`
      : `${PROJECT_INDENT}To see them, open a secret project's folder and run: lomet ${command}`,
    projectsLine,
  ];
}

function rulesLines(approved: readonly Fact[], pending: readonly Fact[]): readonly string[] {
  if (approved.length === 0 && pending.length === 0) {
    return ["No rules yet. Add one with `lomet remember --kind rule <text>`."];
  }
  const rule = (card: Fact): readonly string[] => {
    const [first = "", ...rest] = card.text.split("\n");
    return [
      `  ${card.id}${card.pinned ? "  [pinned]" : ""}  ${safe(first)}`,
      ...rest.map((line) => `    ${safe(line)}`),
    ];
  };
  const blocks: string[] = [];
  // Two header lines: one would run past 80 columns.
  blocks.push(
    ...(approved.length === 0
      ? ["No approved rules yet."]
      : [
          "Approved rules (the AI can use these; pinned rules are sent when a session",
          "starts, resumes or is cleared, and again after compaction):",
        ]),
    ...approved.flatMap(rule),
  );
  if (pending.length > 0) {
    blocks.push(
      "",
      "Waiting for your approval (the AI cannot see these):",
      ...pending.flatMap(rule),
      "Approve one with `lomet approve <id>`, or turn it down with `lomet reject <id>`.",
    );
  }
  return blocks;
}

// Lines, not one string: the pause reply names the card id twice and would
// run past 80 columns, wrapping inside the resume command.
const CHANGE_DONE: Readonly<Record<ChangeName, (id: string) => readonly string[]>> = {
  edit: (id) => [`Edited card ${id}.`],
  pause: (id) => [
    `Set card ${id} aside.`,
    `The AI will not see it until you run \`lomet resume ${id}\`.`,
  ],
  resume: (id) => [`Put card ${id} back. The AI can use it again.`],
  pin: (id) => [`Pinned card ${id}.`],
  unpin: (id) => [`Unpinned card ${id}.`],
  approve: (id) => [`Approved card ${id}. The AI can use it now.`],
  reject: (id) => [`Turned down card ${id}. The AI will not see it.`],
};

const CHANGE_UNCHANGED: Readonly<Record<ChangeName, string>> = {
  edit: "already has that text and kind",
  pause: "is already set aside",
  resume: "is already current",
  pin: "is already pinned",
  unpin: "is not pinned",
  approve: "is already approved",
  reject: "is already turned down",
};

const OP_NOUN: Readonly<Record<OpType, string>> = {
  remember: "saving",
  edit: "edit",
  pause: "setting aside",
  resume: "putting back",
  approve: "approval",
  reject: "rejection",
  pin: "pin",
  unpin: "unpin",
  supersede: "replacement",
  archive: "archiving",
  undo: "undo",
  delete: "delete",
  // Not shown today: undo refuses an attest.
  attest: "file confirmation",
  // Not shown today: undo refuses a project op.
  project_create: "new project",
  project_update: "project change",
};

function undoHint(opId: string): string {
  return `To undo this, run \`lomet undo ${opId}\`.`;
}

function changedLines(report: Extract<CardReport, { kind: "changed" }>): readonly string[] {
  const { change, factId, replacedId, statusBefore } = report;
  let done = CHANGE_DONE[change](factId);
  if (change === "approve" && statusBefore === "current") done = [`Confirmed card ${factId}.`];
  if (replacedId !== null) {
    // One sentence a line: with both ids it runs past 80 columns.
    done = [
      `Approved card ${factId}.`,
      `It replaces card ${replacedId}, and the AI can use it now.`,
    ];
  }
  return [...done, undoHint(report.opId)];
}

/**
 * Where a new card went: the line
 * under the success line, or the one line of a pipe or `--quiet`.
 */
function savedPlaceLine(report: Extract<CardReport, { kind: "remembered" }>): string {
  const { place } = report;
  if (place.kind === "me") {
    return report.status === "current"
      ? `${PROJECT_INDENT}Saved in Me. The AI can see it in every project.`
      : // A pending card is not seen yet
        `${PROJECT_INDENT}Saved in Me. Once you approve it, the AI can see it in every project.`;
  }
  return place.secret
    ? `${PROJECT_INDENT}Saved in ${safeName(place.name)} [secret]. It stays in this project.`
    : `${PROJECT_INDENT}Saved in ${safeName(place.name)}.`;
}

function rememberedQuietLine(report: Extract<CardReport, { kind: "remembered" }>): string {
  const { place } = report;
  return [
    `project=${place.kind === "me" ? "Me" : quotedName(place.name)}`,
    `secret=${place.kind === "project" && place.secret ? "1" : "0"}`,
    `card=${report.factId}`,
  ].join(" ");
}

function rememberedLines(report: Extract<CardReport, { kind: "remembered" }>): readonly string[] {
  if (report.quiet) return [rememberedQuietLine(report)];
  const { factId } = report;
  const lines: string[] = [];
  if (report.status === "current") {
    lines.push(`Remembered card ${factId}. The AI can use it.`);
  } else if (report.cardKind === "rule") {
    // The id twice: as one line it runs past 80 columns. The first two
    // sentences fit together.
    lines.push(
      `Saved rule ${factId}. Every rule waits for your approval once.`,
      `Run \`lomet approve ${factId}\` to let the AI use it.`,
    );
  } else {
    // The id twice: as one line it runs past 80 columns.
    lines.push(
      `Saved card ${factId} as pending.`,
      `The AI cannot see it until you run \`lomet approve ${factId}\`.`,
    );
  }
  lines.push(savedPlaceLine(report));
  if (report.addedByAi) {
    lines.push(`${PROJECT_INDENT}It came from a pipe or script, so Lomet marks it as added by AI.`);
  }
  if (report.supersededId !== null) {
    lines.push(`It replaces card ${report.supersededId}, which had the same text.`);
  }
  lines.push(undoHint(report.opId));
  return lines;
}

function undoneLines(report: Extract<CardReport, { kind: "undone" }>): readonly string[] {
  const noun = OP_NOUN[report.undoneType];
  // The change id on a line of its own: with two ids one line runs past 80
  // columns.
  const lines = [
    `Undid the ${noun} of ${report.factIds.length === 1 ? "card" : "cards"} ${idList(report.factIds)}.`,
    `This was change ${report.undoneOpId}.`,
  ];
  if (report.undoneType === "remember") {
    lines.push("The card is kept as rejected, so the AI does not see it.");
  }
  return lines;
}

function promptsPlace(
  plan: DeletePlan,
): Extract<OptionalPlace, { kind: "recent-prompts" }> | undefined {
  for (const { place } of plan.places) if (place.kind === "recent-prompts") return place;
  return undefined;
}

function deletePlanLines(report: Extract<CardReport, { kind: "delete-plan" }>): readonly string[] {
  const { plan } = report;
  const prompts = promptsPlace(plan);
  const lines = ["Lomet will delete these for good:", ...plan.cards.map(planCardRow)];
  lines.push("  their earlier versions, their uses and the content of their change log");
  if (plan.episodeIds.length > 0) {
    lines.push(
      `  ${plural(plan.episodeIds.length, "original input", "original inputs")} (the text as it was first saved)`,
    );
  }
  if (plan.deletesRecentPrompts && prompts !== undefined) {
    lines.push("  every recent prompt Lomet keeps for quote checks");
  }
  lines.push("", "Lomet will keep:");
  for (const episodeId of plan.keptEpisodeIds) {
    lines.push(`  the original input ${episodeId}, which still holds the text`);
  }
  if (!plan.deletesRecentPrompts && prompts !== undefined) {
    lines.push(
      `  ${plural(prompts.count, "recent prompt", "recent prompts")}, which may hold the text until ${shownTime(prompts.lastAgesOutAt)}`,
    );
  }
  lines.push(
    `  copies of brain.db you made before now (for example in ${safe(report.backupsDir)}),`,
    "  which still hold these cards",
    "",
    "This cannot be undone.",
    `Delete code: ${report.code}. It works until ${shownTime(report.expiresAt)} (10 minutes).`,
    "To delete, run this yourself in a terminal, then type the codes when asked:",
    `  ${confirmCommand(plan.rootId)}`,
  );
  return lines;
}

/** The second step, without the code: the code is typed at a prompt (memory-design section 8.6). */
function confirmCommand(id: string): string {
  return `lomet delete ${id} --confirm`;
}

/** Type the code yourself, in a terminal: the action line of every confirm refusal. */
function typeInTerminal(id: string): string {
  return `Run \`${confirmCommand(id)}\`, then type the codes.`;
}

/** The prompt for the delete code; the answer is read on the same line. */
export function deleteCodePrompt(id: string): string {
  return safe(`Type the delete code for card ${id}: `);
}

// ---------------------------------------------------------------- confirm code

/** What a confirm code is for, as the end of "Type <code> to ...". */
function confirmActionWords(action: ConfirmAction): string {
  switch (action.kind) {
    case "approve":
    case "ask-yes":
      return `approve card ${action.id}`;
    case "pin":
      return `pin card ${action.id}`;
    case "unpin":
      return `unpin card ${action.id}`;
    case "edit":
      return `change card ${action.id}`;
    case "review":
      return "approve lessons for Me";
    case "undo":
      return `undo change ${action.opId}`;
    case "not-secret":
      return `make ${safeName(action.name)} not secret`;
    case "list-all":
      return "list the cards of every project";
    case "show-elsewhere":
      return `show card ${action.id} from another project`;
    case "delete":
      return `delete card ${action.id} for good`;
  }
}

/**
 * Lines of card text above the code for a pin or unpin, which leave the text
 * as it is; a longer text is cut and points to `lomet show`, which shows
 * that same text.
 */
const PREVIEW_LINES = 4;

/**
 * A card above a confirm code: its id in full, kind and status, and its
 * text quoted, stripped of control and invisible characters as `lomet
 * show` strips them. `length`: the whole text, for a change that approves
 * words (approve, ask yes, edit, undo), so the code confirms all of them;
 * or cut after PREVIEW_LINES lines, for a pin or unpin.
 */
function cardPreviewLines(card: CardPreview, length: "whole" | "cut"): readonly string[] {
  const marks = [card.kind, card.status, ...(card.pinned ? ["pinned"] : [])].join(", ");
  const head =
    card.moment === "now"
      ? `Card ${card.id} (${marks}):`
      : `Card ${card.id} after this (${marks}):`;
  const quoted = `"${oneLine(card.text, Number.POSITIVE_INFINITY, safeEpisodeText)}"`;
  const whole = wrappedLines(quoted, PROJECT_INDENT, Number.POSITIVE_INFINITY);
  if (length === "whole" || whole.length <= PREVIEW_LINES) return [safe(head), ...whole];
  return [
    safe(head),
    ...wrappedLines(quoted, PROJECT_INDENT, PREVIEW_LINES),
    `${PROJECT_INDENT}The text is cut here. To read all of it: lomet show ${safe(card.id)}`,
  ];
}

/**
 * The prompt for a confirm code (memory-design section 10), shown on the
 * controlling terminal. The answer is typed on the same line. A change to
 * a card shows the card first, so the code confirms what is on the screen.
 */
export function confirmCodePrompt(action: ConfirmAction, code: string): string {
  const line = safe(`Type ${code} to ${confirmActionWords(action)}: `);
  switch (action.kind) {
    case "approve":
    case "ask-yes":
    case "edit":
      return [...cardPreviewLines(action.card, "whole"), line].join("\n");
    case "pin":
    case "unpin":
      return [...cardPreviewLines(action.card, "cut"), line].join("\n");
    case "undo":
      return [...action.cards.flatMap((card) => cardPreviewLines(card, "whole")), line].join("\n");
    default:
      break;
  }
  if (action.kind !== "not-secret") return line;
  const name = safeName(action.name);
  return [
    `Make ${name} not secret?`,
    `${PROJECT_INDENT}After this, Lomet can suggest lessons from it for Me,`,
    `${PROJECT_INDENT}and they will show "${name}" as where they came from.`,
    `${PROJECT_INDENT}Press Enter to cancel.`,
    line,
  ].join("\n");
}

/** What did not happen when a confirm code did not confirm. */
function confirmNothing(action: ConfirmAction): string {
  switch (action.kind) {
    case "approve":
    case "ask-yes":
    case "review":
      return "Nothing was approved.";
    case "list-all":
    case "show-elsewhere":
      return "Nothing was shown.";
    case "pin":
    case "unpin":
    case "edit":
    case "undo":
    case "not-secret":
      return "Nothing was changed.";
    case "delete":
      return "Nothing was deleted.";
  }
}

/** stderr when a confirm code did not confirm (exit 1). No second try is offered. */
export function confirmRefusalLines(
  refusal: ConfirmRefusal,
  action: ConfirmAction,
): readonly string[] {
  const nothing = confirmNothing(action);
  switch (refusal) {
    case "no-keyboard":
      return [
        `This needs you at the keyboard. ${nothing}`,
        `${PROJECT_INDENT}Run it yourself in a terminal.`,
      ];
    case "not-typed":
      return [
        `lomet: no code was typed. ${nothing}`,
        "Run the command again in a terminal and type the code it shows.",
      ];
    case "wrong-code":
      return [
        `lomet: that is not the code shown. ${nothing}`,
        "Run the command again and type the new code it shows.",
      ];
  }
}

function deletedLines(deleted: Deleted): readonly string[] {
  const lines = [`Deleted ${cards(deleted.cardIds.length)} for good: ${idList(deleted.cardIds)}.`];
  if (deleted.episodeIds.length > 0) {
    lines.push(
      `Deleted ${plural(deleted.episodeIds.length, "original input", "original inputs")}.`,
    );
  }
  if (deleted.recentPromptsDeleted > 0) {
    lines.push(
      `Deleted ${plural(deleted.recentPromptsDeleted, "recent prompt", "recent prompts")}.`,
    );
  }
  for (const episodeId of deleted.keptEpisodeIds) {
    lines.push(`Kept the original input ${episodeId}, which still holds the text.`);
  }
  if (deleted.recentPromptsKept > 0) {
    lines.push(
      deleted.recentPromptsKept === 1
        ? "Kept 1 recent prompt. It may hold the text until it is 24 hours old."
        : `Kept ${String(deleted.recentPromptsKept)} recent prompts. They may hold the text until they are 24 hours old.`,
    );
  }
  lines.push("Copies of brain.db made before the delete still hold these cards.");
  if (deleted.finish.kind !== "not-finished") {
    // Success covers only the places in the final plan (section 8): when the
    // user kept a place, the text is still there, as the lines above say.
    const keptSome = deleted.keptEpisodeIds.length > 0 || deleted.recentPromptsKept > 0;
    lines.push(
      keptSome
        ? "The deleted cards are gone from the memory database and the markdown view."
        : "The text is gone from the memory database and the markdown view.",
    );
  }
  return lines;
}

/** stdout of a card command. */
export function cardReportLines(report: CardReport): readonly string[] {
  switch (report.kind) {
    case "remembered":
      return rememberedLines(report);
    case "changed":
      return changedLines(report);
    case "unchanged":
      return [`Card ${report.factId} ${CHANGE_UNCHANGED[report.change]}. Nothing changed.`];
    case "list":
      return listLines(report);
    case "show":
      return showLines(report.card, report.source, report.version);
    case "rules":
      return rulesLines(report.approved, report.pending);
    case "undone":
      return undoneLines(report);
    case "delete-plan":
      return deletePlanLines(report);
    case "deleted":
      return deletedLines(report.deleted);
    case "checked":
      return checkedLines(report);
  }
}

// ------------------------------------------- delete --finish --confirm-checked

/**
 * Shown on stderr before the prompt for the file's name, with the name on
 * the prompt line. Path and name are shown escaped, never stripped.
 * `deletedCards` is the number of cards whose delete waits (the record's
 * ops): the user confirms the file holds none of their texts, so with more
 * than one the prompt says how many.
 */
export function confirmCheckedPrompt(
  filePath: string,
  fileName: string,
  deletedCards: number,
): string {
  const several = deletedCards > 1;
  return [
    several
      ? `${String(deletedCards)} deletes are waiting for this file, and Lomet cannot check it:`
      : "A delete is waiting for this file, and Lomet cannot check it:",
    `  ${shownFilePath(filePath)}`,
    several
      ? `Confirm only if you have removed the text of all ${String(deletedCards)} deletes yourself.`
      : "Confirm only if you have removed the deleted text yourself.",
    "Lomet checks the file once more after you type its name.",
    "If it still cannot tell, it takes your word and stops waiting for it.",
    "This cannot be undone.",
    `Type the file name (${shownFilePath(fileName)}) to confirm: `,
  ].join("\n");
}

function checkedLines(report: Extract<CardReport, { kind: "checked" }>): readonly string[] {
  const lines = [
    "You confirmed that this file no longer has the deleted text:",
    `  ${shownFilePath(report.filePath)}`,
    "Lomet stopped waiting for it. See `lomet changes`.",
  ];
  if (report.finish.kind !== "not-finished") lines.push("The delete is finished.");
  return lines;
}

/** The action line of the terminal refusals: what to run, by hand. */
const CONFIRM_CHECKED_YOURSELF =
  "Run the command yourself in a terminal, then type the file name when asked.";

const DOCTOR_LISTS_FILES = "Run `lomet doctor` to see the files a delete waits for.";

/**
 * Two lines each, like every card refusal (D6): the path goes in the first
 * line, shown escaped, so a long path runs past 80 columns there.
 */
function confirmCheckedRefusalLines(
  refusal: Extract<
    CardRefusal,
    {
      kind:
        | "checked-in-ai-session"
        | "checked-without-terminal"
        | "checked-not-waiting"
        | "checked-still-has-text"
        | "checked-now-clean"
        | "checked-name-not-typed"
        | "checked-name-mismatch"
        | "checked-ambiguous"
        | "checked-record-changed";
    }
  >,
): readonly string[] {
  switch (refusal.kind) {
    case "checked-in-ai-session":
      return [
        "lomet: a file cannot be confirmed in a Claude Code session. Nothing was changed.",
        CONFIRM_CHECKED_YOURSELF,
      ];
    case "checked-without-terminal":
      return [
        "lomet: a file is confirmed only in a terminal. Nothing was changed.",
        refusal.looksLikeAi
          ? "It looks like an AI tool ran this command. Run it yourself in a terminal."
          : CONFIRM_CHECKED_YOURSELF,
      ];
    case "checked-not-waiting":
      return [
        `lomet: no delete is waiting for ${shownFilePath(refusal.path)}. Nothing was changed.`,
        "Run `lomet doctor` and paste the path exactly as shown there.",
      ];
    case "checked-still-has-text":
      return [
        `lomet: ${shownFilePath(refusal.path)} still has the deleted text. Nothing was changed.`,
        "Remove the text, then run `lomet doctor`.",
      ];
    case "checked-now-clean":
      return [
        `lomet: no deleted text is in ${shownFilePath(refusal.path)}, or the file is gone. Nothing was changed.`,
        "Run `lomet doctor` to finish the delete.",
      ];
    case "checked-name-not-typed":
      return [
        "lomet: no file name was typed. Nothing was changed.",
        "Run the command again and type the file name when asked.",
      ];
    case "checked-ambiguous":
      return [
        `lomet: ${shownFilePath(refusal.path)} names more than one waiting file. Nothing was changed.`,
        "Use the path inside the data folder, with its hidden characters as they are.",
      ];
    case "checked-record-changed":
      return [
        "lomet: this file's record changed while you were asked. Nothing was changed.",
        "Run `lomet doctor`. If the file is still listed, check it again, then confirm.",
      ];
    case "checked-name-mismatch":
      return [
        "lomet: that is not the file name. Nothing was changed.",
        `Run the command again and type ${shownFilePath(refusal.name)} when asked.`,
      ];
  }
}

/** The card at the top of the delete screen. */
export function deleteHeaderLines(card: PlanCard): readonly string[] {
  return [
    `Card ${card.id} (${card.status}, ${card.kind}${card.pinned ? ", pinned" : ""}):`,
    ...indentedText(card.text, "  "),
    "",
  ];
}

function placeSummary(place: OptionalPlace): string {
  switch (place.kind) {
    case "shared-episode":
      return `the original input, also the source of ${cards(place.citedBy.length)}: ${idList(place.citedBy.map((card) => card.id))}`;
    case "chain-card":
      return `an earlier or later version (${place.card.status}): ${oneLine(place.card.text, 60)}`;
    case "recent-prompts":
      return `${plural(place.count, "recent prompt", "recent prompts")}, ${String(place.matching)} with this text, kept until ${shownTime(place.lastAgesOutAt)}`;
  }
}

/** Without a terminal: every optional place, with the reference --also takes. */
export function deletePlacesLines(plan: DeletePlan): readonly string[] {
  if (plan.places.length === 0) return [];
  const width = Math.max(...plan.places.map(({ place }) => place.ref.length));
  return [
    // One sentence a line, so it fits 80 columns.
    "Other places may hold the same text.",
    "Lomet keeps them unless you name them with --also <ref>:",
    ...plan.places.map(
      ({ place, answer }) =>
        `  ${place.ref.padEnd(width)}  ${answer === true ? "[included] " : ""}${placeSummary(place)}`,
    ),
    "",
  ];
}

/** In a terminal: one question per optional place; the default is no. */
export function deleteQuestionText(place: OptionalPlace): readonly string[] {
  switch (place.kind) {
    case "shared-episode":
      return [
        "The original input of this card is also the source of:",
        ...place.citedBy.map(planCardRow),
        "Delete those cards and the original input too? [y/N]",
      ];
    case "chain-card":
      return [
        "An earlier or later version of this card may hold the same text:",
        planCardRow(place.card),
        "Delete it too? [y/N]",
      ];
    case "recent-prompts":
      return [
        // The first sentence on its own line, so the rest fits 80 columns.
        "Lomet keeps your recent prompts for 24 hours to check quotes.",
        `There ${place.count === 1 ? "is 1" : `are ${String(place.count)}`}, and ${String(place.matching)} ${place.matching === 1 ? "holds" : "hold"} this text. All are gone by ${shownTime(place.lastAgesOutAt)}.`,
        "Delete all recent prompts now? [y/N]",
      ];
  }
}

/** A typed answer to a yes or no question; anything but yes is no. */
export function isYesAnswer(answer: string | undefined): boolean {
  const folded = answer?.trim().toLowerCase();
  return folded === "y" || folded === "yes";
}

/**
 * What a committed delete still has to do (section 8.4), as the delete and
 * `lomet doctor` both report it. `view` is Lomet's own part of the markdown
 * view step: done, off with old pages Lomet does not clean, left because
 * config.toml could not be used (doctor only), or a page Lomet could not
 * write, read or record. `editedFiles` are files the user edited that still
 * hold the text; Lomet leaves them as they are, so no write failed there.
 * `uncheckedFiles` are files the user edited that Lomet cannot check (its
 * key is missing, the record is from before line checks, the text was too
 * short to check, or the file cannot be read). `concurrent`: another delete
 * left steps of its own while this one ran.
 */
interface DeleteLeft {
  readonly view: "done" | "off" | "config" | "write";
  /** OS paths. */
  readonly editedFiles: readonly string[];
  /**
   * OS paths of pages Lomet wrote that still hold the text. Named only when
   * the view step is otherwise done: the off view line, or a failed write,
   * already covers them.
   */
  readonly pageFiles: readonly string[];
  /** OS paths. */
  readonly uncheckedFiles: readonly string[];
  readonly concurrent: boolean;
  readonly checkpoint: boolean;
  /** What the log may hold while the checkpoint is left. */
  readonly logHolds: LogHolds;
  /** `<dataDir>/config.toml`, as a path on this OS. */
  readonly configPath: string;
}

/** Under a numbered step `  N. `, a line lines up with the step's text. */
const STEP_TEXT_INDENT = "     ";
/** Under a reason `  - `, a line lines up with the reason's text. */
const REASON_TEXT_INDENT = "    ";

/**
 * The checkpoint reason. After a confirm whose delete had already
 * checkpointed its text, what the log may hold is the confirmed file's
 * HMACs, not the text. Each is a reason's first
 * line and the lines under it; the HMAC one is broken after the semicolon,
 * like the edited-file reasons.
 */
const LOG_HOLDS_TEXT: Readonly<Record<LogHolds, readonly string[]>> = {
  text: ["the database log may hold the text; memory is in use"],
  fingerprints: [
    "the database log may hold a check of the file, not the text;",
    `${REASON_TEXT_INDENT}memory is in use`,
  ],
};

/**
 * A path of a file the user is asked to open. Control and invisible
 * characters are shown escaped, never stripped: a path without them names a
 * file that is not there. Scope names cannot hold them (remember.ts), but a
 * file name in mine/ is the user's choice.
 */
function shownFilePath(filePath: string): string {
  return escapeHiddenCharacters(filePath);
}

/** The step for files the user edited: one path in the line, or one path a line. */
function removeEditedTextStep(editedFiles: readonly string[]): readonly string[] {
  const [only, ...more] = editedFiles.map(shownFilePath);
  if (only === undefined) return [];
  if (more.length === 0) return [`Remove the text from ${only} yourself`];
  return [
    "Remove the text from these files yourself:",
    ...[only, ...more].map((file) => `${STEP_TEXT_INDENT}${file}`),
  ];
}

/**
 * The step for files the user edited that Lomet cannot check, with one path
 * a line under it: the step is long, so a path in it would run past 80
 * columns.
 */
function checkUncheckedFilesStep(uncheckedFiles: readonly string[]): readonly string[] {
  const files = uncheckedFiles.map(shownFilePath);
  if (files.length === 0) return [];
  // What the log may hold, then the way to tell Lomet the file is
  // checked. The command keeps
  // `<path>`: a path in it would run past 80 columns.
  return [
    files.length === 1
      ? "Check this file and remove the text if it is still there:"
      : "Check these files and remove the text where it is still there:",
    ...files.map((file) => `${STEP_TEXT_INDENT}${file}`),
    `${STEP_TEXT_INDENT}Then run \`lomet delete --finish --confirm-checked <path>\`${files.length === 1 ? "" : " for each"}`,
  ];
}

/** The last step: as a numbered step, and as the only line when nothing else is left. */
interface LastStep {
  readonly step: string;
  readonly alone: string;
}

/**
 * One `  - ` line per step still left, then only the steps that help with
 * those. With no view or checkpoint step
 * left, the steps ran but Lomet could not record that, so doctor runs them
 * again. Closing other programs helps only the checkpoint, so it is advised
 * only then. A file the user edited is not a write failure: Lomet leaves
 * it, so the user removes the text.
 */
function deleteLeftLines(left: DeleteLeft, last: LastStep): readonly string[] {
  const configPath = safe(left.configPath);
  // Each reason and each step is its first line and the lines under it.
  const reasons: (readonly string[])[] = [];
  const steps: (readonly string[])[] = [];
  switch (left.view) {
    case "done":
      break;
    case "off":
      reasons.push(["old markdown pages may hold the text; the view is off"]);
      steps.push([`Set view.enabled = true in ${configPath}`]);
      break;
    case "config":
      reasons.push(["the markdown view could not be cleaned"]);
      steps.push([`Fix ${configPath}; see the config line above`]);
      break;
    case "write":
      reasons.push(["the markdown view could not be cleaned"]);
      break;
  }
  const pageFiles = left.view === "done" ? left.pageFiles : [];
  if (pageFiles.length > 0) reasons.push(["an old markdown page still has the text"]);
  if (left.editedFiles.length > 0) {
    // Broken after the semicolon: on one line it runs past 80 columns.
    reasons.push([
      "a markdown file you edited still has the text;",
      `${REASON_TEXT_INDENT}Lomet does not change your edits`,
    ]);
  }
  if (left.uncheckedFiles.length > 0) {
    // Broken after the semicolon like the line
    // above. Not "markdown file": any file under the view root can be here.
    reasons.push([
      "a file you edited may still have the text;",
      `${REASON_TEXT_INDENT}Lomet cannot check it`,
    ]);
  }
  if (left.checkpoint) {
    reasons.push(LOG_HOLDS_TEXT[left.logHolds]);
    steps.push(["Close AI sessions and other programs that use Lomet"]);
  }
  if (left.concurrent) reasons.push(["another delete ran at the same time and has not finished"]);
  if (left.view === "write") steps.push(["Check that Lomet can write to the view folder"]);
  const textFiles = [...left.editedFiles, ...pageFiles];
  if (textFiles.length > 0) steps.push(removeEditedTextStep(textFiles));
  if (left.uncheckedFiles.length > 0) steps.push(checkUncheckedFilesStep(left.uncheckedFiles));
  if (reasons.length === 0) reasons.push(["Lomet could not record that the last steps are done"]);
  const reasonLines = reasons.flatMap(([first = "", ...under]) => [`  - ${first}`, ...under]);
  if (steps.length === 0) return [...reasonLines, last.alone];
  return [
    ...reasonLines,
    "To finish:",
    ...[...steps, [last.step]].flatMap(([first = "", ...under], index) => [
      `  ${String(index + 1)}. ${first}`,
      ...under,
    ]),
  ];
}

/** stderr after a delete that committed but is not complete on disk (section 8.4). */
export function deleteNotFinishedLines(
  finish: Extract<FinishOutcome, { kind: "not-finished" }>,
  configPath: string,
  editedFiles: readonly string[],
  uncheckedFiles: readonly string[] = [],
  logHolds: LogHolds = "text",
  pageFiles: readonly string[] = [],
): readonly string[] {
  // Doctor cannot clean an off view either, so it has to be turned on first.
  const viewOff = finish.failures.some((failure) => failure.step === "view-off");
  const writeFailed = finish.failures.some((failure) => failure.step === "view");
  const concurrent = finish.failures.some((failure) => failure.step === "concurrent");
  const view = !finish.viewLeft ? "done" : viewOff ? "off" : writeFailed ? "write" : "done";
  return [
    "lomet: the delete is not finished.",
    "The cards are gone and the AI cannot see them. Still left:",
    ...deleteLeftLines(
      {
        view,
        editedFiles,
        pageFiles,
        uncheckedFiles,
        concurrent,
        checkpoint: finish.checkpointLeft,
        logHolds,
        configPath,
      },
      { step: "Run `lomet doctor`", alone: "Run `lomet doctor` to finish the delete." },
    ),
  ];
}

/** stderr when a change was saved but the markdown view was not updated. */
export function viewNotUpdatedLines(problem: ViewProblem): readonly string[] {
  const count = problem.failures + problem.storeErrors;
  return [
    `lomet: the change is saved, but the markdown view was not updated (${plural(count, "problem", "problems")}).`,
    "Check that Lomet can write to the view folder inside its data folder.",
  ];
}

const CHANGE_VERB: Readonly<Record<ChangeName, string>> = {
  edit: "edit",
  pause: "set aside",
  resume: "put back",
  pin: "pin",
  unpin: "unpin",
  approve: "approve",
  reject: "turn down",
};

const WRONG_STATUS_ACTION: Readonly<Record<ChangeName, (id: string) => string>> = {
  edit: (id) => `Run \`lomet show ${id}\` to see the card.`,
  pause: () => "Only a current card can be set aside.",
  resume: () => "Only a set-aside card can be put back.",
  pin: () => "Only a current card can be pinned. Approve it or put it back first.",
  unpin: (id) => `Run \`lomet show ${id}\` to see the card.`,
  approve: () => "Only a pending or current card can be approved.",
  reject: () => "Only a pending or unclear card can be turned down.",
};

/**
 * A status in card command refusals: the status value, the word `--status`
 * takes, except that a paused card reads "set aside".
 */
const CARD_STATUS_NAMES: Readonly<Record<FactStatus, string>> = {
  current: "current",
  unclear: "unclear",
  pending: "pending",
  paused: "set aside",
  rejected: "rejected",
  superseded: "superseded",
  archived: "archived",
};

// A sentence on its own line between the first line and the action: with
// the reason and the reject command, two lines run past 80 columns
const STALE_REASON_TEXT: Readonly<Record<CorrectionStaleReason, string>> = {
  deleted: "The card it corrects was deleted.",
  "not-current": "The card it corrects is no longer current.",
  edited: "The card it corrects changed after this correction was made.",
};

/** `lomet undo` of a change that can never be undone. */
function notUndoableLines(opId: string, type: NotUndoableOpType): readonly string[] {
  switch (type) {
    case "attest":
      return [
        `lomet: change ${opId}, a file confirmation, cannot be undone.`,
        "If the file still has the deleted text, remove it yourself.",
      ];
    case "delete":
      return [
        `lomet: change ${opId} is a permanent delete, which cannot be undone.`,
        "Add the card again with `lomet remember` if you need it.",
      ];
    case "project_create":
    case "project_update":
      return [
        `lomet: change ${opId} is a change to a project, which cannot be undone.`,
        "See your projects: lomet project list",
      ];
  }
}

/** stderr when a card command changed nothing (exit 1). */
export function cardRefusalLines(refusal: CardRefusal): readonly string[] {
  const lines = ((): readonly string[] => {
    switch (refusal.kind) {
      case "card-not-found":
        return [
          `lomet: no card has the id ${refusal.id}.`,
          "Run `lomet list` to see your cards and their ids.",
        ];
      case "wrong-status":
        return [
          `lomet: cannot ${CHANGE_VERB[refusal.change]} card ${refusal.id} because it is ${CARD_STATUS_NAMES[refusal.status]}.`,
          WRONG_STATUS_ACTION[refusal.change](refusal.id),
        ];
      case "empty-text":
        return [
          "lomet: the card text is empty.",
          "Type the text after the command, like `lomet remember Use pnpm in this repo`.",
        ];
      case "invalid-scope":
        return [
          "lomet: a scope is up to 64 letters, digits, - _ . /, and single spaces.",
          "Pass a topic name, not an instruction, or leave --scope out to use global.",
        ];
      case "correction-stale":
        return [
          `lomet: cannot approve card ${refusal.id}. Nothing was changed.`,
          STALE_REASON_TEXT[refusal.reason],
          `Run \`lomet reject ${refusal.id}\`, or correct the current card.`,
        ];
      case "unknown-place":
        return [
          `lomet: \`${refusal.ref}\` does not hold the text of card ${refusal.id}.`,
          `Run \`lomet delete ${refusal.id}\` without --also to see the places.`,
        ];
      case "no-code":
        return [
          `lomet: there is no delete code for card ${refusal.id}. Nothing was deleted.`,
          `Run \`lomet delete ${refusal.id}\` first to get one.`,
        ];
      case "code-mismatch":
        return [
          `lomet: that is not the delete code for card ${refusal.id}. Nothing was deleted.`,
          `Check the code, or run \`lomet delete ${refusal.id}\` for a new one.`,
        ];
      case "code-expired":
        return [
          `lomet: the delete code for card ${refusal.id} has expired. Nothing was deleted.`,
          `Run \`lomet delete ${refusal.id}\` to get a new code.`,
        ];
      // Says why the code stopped working, so it does not read as a fault.
      case "code-locked":
        return [
          `lomet: wrong delete code for card ${refusal.id}, ${String(refusal.wrongTries)} times.`,
          `Run \`lomet delete ${refusal.id}\` to get a new code.`,
        ];
      case "plan-changed":
        return [
          "lomet: the places that hold this text have changed. Nothing was deleted.",
          `Run \`lomet delete ${refusal.id}\` again to see the new list.`,
        ];
      case "confirm-in-ai-session":
        return [
          "lomet: cannot confirm a delete in a Claude Code session. Nothing was deleted.",
          typeInTerminal(refusal.id),
        ];
      // Running the same command in the same terminal would refuse again.
      case "confirm-claudecode":
        return [
          "lomet: CLAUDECODE=1 is set, so this looks like an AI tool. Nothing was deleted.",
          "If you are typing this yourself, run it in a terminal outside your editor.",
        ];
      // Three lines only when it looks like an AI ran this: the command with
      // a ULID already fills 76 columns.
      case "confirm-without-terminal":
        return [
          "lomet: a delete is confirmed only in a terminal. Nothing was deleted.",
          ...(refusal.looksLikeAi ? ["It looks like an AI tool ran this command."] : []),
          typeInTerminal(refusal.id),
        ];
      case "code-not-typed":
        return [
          "lomet: no code was typed. Nothing was deleted.",
          `Run \`${confirmCommand(refusal.id)}\` again and type the code.`,
        ];
      case "op-not-found":
        return [
          `lomet: no change has the id ${refusal.opId}.`,
          "Check the id. Every change prints the command that undoes it.",
        ];
      case "nothing-to-undo":
        return [
          "lomet: there is no change of yours left to undo.",
          "To undo a change Lomet or an AI made, pass its id: `lomet undo <id>`.",
        ];
      case "undo-of-undo":
        return [
          `lomet: change ${refusal.opId} is an undo, and an undo cannot be undone.`,
          "Make the change again instead.",
        ];
      case "not-undoable":
        return notUndoableLines(refusal.opId, refusal.type);
      case "checked-in-ai-session":
      case "checked-without-terminal":
      case "checked-not-waiting":
      case "checked-still-has-text":
      case "checked-now-clean":
      case "checked-name-not-typed":
      case "checked-name-mismatch":
      case "checked-ambiguous":
      case "checked-record-changed":
        return confirmCheckedRefusalLines(refusal);
      case "already-undone":
        return [
          `lomet: change ${refusal.opId} was already undone by change ${refusal.undoneBy}.`,
          "Nothing was changed.",
        ];
      case "content-deleted":
        return [
          `lomet: change ${refusal.opId} names a card that was deleted for good, so it cannot be undone.`,
          "Nothing was changed.",
        ];
      case "card-changed":
        return [
          `lomet: card ${refusal.factId} changed after ${refusal.opId}.`,
          `Undo the newer change first, or run \`lomet edit ${refusal.factId}\`.`,
        ];
      case "undo-swap-first":
        return [
          `lomet: this card replaced another card in change ${refusal.swapOpId}, which is still in place.`,
          `Run \`lomet undo ${refusal.swapOpId}\` first, then \`lomet undo ${refusal.opId}\`.`,
        ];
      case "lesson-cancelled":
        return [
          `lomet: change ${refusal.opId} canceled a lesson when its project was made secret,`,
          `${PROJECT_INDENT}so it cannot be undone. Nothing was changed.`,
          `${PROJECT_INDENT}See what AI sees now: lomet now`,
        ];
      case "lesson-needs-keyboard":
        return [
          "Undoing this puts a lesson in Me, so it needs you at the keyboard.",
          `${PROJECT_INDENT}Nothing was changed.`,
          `${PROJECT_INDENT}Run this in a terminal: lomet undo ${refusal.opId}`,
        ];
      case "undo-needs-keyboard":
        // The same shape as the Me card lines.
        return refusal.oneLine
          ? [`refused=needs-keyboard command=undo change=${refusal.opId} card=${refusal.cardId}`]
          : [
              `Undoing this changes what AI gets from card ${refusal.cardId},`,
              `${PROJECT_INDENT}so it needs you at the keyboard. Nothing was changed.`,
              `${PROJECT_INDENT}Run this in a terminal: lomet undo ${refusal.opId}`,
            ];
      case "changed-since-shown":
        return [
          `lomet: card ${refusal.id} changed after it was shown. ${refusal.change === "approve" ? "Nothing was approved." : "Nothing was changed."}`,
          `Read it again with \`lomet show ${refusal.id}\`, then run the command again.`,
        ];
      case "lesson-edit-needs-keyboard":
        return [
          "Editing a lesson needs you at the keyboard. Nothing was changed.",
          `${PROJECT_INDENT}Run lomet review in a terminal.`,
        ];
      case "me-card-needs-keyboard":
        return meCardNeedsKeyboardLines(refusal);
      case "rule-edit-needs-keyboard":
        // The same shape as the Me card lines.
        return refusal.oneLine
          ? [`refused=needs-keyboard command=edit card=${refusal.id} kind=rule`]
          : [
              "Changing a rule needs you at the keyboard. Nothing was changed.",
              `${PROJECT_INDENT}Run this in a terminal: lomet edit ${refusal.id}`,
            ];
      case "own-card-edit-needs-keyboard":
        // The same shape as the Me card lines.
        return refusal.oneLine
          ? [`refused=needs-keyboard command=edit card=${refusal.id} added-by=user`]
          : [
              "Changing a card you saved needs you at the keyboard. Nothing was changed.",
              `${PROJECT_INDENT}Run this in a terminal: lomet edit ${refusal.id}`,
            ];
      case "pin-needs-keyboard":
        // The same shape as the Me card lines.
        return refusal.oneLine
          ? [`refused=needs-keyboard command=${refusal.command} card=${refusal.id}`]
          : [
              `${refusal.command === "pin" ? "Pinning" : "Unpinning"} a card needs you at the keyboard. Nothing was changed.`,
              `${PROJECT_INDENT}Run this in a terminal: lomet ${refusal.command} ${refusal.id}`,
            ];
      case "confirm-refused":
        return confirmRefusalLines(refusal.refusal, refusal.action);
      case "lesson-no-source":
        return [
          `lomet: lesson ${refusal.id} has no source card left, so it can't go to Me.`,
          `${PROJECT_INDENT}Nothing was approved.`,
          `${PROJECT_INDENT}Discard it: lomet reject ${refusal.id}`,
        ];
      case "project-variable-unknown":
        return refusal.secret
          ? projectEnvSecretOutsideLines(refusal.name, "write")
          : projectEnvUnknownLines(refusal.name, "write");
      case "approve-needs-keyboard":
        return approveNeedsKeyboardLines(
          refusal.command,
          refusal.id,
          refusal.lesson,
          refusal.editorTerminal,
        );
      case "all-needs-keyboard":
        return [
          `lomet ${refusal.command} --all needs you at the keyboard. Nothing was shown.`,
          `${PROJECT_INDENT}Run it in a terminal.`,
        ];
      case "card-elsewhere":
        return cardElsewhereLines(refusal.id, refusal.command, refusal.project);
      case "lesson-text":
        return lessonTextProblemLines(refusal.problem);
    }
  })();
  return lines.map(safe);
}

/**
 * Changing, deleting or undoing a change to a card in Me without a person
 * at the keyboard; a pipe
 * gets one line of key=value pairs.
 */
function meCardNeedsKeyboardLines(
  refusal: Extract<CardRefusal, { kind: "me-card-needs-keyboard" }>,
): readonly string[] {
  const { command, id } = refusal;
  if (refusal.oneLine) {
    return [`refused=needs-keyboard command=${command} card=${refusal.cardId} layer=me`];
  }
  const run = `${PROJECT_INDENT}Run this in a terminal: lomet ${command} ${id}`;
  switch (command) {
    case "edit":
    case "pause":
    case "resume":
    case "pin":
    case "unpin":
      return ["Changing a card in Me needs you at the keyboard. Nothing was changed.", run];
    case "delete":
      return ["Deleting a card in Me needs you at the keyboard. Nothing was deleted.", run];
    case "undo":
      return [
        "Undoing this changes a card in Me, so it needs you at the keyboard.",
        `${PROJECT_INDENT}Nothing was changed.`,
        run,
      ];
  }
}

/**
 * Approving without a person at the keyboard. A lesson waiting for Me points to the queue.
 */
function approveNeedsKeyboardLines(
  command: "approve" | "ask",
  id: string,
  lesson: boolean,
  editorTerminal: boolean,
): readonly string[] {
  // A card waiting in the ask-back box is approved with `lomet ask yes`.
  const run = command === "approve" ? `lomet approve ${id}` : `lomet ask yes ${id}`;
  const refused = "Approving needs you at the keyboard. Nothing was approved.";
  // Running the same command in the same terminal would refuse again.
  if (editorTerminal) {
    return [
      refused,
      `${PROJECT_INDENT}CLAUDECODE=1 is set, so this looks like an AI tool.`,
      `${PROJECT_INDENT}If you are typing this yourself, use a terminal outside your editor.`,
      lesson
        ? `${PROJECT_INDENT}To review lessons for Me, run lomet review there.`
        : `${PROJECT_INDENT}Run this there: ${run}`,
    ];
  }
  return [
    refused,
    lesson
      ? `${PROJECT_INDENT}To review lessons for Me, run lomet review in a terminal.`
      : `${PROJECT_INDENT}Run this in a terminal: ${run}`,
  ];
}

/**
 * A card of another project, asked for by id (memory-design section 10). This refusal never prints its text. A secret
 * project's card gets this only at a terminal; elsewhere it is "card-not-found".
 */
function cardElsewhereLines(
  id: string,
  command: "show" | "delete",
  project: ShownElsewhere,
): readonly string[] {
  const where = `${safeName(project.name)}${project.secret ? " [secret]" : ""}`;
  return [
    `This card is in ${where}. It isn't shown here.`,
    `${PROJECT_INDENT}Open that project's folder and run: lomet ${command} ${id}`,
    `${PROJECT_INDENT}See your projects: lomet project list`,
  ];
}

/** A lesson that may not go to Me as it is. */
export function lessonTextProblemLines(problem: LessonTextProblem): readonly string[] {
  switch (problem.kind) {
    case "private-word":
      return [
        "This lesson still has a private word, so it can't go to Me.",
        `${PROJECT_INDENT}Edit it again, or keep it in this project only.`,
      ];
    case "sensitive":
      // The same shape as the private word lines.
      return [
        problem.found === "secret"
          ? "This lesson has what looks like a key or a password, so it can't go to Me."
          : "This lesson has a file path, so it can't go to Me.",
        `${PROJECT_INDENT}Edit it again, or keep it in this project only.`,
      ];
    case "too-long":
      return [
        `This lesson is longer than ${String(problem.maxChars)} characters, so it can't go to Me.`,
        `${PROJECT_INDENT}Edit it shorter, or keep it in this project only.`,
      ];
  }
}

// ---------------------------------------------------------------- tool errors

function seeHelp(command: CommandName): string {
  const name = command === "lomet" ? "lomet" : `lomet ${command}`;
  return `See \`${name} --help\` for the flags you can use.`;
}

const EXPECTED_TYPE_TEXT: Readonly<Record<ExpectedType, string>> = {
  mapping: "a mapping of keys",
  list: "a list",
  string: "a string",
  boolean: "true or false",
  "whole-number": "a whole number",
};

const CONFIG_PATH_PROBLEM_TEXT: Readonly<Record<ConfigPathProblem, string>> = {
  empty: "is empty",
  absolute: "must be relative to the repository root",
  "dot-dot": "must not contain ..",
  "empty-segment": "has an empty path segment",
  backslash: "must use / and not \\",
  "unsupported-syntax": "uses glob syntax Lomet does not support (only * and **)",
};

function configProblemText(key: string, problem: ConfigProblem): string {
  const named = `\`${key}\``;
  switch (problem.code) {
    case "syntax":
      return `has a syntax error at line ${String(problem.line)}, column ${String(problem.column)}`;
    case "alias-not-allowed":
      return "uses a YAML alias, which Lomet does not allow";
    case "multiple-documents":
      return "has more than one YAML document";
    case "unsupported-tag":
      return "uses a YAML tag, which Lomet does not allow";
    case "too-large":
      return `is larger than ${String(Math.floor(problem.maxBytes / 1024))} KiB`;
    case "missing":
      return "does not exist";
    case "not-a-file":
      return "is not a file";
    case "outside-root":
      return "is outside the repository";
    case "unreadable":
      return "could not be read";
    case "unknown-key":
      return `has an unknown key ${named}`;
    case "required":
      return `needs the key ${named}`;
    case "wrong-type":
      return `${named} must be ${EXPECTED_TYPE_TEXT[problem.expected]}`;
    case "out-of-range":
      return `${named} must be between ${String(problem.min)} and ${String(problem.max)}`;
    case "unsupported-version":
      return `${named} must be ${String(problem.supported)}`;
    case "invalid-path":
      return `${named} ${CONFIG_PATH_PROBLEM_TEXT[problem.reason]}`;
    case "duplicate-entry":
      return `${named} repeats an earlier entry`;
  }
}

function configErrorLine(path: string, error: ConfigError): string {
  return `lomet: ${path} ${configProblemText(error.key, error.problem)}.`;
}

const TOML_FEATURE_TEXT: Readonly<Record<TomlFeature, string>> = {
  "array-of-tables": "[[tables]]",
  "multiline-string": 'multi-line strings (""")',
  "literal-string": "single-quoted strings",
  "quoted-key": "quoted keys",
  "inline-table": "inline tables ({ })",
  float: "decimal numbers",
  "special-float": "inf and nan",
  "date-time": "dates and times",
  "non-decimal-integer": "hex, octal and binary numbers",
  "multiline-array": "lists over more than one line",
  "nested-array": "lists inside lists",
};

const TOML_EXPECTED_TEXT: Readonly<Record<TomlExpected, string>> = {
  key: "a key",
  equals: "=",
  value: "a value",
  "end-of-line": "the end of the line",
  "closing-bracket": "]",
  "closing-quote": 'a closing "',
  "comma-or-bracket": ", or ]",
};

function tomlProblemText(problem: TomlProblem): string {
  switch (problem.code) {
    case "unsupported":
      return `uses ${TOML_FEATURE_TEXT[problem.feature]}, which Lomet does not read`;
    case "expected":
      return `needs ${TOML_EXPECTED_TEXT[problem.what]} here`;
    case "invalid-escape":
      return "has an escape Lomet does not know";
    case "control-character":
      return "has a control character";
    case "invalid-integer":
      return "has a number Lomet cannot read";
    case "integer-out-of-range":
      return "has a number that is too large";
    case "key-too-deep":
      return `has a key with more than ${String(problem.max)} parts`;
    case "duplicate-key":
      return `sets \`${problem.key}\` twice`;
    case "duplicate-table":
      return `defines [${problem.key}] twice`;
    case "key-conflict":
      return `uses \`${problem.key}\` as both a value and a table`;
  }
}

const MEMORY_EXPECTED_TEXT: Readonly<Record<MemoryConfigExpected, string>> = {
  boolean: "true or false",
  string: 'a string in "quotes"',
  "kind-list": "a list of fact, preference, event or rule",
};

function memoryConfigLine(path: string, problem: MemoryConfigProblem): string {
  switch (problem.code) {
    case "toml": {
      const { line, column } = problem.error;
      return `lomet: ${path} line ${String(line)}, column ${String(column)} ${tomlProblemText(problem.error.problem)}.`;
    }
    case "unknown-key":
      return `lomet: ${path} line ${String(problem.line)} has an unknown key \`${problem.key}\`.`;
    case "wrong-type":
      return `lomet: ${path} line ${String(problem.line)}: \`${problem.key}\` must be ${MEMORY_EXPECTED_TEXT[problem.expected]}.`;
    case "invalid-path":
      return `lomet: ${path} line ${String(problem.line)}: \`${problem.key}\` must be a folder inside the Lomet data folder, not one Lomet uses itself.`;
  }
}

function settingsProblemText(problem: SettingsProblem): string {
  switch (problem.kind) {
    case "not-json":
      return "is not valid JSON";
    case "not-object":
      return "does not hold a JSON object";
    case "hooks-not-object":
      return "has a `hooks` value that is not an object";
    case "event-not-list":
      return `has a \`hooks.${problem.event}\` value that is not a list`;
  }
}

function fileReadText(path: string, reason: FileReadReason): string {
  switch (reason) {
    case "unreadable":
      return `could not read ${path}`;
    case "not-a-file":
      return `${path} is not a file`;
    case "too-large":
      return `could not read ${path} (larger than 1 MiB)`;
    case "not-utf8":
      return `could not read ${path} (not UTF-8 text)`;
  }
}

type InstallToolError = Extract<
  ToolError,
  {
    readonly code:
      | "missing-target"
      | "unknown-target"
      | "print-only-flag"
      | "no-home-dir"
      | "relative-env-path"
      | "unquotable-path"
      | "host-settings-invalid"
      | "memory-config"
      | "file-read-failed"
      | "file-write-failed"
      | "backup-failed";
  }
>;

/**
 * What to set when there is no home folder. Each install target names the
 * variables its client reads; with no target (the memory commands) it names
 * Lomet's and Claude Code's.
 */
function noHomeDirAdvice(target: "claude-code" | "codex" | "antigravity" | undefined): string {
  switch (target) {
    case "codex":
      return "Set HOME (USERPROFILE on Windows), or set CODEX_HOME.";
    case "antigravity":
      return "Set HOME (USERPROFILE on Windows).";
    case "claude-code":
    case undefined:
      return "Set HOME (USERPROFILE on Windows), or set LOMET_HOME and CLAUDE_CONFIG_DIR.";
  }
}

function installErrorLines(error: InstallToolError): readonly string[] {
  switch (error.code) {
    case "missing-target":
      return [
        `lomet: \`lomet ${error.command}\` needs a target: claude-code, codex or antigravity.`,
        `Run \`lomet ${error.command} --help\` to see what each one does.`,
      ];
    case "unknown-target":
      return [
        `lomet: unknown target \`${error.target}\`. Use claude-code, codex or antigravity.`,
        `Run \`lomet ${error.command} --help\` to see what each one does.`,
      ];
    case "print-only-flag":
      return error.command === "install"
        ? [
            `lomet: ${error.flag} is for claude-code only.`,
            `Run \`lomet install ${error.target}\` and paste the entry it prints.`,
          ]
        : [
            `lomet: \`lomet uninstall ${error.target}\` changes nothing, so it takes no ${error.flag}.`,
            `Run \`lomet uninstall ${error.target}\`.`,
          ];
    case "no-home-dir":
      return ["lomet: could not find your home folder.", noHomeDirAdvice(error.target)];
    case "relative-env-path":
      return [
        `lomet: ${error.variable} must be a full path, not \`${error.value}\`.`,
        `Set ${error.variable} to a full path, or unset it.`,
      ];
    case "unquotable-path":
      return [
        `lomet: cannot write the path ${error.path} into a command safely.`,
        "Use a folder path with no quotes, %, $, backticks or control characters.",
      ];
    case "host-settings-invalid":
      return [
        `lomet: ${error.path} ${settingsProblemText(error.problem)}. Nothing was changed.`,
        "Fix the file, then run the command again.",
      ];
    case "memory-config":
      return [
        ...error.problems.map((problem) => memoryConfigLine(error.path, problem)),
        `Nothing was changed. Fix ${error.path}, then run the command again.`,
      ];
    case "file-read-failed":
      return [
        `lomet: ${fileReadText(error.path, error.reason)}. Nothing was changed.`,
        "Check that the path is a readable text file.",
      ];
    case "file-write-failed":
      return error.reason === "not-durable"
        ? [
            `lomet: wrote ${error.path}, but the system did not confirm it is saved to disk.`,
            "Check the file, then run the command again.",
          ]
        : [
            `lomet: could not write ${error.path}.`,
            "Check that you have permission to write to that folder.",
          ];
    case "backup-failed":
      return [
        `lomet: could not back up ${error.path}, so it was not changed.`,
        "Check that you have permission to write to that folder.",
      ];
  }
}

type MemoryToolError = Extract<
  ToolError,
  {
    code: "missing-argument" | "conflicting-flags" | "confirm-code-in-args" | "store-unavailable";
  }
>;

type MissingArgument = Extract<ToolError, { code: "missing-argument" }>["argument"];

const MISSING_ARGUMENT_TEXT: Readonly<Record<MissingArgument, readonly [string, string]>> = {
  "card-id": ["needs a card id", "Run `lomet list` to see your cards and their ids."],
  text: ["needs the text to remember", "For example: `lomet remember Use pnpm in this repo`."],
  change: ["needs new text or --kind", "For example: `lomet edit <id> New text`."],
  "checked-path": ["needs both --finish and --confirm-checked <path>", DOCTOR_LISTS_FILES],
};

function storeProblemLines(path: string, problem: StoreProblem): readonly string[] {
  switch (problem) {
    case "data-dir":
      return [
        `lomet: could not create or open the data folder ${path}.`,
        "Check that you can write there, or set LOMET_HOME to another folder.",
      ];
    case "open-failed":
      return [
        `lomet: could not open the memory in ${path}. brain.db may be damaged or not a Lomet database.`,
        "Check brain.db in that folder, or put back a copy of it you made.",
      ];
    case "wal-unavailable":
      return [
        `lomet: the file system at ${path} does not support the database mode Lomet needs.`,
        "Set LOMET_HOME to a folder on a local disk.",
      ];
    case "newer-schema":
      return [
        `lomet: the memory in ${path} was written by a newer version of Lomet.`,
        "Update Lomet, then run the command again.",
      ];
    case "busy":
      return [
        `lomet: the memory in ${path} is busy. Another program kept it locked.`,
        "Wait a moment, then run the command again.",
      ];
    case "failed":
      return [
        `lomet: the memory in ${path} could not be read or written.`,
        `Run the command again. ${REPORT_HINT}`,
      ];
  }
}

function memoryOpenFailedLines(
  dataDir: string,
  reason: "newer-schema" | "wal-unavailable" | "failed",
): readonly string[] {
  switch (reason) {
    case "newer-schema":
      return [
        `lomet: the memory in ${dataDir} was written by a newer version of Lomet.`,
        "Update Lomet, then try again.",
      ];
    case "wal-unavailable":
      return [
        `lomet: could not open the memory in ${dataDir}. Its file system does not support the write-ahead log Lomet needs.`,
        "Set LOMET_HOME to a folder on a local disk.",
      ];
    case "failed":
      return [
        `lomet: could not open the memory in ${dataDir}.`,
        "Check that you can use that folder. If another Lomet process is busy, try again.",
      ];
  }
}

function memoryErrorLines(error: MemoryToolError): readonly string[] {
  switch (error.code) {
    case "missing-argument": {
      const [problem, action] = MISSING_ARGUMENT_TEXT[error.argument];
      return [`lomet: \`lomet ${error.command}\` ${problem}.`, action];
    }
    case "conflicting-flags":
      return [
        `lomet: \`${error.flags[0]}\` and \`${error.flags[1]}\` cannot be used together.`,
        seeHelp(error.command),
      ];
    case "confirm-code-in-args":
      // The value is never echoed: it may be a real delete code.
      return [
        "lomet: `--confirm` takes no code. Lomet asks for it at a prompt.",
        typeInTerminal("<id>"),
      ];
    case "store-unavailable":
      return storeProblemLines(error.path, error.problem);
  }
}

/**
 * Lines for stderr: one or more `lomet: ` lines, then one action line
 * (docs/architecture.md D6). Every value is sanitized.
 */
export function toolErrorLines(error: ToolError): readonly string[] {
  const lines = ((): readonly string[] => {
    switch (error.code) {
      case "missing-target":
      case "unknown-target":
      case "print-only-flag":
      case "no-home-dir":
      case "relative-env-path":
      case "unquotable-path":
      case "host-settings-invalid":
      case "memory-config":
      case "file-read-failed":
      case "file-write-failed":
      case "backup-failed":
        return installErrorLines(error);
      // `lomet morning` and `lomet usage` share the ask copy for store errors.
      case "missing-card-id":
      case "store-open-failed":
      case "store-failed":
      case "invalid-time-zone":
      case "not-in-box":
      case "approve-needs-keyboard":
      case "card-changed":
      case "correction-stale":
      case "change-stale":
        return askErrorLines(error);
      case "missing-argument":
      case "conflicting-flags":
      case "confirm-code-in-args":
      case "store-unavailable":
        return memoryErrorLines(error);
      case "unknown-command":
        return [
          // The commands are in `lomet --help`, not on the error
          // line.
          `lomet: unknown command \`${error.name}\`.`,
          "See `lomet --help`.",
        ];
      case "unknown-flag":
        return [`lomet: unknown flag \`${error.flag}\`.`, seeHelp(error.command)];
      case "invalid-value":
        return [
          `lomet: \`${error.flag}\` has an invalid value \`${error.value}\`.`,
          seeHelp(error.command),
        ];
      case "missing-value":
        return [`lomet: \`${error.flag}\` needs a value.`, seeHelp(error.command)];
      case "unexpected-argument":
        return [
          `lomet: unexpected argument \`${error.arg}\`.`,
          `See \`${error.command === "lomet" ? "lomet" : `lomet ${error.command}`} --help\`.`,
        ];
      case "path-missing":
        return [
          `lomet: could not find ${error.path}.`,
          "Check the path. It must be a file or folder inside this repository.",
        ];
      case "path-outside-root":
        return [
          `lomet: ${error.path} is outside the repository.`,
          "Pass a path inside this repository, or run `lomet check` with no path.",
        ];
      case "path-unreadable":
        return [
          `lomet: could not read ${error.path}.`,
          "Check that you can read the file, and that it is not locked.",
        ];
      case "path-too-large":
        return [
          `lomet: could not read ${error.path} (larger than 1 MiB).`,
          "Pass a smaller file, or split this one.",
        ];
      case "root-unreadable":
        return [
          `lomet: could not read the repository at ${error.path}.`,
          "Check that you have permission to read this folder.",
        ];
      case "config":
        return [
          ...error.errors.map((configError) => configErrorLine(error.path, configError)),
          `Fix ${error.path}, or run \`lomet init --force\` to start again from the defaults.`,
        ];
      case "config-exists":
        return [
          "lomet: lomet.yaml already exists.",
          "Leave the existing file as it is, or run `lomet init --force` to replace it.",
        ];
      case "config-write-failed":
        return [
          `lomet: could not write ${error.path}.`,
          "Check that you have permission to write to the repository root.",
        ];
      case "sqlite-unavailable":
        return [
          "lomet: this Node has no node:sqlite, which Lomet memory needs.",
          "Use Node.js 22.16 or newer.",
        ];
      case "fts5-unavailable":
        return [
          "lomet: this Node's SQLite has no full-text search, which Lomet memory needs.",
          "Update to Node.js 22.16 or newer.",
        ];
      case "memory-open-failed":
        return memoryOpenFailedLines(error.path, error.reason);
      case "internal":
        return ["lomet: internal error.", ...REPORT_HINT_LINES];
    }
  })();
  return lines.map(safe);
}
