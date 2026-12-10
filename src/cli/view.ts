// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The terminal commands of the viewer (docs/memory-design.md A13):
//
// - `lomet view`: the data-location header, the cards in use, the pending
//   queue apart from them, paused cards, hook health, and a delete that is
//   not finished or pinned rules an AI client paused.
// - `lomet where`: where the memory is, that it stays on this machine with
//   sync off, and which AI client was sent each card (`fact_uses`).
// - `lomet changes`: every change Lomet or an AI client made, newest first,
//   each with its undo id (the auto-edit list), then the files the user
//   confirmed after a delete (`attest` ops, path only; docs/memory-design.md
//   section 8.4).
//
// Each opens the store through withSweptStore, like `lomet ask`, `morning`
// and `usage`, so the open-time sweep always runs first.

import { ok, type Result } from "../core/result.js";
import { BRAIN_DB_FILE } from "../fs/data-dir.js";
import { autoEditItems } from "../memory/morning.js";
import { listAttestedFiles } from "../memory/ops.js";
import { readViewerScreen } from "../memory/viewer.js";
import { sentCards } from "../memory/where.js";
import type { ViewerScreen } from "../memory/viewer.js";
import type { SentCards } from "../memory/where.js";
import { changesLines, viewerLines, whereLines } from "../messages.js";
import type { WriteContext } from "../memory/remember.js";
import { readStore, withSweptStore, type StoreRequest } from "./ask.js";
import { osPath } from "./doctor.js";
import { readMemoryConfig } from "./open-memory.js";
import type { ToolError } from "./tool-error.js";
import { resolveUserView, type UserPlace, type UserView } from "./user-layer.js";

/** Cards shown per section of `lomet view`, cards in `lomet where` and items in `lomet changes` without --all. */
export const VIEW_SHOWN_ITEMS = 50;

export interface ViewerPage {
  readonly dataDir: string;
  readonly screen: ViewerScreen;
}

/** `lomet where`. Paths are OS paths. */
export interface WherePage {
  readonly dataDir: string;
  readonly databasePath: string;
  readonly backupsPath: string;
  /** `unknown`: config.toml could not be used. */
  readonly view:
    | { readonly kind: "on"; readonly path: string }
    | { readonly kind: "off" }
    | { readonly kind: "unknown" };
  readonly sent: SentCards;
}

export interface ListRequest extends StoreRequest {
  /** `--all`: list every item, not only the first VIEW_SHOWN_ITEMS. */
  readonly all: boolean;
  /** Where the command runs: it shows Me and this place's project (section 10). */
  readonly place: UserPlace;
}

/** stdout lines, and stderr lines printed first (a LOMET_PROJECT warning). */
export interface PageLines {
  readonly lines: readonly string[];
  readonly warning: readonly string[];
}

/** `lomet view`: Me and the current project's cards. */
export function runView(request: ListRequest): Result<PageLines, ToolError> {
  return withSweptStore(request, (context) => {
    const screen = readStore(context, () => {
      const view = userViewOf(context, request.place);
      return { view, screen: readViewerScreen(context.database, view.reach) };
    });
    if (screen.kind === "error") return screen;
    const { view } = screen.value;
    return ok({
      lines: viewerLines(
        { dataDir: request.dataDir, screen: screen.value.screen },
        shownItems(request),
      ),
      warning: view.warning,
    });
  });
}

/** `lomet where`: the sends of Me and the current project's cards. */
export function runWhere(request: ListRequest): Result<PageLines, ToolError> {
  return withSweptStore(request, (context) => {
    const sent = readStore(context, () => {
      const view = userViewOf(context, request.place);
      return { view, sent: sentCards(context.database, view.reach) };
    });
    if (sent.kind === "error") return sent;
    // A config.toml Lomet cannot use does not stop the page; doctor names the problem.
    const config = readMemoryConfig(request.dataDir, request.platform);
    const page: WherePage = {
      dataDir: request.dataDir,
      databasePath: osPath(request, BRAIN_DB_FILE),
      backupsPath: osPath(request, "backups"),
      view:
        config.kind === "error"
          ? { kind: "unknown" }
          : config.value.view.enabled
            ? { kind: "on", path: osPath(request, config.value.view.path) }
            : { kind: "off" },
      sent: sent.value.sent,
    };
    return ok({ lines: whereLines(page, shownItems(request)), warning: sent.value.view.warning });
  });
}

/** `lomet changes`: the changes to Me and the current project's cards. */
export function runChanges(request: ListRequest): Result<PageLines, ToolError> {
  return withSweptStore(request, (context) => {
    const items = readStore(context, () => {
      const view = userViewOf(context, request.place);
      return {
        view,
        auto: autoEditItems(context.database, undefined, view.reach),
        attested: listAttestedFiles(context.database),
      };
    });
    if (items.kind === "error") return items;
    const attested = items.value.attested.map((file) => ({
      ...file,
      path: file.path === null ? null : osPath(request, file.path),
    }));
    return ok({
      lines: changesLines(items.value.auto, shownItems(request), attested),
      warning: items.value.view.warning,
    });
  });
}

/** The layer a read command shows: Me and the current project. */
export function userViewOf(context: WriteContext, place: UserPlace): UserView {
  return resolveUserView(context.database, place.environment, place.cwd, {
    everyLayer: false,
    access: "read",
  });
}

function shownItems(request: ListRequest): number {
  return request.all ? Number.POSITIVE_INFINITY : VIEW_SHOWN_ITEMS;
}
