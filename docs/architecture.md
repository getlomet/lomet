# Lomet architecture

Lomet is a local memory for AI coding tools. It keeps cards in two layers:
Me (what every AI tool you connect knows about you) and Project (one per
job). Cards in a secret project stay in that project; they never go to Me.
Everything is stored on your own machine, in a SQLite database in the data
folder, `~/.lomet` (or `LOMET_HOME`). AI tools reach it through a stdio MCP
server (`lomet mcp`) and Claude Code hooks. The memory's contract is
[memory-design.md](./memory-design.md), which extends this document.

A second, smaller feature is `lomet check`: a local, offline, deterministic
checker that finds stale facts in AI instruction files (AGENTS.md, CLAUDE.md,
Cursor rules and others). It uses no network and no LLM, and it never runs code
from the repository. Most of this document describes `lomet check`, plus the
module rules, output rules and threat model that the whole binary shares.

This document is the contract for the code. When code and this document disagree,
fix one of them in the same change.

## 1. Goals and non-goals

Goals
- Catch instruction-file facts that disagree with the repository they live in
  (this is more common, and more useful to catch, than files disagreeing with
  each other).
- Catch conflicts between instruction files when the repo itself cannot decide.
- Let authors put an explicit expiry or verified date on a fact.
- Be quiet and correct: a false alarm costs more trust than a missed fact.
  Every rule below prefers "not checked" over a guess.
- Clear, accessible output (section 10): symbols with words, colors, exit
  codes, NO_COLOR, ASCII fallback, JSON, GitHub annotations.

Non-goals for v0.1
- Semantic checks (NLI or LLM).
- Network sources (URLs, registries, APIs).
- Rewriting instruction files.
- Tooling facts for languages other than Node.js and Go, beyond generic tool
  versions.

## 2. Pipeline

```
argv/env ──► cli/args ──► config/load ──► core/discover ──► core/extract ──► checks/* ──► core/report ──► output/{text,json,github}
                                │               │                │              │
                                ▼               ▼                ▼              ▼
                           lomet.yaml      fs/safe-fs        annotations     repo/reality
```

Each stage is a pure function of its inputs except `fs/safe-fs` (the only stage
that touches the disk) and `cli/main` (the only module that touches
`process`). This keeps everything else unit-testable with in-memory fixtures.

## 3. Module boundaries

The last column lists what each module imports today. ESLint enforces only
the import bans in `CLAUDE.md` (disk, `process`, `node:sqlite`, banned
modules, and the store ban for AI-facing code); keep the column current
when imports change.

| Module | Responsibility | Imports |
|---|---|---|
| `src/cli/main.ts` | Entry point. Reads `process.argv`, `process.env`, TTY state; writes stdout/stderr; sets exit code. | everything |
| `src/cli/app.ts` | The CLI as a function: argv, `Environment`, cwd and today in; stdout, stderr and exit code out. Unit-testable in process. | everything except `process` |
| `src/cli/args.ts` | Parse argv with `node:util` `parseArgs` (token mode, validated by hand as strictly as `strict: true`). Returns typed options or a `ToolError`. | `core/dates`, `cli/card-args`; types from `output/env`, `output/tokens`, `cli/hook`, `cli/tool-error` |
| `src/cli/init.ts` | `lomet init`: writes `lomet.yaml` through `safe-fs` `writeRootFile` (no overwrite without `--force`, never through a symlink). | `fs/safe-fs`, `messages`, `config` |
| `src/cli/tool-error.ts` | Exit-2 problems as typed values; `messages.ts` renders them. | types from `config`, `install`, `memory`, `store/db`, `cli/card-args` |
| `src/config/*` | Load and strictly validate `lomet.yaml` (and the memory config). Unknown keys are errors. | `yaml`, `fs/safe-fs`, `fs/data-dir`, `core`, `memory/types`, `messages` (the default file text) |
| `src/fs/safe-fs.ts` | Root-confined file access: realpath containment, no symlink escape, size caps. | `node:fs`, `node:path` |
| `src/core/discover.ts` | Find instruction files under the root. | `node:path`, `core`, `fs/safe-fs` types |
| `src/core/markdown.ts` | Line model: fenced code, inline code spans, links, HTML comments, frontmatter. | none |
| `src/core/extract/*` | Turn lines into typed `Claim`s. One file per claim kind. | `core` (`markdown`, `annotations`, `discover`, `sanitize`, types) |
| `src/core/annotations.ts` | Parse `<!-- lomet: ... -->` directives. | `core/dates`; `core/markdown` and `core/types` types |
| `src/repo/reality.ts` | Read the repo's sources of truth once into a `RepoReality` snapshot. | `fs/safe-fs`, `core`, `repo` |
| `src/checks/*` | One file per check. Pure: `(claims, reality, ctx) => Result[]`. | `core`, `repo/gitignore`, `config/schema` types |
| `src/core/report.ts` | Merge results, dedupe, sort, compute summary and exit code. | `core/repo-path`, `core/types` types |
| `src/output/*` | Renderers (`text`, `json`, `github`), SGR builders (`ansi`), help wrapping (`wrap`) and terminal capability detection (`env`). | `messages`, `output/*`, `core` (`sanitize`, `repo-path`, types), `brand/tenu` |
| `src/output/tokens.ts` | The only source of colors and symbols. Generated from the brand tokens JSON. | `tokens.json`, `output/tokens-shape`, `brand/tenu` |
| `src/messages.ts` | Every user-visible string. Nothing else contains English copy. | types of the modules whose values it words, `core/sanitize`, `memory/added-by-ai`, `output/width` |

