// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Terminal capability detection (docs/architecture.md section 10, D8, D9, D13). Pure:
// the caller passes the environment and TTY state; nothing reads `process`.

import { shouldQueryBackground } from "./osc11.js";
import type { Theme } from "./tokens.js";

/** What cli/main reads from `process`, as plain data. */
export interface Environment {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** stdout is a TTY. */
  readonly isTTY: boolean;
  /** Terminal width, when stdout is a TTY that reports one. */
  readonly columns: number | undefined;
  /** `process.platform`, for example "linux" or "win32". */
  readonly platform: string;
  /** `os.homedir()`, when known. Locates ~/.lomet and ~/.claude. */
  readonly homeDir?: string;
  /** stdin is a TTY; needed before an OSC 11 query. */
  readonly isStdinTTY?: boolean;
  /**
   * Asks the terminal for its background colour (OSC 11). Called only when
   * the flag, LOMET_THEME and COLORFGBG are all unset, color is on, and this
   * is not a CI run. Must return quickly (the implementation times out).
   */
  readonly queryBackground?: () => Theme | undefined;
  /**
   * Prints `prompt` to the terminal and reads one line of the answer, or
   * undefined at the end of input. Set by cli/main only when stdin and
   * stdout are both terminals; the questions of `lomet delete`,
   * `lomet review` and `lomet project` use it (memory-design section 8.2).
   */
  readonly ask?: (prompt: string) => string | undefined;
  /**
   * Prints `prompt` on stderr and reads one line typed at the terminal on
   * stdin, or undefined at the end of input. Set by cli/main only when stdin
   * is a TTY; `lomet delete --confirm` reads the delete code with it
   * (memory-design section 8.6).
   */
  readonly readTerminalLine?: (prompt: string) => string | undefined;
  /**
   * Prints `prompt` on the controlling terminal and reads one line typed
   * there, or undefined when nothing was typed or there is no terminal to
   * open. On POSIX it opens /dev/tty, not stdin; on Windows it reads stdin
   * and prints on stderr. Set by cli/main only when stdin and stdout are both
   * terminals; the code that confirms an approval, a pin or another trust
   * change is read with it (memory-design section 10).
   */
  readonly readControllingTerminal?: (prompt: string) => string | undefined;
}

export type OutputFormat = "text" | "json" | "github";
export type ColorChoice = "auto" | "always" | "never";
export type ColorDepth = 16 | 256 | "truecolor";

export type ColorMode =
  | { readonly kind: "off" }
  /** A TTY with color disabled (NO_COLOR, `--color never`): bold stays, color goes. */
  | { readonly kind: "bold" }
  | { readonly kind: "on"; readonly depth: ColorDepth };

/** The output flags of `lomet check`; undefined means "not given". */
export interface OutputFlags {
  readonly format: OutputFormat | undefined;
  readonly color: ColorChoice;
  readonly noUnicode: boolean;
  readonly theme: Theme | undefined;
  readonly quiet: boolean;
  readonly verbose: boolean;
}

export interface OutputSettings {
  readonly format: OutputFormat;
  readonly color: ColorMode;
  readonly unicode: boolean;
  readonly theme: Theme;
  /** CI run: no summary, no mascot. */
  readonly ci: boolean;
  /** stdout is a TTY, not CI, not --quiet, text format: the mascot may appear. */
  readonly interactive: boolean;
  /** Print the Tenu summary line. */
  readonly summary: boolean;
  readonly verbose: boolean;
  /** `--quiet`: per-line results only, so no experimental line either (D20). */
  readonly quiet: boolean;
  /** Terminal width when stdout is a TTY that reports one; used to wrap (D14). */
  readonly columns?: number;
}

/** A variable counts as set when it is present and not empty. */
function value(environment: Environment, name: string): string | undefined {
  const raw = environment.env[name];
  return raw === undefined || raw === "" ? undefined : raw;
}

export function isCi(environment: Environment): boolean {
  const ci = value(environment, "CI");
  return (ci !== undefined && ci !== "false") || isGithubActions(environment);
}

export function isGithubActions(environment: Environment): boolean {
  return value(environment, "GITHUB_ACTIONS") === "true";
}

export function colorDepth(environment: Environment): ColorDepth {
  const colorterm = value(environment, "COLORTERM");
  if (colorterm === "truecolor" || colorterm === "24bit") return "truecolor";
  if (value(environment, "TERM")?.includes("256color") === true) return 256;
  return 16;
}

