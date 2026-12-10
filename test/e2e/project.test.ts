// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The two layers end to end (docs/memory-design.md section 9), through the
// real bundle as a child process: `lomet project create`, `lomet now` in a
// pipe, `lomet project` without a terminal, and what `lomet mcp` and the
// SessionStart hook hand to an AI session started in a project's folder, in
// another project's folder, and outside every project. stdout here is a
// pipe, never a TTY, so the output is the plain one; exact strings.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approve, pin } from "../../src/memory/lifecycle.js";
import { createProject, listProjects } from "../../src/memory/projects.js";
import { remember } from "../../src/memory/remember.js";
import { openTestStore, typed, value, type TestStore } from "../unit/memory/write-context.js";
import { builtCliPath } from "./cli-path.js";
import { runLomet, type CliRun } from "./helpers.js";
import { POSIX, runAtTerminal } from "./pty.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-e2e-project-")));
const home = path.join(base, "home");
const dataDir = path.join(home, ".lomet");
const folders = {
  a: path.join(home, "Work", "mv-client-a"),
  b: path.join(home, "Work", "reel-coffee-shop"),
  secret: path.join(home, "Work", "wedding-b"),
  other: path.join(home, "Work", "somewhere-else"),
};

const lines = (...text: readonly string[]): string => `${text.join("\n")}\n`;

function env(extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  // HOME and USERPROFILE set os.homedir(), which the `~` in folders comes from.
  return { LOMET_HOME: dataDir, HOME: home, USERPROFILE: home, ...extra };
}

function lomet(
  args: readonly string[],
  cwd: string,
  extra: Readonly<Record<string, string>> = {},
): CliRun {
  return runLomet(args, { cwd, env: env(extra) });
}

/** Runs the bundle with `input` on stdin, as an AI client or Claude Code would. */
function lometWithInput(
  args: readonly string[],
  cwd: string,
  input: string,
  extra: Readonly<Record<string, string>> = {},
): CliRun {
  const systemRoot = process.env.SystemRoot;
  const result = spawnSync(process.execPath, [builtCliPath(), ...args], {
    cwd,
    env: { ...(systemRoot === undefined ? {} : { SystemRoot: systemRoot }), ...env(extra) },
    encoding: "utf8",
    input,
  });
  return { stdout: result.stdout, stderr: result.stderr, status: result.status };
}

const CANARY = {
  me: "CANARY-ME-e2e the invoice template is the short one",
  a: "CANARY-A-e2e the invoice for client A goes out on Mondays",
  b: "CANARY-B-e2e the invoice for the coffee shop is monthly",
  secret: "CANARY-SECRET-e2e the invoice for the wedding is paid in cash",
};
const RULE = {
  me: "RULE-ME-e2e Never push to main.",
  a: "RULE-A-e2e Captions for client A are in Thai.",
  secret: "RULE-SECRET-e2e Never name the wedding venue.",
};

