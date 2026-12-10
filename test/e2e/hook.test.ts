// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The Claude Code hooks through the built CLI. The
// child gets stdin the way Claude Code writes it and only the variables
// passed here, with LOMET_HOME on a temp dir.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUlidFactory } from "../../src/core/ulid.js";
import { openDataFs } from "../../src/fs/data-fs.js";
import { remember } from "../../src/memory/remember.js";
import { icuSegmenter } from "../unit/search/test-segmenter.js";
import { loadSqlite, openBrainDatabase } from "../../src/store/db.js";
import { builtCliPath } from "./cli-path.js";

let home: string;

beforeEach(() => {
  home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-e2e-hook-")));
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

function runHook(event: string, stdin: string): ReturnType<typeof spawnSync> & { stdout: string } {
  const systemRoot = process.env.SystemRoot;
  return spawnSync(process.execPath, [builtCliPath(), "hook", event], {
    input: stdin,
    encoding: "utf8",
    env: {
      LOMET_HOME: home,
      LANG: "en_US.UTF-8",
      ...(systemRoot === undefined ? {} : { SystemRoot: systemRoot }),
    },
  });
}

async function seedPinnedRule(text: string, pending: string): Promise<void> {
  const sqlite = await loadSqlite();
  if (sqlite.kind !== "ok") throw new Error("node:sqlite is not available");
  const dataFs = openDataFs(home, process.platform);
  if (dataFs.kind !== "ok") throw new Error("openDataFs failed");
  const opened = openBrainDatabase(sqlite.value, dataFs.value);
  if (opened.kind !== "ok") throw new Error("open failed");
  const database = opened.value;
  const nowMs = Date.UTC(2026, 10, 26, 3, 0, 0);
  const context = {
    database,
    nowMs: () => nowMs,
    newId: createUlidFactory({ nowMs: () => nowMs, randomBytes: (n) => new Uint8Array(n).fill(7) }),
    segmenter: icuSegmenter,
  };
  try {
    for (const ruleText of [text, pending]) {
      const outcome = remember(context, {
        text: ruleText,
        kind: "rule",
        origin: "user_typed",
        actor: "user",
        quote: null,
        sourceRef: null,
        projectId: null,
      });
      if (outcome.kind !== "ok") throw new Error("remember failed");
      const approve = ruleText === text ? "status = 'current', confidence = 0.95, " : "";
      database.writeTransaction(() =>
        database.run(`UPDATE facts SET ${approve}pinned = 1 WHERE id = ?`, [outcome.value.factId]),
      );
    }
  } finally {
    database.close();
  }
}

describe("lomet hook through the built cli.js", () => {
  it("runs the hook through the built cli.js with compact input", async () => {
    await seedPinnedRule("Never push to main.", "CANARY-e2e-pending-rule");
    const run = runHook(
      "session-start",
      JSON.stringify({
        session_id: "e2e-session",
        transcript_path: "/tmp/t.jsonl",
        cwd: home,
        hook_event_name: "SessionStart",
        source: "compact",
      }),
    );
    expect(run.status).toBe(0);
    expect(run.stderr).toBe("");
    expect(JSON.parse(run.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext:
          "Pinned rules from Lomet. The user approved each one. Follow them in this session.\n- Never push to main.",
      },
    });
    expect(run.stdout).not.toContain("CANARY");
  });

  it("exits 0 with a systemMessage on malformed stdin", () => {
    const run = runHook("session-start", "{oops");
    expect(run.status).toBe(0);
    expect(run.stderr).toBe("");
    expect(JSON.parse(run.stdout)).toMatchObject({
      systemMessage:
        "Lomet could not load your pinned rules (input-not-json). Claude Code will continue without them.",
    });
    expect(fs.readFileSync(path.join(home, "hook-errors.log"), "utf8")).toMatch(
      / session-start - input-not-json\n$/u,
    );
  });

  it("records a prompt and prints nothing for user-prompt", () => {
    const run = runHook(
      "user-prompt",
      JSON.stringify({ session_id: "s", hook_event_name: "UserPromptSubmit", prompt: "hello" }),
    );
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe("");
  });

  it("exits 0 with a systemMessage on stdin over 1 MiB", () => {
    const run = runHook("user-prompt", " ".repeat(1024 * 1024 + 10));
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({
      systemMessage:
        "Lomet could not save this prompt for quote checks (input-too-large). Your prompt was sent as usual.",
    });
  });
});
