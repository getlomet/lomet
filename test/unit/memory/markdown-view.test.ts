// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { createHash, createHmac } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULT_MEMORY_CONFIG, type ViewConfig } from "../../../src/config/memory-config.js";
import { err, ok } from "../../../src/core/result.js";
import { openDataFs, type DataFs } from "../../../src/fs/data-fs.js";
import {
  findTextInView,
  refreshMarkdownView,
  rewriteViewForDelete,
  viewFolderHoldsFiles,
  type MarkdownViewDeps,
  type ViewRefreshReport,
} from "../../../src/memory/markdown-view.js";
import { VIEW_HMAC_KEY_FILE } from "../../../src/fs/data-dir.js";
import { ViewNotClean, ViewOff, type EditedViewFile } from "../../../src/memory/purge.js";
import { withoutTextSeen } from "../../../src/memory/edited-files.js";
import { viewKeySource } from "../../../src/memory/view-key.js";
import { largestViewPageBytes } from "../../../src/memory/markdown-view-store.js";
import { listVisibleFacts, ME_ONLY } from "../../../src/memory/visible.js";
import { openDatabase, type Database } from "../../../src/store/db.js";
import { sqlite } from "../store/sqlite.js";
import { icuSegmenter } from "../search/test-segmenter.js";
import {
  addOp,
  addVersion,
  insertCard,
  NOW,
  openMemoryDatabase,
  purgeCard,
  seededIds,
  setStatus,
} from "./seed-cards.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-view-")));
let counter = 0;

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

interface Harness {
  readonly database: Database;
  readonly dataFs: DataFs;
  readonly viewRoot: string;
  readonly ids: ReturnType<typeof seededIds>;
  readonly deps: MarkdownViewDeps;
}

function harness(config: ViewConfig = DEFAULT_MEMORY_CONFIG.view): Harness {
  counter++;
  const dataDir = path.join(base, `home-${String(counter)}`);
  const opened = openDataFs(dataDir, process.platform);
  if (opened.kind !== "ok") throw new Error("data dir");
  const database = openMemoryDatabase();
  const ids = seededIds(counter);
  return {
    database,
    dataFs: opened.value,
    viewRoot: path.join(dataDir, ...config.path.split("/")),
    ids,
    deps: {
      database,
      dataFs: opened.value,
      config,
      now: () => NOW,
      newId: ids,
      segmenter: icuSegmenter,
    },
  };
}

function openFileDatabase(file: string): Database {
  const opened = openDatabase(sqlite, { kind: "file", path: file });
  if (opened.kind !== "ok") throw new Error(`open failed: ${JSON.stringify(opened)}`);
  return opened.value;
}

/** `database`, but a write transaction fails, as a busy store would, while `failing()` says so. */
function failingWrites(database: Database, failing: () => boolean): Database {
  return {
    exec: (sql) => {
      database.exec(sql);
    },
    run: (sql, params) => database.run(sql, params),
    get: (sql, params) => database.get(sql, params),
    all: (sql, params) => database.all(sql, params),
    writeTransaction: (work) =>
      failing()
        ? err({ kind: "sqlite-error", errcode: 5, errstr: "database is locked", message: "" })
        : database.writeTransaction(work),
    checkpointTruncate: () => database.checkpointTruncate(),
    close: () => {
      database.close();
    },
  };
}

/** The size in bytes of the largest file under `dir`. */
function largestFileBytes(dir: string): number {
  return Math.max(
    ...fs
      .readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => fs.statSync(path.join(entry.parentPath, entry.name)).size),
  );
}

function refresh(h: Harness, deletedTexts?: readonly string[]): ViewRefreshReport {
  const outcome = refreshMarkdownView(h.deps, deletedTexts === undefined ? {} : { deletedTexts });
  if (outcome.kind !== "done") throw new Error("view disabled");
  return outcome.report;
}

function readPage(h: Harness, page: string): string {
  return fs.readFileSync(path.join(h.viewRoot, page), "utf8");
}

/** Every file under `dir`, as text, joined. */
function everything(dir: string): string {
  if (!fs.existsSync(dir)) return "";
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8"))
    .join("\n");
}

/** Seeded canaries: hidden text that must never reach the view. */
function canary(label: string): string {
  return `CANARY-${label}-7f3a9c`;
}