Rules
- `checks/*` never import `fs`. They get claims and `RepoReality`; the path
  check probes the disk only through the callbacks in `CheckContext`.
- `output/*` never decides status; it only renders `Report`.
- No module except `cli/main.ts` reads `process.*`. Environment and TTY state
  arrive as a plain `Environment` object, so tests do not mutate globals.

## 4. Fact model

```ts
type Status = "wrong" | "warn" | "pass" | "unchecked";

interface Location { file: string; line: number }   // file: POSIX path relative to root

interface Claim {
  kind: ClaimKind;           // "node-version" | "go-version" | "tool-version" | "package-manager" | "script" | "make-target" | "path" | "expiry"
  location: Location;
  text: string;              // the matched source text, trimmed, max 200 chars
  scopeDir: string;          // directory of the instruction file (POSIX, relative to root)
  // kind-specific payload is a discriminated union, never `Record<string, unknown>`
}

interface Result {
  check: CheckId;            // stable id, e.g. "node-version"
  status: Status;
  location: Location;
  messageId: MessageId;      // key into messages.ts; renderers format it
  params: MessageParams;     // typed per messageId
  evidence?: Evidence;       // { source: string; expected?: string; actual?: string }
  related?: Location[];      // other side of a conflict
}
```

"Fact" in user-facing copy means one checked `Claim`. The summary counts claims,
not lines: one line can carry two facts (for example a Node.js version and a script).

Several claims of the same kind on one line produce at most one result per check
per line (the worst status wins; evidence lists the first offender). The path
check is the exception: each path claim gets its own result, so a second broken
path on a line is never hidden by the first. Identical claim text on one line
still merges.

## 5. Discovery

Files, matched case-sensitively, relative to the root:
- `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` at any depth (monorepos nest them)
- `.cursorrules`, `.windsurfrules` at the root
- `.cursor/rules/**/*.mdc` and `.cursor/rules/**/*.md`
- `.github/copilot-instructions.md`, `.github/instructions/**/*.instructions.md`
- extra paths from `lomet.yaml` `include`

Walk rules: skip `.git`, `node_modules`, `vendor`, `dist`, `build`, `out`,
`coverage`, `target`, `.next`, `.turbo`, `.venv`, plus `lomet.yaml` `ignore`.
Max depth 8, max 200 instruction files, max 50 000 directory entries visited.
Hitting a cap is not an error: the walk stops and the report says it was
truncated (JSON `truncated: true`, text gets one `-` line).

Symlinked instruction files: resolved with `realpath`; if the target is outside
the root the file is skipped as unchecked. If the target is another discovered
instruction file, the link is recorded as an alias and not checked twice
(repositories often link one instruction file to another this way).

## 6. Claim extraction

All extraction is line-based on a markdown line model (`core/markdown.ts`) that
knows, per line: inside fenced code or not, frontmatter or not, inline code
spans, markdown link targets, and HTML comments. Lines longer than 4 000 chars
are truncated before matching. All regexes are linear: no nested quantifiers,
no alternation inside repetition, anchored or bounded tokens only. Each extractor
has a test with a 100 000-char adversarial line that must finish under 250 ms
(best of three). A quadratic extractor needs seconds on that line, and shared
CI runners are slow.

Where claims are read from (precision over recall):

| Claim | Read from | Example |
|---|---|---|
| node-version | prose and inline code | `Node 20`, `Node.js >= 18`, `node v22.3`, `Requires Node 20+` |
| go-version | prose and inline code | `Go 1.26`, `go 1.25.13` |
| tool-version | prose | `Python 3.12`, `TypeScript 5.4`, `pnpm 9` (conflict check only) |
| package-manager | commands in fenced code and inline code; prose "use pnpm" | `npm install`, `pnpm i`, `yarn`, `bun install` |
| script | commands in fenced code and inline code | `npm run build`, `pnpm test`, `yarn lint`, `bun run dev` |
| make-target | commands in fenced code and inline code | `make verify` |
| path | inline code spans and relative markdown links in prose | `` `src/core/parse.ts` ``, `[spec](./docs/spec.md)` |
| expiry | `<!-- lomet: ... -->` annotations | see section 8 |

The examples are sample instruction-file text. `./docs/spec.md` is an example
link target, not a file in this repository.

A "command" is text at the start of a code line, after `$ `, or after `&`, `|`,
`;`, `(` or `)` outside quotes inside code (so `&&`, `||` and a pipe too).
Prose without backticks is never scanned for commands.

