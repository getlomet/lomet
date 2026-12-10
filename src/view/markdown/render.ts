// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Builds the markdown view from AI-visible cards
// only. Pending and other hidden items reach this module as a count, never
// as text. Pure: the same input gives the same pages, byte for byte.
//
// Pages: README.md, index.md (topics with counts; the details live in the
// topic pages), rules.md (rules, pinned first), log.md (recent changes to
// shown cards) and topics/<scope>.md. Rules appear only in rules.md, so each
// block id appears once in the whole view.

import { createHash } from "node:crypto";
import {
  MARKDOWN_VIEW_HEADER,
  MARKDOWN_VIEW_KIND_HEADINGS,
  MARKDOWN_VIEW_TEXT as TEXT,
} from "../../messages.js";
import { compareCodeUnits } from "../../core/repo-path.js";
import type { AiVisibleFact } from "../../memory/visible.js";
import type { ChangeActor, FactKind, IsoTime, OpType } from "../../memory/types.js";
import { BLOCK_ID_LENGTHS, blockIdFor, cardLine, displayText, escapeText } from "./line.js";

export const RULES_PAGE = "rules.md";
export const TOPICS_DIR = "topics";

const TOPIC_KINDS: readonly FactKind[] = ["fact", "preference", "event"];
const SLUG_MAX_LENGTH = 64;
// Device names Windows refuses as file names, with or without an extension.
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/;
const SLUG_ALLOWED = /[\p{L}\p{N}\p{M}]/u;

/** One change from the op log, about a card that is shown. */
export interface ViewLogEntry {
  readonly at: IsoTime;
  readonly actor: ChangeActor;
  readonly type: OpType;
  readonly card: AiVisibleFact;
  /** The user typed the confirm code for this change (ops.confirmed_by). */
  readonly codeTyped: boolean;
}

export interface ViewInput {
  readonly cards: readonly AiVisibleFact[];
  readonly excludeKinds: readonly FactKind[];
  /** How many items wait for approval; their text never reaches the view. */
  readonly pendingCount: number;
  /** Newest first. */
  readonly log: readonly ViewLogEntry[];
  /** Log entries about cards that are not shown; counted, never described. */
  readonly hiddenLogCount: number;
  /** Absolute data dir, shown in README.md (A2). */
  readonly dataDir: string;
}

export interface ViewPage {
  /** POSIX path relative to the view root. */
  readonly path: string;
  readonly text: string;
}

export interface CardPlacement {
  readonly card: AiVisibleFact;
  readonly page: string;
}

export interface ViewLayout {
  /** Every shown card by its block id. */
  readonly cardsByBlockId: ReadonlyMap<string, CardPlacement>;
  /** The scope of each topic page, by page path. */
  readonly topicScopes: ReadonlyMap<string, string>;
}

export interface RenderedView {
  readonly pages: readonly ViewPage[];
  readonly layout: ViewLayout;
}

export function renderView(input: ViewInput): RenderedView {
  const excluded = new Set(input.excludeKinds);
  const shown = [...input.cards]
    .filter((card) => !excluded.has(card.kind))
    .sort((left, right) => compareCodeUnits(left.id, right.id));
  const blockIds = assignBlockIds(shown);
  const blockIdOf = (card: AiVisibleFact): string => blockIds.get(card.id) ?? "";

  const rules = shown.filter((card) => card.kind === "rule");
  const byScope = new Map<string, AiVisibleFact[]>();
  for (const card of shown) {
    if (card.kind === "rule") continue;
    const cards = byScope.get(card.scope) ?? [];
    cards.push(card);
    byScope.set(card.scope, cards);
  }
  const topicPaths = assignTopicPaths([...byScope.keys()]);
  const topics = [...byScope.entries()]
    .map(([scope, cards]) => ({ scope, cards, path: topicPaths.get(scope) ?? "" }))
    .sort((left, right) => compareCodeUnits(left.path, right.path));

  const cardsByBlockId = new Map<string, CardPlacement>();
  const pageOf = new Map<string, string>();
  for (const card of rules) pageOf.set(card.id, RULES_PAGE);
  for (const topic of topics) for (const card of topic.cards) pageOf.set(card.id, topic.path);
  for (const card of shown) {
    cardsByBlockId.set(blockIdOf(card), { card, page: pageOf.get(card.id) ?? "" });
  }
  const linkTo = (card: AiVisibleFact): string =>
    `${pageOf.get(card.id) ?? ""}#^${blockIdOf(card)}`;

  // Changes to cards of an excluded kind are counted with the hidden ones.
  const shownLog = input.log.filter((entry) => pageOf.has(entry.card.id));
  const hiddenLogCount = input.hiddenLogCount + input.log.length - shownLog.length;

  const pages: ViewPage[] = [
    page("README.md", readmeLines(input.dataDir)),
    page(
      "index.md",
      indexLines(
        input,
        shown.length,
        topics,
        rules.length,
        rules.filter((rule) => rule.pinned),
      ),
    ),
    page(RULES_PAGE, rulesLines(rules, blockIdOf)),
    page("log.md", logLines(shownLog, hiddenLogCount, linkTo)),
    ...topics.map((topic) => page(topic.path, topicLines(topic.scope, topic.cards, blockIdOf))),
  ];
  const topicScopes = new Map(topics.map((topic) => [topic.path, topic.scope]));
  return { pages, layout: { cardsByBlockId, topicScopes } };
}

