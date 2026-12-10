// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet project` and `lomet now` (docs/memory-design.md section 9), through
// runCli on a real brain.db and real folders. The copy is compared as exact strings in every
// state: a known project, a secret one, unknown, none yet, an empty Me, the
// one line of a pipe, and each error.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli, type CliOutput } from "../../../src/cli/app.js";
import { parseCommandLine } from "../../../src/cli/args.js";
import { homeShortened } from "../../../src/cli/project-commands.js";
import type { ConfirmAction } from "../../../src/cli/terminal-gate.js";
import { hasControlCharacters } from "../../../src/core/sanitize.js";
import { createUlidFactory } from "../../../src/core/ulid.js";
import { openDataFs } from "../../../src/fs/data-fs.js";
import { createProject, listProjects, type Project } from "../../../src/memory/projects.js";
import { remember, type WriteContext } from "../../../src/memory/remember.js";
import {
  HELP_NOW,
  HELP_PRIVACY,
  HELP_PROJECT,
  HELP_REVIEW,
  confirmCodePrompt,
  confirmRefusalLines,
  helpText,
  lessonTextProblemLines,
  nowLines,
  nowQuietLine,
  projectCreatedLines,
  projectEnvSecretOutsideLines,
  projectEnvUnknownLines,
  projectListLines,
  projectMadeNotSecretLines,
  projectMadeSecretLines,
  projectMakeSecretKeyAgainPrompt,
  projectNamePrompt,
  projectPrivateWordsPrompt,
  projectRefusalLines,
  projectSecretPrompt,
  reviewEditPrompt,
  reviewFeedbackLines,
  reviewNeedsKeyboardLines,
  reviewSummaryLines,
} from "../../../src/messages.js";
import type { Environment } from "../../../src/output/env.js";
import { openBrainDatabase } from "../../../src/store/db.js";
import { inferred, typed, value } from "../memory/write-context.js";
import { icuSegmenter } from "../search/test-segmenter.js";
import { sqlite } from "../store/sqlite.js";

const NOW = new Date("2026-12-05T09:00:00.000Z");

/** One of every confirm code action, for the copy checks. */
const PREVIEW = {
  id: "01J0000000000000000000000A",
  moment: "now",
  kind: "rule",
  status: "pending",
  pinned: false,
  text: "Never push to main",
} as const;
const CONFIRM_ACTIONS: readonly ConfirmAction[] = [
  { kind: "approve", id: PREVIEW.id, card: PREVIEW },
  { kind: "ask-yes", id: PREVIEW.id, card: PREVIEW },
  { kind: "pin", id: PREVIEW.id, card: { ...PREVIEW, text: "x ".repeat(400) } },
  { kind: "unpin", id: PREVIEW.id, card: { ...PREVIEW, pinned: true } },
  { kind: "edit", id: PREVIEW.id, card: { ...PREVIEW, moment: "after" } },
  { kind: "review" },
  {
    kind: "undo",
    opId: "01J0000000000000000000000B",
    cards: [{ ...PREVIEW, moment: "after", text: "x ".repeat(400) }],
  },
  { kind: "not-secret", name: "A" },
  { kind: "list-all" },
  { kind: "show-elsewhere", id: "01J0000000000000000000000A" },
];
const onWindows = process.platform === "win32";

let base: string;
let homeDir: string;
let dataDir: string;
let work: string;
let seed = 0;
const randomBytes = (length: number): Uint8Array =>
  Uint8Array.from({ length }, (_, index) => (seed++ + index) % 256);

