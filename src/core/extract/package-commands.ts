// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// What a package-manager command says about the repo (docs/architecture.md section 6):
// which manager it uses and which package.json script it runs, if any.
// Built-in command lists are written out by hand from each manager's CLI
// reference so that `pnpm add` is never mistaken for a script named "add".

import { hasControlCharacters } from "../sanitize.js";
import type { PackageManager } from "../types.js";

// npm has no script shorthand (`npm build` is an error), so only `run` and
// `test` reach scripts. Project-level commands, which imply the repo uses npm:
// https://docs.npmjs.com/cli/v11/commands
const NPM_PROJECT_COMMANDS = [
  "install",
  "i",
  "in",
  "ins",
  "inst",
  "insta",
  "instal",
  "isnt",
  "isnta",
  "isntal",
  "isntall",
  "ci",
  "clean-install",
  "ic",
  "install-clean",
  "isntall-clean",
  "install-test",
  "it",
  "install-ci-test",
  "cit",
  "uninstall",
  "remove",
  "rm",
  "r",
  "un",
  "unlink",
  "update",
  "up",
  "upgrade",
  "udpate",
  "run",
  "run-script",
  "rum",
  "urn",
  "test",
  "t",
  "tst",
  "start",
  "stop",
  "restart",
  "rebuild",
  "rb",
  "prune",
  "dedupe",
  "ddp",
];

// pnpm built-in commands: https://pnpm.io/pnpm-cli and the pages it links.
// `pnpm <name>` runs a script only when <name> is not one of these.
const PNPM_BUILTINS = [
  "add",
  "install",
  "i",
  "update",
  "up",
  "upgrade",
  "remove",
  "rm",
  "uninstall",
  "un",
  "link",
  "ln",
  "unlink",
  "import",
  "rebuild",
  "rb",
  "prune",
  "fetch",
  "install-test",
  "it",
  "patch",
  "patch-commit",
  "patch-remove",
  "dedupe",
  "audit",
  "list",
  "ls",
  "ll",
  "la",
  "outdated",
  "why",
  "licenses",
  "run",
  "run-script",
  "exec",
  "dlx",
  "create",
  "start",
  "test",
  "t",
  "tst",
  "restart",
  "stop",
  "store",
  "root",
  "bin",
  "setup",
  "init",
  "deploy",
  "pack",
  "publish",
  "server",
  "env",
  "config",
  "c",
  "get",
  "set",
  "cat-file",
  "cat-index",
  "find-hash",
  "doctor",
  "self-update",
  "help",
  "recursive",
  "multi",
  "m",
  "approve-builds",
  "ignored-builds",
  "docs",
  "home",
  "owner",
  "view",
  "info",
  "show",
  "whoami",
  "login",
  "logout",
  "adduser",
  "version",
  "search",
  "sbom",
  "completion",
  "unpublish",
  "deprecate",
  "undeprecate",
  "dist-tag",
  "ping",
  "star",
  "stars",
  "unstar",
  "team",
  "token",
  "access",
  "org",
  "profile",
  "hook",
  "bugs",
  "repo",
  "edit",
  "explain",
  "fund",
  "prefix",
  "query",
  "shrinkwrap",
  "pkg",
  "x",
];
const PNPM_PROJECT_COMMANDS = [
  "add",
  "install",
  "i",
  "update",
  "up",
  "upgrade",
  "remove",
  "rm",
  "uninstall",
  "un",
  "import",
  "rebuild",
  "rb",
  "prune",
  "fetch",
  "install-test",
  "it",
  "dedupe",
  "run",
  "run-script",
  "test",
  "t",
  "tst",
  "start",
];

