// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet install codex` and `lomet install antigravity` build text only.
// These tests check that the entries are valid TOML and JSON that hold the
// exact paths, and that the shell lines quote them.

import { describe, expect, it } from "vitest";
import { parseToml, type TomlValue } from "../../../src/config/toml-subset.js";
import type { LometInvocation } from "../../../src/install/claude-code.js";
import {
  antigravityConfig,
  codexConfig,
  jsonString,
  shellQuote,
  tomlString,
  type ClientConfig,
  type ClientConfigInputs,
} from "../../../src/install/client-config.js";

const POSIX: LometInvocation = {
  nodePath: "/opt/homebrew/bin/node",
  cliPath: "/opt/homebrew/lib/node_modules/lomet/dist/cli.js",
};
const WINDOWS: LometInvocation = {
  nodePath: "C:\\Program Files\\nodejs\\node.exe",
  cliPath: "C:\\Users\\you\\AppData\\Roaming\\npm\\node_modules\\lomet\\dist\\cli.js",
};

function inputs(overrides: Partial<ClientConfigInputs> = {}): ClientConfigInputs {
  return {
    env: {},
    platform: "darwin",
    homeDir: "/Users/you",
    invocation: POSIX,
    ...overrides,
  };
}

function okConfig(outcome: ReturnType<typeof codexConfig>): ClientConfig {
  if (outcome.kind !== "ok") throw new Error(`expected ok, got ${outcome.error.code}`);
  return outcome.value;
}

/** The value of one TOML basic string, read with Lomet's own TOML parser. */
function parsedBasic(quoted: string): TomlValue | undefined {
  const outcome = parseToml(`value = ${quoted}\n`);
  if (outcome.kind !== "ok") throw new Error(`not TOML: ${quoted}`);
  return outcome.document.entries[0]?.value;
}

describe("tomlString", () => {
  it("writes a macOS or Linux path as a literal string", () => {
    expect(tomlString("/usr/local/bin/node")).toBe("'/usr/local/bin/node'");
  });

  it("keeps the backslashes and spaces of a Windows path in a literal string", () => {
    expect(tomlString("C:\\Program Files\\nodejs\\node.exe")).toBe(
      "'C:\\Program Files\\nodejs\\node.exe'",
    );
  });

  it("keeps a Thai path as it is", () => {
    expect(tomlString("/Users/ชวิน/โลเมต/cli.js")).toBe("'/Users/ชวิน/โลเมต/cli.js'");
  });

  it("falls back to a basic string that parses to the same path when the path has a single quote", () => {
    const text = 'C:\\Users\\O\'Brien\\lomet "x"\\cli.js';
    const quoted = tomlString(text);
    expect(quoted).toBe('"C:\\\\Users\\\\O\'Brien\\\\lomet \\"x\\"\\\\cli.js"');
    expect(parsedBasic(quoted)).toBe(text);
  });

  it("escapes a newline, a tab and other control characters", () => {
    const text = "/tmp/a\nb\tc\u0001d\u007fe\u0085f";
    const quoted = tomlString(text);
    expect(quoted).toBe('"/tmp/a\\nb\\tc\\u0001d\\u007Fe\\u0085f"');
    expect(parsedBasic(quoted)).toBe(text);
  });
});

describe("jsonString", () => {
  it("escapes backslashes, quotes and control characters and keeps Thai", () => {
    const text = 'C:\\ชวิน\\"x"\n\u007f\u0085';
    const quoted = jsonString(text);
    expect(quoted).toBe('"C:\\\\ชวิน\\\\\\"x\\"\\n\\u007F\\u0085"');
    expect(JSON.parse(quoted)).toBe(text);
  });
});

describe("shellQuote", () => {
  it("leaves a plain path as it is", () => {
    expect(shellQuote("/usr/local/bin/node")).toBe("/usr/local/bin/node");
  });

  it.each([
    ["/Users/you/My Apps/node", "'/Users/you/My Apps/node'"],
    ["/Users/o'brien/node", "'/Users/o'\\''brien/node'"],
    ["/tmp/$HOME/node", "'/tmp/$HOME/node'"],
    ["/tmp/`id`/node", "'/tmp/`id`/node'"],
  ])("quotes %s for a POSIX shell", (text, quoted) => {
    expect(shellQuote(text)).toBe(quoted);
  });

  it("refuses a path with a control character", () => {
    expect(shellQuote("/tmp/a\nb")).toBeUndefined();
  });
});