beforeEach(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-project-")));
  homeDir = path.join(base, "home");
  dataDir = path.join(homeDir, ".lomet");
  work = path.join(homeDir, "Work");
  fs.mkdirSync(work, { recursive: true });
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

/** A folder under ~/Work, made on disk. */
function folder(name: string): string {
  const made = path.join(work, name);
  fs.mkdirSync(made, { recursive: true });
  return made;
}

interface RunOptions {
  readonly cwd?: string;
  /** stdin and stdout are terminals. */
  readonly tty?: boolean;
  readonly env?: Readonly<Record<string, string>>;
  /** The lines a person types at the questions; the end of input after them. */
  readonly answers?: readonly string[];
}

interface Run extends CliOutput {
  /** What was printed and typed at the terminal, in order, then stdout. */
  readonly transcript: string;
  readonly prompts: readonly string[];
}

function run(argv: readonly string[], options: RunOptions = {}): Run {
  const tty = options.tty === true;
  const answers = [...(options.answers ?? [])];
  const prompts: string[] = [];
  let typed = "";
  const environment: Environment = {
    env: { LOMET_HOME: dataDir, ...options.env },
    isTTY: tty,
    isStdinTTY: tty,
    columns: tty ? 80 : undefined,
    platform: process.platform,
    homeDir,
    ...(tty
      ? {
          ask: (prompt: string): string | undefined => {
            prompts.push(prompt);
            const answer = answers.shift();
            typed += prompt + (answer === undefined ? "" : `${answer}\n`);
            return answer;
          },
        }
      : {}),
  };
  const output = runCli({
    argv,
    environment,
    cwd: options.cwd ?? work,
    today: "2026-12-05",
    now: () => NOW,
    invocation: { nodePath: "/usr/bin/node", cliPath: "/opt/lomet/dist/cli.js" },
    memory: { sqlite, timeZone: "UTC", randomBytes, segmenter: icuSegmenter },
  });
  return { ...output, prompts, transcript: typed + output.stdout };
}

/** `run` with stdin and stdout a terminal: making a project needs a person at the keyboard. */
function runAtKeyboard(argv: readonly string[], options: RunOptions = {}): Run {
  return run(argv, { tty: true, ...options });
}

/** Runs `work` on the brain.db in the data dir, as another process would. */
function withStore<T>(use: (context: WriteContext) => T): T {
  const dataFs = openDataFs(dataDir, process.platform);
  if (dataFs.kind !== "ok") throw new Error("data dir");
  const opened = openBrainDatabase(sqlite, dataFs.value);
  if (opened.kind !== "ok") throw new Error(`open failed: ${JSON.stringify(opened)}`);
  const nowMs = (): number => NOW.getTime();
  try {
    return use({
      database: opened.value,
      nowMs,
      newId: createUlidFactory({ nowMs, randomBytes }),
      segmenter: icuSegmenter,
    });
  } finally {
    opened.value.close();
  }
}

function project(name: string, options: { secret?: boolean; folder?: string } = {}): Project {
  return withStore((context) =>
    value(
      createProject(context, {
        name,
        secret: options.secret === true,
        privateWords: [],
        folder: options.folder ?? folder(name.toLowerCase().replaceAll(" ", "-")),
      }),
    ),
  );
}

function cards(count: number, projectId: string | null, label = "card"): void {
  withStore((context) => {
    for (let index = 0; index < count; index++) {
      value(
        remember(
          context,
          typed(`${label} ${String(index)} of ${projectId ?? "me"}`, { projectId }),
        ),
      );
    }
  });
}

function projects(): readonly Project[] {
  return withStore((context) => listProjects(context.database));
}

function lines(...text: readonly string[]): string {
  return `${text.join("\n")}\n`;
}

describe("lomet now in a terminal", () => {
  it("shows the project of the folder, what the AI sees, and what it cannot", () => {
    const client = project("MV Client A");
    project("Reel Coffee Shop");
    project("Wedding B", { secret: true });
    cards(24, null);
    cards(18, client.id);

    const output = run(["now"], { tty: true, cwd: client.folder ?? "" });

    expect(output).toMatchObject({ stderr: "", exitCode: 0 });
    expect(output.stdout).toBe(
      lines(
        `Project: MV Client A  (from folder ${path.join("~", "Work", "mv-client-a")})`,
        "AI sees: 24 cards from Me, 18 from MV Client A",
        "AI can't see: 2 other projects (1 secret)",
      ),
    );
  });

  it("marks a secret project, and counts the other secret projects only", () => {
    project("MV Client A");
    const wedding = project("Wedding B", { secret: true });
    project("Wedding C", { secret: true });
    cards(2, null);
    cards(9, wedding.id);

    const output = run(["now"], { tty: true, cwd: wedding.folder ?? "" });

    expect(output.stdout).toBe(
      lines(
        `Project: Wedding B [secret]  (from folder ${path.join("~", "Work", "wedding-b")})`,
        "AI sees: 2 cards from Me, 9 from Wedding B",
        "AI can't see: 2 other projects (1 secret)",
      ),
    );
  });

  it("finds the project from a folder inside it, and shows the project's own folder", () => {
    const client = project("MV Client A");
    const inner = path.join(client.folder ?? "", "footage", "day-2");
    fs.mkdirSync(inner, { recursive: true });
    cards(1, null);
    cards(1, client.id);

    expect(run(["now"], { tty: true, cwd: inner }).stdout).toBe(
      lines(
        `Project: MV Client A  (from folder ${path.join("~", "Work", "mv-client-a")})`,
        "AI sees: 1 card from Me, 1 from MV Client A",
        "AI can't see: nothing else yet",
      ),
    );
  });

  it("says one other project in the singular, and leaves out the secret note when none is secret", () => {
    const client = project("MV Client A");
    project("Reel Coffee Shop");
    cards(3, null);
    cards(2, client.id);

    expect(run(["now"], { tty: true, cwd: client.folder ?? "" }).stdout).toContain(
      "AI can't see: 1 other project\n",
    );
  });

  it("says no cards where a side is empty, and no cards yet when both are", () => {
    const client = project("MV Client A");
    const seen = (): string | undefined =>
      run(["now"], { tty: true, cwd: client.folder ?? "" }).stdout.split("\n")[1];

    expect(seen()).toBe("AI sees: no cards yet");
    cards(2, client.id);
    expect(seen()).toBe("AI sees: no cards from Me, 2 from MV Client A");
  });

  it("says no cards from the project when only Me has cards", () => {
    const client = project("MV Client A");
    cards(2, null);

    expect(run(["now"], { tty: true, cwd: client.folder ?? "" }).stdout.split("\n")[1]).toBe(
      "AI sees: 2 cards from Me, no cards from MV Client A",
    );
  });

  it("counts only the cards the AI can see", () => {
    const client = project("MV Client A");
    cards(1, null);
    withStore((context) => {
      value(remember(context, inferred("a guess about me", { projectId: null })));
      value(remember(context, inferred("a guess about the client", { projectId: client.id })));
    });

    expect(run(["now"], { tty: true, cwd: client.folder ?? "" }).stdout.split("\n")[1]).toBe(
      "AI sees: 1 card from Me, no cards from MV Client A",
    );
  });

  it("says it is not sure which project this is, and how to pick one", () => {
    project("Wedding B", { secret: true });
    project("MV Client A");
    project("Reel Coffee Shop");
    cards(24, null);

    const output = run(["now"], { tty: true });

    expect(output).toMatchObject({ stderr: "", exitCode: 0 });
    expect(output.stdout).toBe(
      lines(
        "Project: not sure which project this is",
        "AI sees: 24 cards from Me only",
        "AI can't see: any of your 3 projects (1 secret)",
        "   To pick one, open your work folder and run lomet now again,",
        '   or run: lomet now --project "MV Client A"',
        "   What the AI saves here goes to Me, which every project shares.",
      ),
    );
  });

  it("says how many projects' saved folders are missing, since this may be one moved", () => {
    const moved = folder("moved-away");
    project("Wedding B", { secret: true, folder: moved });
    project("MV Client A");
    fs.rmdirSync(moved);

    const shown = run(["now"], { tty: true }).stdout;
    expect(shown).toContain(
      lines(
        "   What the AI saves here goes to Me, which every project shares.",
        "   1 project's folder is missing. See which: lomet doctor",
      ),
    );
    // Without a person at the keyboard a secret project is not counted.
    expect(run(["now"], { tty: false }).stdout).not.toContain("missing");
  });

  it.each([
    ["a command substitution", "$(touch pwned)"],
    ["backticks", "a `touch pwned` b"],
    ["a double quote", 'The "Big" One'],
    ["a backslash", "back\\slash"],
    ["a history mark", "Wow!"],
    ["a cmd.exe variable", "%TEMP%"],
  ])("does not put a name with %s into the command to copy", (_what, name) => {
    project(name, { folder: folder("odd-name") });

    const pick = run(["now"], { tty: true })
      .stdout.split("\n")
      .find((line) => line.startsWith("   or run:"));

    expect(pick).toBe('   or run: lomet now --project "<name>"');
  });

  it("does not show a project's cards while the project is unknown", () => {
    const client = project("MV Client A");
    cards(5, client.id);

    expect(run(["now"], { tty: true }).stdout).toBe(
      lines(
        "Project: not sure which project this is",
        "AI sees: no cards yet",
        "AI can't see: your 1 project",
        "   To pick one, open your work folder and run lomet now again,",
        '   or run: lomet now --project "MV Client A"',
        "   What the AI saves here goes to Me, which every project shares.",
      ),
    );
  });

  it("says there is no project yet, and how to make the first", () => {
    cards(24, null);

    expect(run(["now"], { tty: true })).toEqual(
      expect.objectContaining({
        stdout: lines(
          "Project: none yet",
          "AI sees: 24 cards from Me",
          "AI can't see: nothing else yet",
          "   To make your first project, go to your work folder and run: lomet project",
        ),
        stderr: "",
        exitCode: 0,
      }),
    );
  });

  it("says no cards yet on an empty memory, with no hint about an import that does not exist", () => {
    const output = run(["now"], { tty: true });

    expect(output.stdout).toBe(
      lines(
        "Project: none yet",
        "AI sees: no cards yet",
        "AI can't see: nothing else yet",
        "   To make your first project, go to your work folder and run: lomet project",
      ),
    );
    expect(output.stdout).not.toContain("lomet import");
  });

  it("takes --project before the folder and says so", () => {
    const client = project("MV Client A");
    const coffee = project("Reel Coffee Shop");
    cards(1, null);
    cards(4, coffee.id);

    const output = run(["now", "--project", "reel coffee shop"], {
      tty: true,
      cwd: client.folder ?? "",
    });

    expect(output.stdout).toBe(
      lines(
        "Project: Reel Coffee Shop  (from --project)",
        "AI sees: 1 card from Me, 4 from Reel Coffee Shop",
        "AI can't see: 1 other project",
      ),
    );
  });

  it("takes LOMET_PROJECT before the folder and says so", () => {
    const client = project("MV Client A");
    project("Reel Coffee Shop");
    cards(1, null);

    const output = run(["now"], {
      tty: true,
      cwd: client.folder ?? "",
      env: { LOMET_PROJECT: "Reel Coffee Shop" },
    });

    expect(output.stderr).toBe("");
    expect(output.stdout.split("\n")[0]).toBe("Project: Reel Coffee Shop  (from LOMET_PROJECT)");
  });

  it("takes a secret project from LOMET_PROJECT only inside its folder", () => {
    const client = project("MV Client A");
    const wedding = project("Wedding B", { secret: true });

    const inside = run(["now"], {
      tty: true,
      cwd: wedding.folder ?? "",
      env: { LOMET_PROJECT: "Wedding B" },
    });
    expect(inside.stderr).toBe("");
    expect(inside.stdout.split("\n")[0]).toBe("Project: Wedding B [secret]  (from LOMET_PROJECT)");

    const outside = run(["now"], {
      tty: true,
      cwd: client.folder ?? "",
      env: { LOMET_PROJECT: "Wedding B" },
    });
    expect(outside.stderr).toBe(
      lines(
        'LOMET_PROJECT is set to "Wedding B", a secret project, but this folder is outside it.',
        "   AI can still see cards from Me only.",
        "   Open the project's folder, or see your projects: lomet project list",
      ),
    );
    expect(outside.stdout.split("\n")[0]).toBe("Project: not sure which project this is");
  });

  it("says no more in a pipe than for a name that is no project", () => {
    const client = project("MV Client A");
    project("Wedding B", { secret: true });

    const secret = run(["now"], { cwd: client.folder ?? "", env: { LOMET_PROJECT: "Wedding B" } });
    const missing = run(["now"], { cwd: client.folder ?? "", env: { LOMET_PROJECT: "Wedding C" } });

    expect(secret.stderr).toBe(missing.stderr.replace('"Wedding C"', '"Wedding B"'));
    expect(secret.stdout).toBe(missing.stdout);
    expect(secret.stdout).toBe(
      "project=none source=unknown me=0 project_cards=0 hidden=1 added_by_ai=0 waiting=0\n",
    );
  });

  it("does not name a secret project given to --project from outside its folder in a pipe", () => {
    const client = project("MV Client A");
    project("Wedding B", { secret: true });

    expect(run(["now", "--project", "Wedding B"], { cwd: client.folder ?? "" })).toEqual(
      expect.objectContaining({
        stdout: "",
        stderr: lines(
          'There\'s no project called "Wedding B".',
          "   See your projects: lomet project list",
        ),
        exitCode: 1,
      }),
    );
    // At a terminal a person may look at any project.
    expect(
      run(["now", "--project", "Wedding B"], { tty: true, cwd: client.folder ?? "" }).stdout,
    ).toContain("Project: Wedding B [secret]  (from --project)");
  });
});

describe("lomet now when the name is wrong", () => {
  it("refuses a --project name that is no project and lists the projects", () => {
    project("Wedding B");
    project("MV Client A");
    project("Reel Coffee Shop");

    expect(run(["now", "--project", "mv client"], { tty: true })).toEqual(
      expect.objectContaining({
        stdout: "",
        stderr: lines(
          'There\'s no project called "mv client".',
          "   Your projects: MV Client A, Reel Coffee Shop, Wedding B",
        ),
        exitCode: 1,
      }),
    );
  });

  it("points to lomet project at a terminal when there is no project to list", () => {
    expect(run(["now", "--project", "anything"], { tty: true }).stderr).toBe(
      lines(
        'There\'s no project called "anything".',
        "   To make your first project, go to your work folder and run: lomet project",
      ),
    );
  });

  it("names and counts no project in a pipe, whatever there is", () => {
    const refusal = lines(
      'There\'s no project called "anything".',
      "   See your projects: lomet project list",
    );
    expect(run(["now", "--project", "anything"]).stderr).toBe(refusal);
    project("MV Client A");
    project("Wedding B", { secret: true });
    expect(run(["now", "--project", "anything"]).stderr).toBe(refusal);
  });

  it("warns on stderr and uses Me only when LOMET_PROJECT names no project", () => {
    const client = project("MV Client A");
    cards(2, null);
    cards(3, client.id);

    const output = run(["now"], {
      tty: true,
      cwd: client.folder ?? "",
      env: { LOMET_PROJECT: "old-job" },
    });

    // A warning, not a failure: the folder is not tried, and the exit code is 0.
    expect(output.exitCode).toBe(0);
    expect(output.stderr).toBe(
      lines(
        'LOMET_PROJECT is set to "old-job", but there\'s no project with that name.',
        "   AI can still see cards from Me only.",
        "   Fix the name, or see your projects: lomet project list",
      ),
    );
    expect(output.stdout).toBe(
      lines(
        "Project: not sure which project this is",
        "AI sees: 2 cards from Me only",
        "AI can't see: your 1 project",
        "   To pick one, open your work folder and run lomet now again,",
        '   or run: lomet now --project "MV Client A"',
      ),
    );
  });
});

describe("lomet now in a pipe or with --quiet", () => {
  it("prints one line of key=value pairs for a known project", () => {
    const client = project("MV Client A");
    project("Reel Coffee Shop");
    project("Wedding B", { secret: true });
    cards(24, null);
    cards(18, client.id);

    expect(run(["now"], { cwd: client.folder ?? "" })).toEqual(
      expect.objectContaining({
        stdout:
          'project="MV Client A" source=folder me=24 project_cards=18 hidden=1 added_by_ai=0 waiting=0\n',
        stderr: "",
        exitCode: 0,
      }),
    );
  });

  it("prints the same line in a terminal with --quiet", () => {
    const client = project("MV Client A");
    cards(1, null);

    expect(run(["now", "--quiet"], { tty: true, cwd: client.folder ?? "" }).stdout).toBe(
      'project="MV Client A" source=folder me=1 project_cards=0 hidden=0 hidden_secret=0 added_by_ai=0 waiting=0\n',
    );
  });

  it("names the source: flag, env or unknown", () => {
    const client = project("MV Client A");
    const wedding = project("Wedding B", { secret: true });
    cards(24, null);

    expect(run(["now", "--project", "MV Client A"], { cwd: client.folder ?? "" }).stdout).toBe(
      'project="MV Client A" source=flag me=24 project_cards=0 hidden=0 added_by_ai=0 waiting=0\n',
    );
    // A secret project is taken from LOMET_PROJECT inside its own folder.
    expect(
      run(["now"], { cwd: wedding.folder ?? "", env: { LOMET_PROJECT: "wedding b" } }).stdout,
    ).toBe(
      'project="Wedding B" source=env me=24 project_cards=0 hidden=1 added_by_ai=0 waiting=0\n',
    );
    expect(run(["now"]).stdout).toBe(
      "project=none source=unknown me=24 project_cards=0 hidden=1 added_by_ai=0 waiting=0\n",
    );
  });

  it("takes no project by name from outside its folder in a pipe, secret or not", () => {
    const client = project("MV Client A");
    project("Wedding B", { secret: true });
    cards(2, null);
    const meOnly =
      "project=none source=unknown me=2 project_cards=0 hidden=1 added_by_ai=0 waiting=0\n";

    // LOMET_PROJECT from another folder: Me only, with the words of a name that is no project.
    const piped = run(["now"], { env: { LOMET_PROJECT: "MV Client A" } });
    expect(piped.stdout).toBe(meOnly);
    expect(piped.stderr).toContain('LOMET_PROJECT is set to "MV Client A"');
    expect(piped.stderr).toBe(
      run(["now"], { env: { LOMET_PROJECT: "Wedding B" } }).stderr.replace(
        '"Wedding B"',
        '"MV Client A"',
      ),
    );
    // --project from another folder is refused as a name that is no project.
    const flagged = run(["now", "--project", "MV Client A"]);
    expect([flagged.stdout, flagged.exitCode]).toEqual(["", 1]);
    expect(flagged.stderr).toContain(`There's no project called "MV Client A"`);
    // Inside its folder, and with a person at the keyboard anywhere, the name works.
    expect(
      run(["now", "--quiet"], { cwd: client.folder ?? "", env: { LOMET_PROJECT: "MV Client A" } })
        .stdout,
    ).toContain('project="MV Client A" source=env');
    expect(run(["now", "--project", "MV Client A", "--quiet"], { tty: true }).stdout).toContain(
      'project="MV Client A" source=flag',
    );
    // CLAUDECODE=1 under a terminal is no person at the keyboard.
    expect(
      run(["now", "--project", "MV Client A"], { tty: true, env: { CLAUDECODE: "1" } }).exitCode,
    ).toBe(1);
  });

  it("names no secret project as the --project example without a person at the keyboard", () => {
    project("Wedding B", { secret: true });
    expect(run(["now"], { tty: true }).stdout).toContain("lomet now --project");
    const underClaude = run(["now"], { tty: true, env: { CLAUDECODE: "1" } }).stdout;
    // Only a secret project: the line of a memory with no project at all.
    expect(underClaude).toBe(
      "project=none source=unknown me=0 project_cards=0 hidden=0 added_by_ai=0 waiting=0\n",
    );
  });

  it("prints project=none with nothing hidden when there is no project", () => {
    expect(run(["now"]).stdout).toBe(
      "project=none source=unknown me=0 project_cards=0 hidden=0 added_by_ai=0 waiting=0\n",
    );
    expect(run(["now", "--quiet"], { tty: true }).stdout).toBe(
      "project=none source=unknown me=0 project_cards=0 hidden=0 hidden_secret=0 added_by_ai=0 waiting=0\n",
    );
  });

  it("quotes the name as JSON, so a project named none or with quotes reads apart", () => {
    const quoted = project('The "Big" One', { folder: folder("big") });
    const none = project("none", { folder: folder("none") });

    expect(run(["now"], { cwd: quoted.folder ?? "" }).stdout).toContain(
      'project="The \\"Big\\" One" source=folder',
    );
    expect(run(["now"], { cwd: none.folder ?? "" }).stdout).toContain(
      'project="none" source=folder',
    );
  });

  it("still warns on stderr about LOMET_PROJECT, with the line on stdout", () => {
    const output = run(["now"], { env: { LOMET_PROJECT: "old-job" } });

    expect(output.stdout).toBe(
      "project=none source=unknown me=0 project_cards=0 hidden=0 added_by_ai=0 waiting=0\n",
    );
    expect(output.stderr).toContain('LOMET_PROJECT is set to "old-job"');
  });
});

describe("lomet project create", () => {
  it("makes a project in the current folder and prints what it is", () => {
    const here = folder("mv-client-a");

    const output = runAtKeyboard(
      ["project", "create", "MV Client A", "--private", "Client A, Somchai,ABC Studio"],
      { cwd: here },
    );

    expect(output).toEqual(
      expect.objectContaining({
        stdout: lines(
          "Done. MV Client A is ready.",
          "   Lessons from it can go to Me, but only after you approve them.",
          "   Private words: 4 (the project name is always included)",
          "   See what AI sees now: lomet now",
        ),
        stderr: "",
        exitCode: 0,
      }),
    );
    expect(projects()).toMatchObject([
      {
        name: "MV Client A",
        secret: false,
        privateTerms: ["MV Client A", "Client A", "Somchai", "ABC Studio"],
        folder: here,
      },
    ]);
  });

  it("writes a project_create op by the user with the project", () => {
    runAtKeyboard(["project", "create", "MV Client A"], { cwd: folder("mv-client-a") });
    const [made] = projects();

    expect(
      withStore((context) =>
        context.database.all("SELECT actor, type, fact_id, after_json FROM ops"),
      ),
    ).toEqual([
      { actor: "user", type: "project_create", fact_id: null, after_json: JSON.stringify(made) },
    ]);
  });

  it("counts the name alone when no private words are given", () => {
    expect(runAtKeyboard(["project", "create", "Solo"], { cwd: folder("solo") }).stdout).toContain(
      "   Private words: 1 (the project name is always included)\n",
    );
  });

  it("makes a secret project, which keeps no private words but its name", () => {
    const output = runAtKeyboard(
      ["project", "create", "Wedding B", "--secret", "--private", "Ploy, a"],
      {
        cwd: folder("wedding-b"),
      },
    );

    expect(output.stdout).toBe(
      lines(
        "Done. Wedding B is ready [secret].",
        "   Nothing from it goes to Me, and AI in other projects can't see it.",
        "   See what AI sees now: lomet now",
      ),
    );
    expect(projects()).toMatchObject([{ secret: true, privateTerms: ["Wedding B"] }]);
  });

  it("takes the folder from --folder, as its real path", () => {
    const target = folder("elsewhere");

    runAtKeyboard(["project", "create", "Elsewhere", "--folder", path.join("Work", "elsewhere")], {
      cwd: homeDir,
    });

    expect(projects()).toMatchObject([{ folder: target }]);
  });

  it.skipIf(onWindows)("stores the real path of a folder reached through a link", () => {
    const target = folder("real-job");
    const link = path.join(work, "linked-job");
    fs.symlinkSync(target, link);

    runAtKeyboard(["project", "create", "Linked"], { cwd: link });

    expect(projects()).toMatchObject([{ folder: target }]);
    // The same folder by its other name is the same project.
    expect(run(["now"], { cwd: target }).stdout).toContain('project="Linked" source=folder');
  });

  it("refuses a name that is taken, whatever the case, and changes nothing", () => {
    project("MV Client A");

    expect(runAtKeyboard(["project", "create", "mv client a"], { cwd: folder("second") })).toEqual(
      expect.objectContaining({
        stdout: "",
        stderr: lines(
          'A project named "MV Client A" already exists.',
          "   Pick another name, or see your projects: lomet project list",
        ),
        exitCode: 1,
      }),
    );
    expect(projects()).toHaveLength(1);
  });

  it("refuses a folder that already belongs to a project", () => {
    const client = project("MV Client A");

    expect(runAtKeyboard(["project", "create", "Another"], { cwd: client.folder ?? "" })).toEqual(
      expect.objectContaining({
        stdout: "",
        stderr: lines(
          "This folder already belongs to MV Client A. Nothing changed.",
          "   See what AI sees: lomet now",
        ),
        exitCode: 1,
      }),
    );
    expect(projects()).toHaveLength(1);
  });

  it.each([
    ["no name", ["project", "create"]],
    ["an empty name", ["project", "create", ""]],
    ["a blank name", ["project", "create", "   "]],
  ])("refuses %s, with or without a person at the keyboard", (_name, argv) => {
    const refused = {
      stdout: "",
      stderr: lines("A project needs a name.", '   Give it a name: lomet project create "<name>"'),
      exitCode: 1,
    };
    expect(runAtKeyboard(argv)).toMatchObject(refused);
    // The missing name is said before the keyboard is asked for.
    expect(run(argv)).toMatchObject(refused);
    expect(fs.existsSync(path.join(dataDir, "brain.db"))).toBe(false);
  });

  it("refuses a private word of one character and names it", () => {
    expect(runAtKeyboard(["project", "create", "MV Client A", "--private", "Somchai, a"])).toEqual(
      expect.objectContaining({
        stdout: "",
        stderr: lines(
          '"a" is too short to be a private word (2 characters or more).',
          "   Short words would block almost every lesson.",
          "   Use a word of 2 characters or more, or omit --private.",
        ),
        exitCode: 1,
      }),
    );
  });

  it("refuses a folder that is not there", () => {
    const output = runAtKeyboard(["project", "create", "Ghost", "--folder", "no-such-folder"]);

    expect(output).toMatchObject({ stdout: "", exitCode: 1 });
    expect(output.stderr).toBe(
      lines(
        `There's no folder at ${path.join("~", "Work", "no-such-folder")}. Nothing changed.`,
        "   Check the path, or go to your work folder and run: lomet project",
      ),
    );
  });

  it("refuses without a person at the keyboard, and makes nothing", () => {
    const refused = lines(
      "Making a project needs you at the keyboard. Nothing was made.",
      '   Run this in a terminal: lomet project create "<name>"',
    );
    const here = folder("mv-client-a");
    for (const options of [{}, { tty: true, env: { CLAUDECODE: "1" } }]) {
      expect(run(["project", "create", "MV Client A"], { cwd: here, ...options })).toEqual(
        expect.objectContaining({ stdout: "", stderr: refused, exitCode: 1 }),
      );
    }
    expect(run(["project"], { tty: true, cwd: here, env: { CLAUDECODE: "1" } }).stderr).toBe(
      lines(
        "lomet project asks questions, but this isn't an interactive terminal.",
        "   Run it in a terminal: lomet project",
      ),
    );
    expect(fs.existsSync(path.join(dataDir, "brain.db"))).toBe(false);
  });

  it("exits 2 when the memory cannot be opened", () => {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "brain.db"), "this is not a database, ".repeat(400));

    const output = runAtKeyboard(["project", "create", "MV Client A"]);

    expect(output.exitCode).toBe(2);
    expect(output.stdout).toBe("");
    expect(output.stderr.startsWith("lomet: ")).toBe(true);
    expect(run(["now"]).exitCode).toBe(2);
    expect(run(["project", "list"]).exitCode).toBe(2);
  });
});

