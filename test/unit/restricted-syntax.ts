// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Runs the no-restricted-syntax options that eslint.config.js gives a file
// path over a code snippet, so tests can check what the repo's lint bans.

import { ESLint, Linter } from "eslint";
import tseslint from "typescript-eslint";

const eslint = new ESLint();

function isRuleEntry(value: unknown): value is Linter.RuleEntry {
  return Array.isArray(value) && (value[0] === 2 || value[0] === "error");
}

type RestrictionRule = "no-restricted-syntax" | "no-restricted-imports";

async function ruleFor(filePath: string, ruleName: RestrictionRule): Promise<Linter.RuleEntry> {
  const config: unknown = await eslint.calculateConfigForFile(filePath);
  if (typeof config !== "object" || config === null || !("rules" in config)) {
    throw new Error(`no config for ${filePath}`);
  }
  const rules: unknown = config.rules;
  if (typeof rules !== "object" || rules === null || !(ruleName in rules)) {
    throw new Error(`${ruleName} is off for ${filePath}`);
  }
  const entry: unknown = Reflect.get(rules, ruleName);
  if (!isRuleEntry(entry)) throw new Error(`${ruleName} is off for ${filePath}`);
  return entry;
}

async function ruleMessages(
  ruleName: RestrictionRule,
  filePath: string,
  code: string,
): Promise<readonly string[]> {
  const rule = await ruleFor(filePath, ruleName);
  const linter = new Linter({ configType: "flat" });
  return linter
    .verify(
      code,
      [
        {
          files: ["**/*.ts"],
          languageOptions: { parser: tseslint.parser },
          rules: { [ruleName]: rule },
        },
      ],
      { filename: "snippet.ts" },
    )
    .map((message) => message.message);
}

/** The no-restricted-syntax messages `code` gets when it lives at `filePath`. */
export async function restrictedSyntaxMessages(
  filePath: string,
  code: string,
): Promise<readonly string[]> {
  return ruleMessages("no-restricted-syntax", filePath, code);
}

/** The no-restricted-imports messages `code` gets when it lives at `filePath`. */
export async function restrictedImportMessages(
  filePath: string,
  code: string,
): Promise<readonly string[]> {
  return ruleMessages("no-restricted-imports", filePath, code);
}
