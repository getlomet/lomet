// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet morning`: the morning card. It lists the
// changes Lomet and AI clients made in the last 24 hours, each with its undo
// id. When nothing changed it prints nothing: the card is quiet.

import { ok, type Result } from "../core/result.js";
import { morningCard } from "../memory/morning.js";
import { morningCardLines } from "../messages.js";
import { readStore, withSweptStore, type StoreRequest } from "./ask.js";
import type { ToolError } from "./tool-error.js";
import type { UserPlace } from "./user-layer.js";
import { userViewOf, type PageLines } from "./view.js";

/** Items shown without --all; the rest are counted. */
export const MORNING_SHOWN_ITEMS = 20;

export interface MorningRequest extends StoreRequest {
  /** `--all`: list every item, not only the first MORNING_SHOWN_ITEMS. */
  readonly all: boolean;
  /** Where the command runs: it shows Me and this place's project (section 10). */
  readonly place: UserPlace;
}

/** The lines to print on stdout (empty when nothing changed), and a warning for stderr. */
export function runMorning(request: MorningRequest): Result<PageLines, ToolError> {
  return withSweptStore(request, (context) => {
    const card = readStore(context, () => {
      const view = userViewOf(context, request.place);
      return { view, card: morningCard(context.database, context.nowMs(), view.reach) };
    });
    if (card.kind === "error") return card;
    const { items } = card.value.card;
    return ok({
      lines: morningCardLines(card.value.card, request.all ? items.length : MORNING_SHOWN_ITEMS),
      warning: card.value.view.warning,
    });
  });
}