describe("lomet project at a terminal", () => {
  it("asks the three questions and makes the project, word for word as designed", () => {
    const here = folder("mv-client-a");

    const output = run(["project"], {
      tty: true,
      cwd: here,
      answers: ["MV Client A", "n", "Client A, Somchai, ABC Studio"],
    });

    expect(output).toMatchObject({ stderr: "", exitCode: 0 });
    expect(output.transcript).toBe(
      [
        `New project in ${path.join("~", "Work", "mv-client-a")}`,
        "",
        'Name (press Enter for "mv-client-a"):',
        "> MV Client A",
        "",
        "Is this project secret?",
        "   A secret project keeps everything inside it. It never sends",
        "   lessons to Me, and AI in other projects can't see it.",
        "   [y] yes, secret   [n] no   (default: n)",
        "> n",
        "",
        "Private words (optional)",
        "   Words to keep out of lessons for Me, like the client's name.",
        "   Lomet refuses a lesson that contains one as an exact whole word,",
        "   whatever its case. Other spellings get past it, so read each lesson.",
        "   Separate with commas, or press Enter to skip.",
        "> Client A, Somchai, ABC Studio",
        "",
        "Done. MV Client A is ready.",
        "   Lessons from it can go to Me, but only after you approve them.",
        "   Private words: 4 (the project name is always included)",
        "   See what AI sees now: lomet now",
        "",
      ].join("\n"),
    );
    expect(projects()).toMatchObject([
      {
        name: "MV Client A",
        secret: false,
        privateTerms: ["MV Client A", "Client A", "Somchai", "ABC Studio"],
        folder: here,
      },
    ]);
  });

  it("skips the private words for a secret project", () => {
    const output = run(["project"], {
      tty: true,
      cwd: folder("wedding-b"),
      answers: ["Wedding B", "y"],
    });

    expect(output.prompts).toHaveLength(2);
    expect(
      output.transcript.endsWith(
        [
          "> y",
          "",
          "Done. Wedding B is ready [secret].",
          "   Nothing from it goes to Me, and AI in other projects can't see it.",
          "   See what AI sees now: lomet now",
          "",
        ].join("\n"),
      ),
    ).toBe(true);
    expect(projects()).toMatchObject([{ secret: true, privateTerms: ["Wedding B"] }]);
  });

  it("takes the folder's name on Enter, no on Enter, and no private words on Enter", () => {
    const output = run(["project"], {
      tty: true,
      cwd: folder("mv-client-a"),
      answers: ["", "", ""],
    });

    expect(output.exitCode).toBe(0);
    expect(output.stdout).toBe(
      lines(
        "",
        "Done. mv-client-a is ready.",
        "   Lessons from it can go to Me, but only after you approve them.",
        "   Private words: 1 (the project name is always included)",
        "   See what AI sees now: lomet now",
      ),
    );
    expect(projects()).toMatchObject([{ name: "mv-client-a", secret: false }]);
  });

  it("takes yes in any case for secret, and anything else as no", () => {
    run(["project"], { tty: true, cwd: folder("one"), answers: ["One", "YES"] });
    run(["project"], { tty: true, cwd: folder("two"), answers: ["Two", "maybe", ""] });

    expect(projects().map((made) => [made.name, made.secret])).toEqual([
      ["One", true],
      ["Two", false],
    ]);
  });

  it("asks for the private words again when one is too short", () => {
    const output = run(["project"], {
      tty: true,
      cwd: folder("mv-client-a"),
      answers: ["MV Client A", "n", "Somchai, a", "Somchai, Ploy"],
    });

    expect(output.exitCode).toBe(0);
    expect(output.prompts).toHaveLength(4);
    expect(output.prompts[3]).toBe(
      [
        "",
        '"a" is too short to be a private word (2 characters or more).',
        "   Short words would block almost every lesson.",
        "",
        "Private words (optional)",
        "   Words to keep out of lessons for Me, like the client's name.",
        "   Lomet refuses a lesson that contains one as an exact whole word,",
        "   whatever its case. Other spellings get past it, so read each lesson.",
        "   Separate with commas, or press Enter to skip.",
        "> ",
      ].join("\n"),
    );
    expect(projects()).toMatchObject([{ privateTerms: ["MV Client A", "Somchai", "Ploy"] }]);
  });

  it.skipIf(onWindows)("asks for the name again only when the folder has no name to offer", () => {
    // The root folder has no name, so there is nothing to press Enter for.
    const output = run(["project"], {
      tty: true,
      cwd: "/",
      answers: ["", "  ", "Everything", "", ""],
    });

    expect(output.exitCode).toBe(0);
    expect(output.prompts[0]).toBe(["New project in /", "", "Name:", "> "].join("\n"));
    expect(output.prompts[1]).toBe(
      ["A project needs a name.", "   Type one, or press Ctrl+C to stop.", "", "Name:", "> "].join(
        "\n",
      ),
    );
    expect(output.prompts[2]).toBe(output.prompts[1]);
    expect(projects()).toMatchObject([{ name: "Everything", folder: "/" }]);
  });

  it("says the folder is taken before it asks anything", () => {
    const client = project("MV Client A");

    const output = run(["project"], { tty: true, cwd: client.folder ?? "", answers: ["Other"] });

    expect(output.prompts).toEqual([]);
    expect(output).toMatchObject({
      stdout: "",
      stderr: lines(
        "This folder already belongs to MV Client A. Nothing changed.",
        "   See what AI sees: lomet now",
      ),
      exitCode: 1,
    });
  });

  it("stops at a name that is taken, without the other questions", () => {
    project("MV Client A");

    const output = run(["project"], {
      tty: true,
      cwd: folder("second"),
      answers: ["mv client a", "n", ""],
    });

    expect(output.prompts).toHaveLength(1);
    expect(output).toMatchObject({
      stdout: "",
      stderr: lines(
        'A project named "MV Client A" already exists.',
        "   Pick another name, or see your projects: lomet project list",
      ),
      exitCode: 1,
    });
    expect(projects()).toHaveLength(1);
  });

  it.each([
    ["the name", []],
    ["the secret question", ["MV Client A"]],
    ["the private words", ["MV Client A", "n"]],
  ])("makes nothing when the input ends at %s", (_name, answers) => {
    const output = run(["project"], { tty: true, cwd: folder("mv-client-a"), answers });

    expect(output).toMatchObject({
      stdout: "",
      stderr: lines("Stopped. Nothing changed.", "   To start again, run: lomet project"),
      exitCode: 1,
    });
    expect(projects()).toEqual([]);
  });

  it.each([
    ["stdout is a pipe", { isTTY: false, isStdinTTY: true }],
    ["stdin is a pipe", { isTTY: true, isStdinTTY: false }],
    ["neither is a terminal", { isTTY: false, isStdinTTY: false }],
  ])("does not ask when %s, and says to use the flags", (_name, streams) => {
    const asked: string[] = [];
    const output = runCli({
      argv: ["project"],
      environment: {
        env: { LOMET_HOME: dataDir },
        columns: undefined,
        platform: process.platform,
        homeDir,
        ...streams,
        ask: (prompt) => {
          asked.push(prompt);
          return "x";
        },
      },
      cwd: work,
      today: "2026-12-05",
      now: () => NOW,
      invocation: { nodePath: "/usr/bin/node", cliPath: "/opt/lomet/dist/cli.js" },
      memory: { sqlite, timeZone: "UTC", randomBytes, segmenter: icuSegmenter },
    });

    expect(asked).toEqual([]);
    expect(output).toEqual({
      stdout: "",
      stderr: lines(
        "lomet project asks questions, but this isn't an interactive terminal.",
        "   Run it in a terminal: lomet project",
      ),
      exitCode: 1,
    });
    expect(fs.existsSync(path.join(dataDir, "brain.db"))).toBe(false);
  });
});

