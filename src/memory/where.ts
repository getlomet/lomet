// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Which AI client was sent which card, for `lomet where`, from `fact_uses`.
// A permanently deleted card's uses go with it
// (ON DELETE CASCADE), so it is not listed. Reads only; the caller has run
// the sweep. This list is for the user and never reaches an AI client.

import type { Database } from "../store/db.js";
import { EVERY_LAYER, reachCondition, type CardReach } from "./reach.js";
import {
  USE_CHANNELS,
  isFactKind,
  isFactStatus,
  type FactKind,
  type FactStatus,
  type IsoTime,
  type UseChannel,
} from "./types.js";

export interface CardSend {
  /** As the AI client stored it; the renderer strips control characters. */
  readonly client: string;
  readonly channel: UseChannel;
  /** How many times this card was sent to this client on this channel. */
  readonly times: number;
  readonly lastAt: IsoTime;
}

export interface CardSends {
  readonly factId: string;
  readonly kind: FactKind;
  readonly status: FactStatus;
  readonly text: string;
  /** By client name, then channel in USE_CHANNELS order. */
  readonly sends: readonly CardSend[];
  /** The newest send of this card to any client. */
  readonly lastAt: IsoTime;
}

export interface SentCards {
  /** Cards sent at least once, most recently sent first. */
  readonly cards: readonly CardSends[];
  /** Cards no AI client was ever sent. */
  readonly neverSent: number;
}

/** The sends of the cards in `reach` (section 10: Me and the current project); every layer when none is given. */
export function sentCards(database: Database, reach: CardReach = EVERY_LAYER): SentCards {
  const byCard = new Map<
    string,
    { card: Omit<CardSends, "sends" | "lastAt">; sends: CardSend[] }
  >();
  const inReach = reachCondition(reach, "f");
  const rows = database.all(
    `SELECT f.id, f.kind, f.status, f.text, u.client, u.channel,
       COUNT(*) AS times, MAX(u.used_at) AS last_at
     FROM fact_uses u JOIN facts f ON f.id = u.fact_id
     WHERE ${inReach.sql}
     GROUP BY f.id, u.client, u.channel`,
    inReach.params,
  );
  for (const row of rows) {
    const { kind, status } = row;
    const channel = USE_CHANNELS.find((candidate) => candidate === row.channel);
    if (!isFactKind(kind) || !isFactStatus(status) || channel === undefined) {
      throw new Error("facts or fact_uses row has a value outside the schema");
    }
    const factId = text(row.id);
    const entry = byCard.get(factId) ?? {
      card: { factId, kind, status, text: text(row.text) },
      sends: [],
    };
    entry.sends.push({
      client: text(row.client),
      channel,
      times: count(row.times),
      lastAt: text(row.last_at),
    });
    byCard.set(factId, entry);
  }
  // Sorted here, not in SQL: SQLite collation and the channel order are not ours.
  const cards = [...byCard.values()]
    .map(({ card, sends }): CardSends => {
      const sorted = sends.sort(
        (first, second) =>
          compareText(first.client, second.client) ||
          USE_CHANNELS.indexOf(first.channel) - USE_CHANNELS.indexOf(second.channel),
      );
      const lastAt = sorted.reduce(
        (newest, send) => (send.lastAt > newest ? send.lastAt : newest),
        "",
      );
      return { ...card, sends: sorted, lastAt };
    })
    .sort(
      (first, second) =>
        compareText(second.lastAt, first.lastAt) || compareText(first.factId, second.factId),
    );
  const neverIn = reachCondition(reach);
  const neverSent = count(
    database.get(
      `SELECT count(*) AS n FROM facts
       WHERE NOT EXISTS (SELECT 1 FROM fact_uses u WHERE u.fact_id = facts.id) AND ${neverIn.sql}`,
      neverIn.params,
    )?.n,
  );
  return { cards, neverSent };
}

function compareText(first: string, second: string): number {
  return first < second ? -1 : first > second ? 1 : 0;
}

function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("a text column is not text");
  return value;
}

function count(value: unknown): number {
  if (typeof value !== "number") throw new Error("a count is not a number");
  return value;
}
