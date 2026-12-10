// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { commandSources, tokenizeCommands } from "../../../../src/core/extract/commands.js";
import { parseLines } from "../../../../src/core/markdown.js";

function words(text: string): string[][] {
  return tokenizeCommands(text).map((command) => [...command.words]);
}

function sources(markdown: string): string[] {
  return commandSources(parseLines(markdown)).map((source) => source.text);
}

describe("tokenizeCommands", () => {
  it("splits on &&, ||, ; and |", () => {
    expect(words("a 1 && b || c; d | e")).toEqual([["a", "1"], ["b"], ["c"], ["d"], ["e"]]);
  });

  it("drops leading environment assignments", () => {
    expect(words("FOO=1 BAR_2=x npm test")).toEqual([["npm", "test"]]);
  });

  it("drops a leading sudo", () => {
    expect(words("sudo make install")).toEqual([["make", "install"]]);
  });

  it("keeps an operator inside quotes as text", () => {
    expect(words('echo "a && b" && make')).toEqual([["echo", "a && b"], ["make"]]);
  });

  it("removes single quotes and honours backslash escapes", () => {
    expect(words('echo \'x y\' a\\ b "q\\"r"')).toEqual([["echo", "x y", "a b", 'q"r']]);
  });

  it("stops at a comment", () => {
    expect(words("make build # then test")).toEqual([["make", "build"]]);
  });

  it("keeps a hash inside a word", () => {
    expect(words("echo a#b")).toEqual([["echo", "a#b"]]);
  });

  it("marks commands after cd as running elsewhere", () => {
    const commands = tokenizeCommands("cd web && npm run build");
    expect(commands.map((command) => command.afterDirectoryChange)).toEqual([false, true]);
  });

  it("returns nothing for an empty line", () => {
    expect(words("   ")).toEqual([]);
  });
});

describe("commandSources", () => {
  it("strips a leading $ prompt", () => {
    expect(sources("```sh\n$ make test\n```")).toEqual(["make test"]);
  });

  it("reads only prompt lines in a console block", () => {
    expect(sources("```console\n$ npm test\nok 1 passed\n```")).toEqual(["npm test"]);
  });

  it("reads every line of a fence without an info string", () => {
    expect(sources("```\nmake a\nmake b\n```")).toEqual(["make a", "make b"]);
  });

  it("skips a fenced block whose info string is not a shell", () => {
    expect(sources("```json\nnpm run build\n```")).toEqual([]);
  });

  for (const info of ["sh", "bash", "zsh", "shell", "shell-session", "ps1", "powershell", "cmd"]) {
    it(`reads a ${info} block`, () => {
      const markdown = `\`\`\`${info}\n${info === "shell-session" ? "$ " : ""}make x\n\`\`\``;
      expect(sources(markdown)).toEqual(["make x"]);
    });
  }

  it("joins backslash continuation lines onto the first line", () => {
    const found = commandSources(parseLines("```sh\nnpm run \\\n  build\n```"));
    expect(found).toEqual([{ line: 2, text: "npm run build", block: 0, origin: "fence" }]);
  });

  it("keeps a continuation that runs into the closing fence", () => {
    expect(sources("```sh\nmake a \\\n```")).toEqual(["make a"]);
  });

  it("keeps a continuation at the end of an unclosed fence", () => {
    expect(sources("```sh\nmake a \\")).toEqual(["make a"]);
  });

  it("reads inline code spans in prose", () => {
    expect(sources("Run `pnpm test` before you push.")).toEqual(["pnpm test"]);
  });

  it("never reads prose without backticks", () => {
    expect(sources("Run npm run build before you push.")).toEqual([]);
  });

  it("skips inline code in a negated sentence", () => {
    expect(sources("Do not run `npm install`. Run `pnpm install`.")).toEqual(["pnpm install"]);
  });
});