Exclusions that keep false positives down (each has a test):
- Paths: skip these.
  - URLs, absolute paths, `~`, anything with spaces, and glob characters
    (`* ? [ ] { }`).
  - Placeholders (`<x>`, `$VAR`, `{x}`, `path/to/`, `your-`, `example`).
  - Bare file names without `/` in inline code (ambiguous). A relative
    markdown link target is a path claim even without `/`, after dropping
    `#fragment` and `?query`.
  - A code span path that has no `./` or `../` prefix, no trailing `/` and no
    file extension, unless the last segment is a well-known extensionless
    file name such as `Dockerfile` or `Makefile`. So `react-dom/client` is
    skipped and `n8n-base/Dockerfile` is not.
  - Paths under generated directories.
  - Missing paths matched by a `.gitignore` in any directory from the path's
    resolution base up to the root (literal and simple glob lines only;
    reported as unchecked, D18).
  - Anything that resolves outside the root (reported as unchecked, not
    wrong).
  - A missing path whose sentence or the same markdown list contains a `~/`
    path or the phrase "may use" or "if present" (case-insensitive; reported
    as unchecked, `optional-path`).

  A plainly required missing file is still wrong.
- Paths resolve against the instruction file's directory first, then the root.
  A code span path that does not start with `./` or `../` and is found at
  neither also passes when it exists under an ancestor directory of the file,
  or that ancestor's `src/` or `lib/` (D18).
- Scripts: skip `npx`, `pnpm dlx`, `yarn dlx`, `bunx`, global installs (`-g`),
  package-manager built-in commands, and workspace-targeted commands
  (`--filter`, `-F`, `-r`, `--recursive`, `-w`, `--workspace`, `--workspaces`,
  `--ws`, `-ws`, `-C`, `--dir`, `--prefix`, `--cwd`): those are unchecked with
  a reason.
- Scripts aimed at another directory are workspace-scoped and unchecked with
  the same reason: after a `cd` or `pushd` earlier on the line or in the same
  fenced block, under a heading that names a directory, or near a phrase such
  as "from within a package directory" (rules in D18). "From the root" is not
  a scope: root scripts are checked.
- Path and script claims from instruction files the walk found under a
  `template`, `templates`, `fixture`, `fixtures`, `example` or `examples`
  directory are unchecked (`template-file`), unless the file is a config
  `include` or a file argument (D18).
- Make targets: a target the Makefile does not list is unchecked, not wrong,
  if the Makefile has `include` lines, pattern rules or computed target
  names. A listed target still passes.
- Fenced blocks whose info string is not a shell (`sh`, `bash`, `zsh`, `shell`,
  `console`, `shell-session`, `ps1`, `powershell`, `cmd`, or empty) are skipped
  for commands.
- `<!-- lomet: ignore -->` suppresses all claims on the next non-blank line;
  `<!-- lomet: ignore-file -->` anywhere suppresses the file.

## 7. Checks

All checks implement one interface:

```ts
interface Check {
  id: CheckId;
  claimKinds: readonly ClaimKind[];
  run(claims: readonly Claim[], reality: RepoReality, ctx: CheckContext): Result[];
}
```

`CheckContext` holds `today` (ISO date, injectable), config, the list of
instruction files, and three callbacks the caller implements over safe-fs:
`pathExists`, `listChildDirs` and `listChildren`. Checks are registered in
`src/checks/index.ts`; config can disable any check by id.

| Check id | Source of truth | wrong when | unchecked when |
|---|---|---|---|
| `node-version` | `.nvmrc`, `.node-version`, `package.json` `engines.node`, `volta.node` | claimed major differs from a pinned major, or is below the `engines` minimum | no source, or source is an alias (`lts/*`, `node`, `latest`) |
| `go-version` | `go.mod` `go` and `toolchain` | claimed `major.minor` differs from `go` directive | no `go.mod` |
| `package-manager` | lockfiles, `packageManager` field | the line uses a different manager than the repo | no `package.json`, or several lockfiles disagree |
| `script` | every `package.json` `scripts` from the instruction file's directory up to the root; passes if any defines the name (evidence names the nearest that does) | no `package.json` on the way up defines the name (evidence names the nearest `package.json`) | workspace-scoped (flags, `cd`, scope hints), no `package.json`, a `package.json` on the way up cannot be read, template file |
| `make-target` | root or nearest `Makefile` / `makefile` / `GNUmakefile` | target not defined | target not listed and includes, pattern rules or computed names present; no Makefile |
| `path` | the file system (via safe-fs, `lstat` only) | path does not exist (after the D18 ancestor fallback for code spans) | resolves outside root, missing and gitignored, template file |
| `conflict` | other instruction files | two files state different values for the same subject (Node.js major, Go minor, package manager, tool major) **and** the repo has no source of truth for that subject | n/a |
| `expiry` | annotations and config | expiry date is before today | n/a |

