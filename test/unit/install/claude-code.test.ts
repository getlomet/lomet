// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Every test works in a fresh temp dir; nothing touches the real ~/.claude
// or ~/.lomet.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import { err, ok } from "../../../src/core/result.js";
import {
  backupStamp,
  commandWords,
  hookCommands,
  HOOK_TIMEOUT_SECONDS,
  isLometHookCommand,
  jsonIndent,
  mcpAddLine,
  planSettings,
  quoteArgument,
  runClaudeCodeInstall,
  type HookCommands,
  type InstallRequest,
  type LometInvocation,
} from "../../../src/install/claude-code.js";

const INVOCATION: LometInvocation = {
  nodePath: "/usr/local/bin/node",
  cliPath: "/opt/lomet/dist/cli.js",
};
const SESSION_START_LINE = "/usr/local/bin/node /opt/lomet/dist/cli.js hook session-start";
const USER_PROMPT_LINE = "/usr/local/bin/node /opt/lomet/dist/cli.js hook user-prompt";
const COMMANDS: HookCommands = {
  sessionStart: { kind: "shell", command: SESSION_START_LINE },
  userPrompt: { kind: "shell", command: USER_PROMPT_LINE },
};
const NOW = new Date("2026-11-26T10:09:00.123Z");
const STAMP = "2026-11-26T10-09-00-123Z";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) {
    fs.chmodSync(dir, 0o700);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

interface Home {
  readonly home: string;
  readonly settingsPath: string;
  readonly dataDir: string;
}

function home(settings?: string): Home {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-install-")));
  temps.push(dir);
  const settingsPath = path.join(dir, ".claude", "settings.json");
  if (settings !== undefined) {
    fs.mkdirSync(path.dirname(settingsPath));
    fs.writeFileSync(settingsPath, settings);
  }
  return { home: dir, settingsPath, dataDir: path.join(dir, ".lomet") };
}

function request(where: Home, overrides: Partial<InstallRequest> = {}): InstallRequest {
  return {
    action: "install",
    write: false,
    disableMarkdownView: false,
    invocation: INVOCATION,
    // It writes under a real temp dir, so it takes this OS's path rules.
    platform: process.platform,
    settingsPath: where.settingsPath,
    dataDir: ok(where.dataDir),
    now: NOW,
    ...overrides,
  };
}

function listing(dir: string): readonly string[] {
  const entries: string[] = [];
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      entries.push(path.relative(dir, full));
      if (entry.isDirectory()) walk(full);
    }
  };
  walk(dir);
  return entries.sort();
}

function lometGroups(): unknown {
  return {
    SessionStart: ["startup", "resume", "clear", "compact"].map((matcher) => ({
      matcher,
      hooks: [{ type: "command", command: SESSION_START_LINE, timeout: 15 }],
    })),
    UserPromptSubmit: [{ hooks: [{ type: "command", command: USER_PROMPT_LINE, timeout: 15 }] }],
  };
}

/**
 * The groups runClaudeCodeInstall writes on this OS: exec form on Windows
 * (hookCommands), the shell lines elsewhere.
 */
function installedGroups(): unknown {
  if (process.platform !== "win32") return lometGroups();
  const entry = (hook: string) => ({
    type: "command",
    command: INVOCATION.nodePath,
    args: [INVOCATION.cliPath, "hook", hook],
    timeout: 15,
  });
  return {
    SessionStart: ["startup", "resume", "clear", "compact"].map((matcher) => ({
      matcher,
      hooks: [entry("session-start")],
    })),
    UserPromptSubmit: [{ hooks: [entry("user-prompt")] }],
  };
}

function afterText(current: string | undefined, action: "install" | "uninstall" = "install") {
  const plan = planSettings(current, COMMANDS, action);
  if (plan.kind !== "ok" || plan.value.kind !== "changed")
    throw new Error(`expected a change, got ${JSON.stringify(plan)}`);
  return plan.value.after;
}

const posixOnly = process.platform === "win32" ? it.skip : it;

