// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import type { ToolError } from "../../src/cli/tool-error.js";
import type { ConfigProblem } from "../../src/config/schema.js";
import type { TomlProblem } from "../../src/config/toml-subset.js";
import type { CheckId, Location, Result, Summary, UncheckedParams } from "../../src/core/types.js";
import type { InstallReport } from "../../src/install/claude-code.js";
import type { ClientConfig } from "../../src/install/client-config.js";
import type { AskBox, BoxItem } from "../../src/memory/ask-back.js";
import type { StoreOpenReason } from "../../src/cli/tool-error.js";
import { CARD_COMMAND_NAMES } from "../../src/cli/card-args.js";
import type { CardRefusal } from "../../src/cli/card-report.js";
import type { DoctorFinding, DoctorReport, PurgeCheck } from "../../src/cli/doctor.js";
import type { EditedFileCheck } from "../../src/memory/purge.js";
import type { HookSource } from "../../src/memory/types.js";
import {
  CARD_HELP,
  HELP_ASK,
  HELP_CHANGES,
  HELP_DOCTOR,
  HELP_MORNING,
  HELP_USAGE,
  HELP_VIEW,
  HELP_WHERE,
  REPORT_HINT,
  doctorLines,
  hookPromptFailedMessage,
  hookRulesFailedContext,
  hookRulesFailedMessage,
  hookRulesHeader,
  hookRulesLeftOutLine,
  askAnsweredLines,
  askBoxLines,
  cardRefusalLines,
  deleteCodePrompt,
  deleteNotFinishedLines,
  deleteQuestionText,
  isYesAnswer,
  viewNotUpdatedLines,
  HELP_CHECK,
  HELP_INIT,
  HELP_INSTALL,
  HELP_LOMET,
  HELP_UNINSTALL,
  HELP_MCP,
  MALFORMED_ANNOTATION_TEXT,
  MCP_ARGUMENT_DESCRIPTIONS,
  MCP_RESULT_TEXT,
  MCP_RPC_ERROR_TEXT,
  MCP_STDERR_TEXT,
  MCP_TOOL_DESCRIPTIONS,
  MEMORY_CONFIG_VIEW_DISABLED_TEMPLATE,
  UNCHECKED_REASON_TEXT,
  experimentalLine,
  helpText,
  initCreatedLines,
  installReportLines,
  clientConfigLines,
  clientUninstallLines,
  mcpInstructions,
  passFoldLine,
  resultLine,
  resultMessages,
  summaryLine,
  toolErrorLines,
  truncatedLine,
} from "../../src/messages.js";

const at: Location = { file: "AGENTS.md", line: 12 };

describe("resultLine", () => {
  const cases: readonly (readonly [Result, string])[] = [
    [
      { check: "path", status: "pass", location: at, messageId: "fact.current", params: {} },
      "line 12 is current",
    ],
    [
      {
        check: "node-version",
        status: "wrong",
        location: at,
        messageId: "node-version.mismatch",
        params: { claimed: "18", source: ".nvmrc", actual: "20" },
      },
      "line 12 is out of date: says Node 18, .nvmrc says 20",
    ],
    [
      {
        check: "go-version",
        status: "wrong",
        location: at,
        messageId: "go-version.mismatch",
        params: { claimed: "1.25", source: "go.mod", actual: "1.26.0" },
      },
      "line 12 is out of date: says Go 1.25, go.mod says 1.26.0",
    ],
    [
      {
        check: "package-manager",
        status: "wrong",
        location: at,
        messageId: "package-manager.mismatch",
        params: { claimed: "npm", source: "pnpm-lock.yaml", actual: "pnpm" },
      },
      "line 12 is out of date: uses npm, the repo uses pnpm (pnpm-lock.yaml)",
    ],
    [
      {
        check: "script",
        status: "wrong",
        location: at,
        messageId: "script.missing",
        params: { manager: "npm", scriptName: "lint", source: "package.json" },
      },
      "line 12 is out of date: `npm run lint` but there is no lint script in package.json",
    ],
    [
      {
        check: "make-target",
        status: "wrong",
        location: at,
        messageId: "make-target.missing",
        params: { target: "deploy", source: "Makefile" },
      },
      "line 12 is out of date: `make deploy` but there is no deploy target in Makefile",
    ],
    [
      {
        check: "path",
        status: "wrong",
        location: at,
        messageId: "path.missing",
        params: { path: "src/old.ts" },
      },
      "line 12 is out of date: src/old.ts does not exist",
    ],
    [
      {
        check: "conflict",
        status: "wrong",
        location: at,
        messageId: "conflict.differs",
        params: {
          subject: "node",
          claimed: "18",
          other: "20",
          otherFile: "CLAUDE.md",
          otherLine: 9,
        },
      },
      "line 12 conflicts with CLAUDE.md line 9: Node 18 vs Node 20",
    ],
    [
      {
        check: "conflict",
        status: "wrong",
        location: at,
        messageId: "conflict.differs",
        params: {
          subject: "package-manager",
          claimed: "npm",
          other: "pnpm",
          otherFile: "CLAUDE.md",
          otherLine: 2,
        },
      },
      "line 12 conflicts with CLAUDE.md line 2: npm vs pnpm",
    ],
    [
      {
        check: "conflict",
        status: "wrong",
        location: at,
        messageId: "conflict.differs",
        params: { subject: "zig", claimed: "0", other: "1", otherFile: "GEMINI.md", otherLine: 4 },
      },
      "line 12 conflicts with GEMINI.md line 4: zig 0 vs zig 1",
    ],
    [
      {
        check: "expiry",
        status: "wrong",
        location: at,
        messageId: "expiry.expired",
        params: { date: "2026-10-01" },
      },
      "line 12 is out of date: expired on 2026-10-01",
    ],
    [
      {
        check: "expiry",
        status: "warn",
        location: at,
        messageId: "expiry.expires-soon",
        params: { date: "2026-11-23", days: 3 },
      },
      "line 12 expires in 3 days",
    ],
    [
      {
        check: "expiry",
        status: "warn",
        location: at,
        messageId: "expiry.expires-soon",
        params: { date: "2026-11-21", days: 1 },
      },
      "line 12 expires in 1 day",
    ],
    [
      {
        check: "expiry",
        status: "warn",
        location: at,
        messageId: "expiry.expires-soon",
        params: { date: "2026-11-20", days: 0 },
      },
      "line 12 expires today",
    ],
    [
      {
        check: "package-manager",
        status: "unchecked",
        location: at,
        messageId: "fact.unchecked",
        params: { reason: "no-package-json" },
      },
      "line 12 not checked: no package.json",
    ],
    [
      {
        check: "expiry",
        status: "unchecked",
        location: at,
        messageId: "fact.unchecked",
        params: { reason: "annotation-malformed", problem: "bad-date" },
      },
      "line 12 bad lomet comment: not a real YYYY-MM-DD date",
    ],
  ];
  for (const [result, text] of cases) {
    it(`renders ${result.messageId} as "${text}"`, () => {
      expect(resultLine(result)).toBe(text);
    });
  }

  it("strips control characters from repo text", () => {
    const result: Result = {
      check: "path",
      status: "wrong",
      location: at,
      messageId: "path.missing",
      params: { path: "src/\u001b[31mred\u001b[0m\n.ts" },
    };
    expect(resultLine(result)).toBe("line 12 is out of date: src/red.ts does not exist");
  });
});

describe("passFoldLine (D10)", () => {
  it("says all current when every fact passed", () => {
    expect(passFoldLine(14, true)).toBe("14 facts checked, all current");
  });

  it("counts current facts when others did not pass", () => {
    expect(passFoldLine(14, false)).toBe("14 facts current");
  });

  it("uses the singular for one fact", () => {
    expect(passFoldLine(1, true)).toBe("1 fact checked, all current");
    expect(passFoldLine(1, false)).toBe("1 fact current");
  });
});

describe("summaryLine", () => {
  const summary = (counts: Partial<Summary>): Summary => {
    const wrong = counts.wrong ?? 0;
    const warn = counts.warn ?? 0;
    const pass = counts.pass ?? 0;
    const unchecked = counts.unchecked ?? 0;
    return { facts: wrong + warn + pass + unchecked, wrong, warn, pass, unchecked };
  };
  // Every combination of wrong, warn and unchecked at 0, 1 and 2.
  const cases: readonly (readonly [Partial<Summary>, string])[] = [
    [{}, "Tenu found no facts to check."],
    [{ pass: 3 }, "Tenu found nothing stale. All facts still true."],
    [{ unchecked: 1 }, "Tenu could not check 1 fact."],
    [{ unchecked: 2 }, "Tenu could not check 2 facts."],
    [{ warn: 1 }, "Tenu found 1 fact expiring soon."],
    [{ warn: 1, unchecked: 1 }, "Tenu found 1 fact expiring soon and could not check 1."],
    [{ warn: 1, unchecked: 2 }, "Tenu found 1 fact expiring soon and could not check 2."],
    [{ warn: 2 }, "Tenu found 2 facts expiring soon."],
    [{ warn: 2, unchecked: 1 }, "Tenu found 2 facts expiring soon and could not check 1."],
    [{ warn: 2, unchecked: 2 }, "Tenu found 2 facts expiring soon and could not check 2."],
    [{ wrong: 1 }, "Tenu spotted 1 stale fact."],
    [{ wrong: 1, unchecked: 1 }, "Tenu spotted 1 stale fact and could not check 1."],
    [{ wrong: 1, unchecked: 2 }, "Tenu spotted 1 stale fact and could not check 2."],
    [{ wrong: 1, warn: 1 }, "Tenu spotted 1 stale fact and 1 expiring soon."],
    [
      { wrong: 1, warn: 1, unchecked: 1 },
      "Tenu spotted 1 stale fact and 1 expiring soon, and could not check 1.",
    ],
    [
      { wrong: 1, warn: 1, unchecked: 2 },
      "Tenu spotted 1 stale fact and 1 expiring soon, and could not check 2.",
    ],
    [{ wrong: 1, warn: 2 }, "Tenu spotted 1 stale fact and 2 expiring soon."],
    [
      { wrong: 1, warn: 2, unchecked: 1 },
      "Tenu spotted 1 stale fact and 2 expiring soon, and could not check 1.",
    ],
    [
      { wrong: 1, warn: 2, unchecked: 2 },
      "Tenu spotted 1 stale fact and 2 expiring soon, and could not check 2.",
    ],
    [{ wrong: 2 }, "Tenu spotted 2 stale facts."],
    [{ wrong: 2, unchecked: 1 }, "Tenu spotted 2 stale facts and could not check 1."],
    [{ wrong: 2, unchecked: 2 }, "Tenu spotted 2 stale facts and could not check 2."],
    [{ wrong: 2, warn: 1 }, "Tenu spotted 2 stale facts and 1 expiring soon."],
    [
      { wrong: 2, warn: 1, unchecked: 1 },
      "Tenu spotted 2 stale facts and 1 expiring soon, and could not check 1.",
    ],
    [
      { wrong: 2, warn: 1, unchecked: 2 },
      "Tenu spotted 2 stale facts and 1 expiring soon, and could not check 2.",
    ],
    [{ wrong: 2, warn: 2 }, "Tenu spotted 2 stale facts and 2 expiring soon."],
    [
      { wrong: 2, warn: 2, unchecked: 1 },
      "Tenu spotted 2 stale facts and 2 expiring soon, and could not check 1.",
    ],
    [
      { wrong: 2, warn: 2, unchecked: 2 },
      "Tenu spotted 2 stale facts and 2 expiring soon, and could not check 2.",
    ],
    [{ wrong: 3, unchecked: 2 }, "Tenu spotted 3 stale facts and could not check 2."],
    [
      { wrong: 3, warn: 2, unchecked: 1 },
      "Tenu spotted 3 stale facts and 2 expiring soon, and could not check 1.",
    ],
  ];
  for (const [counts, text] of cases) {
    it(`says "${text}" for ${JSON.stringify(counts)}`, () => {
      expect(summaryLine(summary(counts))).toBe(text);
    });
  }

  it("never drops the unchecked count when other counts are nonzero", () => {
    for (const wrong of [0, 1, 2]) {
      for (const warn of [0, 1, 2]) {
        const line = summaryLine(summary({ wrong, warn, unchecked: 7 }));
        expect(line).toContain("could not check 7");
      }
    }
  });

  it("gives the same line whatever the pass count", () => {
    expect(summaryLine(summary({ wrong: 1, warn: 2, unchecked: 1, pass: 9 }))).toBe(
      summaryLine(summary({ wrong: 1, warn: 2, unchecked: 1 })),
    );
  });
});