`expiry` yields `warn` when the date is within `expiry.warn_days` (default 14).
Every other check yields `pass` for a claim it confirmed.

One more check id, `instruction-file`, is not a claim check and cannot be turned
off: an instruction file found by the walk or a config `include` that cannot be
read (missing, too large, unreadable, outside the root) is one `unchecked`
result at line 1. A file named as a CLI argument that cannot be read is exit 2.

The conflict check only runs where reality is silent, so one stale line is
never reported twice (once as wrong against the repo and again as a conflict).

## 8. Expiry annotations

Inline HTML comments, invisible in rendered markdown:

```md
- Deploys go through the staging cluster. <!-- lomet: expires 2026-12-31 -->

<!-- lomet: verified 2026-11-01 -->
- The public API rate limit is 600 requests per minute.

<!-- lomet: verified 2026-11-01 ttl=30d -->
- On-call rotation is in #ops-oncall.
```

- A trailing comment applies to its own line; a comment alone on a line applies
  to the next non-blank line. The result is reported on the fact line.
- `expires YYYY-MM-DD` sets the date directly.
- `verified YYYY-MM-DD` sets expiry to verified + `ttl` (annotation `ttl=Nd`,
  else `expiry.verified_ttl_days`, default 90).
- Malformed directives (bad date, unknown verb) are `unchecked` with a reason,
  never silently ignored.
- Dates are calendar dates compared in UTC; `--today` overrides today for
  reproducible CI.

## 9. Configuration (`lomet.yaml`)

```yaml
version: 1
include: []            # extra instruction files (repo-relative); also opts a
                       # template, fixture or example file into checking (D18)
ignore: []             # repo-relative paths or simple globs (*, **) to skip
expiry:
  warn_days: 14
  verified_ttl_days: 90
checks:                # every check is on by default
  node-version: true
  go-version: true
  package-manager: true
  script: true
  make-target: true
  path: true
  conflict: true
  expiry: true
```

Strict validation: unknown keys, wrong types, numbers out of range
(`warn_days` 0 to 365, `verified_ttl_days` 1 to 3650), absolute or `..`
paths are configuration errors (exit 2, message names the key). The YAML
parser runs with `maxAliasCount: 0` and a 64 KiB size cap; no custom tags.

## 10. Output

Three renderers over the same `Report`:
- `text` (default): human output, laid out as below.
- `json`: versioned machine output, schema in `schema/lomet-check.v1.schema.json`,
  documented in `docs/json-output.md`. `schemaVersion` changes only on breaking
  changes; new optional fields do not bump it.
- `github`: `text` result lines plus workflow commands
  (`::error file=…,line=…,title=lomet::…` for wrong, `::warning …` for warn).
  Selected automatically when `GITHUB_ACTIONS=true` and `--format` is not given.
  Property and message values are escaped per the Actions spec
  (`%`→`%25`, `\r`→`%0D`, `\n`→`%0A`, and `:`/`,` in properties).
  The text lines sit between `::stop-commands::<token>` and `::<token>::`,
  where the token is the SHA-256 hash of those lines. The runner then reads
  no workflow command in them, so a repo path such as
  `x/##[stop-commands]tok/AGENTS.md` or `::add-mask::x/AGENTS.md` cannot
  issue one. The text cannot hold its own hash, so it cannot end the block.
  When `GITHUB_ACTIONS=true`, a `lomet check` error on stderr sits in the
  same kind of block, in every format: the runner reads stderr too, and the
  error can quote a config key or a path from the repo. An explicit
  `--format text` there gets the same block on stdout. An explicit
  `--format json` there writes every `#` as `\u0023`, which parses to the
  same value, so no `##[cmd]` is left; no line of the pretty-printed JSON
  can start with `::`, since each starts with a quote, bracket, brace,
  digit or literal after its indent. The cause that `LOMET_DEBUG=1` adds to
  an internal error is not wrapped.

Text layout (piped, from `docs/samples/check-mixed.txt`):
```
lomet check is experimental. Some lines it flags may still be correct.
AGENTS.md
!  line 3 is out of date: says Node 18, .nvmrc says 20
!  line 4 is out of date: src/old-helpers.ts does not exist
?  line 5 expires in 3 days
?  line 8 expires in 1 day
-  line 9 not checked: no go.mod

Tenu spotted 2 stale facts and 2 expiring soon, and could not check 1.
```
- Text output starts with the experimental line (D20), except with `--quiet`
  or when there is nothing else to print. GitHub output wraps that text
  between a `::stop-commands::` line and the line that turns commands back
  on, and prints neither when there is no text. JSON never carries the
  experimental line.
- Results are grouped by file (file header only when there are results to show),
  sorted by line. Pass results are folded into one count line unless `--verbose`.
- Symbol column is 3 cells wide in both Unicode and ASCII sets (`ok` + 1 space).
- Colors and symbols come only from `output/tokens.ts`. Color depth: truecolor if
  `COLORTERM` is `truecolor`/`24bit`, 256 if `TERM` contains `256color`, else 16.
