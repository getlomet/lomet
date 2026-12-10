// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Parsing of the card commands.

import { describe, expect, it } from "vitest";
import { parseCommandLine } from "../../../src/cli/args.js";
import { toolErrorLines } from "../../../src/messages.js";

const ID = "01M8AWQBW000A2GF2GCHW8S85N";

describe("parseCommandLine: card commands", () => {
  it("joins the words after remember into one text, with fact and no scope by default", () => {
    expect(parseCommandLine(["remember", "Use", "pnpm", "--", "--here"])).toEqual({
      kind: "card",
      command: {
        name: "remember",
        text: "Use pnpm --here",
        kind: "fact",
        scope: undefined,
        quiet: false,
      },
    });
  });

  it("reads the kind, scope and --quiet of remember", () => {
    expect(
      parseCommandLine([
        "remember",
        "--kind",
        "rule",
        "--scope",
        "git",
        "--quiet",
        "No force pushes",
      ]),
    ).toEqual({
      kind: "card",
      command: {
        name: "remember",
        text: "No force pushes",
        kind: "rule",
        scope: "git",
        quiet: true,
      },
    });
  });

  it("refuses an unknown kind", () => {
    expect(parseCommandLine(["remember", "--kind", "law", "x"])).toEqual({
      kind: "error",
      error: { code: "invalid-value", command: "remember", flag: "--kind", value: "law" },
    });
  });

  it("refuses remember without text", () => {
    expect(parseCommandLine(["remember"])).toEqual({
      kind: "error",
      error: { code: "missing-argument", command: "remember", argument: "text" },
    });
  });

  it("reads the list filters, with all as a status", () => {
    expect(
      parseCommandLine(["list", "--status", "all", "--kind", "rule", "--scope", "git"]),
    ).toEqual({
      kind: "card",
      command: {
        name: "list",
        filter: { status: "all", kind: "rule", scope: "git", addedByAi: false },
        all: false,
      },
    });
    expect(parseCommandLine(["list"])).toEqual({
      kind: "card",
      command: {
        name: "list",
        filter: { status: undefined, kind: undefined, scope: undefined, addedByAi: false },
        all: false,
      },
    });
    expect(parseCommandLine(["list", "--added-by-ai"])).toMatchObject({
      kind: "card",
      command: { name: "list", filter: { addedByAi: true } },
    });
    expect(parseCommandLine(["list", "--all"])).toMatchObject({
      kind: "card",
      command: { name: "list", all: true },
    });
  });

  it("refuses an unknown status, a bad kind and extra words for list", () => {
    expect(parseCommandLine(["list", "--status", "gone"])).toMatchObject({
      error: { code: "invalid-value", flag: "--status", value: "gone" },
    });
    expect(parseCommandLine(["list", "--kind", "x"])).toMatchObject({
      error: { code: "invalid-value", flag: "--kind" },
    });
    expect(parseCommandLine(["list", "all"])).toMatchObject({
      error: { code: "unexpected-argument", command: "list", arg: "all" },
    });
  });

  it.each(["show", "pause", "resume", "pin", "unpin", "approve", "reject"] as const)(
    "takes one card id for %s, in either case",
    (name) => {
      expect(parseCommandLine([name, ` ${ID.toLowerCase()} `])).toEqual({
        kind: "card",
        command: { name, id: ID },
      });
      expect(parseCommandLine([name])).toEqual({
        kind: "error",
        error: { code: "missing-argument", command: name, argument: "card-id" },
      });
      expect(parseCommandLine([name, ID, "more"])).toEqual({
        kind: "error",
        error: { code: "unexpected-argument", command: name, arg: "more" },
      });
    },
  );

  it("reads new text and a kind for edit", () => {
    expect(parseCommandLine(["edit", ID, "New", "text", "--kind", "preference"])).toEqual({
      kind: "card",
      command: { name: "edit", id: ID, text: "New text", kind: "preference" },
    });
    expect(parseCommandLine(["edit", ID, "--kind", "rule"])).toEqual({
      kind: "card",
      command: { name: "edit", id: ID, text: undefined, kind: "rule" },
    });
  });

  it("refuses edit without a change, a card id or a valid kind", () => {
    expect(parseCommandLine(["edit", ID])).toMatchObject({
      error: { code: "missing-argument", argument: "change" },
    });
    expect(parseCommandLine(["edit"])).toMatchObject({
      error: { code: "missing-argument", argument: "card-id" },
    });
    expect(parseCommandLine(["edit", ID, "--kind", "x"])).toMatchObject({
      error: { code: "invalid-value", flag: "--kind" },
    });
  });

  it("collects every --also of delete", () => {
    expect(parseCommandLine(["delete", ID, "--also", "prompts", "--also", "card:X"])).toEqual({
      kind: "card",
      command: { name: "delete", id: ID, mode: { kind: "plan", also: ["prompts", "card:X"] } },
    });
  });

  it("reads --confirm of delete as a flag without a code", () => {
    expect(parseCommandLine(["delete", ID, "--confirm"])).toEqual({
      kind: "card",
      command: { name: "delete", id: ID, mode: { kind: "confirm" } },
    });
  });

  it.each([
    ["after the flag", ["delete", ID, "--confirm", "ABC234"]],
    ["as an inline value", ["delete", ID, "--confirm=ABC234"]],
    ["as an empty inline value", ["delete", ID, "--confirm="]],
    ["before the id", ["delete", "--confirm", "ABC234", ID]],
    ["after the end of flags", ["delete", ID, "--confirm", "--", "ABC234"]],
  ])("refuses a delete code given on the command line %s", (_where, argv) => {
    expect(parseCommandLine(argv)).toEqual({
      kind: "error",
      error: { code: "confirm-code-in-args" },
    });
  });

  it("refuses --confirm with --also, and delete without an id", () => {
    expect(parseCommandLine(["delete", ID, "--confirm", "--also", "prompts"])).toEqual({
      kind: "error",
      error: { code: "conflicting-flags", command: "delete", flags: ["--confirm", "--also"] },
    });
    expect(parseCommandLine(["delete", "--confirm"])).toMatchObject({
      error: { code: "missing-argument", argument: "card-id" },
    });
  });

  it("takes an optional op id for undo", () => {
    expect(parseCommandLine(["undo"])).toEqual({
      kind: "card",
      command: { name: "undo", opId: undefined },
    });
    expect(parseCommandLine(["undo", ID.toLowerCase()])).toEqual({
      kind: "card",
      command: { name: "undo", opId: ID },
    });
    expect(parseCommandLine(["undo", "a", "b"])).toMatchObject({
      error: { code: "unexpected-argument", arg: "b" },
    });
  });

  it("takes no arguments for rules", () => {
    expect(parseCommandLine(["rules"])).toEqual({ kind: "card", command: { name: "rules" } });
    expect(parseCommandLine(["rules", "x"])).toMatchObject({
      error: { code: "unexpected-argument", arg: "x" },
    });
  });

  it("shows help and the version for a card command", () => {
    expect(parseCommandLine(["delete", "--help"])).toEqual({ kind: "help", command: "delete" });
    expect(parseCommandLine(["rules", "-v"])).toEqual({ kind: "version" });
  });

  it("refuses a flag the card command does not have", () => {
    expect(parseCommandLine(["show", ID, "--yes"])).toEqual({
      kind: "error",
      error: { code: "unknown-flag", command: "show", flag: "--yes" },
    });
  });
});

