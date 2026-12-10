// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Command line parsing (docs/architecture.md section 12, D1 to D6, D9, D13) with
// `node:util` parseArgs. parseArgs runs in token mode so every problem
// becomes a typed ToolError instead of an exception whose message would have
// to be parsed; the checks below are as strict as parseArgs' own.

import { parseArgs } from "node:util";
import { isCalendarDate } from "../core/dates.js";
import type { PrintOnlyTarget } from "../install/client-config.js";
import type { ColorChoice, OutputFormat } from "../output/env.js";
import type { Theme } from "../output/tokens.js";
import {
  CARD_COMMAND_NAMES,
  CARD_OPTION_SPECS,
  cardCommand,
  normalizeId,
  type CardCommand,
  type CardCommandName,
} from "./card-args.js";
import type { HookEvent } from "./hook.js";
import type { CommandName, ToolError } from "./tool-error.js";

export interface CheckOptions {
  /** As typed, relative to the current directory. */
  readonly paths: readonly string[];
  readonly format: OutputFormat | undefined;
  readonly color: ColorChoice;
  readonly noUnicode: boolean;
  readonly theme: Theme | undefined;
  readonly quiet: boolean;
  readonly strict: boolean;
  readonly verbose: boolean;
  /** As typed, relative to the current directory. */
  readonly config: string | undefined;
  /** `YYYY-MM-DD`, validated. */
  readonly today: string | undefined;
}

export type ParsedArgs =
  | { readonly kind: "help"; readonly command: CommandName }
  | { readonly kind: "version" }
  | { readonly kind: "check"; readonly options: CheckOptions }
  | { readonly kind: "init"; readonly force: boolean }
  | {
      readonly kind: "install";
      readonly target: InstallTarget;
      readonly yes: boolean;
      readonly markdownView: boolean;
    }
  | { readonly kind: "uninstall"; readonly target: InstallTarget; readonly yes: boolean }
  | { readonly kind: "ask"; readonly action: AskAction }
  /** A card command (remember, list, show, edit, delete and the rest). */
  | { readonly kind: "card"; readonly command: CardCommand }
  /** Run by Claude Code, not typed by people, so it has no help page. */
  | { readonly kind: "hook"; readonly event: HookEvent }
  /**
   * `lomet mcp`: serve memory over stdio until stdin closes (cli/mcp-command.ts).
   * `meOnly`: the session reads and writes Me only, whatever LOMET_PROJECT and
   * the working folder say (the Claude Desktop extension starts it so).
   */
  | { readonly kind: "mcp"; readonly meOnly: boolean }
  /** `lomet morning [--all]`. */
  | { readonly kind: "morning"; readonly all: boolean }
  /** `lomet usage`. */
  | { readonly kind: "usage" }
  /** `lomet view|where|changes [--all]`. */
  | { readonly kind: "view" | "where" | "changes"; readonly all: boolean }
  /** `lomet doctor`. */
  | { readonly kind: "doctor" }
  /** `lomet project`, `lomet project create` and `lomet project list` (memory-design section 9). */
  | { readonly kind: "project"; readonly action: ProjectAction }
  /** `lomet now [--project <name>] [--quiet]`. */
  | { readonly kind: "now"; readonly project: string | undefined; readonly quiet: boolean }
  /** `lomet review`: the lessons waiting for Me, one at a time (memory-design section 10). */
  | { readonly kind: "review" }
  /** `lomet privacy [--all] [--quiet]` (memory-design section 10). */
  | { readonly kind: "privacy"; readonly all: boolean; readonly quiet: boolean }
  | { readonly kind: "error"; readonly error: ToolError };

