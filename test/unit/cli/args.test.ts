// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { parseCommandLine, type CheckOptions } from "../../../src/cli/args.js";

const DEFAULTS: CheckOptions = {
  paths: [],
  format: undefined,
  color: "auto",
  noUnicode: false,
  theme: undefined,
  quiet: false,
  strict: false,
  verbose: false,
  config: undefined,
  today: undefined,
};

describe("parseCommandLine: commands", () => {
  it("shows top-level help with no arguments", () => {
    expect(parseCommandLine([])).toEqual({ kind: "help", command: "lomet" });
  });

  it.each([
    [["--help"], "lomet"],
    [["-h"], "lomet"],
    [["check", "-h"], "check"],
    [["init", "--help"], "init"],
    [["check", "--format", "json", "--help"], "check"],
  ] as const)("shows help for %j", (argv, command) => {
    expect(parseCommandLine(argv)).toEqual({ kind: "help", command });
  });

  it.each([[["-v"]], [["--version"]], [["check", "-v"]], [["init", "--version"]]])(
    "prints the version for %j",
    (argv) => {
      expect(parseCommandLine(argv)).toEqual({ kind: "version" });
    },
  );

  it("rejects an unknown command", () => {
    expect(parseCommandLine(["lint"])).toEqual({
      kind: "error",
      error: { code: "unknown-command", name: "lint" },
    });
  });

  it("rejects a command name after top-level flags", () => {
    expect(parseCommandLine(["-h", "deploy"])).toEqual({
      kind: "error",
      error: { code: "unknown-command", name: "deploy" },
    });
  });

  it("parses init and --force", () => {
    expect(parseCommandLine(["init"])).toEqual({ kind: "init", force: false });
    expect(parseCommandLine(["init", "--force"])).toEqual({ kind: "init", force: true });
  });

  it.each([
    [["check"], "check"],
    [["init"], "init"],
    [["install", "claude-code"], "install"],
    [["uninstall", "claude-code"], "uninstall"],
    [["mcp"], "mcp"],
    [["ask"], "ask"],
    [["ask", "yes", "01ZZZZZZZZZZZZZZZZZZZZZZZZ"], "ask"],
    [["morning"], "morning"],
    [["usage"], "usage"],
    [["view"], "view"],
    [["where"], "where"],
    [["changes"], "changes"],
    [["doctor"], "doctor"],
    [["hook", "user-prompt"], "hook"],
    [["list"], "card"],
    [["delete", "01ZZZZZZZZZZZZZZZZZZZZZZZZ"], "card"],
  ] as const)("knows %j next to every other command", (argv, kind) => {
    expect(parseCommandLine(argv).kind).toBe(kind);
  });

  it("rejects an argument to init", () => {
    expect(parseCommandLine(["init", "dir"])).toEqual({
      kind: "error",
      error: { code: "unexpected-argument", command: "init", arg: "dir" },
    });
  });

  it.each(["--constructor", "--constructor=x", "--toString", "--__proto__=x"])(
    "refuses %s as an unknown flag, not a name every object has",
    (flag) => {
      expect(parseCommandLine(["list", flag])).toEqual({
        kind: "error",
        error: { code: "unknown-flag", command: "list", flag: flag.split("=")[0] },
      });
    },
  );
});

describe("parseCommandLine: mcp", () => {
  it("parses mcp", () => {
    expect(parseCommandLine(["mcp"])).toEqual({ kind: "mcp", meOnly: false });
  });

  it("parses mcp --me-only", () => {
    expect(parseCommandLine(["mcp", "--me-only"])).toEqual({ kind: "mcp", meOnly: true });
  });

  it("refuses a value on --me-only", () => {
    expect(parseCommandLine(["mcp", "--me-only=yes"])).toEqual({
      kind: "error",
      error: { code: "invalid-value", command: "mcp", flag: "--me-only", value: "yes" },
    });
  });

  it("shows help and the version for mcp", () => {
    expect(parseCommandLine(["mcp", "--help"])).toEqual({ kind: "help", command: "mcp" });
    expect(parseCommandLine(["mcp", "-v"])).toEqual({ kind: "version" });
  });

  it("rejects an argument or an unknown flag to mcp", () => {
    expect(parseCommandLine(["mcp", "serve"])).toEqual({
      kind: "error",
      error: { code: "unexpected-argument", command: "mcp", arg: "serve" },
    });
    expect(parseCommandLine(["mcp", "--yes"])).toEqual({
      kind: "error",
      error: { code: "unknown-flag", command: "mcp", flag: "--yes" },
    });
  });
});

