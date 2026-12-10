// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The one store opener that `lomet mcp`, the card commands, `lomet ask`,
// `morning`, `usage`, `view`, `where`, `changes` and `doctor` share, on a
// temp LOMET_HOME with an injected clock.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  openMemory,
  openSweptStore,
  type OpenedMemory,
  type OpenedStore,
  type OpenMemoryError,
  type OpenMemoryInputs,
  type OpenStoreError,
  type OpenStoreInputs,
} from "../../../src/cli/open-memory.js";
import type { Result } from "../../../src/core/result.js";
import { remember } from "../../../src/memory/remember.js";
import { searchIndexSignature } from "../../../src/search/fts.js";
import { icuSegmenter } from "../search/test-segmenter.js";
import { DAY_MS, inferred, openTestStore, START_MS, value } from "../memory/write-context.js";
import { sqlite } from "../store/sqlite.js";

let home: string;
let opened: OpenedStore[];

beforeEach(() => {
  home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-open-memory-")));
  opened = [];
});

afterEach(() => {
  for (const memory of opened.splice(0)) memory.context.database.close();
  fs.rmSync(home, { recursive: true, force: true });
});

function open(
  overrides: Partial<OpenMemoryInputs> & { readonly env?: Record<string, string> } = {},
): Result<OpenedMemory, OpenMemoryError> {
  const { env, ...rest } = overrides;
  const outcome = openMemory({
    environment: {
      env: env ?? { LOMET_HOME: home },
      isTTY: false,
      columns: undefined,
      platform: process.platform,
    },
    sqlite,
    nowMs: () => START_MS,
    randomBytes: (length) => new Uint8Array(length).fill(3),
    segmenter: icuSegmenter,
    ...rest,
  });
  if (outcome.kind === "ok") opened.push(outcome.value);
  return outcome;
}

function errorKind(outcome: Result<OpenedMemory, OpenMemoryError>): string {
  return outcome.kind === "error" ? outcome.error.kind : "ok";
}

function brainDb(): string {
  return path.join(home, "brain.db");
}

describe("openMemory", () => {
  it("opens brain.db in the data dir with the default config", () => {
    const memory = value(open());
    expect(memory.dataDir).toBe(home);
    expect(memory.config.view.enabled).toBe(true);
    expect(fs.existsSync(brainDb())).toBe(true);
  });

  it("syncs the search index with the given segmenter", () => {
    const memory = value(open());
    expect(
      memory.context.database.get("SELECT value FROM meta WHERE key = 'search_index'")?.value,
    ).toBe(searchIndexSignature(icuSegmenter));
  });

  it("runs the sweep, so pending items older than 30 days are archived", () => {
    const store = openTestStore({ kind: "file", path: brainDb() });
    const { factId } = value(remember(store.context, inferred("Old guess")));
    store.close();
    const memory = value(open({ nowMs: () => START_MS + 31 * DAY_MS }));
    expect(
      memory.context.database.get("SELECT status FROM facts WHERE id = ?", [factId])?.status,
    ).toBe("archived");
  });

  it("reports a relative LOMET_HOME", () => {
    expect(errorKind(open({ env: { LOMET_HOME: "relative" } }))).toBe("data-dir-path");
  });

  it("reports an invalid config.toml before it opens brain.db", () => {
    fs.writeFileSync(path.join(home, "config.toml"), "[view]\ncolor = true\n");
    expect(errorKind(open())).toBe("config");
    expect(fs.existsSync(brainDb())).toBe(false);
  });

  it("reports a data dir that is a file", () => {
    const file = path.join(home, "file");
    fs.writeFileSync(file, "");
    expect(errorKind(open({ env: { LOMET_HOME: file } }))).toBe("data-fs");
  });

  it("reports a missing node:sqlite without creating the data dir", () => {
    const dataDir = path.join(home, "new");
    expect(
      errorKind(
        open({
          env: { LOMET_HOME: dataDir },
          sqlite: undefined,
        }),
      ),
    ).toBe("sqlite-unavailable");
    expect(fs.existsSync(dataDir)).toBe(false);
  });

  it("reports a brain.db that is not a database", () => {
    fs.writeFileSync(brainDb(), "not a database at all".repeat(100));
    expect(errorKind(open())).toBe("database");
  });

  it("reports a sweep that could not get the write lock", () => {
    value(open());
    const writer = new sqlite.DatabaseSync(brainDb());
    try {
      writer.exec("BEGIN IMMEDIATE");
      expect(errorKind(open())).toBe("tidy");
      writer.exec("ROLLBACK");
    } finally {
      writer.close();
    }
  });
});

