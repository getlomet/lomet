// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Reads a page the user changed. Lomet never
// writes over the user's edit. Each changed or added card line becomes a
// proposal that the caller queues as a pending `markdown_edit` item; it
// reaches memory only when the user approves it. A proposal to change a card
// never replaces that card by itself.
//
// The one change Lomet still makes to such a page is to remove lines it
// wrote for cards that are no longer shown (paused, rejected, deleted, and so
// on), and lines that hold the text of a card deleted for good (A14). Hidden
// text must not stay in the view, and a deleted card must leave nothing. If
// the user had rewritten such a line and its card still exists, the new text
// is queued first.

import { MARKDOWN_VIEW_KIND_HEADINGS } from "../../messages.js";
import type { AiVisibleFact } from "../../memory/visible.js";
import { FACT_KINDS, type FactKind } from "../../memory/types.js";
import { displayText, parseLine } from "./line.js";
import { isTopicPage, RULES_PAGE, type ViewLayout } from "./render.js";

/** Where a card goes when an added line does not say. */
export const DEFAULT_SCOPE = "global";

export type EditProposal =
  | {
      readonly kind: "change";
      readonly page: string;
      readonly target: AiVisibleFact;
      readonly text: string;
    }
  | {
      readonly kind: "add";
      readonly page: string;
      readonly factKind: FactKind;
      readonly scope: string;
      readonly text: string;
    };

export interface ReviewContext {
  readonly layout: ViewLayout;
  /**
   * True when `text` is the current or an earlier text of the card with this
   * block id. Such a line is stale, not an edit: the card changed in memory
   * after Lomet last wrote the page.
   */
  readonly isKnownText: (blockId: string, text: string) => boolean;
  /** True when a card with this block id is still in memory, shown or not. */
  readonly isExistingCard: (blockId: string) => boolean;
  /** Display-form texts of cards deleted for good; never kept, never queued. */
  readonly scrubTexts: ReadonlySet<string>;
  /**
   * False for a file Lomet has no record of writing: its lines cannot be told
   * apart from stale ones, so nothing is queued from it.
   */
  readonly detectEdits: boolean;
}

export interface PageReview {
  readonly proposals: readonly EditProposal[];
  /** The page without the lines that must not stay. */
  readonly scrubbedText: string;
  /** Shown cards that belong on this page but whose line the user removed. */
  readonly missingCards: number;
}

export function reviewPage(pagePath: string, diskText: string, context: ReviewContext): PageReview {
  const { layout, scrubTexts } = context;
  const cardPage = pagePath === RULES_PAGE || isTopicPage(pagePath);
  const shownTexts = new Set(
    [...layout.cardsByBlockId.values()].map((placement) => displayText(placement.card.text)),
  );
  const proposals: EditProposal[] = [];
  const proposedTexts = new Set<string>();
  const seenBlockIds = new Set<string>();
  const kept: string[] = [];
  let sectionKind: FactKind = pagePath === RULES_PAGE ? "rule" : "fact";

  const propose = (proposal: EditProposal): void => {
    if (proposedTexts.has(proposal.text)) return;
    proposedTexts.add(proposal.text);
    proposals.push(proposal);
  };

  for (const line of diskText.split("\n")) {
    const parsed = parseLine(line);
    if (parsed.kind === "heading" && pagePath !== RULES_PAGE) {
      sectionKind = kindOfHeading(parsed.text);
    }
    if (parsed.kind === "card") {
      if (scrubTexts.has(parsed.text)) continue;
      const placement = layout.cardsByBlockId.get(parsed.blockId);
      if (placement === undefined) {
        // The card is hidden now. Its line goes, but text the user wrote on
        // it is kept as a new pending item. Only for a card that still
        // exists: a deleted card's line must never come back as an item.
        const userText =
          parsed.text !== "" &&
          context.isExistingCard(parsed.blockId) &&
          !context.isKnownText(parsed.blockId, parsed.text);
        if (cardPage && context.detectEdits && userText) {
          propose({
            kind: "add",
            page: pagePath,
            factKind: sectionKind,
            scope: layout.topicScopes.get(pagePath) ?? DEFAULT_SCOPE,
            text: parsed.text,
          });
        }
        continue;
      }
      seenBlockIds.add(parsed.blockId);
      const changed =
        parsed.text !== "" &&
        parsed.text !== displayText(placement.card.text) &&
        !context.isKnownText(parsed.blockId, parsed.text);
      if (cardPage && context.detectEdits && changed) {
        propose({ kind: "change", page: pagePath, target: placement.card, text: parsed.text });
      }
    } else if (parsed.kind === "item") {
      if (scrubTexts.has(parsed.text)) continue;
      const added = parsed.text !== "" && !shownTexts.has(parsed.text);
      if (cardPage && context.detectEdits && added) {
        propose({
          kind: "add",
          page: pagePath,
          factKind: sectionKind,
          scope: layout.topicScopes.get(pagePath) ?? DEFAULT_SCOPE,
          text: parsed.text,
        });
      }
    }
    kept.push(line);
  }

  let missingCards = 0;
  for (const [blockId, placement] of layout.cardsByBlockId) {
    if (placement.page === pagePath && !seenBlockIds.has(blockId)) missingCards++;
  }
  return { proposals, scrubbedText: kept.join("\n"), missingCards };
}

function kindOfHeading(heading: string): FactKind {
  return FACT_KINDS.find((kind) => MARKDOWN_VIEW_KIND_HEADINGS[kind] === heading) ?? "fact";
}