beforeAll(() => {
  for (const folder of Object.values(folders)) fs.mkdirSync(folder, { recursive: true });
  // The projects are made by the CLI itself, at a terminal, since making a
  // project needs a person at the keyboard (section 10); their first runs
  // are asserted below. Windows has no pty here, so there they are made
  // through the library.
  //
  // Every library write below goes through one test store. A test store's
  // clock and id source start over on each open, so a second open would hand
  // out the same ids again and the second project would collide with the first.
  let opened: TestStore | undefined;
  const testStore = (): TestStore => {
    if (opened === undefined) {
      // The CLI makes the data dir on its first run; SQLite does not.
      fs.mkdirSync(dataDir, { recursive: true });
      opened = openTestStore({ kind: "file", path: path.join(dataDir, "brain.db") });
    }
    return opened;
  };
  const make = (args: readonly string[], cwd: string): CliRun | undefined => {
    if (!POSIX) {
      value(
        createProject(testStore().context, {
          name: args[2] ?? "",
          secret: args.includes("--secret"),
          privateWords: args.includes("--private") ? ["Client A", "Somchai"] : [],
          folder: fs.realpathSync.native(cwd),
        }),
      );
      return undefined;
    }
    const run = runAtTerminal(args, { cwd, env: env() });
    return { stdout: run.output, stderr: run.helperStderr, status: run.status };
  };
  try {
    created.a = make(
      ["project", "create", "MV Client A", "--private", "Client A, Somchai"],
      folders.a,
    );
    created.b = make(["project", "create", "Reel Coffee Shop"], folders.b);
    created.secret = make(["project", "create", "Wedding B", "--secret"], folders.secret);

    const store = testStore();
    const idOf = new Map(listProjects(store.database).map((project) => [project.name, project.id]));
    const projectId = (name: string): string => {
      const id = idOf.get(name);
      if (id === undefined) throw new Error(`no project ${name}`);
      return id;
    };
    const card = (text: string, project: string | null): void => {
      value(remember(store.context, typed(text, { projectId: project })));
    };
    const rule = (text: string, project: string | null): void => {
      const { factId } = value(
        remember(store.context, typed(text, { kind: "rule", projectId: project })),
      );
      value(approve(store.context, factId));
      value(pin(store.context, factId));
    };
    card(CANARY.me, null);
    card(CANARY.a, projectId("MV Client A"));
    card(CANARY.b, projectId("Reel Coffee Shop"));
    card(CANARY.secret, projectId("Wedding B"));
    rule(RULE.me, null);
    rule(RULE.a, projectId("MV Client A"));
    rule(RULE.secret, projectId("Wedding B"));
  } finally {
    opened?.close();
  }
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const created: { a?: CliRun | undefined; b?: CliRun | undefined; secret?: CliRun | undefined } = {};

describe("lomet project create", () => {
  it.skipIf(!POSIX)("prints the plain result under NO_COLOR, with no escape sequence", () => {
    expect(created.a).toEqual({
      stdout: lines(
        "Done. MV Client A is ready.",
        "   Lessons from it can go to Me, but only after you approve them.",
        "   Private words: 3 (the project name is always included)",
        "   See what AI sees now: lomet now",
      ),
      stderr: "",
      status: 0,
    });
  });

  it.skipIf(!POSIX)("prints the result of a secret project", () => {
    expect(created.secret).toEqual({
      stdout: lines(
        "Done. Wedding B is ready [secret].",
        "   Nothing from it goes to Me, and AI in other projects can't see it.",
        "   See what AI sees now: lomet now",
      ),
      stderr: "",
      status: 0,
    });
    expect(created.b?.status).toBe(0);
  });

  it("refuses in a pipe, and inside Claude Code, with exit 1", () => {
    const refused = {
      stdout: "",
      stderr: lines(
        "Making a project needs you at the keyboard. Nothing was made.",
        '   Run this in a terminal: lomet project create "<name>"',
      ),
      status: 1,
    };
    expect(lomet(["project", "create", "Again"], folders.other)).toEqual(refused);
    expect(lomet(["project", "create", "Again"], folders.other, { CLAUDECODE: "1" })).toEqual(
      refused,
    );
  });

  it.skipIf(!POSIX)("refuses the same folder again, with exit 1", () => {
    const run = runAtTerminal(["project", "create", "Again"], { cwd: folders.a, env: env() });
    expect(run.status).toBe(1);
    expect(run.output).toBe(
      lines(
        "This folder already belongs to MV Client A. Nothing changed.",
        "   See what AI sees: lomet now",
      ),
    );
  });
});

describe("lomet project without a terminal", () => {
  it("does not ask, points to a terminal, and exits 1, in a pipe and inside Claude Code", () => {
    const refused = {
      stdout: "",
      stderr: lines(
        "lomet project asks questions, but this isn't an interactive terminal.",
        "   Run it in a terminal: lomet project",
      ),
      status: 1,
    };
    expect(lomet(["project"], folders.other)).toEqual(refused);
    expect(lomet(["project"], folders.other, { CLAUDECODE: "1" })).toEqual(refused);
  });

  it("lists the projects one a line, with ~ for the home folder, leaving secret ones out unsaid", () => {
    expect(lomet(["project", "list"], folders.other, { NO_COLOR: "1" })).toEqual({
      stdout: lines(
        `MV Client A  ${path.join("~", "Work", "mv-client-a")}`,
        `Reel Coffee Shop  ${path.join("~", "Work", "reel-coffee-shop")}`,
      ),
      stderr: "",
      status: 0,
    });
  });
});

describe("a secret project's card, piped", () => {
  it("answers show and delete with the bytes, stream and exit code of a missing id", () => {
    const store = openTestStore({ kind: "file", path: path.join(dataDir, "brain.db") });
    let hiddenId: unknown;
    try {
      hiddenId = store.database.get("SELECT id FROM facts WHERE text = ?", [CANARY.secret])?.id;
    } finally {
      store.close();
    }
    if (typeof hiddenId !== "string") throw new Error("no secret card");
    const missingId = "01ZZZZZZZZZZZZZZZZZZZZZZZZ";
    for (const extra of [{}, { CLAUDECODE: "1" }]) {
      for (const command of ["show", "delete"]) {
        const hidden = lomet([command, hiddenId], folders.a, extra);
        const missing = lomet([command, missingId], folders.a, extra);
        expect(missing, command).toEqual({
          stdout: "",
          stderr: lines(
            `lomet: no card has the id ${missingId}.`,
            "Run `lomet list` to see your cards and their ids.",
          ),
          status: 1,
        });
        expect({ ...hidden, stderr: hidden.stderr.replace(hiddenId, missingId) }, command).toEqual(
          missing,
        );
      }
    }
  });
});

describe("lomet now, piped", () => {
  it("prints one line for the project of the folder", () => {
    expect(lomet(["now"], folders.a)).toEqual({
      stdout:
        'project="MV Client A" source=folder me=2 project_cards=2 hidden=1 added_by_ai=0 waiting=0\n',
      stderr: "",
      status: 0,
    });
  });

  it("prints the same line under NO_COLOR and with --quiet", () => {
    const plain = lomet(["now"], folders.secret).stdout;
    expect(plain).toBe(
      'project="Wedding B" source=folder me=2 project_cards=2 hidden=2 added_by_ai=0 waiting=0\n',
    );
    expect(lomet(["now"], folders.secret, { NO_COLOR: "1", TERM: "xterm-256color" }).stdout).toBe(
      plain,
    );
    expect(lomet(["now", "--quiet"], folders.secret).stdout).toBe(plain);
  });

  it("prints project=none outside every project", () => {
    expect(lomet(["now"], folders.other)).toEqual({
      stdout: "project=none source=unknown me=2 project_cards=0 hidden=2 added_by_ai=0 waiting=0\n",
      stderr: "",
      status: 0,
    });
  });

  it("refuses a --project name that is no project, with exit 1, naming no secret project", () => {
    expect(lomet(["now", "--project", "mv client"], folders.other)).toEqual({
      stdout: "",
      stderr: lines(
        'There\'s no project called "mv client".',
        "   See your projects: lomet project list",
      ),
      status: 1,
    });
  });

  it("warns on stderr and still exits 0 when LOMET_PROJECT names no project", () => {
    expect(lomet(["now"], folders.a, { LOMET_PROJECT: "old-job" })).toEqual({
      stdout: "project=none source=unknown me=2 project_cards=0 hidden=2 added_by_ai=0 waiting=0\n",
      stderr: lines(
        'LOMET_PROJECT is set to "old-job", but there\'s no project with that name.',
        "   AI can still see cards from Me only.",
        "   Fix the name, or see your projects: lomet project list",
      ),
      status: 0,
    });
  });

  it("writes the LOMET_PROJECT warning before the status", () => {
    // Both streams go to one file, so the file keeps the order of the writes.
    const both = path.join(base, "now-both-streams.txt");
    const descriptor = fs.openSync(both, "w");
    const systemRoot = process.env.SystemRoot;
    spawnSync(process.execPath, [builtCliPath(), "now"], {
      cwd: folders.a,
      env: {
        ...(systemRoot === undefined ? {} : { SystemRoot: systemRoot }),
        ...env({ LOMET_PROJECT: "old-job" }),
      },
      stdio: ["ignore", descriptor, descriptor],
    });
    fs.closeSync(descriptor);

    expect(fs.readFileSync(both, "utf8")).toBe(
      lines(
        'LOMET_PROJECT is set to "old-job", but there\'s no project with that name.',
        "   AI can still see cards from Me only.",
        "   Fix the name, or see your projects: lomet project list",
        "project=none source=unknown me=2 project_cards=0 hidden=2 added_by_ai=0 waiting=0",
      ),
    );
  });
});

describe("lomet mcp started in a folder", () => {
  const session = [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" } },
    },
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "brain_recall", arguments: { query: "invoice", budget_tokens: 8000 } },
    },
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "brain_recall",
        arguments: { query: "CANARY-B-e2e CANARY-SECRET-e2e coffee wedding cash", scope: "global" },
      },
    },
  ]
    .map((message) => JSON.stringify(message))
    .join("\n")
    .concat("\n");

  function serve(cwd: string, extra: Readonly<Record<string, string>> = {}): CliRun {
    return lometWithInput(["mcp"], cwd, session, extra);
  }

  it("gives a session in project A the cards of Me and A only", () => {
    const run = serve(folders.a);

    expect(run.status).toBe(0);
    expect(run.stdout).toContain("CANARY-ME-e2e");
    expect(run.stdout).toContain("CANARY-A-e2e");
    expect(run.stdout).not.toContain("CANARY-B-e2e the invoice");
    expect(run.stdout).not.toContain("paid in cash");
    expect(run.stdout).not.toContain("is monthly");
  });

  it("gives a session outside every project the Me cards only", () => {
    const run = serve(folders.other);

    expect(run.status).toBe(0);
    expect(run.stdout).toContain("CANARY-ME-e2e");
    for (const hidden of ["goes out on Mondays", "is monthly", "paid in cash"]) {
      expect(run.stdout).not.toContain(hidden);
    }
  });

  it("gives the secret project's card to a session in that project, and to no other", () => {
    expect(serve(folders.secret).stdout).toContain("paid in cash");
    expect(serve(folders.b).stdout).not.toContain("paid in cash");
    expect(serve(folders.b).stdout).toContain("is monthly");
  });

  it("warns about LOMET_PROJECT on stderr only, and serves Me only", () => {
    const run = serve(folders.a, { LOMET_PROJECT: "old-job" });

    expect(run.status).toBe(0);
    expect(run.stderr).toBe(
      lines(
        'LOMET_PROJECT is set to "old-job", but there\'s no project with that name.',
        "   AI can still see cards from Me only.",
        "   Fix the name, or see your projects: lomet project list",
      ),
    );
    // stdout carries the protocol: every line is one JSON-RPC message.
    const replies = run.stdout.trimEnd().split("\n");
    expect(replies).toHaveLength(3);
    for (const reply of replies) expect(() => JSON.parse(reply) as unknown).not.toThrow();
    expect(run.stdout).not.toContain("LOMET_PROJECT");
    expect(run.stdout).not.toContain("goes out on Mondays");
  });

  it("takes the project from LOMET_PROJECT, whatever the folder", () => {
    const run = serve(folders.other, { LOMET_PROJECT: "mv client a" });

    expect(run.stderr).toBe("");
    expect(run.stdout).toContain("goes out on Mondays");
    expect(run.stdout).not.toContain("is monthly");
  });
});

describe("lomet hook session-start started in a folder", () => {
  function start(cwd: string): string {
    const run = lometWithInput(
      ["hook", "session-start"],
      folders.other,
      JSON.stringify({
        session_id: "s1",
        transcript_path: "/tmp/t.jsonl",
        cwd,
        hook_event_name: "SessionStart",
        source: "startup",
      }),
    );
    expect(run.status).toBe(0);
    return run.stdout;
  }

  it("sends the rules of Me and of the folder's project, taken from the hook's cwd", () => {
    const sent = start(folders.a);

    expect(sent).toContain("RULE-ME-e2e");
    expect(sent).toContain("RULE-A-e2e");
    expect(sent).not.toContain("RULE-SECRET-e2e");
  });

  it("sends a secret project's rule only to a session in it", () => {
    expect(start(folders.secret)).toContain("RULE-SECRET-e2e");
    for (const cwd of [folders.a, folders.b, folders.other]) {
      expect(start(cwd)).not.toContain("RULE-SECRET-e2e");
    }
    expect(start(folders.other)).toContain("RULE-ME-e2e");
    expect(start(folders.other)).not.toContain("RULE-A-e2e");
  });
});