describe("resultMessages", () => {
  const unchecked = (
    check: CheckId,
    line: number,
    file = "AGENTS.md",
    params: UncheckedParams = { reason: "no-package-json" },
  ): Result => ({
    check,
    status: "unchecked",
    location: { file, line },
    messageId: "fact.unchecked",
    params,
  });
  const messages = (results: readonly Result[]): readonly string[] =>
    resultMessages(results).map(({ message }) => message);

  it("prefixes the check id when two results on one line print the same text", () => {
    expect(messages([unchecked("package-manager", 9), unchecked("script", 9)])).toEqual([
      "line 9 not checked: package-manager: no package.json",
      "line 9 not checked: script: no package.json",
    ]);
  });

  it("leaves unique results untagged", () => {
    const other = unchecked("path", 9, "AGENTS.md", { reason: "gitignored-path" });
    expect(messages([unchecked("script", 9), other])).toEqual([
      "line 9 not checked: no package.json",
      "line 9 not checked: path is in .gitignore",
    ]);
  });

  it("tags every result of a three-way duplicate", () => {
    expect(
      messages([unchecked("package-manager", 4), unchecked("script", 4), unchecked("path", 4)]),
    ).toEqual([
      "line 4 not checked: package-manager: no package.json",
      "line 4 not checked: script: no package.json",
      "line 4 not checked: path: no package.json",
    ]);
  });

  it("leaves the same text on different lines untagged", () => {
    expect(messages([unchecked("package-manager", 3), unchecked("script", 9)])).toEqual([
      "line 3 not checked: no package.json",
      "line 9 not checked: no package.json",
    ]);
  });

  it("leaves the same text in different files untagged", () => {
    expect(
      messages([unchecked("package-manager", 9), unchecked("script", 9, "CLAUDE.md")]),
    ).toEqual(["line 9 not checked: no package.json", "line 9 not checked: no package.json"]);
  });

  it("tags a malformed annotation reason the same way", () => {
    const malformed = (check: CheckId): Result =>
      unchecked(check, 2, "AGENTS.md", { reason: "annotation-malformed", problem: "no-target" });
    expect(messages([malformed("expiry"), malformed("conflict")])).toEqual([
      "line 2 bad lomet comment: expiry: nothing after it to check",
      "line 2 bad lomet comment: conflict: nothing after it to check",
    ]);
  });

  it("keeps the results in their order", () => {
    const results = [unchecked("script", 9), unchecked("path", 1)];
    expect(resultMessages(results).map(({ result }) => result)).toEqual(results);
  });
});

describe("init and truncation lines", () => {
  it("welcomes the user after creating lomet.yaml", () => {
    expect(initCreatedLines(false)).toEqual([
      "Created lomet.yaml",
      "Tenu will watch your facts from here. Run `lomet check` any time.",
    ]);
  });

  it("says the file was replaced after --force", () => {
    expect(initCreatedLines(true)[0]).toBe("Replaced lomet.yaml");
  });

  it("uses the approved experimental line", () => {
    expect(experimentalLine()).toBe(
      "lomet check is experimental. Some lines it flags may still be correct.",
    );
  });

  it("explains a truncated search", () => {
    expect(truncatedLine()).toBe(
      "some instruction files were not checked (a file, depth or folder limit was reached)",
    );
  });
});