describe("lomet remember and the current project", () => {
  function savedCards(): readonly Record<string, unknown>[] {
    return withStore((context) =>
      context.database.all("SELECT text, project_id FROM facts ORDER BY rowid"),
    );
  }

  it("writes the card to the project of the folder", () => {
    const client = project("MV Client A");
    const inner = path.join(client.folder ?? "", "footage");
    fs.mkdirSync(inner);

    const output = run(["remember", "captions are in Thai"], { cwd: inner });

    expect(output.exitCode).toBe(0);
    expect(savedCards()).toEqual([{ text: "captions are in Thai", project_id: client.id }]);
  });

  it("takes LOMET_PROJECT before the folder", () => {
    const client = project("MV Client A");
    const shop = project("Reel Coffee Shop");

    run(["remember", "the logo is never cropped"], {
      cwd: client.folder ?? "",
      env: { LOMET_PROJECT: "reel coffee shop" },
      tty: true,
    });

    expect(savedCards()).toEqual([{ text: "the logo is never cropped", project_id: shop.id }]);
  });

  it("saves nothing in a pipe when LOMET_PROJECT names a project outside its folder", () => {
    const client = project("MV Client A");
    project("Reel Coffee Shop");

    const output = run(["remember", "the logo is never cropped"], {
      cwd: client.folder ?? "",
      env: { LOMET_PROJECT: "reel coffee shop" },
    });

    expect(output.exitCode).toBe(1);
    expect(output.stderr).toContain('LOMET_PROJECT is set to "reel coffee shop"');
    expect(savedCards()).toEqual([]);
  });

  it("writes a Me card outside every project", () => {
    project("MV Client A");

    run(["remember", "I bill in baht"], { cwd: folder("somewhere-else") });

    expect(savedCards()).toEqual([{ text: "I bill in baht", project_id: null }]);
  });

  it("saves nothing and says why when LOMET_PROJECT names no project", () => {
    const client = project("MV Client A");

    const output = run(["remember", "the venue is by the river"], {
      cwd: client.folder ?? "",
      env: { LOMET_PROJECT: "old-job" },
    });

    expect(output).toEqual(
      expect.objectContaining({
        stdout: "",
        stderr: lines(
          'LOMET_PROJECT is set to "old-job", but there\'s no project with that name.',
          "   Nothing was saved, so the card did not go to Me by mistake.",
          "   Fix the name, or see your projects: lomet project list",
        ),
        exitCode: 1,
      }),
    );
    expect(savedCards()).toEqual([]);
  });
});

