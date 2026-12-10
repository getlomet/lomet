// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// make-target claims: `make <target>...` in fenced or inline code. A command
// that points make at another file or directory (`-C`, `-f`), or runs after
// `cd`, yields nothing: the root Makefile would be the wrong source.

import type { MakeTargetClaim } from "../types.js";
import { commandSources, tokenizeCommands } from "./commands.js";
import { claimBase, type Extractor } from "./shared.js";

const MAKE_PROGRAMS = ["make", "gmake"];
const OTHER_MAKEFILE_FLAGS = ["-C", "-f", "--directory", "--file", "--makefile"];
const VALUE_FLAGS = ["-I", "-o", "-W", "--include-dir", "--old-file", "--new-file", "--what-if"];
// -j and -l take an optional number.
const OPTIONAL_NUMBER_FLAGS = ["-j", "-l", "--jobs", "--load-average"];

function isNumber(word: string | undefined): boolean {
  return word !== undefined && /^[0-9]+$/.test(word);
}

// Letters, digits and `_ . - /`; no placeholders or variables.
function isTargetName(word: string): boolean {
  return !word.startsWith("-") && !isNumber(word) && /^[A-Za-z0-9_./-]+$/.test(word);
}

function startsWithFlag(word: string, flags: readonly string[]): boolean {
  return flags.some(
    (flag) =>
      word === flag || word.startsWith(`${flag}=`) || (flag.length === 2 && word.startsWith(flag)),
  );
}

/** Targets named by a make command, or `undefined` when it uses another Makefile. */
function makeTargets(args: readonly string[]): string[] | undefined {
  const targets: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const word = args[index] ?? "";
    if (startsWithFlag(word, OTHER_MAKEFILE_FLAGS)) return undefined;
    if (VALUE_FLAGS.includes(word)) {
      index++;
    } else if (OPTIONAL_NUMBER_FLAGS.includes(word)) {
      if (isNumber(args[index + 1])) index++;
    } else if (!word.startsWith("-") && !word.includes("=") && isTargetName(word)) {
      targets.push(word);
    }
  }
  return targets;
}

export const extractMakeTargets: Extractor<MakeTargetClaim> = (lines, file) => {
  const claims: MakeTargetClaim[] = [];
  for (const source of commandSources(lines)) {
    // One base per source line: a line can carry thousands of targets.
    const base = claimBase(file, source.line, source.text);
    for (const command of tokenizeCommands(source.text)) {
      const [program, ...args] = command.words;
      if (program === undefined || !MAKE_PROGRAMS.includes(program)) continue;
      if (command.afterDirectoryChange) continue;
      for (const target of makeTargets(args) ?? []) {
        claims.push({ kind: "make-target", ...base, target });
      }
    }
  }
  return claims;
};
