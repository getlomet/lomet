// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet delete <id> --confirm` at a real pseudo terminal (python3 pty, POSIX
// only). The delete code was printed by an earlier run, so a program can
// type it through a pseudo terminal; the fresh code shown on the controlling
// terminal after it is what stops a blind run (docs/memory-design.md 8.6).

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFact } from "../../src/memory/fact-row.js";
import { remember } from "../../src/memory/remember.js";
import { openTestStore, typed, value } from "../unit/memory/write-context.js";
import { runLomet } from "./helpers.js";
import { POSIX, runAtTerminal } from "./pty.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-e2e-delete-")));
const home = path.join(base, "home");
const dataDir = path.join(home, ".lomet");
let card = "";

function env(): Record<string, string> {
  return { LOMET_HOME: dataDir, HOME: home, USERPROFILE: home };
}

function cardExists(id: string): boolean {
  const store = openTestStore({ kind: "file", path: path.join(dataDir, "brain.db") });
  try {
    return readFact(store.database, id) !== undefined;
  } finally {
    store.close();
  }
}

function deleteCode(id: string): string {
  const plan = runAtTerminal(["delete", id], { cwd: home, env: env() });
  const code = /^Delete code: ([A-Z0-9]{6})\. /mu.exec(plan.output)?.[1];
  if (plan.status !== 0 || code === undefined) throw new Error(plan.output);
  return code;
}

beforeAll(() => {
  fs.mkdirSync(home, { recursive: true });
  expect(runLomet(["list"], { cwd: home, env: env() }).status).toBe(0);
  const store = openTestStore({ kind: "file", path: path.join(dataDir, "brain.db") });
  try {
    card = value(remember(store.context, typed("My PIN is 4321", { projectId: null }))).factId;
  } finally {
    store.close();
  }
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe.skipIf(!POSIX)("a permanent delete at a terminal", () => {
  it("is refused when only the delete code is typed, and deleted when the fresh code is too", () => {
    const code = deleteCode(card);
    const blind = runAtTerminal(["delete", card, "--confirm"], {
      cwd: home,
      env: env(),
      input: `${code}\n`,
      after: "Type the delete code",
      code: { typed: "AAAAA" },
    });
    expect(blind.status).toBe(1);
    expect(blind.output).toContain("lomet: that is not the code shown. Nothing was deleted.\n");
    expect(cardExists(card)).toBe(true);

    const person = runAtTerminal(["delete", card, "--confirm"], {
      cwd: home,
      env: env(),
      input: `${code}\n`,
      after: "Type the delete code",
      code: "shown",
    });
    expect(person.status).toBe(0);
    expect(person.output).toContain(`Deleted 1 card for good: ${card}.\n`);
    expect(cardExists(card)).toBe(false);
  });
});