describe("lomet project list", () => {
  it("says there are none at a terminal and points to lomet project", () => {
    expect(run(["project", "list"], { tty: true })).toEqual(
      expect.objectContaining({
        stdout: lines(
          "No projects yet.",
          "   To make your first project, go to your work folder and run: lomet project",
        ),
        stderr: "",
        exitCode: 0,
      }),
    );
  });

  it("lists one project a line, by name, with the secret mark and the folder", () => {
    project("Wedding B", { secret: true });
    project("MV Client A");
    withStore((context) =>
      value(
        createProject(context, {
          name: "No Folder",
          secret: false,
          privateWords: [],
          folder: null,
        }),
      ),
    );

    expect(run(["project", "list"], { tty: true }).stdout).toBe(
      lines(
        `MV Client A  ${path.join("~", "Work", "mv-client-a")}`,
        "No Folder",
        `Wedding B [secret]  ${path.join("~", "Work", "wedding-b")}`,
      ),
    );
  });

  it("leaves secret projects out in a pipe, and never says that it did", () => {
    project("Wedding B", { secret: true });
    project("Ploy Shoot", { secret: true });
    project("MV Client A");

    const listed = lines(`MV Client A  ${path.join("~", "Work", "mv-client-a")}`);
    expect(run(["project", "list"])).toEqual(
      expect.objectContaining({ stdout: listed, stderr: "", exitCode: 0 }),
    );
    expect(run(["project", "list"], { tty: true, env: { CLAUDECODE: "1" } }).stdout).toBe(listed);
  });

  it("says there is nothing to show here in a pipe, whether no project or only secret ones", () => {
    const nothing = lines(
      "No projects to show here.",
      "   Run this in a terminal: lomet project list",
    );
    expect(run(["project", "list"]).stdout).toBe(nothing);
    project("Wedding B", { secret: true });
    expect(run(["project", "list"])).toEqual(
      expect.objectContaining({ stdout: nothing, stderr: "", exitCode: 0 }),
    );
  });

  it("prints the same lines in a terminal: no colour, no box, one line a project", () => {
    project("MV Client A");
    const piped = run(["project", "list"]).stdout;

    expect(run(["project", "list"], { tty: true, env: { NO_COLOR: "1" } }).stdout).toBe(piped);
    expect(run(["project", "list"], { tty: true }).stdout).toBe(piped);
  });
});

