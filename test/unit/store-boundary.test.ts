// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The AI-facing import boundary (docs/memory-design.md A9 and section 4):
// src/mcp, src/hooks and src/view never import src/store, so the only cards
// they can get are AiVisibleFact values from src/memory/visible.ts.

import { describe, expect, it } from "vitest";
import { restrictedImportMessages, restrictedSyntaxMessages } from "./restricted-syntax.js";

const STORE =
  "src/mcp, src/hooks and src/view never import src/store; take AiVisibleFact from src/memory/visible.ts.";
const DISK =
  "Only src/fs/safe-fs.ts, src/fs/data-fs.ts, src/fs/host-config.ts and src/cli/main.ts may touch the disk.";

const AI_FACING = [
  "src/mcp/server.ts",
  "src/hooks/session-start.ts",
  "src/view/markdown/render.ts",
];

describe("the store import boundary", () => {
  it.each(AI_FACING)("bans importing the store in %s", async (filePath) => {
    const code = [
      'import { openDatabase } from "../store/db.js";',
      'import type { Database } from "../../store/db.js";',
      'export { MIGRATIONS } from "../store/migrations.js";',
      'import { readFact } from "../memory/fact-row.js";',
      'import { countPending } from "../../memory/markdown-view-store.js";',
      'import { searchWordsIndex } from "../search/fts.js";',
    ].join("\n");
    // ESLint puts its own words before the configured message.
    const messages = await restrictedImportMessages(filePath, code);
    expect(messages.map((message) => message.endsWith(STORE))).toEqual(Array(6).fill(true));
  });

  it.each(AI_FACING)("bans import() of the store in %s", async (filePath) => {
    const code = [
      'void import("../store/db.js");',
      'void import("../memory/fact-row.js");',
      'void import("../search/fts.js");',
    ].join("\n");
    expect(await restrictedSyntaxMessages(filePath, code)).toEqual([STORE, STORE, STORE]);
  });

  it("allows the visible choke point and modules whose names only contain store", async () => {
    const code = [
      'import type { AiVisibleFact } from "../memory/visible.js";',
      'import { restore } from "./restore.js";',
      'import { storefront } from "./storefront/index.js";',
    ].join("\n");
    expect(await restrictedImportMessages("src/mcp/server.ts", code)).toEqual([]);
    const dynamic = ['void import("./restore.js");', 'void import("./storefront/index.js");'];
    expect(await restrictedSyntaxMessages("src/mcp/server.ts", dynamic.join("\n"))).toEqual([]);
  });

  it("keeps the other src bans in AI-facing code", async () => {
    expect(
      await restrictedImportMessages("src/view/x.ts", 'import * as fs from "node:fs";'),
    ).toEqual([`'node:fs' import is restricted from being used. ${DISK}`]);
  });

  it("leaves the store open to memory code", async () => {
    expect(
      await restrictedImportMessages(
        "src/memory/recall.ts",
        'import type { Database } from "../store/db.js";',
      ),
    ).toEqual([]);
  });
});
