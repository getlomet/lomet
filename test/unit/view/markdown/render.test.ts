// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { MARKDOWN_VIEW_HEADER } from "../../../../src/messages.js";
import { listVisibleFacts, ME_ONLY, type AiVisibleFact } from "../../../../src/memory/visible.js";
import {
  emptyTopicPage,
  renderView,
  type ViewInput,
  type ViewPage,
} from "../../../../src/view/markdown/render.js";
import {
  insertCard,
  openMemoryDatabase,
  seededIds,
  type CardSeed,
} from "../../memory/seed-cards.js";

function visible(seeds: readonly CardSeed[], ids = seededIds()): readonly AiVisibleFact[] {
  const database = openMemoryDatabase();
  for (const seed of seeds) insertCard(database, ids, seed);
  const cards = listVisibleFacts(database, ME_ONLY);
  database.close();
  return cards;
}

function input(cards: readonly AiVisibleFact[], overrides: Partial<ViewInput> = {}): ViewInput {
  return {
    cards,
    excludeKinds: [],
    pendingCount: 0,
    log: [],
    hiddenLogCount: 0,
    dataDir: "/home/win/.lomet",
    ...overrides,
  };
}

function pageText(pages: readonly ViewPage[], path: string): string {
  const found = pages.find((page) => page.path === path);
  if (found === undefined) throw new Error(`no page ${path}`);
  return found.text;
}

