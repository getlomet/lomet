// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Refreshes the markdown view after a successful write (docs/memory-design.md
// A2, A14). The write paths call this after their
// transaction commits; a permanent delete passes the deleted texts so that no
// page keeps them, and reads `remaining` to decide whether it may report
// success.
//
// Order: read the store, plan from the disk, queue user edits in one
// transaction, write pages (atomic, through data-fs), then record hashes in a
// second transaction. A crash after a write and before its hash is recorded
// is harmless: the next sync finds the page equal to what it would write and
// records it then.

import * as path from "node:path";
import type { IsoTime } from "./types.js";
import { err, ok, type Result } from "../core/result.js";
import type { UlidFactory } from "../core/ulid.js";
import type { ViewConfig } from "../config/memory-config.js";
import type { DataFs } from "../fs/data-fs.js";
import { createRepoFs, DEFAULT_MAX_BYTES, type RepoFs } from "../fs/safe-fs.js";
import type { Database, TransactionError } from "../store/db.js";
import { displayText } from "../view/markdown/line.js";
import { renderView, TOPICS_DIR, type ViewLogEntry } from "../view/markdown/render.js";
import {
  applySync,
  isGeneratedPagePath,
  planSync,
  sha256Hex,
  type HeldPage,
  type PageRead,
  type PageWrite,
  type ViewFiles,
} from "../view/markdown/sync.js";
import {
  countPending,
  exportHashes,
  isExistingCard,
  isKnownCardText,
  largestViewPageBytes,
  storeChangeCounter,
  queueMarkdownEdits,
  recentOps,
  recordExportHashes,
  recordViewPageBytes,
  recordViewRoot,
  viewRoots,
} from "./markdown-view-store.js";
import type { SearchSegmenter } from "../search/segment.js";
import {
  checkFileStamped,
  mergeChecks,
  recordHeldFile,
  withoutTextSeen,
  type EditedFileCheck,
  type EditedViewFile,
} from "./edited-files.js";
import { ViewNotClean, ViewOff } from "./purge.js";
import type { ViewKey, ViewKeySource } from "./view-key.js";
import { textMatcher } from "./view-match.js";
import { listVisibleFacts, ME_ONLY } from "./visible.js";

/** How deep and how wide the search of mine/ for deleted text goes. */
const MINE_MAX_DEPTH = 8;
const MINE_MAX_FILES = 2000;

export interface MarkdownViewDeps {
  readonly database: Database;
  readonly dataFs: DataFs;
  readonly config: ViewConfig;
  /** The injected clock, as an ISO 8601 UTC time. */
  readonly now: () => IsoTime;
  readonly newId: UlidFactory;
  /** Splits a queued edit's text for the search indexes. */
  readonly segmenter: SearchSegmenter;
}

export interface RefreshOptions {
  /**
   * Texts of cards just deleted for good (current and earlier versions).
   * Lines holding them are removed even from pages the user edited.
   */
  readonly deletedTexts?: readonly string[];
}

export interface ViewRefreshReport {
  /** Page paths relative to the view root. */
  readonly written: readonly string[];
  readonly unchanged: readonly string[];
  /** Pages the user changed; Lomet does not write over them. */
  readonly held: readonly HeldPage[];
  /** User edits stored as pending items in this run. */
  readonly queued: number;
  readonly failures: readonly { readonly path: string; readonly reason: string }[];
  /**
   * Files under the view root (mine/ included) that still hold a deleted
   * text after the refresh, for example because another current card has
   * the same text. A delete is not finished while this is non-empty.
   */
  readonly remaining: readonly TextInView[];
  /** Store transactions that failed (queueing edits or recording hashes). */
  readonly storeErrors: readonly TransactionError[];
}

export type RefreshOutcome =
  { readonly kind: "disabled" } | { readonly kind: "done"; readonly report: ViewRefreshReport };

/** Renders at most this many times when other processes keep changing the store. */
const REFRESH_ATTEMPTS = 3;

