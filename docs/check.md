<!-- SPDX-License-Identifier: Apache-2.0 -->

# The fact checker: `lomet check` and `lomet init`

Run `lomet check` in a repository. It checks the facts in AI instruction
files against the repository. It is experimental, and it is separate from
the memory: it reads no memory and writes none. It runs offline and never
runs anything from the repository.

It reads `AGENTS.md`, `CLAUDE.md` and `GEMINI.md` at any depth,
`.cursorrules`, `.windsurfrules` and `.github/copilot-instructions.md` at
the root, `.cursor/rules/**/*.mdc` and `.md`, and
`.github/instructions/**/*.instructions.md`.

| Check             | A claim is out of date when                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| `node-version`    | it names a Node version that `.nvmrc`, `.node-version`, `engines.node` or `volta.node` rules out |
| `go-version`      | it names a Go version that `go.mod` does not use                                                 |
| `package-manager` | it says npm, pnpm, yarn or bun, but the lockfiles or `packageManager` say another                |
| `script`          | it runs a script that `package.json` does not define                                             |
| `make-target`     | it runs a `make` target that the `Makefile` does not define                                      |
| `path`            | it names a file or folder that does not exist                                                    |
| `conflict`        | two instruction files disagree on a subject the repository cannot settle                         |
| `expiry`          | its expiry annotation has passed                                                                 |

A claim Lomet cannot judge is reported as not checked, never as passing.

The `path` check asks the file system, so letter case counts only where the
file system counts it. On the default macOS and Windows file systems
`src/Foo.ts` passes when the file is `src/foo.ts`; on Linux, as in most CI
runners, the same line is out of date.

```text
lomet check is experimental. Some lines it flags may still be correct.
AGENTS.md
!  line 3 is out of date: says Node 18, .nvmrc says 20
!  line 4 is out of date: src/old-helpers.ts does not exist
?  line 5 expires in 3 days
?  line 8 expires in 1 day
-  line 9 not checked: no go.mod

Tenu spotted 2 stale facts and 2 expiring soon, and could not check 1.
```

`!` is out of date, `?` is expiring soon, `✓` is current (`ok` with
`--no-unicode`) and `-` is not checked. Tenu is Lomet's mascot; it appears
only in this summary line and in the `lomet init` welcome. The summary line
is left out with `--quiet` and in CI.

- `lomet init` writes a `lomet.yaml` with the defaults. It never overwrites
  one unless you pass `--force`. `lomet.yaml` is optional; it holds
  `version`, `include`, `ignore`, `expiry.warn_days` (default 14),
  `expiry.verified_ttl_days` (default 90) and `checks`, one switch per check.
- Expiry annotations are HTML comments next to a fact:
  `<!-- lomet: expires 2026-12-31 -->`, or
  `<!-- lomet: verified 2026-11-01 ttl=30d -->`. `<!-- lomet: ignore -->`
  alone on a line skips the next non-blank line, and
  `<!-- lomet: ignore-file -->` skips the whole file.
- Exit codes: 0 when all facts are current, or only expiring or unchecked;
  1 when a fact is out of date (with `--strict`, also expiring or unchecked);
  2 when the tool could not run.
- `--format json` follows
  [`schema/lomet-check.v1.schema.json`](../schema/lomet-check.v1.schema.json),
  described in [`json-output.md`](json-output.md). On GitHub
  Actions the default is `--format github`: the text output, after a
  `::stop-commands::` line and before the line that turns commands back on,
  so the runner reads no command in it; then an `::error` or `::warning`
  workflow command for each out-of-date or expiring fact. When Lomet cannot
  run there, in any format, its error on stderr sits between the same kind
  of lines, since the error can quote a config key or path from the repo.
  An explicit `--format text` on GitHub Actions gets the same lines around
  its output, and they stay in the file when you save that output or add it
  to the step summary. `--format json` there writes each `#` as `\u0023`,
  which parses to the same value. The details that `LOMET_DEBUG=1` adds to
  an internal error are not wrapped.

Run `lomet check --help` for every flag. The design contract is
[`architecture.md`](./architecture.md).

Every false-positive exclusion is listed in `architecture.md` section 6, and
each has a test.
