// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// script claims: package.json scripts run from fenced or inline code
// (`npm run build`, `pnpm test`, `yarn lint`, `bun run dev`). npx, dlx,
// bunx, global installs and built-ins produce none. Commands aimed at another
// directory are kept but marked workspace-scoped, so the check reports them
// as unchecked: workspace flags, a `cd` or `pushd` earlier on the line or in
// the same fenced block, or a directory scope hint (scope-hints.ts).

import type { ScriptClaim } from "../types.js";
import { commandSources, isDirectoryChange, tokenizeCommands } from "./commands.js";
import { readManagerCommand } from "./package-commands.js";
import { directoryScopedLines } from "./scope-hints.js";
import { claimBase, type Extractor } from "./shared.js";

export const extractScripts: Extractor<ScriptClaim> = (lines, file) => {
  const claims: ScriptClaim[] = [];
  const scopedLines = directoryScopedLines(lines);
  // Fenced blocks in which a command already changed directory.
  const movedBlocks = new Set<number>();
  for (const source of commandSources(lines)) {
    const base = claimBase(file, source.line, source.text);
    const inMovedBlock = source.origin === "fence" && movedBlocks.has(source.block);
    const scoped = inMovedBlock || scopedLines.has(source.line);
    const commands = tokenizeCommands(source.text);
    for (const command of commands) {
      const managerCommand = readManagerCommand(command.words, source.origin);
      const script = managerCommand?.script;
      if (managerCommand === undefined || script === undefined) continue;
      claims.push({
        kind: "script",
        ...base,
        manager: managerCommand.manager,
        scriptName: script.scriptName,
        workspaceScoped: script.workspaceScoped || command.afterDirectoryChange || scoped,
      });
    }
    if (source.origin === "fence" && commands.some((command) => isDirectoryChange(command.words)))
      movedBlocks.add(source.block);
  }
  return claims;
};