// Yarn built-in commands, Classic and Berry together:
// https://classic.yarnpkg.com/en/docs/cli/ and https://yarnpkg.com/cli
const YARN_BUILTINS = [
  "add",
  "audit",
  "autoclean",
  "bin",
  "cache",
  "check",
  "config",
  "constraints",
  "create",
  "dedupe",
  "dlx",
  "exec",
  "explain",
  "generate-lock-entry",
  "global",
  "help",
  "import",
  "info",
  "init",
  "install",
  "licenses",
  "link",
  "list",
  "login",
  "logout",
  "node",
  "npm",
  "outdated",
  "owner",
  "pack",
  "patch",
  "patch-commit",
  "plugin",
  "policies",
  "publish",
  "rebuild",
  "remove",
  "run",
  "search",
  "set",
  "stage",
  "start",
  "tag",
  "team",
  "test",
  "unlink",
  "unplug",
  "up",
  "upgrade",
  "upgrade-interactive",
  "version",
  "versions",
  "why",
  "workspace",
  "workspaces",
  "sdks",
];
const YARN_PROJECT_COMMANDS = [
  "add",
  "install",
  "remove",
  "up",
  "upgrade",
  "upgrade-interactive",
  "dedupe",
  "rebuild",
  "run",
  "test",
  "start",
  "workspace",
  "workspaces",
];

// Bun: https://bun.sh/docs/cli/run and https://bun.sh/docs/cli/install
// `bun <name>` may run a file or a script, so only `bun run <name>` is read.
const BUN_PROJECT_COMMANDS = ["install", "i", "add", "a", "remove", "rm", "update", "ci", "run"];

// Flags that send a command to another package or directory.
const WORKSPACE_FLAGS = [
  "--filter",
  "-F",
  "-r",
  "--recursive",
  "-w",
  "--workspace",
  "--workspaces",
  "--ws",
  "-ws",
  "-C",
  "--dir",
  "--prefix",
  "--cwd",
];
const GLOBAL_FLAGS = ["-g", "--global", "--location=global"];

// Flags whose value is the next word. Directory and package selectors take a
// value in every manager that has them; a manager that lacks one rejects it,
// so reading it the same way everywhere cannot invent a script name.
const SHARED_VALUE_FLAGS = [
  "--filter",
  "-F",
  "--workspace",
  "-C",
  "--dir",
  "--prefix",
  "--cwd",
  "--loglevel",
  "--registry",
];
const VALUE_FLAGS: Readonly<Record<PackageManager, readonly string[]>> = {
  // npm's -w names a workspace; pnpm's -w is the boolean --workspace-root.
  npm: [...SHARED_VALUE_FLAGS, "-w", "--tag", "--otp", "--location"],
  pnpm: [...SHARED_VALUE_FLAGS, "--reporter", "--workspace-concurrency"],
  yarn: [...SHARED_VALUE_FLAGS, "--mutex", "--network-timeout"],
  bun: SHARED_VALUE_FLAGS,
};

const MANAGERS: readonly PackageManager[] = ["npm", "pnpm", "yarn", "bun"];

export interface ScriptUse {
  readonly scriptName: string;
  readonly workspaceScoped: boolean;
}

export interface ManagerCommand {
  readonly manager: PackageManager;
  /** The command only makes sense in a project that uses this manager. */
  readonly impliesManager: boolean;
  readonly script: ScriptUse | undefined;
}

export function isPackageManager(word: string): word is PackageManager {
  return MANAGERS.some((manager) => manager === word);
}

function flagName(word: string): string {
  const equals = word.indexOf("=");
  return equals === -1 ? word : word.slice(0, equals);
}

const PLACEHOLDER_CHARACTERS = ["<", ">", "$", "{", "}", "[", "]", "`", "*", "?", "/", "\\"];

/** A word that can be a script name, not a placeholder or a file path. */
function isScriptName(word: string | undefined): word is string {
  if (word === undefined || word === "" || word.startsWith("-") || word.includes("..."))
    return false;
  if (hasControlCharacters(word)) return false;
  return !PLACEHOLDER_CHARACTERS.some((character) => word.includes(character));
}

const BUN_FILE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];

interface ParsedArguments {
  readonly positional: readonly string[];
  readonly workspaceScoped: boolean;
  readonly global: boolean;
}

