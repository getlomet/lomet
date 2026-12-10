// SPDX-License-Identifier: Apache-2.0 AND LicenseRef-Lomet-Brand
// Copyright 2026 Chawin Sumitra
// The Tenu art in this file is all rights reserved, not Apache-2.0
// (LICENSE-BRAND); the rest of the file is Apache-2.0.

import { describe, expect, it } from "vitest";
import { stripControlCharacters } from "../../../src/core/sanitize.js";
import { mascotStatus, renderText, type TextSettings } from "../../../src/output/text.js";
import { displayWidth } from "../../../src/output/width.js";
import { allPass, expiresAt, nodeWrongAt, passAt, report, uncheckedAt } from "./report-fixtures.js";

const PLAIN: TextSettings = {
  color: { kind: "off" },
  unicode: true,
  theme: "dark",
  interactive: false,
  summary: true,
  verbose: false,
  quiet: false,
};
const TRUECOLOR = { kind: "on", depth: "truecolor" } as const;
const lines = (...text: readonly string[]): string => `${text.join("\n")}\n`;
const EXPERIMENTAL = "lomet check is experimental. Some lines it flags may still be correct.";
/** Interactive output rows after the experimental line, so art rows keep their index. */
const belowNotice = (text: string): string[] => text.split("\n").slice(1);

describe("experimental line (D20)", () => {
  it("prints the experimental line first in text output", () => {
    const text = renderText(report([nodeWrongAt("AGENTS.md", 3)]), PLAIN);
    expect(text.split("\n")[0]).toBe(EXPERIMENTAL);
  });

  it("prints it plain, with no color or bold", () => {
    const text = renderText(report([nodeWrongAt("AGENTS.md", 3)]), {
      ...PLAIN,
      color: TRUECOLOR,
    });
    expect(text.split("\n")[0]).toBe(EXPERIMENTAL);
  });

  it("prints the experimental line above Tenu", () => {
    const rows = renderText(allPass(), { ...PLAIN, interactive: true, unicode: false }).split("\n");
    expect(rows.slice(0, 2)).toEqual([EXPERIMENTAL, "   ok     "]);
  });

  it("keeps the pixel Tenu at 80 columns despite the experimental line", () => {
    const rows = renderText(allPass(), {
      ...PLAIN,
      interactive: true,
      color: TRUECOLOR,
      columns: 80,
    })
      .split("\n")
      .map(stripControlCharacters);
    expect(rows[0]).toBe(EXPERIMENTAL);
    expect(rows[1]).toBe("       ✓          ");
  });

  it("wraps the experimental line when the terminal is narrower than it", () => {
    const rows = renderText(report([nodeWrongAt("AGENTS.md", 3)]), {
      ...PLAIN,
      interactive: true,
      columns: 40,
    }).split("\n");
    expect(rows.slice(0, 2)).toEqual([
      "lomet check is experimental. Some lines",
      "it flags may still be correct.",
    ]);
  });

  it("leaves the experimental line out with --quiet", () => {
    const text = renderText(allPass(), { ...PLAIN, summary: false, quiet: true });
    expect(text).toBe(lines("✓  14 facts checked, all current"));
  });

  it("never wraps the experimental line in piped output", () => {
    const text = renderText(report([nodeWrongAt("AGENTS.md", 3)]), { ...PLAIN, columns: 40 });
    expect(text.split("\n")[0]).toBe(EXPERIMENTAL);
  });
});

