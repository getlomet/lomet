// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Changing a card in Me at a real pseudo terminal (python3 pty, POSIX only):
// a person at the keyboard edits and undoes it; inside Claude Code
// (CLAUDECODE=1) the same terminal gets the refusal, and nothing changes
// (docs/memory-design.md section 10).

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFact } from "../../src/memory/fact-row.js";
import { remember } from "../../src/memory/remember.js";
import { openTestStore, typed, value } from "../unit/memory/write-context.js";
import { runLomet } from "./helpers.js";
import { POSIX, runAtTerminal } from "./pty.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-e2e-me-card-")));
const home = path.join(base, "home");
const dataDir = path.join(home, ".lomet");
let card = "";

function env(extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  return { LOMET_HOME: dataDir, HOME: home, USERPROFILE: home, ...extra };
}

function textOf(id: string): string | undefined {
  const store = openTestStore({ kind: "file", path: path.join(dataDir, "brain.db") });
  try {
    return readFact(store.database, id)?.text;
  } finally {
    store.close();
  }
}

beforeAll(() => {
  fs.mkdirSync(home, { recursive: true });
  expect(runLomet(["list"], { cwd: home, env: env() }).status).toBe(0);
  const store = openTestStore({ kind: "file", path: path.join(dataDir, "brain.db") });
  try {
    card = value(remember(store.context, typed("I edit in Resolve", { projectId: null }))).factId;
  } finally {
    store.close();
  }
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe.skipIf(!POSIX)("a card in Me at a terminal", () => {
  it("is refused inside Claude Code, with its two lines, and nothing changes", () => {
    const run = runAtTerminal(["edit", card, "I edit in Premiere"], {
      cwd: home,
      env: env({ CLAUDECODE: "1" }),
    });
    expect(run.status).toBe(1);
    expect(run.output).toBe(
      [
        "Changing a card in Me needs you at the keyboard. Nothing was changed.",
        `   Run this in a terminal: lomet edit ${card}`,
        "",
      ].join("\n"),
    );
    expect(textOf(card)).toBe("I edit in Resolve");
  });

  it("is edited and the edit undone by a person at the keyboard", () => {
    const edited = runAtTerminal(["edit", card, "I edit in Premiere"], { cwd: home, env: env() });
    expect(edited.status).toBe(0);
    expect(edited.output).toContain(`Edited card ${card}.\n`);
    expect(textOf(card)).toBe("I edit in Premiere");
    // Putting back the text of a card the user typed is an approval: a
    // code typed blind changes nothing, the code shown puts it back.
    const blind = runAtTerminal(["undo"], { cwd: home, env: env(), code: { typed: "AAAAA" } });
    expect(blind.status).toBe(1);
    expect(textOf(card)).toBe("I edit in Premiere");
    const undone = runAtTerminal(["undo"], { cwd: home, env: env(), code: "shown" });
    expect(undone.status).toBe(0);
    expect(undone.output).toContain(`Card ${card} after this (fact, current):\n`);
    expect(textOf(card)).toBe("I edit in Resolve");
  });
});