/** The page written in place of a topic page whose cards are all gone. */
export function emptyTopicPage(pagePath: string): ViewPage {
  const name = pagePath.slice(`${TOPICS_DIR}/`.length).replace(/\.md$/, "");
  return page(pagePath, [TEXT.topicTitle(escapeText(name)), "", TEXT.emptyTopic]);
}

export function isTopicPage(pagePath: string): boolean {
  return pagePath.startsWith(`${TOPICS_DIR}/`) && pagePath.endsWith(".md");
}

function page(path: string, lines: readonly string[]): ViewPage {
  return { path, text: `${[MARKDOWN_VIEW_HEADER, "", ...lines].join("\n")}\n` };
}

function readmeLines(dataDir: string): readonly string[] {
  return [
    TEXT.readmeTitle,
    "",
    ...TEXT.readmeLines(escapeText(displayText(dataDir))),
    "",
    TEXT.indexLink,
    TEXT.rulesLink,
    TEXT.logLink,
  ];
}

interface Topic {
  readonly scope: string;
  readonly cards: readonly AiVisibleFact[];
  readonly path: string;
}

function indexLines(
  input: ViewInput,
  shownCount: number,
  topics: readonly Topic[],
  ruleCount: number,
  pinnedRules: readonly AiVisibleFact[],
): readonly string[] {
  const topicLines =
    topics.length === 0
      ? [TEXT.noTopics]
      : topics.map((topic) =>
          TEXT.topicLine(
            escapeText(displayText(topic.scope)),
            topic.path,
            topic.cards.length,
            lastUsedDay(topic.cards),
          ),
        );
  return [
    TEXT.indexTitle,
    "",
    TEXT.shownCount(shownCount),
    TEXT.pendingCount(input.pendingCount),
    "",
    TEXT.topicsHeading,
    "",
    ...topicLines,
    "",
    TEXT.rulesHeading,
    "",
    TEXT.rulesLine(ruleCount, pinnedRules.length),
    "",
    TEXT.changesHeading,
    "",
    TEXT.logLink,
  ];
}

function lastUsedDay(cards: readonly AiVisibleFact[]): string | undefined {
  let latest: string | undefined;
  for (const card of cards) {
    if (card.lastUsedAt !== null && (latest === undefined || card.lastUsedAt > latest))
      latest = card.lastUsedAt;
  }
  return latest?.slice(0, 10);
}

function rulesLines(
  rules: readonly AiVisibleFact[],
  blockIdOf: (card: AiVisibleFact) => string,
): readonly string[] {
  const line = (card: AiVisibleFact): string =>
    cardLine(card.text, blockIdOf(card), card.label === "unconfirmed");
  const pinned = rules.filter((rule) => rule.pinned).map(line);
  const other = rules.filter((rule) => !rule.pinned).map(line);
  return [
    TEXT.rulesTitle,
    "",
    TEXT.rulesIntro,
    "",
    TEXT.pinnedHeading,
    "",
    ...(pinned.length > 0 ? pinned : [TEXT.noPinned]),
    "",
    TEXT.otherRulesHeading,
    "",
    ...(other.length > 0 ? other : [TEXT.noOtherRules]),
  ];
}

