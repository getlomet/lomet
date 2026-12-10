// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Keeps the files of the markdown view in step with the rendered pages.
// The hash of each page Lomet writes is recorded.
// On the next sync:
//
// - the disk matches the new page: nothing is written;
// - the disk matches the recorded hash: Lomet wrote it and nobody changed it,
//   so the new page replaces it;
// - otherwise the user changed it (or Lomet never wrote it): it is never
//   written over. Its changed lines become proposals (edits.ts) and only
//   lines that must not stay are removed.
//
// Planning reads; applying writes. The caller queues the proposals in
// between, so an edit is stored before any line of its page is touched.

import { createHash } from "node:crypto";
import { reviewPage, type EditProposal } from "./edits.js";
import { emptyTopicPage, isTopicPage, type RenderedView, type ViewPage } from "./render.js";

export type PageRead =
  | { readonly kind: "ok"; readonly text: string }
  | { readonly kind: "missing" }
  /** Too large, not a file, outside the view root, or an I/O error. */
  | { readonly kind: "unreadable"; readonly reason: string };

export type PageWrite =
  { readonly kind: "ok" } | { readonly kind: "failed"; readonly reason: string };

/** The view root on disk, as page paths relative to it. */
export interface ViewFiles {
  read(pagePath: string): PageRead;
  write(pagePath: string, text: string): PageWrite;
  /** Paths of the files now in topics/, recorded or not. */
  listTopicPages(): readonly string[];
}

export interface SyncInput {
  readonly rendered: RenderedView;
  /** Hash Lomet recorded for each page it wrote, by page path. */
  readonly recorded: ReadonlyMap<string, string>;
  readonly files: ViewFiles;
  readonly isKnownText: (blockId: string, text: string) => boolean;
  readonly isExistingCard: (blockId: string) => boolean;
  /** Display-form texts of cards deleted for good. */
  readonly scrubTexts: ReadonlySet<string>;
}

export type HeldReason = "edited" | "unowned";

export interface HeldPage {
  readonly path: string;
  /** "edited": the user changed a page Lomet wrote; "unowned": Lomet has no record of it. */
  readonly reason: HeldReason;
  readonly missingCards: number;
}

type PagePlan =
  | { readonly kind: "unchanged"; readonly path: string }
  | { readonly kind: "adopt"; readonly path: string; readonly sha256: string }
  | {
      readonly kind: "write";
      readonly path: string;
      readonly text: string;
      readonly sha256: string;
    }
  | {
      readonly kind: "held";
      readonly page: HeldPage;
      /** The page without the lines that must not stay, when that differs. */
      readonly scrubbed: string | undefined;
    }
  | { readonly kind: "unreadable"; readonly path: string; readonly reason: string };

export interface SyncPlan {
  readonly pages: readonly PagePlan[];
  readonly proposals: readonly EditProposal[];
}

export interface SyncReport {
  readonly written: readonly string[];
  readonly unchanged: readonly string[];
  readonly held: readonly HeldPage[];
  /** Hashes to record for pages that now hold exactly what Lomet wrote. */
  readonly records: readonly { readonly path: string; readonly sha256: string }[];
  readonly failures: readonly { readonly path: string; readonly reason: string }[];
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// Only these paths are ever written. mine/ and anything else in the view root
// belong to the user.
const GENERATED_ROOT_PAGES = new Set(["README.md", "index.md", "rules.md", "log.md"]);

export function isGeneratedPagePath(pagePath: string): boolean {
  if (GENERATED_ROOT_PAGES.has(pagePath)) return true;
  if (!isTopicPage(pagePath)) return false;
  const name = pagePath.slice(pagePath.indexOf("/") + 1);
  return !name.includes("/") && name !== ".md";
}

export function planSync(input: SyncInput): SyncPlan {
  const desired = new Map<string, ViewPage>();
  for (const page of input.rendered.pages) desired.set(page.path, page);
  // A topic page whose cards are all gone is emptied, so hidden text leaves.
  // Pages found on disk count too: a write whose hash was never recorded (a
  // busy database, a crash) must not leave hidden text behind for good.
  for (const topicPath of [...input.recorded.keys(), ...input.files.listTopicPages()]) {
    if (!desired.has(topicPath) && isTopicPage(topicPath)) {
      desired.set(topicPath, emptyTopicPage(topicPath));
    }
  }
  const pages: PagePlan[] = [];
  const proposals: EditProposal[] = [];
  for (const page of desired.values()) {
    if (!isGeneratedPagePath(page.path)) continue;
    const planned = planPage(page, input);
    pages.push(planned.plan);
    proposals.push(...planned.proposals);
  }
  return { pages, proposals };
}

function planPage(
  page: ViewPage,
  input: SyncInput,
): { readonly plan: PagePlan; readonly proposals: readonly EditProposal[] } {
  const path = page.path;
  const desiredHash = sha256Hex(page.text);
  const recordedHash = input.recorded.get(path);
  const disk = input.files.read(path);
  if (disk.kind === "missing") {
    return { plan: { kind: "write", path, text: page.text, sha256: desiredHash }, proposals: [] };
  }
  if (disk.kind === "unreadable") {
    return { plan: { kind: "unreadable", path, reason: disk.reason }, proposals: [] };
  }
  const diskHash = sha256Hex(disk.text);
  if (diskHash === desiredHash) {
    const plan: PagePlan =
      recordedHash === diskHash
        ? { kind: "unchanged", path }
        : { kind: "adopt", path, sha256: diskHash };
    return { plan, proposals: [] };
  }
  if (recordedHash === diskHash) {
    return { plan: { kind: "write", path, text: page.text, sha256: desiredHash }, proposals: [] };
  }
  const review = reviewPage(path, disk.text, {
    layout: input.rendered.layout,
    isKnownText: input.isKnownText,
    isExistingCard: input.isExistingCard,
    scrubTexts: input.scrubTexts,
    detectEdits: recordedHash !== undefined,
  });
  const held: HeldPage = {
    path,
    reason: recordedHash === undefined ? "unowned" : "edited",
    missingCards: review.missingCards,
  };
  const scrubbed = review.scrubbedText === disk.text ? undefined : review.scrubbedText;
  return { plan: { kind: "held", page: held, scrubbed }, proposals: review.proposals };
}

export function applySync(plan: SyncPlan, files: ViewFiles): SyncReport {
  const written: string[] = [];
  const unchanged: string[] = [];
  const held: HeldPage[] = [];
  const records: { path: string; sha256: string }[] = [];
  const failures: { path: string; reason: string }[] = [];
  const write = (path: string, text: string): boolean => {
    const outcome = files.write(path, text);
    if (outcome.kind === "failed") {
      failures.push({ path, reason: outcome.reason });
      return false;
    }
    written.push(path);
    return true;
  };
  for (const page of plan.pages) {
    switch (page.kind) {
      case "unchanged":
        unchanged.push(page.path);
        break;
      case "adopt":
        unchanged.push(page.path);
        records.push({ path: page.path, sha256: page.sha256 });
        break;
      case "write":
        if (write(page.path, page.text)) records.push({ path: page.path, sha256: page.sha256 });
        break;
      case "held":
        held.push(page.page);
        // The hash is not recorded, so the page stays the user's.
        if (page.scrubbed !== undefined) write(page.page.path, page.scrubbed);
        break;
      case "unreadable":
        failures.push({ path: page.path, reason: page.reason });
        break;
    }
  }
  return { written, unchanged, held, records, failures };
}