describe("quoteArgument", () => {
  it("leaves a plain path as it is", () => {
    expect(quoteArgument("/usr/bin/node", "linux")).toBe("/usr/bin/node");
    expect(quoteArgument("C:/node/node.exe", "win32")).toBe("C:/node/node.exe");
  });

  it("double-quotes a Windows path with backslashes, so a POSIX shell keeps them", () => {
    expect(quoteArgument("C:\\node\\node.exe", "win32")).toBe('"C:\\node\\node.exe"');
  });

  it("single-quotes a POSIX path with spaces or shell characters", () => {
    expect(quoteArgument("/Users/A B/node", "darwin")).toBe("'/Users/A B/node'");
    expect(quoteArgument("/x/$HOME/`a`", "linux")).toBe("'/x/$HOME/`a`'");
    expect(quoteArgument("/it's", "linux")).toBe(`'/it'\\''s'`);
    expect(quoteArgument("/a\\b", "linux")).toBe("'/a\\b'");
    expect(quoteArgument("", "linux")).toBe("''");
  });

  it("double-quotes a Windows path with spaces", () => {
    expect(quoteArgument("C:\\Program Files\\nodejs\\node.exe", "win32")).toBe(
      '"C:\\Program Files\\nodejs\\node.exe"',
    );
  });

  it("refuses what cannot be quoted safely", () => {
    expect(quoteArgument('C:\\a"b', "win32")).toBeUndefined();
    expect(quoteArgument("C:\\100% sure", "win32")).toBeUndefined();
    expect(quoteArgument("C:\\a$b\\node.exe", "win32")).toBeUndefined();
    expect(quoteArgument("C:\\a`b\\node.exe", "win32")).toBeUndefined();
    expect(quoteArgument("/a\nb", "linux")).toBeUndefined();
    expect(quoteArgument("/a\u001b[31m", "linux")).toBeUndefined();
  });
});

describe("hook and mcp commands", () => {
  it("prints the claude mcp add line with absolute paths", () => {
    expect(mcpAddLine(INVOCATION, "linux")).toEqual(
      ok("claude mcp add --scope user lomet -- /usr/local/bin/node /opt/lomet/dist/cli.js mcp"),
    );
    expect(
      mcpAddLine({ nodePath: "/Users/A B/node", cliPath: "/Users/A B/lomet/cli.js" }, "darwin"),
    ).toEqual(
      ok("claude mcp add --scope user lomet -- '/Users/A B/node' '/Users/A B/lomet/cli.js' mcp"),
    );
  });

  it("builds both hook commands from the same paths", () => {
    expect(hookCommands(INVOCATION, "linux")).toEqual(ok(COMMANDS));
  });

  it("refuses a path that cannot be quoted", () => {
    const bad = { nodePath: "/usr/bin/node", cliPath: "/x\n/cli.js" };
    expect(hookCommands(bad, "linux")).toEqual(
      err({ kind: "unquotable-path", path: "/x\n/cli.js" }),
    );
    expect(mcpAddLine({ ...bad, nodePath: "/n\u0007" }, "linux")).toEqual(
      err({ kind: "unquotable-path", path: "/n\u0007" }),
    );
  });
});