describe("parseCommandLine: install and uninstall", () => {
  it("makes install a dry run unless --yes is given", () => {
    expect(parseCommandLine(["install", "claude-code"])).toEqual({
      kind: "install",
      target: "claude-code",
      yes: false,
      markdownView: true,
    });
    expect(parseCommandLine(["install", "-y", "claude-code", "--no-markdown-view"])).toEqual({
      kind: "install",
      target: "claude-code",
      yes: true,
      markdownView: false,
    });
  });

  it("parses uninstall and --yes", () => {
    expect(parseCommandLine(["uninstall", "claude-code", "--yes"])).toEqual({
      kind: "uninstall",
      target: "claude-code",
      yes: true,
    });
  });

  it.each(["codex", "antigravity"] as const)("parses the print-only target %s", (target) => {
    expect(parseCommandLine(["install", target])).toEqual({
      kind: "install",
      target,
      yes: false,
      markdownView: true,
    });
    expect(parseCommandLine(["uninstall", target])).toEqual({
      kind: "uninstall",
      target,
      yes: false,
    });
  });

  it.each([
    [["install"], { code: "missing-target", command: "install" }],
    [
      ["install", "codex", "-y"],
      { code: "print-only-flag", command: "install", target: "codex", flag: "--yes" },
    ],
    [
      ["install", "antigravity", "--no-markdown-view"],
      {
        code: "print-only-flag",
        command: "install",
        target: "antigravity",
        flag: "--no-markdown-view",
      },
    ],
    [
      ["uninstall", "codex", "--yes"],
      { code: "print-only-flag", command: "uninstall", target: "codex", flag: "--yes" },
    ],
    [
      ["uninstall", "codex", "--no-markdown-view"],
      { code: "unknown-flag", command: "uninstall", flag: "--no-markdown-view" },
    ],
    [["uninstall", "--yes"], { code: "missing-target", command: "uninstall" }],
    [["install", "cursor"], { code: "unknown-target", command: "install", target: "cursor" }],
    [
      ["install", "claude-code", "extra"],
      { code: "unexpected-argument", command: "install", arg: "extra" },
    ],
    [
      ["uninstall", "claude-code", "--no-markdown-view"],
      { code: "unknown-flag", command: "uninstall", flag: "--no-markdown-view" },
    ],
    [
      ["install", "claude-code", "--yes=1"],
      { code: "invalid-value", command: "install", flag: "--yes", value: "1" },
    ],
  ] as const)("rejects %j", (argv, error) => {
    expect(parseCommandLine(argv)).toEqual({ kind: "error", error });
  });

  it("shows help before checking the target", () => {
    expect(parseCommandLine(["install", "--help"])).toEqual({ kind: "help", command: "install" });
    expect(parseCommandLine(["uninstall", "nope", "-h"])).toEqual({
      kind: "help",
      command: "uninstall",
    });
  });
});

describe("parseCommandLine: ask", () => {
  it.each([
    [["ask"], { kind: "show", all: false }],
    [["ask", "--all"], { kind: "show", all: true }],
    [["ask", "yes", "01KABC"], { kind: "answer", answer: "yes", factId: "01KABC" }],
    [["ask", "no", "01KABC"], { kind: "answer", answer: "no", factId: "01KABC" }],
    [["ask", "yes", " 01kabc "], { kind: "answer", answer: "yes", factId: "01KABC" }],
  ] as const)("parses %j", (argv, action) => {
    expect(parseCommandLine(argv)).toEqual({ kind: "ask", action });
  });

  it.each([
    [["ask", "yes"], { code: "missing-card-id", command: "ask" }],
    [["ask", "maybe", "01KABC"], { code: "unexpected-argument", command: "ask", arg: "maybe" }],
    [
      ["ask", "no", "01KABC", "extra"],
      { code: "unexpected-argument", command: "ask", arg: "extra" },
    ],
    [
      ["ask", "yes", "01KABC", "--all"],
      { code: "unexpected-argument", command: "ask", arg: "--all" },
    ],
    [["ask", "--yes"], { code: "unknown-flag", command: "ask", flag: "--yes" }],
    [["ask", "--all=1"], { code: "invalid-value", command: "ask", flag: "--all", value: "1" }],
  ] as const)("rejects %j", (argv, error) => {
    expect(parseCommandLine(argv)).toEqual({ kind: "error", error });
  });

  it("shows help before checking the answer", () => {
    expect(parseCommandLine(["ask", "maybe", "--help"])).toEqual({ kind: "help", command: "ask" });
  });
});

