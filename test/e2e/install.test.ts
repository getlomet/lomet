// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet install claude-code` through the built CLI. HOME, USERPROFILE,
// LOMET_HOME and CLAUDE_CONFIG_DIR all point into a temp dir, so the real
// ~/.claude and ~/.lomet are never read or written.

import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseToml } from "../../src/config/toml-subset.js";
import { builtCliPath } from "./cli-path.js";
import { emptyRoot, printedNodePath, removeRoot, runLomet, trySymlink } from "./helpers.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) removeRoot(root);
});

function sandbox(): { readonly home: string; readonly env: Record<string, string> } {
  const home = emptyRoot();
  roots.push(home);
  return {
    home,
    env: {
      HOME: home,
      USERPROFILE: home,
      LOMET_HOME: path.join(home, ".lomet"),
      CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    },
  };
}

describe("lomet install claude-code (e2e)", () => {
  it("installs, stays idempotent and uninstalls through the built cli.js", () => {
    const { home, env } = sandbox();
    const settingsPath = path.join(home, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(settingsPath));
    fs.writeFileSync(settingsPath, '{\n  "model": "opus"\n}\n');

    const dry = runLomet(["install", "claude-code", "--no-markdown-view"], { cwd: home, env });
    expect(dry.status).toBe(0);
    expect(dry.stderr).toBe("");
    expect(dry.stdout).toContain(`--- ${settingsPath}`);
    expect(fs.readFileSync(settingsPath, "utf8")).toBe('{\n  "model": "opus"\n}\n');
    expect(fs.existsSync(path.join(home, ".lomet"))).toBe(false);

    const cliPath = fs.realpathSync.native(builtCliPath());
    expect(dry.stdout).toContain(`  claude mcp add --scope user lomet -- `);
    expect(dry.stdout).toContain(` mcp\n`);
    expect(dry.stdout).toContain(cliPath.includes(" ") ? `'${cliPath}'` : cliPath);

    const written = runLomet(["install", "claude-code", "--no-markdown-view", "--yes"], {
      cwd: home,
      env,
    });
    expect(written.status).toBe(0);
    const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as {
      model: string;
      hooks: {
        SessionStart: { matcher: string; hooks: { command: string; args?: string[] }[] }[];
      };
    };
    expect(settings.model).toBe("opus");
    expect(settings.hooks.SessionStart.map((group) => group.matcher)).toEqual([
      "startup",
      "resume",
      "clear",
      "compact",
    ]);
    // Shell form on POSIX; exec form (command plus args, no shell) on Windows.
    const hook = settings.hooks.SessionStart[0]?.hooks[0];
    const words =
      process.platform === "win32"
        ? [hook?.command, ...(hook?.args ?? [])].join(" ")
        : hook?.command;
    expect(words?.endsWith(" hook session-start")).toBe(true);
    expect(hook?.args === undefined).toBe(process.platform !== "win32");
    expect(fs.readFileSync(path.join(home, ".lomet", "config.toml"), "utf8")).toContain(
      "enabled = false",
    );
    const backups = fs
      .readdirSync(path.dirname(settingsPath))
      .filter((name) => name.startsWith("settings.json.lomet-backup-"));
    expect(backups).toHaveLength(1);

    const again = runLomet(["install", "claude-code", "--yes"], { cwd: home, env });
    expect(again.stdout.split("\n")[0]).toBe(`The Lomet hooks are already in ${settingsPath}.`);

    const removed = runLomet(["uninstall", "claude-code", "--yes"], { cwd: home, env });
    expect(removed.status).toBe(0);
    expect(JSON.parse(fs.readFileSync(settingsPath, "utf8"))).toEqual({ model: "opus" });
    expect(fs.existsSync(path.join(home, ".lomet", "config.toml"))).toBe(true);
  });

  it("exits 2 with a lomet: line on a bad target", () => {
    const { home, env } = sandbox();
    const run = runLomet(["install", "vscode"], { cwd: home, env });
    expect(run.status).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(
      "lomet: unknown target `vscode`. Use claude-code, codex or antigravity.\nRun `lomet install --help` to see what each one does.\n",
    );
  });
});

describe("lomet install codex and antigravity (e2e)", () => {
  it("prints the Codex entry for the built cli.js and creates nothing under HOME", () => {
    const { home, env } = sandbox();
    const before = fs.readdirSync(home);
    const run = runLomet(["install", "codex"], { cwd: home, env: { ...env, NO_COLOR: "1" } });
    expect(run.status).toBe(0);
    expect(run.stderr).toBe("");
    expect(fs.readdirSync(home)).toEqual(before);

    const lines = run.stdout.split("\n");
    expect(lines[0]).toBe(
      `To connect Codex, add this to ${path.join(home, ".codex", "config.toml")}:`,
    );
    const start = lines.indexOf("[mcp_servers.lomet]");
    const block = lines.slice(start, lines.indexOf("", start));
    // Lomet's TOML parser reads basic strings only; a literal string with no
    // quote in it holds the same text as a basic string with its escapes.
    const basic = block
      .join("\n")
      .replaceAll(/'([^']*)'/gu, (_, text: string) => JSON.stringify(text));
    const parsed = parseToml(`${basic}\n`);
    if (parsed.kind !== "ok") throw new Error(`not TOML: ${basic}`);
    const cliPath = fs.realpathSync.native(builtCliPath());
    expect(parsed.document.entries.map((entry) => [entry.key, entry.value])).toEqual([
      ["mcp_servers.lomet.command", printedNodePath()],
      ["mcp_servers.lomet.args", [cliPath, "mcp", "--me-only"]],
      ["mcp_servers.lomet.startup_timeout_sec", 30],
    ]);
  });

  it("prints Antigravity JSON for the built cli.js and creates nothing under HOME", () => {
    const { home, env } = sandbox();
    const before = fs.readdirSync(home);
    const run = runLomet(["install", "antigravity"], { cwd: home, env });
    expect(run.status).toBe(0);
    expect(fs.readdirSync(home)).toEqual(before);
    const lines = run.stdout.split("\n");
    const start = lines.indexOf("{");
    const block = lines.slice(start, lines.indexOf("}", start) + 1);
    expect(JSON.parse(block.join("\n"))).toEqual({
      mcpServers: {
        lomet: {
          command: printedNodePath(),
          args: [fs.realpathSync.native(builtCliPath()), "mcp", "--me-only"],
        },
      },
    });
  });

  // Like Homebrew's /opt/homebrew/bin/node: a link on PATH to the running
  // node. Windows needs a privilege to make links, so the test runs on POSIX.
  const posixOnly = process.platform === "win32" ? it.skip : it;
  posixOnly("prints the node on PATH when it links to the running node", () => {
    const { home, env } = sandbox();
    const bin = path.join(home, "bin");
    if (!trySymlink(process.execPath, path.join(bin, "node"))) return;
    const run = runLomet(["install", "codex"], { cwd: home, env: { ...env, PATH: bin } });
    expect(run.status).toBe(0);
    expect(run.stdout.split("\n")).toContain(`command = '${path.join(bin, "node")}'`);
  });
});