describe("openSweptStore", () => {
  function openStore(
    overrides: Partial<OpenStoreInputs> = {},
  ): Result<OpenedStore, OpenStoreError> {
    const outcome = openSweptStore({
      dataDir: home,
      platform: process.platform,
      sqlite,
      nowMs: () => START_MS,
      randomBytes: (length) => new Uint8Array(length).fill(3),
      segmenter: icuSegmenter,
      ...overrides,
    });
    if (outcome.kind === "ok") opened.push(outcome.value);
    return outcome;
  }

  it("runs the sweep and syncs the search index, like openMemory", () => {
    const store = openTestStore({ kind: "file", path: brainDb() });
    const { factId } = value(remember(store.context, inferred("Old guess")));
    store.close();
    const { database } = value(openStore({ nowMs: () => START_MS + 31 * DAY_MS })).context;
    expect(database.get("SELECT status FROM facts WHERE id = ?", [factId])?.status).toBe(
      "archived",
    );
    expect(database.get("SELECT value FROM meta WHERE key = 'search_index'")?.value).toBe(
      searchIndexSignature(icuSegmenter),
    );
  });

  it("does not read config.toml", () => {
    fs.writeFileSync(path.join(home, "config.toml"), "[view]\ncolor = true\n");
    expect(value(openStore()).context.database).toBeDefined();
  });

  it("reports a missing node:sqlite without creating the data dir", () => {
    const dataDir = path.join(home, "new");
    const outcome = openStore({ dataDir, sqlite: undefined });
    expect(outcome.kind === "error" ? outcome.error.kind : "ok").toBe("sqlite-unavailable");
    expect(fs.existsSync(dataDir)).toBe(false);
  });

  it("reports a node:sqlite without FTS5, as on Node 22.13 to 22.15, without creating the data dir", () => {
    // A stand-in whose databases fail like a SQLite built without FTS5.
    class NoFts5 extends sqlite.DatabaseSync {
      override exec(): void {
        throw new Error("no such module: fts5");
      }
    }
    const dataDir = path.join(home, "new");
    const outcome = openStore({ dataDir, sqlite: { DatabaseSync: NoFts5 } });
    expect(outcome.kind === "error" ? outcome.error.kind : "ok").toBe("fts5-unavailable");
    expect(fs.existsSync(dataDir)).toBe(false);
  });

  it("waits only busyTimeoutMs for a write lock another connection holds", () => {
    value(openStore());
    const writer = new sqlite.DatabaseSync(brainDb());
    try {
      writer.exec("BEGIN IMMEDIATE");
      const outcome = openStore({ busyTimeoutMs: 20 });
      expect(outcome.kind === "error" ? outcome.error.kind : "ok").toBe("tidy");
      writer.exec("ROLLBACK");
    } finally {
      writer.close();
    }
  });
});

describe("one opener", () => {
  it("leaves only cli/open-memory.ts and the hook opening brain.db in src/cli", () => {
    const cliDir = path.join(import.meta.dirname, "../../../src/cli");
    const openers = fs
      .readdirSync(cliDir)
      .filter((name) =>
        /\bopenBrainDatabase\(/u.test(fs.readFileSync(path.join(cliDir, name), "utf8")),
      )
      .sort();
    expect(openers).toEqual(["hook.ts", "open-memory.ts"]);
  });

  it("leaves the sweep to cli/open-memory.ts in src/cli", () => {
    const cliDir = path.join(import.meta.dirname, "../../../src/cli");
    const sweepers = fs
      .readdirSync(cliDir)
      .filter((name) => /\bsweep\(/u.test(fs.readFileSync(path.join(cliDir, name), "utf8")));
    expect(sweepers).toEqual(["open-memory.ts"]);
  });
});