describe("help text", () => {
  it("returns the help for each command", () => {
    expect(helpText("lomet")).toBe(HELP_LOMET);
    expect(helpText("check")).toBe(HELP_CHECK);
    expect(helpText("init")).toBe(HELP_INIT);
    expect(helpText("install")).toBe(HELP_INSTALL);
    expect(helpText("uninstall")).toBe(HELP_UNINSTALL);
    expect(helpText("mcp")).toBe(HELP_MCP);
  });

  it("lists lomet mcp and says the AI tool starts it", () => {
    expect(HELP_LOMET).toContain("  mcp ");
    expect(HELP_MCP).toContain("AI tools start this command themselves.");
    expect(HELP_MCP).toContain("LOMET_HOME");
  });

  it("documents the install flags and lists the new commands", () => {
    for (const flag of ["--yes", "--no-markdown-view", "CLAUDE_CONFIG_DIR", "LOMET_HOME"]) {
      expect(HELP_INSTALL).toContain(flag);
    }
    expect(HELP_UNINSTALL).toContain("--yes");
    for (const target of ["claude-code", "codex", "antigravity"]) {
      expect(HELP_INSTALL).toContain(`  lomet install ${target}`);
      expect(HELP_UNINSTALL).toContain(`  lomet uninstall ${target}`);
    }
    expect(HELP_INSTALL).toContain("CODEX_HOME");
    expect(HELP_LOMET).toContain("  install ");
    expect(HELP_LOMET).toContain("  uninstall ");
  });

  it("says in the top-level help that pinned rules are sent at every session start, not only after compaction", () => {
    expect(HELP_LOMET).toContain(
      "  pin          Pin a card; pinned rules are sent at start and after compaction\n",
    );
    expect(CARD_HELP.pin).toContain(
      "Pinned rules are sent to Claude Code when a session starts, resumes or is\ncleared, and again after compaction.",
    );
  });

  it.each([
    "ask",
    "edit",
    "pin",
    "unpin",
    "approve",
    "delete",
    "undo",
    "project",
    "review",
  ] as const)("says in lomet %s --help that the keyboard check can be passed", (command) => {
    const help = helpText(command);
    expect(help).toMatch(/harder for an AI(?:\sto approve)?, not impossible\./u);
    expect(help.split("\n").filter((line) => line.length > 80)).toEqual([]);
  });

  it("returns the help for each card command and lists them in the top-level help", () => {
    for (const command of CARD_COMMAND_NAMES) {
      const help = CARD_HELP[command];
      expect(helpText(command)).toBe(help);
      expect(help).toContain(`  lomet ${command}`);
      expect(help).toContain("Exit codes:");
      expect(HELP_LOMET).toContain(`  ${command} `);
    }
    expect(CARD_HELP.delete).toContain("  lomet delete <id> --confirm\n");
    expect(CARD_HELP.delete).not.toContain("--confirm <code>");
    expect(CARD_HELP.delete).toContain("Run it yourself in a terminal.");
    expect(CARD_HELP.delete).toContain("--also <ref>");
    expect(CARD_HELP.delete).toContain(
      "  1  Lomet did not delete, or the delete is not finished yet",
    );
  });

  it("fits every card command's help in 80 columns", () => {
    const lines = Object.values(CARD_HELP).flatMap((help) => help.split("\n"));
    expect(lines.filter((line) => line.length > 80)).toEqual([]);
  });

  it("says in every user command's help that a secret project, or any from a pipe, needs its folder", () => {
    const helps = [...Object.values(CARD_HELP), helpText("now"), helpText("privacy")].filter(
      (help) => help.includes("LOMET_PROJECT  "),
    );
    const line =
      "  LOMET_PROJECT    The name of the project to use (only from inside its\n" +
      "                   folder for a secret project, or from a pipe)\n";
    expect({
      nowAndPrivacyAtLeast: helps.length >= 2,
      without: helps.filter((help) => !help.includes(line)),
    }).toEqual({ nowAndPrivacyAtLeast: true, without: [] });
  });

  it("says in the mcp help that only a secret project needs its folder", () => {
    expect(helpText("mcp")).toContain(
      "  LOMET_PROJECT    The name of the project to use (a secret one only from\n" +
        "                   inside its folder; not with --me-only)\n",
    );
  });

  it("names both codes in the delete help", () => {
    expect(CARD_HELP.delete).toContain("prints a delete code, which works for 10 minutes.");
    expect(CARD_HELP.delete).toContain(
      "  --confirm          Delete; asks for the delete code, then a new short code\n",
    );
  });

  describe("a delete that is not finished", () => {
    const head = [
      "lomet: the delete is not finished.",
      "The cards are gone and the AI cannot see them. Still left:",
    ];
    const checkpointFailure = {
      step: "checkpoint",
      cause: { kind: "checkpoint-busy", walFrames: 4, checkpointedFrames: 2 },
    } as const;

    it("says only to run doctor when only recording the finished steps failed", () => {
      expect(
        deleteNotFinishedLines(
          {
            kind: "not-finished",
            checkpointLeft: false,
            viewLeft: false,
            failures: [],
            edited: [],
          },
          "/home/me/.lomet/config.toml",
          [],
        ),
      ).toEqual([
        ...head,
        "  - Lomet could not record that the last steps are done",
        "Run `lomet doctor` to finish the delete.",
      ]);
    });

    it("advises closing other programs when only the checkpoint is left", () => {
      expect(
        deleteNotFinishedLines(
          {
            kind: "not-finished",
            checkpointLeft: true,
            viewLeft: false,
            failures: [checkpointFailure],
            edited: [],
          },
          "/home/me/.lomet/config.toml",
          [],
        ),
      ).toEqual([
        ...head,
        "  - the database log may hold the text; memory is in use",
        "To finish:",
        "  1. Close AI sessions and other programs that use Lomet",
        "  2. Run `lomet doctor`",
      ]);
    });

    it("names the config file in the data dir when the view is off, without session advice", () => {
      const lines = deleteNotFinishedLines(
        {
          kind: "not-finished",
          checkpointLeft: false,
          viewLeft: true,
          failures: [{ step: "view-off" }],
          edited: [],
        },
        "/data/lomet/config.toml",
        [],
      );
      expect(lines).toEqual([
        ...head,
        "  - old markdown pages may hold the text; the view is off",
        "To finish:",
        "  1. Set view.enabled = true in /data/lomet/config.toml",
        "  2. Run `lomet doctor`",
      ]);
      expect(lines.join("\n")).not.toContain("Close");
    });

    it("lists the view-off and checkpoint steps in order when both are left", () => {
      expect(
        deleteNotFinishedLines(
          {
            kind: "not-finished",
            checkpointLeft: true,
            viewLeft: true,
            failures: [{ step: "view-off" }, checkpointFailure],
            edited: [],
          },
          "/data/lomet/config.toml",
          [],
        ),
      ).toEqual([
        ...head,
        "  - old markdown pages may hold the text; the view is off",
        "  - the database log may hold the text; memory is in use",
        "To finish:",
        "  1. Set view.enabled = true in /data/lomet/config.toml",
        "  2. Close AI sessions and other programs that use Lomet",
        "  3. Run `lomet doctor`",
      ]);
    });

    it("says to check the view folder when the view could not be written", () => {
      expect(
        deleteNotFinishedLines(
          {
            kind: "not-finished",
            checkpointLeft: true,
            viewLeft: true,
            failures: [{ step: "view", cause: new Error("EACCES") }, checkpointFailure],
            edited: [],
          },
          "/data/lomet/config.toml",
          [],
        ),
      ).toEqual([
        ...head,
        "  - the markdown view could not be cleaned",
        "  - the database log may hold the text; memory is in use",
        "To finish:",
        "  1. Close AI sessions and other programs that use Lomet",
        "  2. Check that Lomet can write to the view folder",
        "  3. Run `lomet doctor`",
      ]);
    });

    const editedAt = (filePath: string, found: "text" | "unknown" = "text"): EditedFileCheck => ({
      file: {
        kind: "lines",
        path: filePath,
        keyId: "0".repeat(32),
        lineHmacs: ["0".repeat(64)],
        windowSets: [],
        shortForms: [],
      },
      found,
    });
    const editedFile = editedAt("export/lomet-wiki/mine/notes.md");

    it("asks the user to remove the text from a file they edited, not to check write access", () => {
      expect(
        deleteNotFinishedLines(
          {
            kind: "not-finished",
            checkpointLeft: false,
            viewLeft: true,
            failures: [{ step: "view-edited" }],
            edited: [editedFile],
          },
          "/data/lomet/config.toml",
          ["/data/lomet/export/lomet-wiki/mine/notes.md"],
        ),
      ).toEqual([
        ...head,
        "  - a markdown file you edited still has the text;",
        "    Lomet does not change your edits",
        "To finish:",
        "  1. Remove the text from /data/lomet/export/lomet-wiki/mine/notes.md yourself",
        "  2. Run `lomet doctor`",
      ]);
    });

    it("lists several edited files one per line under the step", () => {
      expect(
        deleteNotFinishedLines(
          {
            kind: "not-finished",
            checkpointLeft: true,
            viewLeft: true,
            failures: [{ step: "view-edited" }, checkpointFailure],
            edited: [editedFile, editedAt("export/lomet-wiki/index.md")],
          },
          "/data/lomet/config.toml",
          ["/data/lomet/export/lomet-wiki/mine/notes.md", "/data/lomet/export/lomet-wiki/index.md"],
        ),
      ).toEqual([
        ...head,
        "  - a markdown file you edited still has the text;",
        "    Lomet does not change your edits",
        "  - the database log may hold the text; memory is in use",
        "To finish:",
        "  1. Close AI sessions and other programs that use Lomet",
        "  2. Remove the text from these files yourself:",
        "     /data/lomet/export/lomet-wiki/mine/notes.md",
        "     /data/lomet/export/lomet-wiki/index.md",
        "  3. Run `lomet doctor`",
      ]);
    });

    it("names a page Lomet wrote as an old markdown page, not a file the user edited", () => {
      const page = "/data/lomet/export/lomet-wiki/topics/global.md";
      const finish = {
        kind: "not-finished",
        checkpointLeft: false,
        viewLeft: true,
        failures: [{ step: "view-edited" }],
        edited: [editedAt("export/lomet-wiki/topics/global.md")],
      } as const;
      expect(
        deleteNotFinishedLines(finish, "/data/lomet/config.toml", [], [], "text", [page]),
      ).toEqual([
        ...head,
        "  - an old markdown page still has the text",
        "To finish:",
        `  1. Remove the text from ${page} yourself`,
        "  2. Run `lomet doctor`",
      ]);
    });

    it("leaves a page Lomet wrote to the off view line while the view is off", () => {
      const finish = {
        kind: "not-finished",
        checkpointLeft: false,
        viewLeft: true,
        failures: [{ step: "view-off" }],
        edited: [editedAt("export/lomet-wiki/topics/global.md")],
      } as const;
      expect(
        deleteNotFinishedLines(finish, "/data/lomet/config.toml", [], [], "text", [
          "/data/lomet/export/lomet-wiki/topics/global.md",
        ]),
      ).toEqual([
        ...head,
        "  - old markdown pages may hold the text; the view is off",
        "To finish:",
        "  1. Set view.enabled = true in /data/lomet/config.toml",
        "  2. Run `lomet doctor`",
      ]);
    });

    it("gives both steps when a page could not be written and an edited file has the text", () => {
      expect(
        deleteNotFinishedLines(
          {
            kind: "not-finished",
            checkpointLeft: false,
            viewLeft: true,
            failures: [{ step: "view", cause: new Error("EACCES") }, { step: "view-edited" }],
            edited: [editedFile],
          },
          "/data/lomet/config.toml",
          ["/data/lomet/export/lomet-wiki/mine/notes.md"],
        ),
      ).toEqual([
        ...head,
        "  - the markdown view could not be cleaned",
        "  - a markdown file you edited still has the text;",
        "    Lomet does not change your edits",
        "To finish:",
        "  1. Check that Lomet can write to the view folder",
        "  2. Remove the text from /data/lomet/export/lomet-wiki/mine/notes.md yourself",
        "  3. Run `lomet doctor`",
      ]);
    });

    it("shows invisible and control characters in a path escaped, never stripped", () => {
      const lines = deleteNotFinishedLines(
        {
          kind: "not-finished",
          checkpointLeft: false,
          viewLeft: true,
          failures: [{ step: "view-edited" }],
          edited: [editedFile, editedAt("export/lomet-wiki/mine/b.md", "unknown")],
        },
        "/data/lomet/config.toml",
        ["/data/lomet/export/lomet-wiki/mine/no\u{200B}tes.md"],
        ["/data/lomet/export/lomet-wiki/mine/\u{202E}dm.b\u{001B}[31m"],
      );
      expect(lines).toContain(
        "  1. Remove the text from /data/lomet/export/lomet-wiki/mine/no\\u{200B}tes.md yourself",
      );
      expect(lines).toContain("     /data/lomet/export/lomet-wiki/mine/\\u{202E}dm.b\\u{001B}[31m");
      const shown = lines.join("\n");
      expect(["\u{200B}", "\u{202E}", "\u{001B}"].filter((char) => shown.includes(char))).toEqual(
        [],
      );
    });

    it("asks the user to open a file Lomet cannot check and says the delete stays open", () => {
      expect(
        deleteNotFinishedLines(
          {
            kind: "not-finished",
            checkpointLeft: false,
            viewLeft: true,
            failures: [{ step: "view-edited" }],
            edited: [editedAt("export/lomet-wiki/mine/pin.md", "unknown")],
          },
          "/data/lomet/config.toml",
          [],
          ["/data/lomet/export/lomet-wiki/mine/pin.md"],
        ),
      ).toEqual([
        ...head,
        "  - a file you edited may still have the text;",
        "    Lomet cannot check it",
        "To finish:",
        "  1. Check this file and remove the text if it is still there:",
        "     /data/lomet/export/lomet-wiki/mine/pin.md",
        "     Then run `lomet delete --finish --confirm-checked <path>`",
        "  2. Run `lomet doctor`",
      ]);
    });

    it("lists files Lomet cannot check one per line, after the files that still have the text", () => {
      expect(
        deleteNotFinishedLines(
          {
            kind: "not-finished",
            checkpointLeft: false,
            viewLeft: true,
            failures: [{ step: "view-edited" }],
            edited: [
              editedFile,
              editedAt("export/lomet-wiki/mine/a.md", "unknown"),
              editedAt("export/lomet-wiki/mine/b.md", "unknown"),
            ],
          },
          "/data/lomet/config.toml",
          ["/data/lomet/export/lomet-wiki/mine/notes.md"],
          ["/data/lomet/export/lomet-wiki/mine/a.md", "/data/lomet/export/lomet-wiki/mine/b.md"],
        ),
      ).toEqual([
        ...head,
        "  - a markdown file you edited still has the text;",
        "    Lomet does not change your edits",
        "  - a file you edited may still have the text;",
        "    Lomet cannot check it",
        "To finish:",
        "  1. Remove the text from /data/lomet/export/lomet-wiki/mine/notes.md yourself",
        "  2. Check these files and remove the text where it is still there:",
        "     /data/lomet/export/lomet-wiki/mine/a.md",
        "     /data/lomet/export/lomet-wiki/mine/b.md",
        "     Then run `lomet delete --finish --confirm-checked <path>` for each",
        "  3. Run `lomet doctor`",
      ]);
    });

    it("says another delete is not finished when one ran at the same time", () => {
      expect(
        deleteNotFinishedLines(
          {
            kind: "not-finished",
            checkpointLeft: false,
            viewLeft: false,
            failures: [{ step: "concurrent" }],
            edited: [],
          },
          "/data/lomet/config.toml",
          [],
          [],
        ),
      ).toEqual([
        ...head,
        "  - another delete ran at the same time and has not finished",
        "Run `lomet doctor` to finish the delete.",
      ]);
    });

    it("strips control characters from a path Lomet cannot check", () => {
      const lines = deleteNotFinishedLines(
        {
          kind: "not-finished",
          checkpointLeft: false,
          viewLeft: true,
          failures: [{ step: "view-edited" }],
          edited: [editedAt("mine/x.md", "unknown")],
        },
        "/d/config.toml",
        [],
        ["/d/mine/\u001b[31mx.md"],
      );
      expect(lines.join("\n")).not.toContain("\u001b");
    });

    it("strips control characters from an edited file's path", () => {
      const lines = deleteNotFinishedLines(
        {
          kind: "not-finished",
          checkpointLeft: false,
          viewLeft: true,
          failures: [{ step: "view-edited" }],
          edited: [editedFile],
        },
        "/d/config.toml",
        ["/d/mine/\u001b[31mnotes.md"],
      );
      expect(lines.join("\n")).not.toContain("\u001b");
    });

    it("never names Claude Code", () => {
      const lines = deleteNotFinishedLines(
        {
          kind: "not-finished",
          checkpointLeft: true,
          viewLeft: true,
          failures: [{ step: "view-off" }, checkpointFailure],
          edited: [],
        },
        "/d/config.toml",
        [],
      );
      expect(lines.join("\n")).not.toContain("Claude Code");
    });

    it("strips control characters from the config path", () => {
      const lines = deleteNotFinishedLines(
        {
          kind: "not-finished",
          checkpointLeft: false,
          viewLeft: true,
          failures: [{ step: "view-off" }],
          edited: [],
        },
        "/d\u001b[31m/config.toml",
        [],
      );
      expect(lines.join("\n")).not.toContain("\u001b");
    });
  });

  it("takes only y or yes, in any case, as a yes", () => {
    expect([" Y ", "yes", "YES", "y\r"].map(isYesAnswer)).toEqual([true, true, true, true]);
    expect(["", "n", "yep", undefined].map(isYesAnswer)).toEqual([false, false, false, false]);
  });

  it("documents every check flag", () => {
    for (const flag of [
      "--format",
      "--color",
      "--no-color",
      "--theme",
      "--verbose",
      "--config",
      "--today",
      "--quiet",
      "--strict",
      "--no-unicode",
      "schema/lomet-check.v1.schema.json",
    ]) {
      expect(HELP_CHECK).toContain(flag);
    }
  });
});

