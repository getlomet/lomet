// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The card commands through a bundled CLI, one test per command group.
// The CLI is bundled the way scripts/build.mjs does it, but into a temp
// directory of this run, so parallel test runs never share an output path. LOMET_HOME and HOME point into a temp dir, so
// the real ~/.lomet is never read or written.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createProject } from "../../src/memory/projects.js";
import { remember } from "../../src/memory/remember.js";
import { openTestStore, typed, value } from "../unit/memory/write-context.js";
import { markEsModuleFolder } from "./module-folder.js";

const outDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-cards-e2e-")));
const bundle = path.join(outDir, "cli.js");
const homes: string[] = [];

beforeAll(async () => {
  markEsModuleFolder(outDir);
  await build({
    entryPoints: [path.resolve("src/cli/main.ts")],
    outfile: bundle,
    platform: "node",
    format: "esm",
    target: "node22",
    bundle: true,
    logLevel: "warning",
    banner: {
      js: [
        'import { createRequire as lometCreateRequire } from "node:module";',
        "const require = lometCreateRequire(import.meta.url);",
      ].join("\n"),
    },
    define: { __LOMET_VERSION__: JSON.stringify("0.0.0-test") },
  });
});

afterAll(() => {
  fs.rmSync(outDir, { recursive: true, force: true });
});

afterEach(() => {
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
});

interface Run {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number | null;
}

interface SpawnOptions {
  /** Piped to stdin, so stdin is never a terminal. */
  readonly input?: string;
  readonly env?: Readonly<Record<string, string>>;
  /** The working folder; the sandbox's home when left out. */
  readonly cwd?: string;
}

type Lomet = ((args: readonly string[], options?: SpawnOptions) => Run) & {
  readonly home: string;
};

function sandbox(): Lomet {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-cards-home-")));
  homes.push(home);
  const env: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    LOMET_HOME: path.join(home, ".lomet"),
    LANG: "en_US.UTF-8",
    ...(process.env.SystemRoot === undefined ? {} : { SystemRoot: process.env.SystemRoot }),
  };
  const run = (args: readonly string[], options: SpawnOptions = {}): Run => {
    const result = spawnSync(process.execPath, [bundle, ...args], {
      cwd: options.cwd ?? home,
      env: { ...env, ...options.env },
      encoding: "utf8",
      input: options.input ?? "",
    });
    return { stdout: result.stdout, stderr: result.stderr, status: result.status };
  };
  return Object.assign(run, { home });
}

/**
 * A card of a project made through the library (making one at the CLI
 * needs a terminal), and the project's folder. A pipe may change a
 * project's card; a card in Me needs a person at the keyboard.
 */
function projectCard(lomet: Lomet, text: string): { readonly id: string; readonly cwd: string } {
  expect(lomet(["list"]).status).toBe(0);
  const cwd = path.join(lomet.home, "work");
  fs.mkdirSync(cwd, { recursive: true });
  const store = openTestStore({ kind: "file", path: path.join(lomet.home, ".lomet", "brain.db") });
  try {
    const projectId = value(
      createProject(store.context, {
        name: "Work",
        secret: false,
        privateWords: [],
        folder: fs.realpathSync.native(cwd),
      }),
    ).id;
    return { id: value(remember(store.context, typed(text, { projectId }))).factId, cwd };
  } finally {
    store.close();
  }
}

// `lomet remember` in a pipe prints one key=value line (`card=<id>`).
const ID = /(?:(?:card|rule) |card=)([0-9A-HJKMNP-TV-Z]{26})/u;
const UNDO = /lomet undo ([0-9A-HJKMNP-TV-Z]{26})/u;

function match(pattern: RegExp, run: Run): string {
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
  const found = pattern.exec(run.stdout)?.[1];
  if (found === undefined) throw new Error(`no match in:\n${run.stdout}`);
  return found;
}