describe("refreshMarkdownView", () => {
  it("writes nothing when view.enabled is false", () => {
    const h = harness({ ...DEFAULT_MEMORY_CONFIG.view, enabled: false });
    insertCard(h.database, h.ids, { text: "we use pnpm" });
    expect(refreshMarkdownView(h.deps)).toEqual({ kind: "disabled" });
    expect(fs.readdirSync(h.dataFs.dataDir)).toEqual([]);
  });

  it("excludes pending items and shows only their count", () => {
    const h = harness();
    insertCard(h.database, h.ids, { text: "repo uses pnpm" });
    const statuses = [
      "pending",
      "paused",
      "rejected",
      "superseded",
      "archived",
      "unclear",
    ] as const;
    for (const status of statuses) {
      insertCard(h.database, h.ids, { text: canary(status), status });
      insertCard(h.database, h.ids, { text: canary(`${status}-rule`), status, kind: "rule" });
    }
    insertCard(h.database, h.ids, {
      text: canary("unapproved-rule"),
      kind: "rule",
      status: "pending",
      pinned: true,
    });
    // A card deleted for good, an op payload and a recorded prompt.
    const deleted = insertCard(h.database, h.ids, { text: canary("deleted") });
    purgeCard(h.database, deleted);
    const shown = insertCard(h.database, h.ids, { text: "edited card" });
    addOp(h.database, h.ids, { factId: shown, type: "edit", actor: "user" }, canary("payload"));
    h.database.run("INSERT INTO recent_prompts (id, at, session_id, text) VALUES (?, ?, 's1', ?)", [
      h.ids(),
      NOW,
      canary("prompt"),
    ]);

    refresh(h);
    const written = everything(h.viewRoot);
    expect(written).not.toContain("CANARY");
    expect(readPage(h, "index.md")).toContain(
      "3 items wait for your approval. They are not shown here.",
    );
    expect(written).toContain("- repo uses pnpm ^f-");
  });

  it("removes a card from every page once it is paused", () => {
    const h = harness();
    const id = insertCard(h.database, h.ids, { text: canary("soon-paused") });
    insertCard(h.database, h.ids, { text: "stays", kind: "rule" });
    refresh(h);
    expect(everything(h.viewRoot)).toContain(canary("soon-paused"));
    setStatus(h.database, id, "paused");
    refresh(h);
    expect(everything(h.viewRoot)).not.toContain("CANARY");
  });

  it("rewrites a page it wrote over 1 MiB once a card on it is paused", () => {
    const h = harness();
    // 50 cards of 8000 Thai letters, 24,000 bytes each, on one topic page.
    const ids = Array.from({ length: 50 }, (_, index) =>
      insertCard(h.database, h.ids, { text: `${canary(String(index))} ${"ก".repeat(7980)}` }),
    );
    refresh(h);
    const page = path.join(h.viewRoot, "topics", "global.md");
    expect(fs.statSync(page).size).toBeGreaterThan(1024 * 1024);
    setStatus(h.database, ids[0] ?? "", "paused");
    const report = refresh(h);
    expect(report.failures).toEqual([]);
    expect(readPage(h, "topics/global.md")).not.toContain(canary("0"));
  });

  it("does not write a stale page after another process changed the store and rewrote the view", () => {
    // Two connections to one file stand in for two processes: this one (an
    // MCP server) renders while the card is current; at its first page
    // write, the other (a CLI) pauses the card and rewrites the view.
    const h = harness();
    const file = path.join(h.dataFs.dataDir, "brain.db");
    const first = openFileDatabase(file);
    const second = openFileDatabase(file);
    const id = insertCard(first, h.ids, { text: canary("raced") });
    const other = { ...h.deps, database: second };
    expect(refreshMarkdownView(other).kind).toBe("done");
    let interleaved = false;
    const racing: MarkdownViewDeps = {
      ...h.deps,
      database: first,
      dataFs: {
        ...h.dataFs,
        writeAtomic: (relPath, text) => {
          if (!interleaved) {
            interleaved = true;
            setStatus(second, id, "paused");
            refreshMarkdownView(other);
            expect(everything(h.viewRoot)).not.toContain("CANARY");
          }
          return h.dataFs.writeAtomic(relPath, text);
        },
      },
    };
    insertCard(second, h.ids, { text: "a new card, so the view is written again" });
    expect(refreshMarkdownView(racing).kind).toBe("done");
    expect(interleaved).toBe(true);
    expect(everything(h.viewRoot)).not.toContain("CANARY");
    first.close();
    second.close();
  });

  it("reports no store error from a render it threw away for a stale one", () => {
    const h = harness();
    const file = path.join(h.dataFs.dataDir, "brain.db");
    const first = openFileDatabase(file);
    const second = openFileDatabase(file);
    insertCard(first, h.ids, { text: "a card" });
    expect(refreshMarkdownView({ ...h.deps, database: second }).kind).toBe("done");
    // The first write transaction of the first render fails once, as a
    // busy store would; the second render stores everything.
    let failNextWrite = true;
    const flaky: Database = {
      exec: (sql) => {
        first.exec(sql);
      },
      run: (sql, params) => first.run(sql, params),
      get: (sql, params) => first.get(sql, params),
      all: (sql, params) => first.all(sql, params),
      writeTransaction: (work) => {
        if (!failNextWrite) return first.writeTransaction(work);
        failNextWrite = false;
        return err({ kind: "sqlite-error", errcode: 5, errstr: "database is locked", message: "" });
      },
      checkpointTruncate: () => first.checkpointTruncate(),
      close: () => {
        first.close();
      },
    };
    let interleaved = false;
    const racing: MarkdownViewDeps = {
      ...h.deps,
      database: flaky,
      dataFs: {
        ...h.dataFs,
        writeAtomic: (relPath, text) => {
          if (!interleaved) {
            interleaved = true;
            insertCard(second, h.ids, { text: "another process's card" });
          }
          return h.dataFs.writeAtomic(relPath, text);
        },
      },
    };
    insertCard(second, h.ids, {
      text: `a longer card, so the largest page grows ${"x".repeat(5000)}`,
    });
    const outcome = refreshMarkdownView(racing);
    expect([interleaved, failNextWrite]).toEqual([true, false]);
    expect(outcome.kind === "done" && outcome.report.storeErrors).toEqual([]);
    first.close();
    second.close();
  });

  it("notes the largest page's size on a later run when the run that wrote it could not", () => {
    const h = harness();
    insertCard(h.database, h.ids, { text: `a long card ${"x".repeat(5000)}` });
    // The first write transaction (the root and the page size) fails once.
    let failOnce = true;
    const flaky = failingWrites(h.database, () => {
      const failing = failOnce;
      failOnce = false;
      return failing;
    });
    const first = refreshMarkdownView({ ...h.deps, database: flaky });
    expect(first.kind === "done" && first.report.storeErrors.length).toBe(1);
    expect(refresh(h).written).toEqual([]);
    expect(largestViewPageBytes(h.database)).toBe(largestFileBytes(h.viewRoot));
  });

  it("reports a page hash a thrown-away render could not record when the page is then held", () => {
    const h = harness();
    const file = path.join(h.dataFs.dataDir, "brain.db");
    const first = openFileDatabase(file);
    const second = openFileDatabase(file);
    insertCard(first, h.ids, { text: "a card" });
    expect(refreshMarkdownView({ ...h.deps, database: second }).kind).toBe("done");
    // At its first page write, another process adds a card, and the
    // transaction that records the written page's hash then fails.
    let failNextWrite = false;
    const flaky = failingWrites(first, () => {
      const failing = failNextWrite;
      failNextWrite = false;
      return failing;
    });
    let interleaved = false;
    const racing: MarkdownViewDeps = {
      ...h.deps,
      database: flaky,
      dataFs: {
        ...h.dataFs,
        writeAtomic: (relPath, text) => {
          if (!interleaved) {
            interleaved = true;
            insertCard(second, h.ids, { text: "another process's card" });
            failNextWrite = true;
          }
          return h.dataFs.writeAtomic(relPath, text);
        },
      },
    };
    insertCard(second, h.ids, { text: "a second card" });
    const outcome = refreshMarkdownView(racing);
    if (outcome.kind !== "done") throw new Error("view disabled");
    // The next render finds the page neither as recorded nor as it would
    // write it, so the page is held, and the lost hash is a store error.
    expect(outcome.report.held.length).toBeGreaterThan(0);
    expect(outcome.report.storeErrors).toEqual([
      { kind: "sqlite-error", errcode: 5, errstr: "database is locked", message: "" },
    ]);
    first.close();
    second.close();
  });

  it("removes a paused card's text even when its page hash was never recorded", () => {
    const h = harness();
    const id = insertCard(h.database, h.ids, { text: canary("unrecorded") });
    refresh(h);
    h.database.run("DELETE FROM export_files");
    setStatus(h.database, id, "paused");
    refresh(h);
    expect(everything(h.viewRoot)).not.toContain("CANARY");
  });

  it("queues the user's edit of a line whose card was paused in the meantime", () => {
    const h = harness();
    const id = insertCard(h.database, h.ids, { text: "repo uses pnpm" });
    insertCard(h.database, h.ids, { text: "other" });
    refresh(h);
    const topic = path.join(h.viewRoot, "topics/global.md");
    fs.writeFileSync(topic, fs.readFileSync(topic, "utf8").replace("uses pnpm", "uses bun"));
    setStatus(h.database, id, "paused");
    const report = refresh(h);
    expect(report.queued).toBe(1);
    expect(readPage(h, "topics/global.md")).not.toContain("uses bun");
    expect(h.database.get("SELECT text, status FROM facts WHERE origin = 'markdown_edit'")).toEqual(
      { text: "repo uses bun", status: "pending" },
    );
  });

  it("never brings back a deleted card's line as a new item", () => {
    const h = harness();
    const id = insertCard(h.database, h.ids, { text: canary("gone") });
    insertCard(h.database, h.ids, { text: "other" });
    refresh(h);
    const topic = path.join(h.viewRoot, "topics/global.md");
    fs.writeFileSync(topic, fs.readFileSync(topic, "utf8").replace("gone", "gone-edited"));
    purgeCard(h.database, id);
    const report = refresh(h);
    expect(report.queued).toBe(0);
    expect(everything(h.viewRoot)).not.toContain("CANARY");
  });

  it("skips unchanged pages", () => {
    const h = harness();
    insertCard(h.database, h.ids, { text: "a" });
    expect(refresh(h).written).toHaveLength(5);
    const second = refresh(h);
    expect(second.written).toEqual([]);
    expect(second.unchanged).toHaveLength(5);
  });

  it("queues a user edit as pending instead of overwriting", () => {
    const h = harness();
    insertCard(h.database, h.ids, { text: "repo uses pnpm", scope: "web" });
    refresh(h);
    const edited = readPage(h, "topics/web.md").replace("repo uses pnpm", "repo uses bun");
    fs.writeFileSync(path.join(h.viewRoot, "topics/web.md"), `${edited}- deploys on friday\n`);

    insertCard(h.database, h.ids, { text: "another card", scope: "web" });
    const report = refresh(h);
    expect(readPage(h, "topics/web.md")).toBe(`${edited}- deploys on friday\n`);
    expect(report.held).toEqual([{ path: "topics/web.md", reason: "edited", missingCards: 1 }]);
    expect(report.queued).toBe(2);

    const queued = h.database.all(
      `SELECT f.text, f.status, f.origin, f.trust, f.scope, e.origin AS episode_origin,
         e.source_ref, (SELECT count(*) FROM edges WHERE from_id = f.id AND type = 'about') AS about
       FROM facts f JOIN episodes e ON e.id = f.episode_id
       WHERE f.origin = 'markdown_edit' ORDER BY f.text`,
    );
    expect(queued).toEqual([
      {
        text: "deploys on friday",
        status: "pending",
        origin: "markdown_edit",
        trust: 0.6,
        scope: "web",
        episode_origin: "markdown_edit",
        source_ref: "markdown-view:topics/web.md",
        about: 0,
      },
      {
        text: "repo uses bun",
        status: "pending",
        origin: "markdown_edit",
        trust: 0.6,
        scope: "web",
        episode_origin: "markdown_edit",
        source_ref: "markdown-view:topics/web.md",
        about: 1,
      },
    ]);
    // The approved card is untouched and still the one shown.
    expect(listVisibleFacts(h.database, ME_ONLY).map((card) => card.text)).toEqual([
      "repo uses pnpm",
      "another card",
    ]);
    // Lomet itself never writes the pending text, and does not queue it twice.
    expect(readPage(h, "index.md")).not.toContain("bun");
    expect(refresh(h).queued).toBe(0);
  });

  it("does not take a stale line for an edit after the card changed in memory", () => {
    const h = harness();
    const id = insertCard(h.database, h.ids, { text: "uses yarn" });
    refresh(h);
    fs.appendFileSync(path.join(h.viewRoot, "topics/global.md"), "- note by hand\n");
    addVersion(h.database, h.ids, id, "uses yarn");
    h.database.run("UPDATE facts SET text = 'uses pnpm' WHERE id = ?", [id]);
    const report = refresh(h);
    expect(report.queued).toBe(1);
    expect(
      h.database.get("SELECT count(*) AS n FROM facts WHERE origin = 'markdown_edit'")?.n,
    ).toBe(1);
  });

  it("leaves no text of a card deleted for good, even in a page the user edited", () => {
    const h = harness();
    const secret = canary("secret");
    const id = insertCard(h.database, h.ids, { text: secret });
    insertCard(h.database, h.ids, { text: "keep" });
    refresh(h);
    fs.appendFileSync(path.join(h.viewRoot, "topics/global.md"), `- my note\n- ${secret}\n`);
    refresh(h);
    purgeCard(h.database, id);
    const report = refresh(h, [secret]);
    expect(everything(h.viewRoot)).not.toContain("CANARY");
    expect(readPage(h, "topics/global.md")).toContain("- my note");
    expect(report.remaining).toEqual([]);
  });

  it("lists every place a deleted text still lives, mine included", () => {
    const h = harness();
    const id = insertCard(h.database, h.ids, { text: "shared [text]" });
    insertCard(h.database, h.ids, { text: "shared [text]", kind: "rule" });
    refresh(h);
    fs.mkdirSync(path.join(h.viewRoot, "mine", "deep"), { recursive: true });
    fs.writeFileSync(path.join(h.viewRoot, "mine", "deep", "notes.md"), "shared [text]\n");
    purgeCard(h.database, id);
    const report = refresh(h, ["shared [text]"]);
    expect(report.remaining.map((place) => [place.kind, place.path])).toEqual([
      ["holds", "mine/deep/notes.md"],
      ["holds", "rules.md"],
    ]);
    expect(fs.readFileSync(path.join(h.viewRoot, "mine", "deep", "notes.md"), "utf8")).toBe(
      "shared [text]\n",
    );
  });

  it("never writes into mine", () => {
    const h = harness();
    insertCard(h.database, h.ids, { text: "a", scope: "mine" });
    fs.mkdirSync(path.join(h.viewRoot, "mine"), { recursive: true });
    fs.writeFileSync(path.join(h.viewRoot, "mine", "index.md"), "my own\n");
    h.database.run(
      "INSERT INTO export_files (path, sha256, written_at) VALUES ('mine/index.md', 'x', ?)",
      [NOW],
    );
    refresh(h);
    refresh(h, ["my own"]);
    expect(fs.readdirSync(path.join(h.viewRoot, "mine"))).toEqual(["index.md"]);
    expect(fs.readFileSync(path.join(h.viewRoot, "mine", "index.md"), "utf8")).toBe("my own\n");
    expect(fs.existsSync(path.join(h.viewRoot, "topics", "mine.md"))).toBe(true);
  });

  it("records hashes again after a crash between writing and recording", () => {
    const h = harness();
    insertCard(h.database, h.ids, { text: "a" });
    refresh(h);
    h.database.run("DELETE FROM export_files");
    const report = refresh(h);
    expect(report.written).toEqual([]);
    expect(report.held).toEqual([]);
    expect(h.database.get("SELECT count(*) AS n FROM export_files")?.n).toBe(5);
  });

  it("writes under view.path and leaves out view.exclude_kinds", () => {
    const h = harness({ enabled: true, path: "wiki", excludeKinds: ["event"] });
    insertCard(h.database, h.ids, { text: canary("health"), kind: "event" });
    insertCard(h.database, h.ids, { text: "a" });
    refresh(h);
    expect(fs.existsSync(path.join(h.dataFs.dataDir, "wiki", "index.md"))).toBe(true);
    expect(everything(h.dataFs.dataDir)).not.toContain("CANARY");
  });

  it("lists recent changes to shown cards and counts the rest", () => {
    const h = harness();
    const shown = insertCard(h.database, h.ids, { text: "a" });
    const hidden = insertCard(h.database, h.ids, { text: canary("hidden"), status: "pending" });
    addOp(h.database, h.ids, { factId: shown, type: "pin", actor: "ai:claude-code" });
    addOp(h.database, h.ids, { factId: hidden, type: "remember", actor: "system" });
    addOp(h.database, h.ids, { factId: null, type: "delete", actor: "user" });
    refresh(h);
    const log = readPage(h, "log.md");
    expect(log).toContain(
      "- 2026-11-26 Pinned by AI tool claude-code: [see card](topics/global.md#^f-",
    );
    expect(log).toContain("2 more changes were made to cards that are not shown here.");
  });

  it("reports store failures and still writes the pages", () => {
    const h = harness();
    insertCard(h.database, h.ids, { text: "a" });
    refresh(h);
    fs.appendFileSync(path.join(h.viewRoot, "topics/global.md"), "- new line\n");
    insertCard(h.database, h.ids, { text: "b", kind: "rule" });
    h.database.exec(
      "CREATE TEMP TRIGGER no_episodes BEFORE INSERT ON episodes BEGIN SELECT RAISE(ABORT, 'no'); END",
    );
    h.database.exec(
      "CREATE TEMP TRIGGER no_exports BEFORE UPDATE ON export_files BEGIN SELECT RAISE(ABORT, 'no'); END",
    );
    const report = refresh(h);
    expect(report.queued).toBe(0);
    expect(report.storeErrors.map((error) => error.kind)).toEqual(["sqlite-error", "sqlite-error"]);
    expect(report.written).toContain("rules.md");
  });

  it("reports pages it cannot read or write", () => {
    const h = harness();
    fs.mkdirSync(path.join(h.viewRoot, "index.md"), { recursive: true });
    fs.writeFileSync(path.join(h.viewRoot, "topics"), "a file where a folder goes\n");
    insertCard(h.database, h.ids, { text: "a" });
    const report = refresh(h);
    expect(report.failures.map((failure) => failure.path).sort()).toEqual([
      "index.md",
      "topics/global.md",
    ]);
  });

  it("finds nothing when the view does not exist or the text is empty", () => {
    const h = harness();
    expect(findTextInView(h.deps, ["anything"])).toEqual([]);
    refresh(h);
    expect(findTextInView(h.deps, ["", "\n"])).toEqual([]);
  });

  it("lists a linked folder under the view as a place it cannot check", () => {
    const h = harness();
    refresh(h);
    const notes = path.join(base, `notes-${String(counter)}`);
    fs.mkdirSync(notes);
    fs.writeFileSync(path.join(notes, "notes.md"), "my vault code is 4471\n");
    // "junction" lets Windows make the link without admin rights; elsewhere it is ignored.
    fs.symlinkSync(notes, path.join(h.viewRoot, "mine"), "junction");

    expect(findTextInView(h.deps, ["my vault code is 4471"])).toEqual([
      { kind: "unreadable", path: "mine" },
    ]);
  });
});