export type ProjectAction =
  /** No subcommand: ask the questions at the terminal. */
  | { readonly kind: "interactive" }
  | {
      readonly kind: "create";
      /** As typed; empty when it was left out. */
      readonly name: string;
      readonly secret: boolean;
      /** `--private`: a comma-separated list, as typed. */
      readonly privateWords: string | undefined;
      /** `--folder`, as typed, relative to the current directory. */
      readonly folder: string | undefined;
    }
  | { readonly kind: "list" }
  /** `lomet project secret "<name>"` and `lomet project not-secret "<name>"` (section 10). */
  | { readonly kind: "secret" | "not-secret"; readonly name: string };

/** `lomet ask [--all]` opens the box; `lomet ask yes|no <id>` answers one card. */
export type AskAction =
  | { readonly kind: "show"; readonly all: boolean }
  | { readonly kind: "answer"; readonly answer: "yes" | "no"; readonly factId: string };

/**
 * Hosts `lomet install` knows (docs/memory-design.md A12). Only claude-code
 * writes; codex and antigravity print an entry for the user to paste.
 */
export type InstallTarget = "claude-code" | PrintOnlyTarget;
const INSTALL_TARGETS: readonly InstallTarget[] = ["claude-code", "codex", "antigravity"];
/** The flags only claude-code takes: both lead to a write. */
const WRITING_FLAGS = ["yes", "no-markdown-view"] as const;

const HOOK_EVENTS: readonly HookEvent[] = ["session-start", "user-prompt"];

export type OptionSpec = Readonly<Record<string, { type: "string" | "boolean"; short?: string }>>;

const COMMON: OptionSpec = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
};

const CHECK_OPTIONS: OptionSpec = {
  ...COMMON,
  format: { type: "string" },
  color: { type: "string" },
  "no-color": { type: "boolean" },
  "no-unicode": { type: "boolean" },
  theme: { type: "string" },
  quiet: { type: "boolean" },
  strict: { type: "boolean" },
  verbose: { type: "boolean" },
  config: { type: "string" },
  today: { type: "string" },
};

const INIT_OPTIONS: OptionSpec = { ...COMMON, force: { type: "boolean" } };
const UNINSTALL_OPTIONS: OptionSpec = { ...COMMON, yes: { type: "boolean", short: "y" } };
const INSTALL_OPTIONS: OptionSpec = {
  ...UNINSTALL_OPTIONS,
  "no-markdown-view": { type: "boolean" },
};

const ASK_OPTIONS: OptionSpec = { ...COMMON, all: { type: "boolean" } };
const MCP_OPTIONS: OptionSpec = { ...COMMON, "me-only": { type: "boolean" } };
const MORNING_OPTIONS: OptionSpec = { ...COMMON, all: { type: "boolean" } };
const LIST_OPTIONS: OptionSpec = { ...COMMON, all: { type: "boolean" } };
const PROJECT_OPTIONS: OptionSpec = {
  ...COMMON,
  secret: { type: "boolean" },
  private: { type: "string" },
  folder: { type: "string" },
};
/** The flags of `lomet project create`; the other forms take none of them. */
const PROJECT_CREATE_FLAGS = ["secret", "private", "folder"] as const;
const NOW_OPTIONS: OptionSpec = {
  ...COMMON,
  project: { type: "string" },
  quiet: { type: "boolean" },
};
const PRIVACY_OPTIONS: OptionSpec = {
  ...COMMON,
  all: { type: "boolean" },
  quiet: { type: "boolean" },
};

const SPECS: Readonly<Record<CommandName, OptionSpec>> = {
  lomet: COMMON,
  check: CHECK_OPTIONS,
  init: INIT_OPTIONS,
  install: INSTALL_OPTIONS,
  uninstall: UNINSTALL_OPTIONS,
  ask: ASK_OPTIONS,
  mcp: MCP_OPTIONS,
  morning: MORNING_OPTIONS,
  usage: COMMON,
  view: LIST_OPTIONS,
  where: LIST_OPTIONS,
  changes: LIST_OPTIONS,
  doctor: COMMON,
  project: PROJECT_OPTIONS,
  now: NOW_OPTIONS,
  review: COMMON,
  privacy: PRIVACY_OPTIONS,
  ...CARD_OPTION_SPECS,
};

