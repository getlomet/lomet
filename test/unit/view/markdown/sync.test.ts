// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { listVisibleFacts, ME_ONLY } from "../../../../src/memory/visible.js";
import { renderView, type RenderedView } from "../../../../src/view/markdown/render.js";
import {
  applySync,
  isGeneratedPagePath,
  planSync,
  sha256Hex,
  type PageRead,
  type SyncInput,
  type ViewFiles,
} from "../../../../src/view/markdown/sync.js";
import { insertCard, openMemoryDatabase, seededIds } from "../../memory/seed-cards.js";

class MemoryFiles implements ViewFiles {
  readonly disk = new Map<string, string>();
  readonly writes: string[] = [];
  readonly unreadable = new Set<string>();
  readonly failing = new Set<string>();

  listTopicPages(): readonly string[] {
    return [...this.disk.keys()].filter((path) => path.startsWith("topics/"));
  }

  read(pagePath: string): PageRead {
    if (this.unreadable.has(pagePath)) return { kind: "unreadable", reason: "EACCES" };
    const text = this.disk.get(pagePath);
    return text === undefined ? { kind: "missing" } : { kind: "ok", text };
  }

  write(pagePath: string, text: string): { kind: "ok" } | { kind: "failed"; reason: string } {
    if (this.failing.has(pagePath)) return { kind: "failed", reason: "io-failed" };
    this.writes.push(pagePath);
    this.disk.set(pagePath, text);
    return { kind: "ok" };
  }
}

function view(texts: readonly string[]): RenderedView {
  const database = openMemoryDatabase();
  const ids = seededIds();
  for (const text of texts) insertCard(database, ids, { text });
  const cards = listVisibleFacts(database, ME_ONLY);
  database.close();
  return renderView({
    cards,
    excludeKinds: [],
    pendingCount: 0,
    log: [],
    hiddenLogCount: 0,
    dataDir: "/data",
  });
}

function sync(
  rendered: RenderedView,
  files: MemoryFiles,
  recorded: Map<string, string>,
  overrides: Partial<SyncInput> = {},
): ReturnType<typeof applySync> & { proposals: number } {
  const plan = planSync({
    rendered,
    recorded,
    files,
    isKnownText: () => false,
    isExistingCard: () => false,
    scrubTexts: new Set(),
    ...overrides,
  });
  const report = applySync(plan, files);
  for (const record of report.records) recorded.set(record.path, record.sha256);
  return { ...report, proposals: plan.proposals.length };
}

describe("markdown view sync", () => {
  it("writes every page on the first run and records each hash", () => {
    const files = new MemoryFiles();
    const recorded = new Map<string, string>();
    const report = sync(view(["a"]), files, recorded);
    expect(report.written).toEqual([
      "README.md",
      "index.md",
      "rules.md",
      "log.md",
      "topics/global.md",
    ]);
    expect(recorded.get("index.md")).toBe(sha256Hex(files.disk.get("index.md") ?? ""));
  });

  it("skips unchanged pages", () => {
    const files = new MemoryFiles();
    const recorded = new Map<string, string>();
    sync(view(["a"]), files, recorded);
    files.writes.length = 0;
    const report = sync(view(["a"]), files, recorded);
    expect(files.writes).toEqual([]);
    expect(report.unchanged).toHaveLength(5);
  });

  it("writes only the pages that changed", () => {
    const files = new MemoryFiles();
    const recorded = new Map<string, string>();
    sync(view(["a"]), files, recorded);
    files.writes.length = 0;
    sync(view(["a", "b"]), files, recorded);
    expect(files.writes).toEqual(["index.md", "topics/global.md"]);
  });

  it("adopts a page that already holds what it would write", () => {
    const files = new MemoryFiles();
    const rendered = view(["a"]);
    for (const page of rendered.pages) files.disk.set(page.path, page.text);
    const recorded = new Map<string, string>();
    const report = sync(rendered, files, recorded);
    expect(files.writes).toEqual([]);
    expect(report.records).toHaveLength(5);
  });

  it("never writes over a page the user changed and proposes the change", () => {
    const files = new MemoryFiles();
    const recorded = new Map<string, string>();
    sync(view(["a"]), files, recorded);
    const edited = `${files.disk.get("topics/global.md") ?? ""}- my addition\n`;
    files.disk.set("topics/global.md", edited);
    files.writes.length = 0;
    const report = sync(view(["a", "b"]), files, recorded);
    expect(files.disk.get("topics/global.md")).toBe(edited);
    expect(report.held).toEqual([{ path: "topics/global.md", reason: "edited", missingCards: 1 }]);
    expect(report.proposals).toBe(1);
  });

  it("holds a file it has no record of and proposes nothing from it", () => {
    const files = new MemoryFiles();
    files.disk.set("index.md", "my own index\n");
    const report = sync(view(["a"]), files, new Map());
    expect(files.disk.get("index.md")).toBe("my own index\n");
    expect(report.held).toEqual([{ path: "index.md", reason: "unowned", missingCards: 0 }]);
    expect(report.proposals).toBe(0);
  });

  it("empties a topic page whose cards are all gone", () => {
    const files = new MemoryFiles();
    const recorded = new Map<string, string>();
    sync(view(["a"]), files, recorded);
    sync(view([]), files, recorded);
    const topic = files.disk.get("topics/global.md") ?? "";
    expect(topic).toContain("No cards in this topic now.");
    expect(topic).not.toContain("- a ^f-");
  });

  it("removes hidden text from a topic page whose hash was never recorded", () => {
    const files = new MemoryFiles();
    sync(view(["hide me"]), files, new Map());
    sync(view([]), files, new Map());
    expect(files.disk.get("topics/global.md")).not.toContain("hide me");
  });

  it("removes a hidden card's line from a page the user changed, keeping the hold", () => {
    const files = new MemoryFiles();
    const recorded = new Map<string, string>();
    sync(view(["keep me", "hide me"]), files, recorded);
    const edited = `${files.disk.get("topics/global.md") ?? ""}- mine\n`;
    files.disk.set("topics/global.md", edited);
    const report = sync(view(["keep me"]), files, recorded);
    const after = files.disk.get("topics/global.md") ?? "";
    expect(after).not.toContain("hide me");
    expect(after).toContain("- mine");
    expect(report.held.map((held) => held.path)).toContain("topics/global.md");
    expect(recorded.get("topics/global.md")).not.toBe(sha256Hex(after));
  });

  it("reports unreadable pages and failed writes without recording them", () => {
    const files = new MemoryFiles();
    files.unreadable.add("index.md");
    files.failing.add("log.md");
    const recorded = new Map<string, string>();
    const report = sync(view(["a"]), files, recorded);
    expect(report.failures).toEqual([
      { path: "index.md", reason: "EACCES" },
      { path: "log.md", reason: "io-failed" },
    ]);
    expect(recorded.has("index.md")).toBe(false);
    expect(recorded.has("log.md")).toBe(false);
  });

  it("never writes into mine", () => {
    const files = new MemoryFiles();
    const recorded = new Map([
      ["mine/notes.md", "0".repeat(64)],
      ["topics/mine/notes.md", "0".repeat(64)],
      ["topics/.md", "0".repeat(64)],
    ]);
    files.disk.set("mine/notes.md", "my notes\n");
    sync(view(["a"]), files, recorded);
    expect(files.writes.some((path) => path.includes("mine/"))).toBe(false);
    expect(files.disk.get("mine/notes.md")).toBe("my notes\n");
    expect(isGeneratedPagePath("mine/notes.md")).toBe(false);
    expect(isGeneratedPagePath("topics/mine.md")).toBe(true);
  });
});