export function refreshMarkdownView(
  deps: MarkdownViewDeps,
  options: RefreshOptions = {},
): RefreshOutcome {
  if (!deps.config.enabled) return { kind: "disabled" };
  const deletedTexts = options.deletedTexts ?? [];
  // A render can go stale while it is written: another process (an MCP
  // server, a CLI delete) may commit and rewrite the view meanwhile, and a
  // stale page written after that would put removed text back. So before
  // each page write, and after the last, the store's change counter is
  // compared with the one read before the render. When another process
  // committed, no further page is written and the view is rendered again.
  // The order of two processes' atomic renames is not fixed, so a stale
  // page of this run can land after the other process's rewrite; the check
  // after the last write is what catches that, and the next render writes
  // over it. The last attempt writes without the check, so processes that keep
  // writing (two MCP servers at once) cannot keep the view from being
  // written at all; only a change that commits during that last attempt
  // can still be followed by one of its stale pages.
  // A later attempt does again what an earlier one failed to store: queued
  // edits, the root, and the largest page size (noted from every page it
  // renders, not only those it writes). So only the returned attempt's
  // store errors count, but for page hashes: a page an earlier attempt
  // wrote without its hash reads as one the user edited, unless the
  // returned attempt wrote or recorded it. Edits queued by any attempt are
  // kept, so they all count.
  let queued = 0;
  const unrecorded: UnrecordedPages[] = [];
  for (let attempt = 1; ; attempt++) {
    const last = attempt === REFRESH_ATTEMPTS;
    const once = refreshOnce(deps, deletedTexts, !last);
    queued += once.report.queued;
    if (!once.stale || last) {
      const remaining =
        deletedTexts.length > 0 ? findTextInView(deps, deletedTexts, once.searchCap) : [];
      const lostHashes = unrecorded
        .filter((pages) => pages.paths.some((pagePath) => !once.settled.has(pagePath)))
        .map((pages) => pages.error);
      const storeErrors = [...lostHashes, ...once.report.storeErrors];
      return { kind: "done", report: { ...once.report, queued, remaining, storeErrors } };
    }
    if (once.unrecorded !== undefined) unrecorded.push(once.unrecorded);
  }
}

/** Pages written whose hashes a failed transaction did not record. */
interface UnrecordedPages {
  readonly paths: readonly string[];
  readonly error: TransactionError;
}

/**
 * One render and write of the view. With `checkStale`, no page is written
 * once another process committed after the render, and `stale` says so.
 * `searchCap` is the read cap that lets every page it wrote be read back.
 * `settled` are the pages whose hash on disk is recorded, or would be if
 * the transaction in `unrecorded` had not failed.
 */
