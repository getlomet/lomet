// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Result } from "../../../src/core/types.js";
import { background, foreground, paint } from "../../../src/output/ansi.js";
import {
  annotation,
  escapeData,
  escapeProperty,
  inertBlock,
  inertJson,
  renderGithub,
} from "../../../src/output/github.js";
import { buildJsonDocument, renderJson } from "../../../src/output/json.js";
import { wrapText } from "../../../src/output/wrap.js";
import { resultLine } from "../../../src/messages.js";
import { parseCheckJson } from "../../e2e/helpers.js";
import { expiresAt, nodeWrongAt, passAt, report, uncheckedAt } from "./report-fixtures.js";
import { runnerCommands } from "./runner-commands.js";

const COLOR = { hex: "#E5707B", ansi256: 167, ansi16: 31 };
const EXPERIMENTAL = "lomet check is experimental. Some lines it flags may still be correct.";

/** Text lines as GitHub output prints them: inside stop-commands, ahead of any annotation. */
const githubText = (...lines: readonly string[]): string => {
  const text = `${lines.join("\n")}\n`;
  const token = createHash("sha256").update(text).digest("hex");
  return `::stop-commands::${token}\n${text}::${token}::\n`;
};

describe("ansi", () => {
  it("builds foreground sequences for each depth", () => {
    expect(foreground(COLOR, "truecolor")).toBe("\u001b[38;2;229;112;123m");
    expect(foreground(COLOR, 256)).toBe("\u001b[38;5;167m");
    expect(foreground(COLOR, 16)).toBe("\u001b[31m");
  });

  it("builds background sequences for each depth", () => {
    expect(background(COLOR, "truecolor")).toBe("\u001b[48;2;229;112;123m");
    expect(background(COLOR, 256)).toBe("\u001b[48;5;167m");
    expect(background(COLOR, 16)).toBe("\u001b[41m");
  });

  it("returns plain text when color is off", () => {
    expect(paint("x", { bold: true, color: COLOR }, { kind: "off" })).toBe("x");
    expect(paint("x", { bold: true, color: COLOR }, { kind: "bold" })).toBe("\u001b[1mx\u001b[0m");
    expect(paint("x", { color: COLOR, background: COLOR }, { kind: "bold" })).toBe("x");
    expect(paint("x", {}, { kind: "bold" })).toBe("x");
  });

  it("returns plain text for an empty style", () => {
    expect(paint("x", {}, { kind: "on", depth: 16 })).toBe("x");
  });

  it("wraps styled text in a reset", () => {
    expect(paint("x", { bold: true, color: COLOR }, { kind: "on", depth: 16 })).toBe(
      "\u001b[1m\u001b[31mx\u001b[0m",
    );
  });
});

describe("wrapText (D14)", () => {
  it("leaves short lines alone", () => {
    expect(wrapText("one two\nthree", 80)).toBe("one two\nthree");
  });

  it("wraps prose at spaces and keeps the indent", () => {
    expect(wrapText("  alpha beta gamma delta", 14)).toBe("  alpha beta\n  gamma delta");
  });

  it("continues a flag description at its column", () => {
    expect(wrapText("  --flag      one two three four five six", 40)).toBe(
      "  --flag      one two three four five\n              six",
    );
  });

  it("falls back to the line indent when the column is too far right", () => {
    expect(wrapText("  --a-very-long-flag   one two", 26)).toBe(
      "  --a-very-long-flag   one\n  two",
    );
  });

  it("keeps a word longer than the width whole", () => {
    expect(wrapText("tiny enormousword", 6)).toBe("tiny\nenormousword");
  });
});