const FORMATS: readonly OutputFormat[] = ["text", "json", "github"];
const COLORS: readonly ColorChoice[] = ["auto", "always", "never"];
const THEMES: readonly Theme[] = ["dark", "light"];

function oneOf<Value extends string>(allowed: readonly Value[], text: string): Value | undefined {
  return allowed.find((candidate) => candidate === text);
}

export interface Scanned {
  readonly booleans: ReadonlySet<string>;
  /** Last value per string option, in argv order. */
  readonly strings: ReadonlyMap<string, string>;
  /** Every value per string option, in argv order, for repeatable flags. */
  readonly stringLists: ReadonlyMap<string, readonly string[]>;
  /** Order of color-related flags, so the last one wins. */
  readonly colorFlags: readonly ("never" | "value")[];
  readonly positionals: readonly string[];
}

function scan(command: CommandName, args: readonly string[]): Scanned | ToolError {
  const spec = SPECS[command];
  const { tokens } = parseArgs({
    args: [...args],
    options: spec,
    strict: false,
    allowPositionals: true,
    tokens: true,
  });
  const booleans = new Set<string>();
  const strings = new Map<string, string>();
  const stringLists = new Map<string, string[]>();
  const colorFlags: ("never" | "value")[] = [];
  const positionals: string[] = [];
  for (const token of tokens) {
    if (token.kind === "positional") {
      positionals.push(token.value);
      continue;
    }
    if (token.kind === "option-terminator") continue;
    // Own keys only: `--constructor` must not find Object.prototype's.
    const option = Object.hasOwn(spec, token.name) ? spec[token.name] : undefined;
    const flag = token.rawName;
    if (option === undefined) return { code: "unknown-flag", command, flag };
    if (option.type === "boolean") {
      // `lomet delete --confirm=<code>`: the code is typed at a prompt, never
      // passed in argv (memory-design section 8.6). The value is
      // not echoed back.
      if (token.value !== undefined && command === "delete" && token.name === "confirm")
        return { code: "confirm-code-in-args" };
      if (token.value !== undefined)
        return { code: "invalid-value", command, flag, value: token.value };
      booleans.add(token.name);
      if (token.name === "no-color") colorFlags.push("never");
      continue;
    }
    // A string option swallows the next argument; one that looks like a flag
    // means the value was left out.
    if (token.value === undefined || (!token.inlineValue && token.value.startsWith("-")))
      return { code: "missing-value", command, flag };
    strings.set(token.name, token.value);
    stringLists.set(token.name, [...(stringLists.get(token.name) ?? []), token.value]);
    if (token.name === "color") colorFlags.push("value");
  }
  return { booleans, strings, stringLists, colorFlags, positionals };
}

// Neither Scanned, CheckOptions nor CardCommand has a `code` key.
function isToolError(value: Scanned | CheckOptions | CardCommand | ToolError): value is ToolError {
  return "code" in value;
}

function checkOptions(scanned: Scanned): CheckOptions | ToolError {
  const { booleans, strings } = scanned;
  const invalid = (flag: string, value: string): ToolError => ({
    code: "invalid-value",
    command: "check",
    flag,
    value,
  });

  const formatText = strings.get("format");
  const format = formatText === undefined ? undefined : oneOf(FORMATS, formatText);
  if (formatText !== undefined && format === undefined) return invalid("--format", formatText);

  const colorText = strings.get("color");
  const colorValue = colorText === undefined ? undefined : oneOf(COLORS, colorText);
  if (colorText !== undefined && colorValue === undefined) return invalid("--color", colorText);
  const color: ColorChoice =
    scanned.colorFlags.at(-1) === "never" ? "never" : (colorValue ?? "auto");

  const themeText = strings.get("theme");
  const theme = themeText === undefined ? undefined : oneOf(THEMES, themeText);
  if (themeText !== undefined && theme === undefined) return invalid("--theme", themeText);

  const today = strings.get("today");
  if (today !== undefined && !isCalendarDate(today)) return invalid("--today", today);

  return {
    paths: scanned.positionals,
    format,
    color,
    noUnicode: booleans.has("no-unicode"),
    theme,
    quiet: booleans.has("quiet"),
    strict: booleans.has("strict"),
    verbose: booleans.has("verbose"),
    config: strings.get("config"),
    today,
  };
}

