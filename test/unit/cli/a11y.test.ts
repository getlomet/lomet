// SPDX-License-Identifier: Apache-2.0 AND LicenseRef-Lomet-Brand
// Copyright 2026 Chawin Sumitra
// The Tenu art in this file is all rights reserved, not Apache-2.0
// (LICENSE-BRAND); the rest of the file is Apache-2.0.

// CLI accessibility (CLAUDE.md "CLI accessibility") on a TTY, through runCli
// with an injected environment. Under NO_COLOR a TTY keeps bold, symbols and
// Unicode and loses every color code (docs/architecture.md D9); --quiet is the plain mode on a TTY: no mascot, nothing drawn.
// Piped output is covered through the real bundle in test/e2e/a11y.test.ts.

import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliInput } from "../../../src/cli/app.js";
import { emptyRoot, fixtureRoot, removeRoot } from "../../e2e/helpers.js";

const TODAY = "2026-11-20";
const BOLD = "\u001b[1m";
const RESET = "\u001b[0m";
const SGR_START = "\u001b[";

/**
 * True when some SGR sequence has a foreground or background color
 * parameter: 30 to 49 (38 and 48 start the 256-color and truecolor forms),
 * 90 to 97 or 100 to 107. Bold (1) and reset (0) are not colors.
 */
function hasColorCode(text: string): boolean {
  for (const sequence of text.split(SGR_START).slice(1)) {
    const end = sequence.indexOf("m");
    if (end === -1) continue;
    for (const param of sequence.slice(0, end).split(";")) {
      const code = Number(param);
      if ((code >= 30 && code <= 49) || (code >= 90 && code <= 97) || (code >= 100 && code <= 107))
        return true;
    }
  }
  return false;
}
// Box drawing, block elements and braille spinner dots.
const DRAWN = /[─-▟⠀-⣿]/u;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) removeRoot(root);
});

function onTty(
  fixture: string,
  args: readonly string[],
  env: Record<string, string>,
): ReturnType<typeof runCli> {
  const root = fixtureRoot(fixture);
  roots.push(root);
  const input: CliInput = {
    argv: ["check", "--today", TODAY, ...args],
    cwd: root,
    today: TODAY,
    now: () => new Date("2026-11-20T10:00:00.000Z"),
    invocation: { nodePath: "/usr/bin/node", cliPath: "/opt/lomet/dist/cli.js" },
    environment: {
      env: { LANG: "en_US.UTF-8", ...env },
      isTTY: true,
      columns: 80,
      platform: "linux",
    },
  };
  return runCli(input);
}

const lines = (...text: readonly string[]): string => `${text.join("\n")}\n`;

describe("lomet check on a TTY under NO_COLOR", () => {
  it("keeps bold, symbols and the ASCII mascot, with no color code", () => {
    const output = onTty("mixed", [], { NO_COLOR: "1" });
    expect(output).toEqual({
      stdout: lines(
        "lomet check is experimental. Some lines it flags may still be correct.",
        `   ${BOLD}!${RESET}      `,
        `   |      ${BOLD}AGENTS.md${RESET}`,
        `  /--\\    ${BOLD}!  ${RESET}line 3 is out of date: says Node 18, .nvmrc says 20`,
        ` ( .. )   ${BOLD}!  ${RESET}line 4 is out of date: src/old-helpers.ts does not exist`,
        ` (____)   ${BOLD}?  ${RESET}line 5 expires in 3 days`,
        `          ${BOLD}?  ${RESET}line 8 expires in 1 day`,
        `          ${BOLD}-  ${RESET}line 9 not checked: no go.mod`,
        "          ",
        "          Tenu spotted 2 stale facts and 2 expiring soon, and could not check 1.",
      ),
      stderr: "",
      exitCode: 1,
    });
  });

  // The same fixtures as scripts/samples.mjs and the piped samples test in
  // test/e2e/check.test.ts.
  for (const [fixture, sample] of [
    ["wrong", "check-wrong"],
    ["near-expiry", "check-near"],
    ["pass", "check-pass"],
    ["unchecked", "check-unchecked"],
    ["mixed", "check-mixed"],
    ["warn-unchecked", "check-warn-unchecked"],
    ["empty", "check-empty"],
  ] as const) {
    it(`matches ${sample}-interactive.txt in docs/samples`, () => {
      const recorded = fs.readFileSync(
        path.join("docs", "samples", `${sample}-interactive.txt`),
        "utf8",
      );
      expect(onTty(fixture, [], { NO_COLOR: "1" }).stdout).toBe(recorded);
    });
  }

  it("keeps the Unicode check mark and writes no color code", () => {
    const { stdout } = onTty("pass", [], { NO_COLOR: "1", TERM: "xterm-256color" });
    expect(stdout).toContain(`${BOLD}✓  ${RESET}6 facts checked, all current`);
    expect(hasColorCode(stdout)).toBe(false);
  });

  it("does write color codes without NO_COLOR, so the check above can fail", () => {
    expect(hasColorCode(onTty("pass", [], { TERM: "xterm-256color" }).stdout)).toBe(true);
  });

  it("draws the ASCII mascot, never the pixel one, under NO_COLOR", () => {
    expect(onTty("wrong", [], { NO_COLOR: "1" }).stdout).not.toMatch(DRAWN);
  });
});

describe("lomet check --quiet on a TTY, the plain mode", () => {
  it("prints bold markers and words only, with no mascot or drawn character", () => {
    expect(onTty("near-expiry", ["--quiet"], { NO_COLOR: "1" }).stdout).toBe(
      lines(
        `${BOLD}AGENTS.md${RESET}`,
        `${BOLD}?  ${RESET}line 3 expires in 3 days`,
        `${BOLD}?  ${RESET}line 6 expires in 1 day`,
      ),
    );
  });

  it("draws nothing even when color is on", () => {
    const { stdout } = onTty("mixed", ["--quiet"], { COLORTERM: "truecolor" });
    expect(hasColorCode(stdout)).toBe(true);
    expect(stdout).not.toMatch(DRAWN);
    expect(stdout).not.toContain("Tenu");
  });
});

describe("lomet install claude-code on a TTY", () => {
  it("prints the same plain text with or without NO_COLOR", () => {
    const home = emptyRoot();
    roots.push(home);
    const run = (env: Record<string, string>) =>
      runCli({
        argv: ["install", "claude-code"],
        cwd: home,
        today: TODAY,
        now: () => new Date("2026-11-20T10:00:00.000Z"),
        invocation: { nodePath: "/usr/bin/node", cliPath: "/opt/lomet/dist/cli.js" },
        // It reads and writes under home, so it takes this OS's path rules.
        environment: { env, isTTY: true, columns: 80, platform: process.platform, homeDir: home },
      });
    const plain = run({ NO_COLOR: "1" });
    expect(plain.exitCode).toBe(0);
    expect(plain.stdout.split("\n")[0]).toBe(
      `Lomet would add its Claude Code hooks to ${path.join(home, ".claude", "settings.json")}:`,
    );
    expect(plain.stdout).not.toContain("\u001b");
    expect(plain.stdout).not.toMatch(DRAWN);
    expect(run({ COLORTERM: "truecolor" }).stdout).toBe(plain.stdout);
  });
});
