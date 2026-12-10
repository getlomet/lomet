// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import {
  colorMode,
  helpWidth,
  resolveOutputSettings,
  resolveTheme,
  shouldQueryTheme,
  unicodeEnabled,
  type Environment,
  type OutputFlags,
} from "../../../src/output/env.js";

function environment(
  env: Readonly<Record<string, string>> = {},
  overrides: Partial<Environment> = {},
): Environment {
  return { env, isTTY: true, columns: 120, platform: "linux", ...overrides };
}

const FLAGS: OutputFlags = {
  format: undefined,
  color: "auto",
  noUnicode: false,
  theme: undefined,
  quiet: false,
  verbose: false,
};

describe("colorMode (D9, section 10)", () => {
  it("is on with 16 colors on a plain TTY", () => {
    expect(colorMode(environment(), "auto", "text")).toEqual({ kind: "on", depth: 16 });
  });

  it("is off when stdout is not a TTY", () => {
    expect(colorMode(environment({}, { isTTY: false }), "auto", "text")).toEqual({ kind: "off" });
  });

  it("keeps bold only when NO_COLOR is set and not empty on a TTY", () => {
    expect(colorMode(environment({ NO_COLOR: "1" }), "auto", "text")).toEqual({ kind: "bold" });
  });

  it("is off when NO_COLOR is set and stdout is not a TTY", () => {
    const piped = environment({ NO_COLOR: "1" }, { isTTY: false });
    expect(colorMode(piped, "auto", "text")).toEqual({ kind: "off" });
  });

  it("ignores an empty NO_COLOR", () => {
    expect(colorMode(environment({ NO_COLOR: "" }), "auto", "text").kind).toBe("on");
  });

  it("lets --color=always win over NO_COLOR and a pipe", () => {
    const piped = environment({ NO_COLOR: "1" }, { isTTY: false });
    expect(colorMode(piped, "always", "text")).toEqual({ kind: "on", depth: 16 });
  });

  it("keeps bold only with --color=never on a TTY", () => {
    expect(colorMode(environment(), "never", "text")).toEqual({ kind: "bold" });
  });

  it("is off with --color=never when stdout is not a TTY", () => {
    expect(colorMode(environment({}, { isTTY: false }), "never", "text")).toEqual({
      kind: "off",
    });
  });

  it("is never on for JSON", () => {
    expect(colorMode(environment(), "always", "json").kind).toBe("off");
  });

  it.each([
    [{ COLORTERM: "truecolor" }, "truecolor"],
    [{ COLORTERM: "24bit" }, "truecolor"],
    [{ TERM: "xterm-256color" }, 256],
    [{ TERM: "xterm" }, 16],
    [{ COLORTERM: "yes", TERM: "screen-256color" }, 256],
  ] as const)("picks the depth from %j", (env, depth) => {
    expect(colorMode(environment(env), "auto", "text")).toEqual({ kind: "on", depth });
  });
});

describe("unicodeEnabled", () => {
  it("is off with --no-unicode", () => {
    expect(unicodeEnabled(environment(), true)).toBe(false);
  });

  it.each([
    [{ LANG: "en_US.UTF-8" }, true],
    [{ LANG: "C.utf8" }, true],
    [{ LANG: "C" }, false],
    [{ LC_ALL: "C", LANG: "en_US.UTF-8" }, false],
    [{ LC_ALL: "", LC_CTYPE: "en_US.UTF-8", LANG: "C" }, true],
  ] as const)("follows the first non-empty locale in %j", (env, expected) => {
    expect(unicodeEnabled(environment(env), false)).toBe(expected);
  });

  it("assumes Unicode without a locale outside Windows", () => {
    expect(unicodeEnabled(environment(), false)).toBe(true);
  });

  it("uses ASCII on Windows without a locale or a modern terminal", () => {
    expect(unicodeEnabled(environment({}, { platform: "win32" }), false)).toBe(false);
  });

  it("uses Unicode in Windows Terminal and VS Code", () => {
    const win = { platform: "win32" };
    expect(unicodeEnabled(environment({ WT_SESSION: "abc" }, win), false)).toBe(true);
    expect(unicodeEnabled(environment({ TERM_PROGRAM: "vscode" }, win), false)).toBe(true);
  });
});