describe("commandWords", () => {
  it.each([
    ["a b  c", ["a", "b", "c"]],
    ["'/a b/node' x", ["/a b/node", "x"]],
    [`'it'\\''s' y`, ["it's", "y"]],
    ['"C:\\a b\\n.exe" z', ["C:\\a b\\n.exe", "z"]],
    ['"say \\"hi\\""', ['say "hi"']],
    ["a\\ b c", ["a b", "c"]],
    ["\tx\t", ["x"]],
    ["''", [""]],
    ["", []],
  ])("splits %j", (command, words) => {
    expect(commandWords(command)).toEqual(words);
  });

  it("splits a long command in linear time", () => {
    const command = `${"'a' ".repeat(25_000)}"${"\\x".repeat(25_000)}`;
    const started = performance.now();
    commandWords(command);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});

describe("isLometHookCommand", () => {
  it.each([
    SESSION_START_LINE,
    "/old/node /home/u/.nvm/versions/node/v22/lib/node_modules/lomet/dist/cli.js hook user-prompt",
    "'/Old Node/node' '/x/Lomet/dist/cli.js' hook session-start",
    "lomet hook session-start",
    "npx lomet hook user-prompt",
    '"C:\\npm\\lomet.cmd" hook session-start',
    // A Windows path with no quotes.
    "C:\\node\\node.exe C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\lomet\\dist\\cli.js hook session-start",
  ])("recognises %j", (command) => {
    expect(isLometHookCommand(command, COMMANDS)).toBe(true);
  });

  it("recognises the quoted Windows hook an earlier install wrote", () => {
    const earlier =
      '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\lomet\\dist\\cli.js" hook session-start';
    expect(isLometHookCommand(earlier, COMMANDS)).toBe(true);
  });

  it.each([
    "node /opt/other/dist/cli.js hook session-start",
    "lomet hook pre-tool",
    "echo hook session-start",
    "lomet check",
    "hook session-start",
    "",
  ])("leaves %j alone", (command) => {
    expect(isLometHookCommand(command, COMMANDS)).toBe(false);
  });
});

describe("planSettings", () => {
  it("adds the hooks to a missing or empty settings file", () => {
    for (const current of [undefined, "", " \n"]) {
      expect(JSON.parse(afterText(current))).toEqual({ hooks: lometGroups() });
    }
  });

  it("merges hooks without touching other keys", () => {
    const current = {
      model: "opus",
      permissions: { allow: ["Bash(npm test)"] },
      hooks: {
        SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: "echo hi" }] }],
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "guard" }] }],
      },
      env: { A: "1" },
    };
    const after: unknown = JSON.parse(afterText(JSON.stringify(current, null, 2)));
    const groups = lometGroups() as { SessionStart: unknown[]; UserPromptSubmit: unknown[] };
    expect(after).toEqual({
      ...current,
      hooks: {
        SessionStart: [...current.hooks.SessionStart, ...groups.SessionStart],
        PreToolUse: current.hooks.PreToolUse,
        UserPromptSubmit: groups.UserPromptSubmit,
      },
    });
    expect(Object.keys(after as object)).toEqual(["model", "permissions", "hooks", "env"]);
  });

  it("is unchanged when the same hooks are already there, wherever they sit", () => {
    const installed = afterText("{}");
    expect(planSettings(installed, COMMANDS, "install")).toEqual(ok({ kind: "unchanged" }));
    const parsed = JSON.parse(installed) as { hooks: { SessionStart: unknown[] } };
    parsed.hooks.SessionStart.push({ hooks: [{ type: "command", command: "mine" }] });
    parsed.hooks.SessionStart.reverse();
    expect(planSettings(JSON.stringify(parsed), COMMANDS, "install")).toEqual(
      ok({ kind: "unchanged" }),
    );
  });

  it("replaces hooks from an install whose paths have moved", () => {
    const stale = afterText(undefined).replaceAll(
      SESSION_START_LINE,
      "/old/node /old/lomet/dist/cli.js hook session-start",
    );
    expect(JSON.parse(afterText(stale))).toEqual({ hooks: lometGroups() });
  });

  it("writes a 15 second timeout on every Lomet hook entry, as the manual JSON does", () => {
    const after = JSON.parse(afterText(undefined)) as {
      hooks: Record<string, { hooks: { timeout?: unknown }[] }[]>;
    };
    const timeouts = Object.values(after.hooks).flatMap((groups) =>
      groups.flatMap((group) => group.hooks.map((entry) => entry.timeout)),
    );
    expect(timeouts).toEqual([15, 15, 15, 15, 15]);
    expect(HOOK_TIMEOUT_SECONDS).toBe(15);
  });

  it("adds the timeout to Lomet hooks from an install that wrote none", () => {
    const withoutTimeout = afterText(undefined).replaceAll(',\n            "timeout": 15', "");
    expect(withoutTimeout).not.toContain("timeout");
    expect(JSON.parse(afterText(withoutTimeout))).toEqual({ hooks: lometGroups() });
  });

  it("resets a Lomet hook whose timeout was changed by hand", () => {
    const changed = afterText(undefined).replace('"timeout": 15', '"timeout": 60');
    expect(JSON.parse(afterText(changed))).toEqual({ hooks: lometGroups() });
  });

  it("uninstall removes Lomet hooks with or without a timeout", () => {
    const withoutTimeout = afterText(JSON.stringify({ model: "x" })).replaceAll(
      ',\n            "timeout": 15',
      "",
    );
    const mixed = withoutTimeout.replace(
      `"command": "${USER_PROMPT_LINE}"`,
      `"command": "${USER_PROMPT_LINE}", "timeout": 15`,
    );
    for (const installed of [withoutTimeout, mixed]) {
      expect(JSON.parse(afterText(installed, "uninstall"))).toEqual({ model: "x" });
    }
  });

  it("removes duplicate Lomet hooks", () => {
    const doubled = JSON.parse(afterText(undefined)) as { hooks: { UserPromptSubmit: unknown[] } };
    doubled.hooks.UserPromptSubmit.push(...doubled.hooks.UserPromptSubmit);
    expect(JSON.parse(afterText(JSON.stringify(doubled)))).toEqual({ hooks: lometGroups() });
  });

  it("keeps a user's hook that shares a group with a Lomet hook", () => {
    const shared = {
      hooks: {
        SessionStart: [
          {
            matcher: "compact",
            hooks: [
              { type: "command", command: "lomet hook session-start" },
              { type: "command", command: "mine" },
            ],
          },
        ],
      },
    };
    const after = JSON.parse(afterText(JSON.stringify(shared), "uninstall")) as unknown;
    expect(after).toEqual({
      hooks: {
        SessionStart: [{ matcher: "compact", hooks: [{ type: "command", command: "mine" }] }],
      },
    });
  });

  it("uninstall removes Lomet's groups and the events they leave empty", () => {
    const installed = afterText(JSON.stringify({ model: "x", hooks: { Stop: [] } }));
    expect(JSON.parse(afterText(installed, "uninstall"))).toEqual({
      model: "x",
      hooks: { Stop: [] },
    });
  });

  it("uninstall changes nothing when no Lomet hook is there", () => {
    for (const current of [undefined, "{}", '{"hooks":{"Stop":[]}}', '{"hooks":"odd"}']) {
      expect(planSettings(current, COMMANDS, "uninstall")).toEqual(ok({ kind: "unchanged" }));
    }
  });

  it("keeps groups and entries of shapes it does not know", () => {
    const odd = {
      hooks: {
        SessionStart: [
          "text",
          { matcher: "x" },
          { hooks: "no" },
          { hooks: [1, { type: "prompt" }] },
        ],
        Stop: "not a list",
      },
    };
    const after = JSON.parse(afterText(JSON.stringify(odd))) as {
      hooks: { SessionStart: unknown[]; Stop: unknown };
    };
    expect(after.hooks.SessionStart.slice(0, 4)).toEqual(odd.hooks.SessionStart);
    expect(after.hooks.Stop).toBe("not a list");
  });

  it.each([
    ["{", { kind: "not-json" }],
    ["[]", { kind: "not-object" }],
    ["null", { kind: "not-object" }],
    ['{"hooks": []}', { kind: "hooks-not-object" }],
    ['{"hooks": {"SessionStart": {}}}', { kind: "event-not-list", event: "SessionStart" }],
    ['{"hooks": {"UserPromptSubmit": 1}}', { kind: "event-not-list", event: "UserPromptSubmit" }],
  ])("refuses %s", (current, problem) => {
    expect(planSettings(current, COMMANDS, "install")).toEqual(err(problem));
  });

  it("keeps the file's indent, line endings and final newline", () => {
    expect(afterText('{\n    "a": 1\n}\n')).toContain('\n    "hooks": {\n        "SessionStart"');
    expect(afterText('{\n\t"a": 1\n}')).toContain('\n\t"hooks": {\n\t\t"SessionStart"');
    expect(afterText('{\n\t"a": 1\n}').endsWith("}")).toBe(true);
    const crlf = afterText('{\r\n  "a": 1\r\n}\r\n');
    expect(crlf.endsWith("}\r\n")).toBe(true);
    expect(crlf.replaceAll("\r\n", "").includes("\n")).toBe(false);
  });
});