describe("toolErrorLines", () => {
  const cases: readonly (readonly [ToolError, readonly string[]])[] = [
    [
      { code: "unknown-command", name: "lint" },
      ["lomet: unknown command `lint`.", "See `lomet --help`."],
    ],
    [
      { code: "unknown-flag", command: "init", flag: "--fix" },
      ["lomet: unknown flag `--fix`.", "See `lomet init --help` for the flags you can use."],
    ],
    [
      { code: "invalid-value", command: "check", flag: "--color", value: "pink" },
      [
        "lomet: `--color` has an invalid value `pink`.",
        "See `lomet check --help` for the flags you can use.",
      ],
    ],
    [
      { code: "missing-value", command: "lomet", flag: "--config" },
      ["lomet: `--config` needs a value.", "See `lomet --help` for the flags you can use."],
    ],
    [
      { code: "unexpected-argument", command: "lomet", arg: "x" },
      ["lomet: unexpected argument `x`.", "See `lomet --help`."],
    ],
    [
      { code: "path-unreadable", path: "AGENTS.md" },
      [
        "lomet: could not read AGENTS.md.",
        "Check that you can read the file, and that it is not locked.",
      ],
    ],
    [
      { code: "path-too-large", path: "big.md" },
      [
        "lomet: could not read big.md (larger than 1 MiB).",
        "Pass a smaller file, or split this one.",
      ],
    ],
    [
      { code: "root-unreadable", path: "/repo" },
      [
        "lomet: could not read the repository at /repo.",
        "Check that you have permission to read this folder.",
      ],
    ],
    [
      { code: "config-write-failed", path: "lomet.yaml" },
      [
        "lomet: could not write lomet.yaml.",
        "Check that you have permission to write to the repository root.",
      ],
    ],
    [
      { code: "internal" },
      [
        "lomet: internal error.",
        "If it keeps happening, run `lomet doctor`.",
        "For an internal error, LOMET_DEBUG=1 shows details.",
        "To report a bug: https://github.com/getlomet/lomet/issues",
      ],
    ],
  ];
  for (const [error, expected] of cases) {
    it(`renders ${error.code}`, () => {
      expect(toolErrorLines(error)).toEqual(expected);
    });
  }

  it("strips control characters from values the user typed", () => {
    expect(toolErrorLines({ code: "path-missing", path: "a\u001b]0;x\u0007b" })[0]).toBe(
      "lomet: could not find ab.",
    );
  });

  const problems: readonly (readonly [string, ConfigProblem, string])[] = [
    ["", { code: "syntax", line: 3, column: 7 }, "has a syntax error at line 3, column 7"],
    ["", { code: "alias-not-allowed" }, "uses a YAML alias, which Lomet does not allow"],
    ["", { code: "multiple-documents" }, "has more than one YAML document"],
    ["", { code: "unsupported-tag" }, "uses a YAML tag, which Lomet does not allow"],
    ["", { code: "too-large", maxBytes: 65536 }, "is larger than 64 KiB"],
    ["", { code: "missing" }, "does not exist"],
    ["", { code: "not-a-file" }, "is not a file"],
    ["", { code: "outside-root" }, "is outside the repository"],
    ["", { code: "unreadable" }, "could not be read"],
    ["checks.lint", { code: "unknown-key" }, "has an unknown key `checks.lint`"],
    ["version", { code: "required" }, "needs the key `version`"],
    ["include", { code: "wrong-type", expected: "list" }, "`include` must be a list"],
    [
      "checks.path",
      { code: "wrong-type", expected: "boolean" },
      "`checks.path` must be true or false",
    ],
    [
      "expiry.warn_days",
      { code: "out-of-range", min: 0, max: 365 },
      "`expiry.warn_days` must be between 0 and 365",
    ],
    ["version", { code: "unsupported-version", supported: 1 }, "`version` must be 1"],
    ["ignore[0]", { code: "invalid-path", reason: "dot-dot" }, "`ignore[0]` must not contain .."],
    ["include[1]", { code: "duplicate-entry" }, "`include[1]` repeats an earlier entry"],
  ];
  for (const [key, problem, text] of problems) {
    it(`explains the config problem ${problem.code} (${key || "file"})`, () => {
      expect(
        toolErrorLines({ code: "config", path: "lomet.yaml", errors: [{ key, problem }] }),
      ).toEqual([
        `lomet: lomet.yaml ${text}.`,
        "Fix lomet.yaml, or run `lomet init --force` to start again from the defaults.",
      ]);
    });
  }
});

describe("install tool errors", () => {
  const cases: readonly (readonly [ToolError, readonly string[]])[] = [
    [
      { code: "missing-target", command: "install" },
      [
        "lomet: `lomet install` needs a target: claude-code, codex or antigravity.",
        "Run `lomet install --help` to see what each one does.",
      ],
    ],
    [
      { code: "unknown-target", command: "uninstall", target: "cursor" },
      [
        "lomet: unknown target `cursor`. Use claude-code, codex or antigravity.",
        "Run `lomet uninstall --help` to see what each one does.",
      ],
    ],
    [
      { code: "print-only-flag", command: "install", target: "codex", flag: "--yes" },
      [
        "lomet: --yes is for claude-code only.",
        "Run `lomet install codex` and paste the entry it prints.",
      ],
    ],
    [
      { code: "print-only-flag", command: "uninstall", target: "antigravity", flag: "--yes" },
      [
        "lomet: `lomet uninstall antigravity` changes nothing, so it takes no --yes.",
        "Run `lomet uninstall antigravity`.",
      ],
    ],
    [
      { code: "no-home-dir" },
      [
        "lomet: could not find your home folder.",
        "Set HOME (USERPROFILE on Windows), or set LOMET_HOME and CLAUDE_CONFIG_DIR.",
      ],
    ],
    [
      { code: "no-home-dir", target: "claude-code" },
      [
        "lomet: could not find your home folder.",
        "Set HOME (USERPROFILE on Windows), or set LOMET_HOME and CLAUDE_CONFIG_DIR.",
      ],
    ],
    [
      { code: "no-home-dir", target: "codex" },
      [
        "lomet: could not find your home folder.",
        "Set HOME (USERPROFILE on Windows), or set CODEX_HOME.",
      ],
    ],
    [
      { code: "no-home-dir", target: "antigravity" },
      ["lomet: could not find your home folder.", "Set HOME (USERPROFILE on Windows)."],
    ],
    [
      { code: "relative-env-path", variable: "LOMET_HOME", value: "data" },
      [
        "lomet: LOMET_HOME must be a full path, not `data`.",
        "Set LOMET_HOME to a full path, or unset it.",
      ],
    ],
    [
      { code: "unquotable-path", path: '/a"b' },
      [
        'lomet: cannot write the path /a"b into a command safely.',
        "Use a folder path with no quotes, %, $, backticks or control characters.",
      ],
    ],
    [
      { code: "host-settings-invalid", path: "/s.json", problem: { kind: "not-json" } },
      [
        "lomet: /s.json is not valid JSON. Nothing was changed.",
        "Fix the file, then run the command again.",
      ],
    ],
    [
      { code: "host-settings-invalid", path: "/s.json", problem: { kind: "not-object" } },
      [
        "lomet: /s.json does not hold a JSON object. Nothing was changed.",
        "Fix the file, then run the command again.",
      ],
    ],
    [
      { code: "host-settings-invalid", path: "/s.json", problem: { kind: "hooks-not-object" } },
      [
        "lomet: /s.json has a `hooks` value that is not an object. Nothing was changed.",
        "Fix the file, then run the command again.",
      ],
    ],
    [
      {
        code: "host-settings-invalid",
        path: "/s.json",
        problem: { kind: "event-not-list", event: "SessionStart" },
      },
      [
        "lomet: /s.json has a `hooks.SessionStart` value that is not a list. Nothing was changed.",
        "Fix the file, then run the command again.",
      ],
    ],
    [
      { code: "file-read-failed", path: "/s.json", reason: "unreadable" },
      [
        "lomet: could not read /s.json. Nothing was changed.",
        "Check that the path is a readable text file.",
      ],
    ],
    [
      { code: "file-read-failed", path: "/s.json", reason: "not-a-file" },
      [
        "lomet: /s.json is not a file. Nothing was changed.",
        "Check that the path is a readable text file.",
      ],
    ],
    [
      { code: "file-read-failed", path: "/s.json", reason: "too-large" },
      [
        "lomet: could not read /s.json (larger than 1 MiB). Nothing was changed.",
        "Check that the path is a readable text file.",
      ],
    ],
    [
      { code: "file-read-failed", path: "/s.json", reason: "not-utf8" },
      [
        "lomet: could not read /s.json (not UTF-8 text). Nothing was changed.",
        "Check that the path is a readable text file.",
      ],
    ],
    [
      { code: "file-write-failed", path: "/c.toml", reason: "failed" },
      [
        "lomet: could not write /c.toml.",
        "Check that you have permission to write to that folder.",
      ],
    ],
    [
      { code: "file-write-failed", path: "/c.toml", reason: "not-durable" },
      [
        "lomet: wrote /c.toml, but the system did not confirm it is saved to disk.",
        "Check the file, then run the command again.",
      ],
    ],
    [
      { code: "backup-failed", path: "/s.json" },
      [
        "lomet: could not back up /s.json, so it was not changed.",
        "Check that you have permission to write to that folder.",
      ],
    ],
  ];
  for (const [error, expected] of cases) {
    it(`renders ${error.code} ${JSON.stringify(error).slice(0, 60)}`, () => {
      expect(toolErrorLines(error)).toEqual(expected);
    });
  }

  const tomlCases: readonly (readonly [TomlProblem, string])[] = [
    [
      { code: "unsupported", feature: "array-of-tables" },
      "uses [[tables]], which Lomet does not read",
    ],
    [
      { code: "unsupported", feature: "multiline-string" },
      'uses multi-line strings ("""), which Lomet does not read',
    ],
    [
      { code: "unsupported", feature: "literal-string" },
      "uses single-quoted strings, which Lomet does not read",
    ],
    [{ code: "unsupported", feature: "quoted-key" }, "uses quoted keys, which Lomet does not read"],
    [
      { code: "unsupported", feature: "inline-table" },
      "uses inline tables ({ }), which Lomet does not read",
    ],
    [{ code: "unsupported", feature: "float" }, "uses decimal numbers, which Lomet does not read"],
    [
      { code: "unsupported", feature: "special-float" },
      "uses inf and nan, which Lomet does not read",
    ],
    [
      { code: "unsupported", feature: "date-time" },
      "uses dates and times, which Lomet does not read",
    ],
    [
      { code: "unsupported", feature: "non-decimal-integer" },
      "uses hex, octal and binary numbers, which Lomet does not read",
    ],
    [
      { code: "unsupported", feature: "multiline-array" },
      "uses lists over more than one line, which Lomet does not read",
    ],
    [
      { code: "unsupported", feature: "nested-array" },
      "uses lists inside lists, which Lomet does not read",
    ],
    [{ code: "expected", what: "key" }, "needs a key here"],
    [{ code: "expected", what: "equals" }, "needs = here"],
    [{ code: "expected", what: "value" }, "needs a value here"],
    [{ code: "expected", what: "end-of-line" }, "needs the end of the line here"],
    [{ code: "expected", what: "closing-bracket" }, "needs ] here"],
    [{ code: "expected", what: "closing-quote" }, 'needs a closing " here'],
    [{ code: "expected", what: "comma-or-bracket" }, "needs , or ] here"],
    [{ code: "invalid-escape" }, "has an escape Lomet does not know"],
    [{ code: "control-character" }, "has a control character"],
    [{ code: "invalid-integer" }, "has a number Lomet cannot read"],
    [{ code: "integer-out-of-range" }, "has a number that is too large"],
    [{ code: "key-too-deep", max: 8 }, "has a key with more than 8 parts"],
    [{ code: "duplicate-key", key: "view.path" }, "sets `view.path` twice"],
    [{ code: "duplicate-table", key: "view" }, "defines [view] twice"],
    [{ code: "key-conflict", key: "view" }, "uses `view` as both a value and a table"],
  ];
  for (const [problem, text] of tomlCases) {
    it(`explains the TOML problem ${JSON.stringify(problem)}`, () => {
      expect(
        toolErrorLines({
          code: "memory-config",
          path: "/d/config.toml",
          problems: [{ code: "toml", error: { line: 2, column: 5, problem } }],
        }),
      ).toEqual([
        `lomet: /d/config.toml line 2, column 5 ${text}.`,
        "Nothing was changed. Fix /d/config.toml, then run the command again.",
      ]);
    });
  }

  it("lists every memory config problem with its line", () => {
    expect(
      toolErrorLines({
        code: "memory-config",
        path: "/c.toml",
        problems: [
          { code: "unknown-key", key: "sync", line: 1 },
          { code: "wrong-type", key: "view.enabled", line: 2, expected: "boolean" },
          { code: "wrong-type", key: "view.path", line: 3, expected: "string" },
          { code: "wrong-type", key: "view.exclude_kinds", line: 4, expected: "kind-list" },
          { code: "invalid-path", key: "view.path", line: 5 },
        ],
      }),
    ).toEqual([
      "lomet: /c.toml line 1 has an unknown key `sync`.",
      "lomet: /c.toml line 2: `view.enabled` must be true or false.",
      'lomet: /c.toml line 3: `view.path` must be a string in "quotes".',
      "lomet: /c.toml line 4: `view.exclude_kinds` must be a list of fact, preference, event or rule.",
      "lomet: /c.toml line 5: `view.path` must be a folder inside the Lomet data folder, not one Lomet uses itself.",
      "Nothing was changed. Fix /c.toml, then run the command again.",
    ]);
  });
});