function topicLines(
  scope: string,
  cards: readonly AiVisibleFact[],
  blockIdOf: (card: AiVisibleFact) => string,
): readonly string[] {
  const lines = [TEXT.topicTitle(escapeText(displayText(scope)))];
  if (cards.some((card) => card.label === "unconfirmed")) lines.push("", TEXT.unconfirmedNote);
  for (const kind of TOPIC_KINDS) {
    const ofKind = cards.filter((card) => card.kind === kind);
    if (ofKind.length === 0) continue;
    lines.push("", `## ${MARKDOWN_VIEW_KIND_HEADINGS[kind]}`, "");
    for (const card of ofKind) {
      lines.push(cardLine(card.text, blockIdOf(card), card.label === "unconfirmed"));
    }
  }
  return lines;
}

function logLines(
  entries: readonly ViewLogEntry[],
  hiddenCount: number,
  linkTo: (card: AiVisibleFact) => string,
): readonly string[] {
  const lines = [TEXT.logTitle, "", TEXT.logIntro, ""];
  if (entries.length === 0 && hiddenCount === 0) lines.push(TEXT.noChanges);
  for (const entry of entries) {
    lines.push(
      TEXT.logLine(
        entry.at.slice(0, 10),
        entry.type,
        markdownActor(entry.actor),
        linkTo(entry.card),
        entry.codeTyped,
      ),
    );
  }
  if (hiddenCount > 0) {
    if (entries.length > 0) lines.push("");
    lines.push(TEXT.hiddenChanges(hiddenCount));
  }
  return lines;
}

/** An AI client name is free text from the client, so it is escaped like card text. */
function markdownActor(actor: ChangeActor): ChangeActor {
  if (actor === "user" || actor === "system" || actor === "pipe") return actor;
  return `ai:${escapeText(displayText(actor.slice("ai:".length)))}`;
}

/**
 * The last 12 characters of a ULID are random, so they are almost always
 * unique. When two shown cards share them, the later card (by id) gets a
 * longer suffix; the whole id is unique by definition.
 */
function assignBlockIds(cards: readonly AiVisibleFact[]): ReadonlyMap<string, string> {
  const taken = new Set<string>();
  const assigned = new Map<string, string>();
  for (const card of cards) {
    let chosen = blockIdFor(card.id, card.id.length);
    for (const length of BLOCK_ID_LENGTHS) {
      const candidate = blockIdFor(card.id, length);
      if (!taken.has(candidate)) {
        chosen = candidate;
        break;
      }
    }
    taken.add(chosen);
    assigned.set(card.id, chosen);
  }
  return assigned;
}

/**
 * A file name for each scope. A scope that is already a safe, lowercase name
 * is used as it is; any other gets a hash suffix, so two scopes never share a
 * file even on case-insensitive file systems. A plain name must also be in
 * NFC: macOS treats the NFC and NFD forms of a name as one file.
 */
function assignTopicPaths(scopes: readonly string[]): ReadonlyMap<string, string> {
  const sorted = [...scopes].sort(compareCodeUnits);
  const plain = sorted.filter(
    (scope) =>
      scope !== "" &&
      slugBase(scope) === scope &&
      scope === scope.normalize("NFC") &&
      !WINDOWS_RESERVED.test(scope),
  );
  const taken = new Set(plain);
  const paths = new Map<string, string>();
  for (const scope of plain) paths.set(scope, `${TOPICS_DIR}/${scope}.md`);
  for (const scope of sorted) {
    if (paths.has(scope)) continue;
    const base = slugBase(scope);
    const hash = createHash("sha256").update(scope, "utf8").digest("hex");
    let slug = hash;
    for (const length of [8, 16, 64]) {
      const candidate = base === "" ? hash.slice(0, length) : `${base}-${hash.slice(0, length)}`;
      if (!taken.has(candidate)) {
        slug = candidate;
        break;
      }
    }
    taken.add(slug);
    paths.set(scope, `${TOPICS_DIR}/${slug}.md`);
  }
  return paths;
}

/** Lowercase letters, digits and single dashes, at most 64 characters. */
function slugBase(scope: string): string {
  let slug = "";
  let length = 0;
  for (const char of scope.toLowerCase()) {
    if (length >= SLUG_MAX_LENGTH) break;
    if (SLUG_ALLOWED.test(char)) {
      slug += char;
      length++;
    } else if (slug !== "" && !slug.endsWith("-")) {
      slug += "-";
      length++;
    }
  }
  return slug.endsWith("-") ? slug.slice(0, -1) : slug;
}