describe("resolveTheme (D13)", () => {
  it("defaults to dark", () => {
    expect(resolveTheme(environment(), undefined)).toBe("dark");
  });

  it("prefers the flag over LOMET_THEME", () => {
    expect(resolveTheme(environment({ LOMET_THEME: "light" }), "dark")).toBe("dark");
  });

  it("reads LOMET_THEME", () => {
    expect(resolveTheme(environment({ LOMET_THEME: "light" }), undefined)).toBe("light");
  });

  it("ignores an unknown LOMET_THEME and falls back to the hint", () => {
    expect(resolveTheme(environment({ LOMET_THEME: "blue", COLORFGBG: "0;15" }), undefined)).toBe(
      "light",
    );
  });

  it.each([
    ["0;15", "light"],
    ["0;default;7", "light"],
    ["15;0", "dark"],
    ["7;8", "dark"],
  ] as const)("reads COLORFGBG=%s as %s", (value, theme) => {
    expect(resolveTheme(environment({ COLORFGBG: value }), undefined)).toBe(theme);
  });

  it("uses an OSC 11 query only when flag, LOMET_THEME and COLORFGBG are unset", () => {
    const query = (): "light" => "light";
    expect(resolveTheme(environment(), undefined, query)).toBe("light");
    expect(resolveTheme(environment(), "dark", query)).toBe("dark");
    expect(resolveTheme(environment({ LOMET_THEME: "dark" }), undefined, query)).toBe("dark");
    expect(resolveTheme(environment({ COLORFGBG: "0;15" }), undefined, query)).toBe("light");
    expect(resolveTheme(environment({ COLORFGBG: "15;0" }), undefined, query)).toBe("dark");
  });

  it("does not call the query under CI, JSON, or when color is off", () => {
    const calls: number[] = [];
    const env = environment({}, { queryBackground: () => (calls.push(1), "light") });
    expect(resolveOutputSettings(env, FLAGS).theme).toBe("light");
    expect(calls).toEqual([1]);
    calls.length = 0;
    expect(
      resolveOutputSettings(
        environment({ CI: "true" }, { queryBackground: () => (calls.push(1), "light") }),
        FLAGS,
      ).theme,
    ).toBe("dark");
    expect(resolveOutputSettings(env, { ...FLAGS, format: "json" }).theme).toBe("dark");
    expect(resolveOutputSettings(env, { ...FLAGS, color: "never" }).theme).toBe("dark");
    expect(calls).toEqual([]);
  });
  it("shouldQueryTheme is true only when the hook would actually run", () => {
    const tty = environment({}, { isStdinTTY: true });
    expect(shouldQueryTheme(tty, FLAGS)).toBe(true);
    expect(shouldQueryTheme(tty, { ...FLAGS, theme: "dark" })).toBe(false);
    expect(
      shouldQueryTheme(environment({ LOMET_THEME: "light" }, { isStdinTTY: true }), FLAGS),
    ).toBe(false);
    expect(shouldQueryTheme(environment({ COLORFGBG: "0;0" }, { isStdinTTY: true }), FLAGS)).toBe(
      false,
    );
    expect(shouldQueryTheme(environment({ CI: "true" }, { isStdinTTY: true }), FLAGS)).toBe(false);
    expect(shouldQueryTheme(tty, { ...FLAGS, format: "json" })).toBe(false);
    expect(shouldQueryTheme(tty, { ...FLAGS, color: "never" })).toBe(false);
    expect(shouldQueryTheme(environment({}, { isStdinTTY: false }), FLAGS)).toBe(false);
    expect(shouldQueryTheme(environment({}, { isTTY: false, isStdinTTY: true }), FLAGS)).toBe(
      false,
    );
    expect(shouldQueryTheme(environment({}, { isStdinTTY: true, platform: "win32" }), FLAGS)).toBe(
      false,
    );
    expect(shouldQueryTheme(environment({ TERM: "dumb" }, { isStdinTTY: true }), FLAGS)).toBe(
      false,
    );
  });
});

describe("resolveOutputSettings", () => {
  it("is interactive on a TTY outside CI", () => {
    const settings = resolveOutputSettings(environment(), FLAGS);
    expect(settings).toMatchObject({ format: "text", interactive: true, summary: true, ci: false });
  });

  it("is not interactive with --quiet and prints no summary", () => {
    expect(resolveOutputSettings(environment(), { ...FLAGS, quiet: true })).toMatchObject({
      interactive: false,
      summary: false,
      quiet: true,
    });
  });

  it.each([
    [{ CI: "true" }, true],
    [{ CI: "1" }, true],
    [{ CI: "false" }, false],
    [{ CI: "" }, false],
    [{ GITHUB_ACTIONS: "true" }, true],
  ] as const)("detects CI from %j", (env, ci) => {
    const settings = resolveOutputSettings(environment(env), FLAGS);
    expect({
      ci: settings.ci,
      summary: settings.summary,
      interactive: settings.interactive,
    }).toEqual({ ci, summary: !ci, interactive: !ci });
  });

  it("selects the github format under GitHub Actions unless a format is given", () => {
    const actions = environment({ GITHUB_ACTIONS: "true" });
    expect(resolveOutputSettings(actions, FLAGS).format).toBe("github");
    expect(resolveOutputSettings(actions, { ...FLAGS, format: "json" }).format).toBe("json");
  });

  it("prints no summary and no Tenu for JSON", () => {
    expect(resolveOutputSettings(environment(), { ...FLAGS, format: "json" })).toMatchObject({
      interactive: false,
      summary: false,
      color: { kind: "off" },
    });
  });

  it("is not interactive when stdout is a pipe", () => {
    expect(resolveOutputSettings(environment({}, { isTTY: false }), FLAGS).interactive).toBe(false);
  });
});

describe("helpWidth (D14)", () => {
  it("caps at 80 columns", () => {
    expect(helpWidth(environment())).toBe(80);
  });

  it("follows a narrower terminal", () => {
    expect(helpWidth(environment({}, { columns: 50 }))).toBe(50);
  });

  it("uses 80 when the width is unknown", () => {
    expect(helpWidth(environment({}, { columns: undefined }))).toBe(80);
    expect(helpWidth(environment({}, { columns: 0 }))).toBe(80);
  });
});