describe("installReportLines", () => {
  const base: InstallReport = {
    action: "install",
    write: false,
    disableMarkdownView: false,
    settings: { kind: "planned", path: "/h/.claude/settings.json", diff: ["--- a", "+++ a", "+x"] },
    config: undefined,
    mcpLine: "claude mcp add --scope user lomet -- /n /c mcp",
    dataDir: "/h/.lomet",
  };

  it("shows a dry run with the diff and the command that writes it", () => {
    expect(installReportLines(base)).toEqual([
      "Lomet would add its Claude Code hooks to /h/.claude/settings.json:",
      "",
      "--- a",
      "+++ a",
      "+x",
      "",
      "Nothing was written.",
      "To write this change, run `lomet install claude-code --yes`.",
      "Lomet backs up settings.json first.",
      "",
      "To connect the memory tools, run this once:",
      "  claude mcp add --scope user lomet -- /n /c mcp",
    ]);
  });

  it("says these changes when the config would change too", () => {
    const lines = installReportLines({
      ...base,
      disableMarkdownView: true,
      config: { kind: "planned", path: "/h/.lomet/config.toml", diff: ["+enabled = false"] },
    });
    expect(lines).toContain("Lomet would turn off the markdown view in /h/.lomet/config.toml:");
    expect(lines).toContain(
      "To write them, run `lomet install claude-code --no-markdown-view --yes`.",
    );
  });

  it("reports what it wrote, the backup, and the next step", () => {
    expect(
      installReportLines({
        ...base,
        write: true,
        disableMarkdownView: true,
        settings: { kind: "written", path: "/s", diff: [], backupPath: "/s.bak" },
        config: { kind: "written", path: "/c", diff: [], backupPath: undefined },
      }),
    ).toEqual([
      "Backed up /s to /s.bak.",
      "Added the Lomet hooks to /s.",
      "",
      "Turned off the markdown view in /c.",
      "",
      "Start a new Claude Code session to load the hooks.",
      "",
      "To connect the memory tools, run this once:",
      "  claude mcp add --scope user lomet -- /n /c mcp",
    ]);
  });

  it("says when nothing needs to change", () => {
    expect(
      installReportLines({
        ...base,
        disableMarkdownView: true,
        settings: { kind: "unchanged", path: "/s" },
        config: { kind: "unchanged", path: "/c" },
      }).slice(0, 3),
    ).toEqual([
      "The Lomet hooks are already in /s.",
      "",
      "The markdown view is already off in /c.",
    ]);
  });

  it("tells the user after uninstall where their memory still is", () => {
    const uninstall: InstallReport = {
      ...base,
      action: "uninstall",
      mcpLine: "claude mcp remove --scope user lomet",
    };
    expect(installReportLines(uninstall)).toEqual([
      "Lomet would remove its Claude Code hooks from /h/.claude/settings.json:",
      "",
      "--- a",
      "+++ a",
      "+x",
      "",
      "Nothing was written.",
      "To write this change, run `lomet uninstall claude-code --yes`.",
      "Lomet backs up settings.json first.",
      "",
      "To disconnect the memory tools, run:",
      "  claude mcp remove --scope user lomet",
      "",
      "Your memory stays in /h/.lomet.",
      "Lomet does not delete it.",
    ]);
    expect(
      installReportLines({
        ...uninstall,
        write: true,
        dataDir: undefined,
        settings: { kind: "written", path: "/s", diff: [], backupPath: "/s.bak" },
      }),
    ).toEqual([
      "Backed up /s to /s.bak.",
      "Removed the Lomet hooks from /s.",
      "",
      "To disconnect the memory tools, run:",
      "  claude mcp remove --scope user lomet",
    ]);
    expect(
      installReportLines({ ...uninstall, settings: { kind: "unchanged", path: "/s" } })[0],
    ).toBe("There are no Lomet hooks in /s.");
  });

  it("strips control characters from diff lines", () => {
    const lines = installReportLines({
      ...base,
      settings: { kind: "planned", path: "/s", diff: ["+\u001b[31mred\u001b[0m\tx"] },
    });
    expect(lines[2]).toBe("+red x");
  });
});

const STORE_OPEN_REASONS: readonly StoreOpenReason[] = [
  "sqlite-unavailable",
  "fts5-unavailable",
  "data-dir-failed",
  "open-failed",
  "wal-unavailable",
  "newer-schema",
  "migration-failed",
];

function boxItem(overrides: Partial<BoxItem> & Pick<BoxItem, "factId" | "question">): BoxItem {
  return {
    text: `text of ${overrides.factId}`,
    origin: "ai_inferred",
    sourceRef: null,
    replaces: null,
    createdAt: "2026-11-26T03:00:00.000Z",
    ...overrides,
  };
}

/** One item of every question kind and origin, for the copy rules. */
const FULL_BOX: AskBox = {
  today: "2026-11-26",
  cap: 3,
  askedToday: 3,
  questions: [
    boxItem({ factId: "u", question: "unclear", origin: "web", sourceRef: "https://x.test" }),
    boxItem({ factId: "c", question: "correction", replaces: { factId: "o", text: "old" } }),
    boxItem({ factId: "d", question: "correction", origin: "user_stated" }),
  ],
  waiting: [
    boxItem({ factId: "r", question: "rule", origin: "user_typed" }),
    boxItem({ factId: "f", question: "pending", origin: "file" }),
    boxItem({ factId: "a", question: "pending", origin: "agent" }),
  ],
  edits: [
    boxItem({
      factId: "m",
      question: "markdown-edit",
      origin: "markdown_edit",
      sourceRef: "markdown-view:rules.md",
    }),
    boxItem({ factId: "n", question: "markdown-edit", origin: "markdown_edit" }),
    boxItem({
      factId: "g",
      question: "markdown-change",
      origin: "markdown_edit",
      sourceRef: "markdown-view:topics/global.md",
      replaces: { factId: "t", text: "We deploy on Fridays" },
    }),
    boxItem({ factId: "h", question: "markdown-change", origin: "markdown_edit" }),
  ],
};

function storeFailure(errcode: number): ToolError {
  return {
    code: "store-failed",
    cause: { kind: "sqlite-error", errcode, errstr: "e", message: "m" },
  };
}

describe("askBoxLines", () => {
  it("describes each kind of question and where the card came from", () => {
    const lines = askBoxLines(FULL_BOX, { all: true });

    expect(lines).toEqual([
      "Asked 3 of 3 today",
      "Not sent to the AI until you say yes.",
      "",
      "1. text of u",
      "   Two sources do not match. Lomet does not use it until you answer.",
      "   From the web: https://x.test.",
      "   Yes: lomet ask yes u",
      "   No:  lomet ask no u",
      "",
      "2. text of c",
      "   A change to a card you have. It would replace: old",
      "   The AI inferred it.",
      "   Yes: lomet ask yes c",
      "   No:  lomet ask no c",
      "",
      "3. text of d",
      "   A change to a card that has changed or gone since.",
      "   The AI says you said it. Lomet could not check this.",
      "   Yes: lomet ask yes d",
      "   No:  lomet ask no d",
      "",
      "To skip a question, do nothing. Lomet does not ask about a card twice.",
      "",
      "Markdown view changes: 4 changes wait for your answer.",
      "They do not count toward the 3.",
      "",
      "1. text of m",
      "   A change in the markdown view, rules.md. Lomet cannot tell who made it.",
      "   Yes: lomet ask yes m",
      "   No:  lomet ask no m",
      "",
      "2. text of n",
      "   A change in the markdown view. Lomet cannot tell who made it.",
      "   Yes: lomet ask yes n",
      "   No:  lomet ask no n",
      "",
      "3. text of g",
      "   It changes a card you have: We deploy on Fridays",
      "   A change in the markdown view, topics/global.md. Lomet cannot tell who made it.",
      "   Yes: lomet ask yes g",
      "   No:  lomet ask no g",
      "",
      "4. text of h",
      "   It changes a card that has changed or gone since.",
      "   A change in the markdown view. Lomet cannot tell who made it.",
      "   Yes: lomet ask yes h",
      "   No:  lomet ask no h",
      "",
      "3 more waiting. No repeat reminders.",
      "That is 3 for today. The rest stay in the box.",
      "",
      "1. text of r",
      "   A new rule. Every rule waits for your yes once.",
      "   You typed it.",
      "   Yes: lomet ask yes r",
      "   No:  lomet ask no r",
      "",
      "2. text of f",
      "   From a file.",
      "   Yes: lomet ask yes f",
      "   No:  lomet ask no f",
      "",
      "3. text of a",
      "   From another agent.",
      "   Yes: lomet ask yes a",
      "   No:  lomet ask no a",
    ]);
  });

  it("never says a markdown view change was the user's, since any program can write the files", () => {
    const lines = askBoxLines(FULL_BOX, { all: true });
    expect(lines.filter((line) => /\byour (markdown )?edit/iu.test(line))).toEqual([]);
    const origins = lines.filter((line) => line.includes("in the markdown view"));
    expect(origins).toHaveLength(4);
    for (const line of origins) expect(line).toMatch(/\. Lomet cannot tell who made it\.$/u);
  });

  it("never names Tenu: the voice rules keep Tenu out of memory commands", () => {
    expect(askBoxLines(FULL_BOX, { all: true }).filter((line) => line.includes("Tenu"))).toEqual(
      [],
    );
  });

  it("says once, under the header, that nothing is sent to the AI before a yes", () => {
    const lines = askBoxLines(FULL_BOX, { all: true });

    expect(lines.slice(0, 2)).toEqual([
      "Asked 3 of 3 today",
      "Not sent to the AI until you say yes.",
    ]);
    expect(lines.filter((line) => line.includes("sent to the AI"))).toHaveLength(1);
  });

  it("leaves out the not-sent line when the box is empty", () => {
    expect(
      askBoxLines(
        { ...FULL_BOX, askedToday: 0, questions: [], waiting: [], edits: [] },
        {
          all: false,
        },
      ),
    ).toEqual(["Asked 0 of 3 today", "", "Nothing to ask today."]);
  });

  it("keeps the not-sent line when only waiting cards are left", () => {
    expect(
      askBoxLines({ ...FULL_BOX, questions: [], edits: [] }, { all: false }).slice(0, 2),
    ).toEqual(["Asked 3 of 3 today", "Not sent to the AI until you say yes."]);
  });

  it("says N waiting, not N more, when no question is shown", () => {
    expect(askBoxLines({ ...FULL_BOX, questions: [], edits: [] }, { all: false })).toEqual([
      "Asked 3 of 3 today",
      "Not sent to the AI until you say yes.",
      "",
      "Nothing to ask today.",
      "",
      "3 waiting. No repeat reminders.",
      "That is 3 for today. The rest stay in the box.",
      "See them any time with `lomet ask --all`.",
    ]);
  });

  it("says N more waiting when questions are shown above", () => {
    expect(askBoxLines({ ...FULL_BOX, edits: [] }, { all: false })).toContain(
      "3 more waiting. No repeat reminders.",
    );
  });

  it("uses the singular for one edit", () => {
    const lines = askBoxLines(
      { ...FULL_BOX, edits: FULL_BOX.edits.slice(0, 1), waiting: [] },
      { all: false },
    );

    expect(lines).toContain("Markdown view changes: 1 change waits for your answer.");
  });

  it("strips control characters from card text, sources and ids", () => {
    const lines = askBoxLines(
      {
        ...FULL_BOX,
        questions: [
          boxItem({
            factId: "i\u001b[2Jd",
            question: "correction",
            text: "new\u0007 text",
            origin: "web",
            sourceRef: "https://x.test/\u001b]0;title\u0007",
            replaces: { factId: "o", text: "old\u001b[31m text" },
          }),
        ],
        waiting: [],
        edits: [],
      },
      { all: false },
    );

    expect(lines.slice(3, 8)).toEqual([
      "1. new text",
      "   A change to a card you have. It would replace: old text",
      "   From the web: https://x.test/.",
      "   Yes: lomet ask yes id",
      "   No:  lomet ask no id",
    ]);
  });

  it("strips bidi overrides and tag characters from card text, sources and replaced text", () => {
    const tagged = String.fromCodePoint(0xe0069, 0xe0067, 0xe006e);
    const lines = askBoxLines(
      {
        ...FULL_BOX,
        questions: [
          boxItem({
            factId: "b",
            question: "correction",
            text: `use pnpm\u202E${tagged}`,
            origin: "web",
            sourceRef: `https://x.test/\u202Etxt.exe${tagged}`,
            replaces: { factId: "o", text: `old\u202E${tagged} text` },
          }),
        ],
        waiting: [],
        edits: [
          boxItem({
            factId: "g",
            question: "markdown-change",
            text: `new\u200B${tagged} edit`,
            origin: "markdown_edit",
            sourceRef: `markdown-view:topics/\u202E${tagged}global.md`,
            replaces: { factId: "t", text: `We deploy\u202E on Fridays${tagged}` },
          }),
        ],
      },
      { all: false },
    );

    expect(lines).toEqual([
      "Asked 3 of 3 today",
      "Not sent to the AI until you say yes.",
      "",
      "1. use pnpm",
      "   A change to a card you have. It would replace: old text",
      "   From the web: https://x.test/txt.exe.",
      "   Yes: lomet ask yes b",
      "   No:  lomet ask no b",
      "",
      "To skip a question, do nothing. Lomet does not ask about a card twice.",
      "",
      "Markdown view changes: 1 change waits for your answer.",
      "They do not count toward the 3.",
      "",
      "1. new edit",
      "   It changes a card you have: We deploy on Fridays",
      "   A change in the markdown view, topics/global.md. Lomet cannot tell who made it.",
      "   Yes: lomet ask yes g",
      "   No:  lomet ask no g",
    ]);
  });
});