describe("renderView", () => {
  it("writes the header on every generated file", () => {
    const cards = visible([
      { text: "we use pnpm" },
      { text: "prefers short answers", kind: "preference", scope: "style" },
      { text: "never push to main", kind: "rule", pinned: true },
    ]);
    const { pages } = renderView(input(cards));
    expect(pages.map((page) => page.path)).toEqual([
      "README.md",
      "index.md",
      "rules.md",
      "log.md",
      "topics/global.md",
      "topics/style.md",
    ]);
    for (const page of pages) {
      expect(page.text.startsWith(`${MARKDOWN_VIEW_HEADER}\n\n`)).toBe(true);
    }
    expect(emptyTopicPage("topics/old.md").text.startsWith(`${MARKDOWN_VIEW_HEADER}\n`)).toBe(true);
  });

  it("block ids are unique and contain no underscore", () => {
    const seeds: CardSeed[] = [];
    for (let index = 0; index < 300; index++) {
      seeds.push({
        text: `card ${String(index)}`,
        kind: index % 4 === 0 ? "rule" : "fact",
        scope: `s${String(index % 7)}`,
      });
    }
    const { pages, layout } = renderView(input(visible(seeds)));
    const blockIds = pages.flatMap((page) => [...page.text.matchAll(/ \^(f-[0-9a-z]+)$/gm)]);
    const ids = blockIds.map((match) => match[1] ?? "");
    expect(ids).toHaveLength(300);
    expect(new Set(ids).size).toBe(300);
    expect(ids.every((id) => /^f-[0-9a-z]{12}$/.test(id))).toBe(true);
    expect(layout.cardsByBlockId.size).toBe(300);
  });

  it("gives a longer block id to a card whose last 12 characters are taken", () => {
    const cards = visible([
      { id: "01JDQ7ZK3M00000000000000AA", text: "first" },
      { id: "01JDQ7ZK3M11110000000000AA", text: "second" },
    ]);
    const { pages } = renderView(input(cards));
    const topic = pageText(pages, "topics/global.md");
    expect(topic).toContain("- first ^f-0000000000aa\n");
    expect(topic).toContain("- second ^f-11110000000000aa\n");
  });

  it("shows only a count of pending items in the index", () => {
    const { pages } = renderView(input(visible([{ text: "a" }]), { pendingCount: 3 }));
    expect(pageText(pages, "index.md")).toContain(
      "1 card is shown in these files.\n3 items wait for your approval. They are not shown here.\n",
    );
    const one = renderView(input([], { pendingCount: 1 }));
    expect(pageText(one.pages, "index.md")).toContain(
      "0 cards are shown in these files.\n1 item waits for your approval. It is not shown here.\n",
    );
    const none = renderView(input([], { pendingCount: 0 }));
    expect(pageText(none.pages, "index.md")).toContain("No items wait for your approval.\n");
    expect(pageText(none.pages, "index.md")).toContain("No topics yet.\n");
  });

  it("lists topics in the index with card counts and the last use day", () => {
    const cards = visible([
      { text: "a", scope: "web", lastUsedAt: "2026-11-20T10:00:00.000Z" },
      { text: "b", scope: "web", lastUsedAt: "2026-11-24T10:00:00.000Z" },
      { text: "c", scope: "api" },
      { text: "r", kind: "rule", pinned: true },
      { text: "s", kind: "rule" },
    ]);
    const index = pageText(renderView(input(cards)).pages, "index.md");
    expect(index).toContain(
      "- [api](topics/api.md): 1 card, not used yet\n- [web](topics/web.md): 2 cards, last used 2026-11-24\n",
    );
    expect(index).toContain("- [Rules](rules.md): 2 rules, 1 pinned\n");
  });

  it("puts pinned rules first and keeps rules out of topic pages", () => {
    const cards = visible([
      { text: "run tests first", kind: "rule" },
      { text: "never push to main", kind: "rule", pinned: true },
    ]);
    const { pages } = renderView(input(cards));
    const rules = pageText(pages, "rules.md");
    expect(rules.indexOf("never push to main")).toBeLessThan(rules.indexOf("run tests first"));
    expect(pages.some((page) => page.path.startsWith("topics/"))).toBe(false);
    const empty = pageText(renderView(input([])).pages, "rules.md");
    expect(empty).toContain("No pinned rules.");
    expect(empty).toContain("No other rules.");
  });

  it("says on the rules page that pinned rules are sent at session start, resume, clear and after compaction", () => {
    expect(pageText(renderView(input([])).pages, "rules.md")).toContain(
      "Rules you approved. Pinned rules are sent to Claude Code when a session starts, resumes or is cleared, and again after compaction.\n",
    );
  });

  it("groups a topic page by kind and marks unconfirmed cards", () => {
    const cards = visible([
      { text: "standup at 10", kind: "event" },
      { text: "likes tabs", kind: "preference", label: "unconfirmed" },
      { text: "repo uses pnpm" },
    ]);
    const topic = pageText(renderView(input(cards)).pages, "topics/global.md");
    expect(topic.indexOf("## Facts")).toBeLessThan(topic.indexOf("## Preferences"));
    expect(topic.indexOf("## Preferences")).toBeLessThan(topic.indexOf("## Events"));
    expect(topic).toContain("Cards marked unconfirmed came from an AI");
    expect(topic).toMatch(/- likes tabs \*\(unconfirmed\)\* \^f-[0-9a-z]{12}\n/);
  });

  it("leaves out excluded kinds and counts their changes as hidden", () => {
    const cards = visible([
      { text: "blood pressure note", kind: "event" },
      { text: "repo uses pnpm" },
    ]);
    const event = cards.find((card) => card.kind === "event");
    if (event === undefined) throw new Error("no event");
    const { pages } = renderView(
      input(cards, {
        excludeKinds: ["event"],
        log: [
          {
            at: "2026-11-26T03:00:00.000Z",
            actor: "user",
            type: "remember",
            card: event,
            codeTyped: false,
          },
        ],
      }),
    );
    expect(pages.map((page) => page.text).join("")).not.toContain("blood pressure");
    expect(pageText(pages, "log.md")).toContain(
      "1 more change was made to cards that are not shown here.",
    );
  });

  it("links each log entry to its card without copying the card text", () => {
    const cards = visible([{ text: "secret-ish detail" }]);
    const [card] = cards;
    if (card === undefined) throw new Error("no card");
    const { pages, layout } = renderView(
      input(cards, {
        log: [
          {
            at: "2026-11-27T03:00:00.000Z",
            actor: "user",
            type: "pin",
            card,
            codeTyped: true,
          },
          {
            at: "2026-11-26T03:00:00.000Z",
            actor: "ai:claude-code",
            type: "edit",
            card,
            codeTyped: false,
          },
          {
            at: "2026-11-25T03:00:00.000Z",
            actor: "system",
            type: "remember",
            card,
            codeTyped: false,
          },
        ],
        hiddenLogCount: 2,
      }),
    );
    const [blockId] = [...layout.cardsByBlockId.keys()];
    const log = pageText(pages, "log.md");
    expect(log).toContain(
      `- 2026-11-27 Pinned by you (code typed): [see card](topics/global.md#^${blockId ?? ""})\n` +
        `- 2026-11-26 Edited by AI tool claude-code: [see card](topics/global.md#^${blockId ?? ""})\n` +
        `- 2026-11-25 Saved by Lomet: [see card](topics/global.md#^${blockId ?? ""})\n\n` +
        "2 more changes were made to cards that are not shown here.\n",
    );
    expect(log).not.toContain("secret-ish");
    expect(pageText(renderView(input([])).pages, "log.md")).toContain("No changes yet.");
  });

  it("escapes an AI client name in the log", () => {
    const cards = visible([{ text: "a" }]);
    const [card] = cards;
    if (card === undefined) throw new Error("no card");
    const log = pageText(
      renderView(
        input(cards, {
          log: [
            {
              at: "2026-11-26T03:00:00.000Z",
              actor: "ai:[x](y)<b>",
              type: "edit",
              card,
              codeTyped: false,
            },
          ],
        }),
      ).pages,
      "log.md",
    );
    expect(log).toContain("Edited by AI tool \\[x\\](y)\\<b\\>: [see card]");
  });

  it("shows the data folder in the README", () => {
    const readme = pageText(renderView(input([])).pages, "README.md");
    expect(readme).toContain("Data folder: /home/win/.lomet\n");
    expect(readme).toContain("Put your own notes in mine/. Lomet never writes to that folder.");
  });

  it("strips control characters and ANSI escapes from card text and scopes", () => {
    const cards = visible([
      { text: "red \u001b[31malert\u001b[0m\u0007", scope: "a\u001b]0;x\u0007b" },
    ]);
    const text = renderView(input(cards))
      .pages.map((page) => page.text)
      .join("");
    expect(text).not.toContain("\u001b");
    expect(text).not.toContain("\u0007");
    expect(text).toContain("- red alert ^f-");
  });

  it("names topic files safely and never lets two scopes share one", () => {
    const cards = visible([
      { text: "a", scope: "web" },
      { text: "b", scope: "Web" },
      { text: "c", scope: "../etc" },
      { text: "d", scope: "con" },
      { text: "e", scope: "งาน" },
      { text: "f", scope: "!!!" },
    ]);
    const paths = renderView(input(cards))
      .pages.map((page) => page.path)
      .filter((path) => path.startsWith("topics/"));
    expect(paths).toHaveLength(6);
    expect(new Set(paths.map((path) => path.toLowerCase())).size).toBe(6);
    expect(paths).toContain("topics/web.md");
    expect(paths).toContain("topics/งาน.md");
    for (const path of paths) expect(path).toMatch(/^topics\/[^/\\.]+\.md$/);
    expect(paths.some((path) => /^topics\/con\.md$/.test(path))).toBe(false);
  });

  it("gives two scopes that differ only in Unicode form two files that macOS keeps apart", () => {
    const nfc = "caf\u{e9}";
    const nfd = "cafe\u{301}";
    const paths = renderView(
      input(
        visible([
          { text: "a", scope: nfc },
          { text: "b", scope: nfd },
        ]),
      ),
    )
      .pages.map((page) => page.path)
      .filter((path) => path.startsWith("topics/"));
    expect(paths).toContain(`topics/${nfc}.md`);
    expect(new Set(paths.map((path) => path.normalize("NFC"))).size).toBe(2);
  });

  it("renders the same input to the same bytes", () => {
    const cards = visible([{ text: "a" }, { text: "b", kind: "rule" }]);
    expect(renderView(input(cards))).toEqual(renderView(input([...cards].reverse())));
  });
});