describe("renderText layout", () => {
  it("groups results under a file header and folds passes into a count", () => {
    const mixed = report([
      nodeWrongAt("AGENTS.md", 12),
      expiresAt("AGENTS.md", 18, 3),
      uncheckedAt("AGENTS.md", 9),
      passAt("AGENTS.md", 4),
      passAt("CLAUDE.md", 2),
    ]);
    expect(renderText(mixed, PLAIN)).toBe(
      lines(
        EXPERIMENTAL,
        "AGENTS.md",
        "-  line 9 not checked: no package.json",
        "!  line 12 is out of date: says Node 18, .nvmrc says 20",
        "?  line 18 expires in 3 days",
        "✓  2 facts current",
        "",
        "Tenu spotted 1 stale fact and 1 expiring soon, and could not check 1.",
      ),
    );
  });

  it("prints a header only for files with lines to show", () => {
    const text = renderText(report([passAt("AGENTS.md", 1), nodeWrongAt("CLAUDE.md", 3)]), PLAIN);
    expect(text.startsWith(`${EXPERIMENTAL}\nCLAUDE.md\n`)).toBe(true);
    expect(text).not.toContain("AGENTS.md");
  });

  it("lists passes under their files with verbose", () => {
    const text = renderText(report([passAt("AGENTS.md", 4), nodeWrongAt("CLAUDE.md", 3)]), {
      ...PLAIN,
      verbose: true,
    });
    expect(text).toBe(
      lines(
        EXPERIMENTAL,
        "AGENTS.md",
        "✓  line 4 is current",
        "CLAUDE.md",
        "!  line 3 is out of date: says Node 18, .nvmrc says 20",
        "",
        "Tenu spotted 1 stale fact.",
      ),
    );
  });

  it("adds one unchecked line when discovery was truncated", () => {
    expect(renderText(report([], { truncated: true }), { ...PLAIN, summary: false })).toBe(
      lines(
        EXPERIMENTAL,
        "-  some instruction files were not checked (a file, depth or folder limit was reached)",
      ),
    );
  });

  it("prints only results without the summary", () => {
    expect(renderText(allPass(), { ...PLAIN, summary: false })).toBe(
      lines(EXPERIMENTAL, "✓  14 facts checked, all current"),
    );
  });

  it("prints nothing, not even the experimental line, when there is nothing to say", () => {
    expect(renderText(report([]), { ...PLAIN, summary: false })).toBe("");
  });

  it("prints the summary alone when no facts were found", () => {
    expect(renderText(report([]), PLAIN)).toBe(
      lines(EXPERIMENTAL, "Tenu found no facts to check."),
    );
  });

  it("pads the ASCII ok marker to the 3-cell column", () => {
    expect(renderText(allPass(), { ...PLAIN, unicode: false, summary: false })).toBe(
      lines(EXPERIMENTAL, "ok 14 facts checked, all current"),
    );
  });

  it("never wraps or truncates a long result line", () => {
    const longPath = `${"deep/".repeat(60)}file.ts`;
    const result = {
      check: "path" as const,
      status: "wrong" as const,
      location: { file: "AGENTS.md", line: 1 },
      messageId: "path.missing" as const,
      params: { path: longPath },
    };
    const text = renderText(report([result]), { ...PLAIN, summary: false });
    expect(text.split("\n")[2]).toBe(`!  line 1 is out of date: ${longPath} does not exist`);
  });

  it("strips escape sequences from file names", () => {
    const text = renderText(report([nodeWrongAt("A\u001b[2JGENTS.md", 1)]), PLAIN);
    expect(text.split("\n")[1]).toBe("AGENTS.md");
  });
});

describe("renderText colors", () => {
  it("colors the marker bold with the status token and leaves the text plain", () => {
    const text = renderText(report([nodeWrongAt("AGENTS.md", 3)]), {
      ...PLAIN,
      color: TRUECOLOR,
      summary: false,
    });
    expect(text).toBe(
      lines(
        EXPERIMENTAL,
        "\u001b[1mAGENTS.md\u001b[0m",
        "\u001b[1m\u001b[38;2;229;112;123m!  \u001b[0mline 3 is out of date: says Node 18, .nvmrc says 20",
      ),
    );
  });

  it("uses hexLight for the light theme", () => {
    const text = renderText(report([nodeWrongAt("AGENTS.md", 3)]), {
      ...PLAIN,
      color: TRUECOLOR,
      theme: "light",
    });
    expect(text).toContain("\u001b[38;2;114;35;43m!  ");
  });

  it("colors unchecked lines with the unchecked token, not SGR dim", () => {
    const text = renderText(report([uncheckedAt("AGENTS.md", 9)]), {
      ...PLAIN,
      color: { kind: "on", depth: 16 },
    });
    expect(text).toContain("\u001b[1m\u001b[90m-  \u001b[0m");
    expect(text).not.toContain("\u001b[2m");
  });
});

describe("mascotStatus", () => {
  it("shows the worst status of the run", () => {
    expect(mascotStatus({ facts: 3, wrong: 1, warn: 1, pass: 1, unchecked: 0 })).toBe("wrong");
    expect(mascotStatus({ facts: 2, wrong: 0, warn: 1, pass: 0, unchecked: 1 })).toBe("warn");
    expect(mascotStatus({ facts: 2, wrong: 0, warn: 0, pass: 1, unchecked: 1 })).toBe("unchecked");
    expect(mascotStatus({ facts: 1, wrong: 0, warn: 0, pass: 1, unchecked: 0 })).toBe("pass");
    expect(mascotStatus({ facts: 0, wrong: 0, warn: 0, pass: 0, unchecked: 0 })).toBe("unchecked");
  });
});