describe("hooks on Windows", () => {
  const NODE = "C:\\Program Files\\nodejs\\node.exe";
  const CLI = "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\lomet\\dist\\cli.js";
  const written = hookCommands({ nodePath: NODE, cliPath: CLI }, "win32");
  if (written.kind !== "ok") throw new Error("expected hook commands");
  const WINDOWS = written.value;
  const execEntry = (hook: string): unknown => ({
    type: "command",
    command: NODE,
    args: [CLI, "hook", hook],
    timeout: 15,
  });
  const windowsGroups = {
    SessionStart: ["startup", "resume", "clear", "compact"].map((matcher) => ({
      matcher,
      hooks: [execEntry("session-start")],
    })),
    UserPromptSubmit: [{ hooks: [execEntry("user-prompt")] }],
  };
  const windowsAfter = (current: string | undefined, action: "install" | "uninstall"): unknown => {
    const plan = planSettings(current, WINDOWS, action);
    if (plan.kind !== "ok" || plan.value.kind !== "changed")
      throw new Error(`expected a change, got ${JSON.stringify(plan)}`);
    return JSON.parse(plan.value.after);
  };
  const quoted = (hook: string): string => `"${NODE}" "${CLI}" hook ${hook}`;
  const shellGroups = {
    SessionStart: ["startup", "resume", "clear", "compact"].map((matcher) => ({
      matcher,
      hooks: [{ type: "command", command: quoted("session-start"), timeout: 15 }],
    })),
    UserPromptSubmit: [
      { hooks: [{ type: "command", command: quoted("user-prompt"), timeout: 15 }] },
    ],
  };

  it("runs node with no shell, so no shell has to parse a quoted path", () => {
    expect(WINDOWS).toEqual({
      sessionStart: { kind: "exec", command: NODE, args: [CLI, "hook", "session-start"] },
      userPrompt: { kind: "exec", command: NODE, args: [CLI, "hook", "user-prompt"] },
    });
  });

  it("writes the paths as they are, even ones no shell form could hold", () => {
    const odd = { nodePath: "C:\\100% $sure\\node.exe", cliPath: "C:\\a`b\\lomet\\cli.js" };
    expect(hookCommands(odd, "win32")).toEqual(
      ok({
        sessionStart: {
          kind: "exec",
          command: odd.nodePath,
          args: [odd.cliPath, "hook", "session-start"],
        },
        userPrompt: {
          kind: "exec",
          command: odd.nodePath,
          args: [odd.cliPath, "hook", "user-prompt"],
        },
      }),
    );
  });

  it("writes exec-form entries with command, args and the timeout", () => {
    expect(windowsAfter(undefined, "install")).toEqual({ hooks: windowsGroups });
  });

  it("replaces the quoted hooks of an earlier install, leaving one set", () => {
    const earlier = JSON.stringify({ model: "opus", hooks: shellGroups }, null, 2);
    expect(windowsAfter(earlier, "install")).toEqual({ model: "opus", hooks: windowsGroups });
  });

  it("is unchanged on a second install", () => {
    const installed = JSON.stringify({ hooks: windowsGroups }, null, 2);
    expect(planSettings(installed, WINDOWS, "install")).toEqual(ok({ kind: "unchanged" }));
  });

  it("replaces exec-form hooks whose node path has moved", () => {
    const moved = JSON.stringify({ hooks: windowsGroups }).replaceAll(
      JSON.stringify(NODE),
      JSON.stringify("C:\\old\\node.exe"),
    );
    expect(windowsAfter(moved, "install")).toEqual({ hooks: windowsGroups });
  });

  it("replaces exec-form hooks of a clone not named lomet when only node moved", () => {
    const memoCli = "C:\\code\\memo\\dist\\cli.js";
    const commandsFor = (nodePath: string) => {
      const built = hookCommands({ nodePath, cliPath: memoCli }, "win32");
      if (built.kind !== "ok") throw new Error("expected hook commands");
      return built.value;
    };
    const first = planSettings(undefined, commandsFor("C:\\old\\node.exe"), "install");
    if (first.kind !== "ok" || first.value.kind !== "changed") throw new Error("expected a change");
    const again = planSettings(first.value.after, commandsFor(NODE), "install");
    if (again.kind !== "ok" || again.value.kind !== "changed") throw new Error("expected a change");
    const after = again.value.after;
    expect(after).not.toContain("old");
    expect(after.split('"hook"')).toHaveLength(6);
  });

  it("uninstall removes exec-form and quoted Lomet hooks alike", () => {
    const both = {
      model: "x",
      hooks: {
        SessionStart: [...windowsGroups.SessionStart, ...shellGroups.SessionStart],
        UserPromptSubmit: [...windowsGroups.UserPromptSubmit, ...shellGroups.UserPromptSubmit],
      },
    };
    expect(windowsAfter(JSON.stringify(both), "uninstall")).toEqual({ model: "x" });
  });

  it("leaves exec-form hooks that are not Lomet's alone", () => {
    const mine = [
      { type: "command", command: NODE, args: ["C:\\tools\\guard.js"] },
      { type: "command", command: NODE, args: [CLI, "hook", 7] },
      { type: "command", command: NODE, args: "not a list" },
      { type: "command", command: "C:\\tools\\other.exe", args: ["hook", "session-start"] },
    ];
    const current = JSON.stringify({ hooks: { SessionStart: [{ hooks: mine }] } });
    expect(planSettings(current, WINDOWS, "uninstall")).toEqual(ok({ kind: "unchanged" }));
  });

  it("recognises today's exec-form hooks from a clone whose path does not name lomet", () => {
    const clone = hookCommands(
      { nodePath: NODE, cliPath: "C:\\code\\memo\\dist\\cli.js" },
      "win32",
    );
    if (clone.kind !== "ok") throw new Error("expected hook commands");
    const plan = planSettings(undefined, clone.value, "install");
    if (plan.kind !== "ok" || plan.value.kind !== "changed") throw new Error("expected a change");
    expect(planSettings(plan.value.after, clone.value, "install")).toEqual(
      ok({ kind: "unchanged" }),
    );
    expect(planSettings(plan.value.after, clone.value, "uninstall")).toMatchObject(
      ok({ kind: "changed" }),
    );
  });

  it("prints a claude mcp add line that starts with a bare word, so PowerShell runs it", () => {
    expect(mcpAddLine({ nodePath: NODE, cliPath: CLI }, "win32")).toEqual(
      ok(`claude mcp add --scope user lomet -- "${NODE}" "${CLI}" mcp`),
    );
  });
});