describe("rewriteViewForDelete", () => {
  const notesPath = `${DEFAULT_MEMORY_CONFIG.view.path}/mine/notes.md`;

  const SECRET = "my vault code is 4471";

  function writeNotes(h: Harness, text: string): void {
    fs.mkdirSync(path.join(h.viewRoot, "mine"), { recursive: true });
    fs.writeFileSync(path.join(h.viewRoot, "mine", "notes.md"), text);
  }

  function keyFile(h: Harness): string {
    return path.join(h.dataFs.dataDir, VIEW_HMAC_KEY_FILE);
  }

  function rewrite(
    h: Harness,
    deletedTexts: readonly string[],
    earlier: readonly EditedViewFile[] = [],
  ): ReturnType<typeof rewriteViewForDelete> {
    return rewriteViewForDelete(h.deps, deletedTexts, earlier, viewKeySource(h.dataFs));
  }

  function notClean(outcome: ReturnType<typeof rewriteViewForDelete>): ViewNotClean {
    if (outcome.kind !== "error" || !(outcome.error instanceof ViewNotClean)) {
      throw new Error(`not ViewNotClean: ${JSON.stringify(outcome)}`);
    }
    return outcome.error;
  }

  /** The data dir, with every write of `failingPath` failing as EACCES. */
  function failingWrites(h: Harness, failingPath: string): DataFs {
    return {
      ...h.dataFs,
      writeAtomic: (relPath, text) =>
        relPath === failingPath
          ? err({ kind: "io-failed", operation: "open", code: "EACCES", path: relPath })
          : h.dataFs.writeAtomic(relPath, text),
    };
  }

  /** The file a delete of `deleted` recorded in mine/notes.md. */
  function recorded(
    h: Harness,
    text = `# My notes\n${SECRET}\n`,
    deleted: string = SECRET,
  ): EditedViewFile {
    writeNotes(h, text);
    const [check, ...more] = notClean(rewrite(h, [deleted])).edited;
    if (check === undefined || more.length > 0) throw new Error("expected one file");
    return check.file;
  }

  /**
   * A later run found the text in `file`: it is listed, with a "text" cache
   * value for the file as it is now.
   */
  function stillHolds(file: EditedViewFile): readonly unknown[] {
    const textSeen: unknown = expect.stringMatching(/^[0-9a-f]{64}$/u);
    return [{ file: { ...file, textSeen }, found: "text" }];
  }

  it("is clean when nothing holds the deleted text, and makes no key", () => {
    const h = harness();
    insertCard(h.database, h.ids, { text: "keep" });
    expect(rewrite(h, ["gone"])).toEqual(ok(undefined));
    expect(fs.existsSync(keyFile(h))).toBe(false);
  });

  it("records a file the user edited by its data-dir path and line HMACs, creating the key", () => {
    const h = harness();
    writeNotes(h, `# My notes\n${SECRET}\n`);
    const error = notClean(rewrite(h, [SECRET]));
    const keyHex = fs.readFileSync(keyFile(h), "utf8");
    const hmac = (line: string): string =>
      createHmac("sha256", Buffer.from(keyHex, "hex")).update(line, "utf8").digest("hex");
    const onDisk = viewKeySource(h.dataFs).read();
    const keyIdOnDisk = onDisk.kind === "ok" ? onDisk.key.id : "no key";
    // Every window of 12 characters; the 4 with the lowest HMACs are kept,
    // in the order they come in the text.
    const lowest = Array.from({ length: SECRET.length - 11 }, (_, start) => ({
      start,
      windowHmac: hmac(SECRET.slice(start, start + 12)),
    }))
      .sort((first, second) => (first.windowHmac < second.windowHmac ? -1 : 1))
      .slice(0, 4)
      .sort((first, second) => first.start - second.start);
    const lowestWindows = lowest.map((entry) => entry.windowHmac);
    // The tagged HMAC of each kept window's first 4 characters, cut
    // to 12 bits (3 hex digits).
    const headHmacs = [
      ...new Set(
        lowest.map((entry) =>
          hmac(`\u{0}head\u{0}${SECRET.slice(entry.start, entry.start + 4)}`).slice(0, 3),
        ),
      ),
    ].sort();
    expect(error.writeFailed).toBe(false);
    expect(error.edited).toEqual([
      {
        file: {
          kind: "lines",
          path: notesPath,
          keyId: keyIdOnDisk,
          lineHmacs: [hmac(SECRET)],
          windowSets: [lowestWindows],
          shortForms: [],
          headHmacs,
        },
        found: "text",
      },
    ]);
    const stored = JSON.stringify(error.edited);
    expect(stored).not.toContain("vault code is 4471");
    expect(stored).not.toContain(keyHex);
    const fileSha = createHash("sha256").update(`# My notes\n${SECRET}\n`).digest("hex");
    expect(stored).not.toContain(fileSha);
    expect(stored).not.toContain(createHash("sha256").update(SECRET).digest("hex"));
  });

  it("finds a deleted text stored with an invisible character in a file that holds it", () => {
    const h = harness();
    writeNotes(h, "my secret\u200B note here\n");
    const error = notClean(rewrite(h, ["my secret\u200B note"]));
    expect(error.writeFailed).toBe(false);
    expect(error.edited.map((check) => check.file.path)).toEqual([notesPath]);
  });

  it("finds a deleted text in a file that holds it with an invisible character", () => {
    const h = harness();
    writeNotes(h, "my secret\u200B note here\n");
    const error = notClean(rewrite(h, ["my secret note"]));
    expect(error.writeFailed).toBe(false);
    expect(error.edited.map((check) => check.file.path)).toEqual([notesPath]);
  });

  it("finds a deleted text in a file that holds it with a bidi override or an escape sequence", () => {
    const h = harness();
    writeNotes(h, "my \u202Esecret\u001b[31m note here\n");
    const error = notClean(rewrite(h, ["my secret note"]));
    expect(error.writeFailed).toBe(false);
    expect(error.edited.map((check) => check.file.path)).toEqual([notesPath]);
  });

  it("finds an old deleted text with an invisible character where an escape sequence runs into it", () => {
    const h = harness();
    writeNotes(h, "\u001b[31m\u200Bsecret here\n");
    const error = notClean(rewrite(h, ["m\u200Bsecret"]));
    expect(error.writeFailed).toBe(false);
    expect(error.edited.map((check) => check.file.path)).toEqual([notesPath]);
  });

  it("finds a deleted text the view escapes in a file that holds it with an invisible character", () => {
    const h = harness();
    writeNotes(h, "- \\[secret\u200B\\] note\n");
    const error = notClean(rewrite(h, ["[secret]"]));
    expect(error.writeFailed).toBe(false);
    expect(error.edited.map((check) => check.file.path)).toEqual([notesPath]);
  });

  it("is clean when a file holds only other text with invisible characters", () => {
    const h = harness();
    writeNotes(h, "my other\u200B note here\n");
    expect(rewrite(h, ["my secret\u200B note"])).toEqual(ok(undefined));
  });

  it("finds a deleted text a file in mine holds across two lines with LF", () => {
    const h = harness();
    writeNotes(h, "notes\nmy secret\nnote here\n");
    const error = notClean(rewrite(h, ["my secret note"]));
    expect(error.writeFailed).toBe(false);
    expect(error.edited.map((check) => check.file.path)).toEqual([notesPath]);
  });

  it("finds a deleted text a file in mine holds across two lines with CRLF", () => {
    const h = harness();
    writeNotes(h, "notes\r\nmy secret\r\n  note here\r\n");
    const error = notClean(rewrite(h, ["my secret note"]));
    expect(error.writeFailed).toBe(false);
    expect(error.edited.map((check) => check.file.path)).toEqual([notesPath]);
  });

  it("finds a deleted card in a page the user's editor hard-wrapped", () => {
    const h = harness();
    const text = "a long card about the secret server password rotation";
    insertCard(h.database, h.ids, { text: "keep" });
    const doomed = insertCard(h.database, h.ids, { text });
    refresh(h);
    const pagePath = path.join(h.viewRoot, "topics", "global.md");
    const page = fs.readFileSync(pagePath, "utf8");
    expect(page).toContain(`- ${text}`);
    fs.writeFileSync(
      pagePath,
      page.replace(text, "a long card about the secret\n  server password rotation"),
    );
    purgeCard(h.database, doomed);
    const error = notClean(rewrite(h, [text]));
    expect(error.writeFailed).toBe(false);
    expect(error.edited.map((check) => check.file.path)).toEqual([
      `${DEFAULT_MEMORY_CONFIG.view.path}/topics/global.md`,
    ]);
  });

  it("finds a deleted text the view escapes in a file that holds it across two lines", () => {
    const h = harness();
    writeNotes(h, "- \\[secret\\]\n  note\n");
    const error = notClean(rewrite(h, ["[secret] note"]));
    expect(error.writeFailed).toBe(false);
    expect(error.edited.map((check) => check.file.path)).toEqual([notesPath]);
  });

  it("finds a deleted text without U+FE0F in a file that holds it with U+FE0F", () => {
    const h = harness();
    writeNotes(h, "I \u{2764}\u{FE0F} my secret\n");
    const error = notClean(rewrite(h, ["I \u{2764} my secret"]));
    expect(error.writeFailed).toBe(false);
    expect(error.edited.map((check) => check.file.path)).toEqual([notesPath]);
  });

  it("finds a deleted text with U+FE0F in a file that holds it without U+FE0F", () => {
    const h = harness();
    writeNotes(h, "I \u{2764} my secret\n");
    const error = notClean(rewrite(h, ["I \u{2764}\u{FE0F} my secret"]));
    expect(error.writeFailed).toBe(false);
    expect(error.edited.map((check) => check.file.path)).toEqual([notesPath]);
  });

  it("is clean when a file holds a longer word that starts with the deleted text", () => {
    const h = harness();
    writeNotes(h, "my secretive notebook\n");
    expect(rewrite(h, ["my secret note"])).toEqual(ok(undefined));
  });

  it("is clean when a file holds a longer word and an invisible character", () => {
    const h = harness();
    writeNotes(h, "my secretive\u{200B} notebook\n");
    expect(rewrite(h, ["my secret note"])).toEqual(ok(undefined));
  });

  it("is clean when the deleted text is only selectors and spaces, which the check skips", () => {
    const h = harness();
    writeNotes(h, "I \u{2764}\u{FE0F} my notes\n");
    expect(rewrite(h, ["\u{FE0F} \u{FE0E}"])).toEqual(ok(undefined));
  });

  it("checks a long file of white space and selectors and finds nothing in it", () => {
    const h = harness();
    // About 700 KB, under the 1 MiB read limit.
    writeNotes(h, `${" \r\n\t\u{FE0F}".repeat(100_000)}end\n`);
    expect(rewrite(h, ["my secret note"])).toEqual(ok(undefined));
  });

  it("is clean after a delete scrubs a card whose stored text holds an invisible character", () => {
    const h = harness();
    insertCard(h.database, h.ids, { text: "keep" });
    const doomed = insertCard(h.database, h.ids, { text: "my secret\u200B note" });
    refresh(h);
    expect(everything(h.viewRoot)).toContain("my secret note");
    purgeCard(h.database, doomed);
    expect(rewrite(h, ["my secret\u200B note"])).toEqual(ok(undefined));
    expect(everything(h.viewRoot)).not.toContain("secret");
  });

  it("is a write failure, with no edited file, when Lomet cannot read a place in the view", () => {
    const h = harness();
    fs.mkdirSync(path.join(h.viewRoot, "index.md"), { recursive: true });
    expect(notClean(rewrite(h, ["gone"]))).toEqual(new ViewNotClean(true, []));
  });

  it("records a place the search could not reach as one Lomet cannot check, until it is gone", () => {
    const h = harness();
    const deep = path.join(h.viewRoot, "mine", ..."abcdefghij".split(""));
    fs.mkdirSync(deep, { recursive: true });
    fs.writeFileSync(path.join(deep, "notes.md"), `${SECRET}\n`);
    const error = notClean(rewrite(h, [SECRET]));
    expect(error.writeFailed).toBe(true);
    const files = error.edited.map((check) => check.file);
    expect(error.edited.every((check) => check.found === "unknown")).toBe(true);
    expect(files).toEqual([
      {
        kind: "unverifiable",
        path: `${DEFAULT_MEMORY_CONFIG.view.path}/mine/a/b/c/d/e/f/g/h`,
        reason: "unreadable",
      },
    ]);
    // A later run does not know the text: the place stays while it is there.
    expect(notClean(rewrite(h, [], files)).edited).toEqual(error.edited);
    fs.rmSync(path.join(h.viewRoot, "mine", "a"), { recursive: true });
    expect(rewrite(h, [], files)).toEqual(ok(undefined));
  });

  it("keeps a recorded file while a deleted line is still there, even when other lines changed", () => {
    const h = harness();
    const file = recorded(h);
    writeNotes(h, `# My notes, rewritten\nanother new line\n  my vault  code is 4471\r\n`);
    expect(notClean(rewrite(h, [], [file])).edited).toEqual(stillHolds(file));
  });

  it("keeps a recorded file while the longer line that held the text is still there", () => {
    const h = harness();
    const file = recorded(h, `todo: ${SECRET}, rotate it soon\n`);
    writeNotes(h, `# added a heading\ntodo: ${SECRET}, rotate it soon\n`);
    expect(notClean(rewrite(h, [], [file])).edited).toEqual(stillHolds(file));
  });

  it("counts a recorded file clean once no recorded line is left, and drops it once gone", () => {
    const h = harness();
    const file = recorded(h);
    writeNotes(h, "# My notes\nnothing secret now\n");
    expect(rewrite(h, [], [file])).toEqual(ok(undefined));
    fs.rmSync(path.join(h.viewRoot, "mine", "notes.md"));
    expect(rewrite(h, [], [file])).toEqual(ok(undefined));
  });

  it("finds escaped view text that the user moved to a line of its own", () => {
    const h = harness();
    const shared = "shared [text] in a card";
    const file = recorded(h, "- shared \\[text\\] in a card ^f-abc\n", shared);
    writeNotes(h, "shared \\[text\\] in a card\n");
    expect(notClean(rewrite(h, [], [file])).edited).toEqual(stillHolds(file));
  });

  it("cannot tell, and keeps the file, when Lomet can no longer read it", () => {
    const h = harness();
    const file = recorded(h);
    fs.rmSync(path.join(h.viewRoot, "mine", "notes.md"));
    fs.mkdirSync(path.join(h.viewRoot, "mine", "notes.md"));
    expect(notClean(rewrite(h, [], [file])).edited).toEqual([{ file, found: "unknown" }]);
  });

  it("cannot tell, and never counts clean, when the key is gone, and makes no new key", () => {
    const h = harness();
    const file = recorded(h);
    fs.rmSync(keyFile(h));
    writeNotes(h, "# My notes\nnothing secret now\n");
    expect(notClean(rewrite(h, [], [file])).edited).toEqual([{ file, found: "unknown" }]);
    expect(fs.existsSync(keyFile(h))).toBe(false);
  });

  it("cannot tell when the key was replaced by another one", () => {
    const h = harness();
    const file = recorded(h);
    fs.writeFileSync(keyFile(h), "0f".repeat(32));
    writeNotes(h, "# My notes\nnothing secret now\n");
    expect(notClean(rewrite(h, [], [file])).edited).toEqual([{ file, found: "unknown" }]);
  });

  it("records a file as unverifiable when the key cannot be read, and leaves the key file", () => {
    const h = harness();
    fs.writeFileSync(keyFile(h), "truncated");
    writeNotes(h, `${SECRET}\n`);
    expect(notClean(rewrite(h, [SECRET])).edited).toEqual([
      { file: { kind: "unverifiable", path: notesPath, reason: "no-key" }, found: "unknown" },
    ]);
    expect(fs.readFileSync(keyFile(h), "utf8")).toBe("truncated");
  });

  it("records a file as unverifiable when the deleted text is too short to check", () => {
    const h = harness();
    writeNotes(h, "PIN: 4471 is on this line\n");
    expect(notClean(rewrite(h, ["4471"])).edited).toEqual([
      { file: { kind: "unverifiable", path: notesPath, reason: "no-lines" }, found: "unknown" },
    ]);
  });

  it("never counts clean a short text the file holds whose escaped form is long enough", () => {
    const h = harness();
    writeNotes(h, "# My notes\nPIN*123\n");
    const pin: EditedViewFile = { kind: "unverifiable", path: notesPath, reason: "no-lines" };
    expect(notClean(rewrite(h, ["PIN*123"])).edited).toEqual([{ file: pin, found: "unknown" }]);
    expect(notClean(rewrite(h, [], [pin])).edited).toEqual([{ file: pin, found: "unknown" }]);
  });

  it("keeps a listed link whose target is gone until the link itself is removed", () => {
    const h = harness();
    refresh(h);
    const link = path.join(h.viewRoot, "mine");
    // "junction" lets Windows make the link without admin rights; elsewhere it is ignored.
    fs.symlinkSync(path.join(base, `gone-${String(counter)}`), link, "junction");
    const listed: EditedViewFile = {
      kind: "unverifiable",
      path: `${DEFAULT_MEMORY_CONFIG.view.path}/mine`,
      reason: "unreadable",
    };
    expect(notClean(rewrite(h, [], [listed])).edited).toEqual([{ file: listed, found: "unknown" }]);
    fs.rmSync(link);
    expect(rewrite(h, [], [listed]).kind).toBe("ok");
  });

  it("records a page the user edited whose scrub write failed, so a later run is not finished", () => {
    const h = harness();
    const id = insertCard(h.database, h.ids, { text: SECRET });
    insertCard(h.database, h.ids, { text: "keep this card" });
    refresh(h);
    // A line of the user's own: only a run that knows the text scrubs it.
    fs.appendFileSync(path.join(h.viewRoot, "topics/global.md"), `- note: ${SECRET} again\n`);
    refresh(h);
    purgeCard(h.database, id);
    const pagePath = `${DEFAULT_MEMORY_CONFIG.view.path}/topics/global.md`;
    const failingFs = failingWrites(h, pagePath);
    const confirm = notClean(
      rewriteViewForDelete({ ...h.deps, dataFs: failingFs }, [SECRET], [], viewKeySource(h.dataFs)),
    );
    expect(readPage(h, "topics/global.md")).toContain(SECRET);
    expect(confirm.writeFailed).toBe(true);
    expect(confirm.edited.map((check) => [check.file.path, check.file.kind, check.found])).toEqual([
      [pagePath, "lines", "text"],
    ]);
    // The permission is fixed; a doctor run no longer knows the text.
    const files = confirm.edited.map((check) => check.file);
    const later = notClean(rewrite(h, [], files));
    expect(later.writeFailed).toBe(false);
    expect(later.edited).toEqual(files.flatMap(stillHolds));
  });

  it("keeps a recorded page it cannot check while its write still fails", () => {
    const h = harness();
    const shortText = "abc1234";
    const id = insertCard(h.database, h.ids, { text: shortText });
    insertCard(h.database, h.ids, { text: "keep this card" });
    refresh(h);
    purgeCard(h.database, id);
    const pagePath = `${DEFAULT_MEMORY_CONFIG.view.path}/topics/global.md`;
    const failing = { ...h.deps, dataFs: failingWrites(h, pagePath) };
    const keys = viewKeySource(h.dataFs);
    const { edited } = notClean(rewriteViewForDelete(failing, [shortText], [], keys));
    const recordedPage = edited.map((check) => check.file).filter((file) => file.page === true);
    expect(recordedPage.map((file) => [file.path, file.kind])).toEqual([
      [pagePath, "unverifiable"],
    ]);
    // The page on disk still has the hash Lomet recorded, but it was not
    // rewritten, so it still holds the text.
    expect(readPage(h, "topics/global.md")).toContain(shortText);
    const again = notClean(rewriteViewForDelete(failing, [], recordedPage, keys));
    expect(again.edited.map((check) => check.file.path)).toEqual([pagePath]);
    // Written at last, it is clean.
    expect(rewrite(h, [], recordedPage)).toEqual(ok(undefined));
  });

  it("records a page Lomet owns whose write failed as a page, and a later rewrite clears it", () => {
    const h = harness();
    const id = insertCard(h.database, h.ids, { text: SECRET });
    insertCard(h.database, h.ids, { text: "keep this card" });
    refresh(h);
    purgeCard(h.database, id);
    const pagePath = `${DEFAULT_MEMORY_CONFIG.view.path}/topics/global.md`;
    const failingFs = failingWrites(h, pagePath);
    const confirm = rewriteViewForDelete(
      { ...h.deps, dataFs: failingFs },
      [SECRET],
      [],
      viewKeySource(h.dataFs),
    );
    expect(readPage(h, "topics/global.md")).toContain(SECRET);
    const { writeFailed, edited } = notClean(confirm);
    expect(writeFailed).toBe(true);
    // Recorded, since view.path may move before the next rewrite.
    expect(edited.map((check) => [check.file.path, check.file.page, check.found])).toEqual([
      [pagePath, true, "text"],
    ]);
    expect(
      rewrite(
        h,
        [],
        edited.map((check) => check.file),
      ),
    ).toEqual(ok(undefined));
    expect(readPage(h, "topics/global.md")).not.toContain(SECRET);
  });

  it("keeps a legacy record Lomet cannot check while its file is there", () => {
    const h = harness();
    writeNotes(h, "# My notes\nnothing secret now\n");
    const legacy: EditedViewFile = { kind: "unverifiable", path: notesPath, reason: "legacy" };
    expect(notClean(rewrite(h, [], [legacy])).edited).toEqual([{ file: legacy, found: "unknown" }]);
    fs.rmSync(path.join(h.viewRoot, "mine", "notes.md"));
    expect(rewrite(h, [], [legacy])).toEqual(ok(undefined));
  });

  it("joins an earlier record and a new one for the same file", () => {
    const h = harness();
    const earlier = recorded(h);
    const other = "the safe code is 9001";
    writeNotes(h, `${SECRET}\n${other}\n`);
    const [check, ...more] = notClean(rewrite(h, [other], [earlier])).edited;
    expect(more).toEqual([]);
    expect(check?.found).toBe("text");
    expect(check?.file.kind === "lines" && check.file.lineHmacs.length).toBe(2);
  });

  describe("a line the user's editor changed in ways that draw nothing", () => {
    it.each([
      ["a zero width space", "my secret\u{200B} note here\n", "my secret note"],
      ["a tag character", "my secret\u{E0041} note here\n", "my secret note"],
      ["an NBSP", "my secret\u{00A0}note here\n", "my secret note"],
      ["U+FE0F in the file only", "I \u{2764}\u{FE0F} my secret\n", "I \u{2764} my secret"],
      ["U+FE0F in the text only", "I \u{2764} my secret\n", "I \u{2764}\u{FE0F} my secret"],
    ])("records %s as lines, and a later check still lists the file", (_label, text, deleted) => {
      const h = harness();
      const file = recorded(h, text, deleted);
      expect(file.kind).toBe("lines");
      expect(notClean(rewrite(h, [], [file])).edited).toEqual(stillHolds(file));
    });

    it("still lists the file after the user saves the same line in NFD", () => {
      const h = harness();
      const file = recorded(h, "le caf\u{00E9} secret est ici\n", "caf\u{00E9} secret");
      writeNotes(h, "le cafe\u{0301} secret est ici\n");
      expect(notClean(rewrite(h, [], [file])).edited).toEqual(stillHolds(file));
    });
  });

  it("still lists a file that held the text on one line and wrapped, after the one-line copy goes", () => {
    const h = harness();
    const file = recorded(h, `# My notes\n${SECRET}\nlater: my vault code\nis 4471\n`);
    writeNotes(h, "# My notes\nlater: my vault code\nis 4471\n");
    expect(notClean(rewrite(h, [], [file])).edited).toEqual(stillHolds(file));
  });

  it("still lists a recorded file after the user's editor hard-wraps the line", () => {
    const h = harness();
    const text = "a long card about the secret server password rotation";
    const file = recorded(h, `- ${text}\n`, text);
    writeNotes(h, "- a long card about the secret\n  server password rotation\n");
    expect(notClean(rewrite(h, [], [file])).edited).toEqual(stillHolds(file));
  });

  it.each([
    ["edits another word of its line", "Notes about secret code 77 today\n"],
    ["rewraps its line", "notes about secret\ncode 77 today\n"],
  ])("still lists a file with a short text after the user %s", (_label, changed) => {
    const h = harness();
    const file = recorded(h, "notes about secret code 77 today\n", "secret code 77");
    writeNotes(h, changed);
    expect(notClean(rewrite(h, [], [file])).edited).toEqual(stillHolds(file));
    writeNotes(h, "notes about today\n");
    expect(rewrite(h, [], [file])).toEqual(ok(undefined));
  });

  describe("a found text kept for a file that has not changed", () => {
    const deleted = "secret code 77";
    const holding = "notes about secret code 77 today\n";

    /** The entry after a later run found the text, with its "text" cache value. */
    function seen(h: Harness): EditedViewFile {
      const file = recorded(h, holding, deleted);
      const [check, ...more] = notClean(rewrite(h, [], [file])).edited;
      if (check === undefined || more.length > 0) throw new Error("expected one file");
      expect(check.found).toBe("text");
      expect(check.file.textSeen).toMatch(/^[0-9a-f]{64}$/u);
      return check.file;
    }

    it("gives the same entry again while the file is as it was", () => {
      const h = harness();
      const file = seen(h);
      expect(notClean(rewrite(h, [], [file])).edited).toEqual([{ file, found: "text" }]);
    });

    it("checks the file again once the text is removed", () => {
      const h = harness();
      const file = seen(h);
      writeNotes(h, "notes about today\n");
      expect(rewrite(h, [], [file])).toEqual(ok(undefined));
    });

    it("checks the file again when an editor saves it as a new file, with the old size and time", () => {
      const h = harness();
      const file = seen(h);
      const notes = path.join(h.viewRoot, "mine", "notes.md");
      const before = fs.statSync(notes);
      const replaced = "notes about xxxxxx xxxx xx today\n";
      expect(replaced.length).toBe(holding.length);
      fs.writeFileSync(`${notes}.tmp`, replaced);
      fs.utimesSync(`${notes}.tmp`, before.atime, before.mtime);
      fs.renameSync(`${notes}.tmp`, notes);
      expect(fs.statSync(notes).size).toBe(before.size);
      expect(rewrite(h, [], [file])).toEqual(ok(undefined));
    });

    it("cannot tell, keeps the file and drops the value once the file is too large to read", () => {
      const h = harness();
      const file = seen(h);
      writeNotes(h, `${holding}${"x".repeat(1024 * 1024)}\n`);
      expect(notClean(rewrite(h, [], [file])).edited).toEqual([
        { file: withoutTextSeen(file), found: "unknown" },
      ]);
      expect(withoutTextSeen(file).textSeen).toBeUndefined();
    });
  });

  it("finds a deleted text in a blockquote the user wrapped", () => {
    const h = harness();
    writeNotes(h, "> a long card about the secret\n> server password rotation\n");
    const error = notClean(rewrite(h, ["a long card about the secret server password rotation"]));
    expect(error.writeFailed).toBe(false);
    expect(error.edited.map((check) => check.file.path)).toEqual([notesPath]);
  });

  it("finds a deleted text that starts with > in a nested blockquote the user wrapped", () => {
    const h = harness();
    writeNotes(h, "> > quoted: the secret\n> > server password\n");
    const error = notClean(rewrite(h, ["> quoted: the secret server password"]));
    expect(error.writeFailed).toBe(false);
    expect(error.edited.map((check) => check.file.path)).toEqual([notesPath]);
  });

  it("finds a deleted text with its own > that an editor wrapped just before the >", () => {
    const h = harness();
    writeNotes(h, "notes: build a\n> b for the secret server\n");
    const error = notClean(rewrite(h, ["build a > b for the secret server"]));
    expect(error.edited.map((check) => check.file.path)).toEqual([notesPath]);
  });

  it.each([
    ["inside a word", "ข้อมูลลับของวินคือรหัส\nผ่านเซิร์ฟเวอร์\n", "ข้อมูลลับของวินคือรหัสผ่านเซิร์ฟเวอร์"],
    ["at a word gap", "ข้อมูลลับของวิน\nคือรหัสผ่าน\n", "ข้อมูลลับของวินคือรหัสผ่าน"],
  ])("finds Thai text the editor wrapped %s with no space", (_label, text, deleted) => {
    const h = harness();
    writeNotes(h, text);
    const error = notClean(rewrite(h, [deleted]));
    expect(error.writeFailed).toBe(false);
    expect(error.edited.map((check) => check.file.path)).toEqual([notesPath]);
  });

  it("is off, not clean, when the view is turned off", () => {
    const h = harness({ ...DEFAULT_MEMORY_CONFIG.view, enabled: false });
    const outcome = rewrite(h, ["gone"]);
    expect(outcome.kind === "error" && outcome.error).toEqual(new ViewOff(false));
  });
});