function refreshOnce(
  deps: MarkdownViewDeps,
  deletedTexts: readonly string[],
  checkStale: boolean,
): {
  readonly report: Omit<ViewRefreshReport, "remaining">;
  readonly stale: boolean;
  readonly searchCap: number;
  readonly settled: ReadonlySet<string>;
  readonly unrecorded: UnrecordedPages | undefined;
} {
  const { database } = deps;
  const renderedAt = storeChangeCounter(database);
  const stale = (): boolean => checkStale && storeChangeCounter(database) !== renderedAt;
  const readCap = viewReadCap(database);

  // The view holds Me cards only (section 9). An AI that can read files can
  // read these pages from any folder, so a project's cards, a secret
  // project's above all, are never written here; nor are their counts.
  const cards = listVisibleFacts(database, ME_ONLY);
  const cardsById = new Map(cards.map((card) => [card.id, card]));
  const log: ViewLogEntry[] = [];
  let hiddenLogCount = 0;
  for (const op of recentOps(database)) {
    // A file confirmed after a delete is not a change to a card, and its
    // path stays out of the view. Nor is a change to a project.
    if (op.type === "attest" || op.type === "project_create" || op.type === "project_update") {
      continue;
    }
    const card = op.factId === null ? undefined : cardsById.get(op.factId);
    if (card === undefined) hiddenLogCount++;
    else log.push({ at: op.at, actor: op.actor, type: op.type, card, codeTyped: op.codeTyped });
  }
  const rendered = renderView({
    cards,
    excludeKinds: deps.config.excludeKinds,
    pendingCount: countPending(database),
    log,
    hiddenLogCount,
    dataDir: deps.dataFs.dataDir,
  });

  const files = viewFiles(deps, readCap, stale);
  const plan = planSync({
    rendered,
    recorded: exportHashes(database),
    files,
    isKnownText: (blockId, text) => isKnownCardText(database, blockId, text),
    isExistingCard: (blockId) => isExistingCard(database, blockId),
    scrubTexts: new Set(deletedTexts.map(displayText).filter((text) => text !== "")),
  });

  const storeErrors: TransactionError[] = [];
  let queued = 0;
  if (plan.proposals.length > 0) {
    const stored = database.writeTransaction(() =>
      queueMarkdownEdits(database, plan.proposals, {
        now: deps.now,
        newId: deps.newId,
        segmenter: deps.segmenter,
      }),
    );
    if (stored.kind === "ok") queued = stored.value;
    else storeErrors.push(stored.error);
  }
  // Noted before any page is written: the root, so a later move of
  // view.path cannot leave pages where a delete does not look; and the size
  // of the largest page, so the next run's read cap lets it be read back.
  // Every page counts, not only those written now: a page an earlier run
  // wrote when its size could not be noted is noted now.
  const newRoot = !viewRoots(database).includes(deps.config.path);
  const largestPage = [...rendered.pages, ...plan.pages].reduce(
    (largest, page) =>
      "text" in page ? Math.max(largest, Buffer.byteLength(page.text, "utf8")) : largest,
    0,
  );
  if (newRoot || largestPage > largestViewPageBytes(database)) {
    const noted = database.writeTransaction(() => {
      if (newRoot) recordViewRoot(database, deps.config.path, deps.now());
      recordViewPageBytes(database, largestPage);
    });
    if (noted.kind === "error") storeErrors.push(noted.error);
  }
  // Pages are written even when queueing failed: no page the user edited is
  // written over, and the writes remove hidden text.
  const synced = applySync(plan, files);
  let unrecorded: UnrecordedPages | undefined;
  if (synced.records.length > 0) {
    const writtenAt = deps.now();
    const recorded = database.writeTransaction(() => {
      recordExportHashes(database, synced.records, writtenAt);
    });
    if (recorded.kind === "error") {
      storeErrors.push(recorded.error);
      unrecorded = { paths: synced.records.map((record) => record.path), error: recorded.error };
    }
  }

  return {
    stale: stale(),
    searchCap: Math.max(readCap, largestPage),
    settled: new Set([...synced.unchanged, ...synced.records.map((record) => record.path)]),
    unrecorded,
    report: {
      written: synced.written,
      unchanged: synced.unchanged,
      held: synced.held,
      queued,
      failures: synced.failures,
      storeErrors,
    },
  };
}

/**
 * A place under the view root that may hold deleted text. `path` is POSIX
 * and relative to the view root. "holds": the file holds some of the texts
 * (`heldTexts`, as given), and `fileText` is its text, kept in memory only
 * so the delete can fingerprint its lines (edited-files.ts). "unreadable": a
 * file or folder Lomet could not read, so it cannot be shown to be clean.
 */
export type TextInView =
  | {
      readonly kind: "holds";
      readonly path: string;
      readonly fileText: string;
      readonly heldTexts: readonly string[];
    }
  | { readonly kind: "unreadable"; readonly path: string };

type HeldPlace = Extract<TextInView, { kind: "holds" }>;

/**
 * Every file under the view root, mine/ included, that holds one of `texts`
 * as written, as the view escapes it, once cleaned, or once squashed (white
 * space runs, blockquote markers at line starts, line breaks inside Thai,
 * NFC, U+FE0E and U+FE0F; view-match.ts). The delete confirm screen
 * lists these places. Files that cannot be read, and links, are listed too,
 * since they cannot be shown to be clean.
 */
