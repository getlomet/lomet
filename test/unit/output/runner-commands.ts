// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

/**
 * The command names the Actions runner acts on, in order: `::cmd` at a
 * line's start, or the legacy `##[cmd]` anywhere in a line. While commands
 * are stopped, only the resume token counts.
 */
export function runnerCommands(output: string): readonly string[] {
  const commands: string[] = [];
  let stopToken: string | undefined;
  for (const line of output.split("\n")) {
    const modern = /^\s*::([^\s:]+)/u.exec(line);
    const legacyAt = line.indexOf("##[");
    const legacy = legacyAt === -1 ? null : /^[^\s\]]+/u.exec(line.slice(legacyAt + 3));
    const name = modern?.[1] ?? legacy?.[0];
    if (name === undefined) continue;
    if (stopToken !== undefined) {
      if (name !== stopToken) continue;
      stopToken = undefined;
    } else if (name === "stop-commands") {
      stopToken =
        modern === null
          ? line.slice(line.indexOf("]", legacyAt) + 1).split("/")[0]
          : line.slice(line.indexOf("::", line.indexOf("::") + 2) + 2).split("/")[0];
    }
    commands.push(name);
  }
  return commands;
}
