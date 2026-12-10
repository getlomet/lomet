// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// AiVisibleFact can be produced only in src/memory/visible.ts
// (docs/memory-design.md section 4). The compiler refuses a plain card where
// one is needed (checked by `npm run typecheck` through @ts-expect-error),
// and the lomet/no-forged-ai-visible lint rule refuses the type assertions
// and guards that would get around that, however the type is spelled.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import noForgedAiVisible from "../../../scripts/eslint/no-forged-ai-visible.mjs";
import type { Fact } from "../../../src/memory/types.js";
import type { AiVisibleFact } from "../../../src/memory/visible.js";

const NOW = "2026-11-26T03:00:00.000Z";

const currentCard: Fact = {
  id: "01JDQ0000000000000000000AB",
  kind: "fact",
  text: "the build uses pnpm",
  status: "current",
  label: null,
  origin: "user_typed",
  trust: 0.95,
  confidence: 0.95,
  firstSeenAt: NOW,
  lastConfirmedAt: null,
  lastUsedAt: null,
  useCount: 0,
  pinned: false,
  scope: "global",
  projectId: null,
  episodeId: "01JDQ0000000000000000000AC",
  correctsId: null,
  correctsVersion: null,
  createdAt: NOW,
  updatedAt: NOW,
};

const BRAND_MESSAGE =
  "Only src/memory/visible.ts may produce an AiVisibleFact (docs/memory-design.md section 4).";

describe("the AiVisibleFact type", () => {
  it("does not accept a plain card, even one with status current", () => {
    // @ts-expect-error: only visible.ts can produce an AiVisibleFact.
    const forged: AiVisibleFact = currentCard;
    expect(forged.status).toBe("current");
  });

  it("does not accept a copy of a card with status set to current", () => {
    // @ts-expect-error: spreading a plain card cannot add the brand.
    const forged: AiVisibleFact = { ...currentCard, status: "current" };
    expect(forged.text).toBe(currentCard.text);
  });
});

describe("where the lint rule applies", () => {
  const eslint = new ESLint();

  async function ruleIsOn(filePath: string): Promise<boolean> {
    const config: unknown = await eslint.calculateConfigForFile(filePath);
    if (typeof config !== "object" || config === null || !("rules" in config)) return false;
    const rules: unknown = config.rules;
    if (typeof rules !== "object" || rules === null) return false;
    if (!("lomet/no-forged-ai-visible" in rules)) return false;
    const entry: unknown = rules["lomet/no-forged-ai-visible"];
    return Array.isArray(entry) && entry[0] === 2;
  }

  it.each(["src/mcp/render.ts", "test/unit/mcp/canary.test.ts", "eval/adapter.ts"])(
    "is on for %s",
    async (filePath) => {
      expect(await ruleIsOn(filePath)).toBe(true);
    },
  );

  it("is off for visible.ts, the one producer", async () => {
    expect(await ruleIsOn("src/memory/visible.ts")).toBe(false);
  });
});

// A small typed project in a temp dir: the real visible.ts and types.ts, and
// one file per case. The rule needs type information, so it runs through
// ESLint with parserOptions.project, as in the repo.
const IMPORTS = [
  'import type { AiVisibleFact } from "./src/memory/visible.js";',
  'import type * as visible from "./src/memory/visible.js";',
  'import type { Fact } from "./src/memory/types.js";',
  "declare const row: unknown;",
  "export type { AiVisibleFact, Fact };",
  "export type Namespace = typeof visible;",
].join("\n");

