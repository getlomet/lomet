// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet privacy` (docs/memory-design.md section 10): which projects are
// secret and what an AI sees in each, the lessons in Me by where they were
// learned, and the cards sent to an AI, newest first, with a warning for a
// secret project's card sent outside its project. With a person at the
// keyboard it is the page, with every project's name; otherwise (a pipe, a
// Claude Code session) or with --quiet it is one line
// of counts, with no project named but the current one; without a person at
// the keyboard it also counts no secret project, nor says one exists.
// `--all` lists every send, at a terminal only.

import { isSecretSentOutside, readPrivacyRecord, type CardSent } from "../memory/privacy.js";
import type { Project } from "../memory/projects.js";
import {
  cardRefusalLines,
  privacyLines,
  privacyQuietLine,
  toolErrorLines,
  type ShownSend,
} from "../messages.js";
import type { CliOutput } from "./app.js";
import { readStore, withSweptStore } from "./ask.js";
import { nowStatus, type ProjectCommandInput } from "./project-commands.js";
import { personAtKeyboard } from "./terminal-gate.js";
import { projectEnvWarning, resolveUserProject } from "./user-layer.js";

/** Sends listed without --all; the rest are counted. */
export const PRIVACY_SHOWN_SENDS = 10;

export function runPrivacy(
  options: { readonly all: boolean; readonly quiet: boolean },
  input: ProjectCommandInput,
): CliOutput {
  const { environment } = input;
  if (options.all && personAtKeyboard(environment) === undefined) {
    return {
      stdout: "",
      stderr: text(cardRefusalLines({ kind: "all-needs-keyboard", command: "privacy" })),
      exitCode: 1,
    };
  }
  const read = withSweptStore(input, (context) =>
    readStore(context, () => {
      const { database } = context;
      const current = resolveUserProject(database, environment, input.cwd);
      return {
        status: nowStatus(database, current, environment),
        warning: projectEnvWarning(current, environment, "read"),
        record: readPrivacyRecord(
          database,
          options.all ? Number.POSITIVE_INFINITY : PRIVACY_SHOWN_SENDS,
        ),
      };
    }),
  );
  if (read.kind === "error") {
    return { stdout: "", stderr: text(toolErrorLines(read.error)), exitCode: 2 };
  }
  const { status, warning, record } = read.value;
  const projects = record.sights.map((sight) => sight.project);
  const atKeyboard = personAtKeyboard(environment) !== undefined;
  const lines =
    options.quiet || !atKeyboard
      ? [
          privacyQuietLine(status, {
            meLessons: record.lessons.total,
            sent: record.sentTotal,
            secretSentOutside: atKeyboard ? record.secretSentOutside : null,
          }),
        ]
      : privacyLines({
          status,
          sights: record.sights.map((sight) => ({
            name: sight.project.name,
            secret: sight.project.secret,
            meCards: sight.meCards,
            projectCards: sight.projectCards,
          })),
          lessons: record.lessons,
          sends: record.sends.map((send) => shownSend(send, projects)),
          moreSends: record.sentTotal - record.sends.length,
        });
  return { stdout: text(lines), stderr: text(warning), stderrFirst: true, exitCode: 0 };
}

function shownSend(send: CardSent, projects: readonly Project[]): ShownSend {
  const placeOf = (projectId: string | null): ShownSend["from"] => {
    if (projectId === null) return { kind: "me" };
    const project = projects.find((candidate) => candidate.id === projectId);
    if (project === undefined) throw new Error("a card was sent from a project that is gone");
    return { kind: "project", name: project.name, secret: project.secret };
  };
  return {
    at: send.at,
    factId: send.factId,
    from: placeOf(send.cardProjectId),
    tool: send.tool ?? send.channel,
    client: send.client,
    outside: isSecretSentOutside(send, projects) ? placeOf(send.sessionProjectId) : null,
  };
}

function text(lines: readonly string[]): string {
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}