export function findTextInView(
  deps: Pick<MarkdownViewDeps, "dataFs" | "config">,
  texts: readonly string[],
  maxBytes: number = DEFAULT_MAX_BYTES,
): readonly TextInView[] {
  const searched = texts.flatMap((text) => {
    const matcher = textMatcher(text);
    return matcher === undefined ? [] : [{ text, matcher }];
  });
  if (searched.length === 0) return [];
  const reader = viewReader(deps);
  if (reader === undefined) return [];
  const holding: TextInView[] = [];
  const unreadable = (placePath: string): void => {
    holding.push({ kind: "unreadable", path: placePath });
  };
  const visit = (dir: string, depth: number, budget: { files: number }): void => {
    const listed = reader.listDir(dir);
    if (listed.kind !== "ok") {
      if (listed.kind !== "missing") unreadable(dir);
      return;
    }
    for (const entry of listed.entries) {
      const entryPath = dir === "." ? entry.name : `${dir}/${entry.name}`;
      if (entry.kind === "directory") {
        if (depth < MINE_MAX_DEPTH) visit(entryPath, depth + 1, budget);
        else unreadable(entryPath);
        continue;
      }
      // A link (or Windows junction) is not followed, so what it points at
      // cannot be shown to be clean.
      if (entry.kind === "symlink") {
        unreadable(entryPath);
        continue;
      }
      if (entry.kind !== "file") continue;
      if (budget.files <= 0) {
        unreadable(entryPath);
        continue;
      }
      budget.files--;
      const read = reader.readText(entryPath, maxBytes);
      if (read.kind !== "ok") {
        unreadable(entryPath);
        continue;
      }
      // view-match.ts: the raw file, the cleaned file, then the squash
      // tier. The record (edited-files.ts) keeps HMACs, never the text and
      // never a SHA-256 of the file.
      const heldTexts = searched
        .filter((entry) => entry.matcher.holds(read.text))
        .map((entry) => entry.text);
      if (heldTexts.length > 0) {
        holding.push({ kind: "holds", path: entryPath, fileText: read.text, heldTexts });
      }
    }
  };
  visit(".", 0, { files: MINE_MAX_FILES });
  return holding;
}

/**
 * The view step of a delete (memory-design section 8.4): rewrites the view,
 * scrubbing `deletedTexts`, then says what is still not clean. A page Lomet
 * could not write, a place it could not read or a store error is a write
 * failure. A file that still holds a deleted text is a file the user edited
 * (mine/, or a page Lomet does not write over), which Lomet leaves as it is,
 * or a page Lomet wrote that this run did not rewrite (marked `page`); it
 * is recorded by the HMACs of its lines (edited-files.ts), made with the
 * key from `keys`, which is created only when there is none yet.
 * `earlier` are such files an earlier run recorded; Lomet no longer knows
 * their text, so each is checked against its recorded HMACs, with the key
 * as it is now (never a new one).
 */