describe("json", () => {
  const meta = { version: "0.1.0", today: "2026-11-20" };

  it("lists aliases as files with aliasOf, sorted by path", () => {
    const document = buildJsonDocument(
      report([passAt("AGENTS.md", 1)], { aliases: [{ path: "CLAUDE.md", aliasOf: "AGENTS.md" }] }),
      meta,
    );
    expect(document.files).toEqual([
      { path: "AGENTS.md" },
      { path: "CLAUDE.md", aliasOf: "AGENTS.md" },
    ]);
  });

  it("writes one result per line with message, reason, evidence and related", () => {
    const conflict: Result = {
      check: "conflict",
      status: "wrong",
      location: { file: "AGENTS.md", line: 3 },
      messageId: "conflict.differs",
      params: {
        subject: "go",
        claimed: "1.25",
        other: "1.26",
        otherFile: "CLAUDE.md",
        otherLine: 9,
      },
      evidence: { source: "CLAUDE.md" },
      related: [{ file: "CLAUDE.md", line: 9 }],
    };
    const document = buildJsonDocument(report([conflict, uncheckedAt("AGENTS.md", 5)]), meta);
    expect(document.results).toEqual([
      {
        check: "conflict",
        status: "wrong",
        file: "AGENTS.md",
        line: 3,
        message: "line 3 conflicts with CLAUDE.md line 9: Go 1.25 vs Go 1.26",
        evidence: { source: "CLAUDE.md" },
        related: [{ file: "CLAUDE.md", line: 9 }],
      },
      {
        check: "script",
        status: "unchecked",
        file: "AGENTS.md",
        line: 5,
        message: "line 5 not checked: no package.json",
        reason: "no-package-json",
      },
    ]);
  });

  it("produces a document that matches the schema", () => {
    const text = renderJson(
      report([nodeWrongAt("AGENTS.md", 1), expiresAt("AGENTS.md", 2, 0)], { truncated: true }),
      meta,
    );
    expect(parseCheckJson(text)).toMatchObject({
      schemaVersion: 1,
      tool: { name: "lomet", version: "0.1.0" },
      today: "2026-11-20",
      root: ".",
      truncated: true,
      summary: { facts: 2, wrong: 1, warn: 1, pass: 0, unchecked: 0, exitCode: 1 },
    });
  });

  it("keeps json output free of the experimental line", () => {
    const text = renderJson(
      report([nodeWrongAt("AGENTS.md", 1), expiresAt("AGENTS.md", 2, 0)], { truncated: true }),
      meta,
    );
    expect(text).not.toContain("experimental");
    expect(text.startsWith("{")).toBe(true);
  });

  it("removes control characters from evidence", () => {
    const result: Result = {
      ...nodeWrongAt("AGENTS.md", 1),
      evidence: { source: ".nvmrc\u001b[2J", expected: "2\u00070", actual: "1\n8" },
    };
    expect(buildJsonDocument(report([result]), meta).results[0]?.evidence).toEqual({
      source: ".nvmrc",
      expected: "20",
      actual: "18",
    });
  });
});

