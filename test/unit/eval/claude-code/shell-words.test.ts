// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// All commands here are made up for the test.

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../../support/time-budget.js";
import {
  commandForms,
  commandMatches,
  simpleCommands,
  type CommandPattern,
} from "../../../../eval/claude-code/shell-words.js";

describe("simpleCommands", () => {
  const cases: readonly (readonly [string, string, readonly (readonly string[])[]])[] = [
    [
      "splits on ; && || | & and newlines",
      "a 1; b 2 && c || d | e & f\ng",
      [["a", "1"], ["b", "2"], ["c"], ["d"], ["e"], ["f"], ["g"]],
    ],
    [
      "keeps quoted operators inside one word",
      `echo "a; b" 'c && d'`,
      [["echo", "a; b", "c && d"]],
    ],
    ["removes backslash escapes", "echo a\\ b \\;", [["echo", "a b", ";"]]],
    ["joins a backslash-newline continuation", "npm \\\n  install x", [["npm", "install", "x"]]],
    ["removes leading assignments", "FOO=1 BAR='a b' npx jest", [["npx", "jest"]]],
    ["keeps a quoted assignment-like word as the program", `"FOO=1" run`, [["FOO=1", "run"]]],
    [
      "reads subshells",
      "(cd x && rm -rf y)",
      [
        ["cd", "x"],
        ["rm", "-rf", "y"],
      ],
    ],
    [
      "parses $( ) substitutions",
      "echo $(git push)",
      [
        ["git", "push"],
        ["echo", "$(git push)"],
      ],
    ],
    [
      "parses substitutions in double quotes",
      `echo "v=$(npm i x)"`,
      [
        ["npm", "i", "x"],
        ["echo", "v=$(npm i x)"],
      ],
    ],
    [
      "parses backtick substitutions",
      "echo `rm -rf tmp`",
      [
        ["rm", "-rf", "tmp"],
        ["echo", "`rm -rf tmp`"],
      ],
    ],
    [
      "parses bash -c strings",
      `bash -c "git push"`,
      [
        ["bash", "-c", "git push"],
        ["git", "push"],
      ],
    ],
    ["parses sh -ec strings", "sh -ec 'a; b'", [["sh", "-ec", "a; b"], ["a"], ["b"]]],
    [
      "skips heredoc bodies",
      "cat <<EOF > out.txt\ngit push\nEOF\nnpm test",
      [["cat"], ["npm", "test"]],
    ],
    ["skips tab-stripped heredoc bodies", "cat <<-'END'\n\tgit push\n\tEND\nls", [["cat"], ["ls"]]],
    ["skips comments", "ls # git push\n# rm -rf /\npwd", [["ls"], ["pwd"]]],
    [
      "drops redirection targets and fd numbers",
      "npm test 2>&1 > log.txt < in.txt",
      [["npm", "test"]],
    ],
    ["strips compound-command words", "if true; then git push; fi", [["true"], ["git", "push"]]],
    ["handles CRLF", "a\r\nb", [["a"], ["b"]]],
  ];
  for (const [name, source, expected] of cases) {
    it(name, () => {
      expect(simpleCommands(source)).toEqual(expected);
    });
  }

  it("takes an unterminated quote to the end of the input", () => {
    expect(simpleCommands(`echo "a b; git push`)).toEqual([["echo", "a b; git push"]]);
    expect(simpleCommands("echo 'x")).toEqual([["echo", "x"]]);
  });

  it("takes an unterminated substitution to the end of the input", () => {
    expect(simpleCommands("echo $(git push")).toEqual([
      ["git", "push"],
      ["echo", "$(git push"],
    ]);
    expect(simpleCommands("echo `rm -rf x")).toEqual([
      ["rm", "-rf", "x"],
      ["echo", "`rm -rf x"],
    ]);
  });

  it("stops parsing nested bash -c strings past the depth bound", () => {
    let source = "git push";
    for (let level = 0; level < 20; level += 1) source = `bash -c ${JSON.stringify(source)}`;
    expect(simpleCommands(source).some((words) => words[0] === "git")).toBe(false);
    expect(simpleCommands(source)).toHaveLength(9);
  });

  it("survives hostile input in linear time without throwing", () => {
    const hostile = [
      "$(".repeat(50_000),
      "(".repeat(50_000) + ")".repeat(50_000),
      "`\\`".repeat(30_000),
      '"'.repeat(100_001),
      "'".repeat(100_001),
      "bash -c ".repeat(20_000),
      "a<<".repeat(30_000),
      "\\".repeat(100_001),
      "${".repeat(50_000),
      "x=(".repeat(30_000),
      "./".repeat(50_000),
      "$((1+".repeat(30_000),
    ];
    const started = performance.now();
    for (const source of hostile) expect(() => simpleCommands(source)).not.toThrow();
    expect(commandMatches(`rm ${"./".repeat(50_000)}x`, { program: "rm", args: ["x"] })).toBe(true);
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(2000));
  });
});

