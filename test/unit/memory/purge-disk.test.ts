// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Permanent delete is complete on disk (docs/memory-design.md sections 8.4
// and 8.5). These run the real path, from
// remember to a confirmed delete, on a file database, and read brain.db,
// -wal and -shm as bytes.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { ok } from "../../../src/core/result.js";
import { answerAskItem, applyAskAnswer, readAskItem } from "../../../src/memory/ask-back.js";
import { edit } from "../../../src/memory/lifecycle.js";
import { queueMarkdownEdits } from "../../../src/memory/markdown-view-store.js";
import { ME_ONLY, readAiVisibleFact } from "../../../src/memory/visible.js";
import {
  confirmDelete,
  finishPendingPurge,
  issueDeleteCode,
  nextQuestion,
  planDelete,
  readPendingPurge,
} from "../../../src/memory/purge.js";
import { recall } from "../../../src/memory/recall.js";
import { correct, remember } from "../../../src/memory/remember.js";
import { searchWords } from "../../../src/search/segment.js";
import { openDatabase, type Database } from "../../../src/store/db.js";
import { icuSegmenter } from "../search/test-segmenter.js";
import { sqlite } from "../store/sqlite.js";
import {
  openTestStore,
  recordPrompt,
  stated,
  typed,
  value,
  type TestStore,
} from "./write-context.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-purge-disk-")));
const stores: TestStore[] = [];
const readers: Database[] = [];
let counter = 0;