describe("card command usage errors", () => {
  it("explain what is missing, with one action line", () => {
    expect(
      toolErrorLines({ code: "missing-argument", command: "pin", argument: "card-id" }),
    ).toEqual([
      "lomet: `lomet pin` needs a card id.",
      "Run `lomet list` to see your cards and their ids.",
    ]);
    expect(
      toolErrorLines({
        code: "conflicting-flags",
        command: "delete",
        flags: ["--confirm", "--also"],
      }),
    ).toEqual([
      "lomet: `--confirm` and `--also` cannot be used together.",
      "See `lomet delete --help` for the flags you can use.",
    ]);
    expect(toolErrorLines({ code: "confirm-code-in-args" })).toEqual([
      "lomet: `--confirm` takes no code. Lomet asks for it at a prompt.",
      "Run `lomet delete <id> --confirm`, then type the codes.",
    ]);
  });

  it("explain why the memory could not be used", () => {
    expect(
      toolErrorLines({ code: "store-unavailable", path: "/d", problem: "wal-unavailable" }),
    ).toEqual([
      "lomet: the file system at /d does not support the database mode Lomet needs.",
      "Set LOMET_HOME to a folder on a local disk.",
    ]);
    expect(toolErrorLines({ code: "store-unavailable", path: "/d", problem: "failed" })).toEqual([
      "lomet: the memory in /d could not be read or written.",
      "Run the command again. If it keeps happening, run `lomet doctor`.",
    ]);
  });
});