describe("interactive Tenu", () => {
  const interactive: TextSettings = { ...PLAIN, interactive: true };

  it("draws the ASCII Tenu to the left when color is off", () => {
    expect(renderText(allPass(), { ...interactive, unicode: false })).toBe(
      lines(
        EXPERIMENTAL,
        "   ok     ",
        "   |      ok 14 facts checked, all current",
        "  /--\\    ",
        " ( ^^ )   Tenu found nothing stale. All facts still true.",
        " (____)   ",
      ),
    );
  });

  it("uses the questioning face and a ? tip for expiring facts", () => {
    const near = report([expiresAt("AGENTS.md", 18, 3), expiresAt("AGENTS.md", 48, 1)]);
    expect(renderText(near, interactive)).toBe(
      lines(
        EXPERIMENTAL,
        "   ?      ",
        "   |      AGENTS.md",
        "  /--\\    ?  line 18 expires in 3 days",
        " ( -. )   ?  line 48 expires in 1 day",
        " (____)   ",
        "          Tenu found 2 facts expiring soon.",
      ),
    );
  });

  it("uses the base face with a - tip for unchecked facts", () => {
    const rows = belowNotice(renderText(report([uncheckedAt("AGENTS.md", 9)]), interactive));
    expect(rows[0]).toBe("   -      ");
    expect(rows[3]).toBe(" ( .. )   ");
  });

  it("colors only the antenna tip in the ASCII Tenu without Unicode", () => {
    const rows = belowNotice(
      renderText(report([nodeWrongAt("AGENTS.md", 3)]), {
        ...interactive,
        unicode: false,
        color: { kind: "on", depth: 16 },
      }),
    );
    expect(rows[0]).toBe("   \u001b[1m\u001b[31m!\u001b[0m      ");
    expect(rows[3]).toBe(" ( .. )   ");
  });

  it("draws the pixel Tenu with color and Unicode", () => {
    const text = renderText(allPass(), { ...interactive, color: TRUECOLOR });
    const plain = text.split("\n").map(stripControlCharacters).join("\n");
    expect(plain).toBe(
      lines(
        EXPERIMENTAL,
        "       ✓          ",
        "       │          ✓  14 facts checked, all current",
        "     ▄▄▀▀▄▄       ",
        "   ▄▀▀▀▀▀▀▀▀▄     Tenu found nothing stale. All facts still true.",
        "  ▀▀▀▀▀▀▀▀▀▀▀▀    ",
        "   ▀▀▀▀▀▀▀▀▀▀     ",
        "   ▀▀▀▀▀▀▀▀▀▀     ",
      ),
    );
  });

  it("paints the antenna tip in the status color and the body with mascot tokens", () => {
    const rows = belowNotice(renderText(allPass(), { ...interactive, color: TRUECOLOR }));
    expect(rows[0]).toBe("       \u001b[1m\u001b[38;2;163;184;108m✓\u001b[0m          ");
    expect(rows[1]?.startsWith("       \u001b[38;2;143;145;127m│\u001b[0m")).toBe(true);
    // Outline over the cream head highlight; eyes are body over ink with a
    // cream catchlight; the belly is body over cream, with no ink stripe.
    expect(rows[2]).toContain("\u001b[38;2;85;88;74m\u001b[48;2;243;236;221m▀\u001b[0m");
    expect(rows[3]).toContain("\u001b[38;2;94;107;58m\u001b[48;2;22;23;18m▀\u001b[0m");
    expect(rows[3]).toContain("\u001b[38;2;94;107;58m\u001b[48;2;243;236;221m▀\u001b[0m");
    expect(rows[5]).toContain("\u001b[38;2;94;107;58m\u001b[48;2;94;107;58m▀\u001b[0m");
    expect(rows[5]).toContain("\u001b[38;2;94;107;58m\u001b[48;2;243;236;221m▀\u001b[0m");
  });

  it("uses the dark outline on light themes", () => {
    const rows = belowNotice(
      renderText(allPass(), {
        ...interactive,
        color: { kind: "on", depth: 256 },
        theme: "light",
      }),
    );
    expect(rows[2]).toContain("\u001b[38;5;233m▄\u001b[0m");
  });

  it("gives the warn pose half-closed eyes", () => {
    const near = report([expiresAt("AGENTS.md", 18, 3)]);
    const warnRows = belowNotice(renderText(near, { ...interactive, color: TRUECOLOR }));
    const passRows = belowNotice(renderText(allPass(), { ...interactive, color: TRUECOLOR }));
    expect(warnRows[3]?.slice(0, 200)).not.toBe(passRows[3]?.slice(0, 200));
  });

  it("extends the art column when the text is taller than Tenu", () => {
    const many = report(
      Array.from({ length: 8 }, (_, index) => nodeWrongAt("AGENTS.md", index + 1)),
    );
    const rows = renderText(many, interactive).trimEnd().split("\n");
    expect(rows).toHaveLength(13);
    expect(rows.at(-1)).toBe("          Tenu spotted 8 stale facts.");
  });
});

