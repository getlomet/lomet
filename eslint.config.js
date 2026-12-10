// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import js from "@eslint/js";
import tseslint from "typescript-eslint";
import noForgedAiVisible from "./scripts/eslint/no-forged-ai-visible.mjs";

// Modules that can run code, open sockets or spawn threads. Banned in src/**
// because Lomet runs on untrusted repositories (docs/architecture.md section 13).
const bannedModuleNames = [
  "child_process",
  "vm",
  "http",
  "https",
  "http2",
  "net",
  "tls",
  "dns",
  "dgram",
  "worker_threads",
  "cluster",
  "inspector",
  // createRequire() would load any of the others, or fs and sqlite, past
  // these bans.
  "module",
];
const bannedModules = bannedModuleNames.flatMap((name) => [
  { name, message: `${name} is banned in src (docs/architecture.md section 13).` },
  {
    name: `node:${name}`,
    message: `node:${name} is banned in src (docs/architecture.md section 13).`,
  },
]);

const fsMessage =
  "Only src/fs/safe-fs.ts, src/fs/data-fs.ts, src/fs/host-config.ts and src/cli/main.ts may touch the disk.";
const fsModules = ["fs", "fs/promises", "node:fs", "node:fs/promises"].map((name) => ({
  name,
  message: fsMessage,
}));

// The SQLite binding is wrapped in one module (docs/memory-design.md A1, A15).
const sqliteMessage = "Only src/store/db.ts may import node:sqlite.";
const sqliteModules = ["sqlite", "node:sqlite"].map((name) => ({ name, message: sqliteMessage }));

const processMessage = "Only src/cli/main.ts may use process. Pass an Environment object.";
const processModules = ["process", "node:process"].map((name) => ({
  name,
  message: processMessage,
}));

const restrictImports = (paths, patterns = []) => ["error", { paths, patterns }];

// AI-facing code gets cards only as AiVisibleFact from src/memory/visible.ts,
// never from the store (docs/memory-design.md A9 and section 4). The modules
// that read cards of any status (fact-row, the markdown view's store reads)
// and the search indexes are banned with it.
const aiFacingFiles = ["src/mcp/**/*.ts", "src/hooks/**/*.ts", "src/view/**/*.ts"];
const storeMessage =
  "src/mcp, src/hooks and src/view never import src/store; take AiVisibleFact from src/memory/visible.ts.";
const storePatterns = [
  { regex: "(^|/)store(/|$)", message: storeMessage },
  { regex: "(^|/)search(/|$)", message: storeMessage },
  { regex: "(^|/)memory/(fact-row|markdown-view-store)([.]js)?$", message: storeMessage },
];
// esquery regexes cannot hold a slash, so [.]. stands in for "./" and the
// character after the name must not be a letter.
const storeImport = {
  selector:
    "ImportExpression[source.value=/(^|[.].)(store|search|memory.fact-row|memory.markdown-view-store)([^a-z-]|$)/]",
  message: storeMessage,
};

// no-restricted-imports sees only import and export declarations, not
// import() calls, so each import ban has an import() twin. The patterns are
// esquery regexes, which cannot hold a slash; "." stands in for it.
const literalImportOf = (patterns, message) => ({
  selector: `ImportExpression[source.value=/^(node:)?(${patterns.join("|")})$/]`,
  message,
});
const bannedModuleImport = literalImportOf(
  bannedModuleNames,
  "This module is banned (docs/architecture.md section 13).",
);
const fsImport = literalImportOf(["fs", "fs.promises"], fsMessage);
const sqliteImport = literalImportOf(["sqlite"], sqliteMessage);
const processImport = literalImportOf(["process"], processMessage);

const bannedGlobals = [
  { name: "fetch", message: "No network access in src." },
  { name: "WebSocket", message: "No network access in src." },
  { name: "XMLHttpRequest", message: "No network access in src." },
];
const processGlobal = { name: "process", message: processMessage };

const codeSyntax = (where) => [
  {
    selector: "ImportExpression[source.type!='Literal']",
    message: `No dynamic import() of computed paths in ${where}.`,
  },
  {
    selector: "NewExpression[callee.name='Function']",
    message: `new Function is banned in ${where}.`,
  },
  // process.getBuiltinModule() loads a built-in without any import, so it
  // would get past every import ban (main.ts may use process).
  {
    selector: "MemberExpression[property.name='getBuiltinModule']",
    message: `getBuiltinModule is banned in ${where}; use an import.`,
  },
  bannedModuleImport,
];
const srcSyntax = codeSyntax("src");

// db.ts loads node:sqlite only through a literal import(), after cli/main has
// installed the ExperimentalWarning filter (docs/memory-design.md A1). A static
// import would load it while the module graph is evaluated. Type imports are
// erased and stay allowed.
const staticSqliteImport = {
  selector:
    ":matches(ImportDeclaration[importKind!='type'], ExportNamedDeclaration[exportKind!='type'], ExportAllDeclaration)[source.value='node:sqlite']",
  message: "Load node:sqlite with the literal import() in loadSqlite, never statically.",
};