export function rewriteViewForDelete(
  deps: MarkdownViewDeps,
  deletedTexts: readonly string[],
  earlier: readonly EditedViewFile[],
  keys: ViewKeySource,
): Result<void, ViewOff | ViewNotClean> {
  const outcome = refreshMarkdownView(deps, { deletedTexts });
  const readCap = viewReadCap(deps.database);
  // Each place with its path relative to the data folder, and whether it is
  // a page Lomet wrote as it is (edited-files.ts, `page`).
  const held = new Map<string, { place: HeldPlace; page: boolean }>();
  // A place the search could not read may hold the text, and a later run
  // no longer knows the text to look for: recorded as one Lomet cannot check.
  const unsearched = new Map<string, EditedFileCheck>();
  const sort = (
    root: string,
    places: readonly TextInView[],
    isOwnPage: (place: HeldPlace) => boolean,
  ): void => {
    for (const place of places) {
      const dataPath = path.posix.join(root, place.path);
      if (place.kind === "unreadable") {
        unsearched.set(dataPath, {
          file: { kind: "unverifiable", path: dataPath, reason: "unreadable" },
          found: "unknown",
        });
      } else {
        held.set(dataPath, { place, page: isOwnPage(place) });
      }
    }
  };
  // Pages written under an earlier view.path are no longer rewritten, so
  // they are searched like the user's own files: one that still holds a
  // deleted text keeps the delete unfinished until the text is gone. This
  // runs while the view is off too, since a later run (doctor's) no longer
  // knows the text to look for.
  for (const root of viewRoots(deps.database)) {
    if (root === deps.config.path || deletedTexts.length === 0) continue;
    sort(
      root,
      findTextInView({ ...deps, config: { ...deps.config, path: root } }, deletedTexts, readCap),
      () => false,
    );
  }
  const existing = keys.read();
  const checkKey = existing.kind === "ok" ? existing.key : undefined;
  const recorded = (): readonly EditedFileCheck[] => {
    const recordKey = held.size > 0 && existing.kind === "missing" ? createdKey(keys) : checkKey;
    const fresh = [...held].map(([dataPath, { place, page }]): EditedFileCheck => {
      const record = recordHeldFile(dataPath, place.fileText, place.heldTexts, recordKey);
      const file = page ? { ...record, page: true as const } : record;
      return { file, found: file.kind === "lines" ? "text" : "unknown" };
    });
    return mergeChecks(fresh, [...unsearched.values()]);
  };
  // A page in the view folder that is as Lomet wrote it: its disk hash is
  // the recorded one, or none is recorded. It is recorded like every other
  // file that holds the text, since the rewrite that would build it again
  // may not come: the view is off or its write failed, and view.path may
  // move before doctor runs. If the rewrite comes, the page is clean and
  // doctor finishes. The output names it an old markdown page, not a file
  // the user edited.
  const recordedHashes = exportHashes(deps.database);
  const isOwnPage = (place: HeldPlace): boolean => {
    if (!isGeneratedPagePath(place.path)) return false;
    const recordedHash = recordedHashes.get(place.path);
    return recordedHash === undefined || recordedHash === sha256Hex(place.fileText);
  };
  if (outcome.kind === "disabled") {
    // The off view is searched too, for the same reason.
    if (deletedTexts.length > 0) {
      sort(deps.config.path, findTextInView(deps, deletedTexts, readCap), isOwnPage);
    }
    return err(new ViewOff(viewFolderHoldsFiles(deps), recorded()));
  }
  const { failures, storeErrors, remaining } = outcome.report;
  // A page whose scrubbing write failed still holds the text: a write
  // failure, and recorded as above. A page the user edited is never built
  // again, and a later run no longer knows the text, so it is recorded too.
  sort(deps.config.path, remaining, isOwnPage);
  // A recorded page in this view folder that this rewrite left as it
  // renders it now (written, or already the same, and its hash recorded) no
  // longer holds the text, since the store does not: it is clean even when
  // its record cannot be checked (a text under 8 characters).
  const failedPaths = new Set(failures.map((failure) => failure.path));
  const reader = viewReader(deps);
  const rendered = (file: EditedViewFile): boolean => {
    const rootPrefix = `${deps.config.path}/`;
    if (file.page !== true || reader === undefined || !file.path.startsWith(rootPrefix)) {
      return false;
    }
    const pagePath = file.path.slice(rootPrefix.length);
    if (failedPaths.has(pagePath)) return false;
    const read = reader.readText(pagePath, readCap);
    return read.kind === "ok" && recordedHashes.get(pagePath) === sha256Hex(read.text);
  };
  const stillRecorded = earlier.filter((file) => !rendered(file));
  const edited = mergeChecks(recorded(), filesStillHolding(deps, stillRecorded, checkKey, readCap));
  const writeFailed = failures.length + unsearched.size + storeErrors.length > 0;
  if (!writeFailed && edited.length === 0) return ok(undefined);
  return err(new ViewNotClean(writeFailed, edited));
}

/**
 * One recorded file as the next finish step would find it, with the key as
 * it is now (never a new one): it still holds the text, Lomet cannot tell,
 * or it is clean or gone. `lomet delete --finish --confirm-checked` asks
 * before it lets the user confirm a file.
 */
export function checkRecordedFile(
  deps: Pick<MarkdownViewDeps, "dataFs">,
  file: EditedViewFile,
  keys: ViewKeySource,
): EditedFileCheck["found"] | "clean" {
  const existing = keys.read();
  const [check] = filesStillHolding(
    deps,
    [file],
    existing.kind === "ok" ? existing.key : undefined,
  );
  return check?.found ?? "clean";
}

function createdKey(keys: ViewKeySource): ViewKey | undefined {
  const created = keys.readOrCreate();
  return created.kind === "ok" ? created.key : undefined;
}

/**
 * The recorded files that may still hold deleted text: a recorded line is
 * still in the file, or Lomet cannot tell (the file cannot be read, the
 * record cannot be checked, or the key is missing or another one). A file
 * that is gone is dropped.
 */