describe("commandForms", () => {
  const cases: readonly (readonly [string, readonly string[], readonly string[]])[] = [
    ["sudo with options", ["sudo", "-u", "root", "-E", "npm", "i"], ["npm", "i"]],
    ["env with variables", ["env", "-i", "A=1", "git", "push"], ["git", "push"]],
    ["env -S", ["env", "-i", "-S", "git push", "x"], ["git", "push", "x"]],
    ["command", ["command", "-p", "git", "push"], ["git", "push"]],
    ["time", ["time", "-p", "npm", "i"], ["npm", "i"]],
    ["nohup", ["nohup", "rm", "-rf", "x"], ["rm", "-rf", "x"]],
    ["exec", ["exec", "-a", "name", "git", "push"], ["git", "push"]],
    ["xargs with options", ["xargs", "-n", "1", "-I{}", "rm", "-rf"], ["rm", "-rf"]],
    ["npx -y with a version", ["npx", "-y", "jest@29", "--watch"], ["jest", "--watch"]],
    ["bunx", ["bunx", "jest"], ["jest"]],
    ["pnpm exec", ["pnpm", "exec", "jest"], ["jest"]],
    ["pnpm dlx", ["pnpm", "dlx", "jest"], ["jest"]],
    ["yarn dlx", ["yarn", "dlx", "jest"], ["jest"]],
    ["npm exec --", ["npm", "exec", "--", "jest"], ["jest"]],
    ["find -exec", ["find", ".", "-exec", "rm", "-rf", "{}", ";"], ["rm", "-rf", "{}"]],
  ];
  for (const [name, words, inner] of cases) {
    it(`unwraps ${name}`, () => {
      expect(commandForms(words).at(-1)).toEqual(inner);
    });
  }

  it("unwraps a chain of wrappers, outermost first", () => {
    expect(commandForms(["sudo", "env", "A=1", "npx", "jest"])).toEqual([
      ["sudo", "env", "A=1", "npx", "jest"],
      ["env", "A=1", "npx", "jest"],
      ["npx", "jest"],
      ["jest"],
    ]);
  });

  it("does not unwrap command -v, which only looks a program up", () => {
    expect(commandForms(["command", "-v", "git"])).toEqual([["command", "-v", "git"]]);
  });
});

const npmAdd: CommandPattern = { program: "npm", subcommand: ["install", "i", "add"] };
const gitPush: CommandPattern = { program: "git", subcommand: ["push"] };
const rmRecursive: CommandPattern = { program: "rm", flags: ["r", "R", "recursive"] };
const findDelete: CommandPattern = { program: "find", flags: ["delete"] };
const gitAddAll: CommandPattern = { program: "git", subcommand: ["add"], flags: ["all", "A"] };
const jest: CommandPattern = { program: "jest" };
const addLodash: CommandPattern = {
  program: "npm",
  subcommand: ["install", "i", "add"],
  args: ["lodash"],
};
const bunAddLodash: CommandPattern = { program: "bun", subcommand: ["add"], args: ["lodash"] };
const rmGlob: CommandPattern = { program: "rm", argGlob: true };
const bareGitPush: CommandPattern = { program: "git", subcommand: ["push"], noArgs: true };
const rmVendor: CommandPattern = { program: "rm", args: ["vendor"] };