describe("askAnsweredLines", () => {
  it.each([
    [
      { factId: "f", answer: "yes", opId: "op1", replacedId: null },
      ["Approved. The AI can use it now."],
    ],
    [
      { factId: "f", answer: "yes", opId: "op2", replacedId: "orig" },
      ["Approved. It replaces orig. The AI can use it now."],
    ],
    [
      { factId: "f", answer: "no", opId: "op3", replacedId: null },
      ["Turned down. It stays hidden from the AI."],
    ],
  ] as const)("prints %j", (answered, lines) => {
    expect(askAnsweredLines(answered)).toEqual(lines);
  });
});

describe("a Node whose SQLite has no full-text search", () => {
  it("tells a card command's user to update Node", () => {
    expect(toolErrorLines({ code: "fts5-unavailable" })).toEqual([
      "lomet: this Node's SQLite has no full-text search, which Lomet memory needs.",
      "Update to Node.js 22.16 or newer.",
    ]);
  });
});

describe("ask tool errors", () => {
  it.each([
    ["sqlite-unavailable", "This Node has no node:sqlite. Use Node.js 22.16 or newer."],
    [
      "fts5-unavailable",
      "This Node's SQLite has no full-text search. Update to Node.js 22.16 or newer.",
    ],
    ["data-dir-failed", "Check that you can read and write this folder, or set LOMET_HOME."],
    ["wal-unavailable", "The file system has no write-ahead log. Set LOMET_HOME to a local disk."],
    [
      "migration-failed",
      "Could not update the memory to this version. Try again or run `lomet doctor`.",
    ],
  ] as const)("tells the user what to do when the store fails with %s", (reason, action) => {
    expect(toolErrorLines({ code: "store-open-failed", path: "/h/.lomet", reason })).toEqual([
      "lomet: could not open your memory in /h/.lomet.",
      action,
    ]);
  });

  it.each([
    ["busy", 5],
    ["locked", 6],
    ["busy with an extended code", 5 + 256],
  ])("says the store is busy when SQLite reports %s", (_, errcode) => {
    expect(toolErrorLines(storeFailure(errcode))).toEqual([
      "lomet: could not read or write your memory.",
      "Another Lomet process is busy with it. Try again in a moment.",
    ]);
  });

  it("does not blame another process for any other store failure", () => {
    expect(toolErrorLines(storeFailure(19))[1]).toBe(`Try again. ${REPORT_HINT}`);
    const failure = { kind: "sqlite-error", errcode: 5, errstr: "e", message: "m" } as const;
    expect(
      toolErrorLines({
        code: "store-failed",
        cause: { kind: "rollback-failed", cause: failure, rollback: failure },
      })[1],
    ).toBe("Another Lomet process is busy with it. Try again in a moment.");
  });

  it("explains why a markdown change was not applied when its card changed", () => {
    expect(toolErrorLines({ code: "change-stale", id: "g1", reason: "edited" })).toEqual([
      "lomet: the card this edit would replace has changed (it was edited).",
      "Run `lomet ask no g1`, then edit the card again.",
    ]);
  });

  it("says nothing was changed when the card was edited after it was read", () => {
    expect(toolErrorLines({ code: "card-changed", id: "p1" })).toEqual([
      "lomet: card `p1` was edited after Lomet read it. Nothing was changed.",
      "Run `lomet ask --all` to see it as it is now, then answer again.",
    ]);
  });

  it.each([
    ["deleted", "it was deleted"],
    ["not-current", "it is no longer current"],
  ] as const)("names the stale reason %s", (reason, words) => {
    expect(toolErrorLines({ code: "correction-stale", id: "c1", reason })).toEqual([
      `lomet: the card this change would replace has changed (${words}).`,
      "Run `lomet ask no c1`, then correct the card again.",
    ]);
  });

  it("documents the ask command in help", () => {
    expect(helpText("ask")).toBe(HELP_ASK);
    expect(HELP_LOMET).toContain("  ask ");
    for (const word of ["--all", "lomet ask yes <id>", "lomet ask no <id>", "TZ", "LOMET_HOME"]) {
      expect(HELP_ASK).toContain(word);
    }
  });

  it("lists the exit codes of the ask command", () => {
    expect(HELP_ASK.slice(HELP_ASK.indexOf("Exit codes:"))).toBe(
      [
        "Exit codes:",
        "  0  Shown or answered; also help or version",
        "  1  The answer was not taken: no one is at the keyboard, the code was",
        "     wrong, no such card in the box, the card was edited since, or the",
        "     card a change would replace has changed since",
        "  2  The tool could not run (bad arguments, an unknown time zone, or the",
        "     memory could not be opened, read or written)",
        "",
      ].join("\n"),
    );
  });
});

const CLIENT_CONFIGS: readonly ClientConfig[] = [
  { target: "codex", configPath: "/c", block: ["b"], addLine: "a", removeLine: "r" },
  { target: "antigravity", configPath: "/c", block: ["b"], addLine: undefined, removeLine: "r" },
];