function longPathMissing(file: string, line: number) {
  return {
    check: "path" as const,
    status: "wrong" as const,
    location: { file, line },
    messageId: "path.missing" as const,
    params: { path: "src/legacy/deprecated/old-helpers-and-utils.ts" },
  };
}

const LONG_BODY =
  "line 3 is out of date: src/legacy/deprecated/old-helpers-and-utils.ts does not exist";
const LONG_LINE = `!  ${LONG_BODY}`;

describe("interactive wrapping (D14)", () => {
  const settings: TextSettings = { ...PLAIN, interactive: true, summary: true };

  function visibleLines(columns: number): string[] {
    const text = renderText(report([longPathMissing("AGENTS.md", 3)]), {
      ...settings,
      columns,
    });
    return text.replace(/\n$/, "").split("\n").map(stripControlCharacters);
  }

  it.each([60, 80, 100, 120] as const)(
    "keeps every visible line within %s columns and hanging-indents wraps",
    (columns) => {
      const rows = visibleLines(columns);
      expect(rows.every((row) => displayWidth(row) <= columns)).toBe(true);
      if (LONG_LINE.length + 10 > columns && LONG_LINE.length > columns) {
        expect(rows.some((row) => row.startsWith("!  line 3"))).toBe(true);
        expect(rows.some((row) => row.startsWith("   ") && row.trim() !== "")).toBe(true);
        expect(rows.every((row) => !row.includes("/--"))).toBe(true);
      }
    },
  );

  it("drops Tenu when the longest line plus the mascot column does not fit", () => {
    const rows = visibleLines(80);
    expect(rows[0]).toBe(EXPERIMENTAL);
    expect(rows[1]).toBe("AGENTS.md");
    expect(rows[2]?.startsWith("!  line 3 is out of date:")).toBe(true);
    expect(rows[3]?.startsWith("   ")).toBe(true);
    expect(rows.join("\n")).not.toContain("/--");
    expect(rows[3]).toMatch(/^ {3}\S/);
  });

  it("wraps the continuation under the text after the 3-cell marker", () => {
    const rows = visibleLines(80);
    const first = rows.find((row) => row.startsWith("!  "));
    const next = rows[rows.indexOf(first ?? "") + 1];
    expect(first).toBe(
      "!  line 3 is out of date: src/legacy/deprecated/old-helpers-and-utils.ts does",
    );
    expect(next).toBe("   not exist");
  });

  it("keeps Tenu when every line fits beside it", () => {
    const text = renderText(report([expiresAt("AGENTS.md", 18, 3)]), {
      ...settings,
      unicode: false,
      columns: 80,
    });
    const rows = text.replace(/\n$/, "").split("\n").map(stripControlCharacters);
    expect(rows.some((row) => row.includes("/--"))).toBe(true);
    expect(rows.every((row) => displayWidth(row) <= 80)).toBe(true);
  });

  it("does not wrap piped, quiet or CI-style output", () => {
    const run = report([longPathMissing("AGENTS.md", 3)]);
    const piped = renderText(run, { ...PLAIN, summary: false, columns: 60 });
    expect(piped.split("\n")[2]).toBe(LONG_LINE);
    const quiet = renderText(run, {
      ...PLAIN,
      interactive: false,
      summary: false,
      quiet: true,
      columns: 60,
    });
    expect(quiet.split("\n")[1]).toBe(LONG_LINE);
  });

  it.each([60, 80] as const)(
    "breaks a 107-character path so every line fits %s columns",
    (columns) => {
      const long =
        "src/some/very/long/directory/name/that/is/missing/and/keeps/going/deeper/old-helpers-and-other-utilities.ts";
      const run = report([
        {
          check: "path" as const,
          status: "wrong" as const,
          location: { file: "AGENTS.md", line: 3 },
          messageId: "path.missing" as const,
          params: { path: long },
        },
      ]);
      const rows = renderText(run, { ...settings, columns })
        .replace(/\n$/, "")
        .split("\n")
        .map(stripControlCharacters);
      expect(rows.every((row) => displayWidth(row) <= columns)).toBe(true);
      const pathRows = rows.filter(
        (row) => row.includes("src/some/") || row.includes("utilities.ts"),
      );
      expect(pathRows.length).toBeGreaterThan(1);
      expect(pathRows.every((row) => row.startsWith("   ") || row.startsWith("!  "))).toBe(true);
      const piped = renderText(run, { ...PLAIN, summary: false, columns }).split("\n")[2];
      expect(piped).toBe(`!  line 3 is out of date: ${long} does not exist`);
      expect(piped && displayWidth(piped) > columns).toBe(true);
    },
  );
});