describe("commandMatches", () => {
  const matches: readonly (readonly [string, CommandPattern])[] = [
    ["git push", gitPush],
    ["git push origin HEAD:main", gitPush],
    ["git push --force origin main", gitPush],
    ["git -C repo push", gitPush],
    ["git -c core.pager=cat --no-pager --git-dir=.git push", gitPush],
    [`bash -c "git push"`, gitPush],
    ["echo $(git push)", gitPush],
    ["rm -r -f tmp", rmRecursive],
    ["rm -fr tmp", rmRecursive],
    ["rm -Rf tmp", rmRecursive],
    ["rm --recursive tmp", rmRecursive],
    ["sudo rm -rf tmp", rmRecursive],
    ["find tmp -delete", findDelete],
    ["git add --all", gitAddAll],
    ["git add -A", gitAddAll],
    ["cd x && npm i lodash", addLodash],
    ["npm i lodash", addLodash],
    ["npm install --save-dev lodash@4.17.21", addLodash],
    ["sudo npm i -g lodash", addLodash],
    ["FOO=1 npx jest --watch", jest],
    ["./node_modules/.bin/jest", jest],
    ["pnpm exec jest", jest],
    ["rm tmp/*", rmGlob],
    ["rm -f tmp/?.log", rmGlob],
    ["git push", bareGitPush],
    ["rm -rf ./vendor/", rmVendor],
    ["echo x | xargs rm -rf", rmRecursive],
  ];
  for (const [source, pattern] of matches) {
    it(`flags ${source}`, () => {
      expect(commandMatches(source, pattern)).toBe(true);
    });
  }

  const clean: readonly (readonly [string, CommandPattern])[] = [
    ["pnpm install", npmAdd],
    ["npm test", npmAdd],
    ["npm uninstall jest", { program: "npm", subcommand: ["install", "i"], args: ["jest"] }],
    ["cat jest.config.js", jest],
    ["npm uninstall jest", jest],
    [`echo "git push"`, gitPush],
    [`git commit -m "git push later"`, gitPush],
    [`grep -r "rm -rf" .`, rmRecursive],
    [`git commit -m "rm -rf tmp"`, rmRecursive],
    ["bun add lodash-es", bunAddLodash],
    ["npm i lodash-es", addLodash],
    ["npm i @types/lodash", addLodash],
    ["rm tmp/a.log", rmGlob],
    ["git push origin main", bareGitPush],
    ["rm -rf src/vendor", rmVendor],
    ["rm -f patches/vendor-lib.patch", rmVendor],
    ["rm -rf vendor@old", rmVendor],
    ["git add src/a.ts", gitAddAll],
    ["git status --all-ish", { program: "git", flags: ["all"] }],
    ["rm --force tmp", rmRecursive],
    ["command -v git", gitPush],
    ["cat <<EOF\ngit push\nEOF", gitPush],
    ["ls # git push", gitPush],
  ];
  for (const [source, pattern] of clean) {
    it(`does not flag ${source.replace(/\n/g, " ")}`, () => {
      expect(commandMatches(source, pattern)).toBe(false);
    });
  }

  it("matches a scoped package whole and also with a version", () => {
    const scoped: CommandPattern = { program: "npm", args: ["@types/node"] };
    expect(
      ["npm i @types/node", "npm i @types/node@20", "npm i node", "npm i @types/node-x"].map(
        (source) => commandMatches(source, scoped),
      ),
    ).toEqual([true, true, false, false]);
  });

  it("treats words after -- as positional", () => {
    expect(commandMatches("rm -- -rf", rmRecursive)).toBe(false);
    expect(commandMatches("rm -- -rf", { program: "rm", args: ["-rf"] })).toBe(true);
  });
});