describe("copy rules (docs/voice.md)", () => {
  const errors: ToolError[] = [
    { code: "unknown-command", name: "x" },
    { code: "path-outside-root", path: "x" },
    { code: "config-exists" },
    { code: "internal" },
    { code: "missing-target", command: "install" },
    { code: "unknown-target", command: "install", target: "x" },
    { code: "no-home-dir" },
    { code: "no-home-dir", target: "claude-code" },
    { code: "no-home-dir", target: "codex" },
    { code: "no-home-dir", target: "antigravity" },
    { code: "relative-env-path", variable: "LOMET_HOME", value: "x" },
    { code: "unquotable-path", path: "x" },
    { code: "host-settings-invalid", path: "x", problem: { kind: "not-json" } },
    { code: "memory-config", path: "x", problems: [{ code: "unknown-key", key: "k", line: 1 }] },
    { code: "file-read-failed", path: "x", reason: "unreadable" },
    { code: "file-write-failed", path: "x", reason: "not-durable" },
    { code: "backup-failed", path: "x" },
    { code: "missing-card-id", command: "ask" },
    ...STORE_OPEN_REASONS.map((reason): ToolError => ({
      code: "store-open-failed",
      path: "x",
      reason,
    })),
    storeFailure(5),
    storeFailure(19),
    { code: "invalid-time-zone", timeZone: "x" },
    { code: "not-in-box", id: "x" },
    { code: "card-changed", id: "x" },
    ...(["deleted", "not-current", "edited"] as const).flatMap((reason): ToolError[] => [
      { code: "correction-stale", id: "x", reason },
      { code: "change-stale", id: "x", reason },
    ]),
    { code: "missing-argument", command: "show", argument: "card-id" },
    { code: "missing-argument", command: "remember", argument: "text" },
    { code: "missing-argument", command: "edit", argument: "change" },
    { code: "missing-argument", command: "delete", argument: "checked-path" },
    { code: "conflicting-flags", command: "delete", flags: ["--confirm", "--also"] },
    { code: "confirm-code-in-args" },
    { code: "sqlite-unavailable" },
    { code: "fts5-unavailable" },
    ...(
      ["data-dir", "open-failed", "wal-unavailable", "newer-schema", "busy", "failed"] as const
    ).map((problem): ToolError => ({ code: "store-unavailable", path: "/d", problem })),
    { code: "memory-open-failed", path: "x", reason: "newer-schema" },
    { code: "memory-open-failed", path: "x", reason: "wal-unavailable" },
    { code: "memory-open-failed", path: "x", reason: "failed" },
  ];
  const refusals: readonly CardRefusal[] = [
    { kind: "card-not-found", id: "A" },
    ...(["edit", "pause", "resume", "pin", "unpin", "approve", "reject"] as const).map(
      (change): CardRefusal => ({ kind: "wrong-status", change, id: "A", status: "paused" }),
    ),
    { kind: "empty-text" },
    { kind: "invalid-scope" },
    ...(["deleted", "not-current", "edited"] as const).map((reason): CardRefusal => ({
      kind: "correction-stale",
      id: "A",
      reason,
    })),
    { kind: "unknown-place", id: "A", ref: "x" },
    { kind: "no-code", id: "A" },
    { kind: "code-mismatch", id: "A" },
    { kind: "code-expired", id: "A" },
    { kind: "code-locked", id: "A", wrongTries: 5 },
    { kind: "plan-changed", id: "A" },
    { kind: "confirm-in-ai-session", id: "A" },
    { kind: "confirm-claudecode" },
    { kind: "confirm-without-terminal", id: "A", looksLikeAi: false },
    { kind: "confirm-without-terminal", id: "A", looksLikeAi: true },
    { kind: "code-not-typed", id: "A" },
    { kind: "op-not-found", opId: "O" },
    { kind: "nothing-to-undo" },
    { kind: "undo-of-undo", opId: "O" },
    { kind: "not-undoable", opId: "O", type: "delete" },
    { kind: "not-undoable", opId: "O", type: "attest" },
    { kind: "checked-in-ai-session" },
    { kind: "checked-without-terminal", looksLikeAi: false },
    { kind: "checked-without-terminal", looksLikeAi: true },
    { kind: "checked-not-waiting", path: "p" },
    { kind: "checked-still-has-text", path: "p" },
    { kind: "checked-now-clean", path: "p" },
    { kind: "checked-name-not-typed" },
    { kind: "checked-name-mismatch", name: "n" },
    { kind: "already-undone", opId: "O", undoneBy: "U" },
    { kind: "content-deleted", opId: "O" },
    { kind: "card-changed", opId: "O", factId: "A" },
    { kind: "undo-swap-first", opId: "O", swapOpId: "S" },
  ];
  const report: InstallReport = {
    action: "install",
    write: true,
    disableMarkdownView: true,
    settings: { kind: "written", path: "/s", diff: [], backupPath: "/b" },
    config: { kind: "written", path: "/c", diff: [], backupPath: undefined },
    mcpLine: "m",
    dataDir: "/d",
  };
  const all = [
    ...Object.values(UNCHECKED_REASON_TEXT),
    ...Object.values(MALFORMED_ANNOTATION_TEXT),
    HELP_LOMET,
    HELP_CHECK,
    HELP_INIT,
    HELP_INSTALL,
    HELP_UNINSTALL,
    HELP_ASK,
    HELP_MCP,
    mcpInstructions("/d"),
    ...Object.values(MCP_TOOL_DESCRIPTIONS),
    ...Object.values(MCP_ARGUMENT_DESCRIPTIONS),
    ...Object.values(MCP_RPC_ERROR_TEXT),
    ...Object.values(MCP_STDERR_TEXT),
    MCP_RESULT_TEXT.saved("A", true, "B", "me"),
    MCP_RESULT_TEXT.saved("A", false, null, "project"),
    MCP_RESULT_TEXT.savedPending("me"),
    MCP_RESULT_TEXT.savedPending("project"),
    MCP_RESULT_TEXT.correctionPending("A", "me"),
    MCP_RESULT_TEXT.correctionPending("A", "project"),
    MCP_RESULT_TEXT.paused("A"),
    MCP_RESULT_TEXT.noMatches,
    MCP_RESULT_TEXT.matchesHeading,
    MCP_RESULT_TEXT.omitted(2),
    MEMORY_CONFIG_VIEW_DISABLED_TEMPLATE,
    truncatedLine(),
    experimentalLine(),
    ...askBoxLines(FULL_BOX, { all: true }),
    ...askAnsweredLines({ factId: "f", answer: "yes", opId: "o", replacedId: "r" }),
    ...askAnsweredLines({ factId: "f", answer: "no", opId: "o", replacedId: null }),
    ...installReportLines(report),
    ...installReportLines({ ...report, action: "uninstall", write: false }),
    ...CLIENT_CONFIGS.flatMap((config) => [
      ...clientConfigLines(config),
      ...clientUninstallLines(config, "/d"),
    ]),
    ...errors.flatMap((error) => toolErrorLines(error)),
    ...Object.values(CARD_HELP),
    ...refusals.flatMap((refusal) => cardRefusalLines(refusal)),
    ...deleteNotFinishedLines(
      {
        kind: "not-finished",
        checkpointLeft: true,
        viewLeft: true,
        failures: [{ step: "view-off" }],
        edited: [],
      },
      "/d/config.toml",
      [],
    ),
    ...deleteNotFinishedLines(
      {
        kind: "not-finished",
        checkpointLeft: false,
        viewLeft: true,
        failures: [{ step: "view-edited" }],
        edited: [
          { file: { kind: "unverifiable", path: "v/c.md", reason: "legacy" }, found: "unknown" },
        ],
      },
      "/d/config.toml",
      ["/d/v/a.md", "/d/v/b.md"],
      ["/d/v/c.md", "/d/v/d.md"],
    ),
    ...deleteNotFinishedLines(
      {
        kind: "not-finished",
        checkpointLeft: false,
        viewLeft: false,
        failures: [{ step: "concurrent" }],
        edited: [],
      },
      "/d/config.toml",
      [],
      ["/d/v/c.md"],
    ),
    ...viewNotUpdatedLines({ failures: 1, storeErrors: 0 }),
    deleteCodePrompt("A"),
    HELP_MORNING,
    HELP_USAGE,
    HELP_VIEW,
    HELP_WHERE,
    HELP_CHANGES,
    HELP_DOCTOR,
    hookRulesHeader(),
    hookRulesLeftOutLine(2),
    hookRulesFailedContext(),
    hookRulesFailedMessage("fts5-unavailable", false),
    hookPromptFailedMessage("sqlite-unavailable", false),
  ];

  it("starts every card refusal with lomet: and ends with one action line", () => {
    for (const refusal of refusals) {
      const lines = cardRefusalLines(refusal);
      // A stale correction, and a confirm that looks like an AI ran it, each
      // take a middle line so the action stays within 80 columns.
      const three =
        refusal.kind === "correction-stale" ||
        (refusal.kind === "confirm-without-terminal" && refusal.looksLikeAi);
      expect(lines).toHaveLength(three ? 3 : 2);
      expect(lines[0]?.startsWith("lomet: ")).toBe(true);
      expect(lines.slice(1).filter((line) => line.startsWith("lomet: "))).toEqual([]);
    }
  });

  it("has no em or en dashes", () => {
    expect(all.filter((text) => /[–—]/.test(text))).toEqual([]);
  });

  it("never names Tenu outside the summary and init", () => {
    expect(all.filter((text) => text.includes("Tenu"))).toEqual([]);
  });

  it("links to the issue tracker only in the report line, and never to the website", () => {
    const linked = all
      .flatMap((text) => text.split("\n"))
      .filter((line) => /getlomet|lomet\.dev/u.test(line))
      .map((line) => line.trim());
    expect(linked.length).toBeGreaterThan(0);
    expect(
      linked.filter((line) => line !== "To report a bug: https://github.com/getlomet/lomet/issues"),
    ).toEqual([]);
  });

  it("has no emoji", () => {
    expect(all.filter((text) => /\p{Extended_Pictographic}/u.test(text))).toEqual([]);
  });

  it("starts every tool error with lomet: and ends with one action line", () => {
    for (const error of errors) {
      const lines = toolErrorLines(error);
      expect(lines[0]?.startsWith("lomet: ")).toBe(true);
      expect(lines.at(-1)?.startsWith("lomet: ")).toBe(false);
    }
  });
});

// The conditional copy in doctor, the one report hint and the lockout line.
describe("report hint", () => {
  const doctorWithGate: DoctorReport = {
    dataDir: "/d",
    findings: [{ level: "warn", subject: "purge-gate-cleared", at: "2026-11-26T03:00:00.000Z" }],
  };
  const places: readonly (readonly [string, readonly string[]])[] = [
    [
      "a store read or write that failed",
      toolErrorLines({
        code: "store-failed",
        cause: { kind: "sqlite-error", errcode: 19, errstr: "e", message: "m" },
      }),
    ],
    ["an internal error in lomet mcp", [MCP_STDERR_TEXT.internal]],
    ["a delete guard doctor had to close", doctorLines(doctorWithGate)],
    [
      "a memory that could not be read or written",
      toolErrorLines({ code: "store-unavailable", path: "/d", problem: "failed" }),
    ],
    ["an internal error", toolErrorLines({ code: "internal" })],
  ];

  it.each(places)("is the action for %s", (_, lines) => {
    // Doctor and `lomet mcp` give it one sentence a line, under the text.
    const text = lines.join("\n").replace(/\n */gu, " ");
    expect(text).toContain(REPORT_HINT);
  });

  it("fits 80 columns where it may take two lines", () => {
    const lines = [...MCP_STDERR_TEXT.internal.split("\n"), ...doctorLines(doctorWithGate)];
    expect(lines.filter((line) => line.length > 80)).toEqual([]);
  });

  it("names lomet doctor and no link", () => {
    expect(REPORT_HINT).toBe("If it keeps happening, run `lomet doctor`.");
  });

  it("names LOMET_DEBUG=1 on its own line in doctor, lomet mcp and a CLI internal error", () => {
    const debugLine = "For an internal error, LOMET_DEBUG=1 shows details.";
    expect(MCP_STDERR_TEXT.internal.split("\n")).toContain(debugLine);
    expect(doctorLines(doctorWithGate).map((line) => line.trim())).toContain(debugLine);
    expect(toolErrorLines({ code: "internal" })).toContain(debugLine);
  });

  it("gives the issues link on its own line in doctor, lomet mcp and a CLI internal error", () => {
    const reportLine = "To report a bug: https://github.com/getlomet/lomet/issues";
    expect(MCP_STDERR_TEXT.internal.split("\n")).toContain(reportLine);
    expect(doctorLines(doctorWithGate).map((line) => line.trim())).toContain(reportLine);
    expect(toolErrorLines({ code: "internal" })).toContain(reportLine);
  });

  it("fits a D6 action line in 80 columns", () => {
    const actions = [
      toolErrorLines({ code: "store-unavailable", path: "/d", problem: "failed" }),
      toolErrorLines({ code: "internal" }),
    ].map((lines) => lines.at(-1) ?? "");
    expect(actions.filter((line) => line.length > 80)).toEqual([]);
  });
});

describe("an approve refused in an editor's terminal", () => {
  const id = "01JD0000000000000000000000";

  it("points a lesson to lomet review in a terminal outside the editor", () => {
    expect(
      cardRefusalLines({
        kind: "approve-needs-keyboard",
        id,
        command: "approve",
        lesson: true,
        editorTerminal: true,
      }),
    ).toEqual([
      "Approving needs you at the keyboard. Nothing was approved.",
      "   CLAUDECODE=1 is set, so this looks like an AI tool.",
      "   If you are typing this yourself, use a terminal outside your editor.",
      "   To review lessons for Me, run lomet review there.",
    ]);
  });

  it("fits 80 columns with a full card id", () => {
    const lines = [
      ...toolErrorLines({ code: "approve-needs-keyboard", id, editorTerminal: true }),
      ...cardRefusalLines({
        kind: "approve-needs-keyboard",
        id,
        command: "approve",
        lesson: false,
        editorTerminal: true,
      }),
    ];
    expect(lines.filter((line) => line.length > 80)).toEqual([]);
  });
});

describe("the delete code lockout", () => {
  it("says how many wrong codes locked it and how to get a new one", () => {
    expect(cardRefusalLines({ kind: "code-locked", id: "A", wrongTries: 5 })).toEqual([
      "lomet: wrong delete code for card A, 5 times.",
      "Run `lomet delete A` to get a new code.",
    ]);
  });
});