const FORGERIES: Readonly<Record<string, string>> = {
  "a direct assertion": "export const fact = row as AiVisibleFact;",
  "an assertion through unknown": "export const fact = row as unknown as AiVisibleFact;",
  "an angle-bracket assertion": "export const fact = <AiVisibleFact>row;",
  "an assertion to an array": "export const facts = row as readonly AiVisibleFact[];",
  "an assertion to a tuple": "export const facts = row as [AiVisibleFact];",
  "an assertion to a union": "export const fact = row as AiVisibleFact | undefined;",
  "an assertion to a namespaced name": "export const fact = row as visible.AiVisibleFact;",
  "an assertion to an import() type":
    'export const fact = row as import("./src/memory/visible.js").AiVisibleFact;',
  "an assertion to Readonly<>": "export const fact = row as Readonly<AiVisibleFact>;",
  "an assertion to an alias": "type Shown = AiVisibleFact;\nexport const fact = row as Shown;",
  "an assertion to an object type that holds it":
    "type Page = { readonly facts: readonly AiVisibleFact[] };\nexport const page = row as Page;",
  "an assertion to an interface that extends it":
    "interface Shown extends AiVisibleFact { readonly extra: 1 }\nexport const fact = row as Shown;",
  "an assertion to Parameters<>":
    "declare function render(fact: AiVisibleFact): string;\nexport const fact = row as Parameters<typeof render>[0];",
  "a type guard":
    "export function isShown(value: unknown): value is AiVisibleFact { return value !== null; }",
  "an assertion guard":
    "export function assertShown(value: unknown): asserts value is AiVisibleFact { if (value === null) throw new Error(); }",
  "an assertion to Promise<>": "export const fact = row as Promise<AiVisibleFact>;",
  "an assertion to Map<>": "export const facts = row as Map<string, AiVisibleFact>;",
  "an assertion to a function that returns it": "export const make = row as () => AiVisibleFact;",
  "an overload that returns it":
    "export function make(card: Fact): AiVisibleFact;\nexport function make(card: Fact): Fact { return card; }",
  "a declared function that returns it": "export declare function make(): AiVisibleFact;",
  "a declared variable": "export declare const fact: AiVisibleFact;",
  "a definite assignment": "let fact!: AiVisibleFact;\nexport const shown = fact;",
  "a definite class field": "export class Holder { fact!: AiVisibleFact; }",
};

// Code that holds real AiVisibleFacts (from parameters, as renderers get
// them) and narrows, freezes or widens them without claiming new ones.
const ALLOWED = [
  "export function render(fact: AiVisibleFact): string { return fact.text; }",
  "export type Page = { readonly facts: readonly AiVisibleFact[] };",
  "export function page(shown: readonly AiVisibleFact[]): Page { return { facts: shown }; }",
  "export function frozen(fact: AiVisibleFact) { return { facts: [fact] } as const; }",
  "export function first(fact: AiVisibleFact) { return [fact] as const; }",
  "export function widen(fact: AiVisibleFact): Fact { return fact as Fact; }",
  "export function nonEmpty(facts: readonly AiVisibleFact[]): facts is readonly [AiVisibleFact, ...AiVisibleFact[]] { return facts.length > 0; }",
  "export const card = row as Fact;",
  "export const pair = [1, 2] as const;",
  "export function isCard(value: unknown): value is Fact { return value !== null; }",
  "export declare function render2(fact: AiVisibleFact): string;",
  "export class Holder { constructor(readonly fact: AiVisibleFact) {} }",
].join("\n");

const project = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-brand-")));
const caseFiles = new Map<string, string>();
let messagesByFile = new Map<string, readonly string[]>();

beforeAll(async () => {
  fs.mkdirSync(path.join(project, "src", "memory"), { recursive: true });
  for (const name of ["types.ts", "visible.ts"]) {
    fs.copyFileSync(path.resolve("src/memory", name), path.join(project, "src", "memory", name));
  }
  fs.writeFileSync(
    path.join(project, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: [],
      },
      include: ["**/*.ts"],
    }),
  );
  const cases = [...Object.entries(FORGERIES), ["allowed uses", ALLOWED] as const];
  cases.forEach(([name, code], index) => {
    const fileName = `case-${String(index)}.ts`;
    caseFiles.set(name, fileName);
    fs.writeFileSync(path.join(project, fileName), `${IMPORTS}\n${code}\n`);
  });
  const eslint = new ESLint({
    cwd: project,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.ts"],
        languageOptions: {
          parser: tseslint.parser,
          parserOptions: { project: "./tsconfig.json", tsconfigRootDir: project },
        },
        plugins: { lomet: { rules: { "no-forged-ai-visible": noForgedAiVisible } } },
        rules: { "lomet/no-forged-ai-visible": "error" },
      },
    ],
  });
  const results = await eslint.lintFiles([...caseFiles.values()]);
  messagesByFile = new Map(
    results.map((result) => [
      path.basename(result.filePath),
      result.messages.map((message) => message.message),
    ]),
  );
}, timeBudgetMs(60_000));

afterAll(() => {
  fs.rmSync(project, { recursive: true, force: true });
});

function messagesFor(caseName: string): readonly string[] | undefined {
  const fileName = caseFiles.get(caseName);
  return fileName === undefined ? undefined : messagesByFile.get(fileName);
}

describe("the AiVisibleFact lint rule", () => {
  it.each(Object.keys(FORGERIES))("bans %s outside visible.ts", (caseName) => {
    expect(messagesFor(caseName)).toEqual([BRAND_MESSAGE]);
  });

  it("allows the type in parameters, variables and other types, and other assertions", () => {
    expect(messagesFor("allowed uses")).toEqual([]);
  });
});