type SubcommandName = Exclude<CommandName, "lomet">;
const SUBCOMMANDS: readonly SubcommandName[] = [
  "check",
  "init",
  "install",
  "uninstall",
  "ask",
  "mcp",
  "morning",
  "usage",
  "view",
  "where",
  "changes",
  "doctor",
  "project",
  "now",
  "review",
  "privacy",
  ...CARD_COMMAND_NAMES,
];

/** Commands that take flags only. */
const TAKES_NO_ARGUMENTS: readonly SubcommandName[] = [
  "init",
  "mcp",
  "morning",
  "usage",
  "view",
  "where",
  "changes",
  "doctor",
  "now",
  "review",
  "privacy",
];

function isCardCommand(name: CommandName): name is CardCommandName {
  return CARD_COMMAND_NAMES.some((candidate) => candidate === name);
}

function isCommand(name: string): name is SubcommandName {
  return SUBCOMMANDS.some((candidate) => candidate === name);
}

function installTarget(
  command: "install" | "uninstall",
  positionals: readonly string[],
): InstallTarget | ToolError {
  const [first, second] = positionals;
  if (first === undefined) return { code: "missing-target", command };
  const target = oneOf(INSTALL_TARGETS, first);
  if (target === undefined) return { code: "unknown-target", command, target: first };
  if (second !== undefined) return { code: "unexpected-argument", command, arg: second };
  return target;
}

const ANSWERS: readonly ("yes" | "no")[] = ["yes", "no"];

function askAction(scanned: Scanned): AskAction | ToolError {
  const [first, second, third] = scanned.positionals;
  const all = scanned.booleans.has("all");
  if (first === undefined) return { kind: "show", all };
  const answer = oneOf(ANSWERS, first);
  if (answer === undefined) return { code: "unexpected-argument", command: "ask", arg: first };
  // --all lists the box; it is not a flag of an answer.
  if (all) return { code: "unexpected-argument", command: "ask", arg: "--all" };
  if (second === undefined) return { code: "missing-card-id", command: "ask" };
  if (third !== undefined) return { code: "unexpected-argument", command: "ask", arg: third };
  return { kind: "answer", answer, factId: normalizeId(second) };
}

function projectAction(scanned: Scanned): ProjectAction | ToolError {
  const [first, second, third] = scanned.positionals;
  const unexpected = (arg: string): ToolError => ({
    code: "unexpected-argument",
    command: "project",
    arg,
  });
  if (first === "create") {
    if (third !== undefined) return unexpected(third);
    return {
      kind: "create",
      name: second ?? "",
      secret: scanned.booleans.has("secret"),
      privateWords: scanned.strings.get("private"),
      folder: scanned.strings.get("folder"),
    };
  }
  // Only `create` takes the project flags: the interactive form asks instead.
  const createFlag = PROJECT_CREATE_FLAGS.find(
    (flag) => scanned.booleans.has(flag) || scanned.strings.has(flag),
  );
  if (first === undefined) {
    return createFlag === undefined ? { kind: "interactive" } : unexpected(`--${createFlag}`);
  }
  if (first === "secret" || first === "not-secret") {
    if (createFlag !== undefined) return unexpected(`--${createFlag}`);
    if (third !== undefined) return unexpected(third);
    return { kind: first, name: second ?? "" };
  }
  if (first !== "list") return unexpected(first);
  if (second !== undefined) return unexpected(second);
  return createFlag === undefined ? { kind: "list" } : unexpected(`--${createFlag}`);
}