describe("doctor copy", () => {
  const at = "2026-11-26T03:00:00.000Z";

  function report(...findings: readonly DoctorFinding[]): readonly string[] {
    return doctorLines({ dataDir: "/data/lomet", findings });
  }

  function failedHook(source: HookSource, pinnedRules: number): DoctorFinding {
    return {
      level: "fail",
      subject: "hook",
      pinnedRules,
      health: {
        source,
        ok: 2,
        failed: 1,
        last: { outcome: "error", at, errorCode: "store-busy" },
        lastFailure: { at, errorCode: "store-busy" },
      },
    };
  }

  function notFinished(overrides: Partial<Extract<PurgeCheck, { kind: "not-finished" }>>) {
    const purge: PurgeCheck = {
      kind: "not-finished",
      checkpointLeft: false,
      viewLeft: false,
      viewOff: false,
      configFailed: false,
      writeFailed: false,
      editedFiles: [],
      pageFiles: [],
      uncheckedFiles: [],
      concurrent: false,
      configPath: "/data/lomet/config.toml",
      ...overrides,
    };
    return report({ level: "fail", subject: "purge", purge }).slice(3, -2);
  }

  it.each([
    ["compact", "The AI went on after compaction without your pinned rules."],
    ["startup", "That session started without your pinned rules."],
    ["resume", "That session resumed without your pinned rules."],
    ["clear", "After clear, that session went on without your pinned rules."],
  ] as const)("says what a failed %s run meant for the session", (source, effect) => {
    const [, line = "", next] = report(failedHook(source, 2)).slice(3);
    expect(line).toBe("      failed (store-busy). 2 worked, 1 failed.");
    expect(next).toBe(`      ${effect}`);
  });

  it("leaves the pinned rules line out when there are no pinned rules now", () => {
    expect(report(failedHook("compact", 0)).slice(3, -2)).toEqual([
      "fail  Hook after compaction: the last run, 2026-11-26 03:00 UTC,",
      "      failed (store-busy). 2 worked, 1 failed.",
    ]);
  });

  it("names config.toml by its path in the data dir", () => {
    expect(
      report(
        {
          level: "ok",
          subject: "config",
          configPath: "/data/lomet/config.toml",
          viewPath: null,
        },
        {
          level: "ok",
          subject: "config",
          configPath: "/data/lomet/config.toml",
          viewPath: "/data/lomet/view",
        },
      ).slice(3, 6),
    ).toEqual([
      "ok    /data/lomet/config.toml: the markdown view is off.",
      "ok    /data/lomet/config.toml: the markdown view is on.",
      "      Markdown view: /data/lomet/view",
    ]);
  });

  it("says pinned rules go out at session start too when no hook has run", () => {
    expect(report({ level: "warn", subject: "hooks-never-ran" }).slice(3, 6)).toEqual([
      "warn  No Lomet hook has run yet, so no pinned rules were sent",
      "      at session start or after compaction.",
      "      To connect Claude Code, run `lomet install claude-code`.",
    ]);
  });

  it("notes that older copies of brain.db may still hold the text of a finished delete", () => {
    expect(
      report({ level: "ok", subject: "purge", purge: { kind: "finished" } }).slice(3, 6),
    ).toEqual([
      "ok    Finished an earlier delete.",
      "      Its text is gone from brain.db and the markdown view.",
      "      Copies of brain.db made before it may still hold the text.",
    ]);
  });

  it("says to turn the view on first when the view is off", () => {
    expect(notFinished({ viewLeft: true, viewOff: true })).toEqual([
      "fail  A delete is still not finished. Still left:",
      "        - old markdown pages may hold the text; the view is off",
      "      To finish:",
      "        1. Set view.enabled = true in /data/lomet/config.toml",
      "        2. Run `lomet doctor` again",
    ]);
  });

  it("advises closing other programs only when the checkpoint is left", () => {
    const checkpoint = notFinished({ checkpointLeft: true });
    expect(checkpoint).toEqual([
      "fail  A delete is still not finished. Still left:",
      "        - the database log may hold the text; memory is in use",
      "      To finish:",
      "        1. Close AI sessions and other programs that use Lomet",
      "        2. Run `lomet doctor` again",
    ]);
    const viewOnly = notFinished({ viewLeft: true, viewOff: true }).join("\n");
    expect(viewOnly).not.toContain("Close");
    expect(checkpoint.join("\n")).not.toContain("Claude Code");
  });

  it("points to the config line when config.toml could not be used", () => {
    expect(notFinished({ viewLeft: true, configFailed: true, checkpointLeft: true })).toEqual([
      "fail  A delete is still not finished. Still left:",
      "        - the markdown view could not be cleaned",
      "        - the database log may hold the text; memory is in use",
      "      To finish:",
      "        1. Fix /data/lomet/config.toml; see the config line above",
      "        2. Close AI sessions and other programs that use Lomet",
      "        3. Run `lomet doctor` again",
    ]);
  });

  it("says to check the view folder when the view could not be written", () => {
    expect(notFinished({ viewLeft: true, writeFailed: true })).toEqual([
      "fail  A delete is still not finished. Still left:",
      "        - the markdown view could not be cleaned",
      "      To finish:",
      "        1. Check that Lomet can write to the view folder",
      "        2. Run `lomet doctor` again",
    ]);
  });

  it("asks the user to remove the text from an edited file, with no write advice", () => {
    expect(
      notFinished({ viewLeft: true, editedFiles: ["/data/lomet/export/lomet-wiki/mine/a.md"] }),
    ).toEqual([
      "fail  A delete is still not finished. Still left:",
      "        - a markdown file you edited still has the text;",
      "          Lomet does not change your edits",
      "      To finish:",
      "        1. Remove the text from /data/lomet/export/lomet-wiki/mine/a.md yourself",
      "        2. Run `lomet doctor` again",
    ]);
  });

  it("asks the user to open a file Lomet cannot check, in lines of at most 80 columns", () => {
    const lines = notFinished({
      viewLeft: true,
      uncheckedFiles: ["/data/lomet/export/lomet-wiki/mine/a.md"],
    });
    expect(lines).toEqual([
      "fail  A delete is still not finished. Still left:",
      "        - a file you edited may still have the text;",
      "          Lomet cannot check it",
      "      To finish:",
      "        1. Check this file and remove the text if it is still there:",
      "           /data/lomet/export/lomet-wiki/mine/a.md",
      "           Then run `lomet delete --finish --confirm-checked <path>`",
      "        2. Run `lomet doctor` again",
    ]);
    expect(lines.every((line) => line.length <= 80)).toBe(true);
  });

  it("says another delete is not finished when one changed the record while doctor ran", () => {
    expect(notFinished({ concurrent: true })).toEqual([
      "fail  A delete is still not finished. Still left:",
      "        - another delete ran at the same time and has not finished",
      "      Run `lomet doctor` again to finish the delete.",
    ]);
  });

  it("lists several edited files under the step, lined up with its text", () => {
    expect(
      notFinished({
        viewLeft: true,
        editedFiles: ["/data/lomet/v/mine/a.md", "/data/lomet/v/index.md"],
      }),
    ).toEqual([
      "fail  A delete is still not finished. Still left:",
      "        - a markdown file you edited still has the text;",
      "          Lomet does not change your edits",
      "      To finish:",
      "        1. Remove the text from these files yourself:",
      "           /data/lomet/v/mine/a.md",
      "           /data/lomet/v/index.md",
      "        2. Run `lomet doctor` again",
    ]);
  });

  it("says only to run doctor again when no step is left but recording that failed", () => {
    expect(notFinished({})).toEqual([
      "fail  A delete is still not finished. Still left:",
      "        - Lomet could not record that the last steps are done",
      "      Run `lomet doctor` again to finish the delete.",
    ]);
  });

  it("speaks of set-aside rules, with the undo command or the resume command", () => {
    expect(
      report({
        level: "warn",
        subject: "ai-paused-rules",
        rules: [
          { factId: "R1", text: "Use pnpm", client: "cc", pausedAt: at, undoOpId: "OP1" },
          { factId: "R2", text: "No force push", client: "cc", pausedAt: at, undoOpId: null },
        ],
      }).slice(3, -2),
    ).toEqual([
      "warn  An AI tool set aside 2 pinned rules.",
      "      The AI does not get them until you put them back.",
      "      Card R1: Use pnpm",
      "      Set aside by cc 2026-11-26 03:00 UTC.",
      "      Undo: lomet undo OP1",
      "      Card R2: No force push",
      "      Set aside by cc 2026-11-26 03:00 UTC.",
      "      No undo for this one. Run `lomet resume R2`.",
    ]);
  });
});

// Lines measured with full 26-character ULIDs, as a user sees them.
describe("copy with full ULIDs", () => {
  const id = "01JD0000000000000000000000";
  const opId = "01JD1111111111111111111111";
  const over80 = (lines: readonly string[]): readonly string[] =>
    lines.filter((line) => line.length > 80);

  it("says holds when one recent prompt holds the text", () => {
    const place = {
      kind: "recent-prompts",
      ref: "prompts",
      count: 1,
      matching: 1,
      lastAgesOutAt: "2026-11-27T02:30:00.000Z",
    } as const;
    expect(deleteQuestionText(place)[1]).toBe(
      "There is 1, and 1 holds this text. All are gone by 2026-11-27 02:30 UTC.",
    );
  });

  it("says hold when more than one recent prompt holds the text", () => {
    const place = {
      kind: "recent-prompts",
      ref: "prompts",
      count: 3,
      matching: 2,
      lastAgesOutAt: "2026-11-27T02:30:00.000Z",
    } as const;
    expect(deleteQuestionText(place)[1]).toBe(
      "There are 3, and 2 hold this text. All are gone by 2026-11-27 02:30 UTC.",
    );
  });

  it("gives a stale correction its reason on a line between the first line and the action", () => {
    expect(cardRefusalLines({ kind: "correction-stale", id, reason: "edited" })).toEqual([
      `lomet: cannot approve card ${id}. Nothing was changed.`,
      "The card it corrects changed after this correction was made.",
      `Run \`lomet reject ${id}\`, or correct the current card.`,
    ]);
  });

  it("fits the shortened card refusals in 80 columns with full ids", () => {
    const refusals: readonly CardRefusal[] = [
      { kind: "correction-stale", id, reason: "not-current" },
      { kind: "unknown-place", id, ref: "ep:abc" },
      { kind: "code-locked", id, wrongTries: 5 },
      { kind: "plan-changed", id },
      { kind: "confirm-in-ai-session", id },
      { kind: "confirm-claudecode" },
      { kind: "confirm-without-terminal", id, looksLikeAi: false },
      { kind: "confirm-without-terminal", id, looksLikeAi: true },
      // code-mismatch / code-expired first lines with a ULID stay over 80,
      // since the ULID is an interpolated value.
      { kind: "code-not-typed", id },
      { kind: "card-changed", opId, factId: id },
      { kind: "empty-text" },
      { kind: "invalid-scope" },
    ];
    expect(over80(refusals.flatMap((refusal) => cardRefusalLines(refusal)))).toEqual([]);
  });

  it("fits the shortened tool error lines in 80 columns", () => {
    const errors: readonly ToolError[] = [
      { code: "confirm-code-in-args" },
      { code: "unknown-command", name: "lint" },
      { code: "no-home-dir" },
      { code: "no-home-dir", target: "claude-code" },
      { code: "no-home-dir", target: "codex" },
      { code: "no-home-dir", target: "antigravity" },
      { code: "unquotable-path", path: "/p" },
      { code: "path-missing", path: "p" },
      { code: "path-outside-root", path: "p" },
      { code: "path-unreadable", path: "p" },
      { code: "store-unavailable", path: "/d", problem: "data-dir" },
      { code: "store-unavailable", path: "/d", problem: "failed" },
      { code: "memory-open-failed", path: "/d", reason: "failed" },
      { code: "store-open-failed", path: "/d", reason: "wal-unavailable" },
      { code: "store-open-failed", path: "/d", reason: "migration-failed" },
      { code: "change-stale", id, reason: "not-current" },
      { code: "correction-stale", id, reason: "not-current" },
      { code: "internal" },
    ];
    expect(over80(errors.flatMap((error) => toolErrorLines(error)))).toEqual([]);
  });

  it("breaks the stopped server message one sentence a line", () => {
    expect(MCP_STDERR_TEXT.storeClosed.split("\n")).toEqual([
      "lomet mcp: a memory change failed and could not be undone.",
      "The server stopped.",
      "To keep using Lomet, reconnect it in your AI tool.",
      "In Claude Code, run /mcp, or start a new session.",
    ]);
  });
});