- Color is off when `NO_COLOR` is set and non-empty, when stdout is not a TTY,
  or with `--color=never`. `--color=always` forces it on and wins over
  NO_COLOR, since it is an explicit flag. Turning color off does not turn
  emphasis off: on a TTY with color disabled (NO_COLOR or `--color=never`),
  bold (`ESC[1m` ... `ESC[0m`) is kept on file headers and markers, and no
  color code is written. A pipe gets no escape sequence at all, and JSON never
  does.
- Theme: `--theme` / `LOMET_THEME`, then `COLORFGBG` (background 7 or 15 means
  light), then an OSC 11 query on a POSIX TTY (see D13), then dark.
- ASCII symbols when `--no-unicode`, or when the locale (`LC_ALL`, `LC_CTYPE`,
  `LANG`, first non-empty wins) is set and is not UTF-8. On Windows with no locale,
  Unicode only under Windows Terminal (`WT_SESSION`) or VS Code (`TERM_PROGRAM=vscode`).
- Tenu appears only in the summary line and in `lomet init`, and in the mascot
  art in interactive mode (stdout is a TTY, not CI, not `--quiet`). Never in
  `--quiet`, CI (`CI` set and not `false`, or `GITHUB_ACTIONS=true`), JSON,
  or annotations.
- stdout carries results; stderr carries tool errors only.

Samples: `docs/samples/` holds real `lomet check` output for seven test
fixtures with `--today 2026-11-20`, piped (`check-<name>.txt`) and as shown
on a TTY under NO_COLOR (`check-<name>-interactive.txt`). Regenerate them
with `npm run build && node scripts/samples.mjs`; `test/e2e/check.test.ts`
and `test/unit/cli/a11y.test.ts` fail when they drift.

Tokens: `src/output/tokens.json` is a copy of the brand tokens file. That file
is kept with the brand assets, outside this repo, so CI cannot read it.
Maintainers only: the brand file is private, so contributors cannot run
`npm run tokens:sync`. `npm run tokens:sync -- <path>` validates the brand
file against the expected shape: status keys `wrong`, `warn`, `pass`,
`unchecked` with `hex`, `hexLight`, `ansi256`, `ansi256Light`, `ansi16`,
`unicode`, `ascii`; `layout.markerColumnWidth` and
`layout.blankLineBeforeSummary`; extra keys allowed. It then copies the file without its `tenu` group and `notes.tenu`.
`tokens.ts` imports the JSON and exposes typed accessors. The Tenu colors and
the Tenu art are brand, not Apache-2.0 (LICENSE-BRAND), and live in
`src/brand/tenu.ts`, which is changed by hand (D17). The light theme uses
`hexLight` and `ansi256Light`, and for mascot colors also `ansi16Light` when
set.

## 11. Exit codes

| Code | Meaning |
|---|---|
| 0 | every checked fact passed, or only `warn` / `unchecked` results |
| 1 | at least one `wrong`; or `--strict` and at least one `warn` or `unchecked` |
| 2 | the tool could not run: bad usage, bad config, root not readable, explicit file argument missing |

An unreadable instruction file found during discovery is an `unchecked` result,
not exit 2; only problems the user asked for directly (argv, config, root) are fatal.

## 12. CLI surface of `lomet check` and `lomet init`

```
lomet check [path...] [--format text|json|github] [--quiet] [--strict]
            [--verbose] [--color auto|always|never] [--no-color]
            [--no-unicode] [--theme dark|light] [--config <file>]
            [--today YYYY-MM-DD]
lomet init [--force]
lomet [command] --help | -h
lomet [command] --version | -v
```

See section 15 for the decisions behind this surface. The other commands
(`lomet install`, `lomet mcp`, `lomet remember` and the rest) are in
[memory-design.md](./memory-design.md) and `lomet --help`.

## 13. Threat model

Lomet runs on untrusted repositories (pull requests from strangers, in CI).