/** Parses argv without the node and script entries. */
export function parseCommandLine(argv: readonly string[]): ParsedArgs {
  const [first, ...rest] = argv;
  if (first === undefined) return { kind: "help", command: "lomet" };
  if (first === "hook") return parseHook(rest);

  const command: CommandName = first.startsWith("-") ? "lomet" : isCommand(first) ? first : "lomet";
  if (command === "lomet" && !first.startsWith("-"))
    return { kind: "error", error: { code: "unknown-command", name: first } };

  const scanned = scan(command, command === "lomet" ? argv : rest);
  if (isToolError(scanned)) return { kind: "error", error: scanned };

  const [positional] = scanned.positionals;
  if (command === "lomet" && positional !== undefined)
    return { kind: "error", error: { code: "unknown-command", name: positional } };
  if (command === "check") {
    const options = checkOptions(scanned);
    if (isToolError(options)) return { kind: "error", error: options };
    if (scanned.booleans.has("help")) return { kind: "help", command };
    if (scanned.booleans.has("version")) return { kind: "version" };
    return { kind: "check", options };
  }
  // --help always helps, even after an argument the command does not take.
  if (scanned.booleans.has("help")) return { kind: "help", command };
  if (scanned.booleans.has("version")) return { kind: "version" };
  if (TAKES_NO_ARGUMENTS.some((candidate) => candidate === command) && positional !== undefined)
    return { kind: "error", error: { code: "unexpected-argument", command, arg: positional } };
  if (isCardCommand(command)) {
    const card = cardCommand(command, scanned);
    return "code" in card ? { kind: "error", error: card } : { kind: "card", command: card };
  }
  if (command === "init") return { kind: "init", force: scanned.booleans.has("force") };
  if (command === "ask") {
    const action = askAction(scanned);
    if ("code" in action) return { kind: "error", error: action };
    return { kind: "ask", action };
  }
  if (command === "mcp") return { kind: "mcp", meOnly: scanned.booleans.has("me-only") };
  if (command === "morning") return { kind: "morning", all: scanned.booleans.has("all") };
  if (command === "usage") return { kind: "usage" };
  if (command === "view" || command === "where" || command === "changes")
    return { kind: command, all: scanned.booleans.has("all") };
  if (command === "doctor") return { kind: "doctor" };
  if (command === "project") {
    const action = projectAction(scanned);
    return "code" in action ? { kind: "error", error: action } : { kind: "project", action };
  }
  if (command === "now") {
    return {
      kind: "now",
      project: scanned.strings.get("project"),
      quiet: scanned.booleans.has("quiet"),
    };
  }
  if (command === "review") return { kind: "review" };
  if (command === "privacy") {
    return {
      kind: "privacy",
      all: scanned.booleans.has("all"),
      quiet: scanned.booleans.has("quiet"),
    };
  }
  if (command === "install" || command === "uninstall") {
    const target = installTarget(command, scanned.positionals);
    if (typeof target !== "string") return { kind: "error", error: target };
    if (target !== "claude-code") {
      const flag = WRITING_FLAGS.find((name) => scanned.booleans.has(name));
      if (flag !== undefined)
        return {
          kind: "error",
          error: { code: "print-only-flag", command, target, flag: `--${flag}` },
        };
    }
    const yes = scanned.booleans.has("yes");
    if (command === "uninstall") return { kind: "uninstall", target, yes };
    return {
      kind: "install",
      target,
      yes,
      markdownView: !scanned.booleans.has("no-markdown-view"),
    };
  }
  return { kind: "help", command };
}

// `lomet hook <event>` takes exactly one event name and no flags.
function parseHook(args: readonly string[]): ParsedArgs {
  const [name, extra] = args;
  const event = name === undefined ? undefined : oneOf(HOOK_EVENTS, name);
  if (event === undefined || extra !== undefined) {
    return { kind: "error", error: { code: "unknown-command", name: ["hook", ...args].join(" ") } };
  }
  return { kind: "hook", event };
}