describe("jsonIndent", () => {
  it.each([
    ['{\n  "a": 1\n}', "  "],
    ['{\n    "a": 1\n}', "    "],
    ['{\n\t"a": 1\n}', "\t"],
    ['{\n\n   \n  "a": 1\n}', "  "],
    ['{"a": 1}', "  "],
    ["{\n   ", "  "],
  ])("reads the indent of %j", (text, indent) => {
    expect(jsonIndent(text)).toBe(indent);
  });
});

describe("backupStamp", () => {
  it("makes the time safe for a file name", () => {
    expect(backupStamp(NOW)).toBe(STAMP);
  });
});

describe("runClaudeCodeInstall", () => {
  it("dry run prints the settings diff and writes nothing", () => {
    const where = home('{\n  "model": "opus"\n}\n');
    const before = listing(where.home);
    const outcome = runClaudeCodeInstall(request(where, { disableMarkdownView: true }));
    expect(listing(where.home)).toEqual(before);
    expect(fs.readFileSync(where.settingsPath, "utf8")).toBe('{\n  "model": "opus"\n}\n');
    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") return;
    const { settings, config } = outcome.report;
    expect(settings.kind).toBe("planned");
    if (settings.kind !== "planned") return;
    expect(settings.diff.slice(0, 6)).toEqual([
      `--- ${where.settingsPath}`,
      `+++ ${where.settingsPath}`,
      // Exec form on Windows adds an `args` list of five lines to each of
      // the five hook entries.
      process.platform === "win32" ? "@@ -1,3 +1,83 @@" : "@@ -1,3 +1,58 @@",
      " {",
      '-  "model": "opus"',
      '+  "model": "opus",',
    ]);
    expect(settings.diff).toContain(
      process.platform === "win32"
        ? `+            "command": "${INVOCATION.nodePath}",`
        : `+            "command": "${SESSION_START_LINE}",`,
    );
    expect(settings.diff).toContain(`+            "timeout": 15`);
    expect(config).toEqual({
      kind: "planned",
      path: path.join(where.dataDir, "config.toml"),
      diff: [
        `--- ${path.join(where.dataDir, "config.toml")}`,
        `+++ ${path.join(where.dataDir, "config.toml")}`,
        "@@ -0,0 +1,4 @@",
        "+# Lomet memory settings.",
        "+[view]",
        "+# Write a readable markdown copy of your memory. Set to true to turn it on.",
        "+enabled = false",
      ],
    });
  });

  it("backs up settings before writing", () => {
    const original = '{\n  "model": "opus"\n}\n';
    const where = home(original);
    const outcome = runClaudeCodeInstall(request(where, { write: true }));
    const backupPath = `${where.settingsPath}.lomet-backup-${STAMP}`;
    expect(outcome).toMatchObject({
      kind: "ok",
      report: { settings: { kind: "written", path: where.settingsPath, backupPath } },
    });
    expect(fs.readFileSync(backupPath, "utf8")).toBe(original);
    expect(JSON.parse(fs.readFileSync(where.settingsPath, "utf8"))).toEqual({
      model: "opus",
      hooks: installedGroups(),
    });
    expect(fs.existsSync(where.dataDir)).toBe(false);
  });

  it("writes a new settings file without a backup", () => {
    const where = home();
    const outcome = runClaudeCodeInstall(request(where, { write: true }));
    expect(outcome).toMatchObject({
      kind: "ok",
      report: { settings: { kind: "written", backupPath: undefined } },
    });
    expect(listing(where.home)).toEqual([".claude", path.join(".claude", "settings.json")]);
  });

  it("is idempotent on a second run", () => {
    const where = home('{"model":"opus"}');
    runClaudeCodeInstall(request(where, { write: true, disableMarkdownView: true }));
    const settings = fs.readFileSync(where.settingsPath, "utf8");
    const config = fs.readFileSync(path.join(where.dataDir, "config.toml"), "utf8");
    const files = listing(where.home);
    const again = runClaudeCodeInstall(
      request(where, { write: true, disableMarkdownView: true, now: new Date(NOW.getTime() + 1) }),
    );
    expect(again).toEqual({
      kind: "ok",
      report: {
        action: "install",
        write: true,
        disableMarkdownView: true,
        settings: { kind: "unchanged", path: where.settingsPath },
        config: { kind: "unchanged", path: path.join(where.dataDir, "config.toml") },
        mcpLine:
          "claude mcp add --scope user lomet -- /usr/local/bin/node /opt/lomet/dist/cli.js mcp",
        dataDir: where.dataDir,
      },
    });
    expect(fs.readFileSync(where.settingsPath, "utf8")).toBe(settings);
    expect(fs.readFileSync(path.join(where.dataDir, "config.toml"), "utf8")).toBe(config);
    expect(listing(where.home)).toEqual(files);
  });

  it("writes view.enabled false with --no-markdown-view", () => {
    const where = home();
    fs.mkdirSync(where.dataDir);
    fs.writeFileSync(
      path.join(where.dataDir, "config.toml"),
      '[view]\nenabled = true\npath = "w"\n',
    );
    const outcome = runClaudeCodeInstall(
      request(where, { write: true, disableMarkdownView: true }),
    );
    expect(outcome).toMatchObject({ kind: "ok", report: { config: { kind: "written" } } });
    expect(fs.readFileSync(path.join(where.dataDir, "config.toml"), "utf8")).toBe(
      '[view]\nenabled = false\npath = "w"\n',
    );
  });

  posixOnly("creates the data dir 0700 and config.toml 0600 when they are missing", () => {
    const where = home();
    runClaudeCodeInstall(request(where, { write: true, disableMarkdownView: true }));
    expect(fs.statSync(where.dataDir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(where.dataDir, "config.toml")).mode & 0o777).toBe(0o600);
  });

  it("leaves config.toml alone without --no-markdown-view", () => {
    const where = home();
    const outcome = runClaudeCodeInstall(request(where, { write: true }));
    expect(outcome).toMatchObject({ kind: "ok", report: { config: undefined } });
    expect(fs.existsSync(where.dataDir)).toBe(false);
  });

  it("uninstall removes the hooks after a backup and keeps the data dir", () => {
    const where = home('{"model":"opus"}');
    runClaudeCodeInstall(request(where, { write: true }));
    fs.mkdirSync(where.dataDir);
    const outcome = runClaudeCodeInstall(
      request(where, { action: "uninstall", write: true, now: new Date(NOW.getTime() + 5) }),
    );
    expect(outcome).toMatchObject({
      kind: "ok",
      report: {
        action: "uninstall",
        mcpLine: "claude mcp remove --scope user lomet",
        settings: {
          kind: "written",
          backupPath: `${where.settingsPath}.lomet-backup-2026-11-26T10-09-00-128Z`,
        },
      },
    });
    expect(JSON.parse(fs.readFileSync(where.settingsPath, "utf8"))).toEqual({ model: "opus" });
    expect(fs.existsSync(where.dataDir)).toBe(true);
  });

  it("refuses invalid settings and writes nothing", () => {
    const where = home("{ not json");
    expect(runClaudeCodeInstall(request(where, { write: true }))).toEqual({
      kind: "error",
      error: {
        code: "host-settings-invalid",
        path: where.settingsPath,
        problem: { kind: "not-json" },
      },
    });
    expect(listing(where.home)).toEqual([".claude", path.join(".claude", "settings.json")]);
  });

  it.each([
    ["too large", " ".repeat(1024 * 1024 + 1), "too-large"],
    ["not UTF-8", Buffer.from([0xff]), "not-utf8"],
  ] as const)("refuses settings that are %s", (_name, content, reason) => {
    const where = home();
    fs.mkdirSync(path.dirname(where.settingsPath));
    fs.writeFileSync(where.settingsPath, content);
    expect(runClaudeCodeInstall(request(where))).toEqual({
      kind: "error",
      error: { code: "file-read-failed", path: where.settingsPath, reason },
    });
  });

  it("refuses a settings path that is a folder", () => {
    const where = home();
    fs.mkdirSync(where.settingsPath, { recursive: true });
    expect(runClaudeCodeInstall(request(where))).toEqual({
      kind: "error",
      error: { code: "file-read-failed", path: where.settingsPath, reason: "not-a-file" },
    });
  });

  it("refuses an invalid config.toml before writing anything", () => {
    const where = home("{}");
    fs.mkdirSync(where.dataDir);
    fs.writeFileSync(path.join(where.dataDir, "config.toml"), "view = 1.5\n");
    const outcome = runClaudeCodeInstall(
      request(where, { write: true, disableMarkdownView: true }),
    );
    expect(outcome).toMatchObject({ kind: "error", error: { code: "memory-config" } });
    expect(fs.readFileSync(where.settingsPath, "utf8")).toBe("{}");
  });

  it("refuses a config.toml it cannot read", () => {
    const where = home("{}");
    fs.mkdirSync(path.join(where.dataDir, "config.toml"), { recursive: true });
    expect(runClaudeCodeInstall(request(where, { disableMarkdownView: true }))).toEqual({
      kind: "error",
      error: {
        code: "file-read-failed",
        path: path.join(where.dataDir, "config.toml"),
        reason: "not-a-file",
      },
    });
  });

  it("needs a data dir only for --no-markdown-view", () => {
    const where = home("{}");
    const noDataDir = err({ code: "no-home-dir" } as const);
    expect(runClaudeCodeInstall(request(where, { dataDir: noDataDir })).kind).toBe("ok");
    expect(
      runClaudeCodeInstall(request(where, { dataDir: noDataDir, disableMarkdownView: true })),
    ).toEqual({ kind: "error", error: { code: "no-home-dir" } });
  });

  it("refuses node or cli.js paths it cannot quote", () => {
    const where = home();
    const outcome = runClaudeCodeInstall(
      request(where, { invocation: { nodePath: "/a\u0000", cliPath: "/b" } }),
    );
    expect(outcome).toEqual({
      kind: "error",
      error: { code: "unquotable-path", path: "/a\u0000" },
    });
  });

  it("reports settings.json written and config.toml failed as partial", () => {
    const where = home("{}");
    fs.writeFileSync(where.dataDir, "a file where the data dir should be");
    const outcome = runClaudeCodeInstall(
      request(where, { write: true, disableMarkdownView: true }),
    );
    // readDataFile sees a missing config under a file, so the plan is made.
    expect(outcome).toMatchObject({
      kind: "partial",
      report: { settings: { kind: "written" }, config: undefined },
      error: {
        code: "file-write-failed",
        path: path.join(where.dataDir, "config.toml"),
        reason: "failed",
      },
    });
    expect(JSON.parse(fs.readFileSync(where.settingsPath, "utf8"))).toEqual({
      hooks: installedGroups(),
    });
  });

  posixOnly("leaves settings.json alone when the backup cannot be written", () => {
    if (process.getuid?.() === 0) return;
    const where = home("{}");
    fs.chmodSync(path.dirname(where.settingsPath), 0o500);
    try {
      expect(runClaudeCodeInstall(request(where, { write: true }))).toEqual({
        kind: "error",
        error: { code: "backup-failed", path: where.settingsPath },
      });
    } finally {
      fs.chmodSync(path.dirname(where.settingsPath), 0o700);
    }
    expect(fs.readFileSync(where.settingsPath, "utf8")).toBe("{}");
  });

  posixOnly("reports a settings.json it cannot replace", () => {
    if (process.getuid?.() === 0) return;
    const where = home();
    fs.mkdirSync(path.dirname(where.settingsPath), { mode: 0o500 });
    try {
      expect(runClaudeCodeInstall(request(where, { write: true }))).toEqual({
        kind: "error",
        error: { code: "file-write-failed", path: where.settingsPath, reason: "failed" },
      });
    } finally {
      fs.chmodSync(path.dirname(where.settingsPath), 0o700);
    }
  });
});
