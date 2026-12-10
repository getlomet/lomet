// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The markdown view and the two layers (docs/memory-design.md section 9).
// The view holds Me cards only. An AI that can read files can
// read these pages from any folder, so no project's card is ever written to
// one, a secret project's least of all, and nothing on a page counts what
// happens inside a project.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_MEMORY_CONFIG } from "../../../src/config/memory-config.js";
import { ok } from "../../../src/core/result.js";
import { openDataFs } from "../../../src/fs/data-fs.js";
import { pause } from "../../../src/memory/lifecycle.js";
import { refreshMarkdownView, type MarkdownViewDeps } from "../../../src/memory/markdown-view.js";
import { countPending, recentOps } from "../../../src/memory/markdown-view-store.js";
import { confirmDelete, issueDeleteCode } from "../../../src/memory/purge.js";
import { createProject } from "../../../src/memory/projects.js";
import { remember } from "../../../src/memory/remember.js";
import { icuSegmenter } from "../search/test-segmenter.js";
import { HOUR_MS, inferred, openTestStore, typed, value, type TestStore } from "./write-context.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-view-layers-")));
let counter = 0;
let store: TestStore;
let deps: MarkdownViewDeps;
let viewRoot: string;
let projectA: string;
let secret: string;

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  counter++;
  const dataDir = path.join(base, `home-${String(counter)}`);
  const dataFs = openDataFs(dataDir, process.platform);
  if (dataFs.kind !== "ok") throw new Error("data dir");
  store = openTestStore();
  deps = {
    database: store.database,
    dataFs: dataFs.value,
    config: DEFAULT_MEMORY_CONFIG.view,
    now: () => store.isoNow(),
    newId: store.context.newId,
    segmenter: icuSegmenter,
  };
  viewRoot = path.join(dataDir, ...DEFAULT_MEMORY_CONFIG.view.path.split("/"));
  const project = (name: string, isSecret: boolean): string =>
    value(
      createProject(store.context, {
        name,
        secret: isSecret,
        privateWords: [],
        folder: `/work/${name}`,
      }),
    ).id;
  projectA = project("MV Client A", false);
  secret = project("Wedding B", true);
});

afterEach(() => {
  store.close();
});

function card(text: string, projectId: string | null): string {
  return value(remember(store.context, typed(text, { projectId }))).factId;
}

function refresh(): void {
  const outcome = refreshMarkdownView(deps);
  if (outcome.kind !== "done") throw new Error("view disabled");
  expect(outcome.report.failures).toEqual([]);
  expect(outcome.report.storeErrors).toEqual([]);
}

/** Every file under the view root, by path. */
function pages(): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  if (!fs.existsSync(viewRoot)) return found;
  for (const entry of fs.readdirSync(viewRoot, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const filePath = path.join(entry.parentPath, entry.name);
    found.set(path.relative(viewRoot, filePath), fs.readFileSync(filePath, "utf8"));
  }
  return found;
}

function everything(): string {
  return [...pages().entries()].map(([name, text]) => `${name}\n${text}`).join("\n");
}

describe("the markdown view with projects", () => {
  it("writes Me cards and no project's card, secret or not", () => {
    card("CANARY-ME the invoice template is the short one", null);
    const a = card("CANARY-A client A wants captions in Thai", projectA);
    const s = card("CANARY-SECRET the wedding venue is by the river", secret);

    refresh();

    const written = everything();
    expect(written).toContain("CANARY-ME");
    for (const hidden of ["CANARY-A", "CANARY-SECRET", "captions", "venue", a, s]) {
      expect(written).not.toContain(hidden);
    }
    // Nor the projects themselves: not a name, not a folder.
    for (const hidden of ["MV Client A", "Wedding B", "/work/"]) {
      expect(written).not.toContain(hidden);
    }
  });

  it("writes no project card under a topic of its own either", () => {
    value(
      remember(
        store.context,
        typed("CANARY-TOPIC the wedding playlist", { projectId: secret, scope: "music" }),
      ),
    );

    refresh();

    expect([...pages().keys()].filter((name) => name.includes("music"))).toEqual([]);
    expect(everything()).not.toContain("CANARY-TOPIC");
  });

  it("is the same, byte for byte, with and without cards in projects", () => {
    card("the invoice template is the short one", null);
    refresh();
    const meOnly = pages();

    card("client A wants captions in Thai", projectA);
    const s = card("the wedding venue is by the river", secret);
    value(remember(store.context, inferred("the wedding may move", { projectId: secret })));
    value(pause(store.context, { factId: s, actor: "user" }));
    refresh();

    expect(pages()).toEqual(meOnly);
  });

  it("is the same, byte for byte, before and after a project card is deleted for good", () => {
    card("the invoice template is the short one", null);
    const a = card("client A wants captions in Thai", projectA);
    value(pause(store.context, { factId: a, actor: "user" }));
    refresh();
    const before = pages();

    store.advance(HOUR_MS);
    const issued = value(issueDeleteCode(store.deleteContext, a, new Map()));
    value(confirmDelete(store.context, a, issued.code, () => ok(undefined)));
    refresh();

    expect(store.count("SELECT count(*) AS n FROM ops WHERE type = 'delete'")).toBe(1);
    expect(pages()).toEqual(before);
  });

  it("does not count the ops of a Me card deleted for good", () => {
    const gone = card("the old invoice template", null);
    value(pause(store.context, { factId: gone, actor: "user" }));
    store.advance(HOUR_MS);
    const issued = value(issueDeleteCode(store.deleteContext, gone, new Map()));
    value(confirmDelete(store.context, gone, issued.code, () => ok(undefined)));

    expect(recentOps(store.database).map((op) => op.factId)).not.toContain(gone);
  });

  it("counts only Me cards as waiting for approval", () => {
    value(remember(store.context, inferred("client A may want a teaser", { projectId: projectA })));
    value(remember(store.context, inferred("the wedding may move", { projectId: secret })));
    expect(countPending(store.database)).toBe(0);

    value(
      remember(store.context, inferred("I may switch to yearly invoices", { projectId: null })),
    );

    expect(countPending(store.database)).toBe(1);
    expect(store.count("SELECT count(*) AS n FROM facts WHERE status = 'pending'")).toBe(3);
  });

  it("keeps changes inside a project, and project ops, out of its log", () => {
    const me = card("the invoice template is the short one", null);
    const a = card("client A wants captions in Thai", projectA);
    value(pause(store.context, { factId: a, actor: "user" }));

    const logged = recentOps(store.database);

    // Only the Me card's remember: the two project_create ops name no card
    // and are left out of the window.
    expect(logged.map((op) => [op.type, op.factId])).toEqual([["remember", me]]);
    expect(logged.map((op) => op.factId)).not.toContain(a);

    refresh();
    expect(everything()).not.toContain("made to cards that are not shown here");
  });

  it("keeps the Me log.md the same, byte for byte, when a project is made after 200 Me ops", () => {
    for (let index = 0; index < 201; index++) {
      card(`the invoice template number ${String(index)} is the short one`, null);
      store.advance(1000);
    }
    refresh();
    const before = pages().get("log.md");

    store.advance(1000);
    value(
      createProject(store.context, {
        name: "Reel Coffee Shop",
        secret: false,
        privateWords: [],
        folder: "/work/Reel Coffee Shop",
      }),
    );
    refresh();

    expect(before).toBeDefined();
    expect(pages().get("log.md")).toBe(before);
  });
});