| Threat | Mitigation |
|---|---|
| Code execution via repo content | Never `eval`, `require`/`import` repo files, spawn processes, or shell out. `package.json` is parsed with `JSON.parse`; YAML with no custom tags. Lint bans `child_process`, `vm`, `eval`, `Function`, and modules that open sockets or start threads. One exception: `src/cli/console-reader.ts` starts a worker thread that runs Lomet's own bundle, never repository code, to read typed answers from a Windows console as UTF-16 while the CLI waits synchronously. |
| Reading outside the repo | All reads go through `safe-fs`: path normalized, `realpath` of the target must be inside `realpath(root)`; symlinks are resolved and rejected if they escape; `..` segments rejected before resolution. |
| Resource exhaustion | Per-file cap 1 MiB, config cap 64 KiB, line cap 4 000 chars, file count and walk caps (section 5), YAML aliases disabled. |
| ReDoS | Linear regexes only, adversarial-input tests per extractor, no regex built from repo or config input (globs use a hand-written matcher). |
| Terminal injection | Every repo-derived string is stripped of C0/C1 control characters and ANSI escapes before printing. |
| Workflow-command injection in Actions | Annotation values escaped; repo-derived text cannot start a new line or inject `::` commands. |
| Supply chain | Zero runtime dependencies in the published package (YAML parser bundled at build time). Lockfile committed, `npm ci --ignore-scripts` and `npm audit signatures` in CI and in the release workflow, Dependabot, pinned action SHAs. The release workflow checks that a `v<major>.<minor>.<patch>` tag is on a commit of `main` and matches `package.json`, with least-privilege permissions per job. It runs from the tagged commit, so the checks stop mistakes; against someone who can push a tag, the protection is GitHub and npm settings: a `v*` tag ruleset, the protected `npm` environment (required reviewers, version tags only) and npm trusted publishing bound to it. The package is published with npm provenance, through npm trusted publishing once that is registered. `lomet.mcpb` is built in the release workflow with a SHA-256 file and a build attestation; it is not code-signed ([releasing.md](./releasing.md)). |
| Secrets in this repo | gitleaks in a pre-commit hook and in CI. |
| Network | None in v0.1. No telemetry. |

## 14. Testing

- Unit tests per module with in-memory inputs (vitest).
- Fixture repos in `test/fixtures/<name>/`, most with an `expected.json`
  (`path-escape` and `symlink-alias` get their symlinks from the test, which
  states the expected output itself; `claude-code` holds transcripts, not a
  repo), run through the real built CLI (`dist/cli.js`) as a child process:
  exit codes, NO_COLOR, non-TTY, `--color=always`, `--no-unicode`, `--quiet`, CI env,
  `--format json` validated against the schema with Ajv, GitHub annotations.
- Coverage gate: 90% lines/branches/functions/statements on `src/**`
  except `src/cli/main.ts` (exercised by end-to-end tests in a child process)
  and `src/version.ts` (a constant esbuild or vitest fills in).

## 15. Decisions

This table is the single reference for `lomet check`, `lomet init` and the
output rules every command shares. Other documents (README, help copy, site)
must match it. Change a decision here first. The other commands follow
[memory-design.md](./memory-design.md), which extends this table.