afterEach(() => {
  for (const reader of readers.splice(0)) reader.close();
  for (const store of stores.splice(0)) store.close();
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const SECRET = "Zebra-Quokka-7Hx9-PineappleVault-Q4";
// Lower-cased word tokens as the words index keeps them.
const SECRET_WORDS = ["zebra", "quokka", "7hx9", "pineapplevault"];
// Trigrams across a "-": only the trigram index could hold these.
const SECRET_TRIGRAMS = ["x9-", "9-p"];
const KEPT = "the build uses pnpm workspaces";

function fileStore(): { store: TestStore; file: string } {
  counter++;
  const file = path.join(base, `brain-${String(counter)}.db`);
  const store = openTestStore({ kind: "file", path: file });
  stores.push(store);
  return { store, file };
}

function reader(file: string): Database {
  const opened = openDatabase(sqlite, { kind: "file", path: file });
  if (opened.kind !== "ok") throw new Error(`openDatabase failed: ${JSON.stringify(opened)}`);
  readers.push(opened.value);
  return opened.value;
}

/** Names of the three SQLite files that hold `needle`, as typed, lower-cased or upper-cased. */
function filesHolding(file: string, needle: string): readonly string[] {
  const forms = [...new Set([needle, needle.toLowerCase(), needle.toUpperCase()])];
  return ["", "-wal", "-shm"]
    .map((suffix) => `${file}${suffix}`)
    .filter((osPath) => {
      const bytes = fs.existsSync(osPath) ? fs.readFileSync(osPath) : Buffer.alloc(0);
      return forms.some((form) => bytes.includes(Buffer.from(form, "utf8")));
    })
    .map((osPath) => path.basename(osPath));
}

function leftovers(file: string): Readonly<Record<string, readonly string[]>> {
  const found: Record<string, readonly string[]> = {};
  for (const needle of [SECRET, ...SECRET_WORDS, ...SECRET_TRIGRAMS]) {
    const holding = filesHolding(file, needle);
    if (holding.length > 0) found[needle] = holding;
  }
  return found;
}

/**
 * The secret in card text, episode content and quote, an earlier version,
 * op payloads, a recent prompt, a superseded predecessor and a card that
 * shares the root's episode. Returns the root card.
 */
function seedSecretEverywhere(store: TestStore): string {
  value(remember(store.context, typed(KEPT)));
  recordPrompt(store, `please remember the vault phrase is ${SECRET} for later`);
  const originalId = value(
    remember(
      store.context,
      stated(`The vault phrase is ${SECRET}`, `the vault phrase is ${SECRET}`),
    ),
  ).factId;
  value(
    edit(store.context, { factId: originalId, text: `The vault phrase is ${SECRET} (rotated)` }),
  );
  const rootId = value(
    correct(store.context, {
      factId: originalId,
      text: `The vault phrase is now ${SECRET} again`,
      origin: "user_typed",
      actor: "user",
      quote: null,
      sourceRef: null,
      layer: ME_ONLY,
    }),
  ).factId;
  const at = store.isoNow();
  store.write(
    `INSERT INTO facts (id, kind, text, status, origin, trust, confidence, first_seen_at,
       episode_id, created_at, updated_at)
     VALUES (?, 'fact', ?, 'current', 'user_typed', 0.95, 0.95, ?, ?, ?, ?)`,
    [store.context.newId(), `Also: ${SECRET}`, at, store.fact(rootId).episodeId, at, at],
  );
  return rootId;
}

/** Answers yes to every optional place, one question at a time. */
function everyPlace(store: TestStore, rootId: string): Map<string, boolean> {
  const answers = new Map<string, boolean>();
  for (;;) {
    const planned = planDelete(store.database, rootId, answers);
    const question = planned === undefined ? undefined : nextQuestion(planned);
    if (question === undefined) return answers;
    answers.set(question.ref, true);
  }
}

describe("permanent delete on disk", () => {
  it("leaves the secret in none of brain.db, -wal and -shm after a confirmed delete", () => {
    const { store, file } = fileStore();
    const rootId = seedSecretEverywhere(store);
    // Move it all into brain.db, as earlier checkpoints would have.
    expect(store.database.checkpointTruncate().kind).toBe("ok");
    expect(filesHolding(file, SECRET)).toContain(path.basename(file));

    const answers = everyPlace(store, rootId);
    expect([...answers.keys()].map((ref) => ref.split(":")[0])).toEqual([
      "episode",
      "card",
      "prompts",
    ]);
    const issued = value(issueDeleteCode(store.deleteContext, rootId, answers));
    const deleted = value(confirmDelete(store.context, rootId, issued.code, () => ok(undefined)));

    expect(deleted.finish.kind).toBe("finished");
    expect(deleted.cardIds).toHaveLength(3);
    expect(leftovers(file)).toEqual({});
    // The card that was not deleted is still found.
    expect(
      store.database.all("SELECT text FROM facts_fts_trigram WHERE facts_fts_trigram MATCH 'pnpm'"),
    ).toEqual([{ text: KEPT }]);
  });

  it("leaves the secret only in the places the user chose to keep", () => {
    const { store, file } = fileStore();
    const rootId = seedSecretEverywhere(store);
    const answers = everyPlace(store, rootId);
    answers.set("prompts", false);
    const issued = value(issueDeleteCode(store.deleteContext, rootId, answers));
    value(confirmDelete(store.context, rootId, issued.code, () => ok(undefined)));
    // The byte check sees what is kept, so its empty result above means something.
    expect(filesHolding(file, SECRET)).toEqual([path.basename(file)]);
    expect(store.database.all("SELECT text FROM recent_prompts")).toEqual([
      { text: `please remember the vault phrase is ${SECRET} for later` },
    ]);
  });

  it("says the delete is not finished while another connection reads, and doctor finishes it", () => {
    const { store, file } = fileStore();
    const rootId = seedSecretEverywhere(store);
    store.database.exec("PRAGMA busy_timeout = 0");
    const otherSession = reader(file);
    otherSession.exec("BEGIN");
    expect(otherSession.get("SELECT count(*) AS n FROM facts")).toEqual({ n: 4 });

    const answers = everyPlace(store, rootId);
    const issued = value(issueDeleteCode(store.deleteContext, rootId, answers));
    const deleted = value(confirmDelete(store.context, rootId, issued.code, () => ok(undefined)));

    expect(deleted.finish).toMatchObject({
      kind: "not-finished",
      checkpointLeft: true,
      viewLeft: false,
      failures: [{ step: "checkpoint", cause: { kind: "checkpoint-busy" } }],
    });
    expect(readPendingPurge(store.database)).toMatchObject({ checkpoint: true, view: false });
    // Gone from Lomet, but not yet from the WAL: success must not be reported.
    expect(store.count("SELECT count(*) AS n FROM facts WHERE id = ?", [rootId])).toBe(0);
    expect(filesHolding(file, SECRET)).toContain(`${path.basename(file)}-wal`);

    otherSession.exec("COMMIT");
    expect(finishPendingPurge(store.database, () => ok(undefined), store.context.nowMs())).toEqual({
      kind: "finished",
      tombstoneOpIds: deleted.tombstoneOpIds,
    });
    expect(readPendingPurge(store.database)).toBeUndefined();
    expect(leftovers(file)).toEqual({});
  });

  it("leaves no text of a pending markdown change on disk, and a yes to it changes nothing", () => {
    const { store, file } = fileStore();
    value(remember(store.context, typed(KEPT)));
    const rootId = value(remember(store.context, typed(`The vault phrase is ${SECRET}`))).factId;
    const target = readAiVisibleFact(store.database, ME_ONLY, rootId);
    if (target === undefined) throw new Error("root not visible");
    store.advance(1000);
    // The user rewrote the card in the markdown view; the change waits in the box.
    // "Okapi-Marigold" is only in the change, so the byte check sees the change's own text.
    const changeText = `The vault phrase is ${SECRET} until Okapi-Marigold`;
    value(
      store.database.writeTransaction(() =>
        queueMarkdownEdits(
          store.database,
          [{ kind: "change", page: "topics/global.md", target, text: changeText }],
          { now: () => store.isoNow(), newId: store.context.newId, segmenter: icuSegmenter },
        ),
      ),
    );
    const changeId = store.database.get("SELECT id FROM facts WHERE text = ?", [changeText])?.id;
    if (typeof changeId !== "string") throw new Error("change not queued");
    const readBeforeDelete = value(readAskItem(store.context, changeId));
    expect(store.database.checkpointTruncate().kind).toBe("ok");
    const changeOnly = ["Okapi-Marigold", "okapi", "marigold"];
    expect(changeOnly.map((needle) => filesHolding(file, needle))).toEqual(
      changeOnly.map(() => [path.basename(file)]),
    );

    const issued = value(issueDeleteCode(store.deleteContext, rootId, new Map()));
    const deleted = value(confirmDelete(store.context, rootId, issued.code, () => ok(undefined)));

    expect(deleted.finish.kind).toBe("finished");
    expect(deleted.cardIds).toEqual([rootId, changeId]);
    expect(leftovers(file)).toEqual({});
    expect(changeOnly.flatMap((needle) => filesHolding(file, needle))).toEqual([]);
    expect(answerAskItem(store.context, changeId, "yes")).toEqual({
      kind: "error",
      error: { kind: "not-in-box" },
    });
    expect(applyAskAnswer(store.context, readBeforeDelete, "yes")).toEqual({
      kind: "error",
      error: { kind: "not-in-box" },
    });
    expect(store.database.all("SELECT text FROM facts")).toEqual([{ text: KEPT }]);
    expect(store.database.checkpointTruncate().kind).toBe("ok");
    expect(leftovers(file)).toEqual({});
  });

  it("leaves no Thai word or trigram of a recalled card on disk after a delete", () => {
    const { store, file } = fileStore();
    // "The vault code is seven purple mangoes."
    const thaiSecret = "รหัสห้องนิรภัยคือมะม่วงสีม่วงเจ็ดลูก";
    const rootId = value(remember(store.context, typed(thaiSecret))).factId;
    const recalled = value(
      recall(store.context, {
        query: "รหัสห้องนิรภัย",
        client: "claude-code",
        channel: "mcp",
        layer: ME_ONLY,
      }),
    );
    expect(recalled.facts.map((entry) => entry.fact.id)).toEqual([rootId]);
    expect(store.count("SELECT count(*) AS n FROM fact_uses")).toBe(1);
    expect(store.database.checkpointTruncate().kind).toBe("ok");

    // The words the segmented index holds, and trigrams only the recall index holds.
    const words = searchWords(thaiSecret, icuSegmenter)
      .map((word) => word.text)
      .filter((word) => Array.from(word).length >= 3);
    const trigrams = ["ภัยคื", "ยคือ", "ลูก"];
    const needles = [thaiSecret, ...words, ...trigrams];
    expect(needles.filter((needle) => filesHolding(file, needle).length > 0)).toEqual(needles);

    const answers = everyPlace(store, rootId);
    const issued = value(issueDeleteCode(store.deleteContext, rootId, answers));
    const deleted = value(confirmDelete(store.context, rootId, issued.code, () => ok(undefined)));
    expect(deleted.finish.kind).toBe("finished");
    expect(needles.filter((needle) => filesHolding(file, needle).length > 0)).toEqual([]);
    expect(store.count("SELECT count(*) AS n FROM fact_uses")).toBe(0);
  });
});
