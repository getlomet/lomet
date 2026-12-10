// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Flag parsing for the eval commands: `--name value` or `--name=value`, each
// at most once, nothing positional.

import { evalMessages } from "./messages.js";
import { err, ok, type Result } from "./result.js";

export function parseFlags(
  argv: readonly string[],
  allowed: readonly string[],
): Result<ReadonlyMap<string, string>, string> {
  const flags = new Map<string, string>();
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";
    const equals = arg.indexOf("=");
    const name = equals === -1 ? arg : arg.slice(0, equals);
    if (!allowed.includes(name)) return err(evalMessages.unknownFlag(name));
    let value: string | undefined;
    if (equals === -1) {
      index++;
      value = argv[index];
    } else {
      value = arg.slice(equals + 1);
    }
    if (value === undefined || value === "") return err(evalMessages.missingValue(name));
    if (flags.has(name)) return err(evalMessages.repeatedFlag(name));
    flags.set(name, value);
  }
  return ok(flags);
}