| # | Topic | Decision |
|---|---|---|
| D1 | Path arguments | `lomet check [path...]` takes zero or more files or directories. With none, it checks the whole root. A directory argument limits discovery to that subtree; a file argument is checked even if it is not a known instruction file name. Every path must resolve inside the root; a path outside the root or missing is a tool error (exit 2). |
| D2 | Root | The root is the nearest ancestor of the current directory that contains `.git` (directory or file); if none, the current directory. Paths in output are relative to it. |
| D3 | `lomet.yaml` | Optional. It is looked up at the root only (or given with `--config`). Without it, defaults apply; `lomet check` never fails because the file is missing. A `--config` path that does not exist is exit 2. Syntax in section 9; `version: 1` is required when the file exists. |
| D4 | `lomet init` | Writes `lomet.yaml` at the root with the defaults and comments. Never overwrites: if the file exists, prints an error to stderr and exits 2. `--force` overwrites. |
| D5 | Help and version | `--help`/`-h` and `--version`/`-v` work on `lomet`, `lomet check` and `lomet init`; output goes to stdout; exit 0. `lomet` alone prints top-level help, exit 0. `--version` prints the bare version (`0.1.0`). |
| D6 | Usage errors | Unknown command, unknown flag, missing or invalid flag value: one `lomet:` line plus one action line on stderr, exit 2. |
| D7 | JSON output | `--format json` prints one JSON document to stdout that conforms to `schema/lomet-check.v1.schema.json`. `schemaVersion` is an integer, `1` for this release. Adding optional fields is not breaking; removing or renaming a field, or changing a type or enum meaning, bumps `schemaVersion`. The schema `$id` is `https://lomet.dev/schema/check/v1.json`. JSON output is never colored and never contains Tenu. |
| D8 | GitHub annotations | `--format github`, or automatic when `GITHUB_ACTIONS=true` and no `--format`: wrong results emit `::error`, warn results emit `::warning`, each with `file` and `line`. Unchecked results do not emit annotations. |
| D9 | `--color` | `auto` (default), `always`, `never`. `--no-color` equals `--color=never`. `NO_COLOR` (non-empty) disables color under `auto`; an explicit `--color=always` wins. On a TTY the disabled state keeps bold; a pipe has no SGR. |
| D10 | Pass lines | Default text output folds passes into one count line (`✓  14 facts checked, all current` when everything passed, `✓  N facts current` otherwise). `--verbose` lists each passing line. |
| D11 | File names in result lines | Text output groups results under a file header line, so each result line keeps the spec form `line N ...` and still names its file. |
| D12 | Messages | Every user-visible string is in `src/messages.ts`; a maintainer reviews changes to it before they reach `main`. |
| D13 | Theme | Dark palette (`hex`, `ansi256`) by default. Precedence: `--theme` over `LOMET_THEME` over `COLORFGBG` (background index 7 or 15 means light) over an OSC 11 query over dark. OSC 11 runs only when stdin and stdout are TTYs, color is on, no earlier source applied, this is not CI, `TERM` is not `dumb`, and the platform is not Windows. The query is `ESC]11;?ESC\\` (BEL-terminated replies are also accepted), read in raw mode with a 100 ms timeout; the terminal mode is always restored. Relative luminance above 0.5 means light. A timeout or a bad reply leaves the default dark. |
| D14 | Wrapping | Help text wraps at min(terminal columns, 80). Piped output, `--quiet`, JSON and CI keep each result on one unwrapped line, so facts stay grep-able. In an interactive TTY, if the longest rendered line (marker plus text, or a header or summary) plus the mascot column would exceed `process.stdout.columns`, Tenu is dropped and the report is flush left. If a line still does not fit, it is wrapped at spaces using display width (SGR stripped, wide characters count as 2). Result lines hang at the 3-column marker. A word longer than the width is broken after the `/` nearest the edge, or at the edge if it has no `/`; continuation lines keep the 3-column hanging indent. |
| D15 | Unchecked look | Unchecked lines use the `unchecked` token color (not SGR dim, which many terminals ignore) and the `-` symbol. The interactive mascot uses the base pose with a `-` antenna tip. |
| D16 | Unchecked meaning in v0.1 | v0.1 is offline, so "unchecked" never means a source was unreachable. It means the repo has nothing to compare the claim against (for example a Node.js version claim with no `.nvmrc`, `.node-version` or `engines.node`), or the claim is outside what Lomet can verify safely (workspace-scoped command, path outside the root, malformed annotation). Each unchecked line names its reason. Summary copy: unchecked only `Tenu could not check 1 fact.` / `... 2 facts.`; stale plus unchecked `Tenu spotted 3 stale facts and could not check 2.` / `Tenu spotted 1 stale fact and could not check 1.` Singular and plural follow each count independently. |
| D17 | Tokens | `src/output/tokens.json` is a vendored copy of the brand tokens file (not in this repo), refreshed only through `npm run tokens:sync`, which leaves out the brand file's `tenu` group; `tokens.ts` holds no color values. Mascot colors (body, belly, outline, ink) are brand (LICENSE-BRAND) and live with the Tenu art in `src/brand/tenu.ts`, changed by hand. On light, `outline` uses `ansi16Light`. |
| D18 | Monorepo and template false positives | Five rules, each preferring "not checked" or a wider lookup over a false "wrong". See [D18 below](#d18-monorepo-and-template-false-positives). |
| D19 | Precision pass | Nine rules that remove false "wrong" results, each gated on a private set of 20 real repositories. See [D19 below](#d19-precision-pass). |
| D20 | Experimental line | The line is `lomet check is experimental. Some lines it flags may still be correct.` It is the first line of `text` and `github` output, plain (no color, no bold), in CI too. In interactive mode it sits above Tenu at full width, so it never decides whether Tenu fits (D14); it wraps at spaces only when the terminal is narrower than the line. Piped output never wraps it. It is never printed on its own: a run with nothing else to print stays empty. `--quiet` leaves it out, because `--quiet` prints only per-line results. `json` output never contains it. |

### D18. Monorepo and template false positives

Five rules, each preferring "not checked" or a wider lookup over a false
"wrong".

1. **Scripts up the tree.** A script claim passes if any `package.json` from
   the instruction file's directory up to the root defines it, nearest first;
   the evidence names the file that defines it. It is wrong only when none
   does, and the evidence then names the nearest `package.json`. If none
   defines it and one on the way up cannot be read, it is unchecked
   (`package-json-invalid`).
2. **Directory-scoped commands.** The extractor (pure, no disk) marks a
   script claim workspace-scoped (unchecked, `workspace-scoped-command`) when
   any of these hold:
   - (a) a `cd` or `pushd` command comes earlier on the same line or earlier
     in the same fenced block;
   - (b) the nearest preceding ATX heading of any level has an inline code
     span, and either a span contains `/` or the heading text outside its
     spans has the word `directory`, `folder`, `package` or `workspace` (a
     heading without a code span, such as `# Web package`, is not a scope);
   - (c) a scope phrase appears on the claim's line or in the 3 non-blank
     lines before it, not crossing a heading.

   For a fenced command only `#` comments of that block count (whole-line or
   trailing ` # ...`), plus the 3 non-blank lines before the fence opened,
   which then cover the whole block. The phrase is matched over the
   lowercase words of one clause (clauses end at `, ; : ( ) |` and at
   `. ! ?` before a space), without a regex: `from|inside|within|in`, then 0
   to 5 words, then `directory|folder|dir|package|project|workspace|crate` or
   a plural. It is not a scope when the word before the noun is `root`,
   `this`, `repo`, `repository` or `level`, or the word after it is `root`,
   `json`, `manager`, `lock` or `lockfile`. So "from the repo root", "from
   the root", "from the project root", "in this directory" and "in the
   package.json" are not scopes, and root scripts stay checked. Linear: one
   pass over the lines, at most six words of look-ahead per preposition.
3. **Paths that leave out a prefix.** A code span path that does not start
   with `./` or `../`, and is found neither next to the instruction file nor
   at the root, is also probed, nearest first, under every ancestor directory
   `a` of the file up to the root as `a/<path>`, `a/src/<path>` and
   `a/lib/<path>` (at most 20 ancestors, so at most 60 probes). If one exists
   the claim passes and the evidence names it. Only the strict lookup decides
   between wrong and unchecked, so a fallback probe can confirm a path but
   never excuse one; the wrong evidence is unchanged. Markdown link targets
   keep strict resolution, because a renderer resolves them strictly.
4. **Nested `.gitignore`.** The `.gitignore` in every directory from a
   candidate's resolution base (the file's directory, or the root) up to the
   root is read through safe-fs (256 KiB cap each). Patterns are anchored to
   the directory that holds the file; leading `/`, trailing `/`, `*`, `**`
   and `!` work as before; files are applied from the root down, so a deeper
   file and a later line win. A trailing-slash pattern matches the claimed
   path itself only when the claim was written with a trailing slash. The
   unchecked evidence names the deciding `.gitignore`.
5. **Template files.** An instruction file found by the walk under a
   directory segment named exactly `template`, `templates`, `fixture`,
   `fixtures`, `example` or `examples` (case-sensitive; the file name itself
   does not count) describes another project. Discovery still lists it in
   `files`, but its path and script claims are unchecked with reason
   `template-file`; its other claims are checked as usual. A file listed in
   config `include` or named as a file argument on the command line is
   checked normally; a directory argument does not opt in the files under
   it.

### D19. Precision pass

Rules that remove false "wrong" results. Each was gated on a regression run
over 20 real repositories, kept private and not in this repository, in
which every truly stale result stays `wrong`.

1. **Whitelist `.gitignore`.** A `.gitignore` with a catch-all line (`*`,
   `/*`, `**`) says what to track, not what is generated, so it is no
   evidence for `gitignored-path`.
2. **One result per path claim.** The path check sets a claim key, so two
   paths on one line get two results; only identical claim text merges.
   Other checks keep one result per line.
3. **Child probe.** After the strict and ancestor lookups fail, a code span
   path that does not start with `./` or `../` is probed as
   `<d>/<child>/<path>` and `<d>/<child>/src/<path>` for every directory
   `<child>` directly inside the instruction file's directory `<d>`
   (symlinked directories, `.git` and `node_modules` skipped; a directory
   with more than 256 children is not searched; listings are cached per
   run). Link targets keep strict resolution.
4. **Package hints.** A code span path whose first segment is `src`, `tests`
   or `docs` is also looked up under a package or directory named in the
   same list item or paragraph, the parent list item, the nearest ATX
   heading above, or a `cd`/`--filter`/`-F` in the three lines before it. A
   hint is a directory path, a directory suffix, or a `package.json` `name`;
   ancestors of a nested hint are tried. At most 256 hints are taken from
   each of these places, so a very long list stays linear.
5. **`.mdc` globs.** For a Cursor `.mdc` rule file, the literal directory
   prefix of each `globs:` entry in its frontmatter (inline, bracketed or
   block list; at most 8) is an extra scope directory: the path is looked up
   there and in its children, after the file's own directory and the root.
6. **Not claims, so not wrong.** After every lookup fails, a missing path is
   unchecked rather than wrong when: its text has a placeholder segment
   (`YYYY`, `Your` plus a capital, or a base name of `foo`, `bar`, `baz`,
   `qux`; `placeholder`); the line says it is a branch name
   (`branch-name`); or another sentence on the line writes the same file
   right after `no`, `without` or `not have` (`negation`). Messages:
   `path is a placeholder`, `looks like a branch name`,
   `text does not say the path exists`.
7. **Bin commands.** A script claim that no `package.json` up the tree
   defines, but whose name is a dependency, devDependency,
   optionalDependency or peerDependency in one of them (`yarn nx`,
   `pnpm turbo`), is unchecked with `bin-command`
   (`command comes from a dependency`). A real script of that name still
   passes.
8. **Generated-from scope.** If the first 10 lines of an instruction file
   (frontmatter, an HTML comment, or prose) say `Generated from` a path, and
   that file exists, its directory is an extra scope, same as a `globs:`
   prefix. A missing source file changes nothing.
9. **Unique suffix under a scope.** After every other lookup fails, a code
   span path that contains `/` and does not start with `./` or `../` passes
   when exactly one file or directory under a non-root scope ends with that
   path. Scopes are the instruction file's directory, `globs:` prefixes,
   Generated-from directories, and package-hint directories; the repo root
   is never searched. The walk skips `.git`, `node_modules`, symlinks and
   gitignored entries, lists at most 256 children per directory, and stops
   after 16 levels or 4096 directories. More than one match, or a truncated
   walk, leaves the current outcome.