export function colorMode(
  environment: Environment,
  choice: ColorChoice,
  format: OutputFormat,
): ColorMode {
  // JSON is never colored (D7).
  if (format === "json") return { kind: "off" };
  // Turning color off keeps emphasis on a TTY; a pipe gets no escape codes (D9).
  const noColor: ColorMode = environment.isTTY ? { kind: "bold" } : { kind: "off" };
  if (choice === "never") return noColor;
  const on: ColorMode = { kind: "on", depth: colorDepth(environment) };
  // An explicit flag wins over NO_COLOR (D9).
  if (choice === "always") return on;
  if (value(environment, "NO_COLOR") !== undefined) return noColor;
  return environment.isTTY ? on : { kind: "off" };
}

export function unicodeEnabled(environment: Environment, noUnicode: boolean): boolean {
  if (noUnicode) return false;
  const locale =
    value(environment, "LC_ALL") ?? value(environment, "LC_CTYPE") ?? value(environment, "LANG");
  if (locale !== undefined) return /utf-?8/i.test(locale);
  if (environment.platform === "win32") {
    return (
      value(environment, "WT_SESSION") !== undefined ||
      value(environment, "TERM_PROGRAM") === "vscode"
    );
  }
  return true;
}

function parseTheme(text: string | undefined): Theme | undefined {
  return text === "dark" || text === "light" ? text : undefined;
}

// COLORFGBG is "fg;bg" or "fg;default;bg"; the last field is the background.
const LIGHT_BACKGROUNDS = ["7", "15"];

/**
 * Flag, then LOMET_THEME, then COLORFGBG, then an optional OSC 11 query,
 * then dark (D13). `query` is only run when the earlier sources are silent.
 */
export function resolveTheme(
  environment: Environment,
  flag: Theme | undefined,
  query?: () => Theme | undefined,
): Theme {
  const chosen = flag ?? parseTheme(value(environment, "LOMET_THEME"));
  if (chosen !== undefined) return chosen;
  const background = value(environment, "COLORFGBG")?.split(";").at(-1);
  if (background !== undefined) return LIGHT_BACKGROUNDS.includes(background) ? "light" : "dark";
  return query?.() ?? "dark";
}

/** True when resolveOutputSettings would call environment.queryBackground. */
export function shouldQueryTheme(environment: Environment, flags: OutputFlags): boolean {
  const ci = isCi(environment);
  const format = flags.format ?? (isGithubActions(environment) ? "github" : "text");
  const color = colorMode(environment, flags.color, format);
  if (color.kind !== "on" || ci || format !== "text") return false;
  if (flags.theme !== undefined) return false;
  if (parseTheme(value(environment, "LOMET_THEME")) !== undefined) return false;
  if (value(environment, "COLORFGBG") !== undefined) return false;
  return shouldQueryBackground({
    isTTY: environment.isTTY,
    isStdinTTY: environment.isStdinTTY === true,
    platform: environment.platform,
    term: value(environment, "TERM"),
    ci,
  });
}

export function resolveOutputSettings(
  environment: Environment,
  flags: OutputFlags,
): OutputSettings {
  const ci = isCi(environment);
  const format = flags.format ?? (isGithubActions(environment) ? "github" : "text");
  const color = colorMode(environment, flags.color, format);
  const allowQuery = color.kind === "on" && !ci && format === "text";
  const columns =
    environment.isTTY && environment.columns !== undefined && environment.columns > 0
      ? environment.columns
      : undefined;
  return {
    format,
    color,
    unicode: unicodeEnabled(environment, flags.noUnicode),
    theme: resolveTheme(
      environment,
      flags.theme,
      allowQuery ? environment.queryBackground : undefined,
    ),
    ci,
    interactive: environment.isTTY && !ci && !flags.quiet && format === "text",
    summary: !ci && !flags.quiet && format !== "json",
    verbose: flags.verbose,
    quiet: flags.quiet,
    ...(columns !== undefined ? { columns } : {}),
  };
}

/** Help wraps at min(columns, 80) (D14). */
export function helpWidth(environment: Environment): number {
  const columns = environment.columns;
  return columns !== undefined && columns > 0 ? Math.min(columns, 80) : 80;
}
