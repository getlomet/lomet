// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// package-manager claims: project commands in fenced and inline code
// (`npm install`, `pnpm i`, `yarn`, `bun install`), and prose such as
// "use pnpm" (docs/architecture.md section 6).

import type { PackageManagerClaim } from "../types.js";
import { commandSources, tokenizeCommands } from "./commands.js";
import { isPackageManager, readManagerCommand } from "./package-commands.js";
import {
  claimBase,
  isNegatedAt,
  matchesOf,
  proseView,
  sentenceAt,
  sentencesOf,
  wordsOf,
  type Extractor,
} from "./shared.js";

// "use pnpm", "uses yarn", "using bun". Bounded spacing, no nested repetition.
const USE_MANAGER = /(?<![\w-])us(?:e|es|ing)[ \t]{1,3}(npm|pnpm|yarn|bun)(?![\w.-])/gi;

// "use npm or yarn" names a choice, not the repo's manager.
function namesSeveralManagers(text: string): boolean {
  return new Set(wordsOf(text).filter(isPackageManager)).size > 1;
}

export const extractPackageManagers: Extractor<PackageManagerClaim> = (lines, file) => {
  const claims: PackageManagerClaim[] = [];
  for (const source of commandSources(lines)) {
    const base = claimBase(file, source.line, source.text);
    for (const command of tokenizeCommands(source.text)) {
      // After `cd`, the command may belong to a different project.
      if (command.afterDirectoryChange) continue;
      const managerCommand = readManagerCommand(command.words, source.origin);
      if (managerCommand?.impliesManager !== true) continue;
      claims.push({
        kind: "package-manager",
        ...base,
        manager: managerCommand.manager,
      });
    }
  }
  for (const line of lines) {
    if (line.kind !== "prose") continue;
    const view = proseView(line, "unwrap");
    const sentences = sentencesOf(view);
    // Memoised per sentence so many matches in one long sentence stay linear.
    const ambiguous = new Map<number, boolean>();
    for (const match of matchesOf(USE_MANAGER, view)) {
      const manager = match[1]?.toLowerCase();
      if (manager === undefined || !isPackageManager(manager)) continue;
      if (isNegatedAt(sentences, match.index)) continue;
      const sentence = sentenceAt(sentences, match.index);
      if (sentence === undefined) continue;
      let several = ambiguous.get(sentence.start);
      if (several === undefined) {
        several = namesSeveralManagers(view.slice(sentence.start, sentence.end));
        ambiguous.set(sentence.start, several);
      }
      if (several) continue;
      claims.push({ kind: "package-manager", ...claimBase(file, line.number, match[0]), manager });
    }
  }
  return claims;
};