describe("the folder shown with ~", () => {
  const environment = (home: string | undefined): Environment => ({
    env: {},
    isTTY: false,
    columns: undefined,
    platform: "linux",
    ...(home === undefined ? {} : { homeDir: home }),
  });

  it("shortens the home folder and what is inside it, and nothing else", () => {
    expect(homeShortened("/home/win", environment("/home/win"))).toBe("~");
    expect(homeShortened("/home/win/Work/a", environment("/home/win"))).toBe("~/Work/a");
    expect(homeShortened("/home/winston/Work", environment("/home/win"))).toBe(
      "/home/winston/Work",
    );
    expect(homeShortened("/srv/work", environment("/home/win"))).toBe("/srv/work");
    expect(homeShortened("/srv/work", environment(undefined))).toBe("/srv/work");
    expect(homeShortened("/srv/work", environment("/"))).toBe("~/srv/work");
  });

  it("uses the platform's separator", () => {
    expect(
      homeShortened("C:\\Users\\win\\Work\\a", {
        ...environment("C:\\Users\\win"),
        platform: "win32",
      }),
    ).toBe("~\\Work\\a");
  });
});

describe("arguments and help", () => {
  it("parses the three forms of lomet project", () => {
    expect(parseCommandLine(["project"])).toEqual({
      kind: "project",
      action: { kind: "interactive" },
    });
    expect(parseCommandLine(["project", "list"])).toEqual({
      kind: "project",
      action: { kind: "list" },
    });
    expect(
      parseCommandLine([
        "project",
        "create",
        "MV Client A",
        "--secret",
        "--private",
        "a,b",
        "--folder",
        "x",
      ]),
    ).toEqual({
      kind: "project",
      action: {
        kind: "create",
        name: "MV Client A",
        secret: true,
        privateWords: "a,b",
        folder: "x",
      },
    });
    expect(parseCommandLine(["project", "create"])).toEqual({
      kind: "project",
      action: {
        kind: "create",
        name: "",
        secret: false,
        privateWords: undefined,
        folder: undefined,
      },
    });
  });

  it("parses lomet now and its flags", () => {
    expect(parseCommandLine(["now"])).toEqual({ kind: "now", project: undefined, quiet: false });
    expect(parseCommandLine(["now", "--project", "MV Client A", "--quiet"])).toEqual({
      kind: "now",
      project: "MV Client A",
      quiet: true,
    });
  });

  it.each([
    [["project", "delete"], "delete"],
    [["project", "list", "all"], "all"],
    [["project", "create", "A", "B"], "B"],
    [["project", "--secret"], "--secret"],
    [["project", "list", "--folder", "x"], "--folder"],
    [["project", "--private", "words"], "--private"],
  ])("refuses %j", (argv, arg) => {
    expect(parseCommandLine(argv)).toEqual({
      kind: "error",
      error: { code: "unexpected-argument", command: "project", arg },
    });
  });

  it("refuses an argument or an unknown flag of lomet now, with exit 2", () => {
    expect(parseCommandLine(["now", "here"])).toEqual({
      kind: "error",
      error: { code: "unexpected-argument", command: "now", arg: "here" },
    });
    expect(parseCommandLine(["now", "--project"])).toEqual({
      kind: "error",
      error: { code: "missing-value", command: "now", flag: "--project" },
    });
    expect(run(["now", "--json"])).toMatchObject({ stdout: "", exitCode: 2 });
    expect(run(["project", "--nope"])).toMatchObject({ stdout: "", exitCode: 2 });
  });

  it("prints the help of both commands", () => {
    expect(helpText("project")).toBe(HELP_PROJECT);
    expect(helpText("now")).toBe(HELP_NOW);
    expect(run(["project", "--help"])).toMatchObject({ stdout: HELP_PROJECT, exitCode: 0 });
    expect(run(["now", "-h"])).toMatchObject({ stdout: HELP_NOW, exitCode: 0 });
    expect(HELP_PROJECT).toContain('lomet project create "<name>"');
    expect(HELP_NOW).toContain("LOMET_PROJECT");
  });

  it("keeps the help inside 80 columns", () => {
    for (const line of `${HELP_PROJECT}\n${HELP_NOW}`.split("\n")) {
      expect(line.length, line).toBeLessThanOrEqual(80);
    }
  });
});

