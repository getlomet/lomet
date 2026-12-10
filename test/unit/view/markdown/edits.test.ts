// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { listVisibleFacts, ME_ONLY } from "../../../../src/memory/visible.js";
import { reviewPage, type ReviewContext } from "../../../../src/view/markdown/edits.js";
import { renderView, type RenderedView } from "../../../../src/view/markdown/render.js";
import { insertCard, openMemoryDatabase, seededIds } from "../../memory/seed-cards.js";

function rendered(): RenderedView {
  const database = openMemoryDatabase();
  const ids = seededIds();
  insertCard(database, ids, { text: "repo uses pnpm", scope: "web" });
  insertCard(database, ids, { text: "likes tabs", kind: "preference", scope: "web" });
  insertCard(database, ids, { text: "never push to main", kind: "rule", pinned: true });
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

function page(view: RenderedView, path: string): string {
  return view.pages.find((candidate) => candidate.path === path)?.text ?? "";
}

function context(view: RenderedView, overrides: Partial<ReviewContext> = {}): ReviewContext {
  return {
    layout: view.layout,
    isKnownText: () => false,
    isExistingCard: () => false,
    scrubTexts: new Set(),
    detectEdits: true,
    ...overrides,
  };
}

describe("reviewPage", () => {
  it("proposes a change when the user rewrites a card line", () => {
    const view = rendered();
    const edited = page(view, "topics/web.md").replace("repo uses pnpm", "repo uses bun");
    const review = reviewPage("topics/web.md", edited, context(view));
    expect(review.proposals).toHaveLength(1);
    const [proposal] = review.proposals;
    expect(proposal?.kind).toBe("change");
    expect(proposal?.text).toBe("repo uses bun");
    if (proposal?.kind === "change") expect(proposal.target.text).toBe("repo uses pnpm");
    expect(review.scrubbedText).toBe(edited);
  });

  it("proposes a new card for an added line, with the kind of its section", () => {
    const view = rendered();
    const edited = page(view, "topics/web.md").replace(
      /(- likes tabs \^f-[0-9a-z]{12})/,
      "$1\n- prefers dark mode\n- \n",
    );
    const review = reviewPage("topics/web.md", edited, context(view));
    expect(review.proposals).toEqual([
      {
        kind: "add",
        page: "topics/web.md",
        factKind: "preference",
        scope: "web",
        text: "prefers dark mode",
      },
    ]);
  });

  it("proposes added lines in rules.md as rules in the global scope", () => {
    const view = rendered();
    const edited = `${page(view, "rules.md")}- always run lint\n- always run lint\n`;
    const review = reviewPage("rules.md", edited, context(view));
    expect(review.proposals).toEqual([
      { kind: "add", page: "rules.md", factKind: "rule", scope: "global", text: "always run lint" },
    ]);
  });

  it("treats a line holding an earlier text of its card as stale, not an edit", () => {
    const view = rendered();
    const edited = page(view, "topics/web.md").replace("repo uses pnpm", "repo uses yarn");
    const review = reviewPage(
      "topics/web.md",
      edited,
      context(view, { isKnownText: (_, text) => text === "repo uses yarn" }),
    );
    expect(review.proposals).toEqual([]);
  });

  it("ignores a line copied from a shown card without its block id", () => {
    const view = rendered();
    const edited = `${page(view, "topics/web.md")}- repo uses pnpm\n`;
    expect(reviewPage("topics/web.md", edited, context(view)).proposals).toEqual([]);
  });

  it("proposes nothing from a page Lomet has no record of writing", () => {
    const view = rendered();
    const edited = `${page(view, "topics/web.md")}- something new\n`;
    const review = reviewPage("topics/web.md", edited, context(view, { detectEdits: false }));
    expect(review.proposals).toEqual([]);
  });

  it("proposes nothing from pages that hold no cards", () => {
    const view = rendered();
    const edited = `${page(view, "index.md")}- my own note\n`;
    expect(reviewPage("index.md", edited, context(view)).proposals).toEqual([]);
  });

  it("removes lines of cards that are no longer shown and never proposes them", () => {
    const view = rendered();
    const edited = `${page(view, "topics/web.md")}- paused card text ^f-zzzzzzzzzzzz\n`;
    const review = reviewPage("topics/web.md", edited, context(view));
    expect(review.proposals).toEqual([]);
    expect(review.scrubbedText).toBe(page(view, "topics/web.md"));
  });

  it("keeps text the user wrote on a hidden card's line as a new proposal", () => {
    const view = rendered();
    const edited = `${page(view, "topics/web.md")}- user rewrote this ^f-zzzzzzzzzzzz\n- stale text ^f-yyyyyyyyyyyy\n`;
    const review = reviewPage(
      "topics/web.md",
      edited,
      context(view, {
        isExistingCard: () => true,
        isKnownText: (_, text) => text === "stale text",
      }),
    );
    expect(review.proposals).toEqual([
      {
        kind: "add",
        page: "topics/web.md",
        factKind: "preference",
        scope: "web",
        text: "user rewrote this",
      },
    ]);
    expect(review.scrubbedText).toBe(page(view, "topics/web.md"));
  });

  it("removes and never proposes lines that hold a deleted text", () => {
    const view = rendered();
    const base = page(view, "topics/web.md");
    const edited = `${base}- the deleted secret\n`;
    const review = reviewPage(
      "topics/web.md",
      edited.replace("repo uses pnpm", "the deleted secret"),
      context(view, { scrubTexts: new Set(["the deleted secret"]) }),
    );
    expect(review.proposals).toEqual([]);
    expect(review.scrubbedText).not.toContain("the deleted secret");
  });

  it("counts shown cards whose line the user removed", () => {
    const view = rendered();
    const edited = page(view, "topics/web.md")
      .split("\n")
      .filter((line) => !line.includes("likes tabs"))
      .join("\n");
    expect(reviewPage("topics/web.md", edited, context(view)).missingCards).toBe(1);
  });
});