function filesStillHolding(
  deps: Pick<MarkdownViewDeps, "dataFs">,
  files: readonly EditedViewFile[],
  key: ViewKey | undefined,
  maxBytes: number = DEFAULT_MAX_BYTES,
): readonly EditedFileCheck[] {
  if (files.length === 0) return [];
  const created = createRepoFs(deps.dataFs.dataDir);
  if (created.kind === "missing") return [];
  if (created.kind !== "ok") {
    return files.map((file) => ({ file: withoutTextSeen(file), found: "unknown" }));
  }
  const checks: EditedFileCheck[] = [];
  for (const file of files) {
    const read = created.repoFs.readTextStamped(file.path, maxBytes);
    // A link whose target is gone reads as missing while the link is still
    // there, and the target may come back (a drive not mounted): only an
    // entry that is itself gone counts as gone.
    if (read.kind === "missing" && created.repoFs.stat(file.path).kind === "missing") continue;
    if (read.kind === "missing") {
      checks.push({ file: withoutTextSeen(file), found: "unknown" });
      continue;
    }
    if (read.kind !== "ok") {
      // Too large to read, or not a file: Lomet cannot tell. No "text" cache
      // stays, since this run did not find the text.
      checks.push({ file: withoutTextSeen(file), found: "unknown" });
      continue;
    }
    // A file that still has the text keeps a "text" cache for its stamp, so
    // the next run of the same file reuses it (edited-files.ts).
    const checked = checkFileStamped(file, read.text, read.stamp, key);
    if (checked.found !== "clean") checks.push({ file: checked.file, found: checked.found });
  }
  return checks;
}

/**
 * The read cap for files in the view: the usual one, or the largest page
 * Lomet has written when that is larger. A page Lomet wrote must be read back
 * to be rewritten or searched, or it keeps hidden or deleted text for good.
 */
function viewReadCap(database: Database): number {
  return Math.max(DEFAULT_MAX_BYTES, largestViewPageBytes(database));
}

function viewRootOsPath(deps: Pick<MarkdownViewDeps, "dataFs" | "config">): string {
  return path.join(deps.dataFs.dataDir, ...deps.config.path.split("/"));
}

/**
 * Whether anything is in the view folder: pages, or the user's mine/ files,
 * that may hold card text. Pages are written before their hashes are
 * recorded in export_files, so a page can be there with no row; a delete
 * with the view off checks the folder too (memory-design section 8.4). Only
 * a missing folder or an empty one holds nothing; a folder Lomet cannot
 * read, or a file where the folder should be, may hold the text.
 */
export function viewFolderHoldsFiles(deps: Pick<MarkdownViewDeps, "dataFs" | "config">): boolean {
  const created = createRepoFs(viewRootOsPath(deps));
  if (created.kind === "missing") return false;
  if (created.kind !== "ok") return true;
  const listed = created.repoFs.listDir(".");
  return listed.kind !== "ok" || listed.entries.length > 0;
}

/** A root-confined reader of the view root, or undefined when it does not exist yet. */
function viewReader(deps: Pick<MarkdownViewDeps, "dataFs" | "config">): RepoFs | undefined {
  const created = createRepoFs(viewRootOsPath(deps));
  return created.kind === "ok" ? created.repoFs : undefined;
}

function viewFiles(
  deps: MarkdownViewDeps,
  maxBytes: number,
  /** True when another process changed the store since the render. */
  stale: () => boolean,
): ViewFiles {
  const reader = viewReader(deps);
  return {
    read: (pagePath): PageRead => {
      if (reader === undefined) return { kind: "missing" };
      const outcome = reader.readText(pagePath, maxBytes);
      switch (outcome.kind) {
        case "ok":
          return { kind: "ok", text: outcome.text };
        case "missing":
          return { kind: "missing" };
        case "unreadable":
          return { kind: "unreadable", reason: outcome.code };
        default:
          return { kind: "unreadable", reason: outcome.kind };
      }
    },
    write: (pagePath, text): PageWrite => {
      // sync.ts plans only generated pages; anything else here is a bug.
      if (!isGeneratedPagePath(pagePath)) {
        throw new Error(`the markdown view never writes ${pagePath}`);
      }
      // The page may be older than the store: refreshMarkdownView renders again.
      if (stale()) return { kind: "failed", reason: "store-changed" };
      const written = deps.dataFs.writeAtomic(`${deps.config.path}/${pagePath}`, text);
      if (written.kind === "ok") return { kind: "ok" };
      return { kind: "failed", reason: written.error.kind };
    },
    listTopicPages: () => {
      const listed = reader?.listDir(TOPICS_DIR);
      if (listed?.kind !== "ok") return [];
      return listed.entries
        .filter((entry) => entry.kind === "file")
        .map((entry) => `${TOPICS_DIR}/${entry.name}`)
        .filter(isGeneratedPagePath);
    },
  };
}