describe("codexConfig", () => {
  it("prints the entry with the real paths and the macOS file", () => {
    const config = okConfig(codexConfig(inputs()));
    expect(config.configPath).toBe("/Users/you/.codex/config.toml");
    expect(config.block).toEqual([
      "[mcp_servers.lomet]",
      "command = '/opt/homebrew/bin/node'",
      "args = ['/opt/homebrew/lib/node_modules/lomet/dist/cli.js', 'mcp', '--me-only']",
      "startup_timeout_sec = 30",
    ]);
    expect(config.addLine).toBe(
      "codex mcp add lomet -- /opt/homebrew/bin/node /opt/homebrew/lib/node_modules/lomet/dist/cli.js mcp --me-only",
    );
    expect(config.removeLine).toBe("codex mcp remove lomet");
  });

  it("uses literal strings and the Windows file, and leaves out codex mcp add, on Windows", () => {
    const config = okConfig(
      codexConfig(inputs({ platform: "win32", homeDir: "C:\\Users\\you", invocation: WINDOWS })),
    );
    expect(config.configPath).toBe("C:\\Users\\you\\.codex\\config.toml");
    expect(config.block[1]).toBe("command = 'C:\\Program Files\\nodejs\\node.exe'");
    expect(config.block[2]).toBe(
      "args = ['C:\\Users\\you\\AppData\\Roaming\\npm\\node_modules\\lomet\\dist\\cli.js', 'mcp', '--me-only']",
    );
    expect(config.addLine).toBeUndefined();
  });

  it("parses with Lomet's TOML parser to the same paths when every string is basic", () => {
    const invocation = { nodePath: "/opt/o'neil/node", cliPath: "/opt/o'neil/lomet/cli.js" };
    const config = okConfig(codexConfig(inputs({ invocation })));
    // The parser reads basic strings only, so the fixed words are rewritten.
    const text = config.block
      .join("\n")
      .replaceAll("'mcp'", '"mcp"')
      .replace("'--me-only'", '"--me-only"');
    const outcome = parseToml(`${text}\n`);
    if (outcome.kind !== "ok") throw new Error("not TOML");
    expect(outcome.document.entries.map((entry) => [entry.key, entry.value])).toEqual([
      ["mcp_servers.lomet.command", "/opt/o'neil/node"],
      ["mcp_servers.lomet.args", ["/opt/o'neil/lomet/cli.js", "mcp", "--me-only"]],
      ["mcp_servers.lomet.startup_timeout_sec", 30],
    ]);
  });

  it("quotes a path with a space or a single quote in codex mcp add", () => {
    const invocation = {
      nodePath: "/Users/o'brien/bin/node",
      cliPath: "/Users/you/My Apps/cli.js",
    };
    expect(okConfig(codexConfig(inputs({ invocation }))).addLine).toBe(
      "codex mcp add lomet -- '/Users/o'\\''brien/bin/node' '/Users/you/My Apps/cli.js' mcp --me-only",
    );
  });

  it("leaves out codex mcp add when a path has a control character", () => {
    const invocation = { nodePath: "/usr/bin/node", cliPath: "/tmp/a\nb/cli.js" };
    expect(okConfig(codexConfig(inputs({ invocation }))).addLine).toBeUndefined();
  });

  it.each([
    ["linux", "/srv/codex", "/srv/codex/config.toml"],
    ["win32", "D:\\codex", "D:\\codex\\config.toml"],
  ])("uses CODEX_HOME when it is set (%s)", (platform, codexHome, expected) => {
    const config = okConfig(
      codexConfig(inputs({ platform, homeDir: undefined, env: { CODEX_HOME: codexHome } })),
    );
    expect(config.configPath).toBe(expected);
  });

  it("refuses a relative CODEX_HOME", () => {
    expect(codexConfig(inputs({ env: { CODEX_HOME: "codex" } }))).toEqual({
      kind: "error",
      error: { code: "relative-env-path", variable: "CODEX_HOME", value: "codex" },
    });
  });

  it("needs a home folder when CODEX_HOME is not set", () => {
    expect(codexConfig(inputs({ homeDir: undefined }))).toEqual({
      kind: "error",
      error: { code: "no-home-dir", target: "codex" },
    });
  });
});

describe("antigravityConfig", () => {
  it("prints JSON that parses to the entry, and the agy mcp add line", () => {
    const config = okConfig(antigravityConfig(inputs({ platform: "linux", homeDir: "/home/you" })));
    expect(config.configPath).toBe("/home/you/.gemini/config/mcp_config.json");
    expect(config.block).toEqual([
      "{",
      '  "mcpServers": {',
      '    "lomet": {',
      '      "command": "/opt/homebrew/bin/node",',
      '      "args": ["/opt/homebrew/lib/node_modules/lomet/dist/cli.js", "mcp", "--me-only"]',
      "    }",
      "  }",
      "}",
    ]);
    expect(config.addLine).toBe(
      "agy mcp add lomet -- /opt/homebrew/bin/node /opt/homebrew/lib/node_modules/lomet/dist/cli.js mcp --me-only",
    );
    expect(config.removeLine).toBe("agy mcp remove lomet");
  });

  it("escapes Windows paths so the JSON parses to them, and leaves out agy mcp add", () => {
    const config = okConfig(
      antigravityConfig(
        inputs({ platform: "win32", homeDir: "C:\\Users\\you", invocation: WINDOWS }),
      ),
    );
    expect(config.configPath).toBe("C:\\Users\\you\\.gemini\\config\\mcp_config.json");
    expect(config.block[3]).toBe('      "command": "C:\\\\Program Files\\\\nodejs\\\\node.exe",');
    expect(JSON.parse(config.block.join("\n"))).toEqual({
      mcpServers: {
        lomet: { command: WINDOWS.nodePath, args: [WINDOWS.cliPath, "mcp", "--me-only"] },
      },
    });
    expect(config.addLine).toBeUndefined();
  });

  it("parses to paths with quotes and Thai", () => {
    const invocation = { nodePath: '/Users/ชวิน/"node"', cliPath: "/Users/ชวิน/O'Brien/cli.js" };
    const config = okConfig(antigravityConfig(inputs({ invocation })));
    expect(JSON.parse(config.block.join("\n"))).toEqual({
      mcpServers: {
        lomet: { command: invocation.nodePath, args: [invocation.cliPath, "mcp", "--me-only"] },
      },
    });
  });
});
