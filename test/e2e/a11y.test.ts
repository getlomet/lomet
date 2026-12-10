// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// CLI accessibility (CLAUDE.md "CLI accessibility") through the real bundle,
// whose stdout here is a pipe, never a TTY: NO_COLOR and non-TTY output carry
// no escape sequence, every status has words beside its symbol, and nothing
// is drawn: no spinner, no box-drawing or block characters, one line per
// result. Exact strings, not snapshot files (CLAUDE.md "Tests"). The TTY
// side, where NO_COLOR keeps bold, is in test/unit/cli/a11y.test.ts.

import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { quoteArgument } from "../../src/install/claude-code.js";
import { builtCliPath } from "./cli-path.js";
import { checkFixture, emptyRoot, printedNodePath, removeRoot, runLomet } from "./helpers.js";

const EXPERIMENTAL = "lomet check is experimental. Some lines it flags may still be correct.";

// Box drawing (U+2500 to U+257F) and block elements (U+2580 to U+259F),
// which the pixel mascot uses, and the braille dots spinners are made of.
const DRAWN = /[─-▟⠀-⣿]/u;

/** What plain output may never hold: an escape, a carriage return, a drawn character. */
function plainProblems(text: string): readonly string[] {
  const problems: string[] = [];
  if (text.includes("\u001b")) problems.push("escape sequence");
  if (text.includes("\r")) problems.push("carriage return (spinner redraw)");
  if (DRAWN.test(text)) problems.push("drawn character");
  return problems;
}

const lines = (...text: readonly string[]): string => `${text.join("\n")}\n`;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) removeRoot(root);
});

describe("lomet check, piped (not a TTY)", () => {
  const MIXED = lines(
    EXPERIMENTAL,
    "AGENTS.md",
    "!  line 3 is out of date: says Node 18, .nvmrc says 20",
    "!  line 4 is out of date: src/old-helpers.ts does not exist",
    "?  line 5 expires in 3 days",
    "?  line 8 expires in 1 day",
    "-  line 9 not checked: no go.mod",
    "",
    "Tenu spotted 2 stale facts and 2 expiring soon, and could not check 1.",
  );

  it("prints plain lines under NO_COLOR, with a word for every status", () => {
    const run = checkFixture("mixed", [], { NO_COLOR: "1", TERM: "xterm-256color" });
    expect(run).toEqual({ stdout: MIXED, stderr: "", status: 1 });
  });

  it("prints the same plain lines without NO_COLOR, because a pipe gets no color", () => {
    const run = checkFixture("mixed", [], { TERM: "xterm-256color", COLORTERM: "truecolor" });
    expect(run.stdout).toBe(MIXED);
  });

  it("keeps the Unicode check mark under NO_COLOR", () => {
    expect(checkFixture("pass", [], { NO_COLOR: "1" }).stdout).toBe(
      lines(
        EXPERIMENTAL,
        "✓  6 facts checked, all current",
        "",
        "Tenu found nothing stale. All facts still true.",
      ),
    );
  });

  it("prints only plain result lines with --quiet", () => {
    expect(checkFixture("unchecked", ["--quiet"], { NO_COLOR: "1" }).stdout).toBe(
      lines(
        "AGENTS.md",
        "-  line 3 not checked: no Node version set in repo",
        "-  line 4 not checked: no go.mod",
        "-  line 5 not checked: no package.json",
        "-  line 5 not checked: workspace commands are skipped",
        "-  line 6 not checked: package-manager: no package.json",
        "-  line 6 not checked: script: no package.json",
        "-  line 7 not checked: no Makefile",
        "-  line 8 not checked: path is in .gitignore",
        "-  line 9 not checked: path is outside the repo",
        "-  line 10 bad lomet comment: not a real YYYY-MM-DD date",
      ),
    );
  });

  it.each([
    ["mixed", []],
    ["wrong", ["--verbose"]],
    ["near-expiry", ["--quiet"]],
    ["unchecked", []],
    ["pass", ["--no-unicode"]],
    ["mixed", ["--format", "github"]],
  ] as const)(
    "draws nothing and labels every result in words on the %s fixture %j",
    (fixture, args) => {
      const run = checkFixture(fixture, args, { NO_COLOR: "1" });
      expect(plainProblems(run.stdout)).toEqual([]);
      const results = run.stdout
        .split("\n")
        .filter((line) => /^(?:!|\?|✓|-|ok) /u.test(line) && !line.startsWith("::"));
      expect(results.length).toBeGreaterThan(0);
      for (const line of results) {
        expect(line).toMatch(/out of date|expires in|current|not checked|bad lomet comment/u);
      }
    },
  );

  it("keeps a long result on one unwrapped line even when COLUMNS is narrow", () => {
    const run = checkFixture("wrong", ["--quiet"], { NO_COLOR: "1", COLUMNS: "20" });
    expect(run.stdout.split("\n")[1]).toBe(
      "!  line 3 is out of date: says Node 18, .nvmrc says 20",
    );
  });
});