export default tseslint.config(
  { ignores: ["dist/**", "coverage/**", "node_modules/**", "test/fixtures/**"] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "no-eval": "error",
      "no-new-func": "error",
      "@typescript-eslint/no-implied-eval": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/ban-ts-comment": ["error", { "ts-ignore": true }],
    },
  },
  // AiVisibleFact is produced only in src/memory/visible.ts (docs/memory-design.md
  // section 4). Tests and eval too: a canary test must get its cards from the
  // real producer, not a forged one.
  {
    files: ["**/*.ts"],
    ignores: ["src/memory/visible.ts"],
    plugins: { lomet: { rules: { "no-forged-ai-visible": noForgedAiVisible } } },
    rules: { "lomet/no-forged-ai-visible": "error" },
  },
  {
    files: ["**/*.js", "**/*.mjs"],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      globals: { process: "readonly", console: "readonly", URL: "readonly", Buffer: "readonly" },
    },
  },
  {
    files: ["src/**/*.ts"],
    rules: {
      "no-restricted-imports": restrictImports([
        ...bannedModules,
        ...fsModules,
        ...processModules,
        ...sqliteModules,
      ]),
      "no-restricted-globals": ["error", ...bannedGlobals, processGlobal],
      "no-restricted-syntax": ["error", ...srcSyntax, fsImport, processImport, sqliteImport],
      // Output goes through CliOutput and Environment; a stray console.log
      // would also corrupt the JSON-RPC stream of `lomet mcp` on stdout.
      "no-console": "error",
    },
  },
  {
    files: aiFacingFiles,
    rules: {
      "no-restricted-imports": restrictImports(
        [...bannedModules, ...fsModules, ...processModules, ...sqliteModules],
        storePatterns,
      ),
      "no-restricted-syntax": [
        "error",
        ...srcSyntax,
        fsImport,
        processImport,
        sqliteImport,
        storeImport,
      ],
    },
  },
  {
    files: ["src/fs/safe-fs.ts", "src/fs/data-fs.ts", "src/fs/host-config.ts"],
    rules: {
      "no-restricted-imports": restrictImports([
        ...bannedModules,
        ...processModules,
        ...sqliteModules,
      ]),
      "no-restricted-syntax": ["error", ...srcSyntax, processImport, sqliteImport],
    },
  },
  {
    files: ["src/store/db.ts"],
    rules: {
      "no-restricted-imports": restrictImports([...bannedModules, ...fsModules, ...processModules]),
      "no-restricted-syntax": ["error", ...srcSyntax, fsImport, processImport, staticSqliteImport],
    },
  },
  {
    files: ["src/cli/main.ts"],
    rules: {
      "no-restricted-imports": restrictImports([...bannedModules, ...sqliteModules]),
      "no-restricted-globals": ["error", ...bannedGlobals],
      "no-restricted-syntax": ["error", ...srcSyntax, sqliteImport],
    },
  },
  // src/cli/console-reader.ts alone may use worker_threads: a Windows console
  // gives typed text as UTF-16 only to an async tty stream, and the CLI reads
  // answers synchronously, so a worker thread holds that stream. The worker
  // runs Lomet's own bundle (import.meta.url), never repository code. Every
  // other ban stays.
  {
    files: ["src/cli/console-reader.ts"],
    rules: {
      "no-restricted-imports": restrictImports([
        ...bannedModules.filter(
          (banned) => banned.name !== "worker_threads" && banned.name !== "node:worker_threads",
        ),
        ...fsModules,
        ...processModules,
        ...sqliteModules,
      ]),
    },
  },
  // The eval harness (docs/memory-design.md A15) reads a user-supplied dataset
  // path and writes reports, so fs and process are allowed. It still runs no
  // code and opens no sockets. It is built separately and never shipped.
  {
    files: ["eval/**/*.ts"],
    rules: {
      "no-restricted-imports": restrictImports(bannedModules),
      "no-restricted-globals": ["error", ...bannedGlobals],
      "no-restricted-syntax": ["error", ...codeSyntax("eval")],
    },
  },
  // eval/git.ts alone may use child_process: eval:run refuses when eval/ has
  // uncommitted changes, and eval:lock when any harness source has, and only
  // git can say. It runs read-only git commands
  // with fixed arguments and no shell.
  // Every other ban stays.
  {
    files: ["eval/git.ts"],
    rules: {
      "no-restricted-imports": restrictImports(
        bannedModules.filter(
          (banned) => banned.name !== "child_process" && banned.name !== "node:child_process",
        ),
      ),
    },
  },
  // Plain JavaScript in eval/ gets the same bans (the **/*.mjs block above
  // has none). eval/claude-code/run.mjs loads child_process with a literal
  // import() inside main(), which no-restricted-imports does not see.
  {
    files: ["eval/**/*.js", "eval/**/*.mjs"],
    rules: {
      "no-restricted-imports": restrictImports(bannedModules),
      "no-restricted-globals": ["error", ...bannedGlobals],
      "no-restricted-syntax": ["error", ...codeSyntax("eval")],
      "no-eval": "error",
      "no-new-func": "error",
    },
  },
);
