// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The hooks and the two layers (docs/memory-design.md section 9). The
// SessionStart hook sends the pinned rules of Me, and of the project the
// session's folder is in. Another project's rule, a secret project's above
// all, never reaches the session. The UserPromptSubmit hook sends nothing.
// Runs through runHookCommand on a real brain.db and real folders.

import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createHookHome,
  sessionStartJson,
  stdoutJson,
  userPromptJson,
  type HookHome,
} from "./hook-home.js";

const HEADER = "Pinned rules from Lomet. The user approved each one. Follow them in this session.";
const ME_RULE = "Never push to main.";
const A_RULE = "CANARY-A captions for client A are in Thai.";
const B_RULE = "CANARY-B the coffee shop logo is never cropped.";
const SECRET_RULE = "CANARY-SECRET never name the wedding venue.";

let home: HookHome;
let folders: {
  readonly a: string;
  readonly b: string;
  readonly secret: string;
  readonly other: string;
};

beforeEach(() => {
  home = createHookHome();
  const folder = (name: string): string => {
    const made = path.join(home.dataDir, "work", name);
    fs.mkdirSync(made, { recursive: true });
    return fs.realpathSync.native(made);
  };
  folders = {
    a: folder("mv-client-a"),
    b: folder("reel-coffee-shop"),
    secret: folder("wedding-b"),
    other: folder("somewhere-else"),
  };
  // A card before the projects, so the database is open and migrated.
  home.card(ME_RULE, "approved-pinned-rule");
  for (const [id, name, secret, projectFolder] of [
    ["pa", "MV Client A", 0, folders.a],
    ["pb", "Reel Coffee Shop", 0, folders.b],
    ["ps", "Wedding B", 1, folders.secret],
  ] as const) {
    home.write(
      `INSERT INTO projects (id, name, secret, folder, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, name, secret, projectFolder, home.isoNow(), home.isoNow()],
    );
  }
  home.card(A_RULE, "approved-pinned-rule", "pa");
  home.card(B_RULE, "approved-pinned-rule", "pb");
  home.card(SECRET_RULE, "approved-pinned-rule", "ps");
});

afterEach(() => {
  home.remove();
});

function start(
  cwd: unknown,
  env: Readonly<Record<string, string>> = {},
): ReturnType<HookHome["run"]> {
  return home.run("session-start", sessionStartJson("startup", "session-1", cwd), {
    env: { LOMET_HOME: home.dataDir, ...env },
  });
}

function rulesOf(output: ReturnType<HookHome["run"]>): string | undefined {
  return stdoutJson(output)?.hookSpecificOutput?.additionalContext;
}

describe("lomet hook session-start and the layers", () => {
  it("sends Me rules and the rules of the project the session's folder is", () => {
    const output = start(folders.a);

    expect(output).toMatchObject({ exitCode: 0, stderr: "" });
    expect(rulesOf(output)).toBe([HEADER, `- ${ME_RULE}`, `- ${A_RULE}`].join("\n"));
  });

  it("finds the project from a folder inside its folder", () => {
    const inner = path.join(folders.b, "footage", "day-2");
    fs.mkdirSync(inner, { recursive: true });

    expect(rulesOf(start(inner))).toBe([HEADER, `- ${ME_RULE}`, `- ${B_RULE}`].join("\n"));
  });

  it("sends Me rules only outside every project", () => {
    const output = start(folders.other);

    expect(output).toMatchObject({ exitCode: 0, stderr: "" });
    expect(rulesOf(output)).toBe([HEADER, `- ${ME_RULE}`].join("\n"));
  });

  it.each([
    ["a folder that does not exist", "/no/such/folder/anywhere"],
    ["a relative path", "work/mv-client-a"],
    ["no working folder at all", undefined],
    ["a working folder that is not a string", 12],
  ])("sends Me rules only for %s, and still exits 0", (_name, cwd) => {
    const output = start(cwd);

    expect(output.exitCode).toBe(0);
    expect(rulesOf(output)).toBe([HEADER, `- ${ME_RULE}`].join("\n"));
  });

  it("sends a secret project's rule inside that project and nowhere else", () => {
    expect(rulesOf(start(folders.secret))).toBe(
      [HEADER, `- ${ME_RULE}`, `- ${SECRET_RULE}`].join("\n"),
    );
    for (const cwd of [folders.a, folders.b, folders.other, undefined]) {
      expect(start(cwd).stdout).not.toContain("CANARY-SECRET");
    }
  });

  it("never sends one project's rule to another project", () => {
    expect(start(folders.a).stdout).not.toContain("CANARY-B");
    expect(start(folders.b).stdout).not.toContain("CANARY-A");
  });

  it("takes LOMET_PROJECT before the folder", () => {
    const output = start(folders.a, { LOMET_PROJECT: "reel coffee shop" });

    expect(output.stderr).toBe("");
    expect(rulesOf(output)).toBe([HEADER, `- ${ME_RULE}`, `- ${B_RULE}`].join("\n"));
  });

  it("uses Me only and warns on stderr when LOMET_PROJECT names no project", () => {
    const output = start(folders.a, { LOMET_PROJECT: "old-job" });

    expect(output.exitCode).toBe(0);
    expect(output.stderr).toBe(
      [
        'LOMET_PROJECT is set to "old-job", but there\'s no project with that name.',
        "   AI can still see cards from Me only.",
        "   Fix the name, or see your projects: lomet project list",
        "",
      ].join("\n"),
    );
    // The warning never goes to stdout, which Claude Code reads.
    expect(output.stdout).not.toContain("LOMET_PROJECT");
    expect(rulesOf(output)).toBe([HEADER, `- ${ME_RULE}`].join("\n"));
  });

  it("records each rule it sent with the card's project and the session's", () => {
    start(folders.a);
    start(folders.other);

    expect(
      home.rows(
        `SELECT f.text, u.channel, u.card_project_id, u.session_project_id
         FROM fact_uses u JOIN facts f ON f.id = u.fact_id ORDER BY u.rowid`,
      ),
    ).toEqual([
      { text: ME_RULE, channel: "hook", card_project_id: null, session_project_id: "pa" },
      { text: A_RULE, channel: "hook", card_project_id: "pa", session_project_id: "pa" },
      { text: ME_RULE, channel: "hook", card_project_id: null, session_project_id: null },
    ]);
    expect(home.rows("SELECT rules_sent FROM hook_runs ORDER BY rowid")).toEqual([
      { rules_sent: 2 },
      { rules_sent: 1 },
    ]);
  });
});

describe("lomet hook user-prompt and the layers", () => {
  it("prints nothing, whatever the folder and whatever cards the projects hold", () => {
    const output = home.run("user-prompt", userPromptJson("what is the wedding venue?"));

    expect(output).toEqual({ stdout: "", stderr: "", exitCode: 0 });
    expect(home.rows("SELECT count(*) AS n FROM fact_uses")).toEqual([{ n: 0 }]);
  });

  it("keeps each prompt under the project it was typed in, or under Me", () => {
    const env = { env: { LOMET_HOME: home.dataDir } };
    home.run("user-prompt", userPromptJson("typed in client A", "s1", folders.a), env);
    home.run("user-prompt", userPromptJson("typed in the wedding", "s1", folders.secret), env);
    home.run("user-prompt", userPromptJson("typed elsewhere", "s1", folders.other), env);
    home.run("user-prompt", userPromptJson("typed with no folder", "s1", undefined), env);
    home.run("user-prompt", userPromptJson("typed by name", "s1", folders.other), {
      env: { LOMET_HOME: home.dataDir, LOMET_PROJECT: "Reel Coffee Shop" },
    });

    expect(home.rows("SELECT text, project_id FROM recent_prompts ORDER BY rowid")).toEqual([
      { text: "typed in client A", project_id: "pa" },
      { text: "typed in the wedding", project_id: "ps" },
      { text: "typed elsewhere", project_id: null },
      { text: "typed with no folder", project_id: null },
      { text: "typed by name", project_id: "pb" },
    ]);
  });

  it("keeps no prompt when LOMET_PROJECT names no project", () => {
    const output = home.run("user-prompt", userPromptJson("typed in old-job", "s1", folders.a), {
      env: { LOMET_HOME: home.dataDir, LOMET_PROJECT: "old-job" },
    });

    expect(output.exitCode).toBe(0);
    expect(home.rows("SELECT count(*) AS n FROM recent_prompts")).toEqual([{ n: 0 }]);
  });

  it("still prunes old prompts when LOMET_PROJECT names no project", () => {
    const env = { LOMET_HOME: home.dataDir };
    home.run("user-prompt", userPromptJson("typed a day ago", "s1", folders.a), { env });
    home.advance(25 * 60 * 60 * 1000);

    home.run("user-prompt", userPromptJson("typed in old-job", "s1", folders.a), {
      env: { ...env, LOMET_PROJECT: "old-job" },
    });

    expect(home.rows("SELECT count(*) AS n FROM recent_prompts")).toEqual([{ n: 0 }]);
  });
});

describe("the hooks and CLAUDE_PROJECT_DIR (memory-design section 10)", () => {
  it("finds the project from CLAUDE_PROJECT_DIR before the input's folder", () => {
    // The Bash tool's `cd` moved the session's folder into project B; Claude
    // Code still names the project root, where `lomet mcp` started.
    const output = start(folders.b, { CLAUDE_PROJECT_DIR: folders.a });
    expect(rulesOf(output)).toBe([HEADER, `- ${ME_RULE}`, `- ${A_RULE}`].join("\n"));
  });

  it("falls back to the input's folder when CLAUDE_PROJECT_DIR is empty", () => {
    expect(rulesOf(start(folders.b, { CLAUDE_PROJECT_DIR: "" }))).toBe(
      [HEADER, `- ${ME_RULE}`, `- ${B_RULE}`].join("\n"),
    );
  });

  it("keeps a prompt under the project CLAUDE_PROJECT_DIR names", () => {
    home.run("user-prompt", userPromptJson("typed after a cd", "s1", folders.secret), {
      env: { LOMET_HOME: home.dataDir, CLAUDE_PROJECT_DIR: folders.a },
    });
    expect(home.rows("SELECT project_id FROM recent_prompts")).toEqual([{ project_id: "pa" }]);
  });

  it("does not take a secret project from LOMET_PROJECT outside its folder", () => {
    const output = start(folders.a, { LOMET_PROJECT: "Wedding B" });
    expect(rulesOf(output)).toBe([HEADER, `- ${ME_RULE}`].join("\n"));
    expect(output.stdout).not.toContain("CANARY-SECRET");
    expect(output.stderr).toContain("there's no project with that name");
  });

  it("sends a lesson kept in Me without the secret project it was kept from", () => {
    const lessonRule = "Cut on the first downbeat, not the intro.";
    const lesson = home.card(lessonRule, "approved-pinned-rule");
    // A lessons row goes only to a pending card (migration 7); the user approved it since.
    home.write("UPDATE facts SET status = 'pending' WHERE id = ?", [lesson]);
    home.write(
      "INSERT INTO lessons (fact_id, proposed_by, proposed_at) VALUES (?, 'ai:claude-code', ?)",
      [lesson, home.isoNow()],
    );
    home.write("UPDATE facts SET status = 'current' WHERE id = ?", [lesson]);
    home.write("INSERT INTO lessons_kept_from (fact_id, project_id) VALUES (?, 'ps')", [lesson]);

    for (const cwd of [folders.a, folders.secret, folders.other]) {
      const output = start(cwd);
      expect(rulesOf(output)).toContain(`- ${lessonRule}`);
      expect(output.stdout).not.toContain("Wedding B");
      expect(output.stdout).not.toContain('"ps"');
    }
  });
});