describe("lomet install claude-code dry run, piped (not a TTY)", () => {
  function sandbox(): { readonly home: string; readonly env: Record<string, string> } {
    const home = emptyRoot();
    roots.push(home);
    return { home, env: { HOME: home, USERPROFILE: home, NO_COLOR: "1" } };
  }

  /**
   * The settings.json the dry run proposes, as `+` diff lines. On Windows
   * the hooks are in exec form: node is the command, and cli.js, `hook` and
   * the hook name are its args. Elsewhere `command` is the shell line.
   */
  function proposedSettings(
    nodePath: string,
    cliPath: string,
    invocation: string,
  ): readonly string[] {
    const entry = (hook: string) => [
      process.platform === "win32"
        ? { type: "command", command: nodePath, args: [cliPath, "hook", hook], timeout: 15 }
        : { type: "command", command: `${invocation} hook ${hook}`, timeout: 15 },
    ];
    const settings = {
      hooks: {
        SessionStart: ["startup", "resume", "clear", "compact"].map((matcher) => ({
          matcher,
          hooks: entry("session-start"),
        })),
        UserPromptSubmit: [{ hooks: entry("user-prompt") }],
      },
    };
    return JSON.stringify(settings, null, 2)
      .split("\n")
      .map((line) => `+${line}`);
  }

  it("prints the plan as plain text under NO_COLOR", () => {
    const { home, env } = sandbox();
    const settingsPath = path.join(home, ".claude", "settings.json");
    const cliPath = fs.realpathSync.native(builtCliPath());
    // A temp dir can need quoting (a short name like RUNNER~1 on Windows),
    // so the words are quoted the way the install quotes them.
    const nodePath = printedNodePath();
    const words = [nodePath, cliPath].map((word) => quoteArgument(word, process.platform));
    if (words.includes(undefined)) throw new Error("the test paths cannot be quoted");
    const invocation = words.join(" ");
    const added = proposedSettings(nodePath, cliPath, invocation);
    const run = runLomet(["install", "claude-code"], { cwd: home, env });
    expect(run).toEqual({
      stdout: lines(
        `Lomet would add its Claude Code hooks to ${settingsPath}:`,
        "",
        `--- ${settingsPath}`,
        `+++ ${settingsPath}`,
        `@@ -0,0 +1,${String(added.length)} @@`,
        ...added,
        "",
        "Nothing was written.",
        "To write this change, run `lomet install claude-code --yes`.",
        "Lomet backs up settings.json first.",
        "",
        "To connect the memory tools, run this once:",
        `  claude mcp add --scope user lomet -- ${invocation} mcp`,
      ),
      stderr: "",
      status: 0,
    });
    expect(plainProblems(run.stdout)).toEqual([]);
  });

  it("prints the uninstall plan as plain text under NO_COLOR", () => {
    const { home, env } = sandbox();
    const run = runLomet(["uninstall", "claude-code"], { cwd: home, env });
    expect(run).toEqual({
      stdout: lines(
        `There are no Lomet hooks in ${path.join(home, ".claude", "settings.json")}.`,
        "",
        "To disconnect the memory tools, run:",
        "  claude mcp remove --scope user lomet",
        "",
        `Your memory stays in ${path.join(home, ".lomet")}.`,
        "Lomet does not delete it.",
      ),
      stderr: "",
      status: 0,
    });
  });
});
