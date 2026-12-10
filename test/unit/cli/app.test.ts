// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// runCli in process, so the CLI wiring counts toward coverage. The child
// process tests in test/e2e cover the same paths through the real bundle.

import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { repoRelativePath, runCli, type CliInput } from "../../../src/cli/app.js";
import { runInit } from "../../../src/cli/init.js";
import { err, ok } from "../../../src/core/result.js";
import { hasGitEntry, writeRootFile } from "../../../src/fs/safe-fs.js";
import {
  emptyRoot,
  fixtureRoot,
  packageVersion,
  parseCheckJson,
  removeRoot,
} from "../../e2e/helpers.js";
import { runnerCommands } from "../output/runner-commands.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) removeRoot(root);
});
function track(root: string): string {
  roots.push(root);
  return root;
}

function input(cwd: string, argv: readonly string[], env: Record<string, string> = {}): CliInput {
  return {
    argv,
    cwd,
    today: "2026-11-20",
    now: () => new Date("2026-11-20T10:00:00.000Z"),
    invocation: { nodePath: "/usr/bin/node", cliPath: "/opt/lomet/dist/cli.js" },
    environment: { env, isTTY: false, columns: undefined, platform: "linux" },
  };
}

describe("runCli", () => {
  it("leaves lomet mcp to runMcpCommand", () => {
    expect(() => runCli(input("/", ["mcp"]))).toThrow(/runMcpCommand/u);
  });

  it("checks the wrong fixture and exits 1", () => {
    const root = track(fixtureRoot("wrong"));
    const output = runCli(input(root, ["check", "--quiet"]));
    expect(output.exitCode).toBe(1);
    expect(output.stderr).toBe("");
    expect(output.stdout.split("\n")[1]).toBe(
      "!  line 3 is out of date: says Node 18, .nvmrc says 20",
    );
  });

  // Permission bits do not stop root, and Windows ignores them.
  const permissionsApply = process.platform !== "win32" && process.getuid?.() !== 0;

  it.runIf(permissionsApply)("exits 2 when it cannot list the repository root", () => {
    const root = track(fixtureRoot("wrong"));
    // Search but no read: the root opens, and its listing fails.
    fs.chmodSync(root, 0o311);
    try {
      expect(runCli(input(root, ["check", "--quiet"]))).toEqual({
        stdout: "",
        stderr: `lomet: could not read the repository at ${root}.\nCheck that you have permission to read this folder.\n`,
        exitCode: 2,
      });
    } finally {
      fs.chmodSync(root, 0o755);
    }
  });

  it.runIf(permissionsApply)("exits 2 when it cannot list a directory argument", () => {
    const root = track(fixtureRoot("wrong"));
    const locked = path.join(root, "locked");
    fs.mkdirSync(locked);
    fs.chmodSync(locked, 0o000);
    try {
      expect(runCli(input(root, ["check", "--quiet", "locked"]))).toEqual({
        stdout: "",
        stderr:
          "lomet: could not read locked.\nCheck that you can read the file, and that it is not locked.\n",
        exitCode: 2,
      });
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });

  it("uses the injected date when --today is absent", () => {
    const root = track(fixtureRoot("near-expiry"));
    const output = runCli({ ...input(root, ["check", "--quiet"]), today: "2026-11-22" });
    expect(output.stdout).toBe(
      "AGENTS.md\n?  line 3 expires in 1 day\n!  line 6 is out of date: expired on 2026-11-21\n",
    );
  });

  it("starts the GitHub text, after the stop-commands line, with the experimental line", () => {
    const root = track(fixtureRoot("near-expiry"));
    const output = runCli(input(root, ["check"], { GITHUB_ACTIONS: "true" }));
    expect(output.stdout.split("\n")[1]).toBe(
      "lomet check is experimental. Some lines it flags may still be correct.",
    );
  });

  it("renders JSON that matches the schema", () => {
    const root = track(fixtureRoot("conflict"));
    const output = runCli(input(root, ["check", "--format", "json"]));
    expect(parseCheckJson(output.stdout).summary.wrong).toBe(2);
  });

  it("renders GitHub annotations under GitHub Actions", () => {
    const root = track(fixtureRoot("near-expiry"));
    const output = runCli(input(root, ["check"], { GITHUB_ACTIONS: "true" }));
    expect(output.stdout).toContain("::warning file=AGENTS.md,line=3,title=lomet::");
  });

  describe("check failures under GitHub Actions", () => {
    const github = { GITHUB_ACTIONS: "true" };
    const badKey = "x##[stop-commands]tok";

    function withBadKey(): string {
      const root = track(emptyRoot());
      fs.writeFileSync(path.join(root, "lomet.yaml"), `"${badKey}": 1\n`);
      return root;
    }

    function expectCommandsStopped(stderr: string): void {
      const lines = stderr.split("\n");
      const token = /^::stop-commands::([0-9a-f]{64})$/u.exec(lines[0] ?? "")?.[1];
      expect(lines.slice(-2)).toEqual([`::${token ?? "no token"}::`, ""]);
    }

    it("stops workflow commands around a config key from the repo", () => {
      const output = runCli(input(withBadKey(), ["check"], github));
      expect(output.stderr).toContain(badKey);
      expectCommandsStopped(output.stderr);
    });

    it("stops workflow commands around a config error with --format json", () => {
      const output = runCli(input(withBadKey(), ["check", "--format", "json"], github));
      expectCommandsStopped(output.stderr);
    });

    it("stops workflow commands around a flag built from a file name", () => {
      const output = runCli(input(track(emptyRoot()), ["check", "--##[add-mask]x"], github));
      expectCommandsStopped(output.stderr);
    });

    /** The wrong fixture, with its AGENTS.md in a folder named like a workflow command. */
    function withCommandFolder(): { root: string; folder: string } {
      const root = track(fixtureRoot("wrong"));
      const folder = "x##[add-mask]y";
      fs.mkdirSync(path.join(root, folder));
      fs.renameSync(path.join(root, "AGENTS.md"), path.join(root, folder, "AGENTS.md"));
      return { root, folder };
    }

    it("stops workflow commands around an explicit --format text", () => {
      const { root, folder } = withCommandFolder();
      const output = runCli(input(root, ["check", "--format", "text"], github));
      const token = /^::stop-commands::([0-9a-f]{64})\n/u.exec(output.stdout)?.[1] ?? "no token";
      expect(output.stdout).toContain(`${folder}/AGENTS.md`);
      expect(runnerCommands(output.stdout)).toEqual(["stop-commands", token]);
    });

    it("leaves no workflow command in --format json, which still parses", () => {
      const { root, folder } = withCommandFolder();
      const output = runCli(input(root, ["check", "--format", "json"], github));
      expect(runnerCommands(output.stdout)).toEqual([]);
      expect(parseCheckJson(output.stdout).results[0]?.file).toBe(`${folder}/AGENTS.md`);
    });

    it("prints --format text unwrapped outside GitHub Actions", () => {
      const { root } = withCommandFolder();
      const output = runCli(input(root, ["check", "--format", "text"]));
      expect(output.stdout.startsWith("::stop-commands::")).toBe(false);
    });

    it("prints a config error as it is outside GitHub Actions", () => {
      const output = runCli(input(withBadKey(), ["check"]));
      expect(output.stderr).toMatch(/^lomet: lomet\.yaml has an unknown key/u);
    });
  });

  describe("emphasis without color", () => {
    const BOLD = "\u001b[1m";
    // Every escape sequence in the text: the characters up to the final "m".
    const sequences = (text: string): string[] =>
      text
        .split("\u001b[")
        .slice(1)
        .map((part) => part.slice(0, part.indexOf("m") + 1));
    const onlyBold = (text: string): boolean =>
      sequences(text).every((code) => code === "1m" || code === "0m");
    const tty = (root: string, env: Record<string, string>, argv: readonly string[] = ["check"]) =>
      runCli({
        ...input(root, argv, env),
        environment: { env, isTTY: true, columns: 80, platform: "linux" },
      });

    it("keeps bold, and no color, on a TTY with NO_COLOR", () => {
      const root = track(fixtureRoot("wrong"));
      const lines = tty(root, { NO_COLOR: "1" }).stdout.split("\n");
      expect(sequences(lines.join("\n")).length).toBeGreaterThan(0);
      expect(onlyBold(lines.join("\n"))).toBe(true);
      expect(lines.join("\n")).toContain(`${BOLD}AGENTS.md\u001b[0m`);
      expect(lines.join("\n")).toContain(`${BOLD}!  \u001b[0mline 3 is out of date`);
    });

    it("keeps bold, and no color, on a TTY with --color never", () => {
      const root = track(fixtureRoot("wrong"));
      const text = tty(root, {}, ["check", "--color", "never"]).stdout;
      expect(text).toContain(`${BOLD}AGENTS.md\u001b[0m`);
      expect(onlyBold(text)).toBe(true);
    });

    it("writes no escape sequence at all when piped, with or without NO_COLOR", () => {
      const root = track(fixtureRoot("wrong"));
      expect(runCli(input(root, ["check"])).stdout).not.toContain("\u001b");
      expect(runCli(input(root, ["check"], { NO_COLOR: "1" })).stdout).not.toContain("\u001b");
      expect(runCli(input(root, ["check", "--color", "never"])).stdout).not.toContain("\u001b");
    });

    it("writes no escape sequence in JSON, even on a TTY", () => {
      const root = track(fixtureRoot("wrong"));
      expect(tty(root, { NO_COLOR: "1" }, ["check", "--format", "json"]).stdout).not.toContain(
        "\u001b",
      );
    });
  });

  it("wraps help to a narrow terminal", () => {
    const output = runCli({
      ...input(process.cwd(), ["check", "--help"]),
      environment: { env: {}, isTTY: true, columns: 40, platform: "linux" },
    });
    expect(output.stdout.split("\n").every((line) => line.length <= 40)).toBe(true);
  });

  it.each([60, 80] as const)("wraps lomet check --help to %s columns", (columns) => {
    const output = runCli({
      ...input(process.cwd(), ["check", "--help"]),
      environment: { env: {}, isTTY: true, columns, platform: "linux" },
    });
    expect(output.stdout).toContain("Usage:");
    expect(output.stdout.split("\n").every((line) => line.length <= columns)).toBe(true);
  });

  it("prints the version from package.json", () => {
    expect(runCli(input(process.cwd(), ["-v"]))).toEqual({
      stdout: `${packageVersion()}\n`,
      stderr: "",
      exitCode: 0,
    });
  });

  it("reports usage errors with exit 2", () => {
    expect(runCli(input(process.cwd(), ["nope"]))).toMatchObject({ exitCode: 2, stdout: "" });
  });

  it("rejects a --config path outside the root", () => {
    const root = track(fixtureRoot("pass"));
    expect(runCli(input(root, ["check", "--config", "../lomet.yaml"]))).toEqual({
      stdout: "",
      stderr:
        "lomet: ../lomet.yaml is outside the repository.\nPass a path inside this repository, or run `lomet check` with no path.\n",
      exitCode: 2,
    });
  });

  it("reports every config problem, then one action line", () => {
    const root = track(fixtureRoot("pass"));
    fs.writeFileSync(path.join(root, "lomet.yaml"), "version: 2\nextra: true\n");
    const output = runCli(input(root, ["check"]));
    expect(output.exitCode).toBe(2);
    expect(output.stderr.split("\n").filter((line) => line.startsWith("lomet: "))).toHaveLength(2);
  });

  it("prints one error per path outside the root", () => {
    const root = track(fixtureRoot("pass"));
    const output = runCli(input(root, ["check", "..", "../.."]));
    expect(output.stderr.split("\n").filter((line) => line.startsWith("lomet: "))).toEqual([
      "lomet: .. is outside the repository.",
      "lomet: ../.. is outside the repository.",
    ]);
  });

  it("refuses an instruction file argument that is too large", () => {
    const root = track(fixtureRoot("pass"));
    fs.writeFileSync(path.join(root, "BIG.md"), "x".repeat(1024 * 1024 + 1));
    expect(runCli(input(root, ["check", "BIG.md"])).stderr).toBe(
      "lomet: could not read BIG.md (larger than 1 MiB).\nPass a smaller file, or split this one.\n",
    );
  });

  it("creates lomet.yaml with init", () => {
    const root = track(emptyRoot());
    expect(runCli(input(root, ["init"])).exitCode).toBe(0);
    expect(
      runCli(input(root, ["init"])).stderr.startsWith("lomet: lomet.yaml already exists."),
    ).toBe(true);
  });
});

describe("runCli install and uninstall", () => {
  // A temp dir stands in for the home folder; the real ~/.claude and
  // ~/.lomet are never touched. These write to it, so they take this OS's
  // path rules.
  function withHome(home: string, argv: readonly string[], env: Record<string, string> = {}) {
    const base = input(home, argv, env);
    return runCli({
      ...base,
      environment: { ...base.environment, platform: process.platform, homeDir: home },
    });
  }

  it("prints a dry run and exits 0 without writing", () => {
    const home = track(emptyRoot());
    const output = withHome(home, ["install", "claude-code"]);
    const settingsPath = path.join(home, ".claude", "settings.json");
    expect(output.exitCode).toBe(0);
    expect(output.stderr).toBe("");
    const lines = output.stdout.split("\n");
    expect(lines[0]).toBe(`Lomet would add its Claude Code hooks to ${settingsPath}:`);
    expect(
      output.stdout.endsWith(
        "\n\nTo connect the memory tools, run this once:\n  claude mcp add --scope user lomet -- /usr/bin/node /opt/lomet/dist/cli.js mcp\n",
      ),
    ).toBe(true);
    expect(fs.existsSync(path.join(home, ".claude"))).toBe(false);
  });

  it("writes with --yes and names the backup from the injected clock", () => {
    const home = track(emptyRoot());
    fs.mkdirSync(path.join(home, ".claude"));
    fs.writeFileSync(path.join(home, ".claude", "settings.json"), "{}\n");
    const output = withHome(home, ["install", "claude-code", "--yes"]);
    expect(output.exitCode).toBe(0);
    expect(output.stdout.split("\n")[0]).toBe(
      `Backed up ${path.join(home, ".claude", "settings.json")} to ${path.join(home, ".claude", "settings.json")}.lomet-backup-2026-11-20T10-00-00-000Z.`,
    );
  });

  it("uses LOMET_HOME and CLAUDE_CONFIG_DIR when they are set", () => {
    const home = track(emptyRoot());
    const claudeDir = path.join(home, "claude-config");
    const lometHome = path.join(home, "lomet-data");
    const output = withHome(home, ["install", "claude-code", "--no-markdown-view"], {
      CLAUDE_CONFIG_DIR: claudeDir,
      LOMET_HOME: lometHome,
    });
    expect(output.stdout).toContain(`hooks to ${path.join(claudeDir, "settings.json")}:`);
    expect(output.stdout).toContain(`markdown view in ${path.join(lometHome, "config.toml")}:`);
  });

  it("shows uninstall's dry run with the remove line", () => {
    const home = track(emptyRoot());
    const output = withHome(home, ["uninstall", "claude-code"]);
    expect(output.exitCode).toBe(0);
    expect(output.stdout).toContain("  claude mcp remove --scope user lomet\n");
    expect(output.stdout).toContain(`Your memory stays in ${path.join(home, ".lomet")}.`);
  });

  it.each([
    [
      ["install", "claude-code"],
      "Set HOME (USERPROFILE on Windows), or set LOMET_HOME and CLAUDE_CONFIG_DIR.",
    ],
    [
      ["uninstall", "claude-code"],
      "Set HOME (USERPROFILE on Windows), or set LOMET_HOME and CLAUDE_CONFIG_DIR.",
    ],
    [["install", "codex"], "Set HOME (USERPROFILE on Windows), or set CODEX_HOME."],
    [["uninstall", "codex"], "Set HOME (USERPROFILE on Windows), or set CODEX_HOME."],
    [["install", "antigravity"], "Set HOME (USERPROFILE on Windows)."],
    [["uninstall", "antigravity"], "Set HOME (USERPROFILE on Windows)."],
    [["usage"], "Set HOME (USERPROFILE on Windows), or set LOMET_HOME and CLAUDE_CONFIG_DIR."],
  ])("names what to set when %j finds no home folder", (argv, advice) => {
    const output = runCli(input(process.cwd(), argv));
    expect(output).toEqual({
      stdout: "",
      stderr: `lomet: could not find your home folder.\n${advice}\n`,
      exitCode: 2,
    });
  });

  it("prints the Codex entry from CODEX_HOME when there is no home folder", () => {
    const output = runCli(input("/", ["install", "codex"], { CODEX_HOME: "/codex" }));
    expect(output.exitCode).toBe(0);
    expect(output.stdout.split("\n")[0]).toBe("To connect Codex, add this to /codex/config.toml:");
  });

  it.each([
    ["CLAUDE_CONFIG_DIR", ["install", "claude-code"]],
    ["LOMET_HOME", ["install", "claude-code", "--no-markdown-view"]],
  ])("exits 2 when %s is relative", (variable, argv) => {
    const home = track(emptyRoot());
    const output = withHome(home, argv, { [variable]: "relative" });
    expect(output.exitCode).toBe(2);
    expect(output.stderr.split("\n")[0]).toBe(
      `lomet: ${variable} must be a full path, not \`relative\`.`,
    );
  });

  it("prints what it wrote and exits 2 when only config.toml failed", () => {
    const home = track(emptyRoot());
    fs.writeFileSync(path.join(home, ".lomet"), "in the way");
    const output = withHome(home, ["install", "claude-code", "--no-markdown-view", "--yes"]);
    expect(output.exitCode).toBe(2);
    expect(output.stdout).toContain(
      `Added the Lomet hooks to ${path.join(home, ".claude", "settings.json")}.`,
    );
    expect(output.stderr.split("\n")[0]).toBe(
      `lomet: could not write ${path.join(home, ".lomet", "config.toml")}.`,
    );
  });

  it("exits 2 on a settings file it cannot parse", () => {
    const home = track(emptyRoot());
    fs.mkdirSync(path.join(home, ".claude"));
    fs.writeFileSync(path.join(home, ".claude", "settings.json"), "{");
    expect(withHome(home, ["install", "claude-code"]).exitCode).toBe(2);
  });
});

describe("runCli install and uninstall for codex and antigravity", () => {
  // A fixed home, so the text is the same on every OS. Nothing is on disk
  // there; the test below runs with a real, empty temp home instead.
  const home = "/home/you";
  function printOnly(argv: readonly string[], platform = "linux", homeDir = home) {
    const base = input("/", argv, { NO_COLOR: "1" });
    return runCli({ ...base, environment: { ...base.environment, platform, homeDir } });
  }

  it.each([
    ["install", "codex"],
    ["install", "antigravity"],
    ["uninstall", "codex"],
    ["uninstall", "antigravity"],
  ])("writes nothing under a real home for %s %s", (...argv) => {
    const realHome = track(emptyRoot());
    const before = fs.readdirSync(realHome);
    const base = input(realHome, argv);
    const output = runCli({
      ...base,
      environment: { ...base.environment, platform: process.platform, homeDir: realHome },
    });
    expect(output.exitCode).toBe(0);
    expect(output.stdout).toContain(realHome);
    expect(fs.readdirSync(realHome)).toEqual(before);
  });

  it("prints the Codex entry with the invocation's paths", () => {
    expect(printOnly(["install", "codex"])).toEqual({
      stdout: [
        `To connect Codex, add this to ${home}/.codex/config.toml:`,
        "",
        "[mcp_servers.lomet]",
        "command = '/usr/bin/node'",
        "args = ['/opt/lomet/dist/cli.js', 'mcp', '--me-only']",
        "startup_timeout_sec = 30",
        "",
        "Put it at the end of the file.",
        "If the file already has [mcp_servers.lomet], replace that entry.",
        "The Codex CLI, the Codex IDE extension and Codex in the ChatGPT desktop app",
        "read this file.",
        "",
        "Or run this once instead:",
        "  codex mcp add lomet -- /usr/bin/node /opt/lomet/dist/cli.js mcp --me-only",
        "It does not set startup_timeout_sec, so Codex waits the default 10 seconds.",
        "Adding startup_timeout_sec = 30 to the entry gives a slow start more time.",
        "",
        "The paths are those of the Node.js and Lomet that ran this command.",
        "If you upgrade Node.js, run this again and replace the entry.",
        "",
        "Nothing was written.",
        "Lomet does not edit this file.",
        "",
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });
  });

  it("prints the Antigravity entry with the invocation's paths", () => {
    expect(printOnly(["install", "antigravity"])).toEqual({
      stdout: [
        `To connect Antigravity, add this to ${home}/.gemini/config/mcp_config.json:`,
        "",
        "{",
        '  "mcpServers": {',
        '    "lomet": {',
        '      "command": "/usr/bin/node",',
        '      "args": ["/opt/lomet/dist/cli.js", "mcp", "--me-only"]',
        "    }",
        "  }",
        "}",
        "",
        'If the file already has "mcpServers", add only the "lomet" entry inside it.',
        'If it already has a "lomet" entry, replace it.',
        "The Antigravity CLI and IDE read this file. To see the file the App reads,",
        "use Customizations > Installed > MCP Servers > Copy Config File Path.",
        "",
        "Or run this once instead:",
        "  agy mcp add lomet -- /usr/bin/node /opt/lomet/dist/cli.js mcp --me-only",
        "",
        "The paths are those of the Node.js and Lomet that ran this command.",
        "If you upgrade Node.js, run this again and replace the entry.",
        "",
        "Nothing was written.",
        "Lomet does not edit this file.",
        "",
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });
  });

  it.each(["codex", "antigravity"])("leaves out the mcp add line on Windows (%s)", (target) => {
    const output = printOnly(["install", target], "win32", "C:\\Users\\you");
    expect(output.exitCode).toBe(0);
    expect(output.stdout).toContain("C:\\Users\\you\\.");
    expect(output.stdout).not.toContain("mcp add");
    expect(output.stdout).not.toContain("startup_timeout_sec, so");
  });

  it("says there is nothing to uninstall for Codex and how to remove the entry", () => {
    expect(printOnly(["uninstall", "codex"])).toEqual({
      stdout: [
        "Lomet wrote nothing for Codex, so there is nothing to uninstall.",
        "",
        "To disconnect the memory tools, run:",
        "  codex mcp remove lomet",
        `Or delete the [mcp_servers.lomet] entry from ${home}/.codex/config.toml.`,
        "",
        `Your memory stays in ${home}/.lomet.`,
        "Lomet does not delete it.",
        "",
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });
  });

  it("says there is nothing to uninstall for Antigravity and how to remove the entry", () => {
    const output = printOnly(["uninstall", "antigravity"]);
    expect(output.exitCode).toBe(0);
    expect(output.stdout.split("\n").slice(0, 5)).toEqual([
      "Lomet wrote nothing for Antigravity, so there is nothing to uninstall.",
      "",
      "To disconnect the memory tools, run:",
      "  agy mcp remove lomet",
      `Or delete the "lomet" entry from ${home}/.gemini/config/mcp_config.json.`,
    ]);
  });

  it.each([
    [
      ["install", "codex", "--yes"],
      "lomet: --yes is for claude-code only.\nRun `lomet install codex` and paste the entry it prints.\n",
    ],
    [
      ["install", "antigravity", "--no-markdown-view"],
      "lomet: --no-markdown-view is for claude-code only.\nRun `lomet install antigravity` and paste the entry it prints.\n",
    ],
    [
      ["uninstall", "antigravity", "-y"],
      "lomet: `lomet uninstall antigravity` changes nothing, so it takes no --yes.\nRun `lomet uninstall antigravity`.\n",
    ],
  ])("refuses %j plainly", (argv, stderr) => {
    expect(printOnly(argv)).toEqual({ stdout: "", stderr, exitCode: 2 });
  });

  it("exits 2 on a relative CODEX_HOME", () => {
    const output = runCli(input("/", ["install", "codex"], { CODEX_HOME: "codex" }));
    expect(output.exitCode).toBe(2);
    expect(output.stderr.split("\n")[0]).toBe(
      "lomet: CODEX_HOME must be a full path, not `codex`.",
    );
  });
});

describe("runCli install with the node on PATH", () => {
  // A Homebrew Mac: the running node is the Cellar file, and
  // /opt/homebrew/bin/node on PATH links to it.
  const cellarNode = "/opt/homebrew/Cellar/node/25.2.1/bin/node";
  const stableNode = "/opt/homebrew/bin/node";
  const links: Readonly<Record<string, string>> = {
    "/opt/homebrew/bin": "/opt/homebrew/bin",
    [stableNode]: cellarNode,
    [cellarNode]: cellarNode,
  };
  function homebrew(argv: readonly string[], homeDir: string, platform = "linux"): CliInput {
    const base = input(homeDir, argv, { PATH: "/opt/homebrew/bin:/usr/bin", NO_COLOR: "1" });
    return {
      ...base,
      invocation: { nodePath: cellarNode, cliPath: "/opt/lomet/dist/cli.js" },
      pathProbe: {
        realpath: (osPath) => {
          const real = links[osPath];
          return real === undefined ? err("missing") : ok(real);
        },
      },
      environment: { ...base.environment, platform, homeDir },
    };
  }
  // The fixture's PATH is POSIX, and so is the shell form of the hooks;
  // Windows splits PATH on ; and writes the exec form.
  const posixOnly = process.platform === "win32" ? it.skip : it;

  it.each([
    ["codex", `command = '${stableNode}'`],
    ["antigravity", `      "command": "${stableNode}",`],
  ])("prints the PATH node for %s", (target, line) => {
    const output = runCli(homebrew(["install", target], "/home/you"));
    expect(output.stdout.split("\n")).toContain(line);
    expect(output.stdout).toContain(`mcp add lomet -- ${stableNode} /opt/lomet/dist/cli.js`);
    expect(output.stdout).not.toContain("Cellar");
  });

  posixOnly("uses the PATH node in the claude mcp add line and the hooks", () => {
    const home = track(emptyRoot());
    const output = runCli(homebrew(["install", "claude-code"], home, process.platform));
    expect(output.exitCode).toBe(0);
    expect(output.stdout).toContain(
      `  claude mcp add --scope user lomet -- ${stableNode} /opt/lomet/dist/cli.js mcp\n`,
    );
    expect(output.stdout).not.toContain("Cellar");
  });

  posixOnly("replaces the hooks an install with the versioned node wrote, leaving one set", () => {
    // A clone whose path does not name lomet: only today's cli.js marks the
    // old hooks as Lomet's.
    const home = track(emptyRoot());
    const cliPath = "/code/memo/dist/cli.js";
    const install = (argv: readonly string[], findsPathNode: boolean) => {
      const base = homebrew(argv, home, process.platform);
      return runCli({
        ...base,
        invocation: { nodePath: cellarNode, cliPath },
        ...(findsPathNode ? {} : { pathProbe: { realpath: () => err("missing") } }),
      });
    };
    // The install before this change wrote the Cellar path.
    expect(install(["install", "claude-code", "--yes"], false).exitCode).toBe(0);
    expect(install(["install", "claude-code", "--yes"], true).exitCode).toBe(0);
    const settings = fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8");
    expect(settings).not.toContain("Cellar");
    expect(settings.split(`${stableNode} ${cliPath} hook user-prompt`)).toHaveLength(2);
    expect(settings.split(`${stableNode} ${cliPath} hook session-start`)).toHaveLength(5);
    expect(settings.split(" hook ")).toHaveLength(6);
    expect(install(["install", "claude-code"], true).stdout).toContain(
      "The Lomet hooks are already in",
    );
  });
});

describe("repoRelativePath (D1)", () => {
  const root = path.resolve("/work/repo");
  it.each([
    [root, ".", "."],
    [root, "docs", "docs"],
    [path.join(root, "packages", "web"), "AGENTS.md", "packages/web/AGENTS.md"],
    [path.join(root, "packages"), "../AGENTS.md", "AGENTS.md"],
  ])("maps %s + %s to %s", (cwd, typed, expected) => {
    expect(repoRelativePath(cwd, root, typed)).toEqual({ kind: "inside", path: expected });
  });

  it.each([
    [root, ".."],
    [root, "../other/AGENTS.md"],
    [root, path.resolve("/elsewhere")],
  ])("finds %s + %s outside the root", (cwd, typed) => {
    expect(repoRelativePath(cwd, root, typed)).toEqual({ kind: "outside" });
  });
});

describe("runInit and safe writes", () => {
  it("reports a directory in the way as a write failure", () => {
    const root = track(emptyRoot());
    fs.mkdirSync(path.join(root, "lomet.yaml"));
    expect(runInit(root, true)).toEqual({
      kind: "error",
      error: { code: "config-write-failed", path: "lomet.yaml" },
    });
  });

  it("never writes through a symlink, even with --force", (context) => {
    const root = track(emptyRoot());
    const outside = track(emptyRoot());
    const target = path.join(outside, "victim.yaml");
    fs.writeFileSync(target, "untouched\n");
    try {
      fs.symlinkSync(target, path.join(root, "lomet.yaml"));
    } catch {
      context.skip();
      return;
    }
    expect(runInit(root, true).kind).toBe("error");
    expect(fs.readFileSync(target, "utf8")).toBe("untouched\n");
  });

  it("rejects a name that is not a single path segment", () => {
    const root = track(emptyRoot());
    expect(writeRootFile(root, "a/b.yaml", "x", false)).toEqual({
      kind: "invalid-path",
      reason: "empty-segment",
    });
    expect(writeRootFile(root, "../b.yaml", "x", false).kind).toBe("invalid-path");
  });

  it("reports a missing root as unreadable", () => {
    const root = track(emptyRoot());
    expect(writeRootFile(path.join(root, "gone"), "lomet.yaml", "x", false)).toEqual({
      kind: "unreadable",
      code: "ENOENT",
    });
  });

  it("finds a .git directory or file", () => {
    const root = track(emptyRoot());
    expect(hasGitEntry(root)).toBe(true);
    const worktree = path.join(root, "worktree");
    fs.mkdirSync(worktree);
    expect(hasGitEntry(worktree)).toBe(false);
    fs.writeFileSync(path.join(worktree, ".git"), "gitdir: elsewhere\n");
    expect(hasGitEntry(worktree)).toBe(true);
  });
});

describe("runCli and lomet hook", () => {
  it("refuses to run a hook without stdin, as only main runs hooks", () => {
    const root = track(emptyRoot());
    expect(() => runCli(input(root, ["hook", "session-start"]))).toThrow(
      "lomet hook runs through runHookCommand",
    );
  });
});
