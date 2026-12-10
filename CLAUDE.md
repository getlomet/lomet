# CLAUDE.md

This is the contributor guide for this repository, for coding agents and
for people.
Read `docs/architecture.md` first; it is the contract. For memory work (store,
MCP, hooks, markdown view, eval) also read `docs/memory-design.md`, which
extends it. If a task conflicts with either, stop and say so instead of
guessing.

## Project

Lomet is a local memory for AI coding tools. It keeps cards in two layers
(Me and Project); cards in a secret project stay in that project. It stores
the cards in a SQLite database on the user's machine, and shares them with
AI tools through a stdio MCP server and Claude Code hooks. The same binary
also ships `lomet check` and `lomet init`. They find stale facts in AI
instruction files (AGENTS.md, CLAUDE.md, Cursor rules and others) by
comparing them with the repository. TypeScript, strict, ESM,
Node.js 22.16 or newer. The npm package name is `@getlomet/lomet` (not published yet).
License Apache-2.0.

## Commands

```sh
npm ci                 # install exactly from the lockfile
npm run hooks          # once after cloning: point Git at .githooks (gitleaks)
npm run build          # bundle to dist/cli.js (esbuild)
npm run typecheck      # tsc --noEmit
npm run lint           # eslint
npm run format         # prettier --write
npm run format:check   # prettier --check
npm test               # vitest run (unit + end-to-end; builds first)
npm run test:coverage  # vitest with coverage gate (90%)
npm run test:timing    # the wall-time tests (*.timing.test.ts), one file at a time
npm run check          # everything CI runs, in order
npm run mcpb           # build, then write dist/lomet.mcpb (Claude Desktop extension)
npm run eval:build     # bundle eval/ to dist/eval/ and the Claude Code eval recipe to dist/eval-cc/ (never shipped)
npm run eval:lock      # hash a user-supplied dataset into eval/locks/
npm run eval:run       # run the eval harness
npm run eval:thai      # Thai set: validate | pin | run --data <dir> (dist/eval-thai/)
```

A task is done only when `npm run check` passes.

## Hard rules

- Never add a runtime dependency. `dependencies` in package.json stays empty;
  libraries used at runtime (only `yaml` today) are devDependencies bundled
  by esbuild. Adding any devDependency needs a one-line justification in the
  pull request.
- Never read `process.env`, `process.argv`, `process.stdout` or call
  `process.exit` outside `src/cli/main.ts`. Pass an `Environment` object.
- Never touch the disk outside these modules (tests may use `node:fs` for fixtures):
  `src/fs/safe-fs.ts` (repo reads, `lomet init`), `src/fs/data-fs.ts` (the
  data folder; atomic writes: temp file, fsync, rename), `src/fs/host-config.ts`
  (`~/.claude/settings.json`, and `hostRealPath`, which resolves the node
  binaries on PATH for `lomet install`), and `src/store/db.ts` (the database).
  Reading the terminal is not disk access: `src/cli/main.ts` reads stdin and
  opens `/dev/tty` for the confirm code, and `src/cli/console-reader.ts`
  reads a Windows console. `src/cli/console-reader.ts` is also the one
  module in `src/` that may start a thread (lint bans `worker_threads`
  everywhere else): a worker that runs Lomet's own bundle, never repository
  code (`docs/architecture.md` section 13).
- `node:sqlite` is imported only in `src/store/db.ts`.
- Never use `child_process`, `vm`, `eval`, `new Function`, dynamic `import()`
  of computed paths, or network APIs in `src/`.
- AI-facing output (MCP results, hook output, markdown export) accepts only
  `AiVisibleFact` from `src/memory/visible.ts`. `src/mcp/**`, `src/hooks/**`
  and `src/view/**` never import `src/store/**`. Only cards with
  `status = 'current'` may reach the AI; every other status never does.