describe("card commands (e2e)", () => {
  it("remembers, lists, shows and lists rules", () => {
    const lomet = sandbox();
    const card = match(ID, lomet(["remember", "This repo is on pnpm"]));
    const rule = match(ID, lomet(["remember", "--kind", "rule", "Never push to main"]));

    const list = lomet(["list"]);
    expect(list.status).toBe(0);
    // Saved from a pipe, so the AI is told no one checked it.
    expect(list.stdout).toContain(
      `${card}  current    fact       This repo is on pnpm [unconfirmed]\n`,
    );
    expect(list.stdout).toContain(`${rule}  pending    rule       Never push to main\n`);

    // Saved from a pipe, so never "typed by you".
    const show = lomet(["show", card]);
    expect(show.stdout).toContain("  Source:      Added by AI. It came from a pipe or script.\n");
    expect(show.stdout).not.toContain("typed by you");
    expect(show.stdout).not.toContain("  From:");
    expect(show.stdout).toMatch(/ {2}First seen: {2}\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\n/u);

    expect(lomet(["rules"]).stdout).toContain(
      `Waiting for your approval (the AI cannot see these):\n  ${rule}  Never push to main\n`,
    );
  });

  it("pins, pauses, resumes, edits and rejects, and approves only at a keyboard", () => {
    const lomet = sandbox();
    const card = match(ID, lomet(["remember", "The main branch is protected"]));
    // Changing a card in Me needs a person at the keyboard.
    for (const command of ["pin", "pause", "resume", "unpin"]) {
      expect(lomet([command, card])).toEqual({
        stdout: "",
        stderr: `refused=needs-keyboard command=${command} card=${card} layer=me\n`,
        status: 1,
      });
    }
    expect(lomet(["edit", card, "The main branch is open"])).toEqual({
      stdout: "",
      stderr: `refused=needs-keyboard command=edit card=${card} layer=me\n`,
      status: 1,
    });
    expect(lomet(["show", card]).stdout).toContain("  Text:        The main branch is protected\n");

    // A project's card is paused and resumed from a pipe as before; a pin
    // or unpin, and an edit of a card the user saved, only at the keyboard.
    const { id: typedId, cwd } = projectCard(lomet, "Captions are in Thai");
    for (const command of ["pin", "unpin"]) {
      expect(lomet([command, typedId], { cwd })).toEqual({
        stdout: "",
        stderr: `refused=needs-keyboard command=${command} card=${typedId}\n`,
        status: 1,
      });
    }
    expect(lomet(["show", typedId], { cwd }).stdout).toContain("  Pinned:      no\n");
    match(UNDO, lomet(["pause", typedId], { cwd }));
    expect(lomet(["show", typedId], { cwd }).stdout).toContain("  AI:          cannot see it\n");
    match(UNDO, lomet(["resume", typedId], { cwd }));
    expect(lomet(["edit", typedId, "Captions are in English"], { cwd })).toEqual({
      stdout: "",
      stderr: `refused=needs-keyboard command=edit card=${typedId} added-by=user\n`,
      status: 1,
    });
    const piped = match(ID, lomet(["remember", "Subtitles are in Thai"], { cwd }));
    match(UNDO, lomet(["edit", piped, "Subtitles are in Thai and English"], { cwd }));
    expect(lomet(["show", piped], { cwd }).stdout).toContain(
      "  Text:        Subtitles are in Thai and English\n",
    );

    // An approval needs a person at the keyboard (memory-design section
    // 10); approving at a real terminal is in lessons-pty.test.ts.
    const rule = match(ID, lomet(["remember", "--kind", "rule", "Squash merges"]));
    const refused = `Approving needs you at the keyboard. Nothing was approved.\n   Run this in a terminal: lomet approve ${rule}\n`;
    expect(lomet(["approve", rule])).toEqual({ stdout: "", stderr: refused, status: 1 });
    expect(lomet(["approve", rule], { env: { CLAUDECODE: "1" } })).toEqual({
      stdout: "",
      stderr: refused,
      status: 1,
    });
    expect(lomet(["show", rule]).stdout).toContain("  Status:      pending\n");
    match(UNDO, lomet(["reject", rule]));
  });

  it("undoes the last change and a change by id", () => {
    const lomet = sandbox();
    // A project's card a pipe saved: undoing a change to a card in Me, or
    // editing a card the user saved, needs the keyboard.
    const { cwd } = projectCard(lomet, "Captions are in Thai");
    const card = match(ID, lomet(["remember", "The repo is on pnpm"], { cwd }));
    const pauseOp = match(UNDO, lomet(["pause", card], { cwd }));
    match(UNDO, lomet(["edit", card, "The repo is on yarn"], { cwd }));
    expect(lomet(["undo"], { cwd }).stdout).toMatch(/^Undid the edit of card /u);
    expect(lomet(["show", card], { cwd }).stdout).toContain("  Text:        The repo is on pnpm\n");
    // Undoing the pause would make the card current again: an approval,
    // so a pipe is refused and the card stays set aside.
    expect(lomet(["undo", pauseOp], { cwd })).toEqual({
      stdout: "",
      stderr: `refused=needs-keyboard command=undo change=${pauseOp} card=${card}\n`,
      status: 1,
    });
    expect(lomet(["show", card], { cwd }).stdout).toContain("  AI:          cannot see it\n");
  });

  // A real terminal cannot be opened here on every CI OS without a native
  // dependency, so the confirm that deletes, and the bytes left on disk, are
  // tested through runCli with an injected terminal in
  // test/unit/cli/memory-commands.test.ts.
  it("prints a code but refuses to confirm from a process without a terminal, as an AI tool runs it", () => {
    const lomet = sandbox();
    // A project's card: deleting a card in Me is refused at the first step
    // without a person at the keyboard.
    const { id: card, cwd } = projectCard(lomet, "My PIN note 4321");

    const plan = lomet(["delete", card], { cwd });
    expect(plan.status).toBe(0);
    expect(plan.stderr).toBe("");
    expect(plan.stdout).toContain(
      `To delete, run this yourself in a terminal, then type the codes when asked:\n  lomet delete ${card} --confirm\n`,
    );
    const code = /^Delete code: ([A-Z0-9]{6})\. /mu.exec(plan.stdout)?.[1];
    if (code === undefined) throw new Error(plan.stdout);

    const typeIt = `Run \`lomet delete ${card} --confirm\`, then type the codes.\n`;
    expect(lomet(["delete", card, "--confirm"], { input: `${code}\n` })).toEqual({
      stdout: "",
      stderr: `lomet: a delete is confirmed only in a terminal. Nothing was deleted.\n${typeIt}`,
      status: 1,
    });
    expect(
      lomet(["delete", card, "--confirm"], { input: `${code}\n`, env: { CLAUDECODE: "1" } }),
    ).toEqual({
      stdout: "",
      stderr: `lomet: a delete is confirmed only in a terminal. Nothing was deleted.\nIt looks like an AI tool ran this command.\n${typeIt}`,
      status: 1,
    });
    expect(
      lomet(["delete", card, "--confirm"], {
        input: `${code}\n`,
        env: { CLAUDE_CODE_CHILD_SESSION: "1" },
      }).stderr,
    ).toBe(
      `lomet: cannot confirm a delete in a Claude Code session. Nothing was deleted.\n${typeIt}`,
    );

    const inArgv = lomet(["delete", card, "--confirm", code]);
    expect(inArgv.status).toBe(2);
    expect(inArgv.stderr).not.toContain(code);
    expect(lomet(["show", card], { cwd }).status).toBe(0);
  });

  it("refuses a card command with a missing id as a usage error", () => {
    const lomet = sandbox();
    expect(lomet(["show"])).toEqual({
      stdout: "",
      stderr:
        "lomet: `lomet show` needs a card id.\nRun `lomet list` to see your cards and their ids.\n",
      status: 2,
    });
  });
});