describe("github", () => {
  const annotate = (result: Result): string | undefined => annotation(result, resultLine(result));

  it("escapes percent, carriage return and newline in data", () => {
    expect(escapeData("50%\r\nnext")).toBe("50%25%0D%0Anext");
  });

  it("also escapes colon and comma in properties", () => {
    expect(escapeProperty("a:b,c%")).toBe("a%3Ab%2Cc%25");
  });

  it("emits an error for wrong, a warning for warn, nothing otherwise", () => {
    expect(annotate(nodeWrongAt("AGENTS.md", 3))).toBe(
      "::error file=AGENTS.md,line=3,title=lomet::line 3 is out of date: says Node 18, .nvmrc says 20",
    );
    expect(annotate(expiresAt("docs/AGENTS.md", 7, 1))).toBe(
      "::warning file=docs/AGENTS.md,line=7,title=lomet::line 7 expires in 1 day",
    );
    expect(annotate(uncheckedAt("AGENTS.md", 1))).toBeUndefined();
    expect(annotate(passAt("AGENTS.md", 1))).toBeUndefined();
  });

  it("keeps a percent sign in the message from starting an escape", () => {
    const result: Result = {
      ...nodeWrongAt("AGENTS.md", 3),
      messageId: "path.missing",
      params: { path: "docs/100%.md" },
    };
    expect(annotate(result)).toBe(
      "::error file=AGENTS.md,line=3,title=lomet::line 3 is out of date: docs/100%25.md does not exist",
    );
  });

  it("leaves the experimental line out with --quiet", () => {
    const text = renderGithub(report([nodeWrongAt("AGENTS.md", 3)]), {
      color: { kind: "off" },
      unicode: true,
      theme: "dark",
      interactive: false,
      summary: false,
      verbose: false,
      quiet: true,
    });
    expect(text.split("\n")[1]).toBe("AGENTS.md");
  });

  it("keeps a repo path from issuing a workflow command", () => {
    const settings = {
      color: { kind: "off" },
      unicode: true,
      theme: "dark",
      interactive: false,
      summary: false,
      verbose: false,
      quiet: true,
    } as const;
    for (const file of [
      "x/##[stop-commands]tok/AGENTS.md",
      "x/##[add-mask]y/AGENTS.md",
      "::stop-commands::x/AGENTS.md",
      "::add-mask::x/AGENTS.md",
    ]) {
      const output = renderGithub(report([nodeWrongAt(file, 3)]), settings);
      const token = output.split("\n")[0]?.slice("::stop-commands::".length) ?? "";
      expect(runnerCommands(output)).toEqual(["stop-commands", token, "error"]);
    }
  });

  it("wraps the text in stop-commands with a token hashed from the text", () => {
    const text = "AGENTS.md\n!  line 3 is out of date\n";
    const token = createHash("sha256").update(text).digest("hex");
    expect(inertBlock(text)).toBe(`::stop-commands::${token}\n${text}::${token}::\n`);
    expect(inertBlock("")).toBe("");
  });

  it("puts the resume token on its own line when the text has no final line break", () => {
    const text = "lomet: x##[add-mask]y";
    const token = createHash("sha256").update(text).digest("hex");
    expect(inertBlock(text)).toBe(`::stop-commands::${token}\n${text}\n::${token}::\n`);
  });

  it("writes # as an escape in JSON, which parses to the same value", () => {
    const json = renderJson(report([nodeWrongAt("x/##[add-mask]y/AGENTS.md", 3)]), {
      version: "0.1.0",
      today: "2026-11-20",
    });
    const inert = inertJson(json);
    expect(inert).not.toContain("#");
    expect(JSON.parse(inert)).toEqual(JSON.parse(json));
    expect(runnerCommands(inert)).toEqual([]);
  });

  it("never draws Tenu, even when the settings say interactive", () => {
    const text = renderGithub(report([nodeWrongAt("AGENTS.md", 3)]), {
      color: { kind: "off" },
      unicode: true,
      theme: "dark",
      interactive: true,
      summary: false,
      verbose: false,
      quiet: false,
    });
    expect(text).toBe(
      githubText(
        EXPERIMENTAL,
        "AGENTS.md",
        "!  line 3 is out of date: says Node 18, .nvmrc says 20",
      ) +
        "::error file=AGENTS.md,line=3,title=lomet::line 3 is out of date: says Node 18, .nvmrc says 20\n",
    );
  });
});

describe("check id prefix on duplicate lines", () => {
  const settings = {
    color: { kind: "off" },
    unicode: true,
    theme: "dark",
    interactive: false,
    summary: false,
    verbose: false,
    quiet: false,
  } as const;
  const packageManagerAt = (line: number): Result => ({
    ...uncheckedAt("AGENTS.md", line),
    check: "package-manager",
  });
  const duplicates = report([packageManagerAt(9), uncheckedAt("AGENTS.md", 9)]);

  it("prints the check id in text and GitHub output", () => {
    expect(renderGithub(duplicates, settings)).toBe(
      githubText(
        EXPERIMENTAL,
        "AGENTS.md",
        "-  line 9 not checked: package-manager: no package.json",
        "-  line 9 not checked: script: no package.json",
      ),
    );
  });

  it("uses the text-line message as the JSON message", () => {
    const textMessages = renderGithub(duplicates, settings)
      .split("\n")
      .filter((line) => line.startsWith("-  "))
      .map((line) => line.slice(3));
    const document = buildJsonDocument(duplicates, { version: "0.1.0", today: "2026-11-20" });
    expect(document.results.map((result) => result.message)).toEqual(textMessages);
  });

  it("tags a GitHub annotation the same way as its text line", () => {
    const expiry = expiresAt("AGENTS.md", 7, 1);
    const sameText = report([expiry, { ...expiry, check: "conflict" }]);
    const lines = renderGithub(sameText, settings).split("\n");
    expect(lines.filter((line) => line.startsWith("::warning"))).toEqual([
      "::warning file=AGENTS.md,line=7,title=lomet::line 7 expires in 1 day",
      "::warning file=AGENTS.md,line=7,title=lomet::line 7 expires in 1 day",
    ]);
    expect(lines.filter((line) => line.startsWith("?  "))).toEqual([
      "?  line 7 expires in 1 day",
      "?  line 7 expires in 1 day",
    ]);
  });
});