- `eval/` is a separate tree, built to `dist/eval/` by
  `scripts/build-eval.mjs` and never shipped. It may use `node:fs` and
  `process`; it may not use the network, `child_process`, `vm` or `eval`.
  There are two exceptions:
  - `eval/git.ts` runs read-only git commands with fixed arguments and no
    shell, so `eval:lock`, `eval:run` and `eval:thai` can refuse uncommitted
    harness code. The commands are `rev-parse --show-toplevel` and
    `status --porcelain -- <fixed pathspecs>`. The pathspecs are `eval/` for
    a run; `eval/ src/ scripts/build-eval.mjs`
    `package.json package-lock.json tsconfig.json` for a lock; and for
    `eval:thai` pin and run, the same with `scripts/build-eval-thai.mjs` in
    place of `scripts/build-eval.mjs`.
  - The Claude Code eval recipe, `eval/claude-code/run.mjs`, calls `claude`,
    which uses the network and paid usage. It runs by hand only, never in
    CI, and only when a maintainer approves each batch.

  Never commit or copy a dataset into the repo; `eval/data/` is gitignored.

- Every user-visible string lives in `src/messages.ts`. Renderers and the CLI
  reference message ids and parameters; they do not contain English copy.
  Copy follows `docs/voice.md` (Tenu rules): Tenu only in the summary line and
  `lomet init`; plain, short English; no jokes, no emoji, no em or en dashes.
- Colors and symbols only from `src/output/tokens.ts`. No ANSI literals elsewhere.
- Regexes must be linear: no nested quantifiers like `(a+)+`, no `.*` followed by
  another unbounded quantifier on overlapping classes, no regex built from input.
  Add an adversarial-length test for every new extractor regex.
- Strip control characters and ANSI escapes from any repo-derived or
  memory-derived text before it reaches a renderer.
- Coding agents: do not run `git commit`, `git push`, `npm publish`, or any
  login command. The person you work for commits, with `git commit -s`.

## CLI accessibility

The output rules live in `docs/architecture.md` (section 10, decisions D9,
D14, D20), `docs/voice.md` and `docs/samples/`; `src/output/` implements them.
Take details from there, not from this list: for example what
NO_COLOR keeps (bold, symbols, Unicode) and which outputs stay one line per
result. If they disagree, stop and say so.

- Honor `NO_COLOR` and non-TTY output. Use the settings `src/output/env.ts`
  resolves; outside `src/output/` (and `src/cli/main.ts`, which builds the
  `Environment`), never check `NO_COLOR` or the TTY state yourself.
- Every status has a word label, never color alone: ok, warn and error
  kinds alike (in `lomet check`, the statuses `pass`, `warn`, `wrong` and
  `unchecked`) carry words beside the symbol that say what happened.
  Symbols come from `src/output/tokens.ts`, words from `src/messages.ts`.
- Keep a plain mode with no spinner and no box-drawing characters. Piped,
  `--quiet`, CI, JSON and `--format github` output is that mode today. The
  mascot, and any animation added later, stays in the interactive TTY view.
- New output gets exact-string tests under `NO_COLOR` and non-TTY, like
  `test/e2e/a11y.test.ts` and `test/unit/cli/a11y.test.ts`.

## Code standards

- `strict` TypeScript, plus `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`.
  No `any`, no non-null `!` assertions, no `as` casts except at a validated
  boundary (with the validation right above it), no `@ts-ignore`.
- Discriminated unions over optional bags. `readonly` arrays in public types.
- Names say what a thing is: `scriptName`, `lockfilePath`, not `data`, `info`, `tmp`, `res`.
- Small pure functions. A module exports what other modules need and nothing else.
- Errors: expected failures are values (`Result`-style unions); throw only for
  programmer errors. Never catch and ignore; if you catch, convert to a typed
  outcome with the cause preserved.
- Comments explain why, not what. No commented-out code, no TODO without an issue link.
- Every source file starts with `// SPDX-License-Identifier: Apache-2.0`,
  except brand files (LICENSE-BRAND): files in `src/brand/` start with
  `/*! SPDX-License-Identifier: LicenseRef-Lomet-Brand`, and files that mix
  code with brand art or colors say `Apache-2.0 AND LicenseRef-Lomet-Brand`.
- Paths in results and output are POSIX-style and relative to the root on every OS.
- Handle CRLF input. Line numbers are 1-based.

## Tests

- vitest. Unit tests next to the domain in `test/unit/**`, end-to-end in `test/e2e/**`,
  fixture repos in `test/fixtures/<name>/`.
- Test behavior, not implementation. One clear assertion focus per test, names
  read as sentences (`it("flags npm commands when the repo uses pnpm")`).
- Every false-positive exclusion in `docs/architecture.md` section 6 has a test.
- No snapshot files for logic; text-output tests compare exact strings.
- Deterministic: inject `today`; never depend on the real clock, locale, or TTY.