describe("the copy of the new commands", () => {
  /** Every line a person can read from lomet project and lomet now. */
  function allCopy(): string {
    const refusals = [
      { kind: "name-taken", name: "MV Client A" },
      { kind: "folder-taken", name: "MV Client A" },
      { kind: "needs-name" },
      { kind: "private-word-too-short", word: "a" },
      { kind: "not-interactive" },
      {
        kind: "no-such-project",
        name: "mv client",
        projects: { kind: "named", names: ["MV Client A"] },
      },
      { kind: "no-such-project", name: "mv client", projects: { kind: "named", names: [] } },
      { kind: "no-such-project", name: "mv client", projects: { kind: "not-named" } },
      { kind: "folder-missing", path: "~/Work/x" },
      { kind: "stopped" },
      { kind: "needs-keyboard" },
      { kind: "change-needs-keyboard", command: "secret", name: "A" },
      { kind: "change-needs-keyboard", command: "not-secret", name: "A" },
      { kind: "already", name: "A", secret: true },
      { kind: "already", name: "A", secret: false },
      { kind: "lessons-changed", name: "A" },
      { kind: "needs-project-name", command: "not-secret" },
      { kind: "stopped-change", command: "secret", name: "A" },
    ] as const;
    return [
      HELP_PROJECT,
      HELP_NOW,
      HELP_REVIEW,
      HELP_PRIVACY,
      ...refusals.flatMap((refusal) => projectRefusalLines(refusal)),
      ...projectEnvUnknownLines("old-job"),
      ...projectEnvSecretOutsideLines("old-job", "read"),
      ...projectEnvSecretOutsideLines("old-job", "write"),
      projectNamePrompt(["New project in ~/Work/x", ""], "x"),
      projectNamePrompt([], null),
      projectSecretPrompt(),
      projectPrivateWordsPrompt([]),
      ...projectCreatedLines({ name: "A", secret: false, privateWordCount: 2 }),
      ...projectCreatedLines({ name: "B", secret: true, privateWordCount: 1 }),
      ...projectListLines([], "terminal"),
      ...projectListLines([{ name: "A", secret: true, folder: "~/Work/a" }], "terminal"),
      ...projectListLines([], "not-at-keyboard"),
      ...CONFIRM_ACTIONS.map((action) => confirmCodePrompt(action, "KX7QM")),
      ...CONFIRM_ACTIONS.flatMap((action) =>
        (["no-keyboard", "not-typed", "wrong-code"] as const).flatMap((refusal) =>
          confirmRefusalLines(refusal, action),
        ),
      ),
      ...projectMadeNotSecretLines("A"),
      ...projectMadeSecretLines({ project: { name: "A" }, removed: 1, kept: 0, cancelled: 3 }),
      ...projectMadeSecretLines({ project: { name: "A" }, removed: 0, kept: 2, cancelled: 1 }),
      projectMakeSecretKeyAgainPrompt(0),
      projectMakeSecretKeyAgainPrompt(2),
      ...nowLines({
        kind: "none",
        meCards: 0,
        hiddenSecret: 0,
        waiting: 1,
        addedByAi: { me: 0, project: 0 },
      }),
      ...nowLines({
        kind: "unknown",
        meCards: 3,
        hidden: 2,
        hiddenSecret: 1,
        exampleName: "A",
        savesToMe: true,
        missingFolders: 2,
        waiting: 2,
        addedByAi: { me: 1, project: 0 },
      }),
      ...nowLines({
        kind: "unknown",
        meCards: 3,
        hidden: 2,
        hiddenSecret: 1,
        exampleName: "A",
        savesToMe: false,
        missingFolders: 1,
        waiting: 0,
        addedByAi: { me: 0, project: 0 },
      }),
      ...nowLines({
        kind: "project",
        name: "A",
        secret: true,
        source: "folder",
        folder: "~/Work/a",
        meCards: 1,
        projectCards: 0,
        hidden: 1,
        hiddenSecret: 0,
        waiting: 0,
        addedByAi: { me: 2, project: 1 },
      }),
      ...reviewNeedsKeyboardLines(),
      ...reviewSummaryLines({ saved: 1, kept: 2, discarded: 1, skipped: 1 }),
      ...reviewSummaryLines({ saved: 0, kept: 0, discarded: 0, skipped: 3 }),
      ...reviewSummaryLines({ saved: 0, kept: 0, discarded: 0, skipped: 0 }),
      reviewEditPrompt(),
      ...(
        [
          { kind: "saved" },
          { kind: "discarded" },
          { kind: "skipped" },
          { kind: "undone" },
          { kind: "nothing-to-undo" },
          { kind: "kept", projectNames: ["A"] },
          { kind: "kept", projectNames: ["A", "B"] },
          { kind: "edited" },
          { kind: "edit-stopped" },
          { kind: "not-a-key" },
          { kind: "stopped" },
          { kind: "finish" },
          { kind: "in-me-changed" },
          { kind: "unchanged" },
          { kind: "cannot-undo", opId: "01ARZ3NDEKTSV4RRFFQ69G5FAV" },
        ] as const
      ).flatMap((feedback) => reviewFeedbackLines(feedback)),
      ...lessonTextProblemLines({ kind: "private-word" }),
      ...lessonTextProblemLines({ kind: "sensitive", found: "secret" }),
      ...lessonTextProblemLines({ kind: "sensitive", found: "path" }),
    ].join("\n");
  }

  it("gives a lesson that changed elsewhere a next step, as one that changed after it was shown", () => {
    expect(reviewFeedbackLines({ kind: "unchanged" })).toEqual([
      "This lesson changed elsewhere. Nothing changed here.",
      "   Read it again before you decide.",
    ]);
    expect(reviewFeedbackLines({ kind: "changed-since-shown" })).toEqual([
      "This lesson changed after it was shown, so it was not saved.",
      "   Read it again before you decide.",
    ]);
  });

  it("never uses the words kept away from people", () => {
    const copy = allCopy();
    for (const word of ["scope", "fact", "project_id", "NULL", "namespace", "tier"]) {
      expect(copy, word).not.toMatch(new RegExp(`\\b${word}s?\\b`, "iu"));
    }
  });

  it("has no Tenu, no dashes and no emoji", () => {
    const copy = allCopy();
    expect(copy).not.toMatch(/Tenu/u);
    expect(copy).not.toMatch(/[\u2013\u2014]/u);
    expect(copy).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("strips control characters and hidden characters from a name before it is shown", () => {
    const hostile = "MV\u001b[31m Client\u202e A\u0007";
    const shown = [
      ...nowLines({
        kind: "unknown",
        meCards: 1,
        hidden: 1,
        hiddenSecret: 0,
        exampleName: hostile,
        savesToMe: true,
        missingFolders: 1,
        waiting: 0,
        addedByAi: { me: 0, project: 0 },
      }),
      ...projectListLines(
        [{ name: hostile, secret: false, folder: `/work/${hostile}` }],
        "terminal",
      ),
      ...projectRefusalLines({ kind: "name-taken", name: hostile }),
      ...projectRefusalLines({
        kind: "no-such-project",
        name: hostile,
        projects: { kind: "named", names: [hostile] },
      }),
      ...projectEnvUnknownLines(hostile),
      ...projectEnvSecretOutsideLines(hostile, "read"),
      ...projectMadeSecretLines({ project: { name: hostile }, removed: 0, kept: 0, cancelled: 0 }),
      ...projectRefusalLines({ kind: "change-needs-keyboard", command: "secret", name: hostile }),
      confirmCodePrompt({ kind: "not-secret", name: hostile }, "KX7QM"),
      ...reviewFeedbackLines({ kind: "kept", projectNames: [hostile] }),
      nowQuietLine({
        kind: "unknown",
        meCards: 1,
        hidden: 1,
        hiddenSecret: 0,
        exampleName: hostile,
        savesToMe: true,
        missingFolders: 0,
        waiting: 0,
        addedByAi: { me: 0, project: 0 },
      }),
    ].join("\n");

    for (const line of shown.split("\n")) expect(hasControlCharacters(line), line).toBe(false);
    expect(shown).not.toContain("\u202e");
    expect(shown).toContain("MV Client A");
  });
});
