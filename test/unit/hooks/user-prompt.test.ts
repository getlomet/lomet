// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The UserPromptSubmit hook (docs/memory-design.md A8 and section 5). Runs
// through runHookCommand on a real brain.db.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hookCrashOutput } from "../../../src/cli/hook.js";
import { remember } from "../../../src/memory/remember.js";
import { openDatabase } from "../../../src/store/db.js";
import { createUlidFactory } from "../../../src/core/ulid.js";
import { sqlite } from "../store/sqlite.js";
import { icuSegmenter } from "../search/test-segmenter.js";
import {
  createHookHome,
  HOUR_MS,
  sessionStartJson,
  stdoutJson,
  userPromptJson,
  withoutFts5,
  type HookHome,
} from "./hook-home.js";

let home: HookHome;

beforeEach(() => {
  home = createHookHome();
});

afterEach(() => {
  home.remove();
});

describe("lomet hook user-prompt", () => {
  it("keeps the prompt and prints nothing, so the prompt never reaches the AI context", () => {
    const output = home.run("user-prompt", userPromptJson("we deploy from the release branch"));
    expect(output).toEqual({ stdout: "", stderr: "", exitCode: 0 });
    expect(home.rows("SELECT at, session_id, text FROM recent_prompts")).toEqual([
      {
        at: "2026-11-26T03:00:00.000Z",
        session_id: "session-1",
        text: "we deploy from the release branch",
      },
    ]);
  });

  it("prunes recent prompts older than 24 hours", () => {
    home.run("user-prompt", userPromptJson("first prompt, a day old"));
    home.advance(HOUR_MS);
    home.run("user-prompt", userPromptJson("second prompt, 23 hours old"));
    home.advance(23 * HOUR_MS + 1);
    home.run("user-prompt", userPromptJson("third prompt, new"));
    expect(home.rows("SELECT text FROM recent_prompts ORDER BY at")).toEqual([
      { text: "second prompt, 23 hours old" },
      { text: "third prompt, new" },
    ]);
  });

  it("keeps a prompt exactly 24 hours old, as the quote check still accepts it", () => {
    home.run("user-prompt", userPromptJson("exactly one day old"));
    home.advance(24 * HOUR_MS);
    home.run("user-prompt", userPromptJson("now"));
    expect(home.rows("SELECT count(*) AS n FROM recent_prompts")).toEqual([{ n: 2 }]);
  });

  it("prunes recent prompts on every session start too", () => {
    home.run("user-prompt", userPromptJson("an old prompt"));
    home.advance(25 * HOUR_MS);
    home.run("session-start", sessionStartJson("compact"));
    expect(home.rows("SELECT count(*) AS n FROM recent_prompts")).toEqual([{ n: 0 }]);
  });

  it("does not keep a blank prompt", () => {
    home.run("user-prompt", userPromptJson("  \n\t "));
    expect(home.rows("SELECT count(*) AS n FROM recent_prompts")).toEqual([{ n: 0 }]);
  });

  it("lets a kept prompt verify a quote in brain_remember", () => {
    home.run("user-prompt", userPromptJson("please note that we deploy from the release branch"));
    const rows = home.rows("SELECT id, at, session_id, text FROM recent_prompts");
    const opened = openDatabase(sqlite, { kind: "memory" });
    if (opened.kind !== "ok") throw new Error("open failed");
    const database = opened.value;
    try {
      const [prompt] = rows;
      if (prompt === undefined) throw new Error("no prompt kept");
      database.writeTransaction(() =>
        database.run("INSERT INTO recent_prompts (id, at, session_id, text) VALUES (?, ?, ?, ?)", [
          prompt.id ?? null,
          prompt.at ?? null,
          prompt.session_id ?? null,
          prompt.text ?? null,
        ]),
      );
      const nowMs = Date.UTC(2026, 10, 26, 4, 0, 0);
      const outcome = remember(
        {
          database,
          nowMs: () => nowMs,
          newId: createUlidFactory({ nowMs: () => nowMs, randomBytes: (n) => new Uint8Array(n) }),
          segmenter: icuSegmenter,
        },
        {
          text: "We deploy from the release branch.",
          kind: "fact",
          origin: "user_stated",
          actor: "ai:claude-code",
          quote: "we deploy from the release branch",
          sourceRef: null,
          projectId: null,
        },
      );
      expect(outcome).toMatchObject({ kind: "ok", value: { status: "current", label: null } });
    } finally {
      database.close();
    }
  });

  it("exits 0 with a visible message on malformed stdin", () => {
    const output = home.run("user-prompt", "not json at all");
    expect(output.exitCode).toBe(0);
    expect(stdoutJson(output)).toEqual({
      systemMessage:
        "Lomet could not save this prompt for quote checks (input-not-json). Your prompt was sent as usual.",
    });
    expect(home.errorLog()).toBe("2026-11-26T03:00:00.000Z user-prompt - input-not-json\n");
  });

  it("shows a systemMessage and exits 0 when the prompt cannot be written", () => {
    home.write(
      "CREATE TRIGGER no_prompts BEFORE INSERT ON recent_prompts BEGIN SELECT RAISE(ABORT, 'no'); END",
    );
    const output = home.run("user-prompt", userPromptJson("a secret prompt text"));
    expect(output.exitCode).toBe(0);
    expect(stdoutJson(output)?.systemMessage).toBe(
      "Lomet could not save this prompt for quote checks (db-write). Your prompt was sent as usual.",
    );
    // The log holds a code, never the prompt.
    expect(home.errorLog()).toBe("2026-11-26T03:00:00.000Z user-prompt - db-write\n");
  });

  it("fails open with a visible message while another process holds the write lock", () => {
    const output = home.whileLocked(() =>
      home.run("user-prompt", userPromptJson("a prompt during a long write"), {
        busyTimeoutMs: 20,
      }),
    );
    expect(output).toEqual({
      stdout: `${JSON.stringify({
        systemMessage:
          "Lomet could not save this prompt for quote checks (db-write). Your prompt was sent as usual.",
      })}\n`,
      stderr: "",
      exitCode: 0,
    });
    expect(home.errorLog()).toBe("2026-11-26T03:00:00.000Z user-prompt - db-write\n");
    expect(home.rows("SELECT count(*) AS n FROM recent_prompts")).toEqual([{ n: 0 }]);
  });

  it("shows a systemMessage when this Node has no node:sqlite", () => {
    const output = home.run("user-prompt", userPromptJson("hi"), {
      sqlite: { kind: "error", error: { kind: "sqlite-unavailable", cause: new Error("none") } },
    });
    expect(stdoutJson(output)?.systemMessage).toBe(
      "Lomet could not save this prompt for quote checks (sqlite-unavailable). Your prompt was sent as usual. Update to Node.js 22.16 or newer.",
    );
  });

  it("tells the user to update Node when node:sqlite has no FTS5, as on Node 22.13 to 22.15", () => {
    const output = home.run("user-prompt", userPromptJson("hi"), withoutFts5);
    expect(output).toEqual({
      stdout: `${JSON.stringify({
        systemMessage:
          "Lomet could not save this prompt for quote checks (fts5-unavailable). Your prompt was sent as usual. Update to Node.js 22.16 or newer.",
      })}\n`,
      stderr: "",
      exitCode: 0,
    });
    expect(home.errorLog()).toBe("2026-11-26T03:00:00.000Z user-prompt - fts5-unavailable\n");
  });

  it("turns a throw outside runHookCommand into exit 0 and a visible message", () => {
    // cli/main uses this when reading stdin or loading SQLite throws.
    expect(hookCrashOutput("user-prompt", new Error("fd 0 closed"), false, {})).toEqual({
      stdout: `${JSON.stringify({
        systemMessage:
          "Lomet could not save this prompt for quote checks (internal). Your prompt was sent as usual. Lomet could not write hook-errors.log either.",
      })}\n`,
      stderr: "",
      exitCode: 0,
    });
    expect(
      hookCrashOutput("session-start", "not an error", true, { LOMET_DEBUG: "1" }).stderr,
    ).toBe("not an error\n");
  });

  it("exits 0 with a visible message on a Lomet bug", () => {
    const output = home.run("user-prompt", userPromptJson("hi"), {
      randomBytes: () => {
        throw new Error("random source broke");
      },
    });
    expect(output.exitCode).toBe(0);
    expect(stdoutJson(output)?.systemMessage).toBe(
      "Lomet could not save this prompt for quote checks (internal). Your prompt was sent as usual.",
    );
  });
});