describe("viewFolderHoldsFiles", () => {
  it("finds nothing when the view folder does not exist", () => {
    expect(viewFolderHoldsFiles(harness().deps)).toBe(false);
  });

  it("finds nothing in an empty view folder", () => {
    const h = harness();
    fs.mkdirSync(h.viewRoot, { recursive: true });
    expect(viewFolderHoldsFiles(h.deps)).toBe(false);
  });

  it("finds pages a refresh wrote", () => {
    const h = harness();
    insertCard(h.database, h.ids, { text: "we use pnpm" });
    refresh(h);
    expect(viewFolderHoldsFiles(h.deps)).toBe(true);
  });

  it("finds a file the user put in mine/", () => {
    const h = harness();
    fs.mkdirSync(path.join(h.viewRoot, "mine"), { recursive: true });
    fs.writeFileSync(path.join(h.viewRoot, "mine", "notes.md"), "we use pnpm\n");
    expect(viewFolderHoldsFiles(h.deps)).toBe(true);
  });

  it("counts a file where the view folder should be as holding files", () => {
    const h = harness();
    fs.mkdirSync(path.dirname(h.viewRoot), { recursive: true });
    fs.writeFileSync(h.viewRoot, "we use pnpm\n");
    expect(viewFolderHoldsFiles(h.deps)).toBe(true);
  });
});