describe("parseCommandLine: help after an argument", () => {
  it("shows help for a command that takes no arguments", () => {
    expect(parseCommandLine(["view", "x", "--help"])).toEqual({ kind: "help", command: "view" });
  });
});

describe("parseCommandLine: check options", () => {
  it("uses the defaults", () => {
    expect(parseCommandLine(["check"])).toEqual({ kind: "check", options: DEFAULTS });
  });

  it("reads every flag", () => {
    const parsed = parseCommandLine([
      "check",
      "docs",
      "AGENTS.md",
      "--format=json",
      "--color",
      "always",
      "--no-unicode",
      "--theme=light",
      "--quiet",
      "--strict",
      "--verbose",
      "--config",
      "ci/lomet.yaml",
      "--today",
      "2026-11-20",
    ]);
    expect(parsed).toEqual({
      kind: "check",
      options: {
        paths: ["docs", "AGENTS.md"],
        format: "json",
        color: "always",
        noUnicode: true,
        theme: "light",
        quiet: true,
        strict: true,
        verbose: true,
        config: "ci/lomet.yaml",
        today: "2026-11-20",
      },
    });
  });

  it("treats --no-color as --color never", () => {
    expect(parseCommandLine(["check", "--no-color"])).toMatchObject({
      options: { color: "never" },
    });
  });

  it("lets the last color flag win", () => {
    expect(parseCommandLine(["check", "--no-color", "--color=always"])).toMatchObject({
      options: { color: "always" },
    });
    expect(parseCommandLine(["check", "--color=always", "--no-color"])).toMatchObject({
      options: { color: "never" },
    });
  });

  it("takes paths after --", () => {
    expect(parseCommandLine(["check", "--", "--odd-name.md"])).toMatchObject({
      options: { paths: ["--odd-name.md"] },
    });
  });

  it.each([
    [["check", "--format", "xml"], "--format", "xml"],
    [["check", "--color=sometimes"], "--color", "sometimes"],
    [["check", "--theme", "blue"], "--theme", "blue"],
    [["check", "--today", "2026-11-31"], "--today", "2026-11-31"],
    [["check", "--today=tomorrow"], "--today", "tomorrow"],
    [["check", "--quiet=yes"], "--quiet", "yes"],
  ] as const)("rejects %j", (argv, flag, value) => {
    expect(parseCommandLine(argv)).toEqual({
      kind: "error",
      error: { code: "invalid-value", command: "check", flag, value },
    });
  });

  it("rejects a missing value at the end", () => {
    expect(parseCommandLine(["check", "--config"])).toEqual({
      kind: "error",
      error: { code: "missing-value", command: "check", flag: "--config" },
    });
  });

  it("rejects a flag where a value should be", () => {
    expect(parseCommandLine(["check", "--format", "--quiet"])).toEqual({
      kind: "error",
      error: { code: "missing-value", command: "check", flag: "--format" },
    });
  });

  it.each([
    [["check", "--fix"], "check", "--fix"],
    [["check", "-x"], "check", "-x"],
    [["init", "--format=json"], "init", "--format"],
    [["--quiet"], "lomet", "--quiet"],
  ] as const)("rejects the unknown flag in %j", (argv, command, flag) => {
    expect(parseCommandLine(argv)).toEqual({
      kind: "error",
      error: { code: "unknown-flag", command, flag },
    });
  });
});

describe("parseCommandLine: lomet hook", () => {
  it.each(["session-start", "user-prompt"] as const)("parses lomet hook %s", (event) => {
    expect(parseCommandLine(["hook", event])).toEqual({ kind: "hook", event });
  });

  it.each([
    [["hook"], "hook"],
    [["hook", "pre-compact"], "hook pre-compact"],
    [["hook", "session-start", "extra"], "hook session-start extra"],
    [["hook", "--help"], "hook --help"],
  ])("rejects %j as an unknown command", (argv, name) => {
    expect(parseCommandLine(argv)).toEqual({
      kind: "error",
      error: { code: "unknown-command", name },
    });
  });
});