function parseArguments(manager: PackageManager, args: readonly string[]): ParsedArguments {
  const positional: string[] = [];
  let workspaceScoped = false;
  let global = false;
  for (let index = 0; index < args.length; index++) {
    const word = args[index] ?? "";
    if (word === "--") break;
    if (!word.startsWith("-") || word === "-") {
      positional.push(word);
      continue;
    }
    const name = flagName(word);
    if (GLOBAL_FLAGS.includes(word)) global = true;
    // pnpm's -w means the workspace root, which is still another package.json.
    if (WORKSPACE_FLAGS.includes(name)) workspaceScoped = true;
    if (name === word && VALUE_FLAGS[manager].includes(word)) {
      const value = args[index + 1];
      if (word === "--location" && value === "global") global = true;
      index++;
    }
  }
  return { positional, workspaceScoped, global };
}

/** Reads a command whose first word is a package manager; `undefined` for anything else. */
export function readManagerCommand(
  words: readonly string[],
  origin: "fence" | "inline",
): ManagerCommand | undefined {
  const [program, ...args] = words;
  if (program === undefined || !isPackageManager(program)) return undefined;
  const manager = program;
  const parsed = parseArguments(manager, args);
  if (parsed.global) return undefined;
  const [subcommand, second, third] = parsed.positional;
  const scoped = parsed.workspaceScoped;
  const script = (name: string | undefined, workspaceScoped = scoped): ScriptUse | undefined =>
    isScriptName(name) ? { scriptName: name, workspaceScoped } : undefined;
  const result = (impliesManager: boolean, scriptUse?: ScriptUse): ManagerCommand => ({
    manager,
    impliesManager,
    script: scriptUse,
  });

  if (subcommand === undefined) {
    // A bare `yarn` or `pnpm` installs; in running prose it is just a name.
    const installs = manager === "yarn" || manager === "pnpm";
    return installs && origin === "fence" ? result(true) : undefined;
  }

  switch (manager) {
    case "npm":
      if (["run", "run-script", "rum", "urn"].includes(subcommand))
        return result(true, script(second));
      if (["test", "t", "tst"].includes(subcommand)) return result(true, script("test"));
      return NPM_PROJECT_COMMANDS.includes(subcommand) ? result(true) : undefined;
    case "pnpm":
      if (subcommand === "run" || subcommand === "run-script") return result(true, script(second));
      if (["test", "t", "tst"].includes(subcommand)) return result(true, script("test"));
      if (PNPM_BUILTINS.includes(subcommand)) {
        return PNPM_PROJECT_COMMANDS.includes(subcommand) ? result(true) : undefined;
      }
      return isScriptName(subcommand) ? result(true, script(subcommand)) : undefined;
    case "yarn":
      if (subcommand === "run") return result(true, script(second));
      if (subcommand === "test") return result(true, script("test"));
      if (subcommand === "workspace") {
        // `yarn workspace <name> <script>` runs a script in another package.
        return result(
          true,
          third !== undefined && !YARN_BUILTINS.includes(third) ? script(third, true) : undefined,
        );
      }
      if (subcommand === "workspaces") {
        const runIndex = parsed.positional.indexOf("run");
        return result(
          true,
          runIndex === -1 ? undefined : script(parsed.positional[runIndex + 1], true),
        );
      }
      if (YARN_BUILTINS.includes(subcommand)) {
        return YARN_PROJECT_COMMANDS.includes(subcommand) ? result(true) : undefined;
      }
      return isScriptName(subcommand) ? result(true, script(subcommand)) : undefined;
    case "bun":
      if (subcommand === "run") {
        const runsFile =
          second !== undefined &&
          BUN_FILE_EXTENSIONS.some((extension) => second.endsWith(extension));
        return result(true, runsFile ? undefined : script(second));
      }
      return BUN_PROJECT_COMMANDS.includes(subcommand) ? result(true) : undefined;
  }
}
