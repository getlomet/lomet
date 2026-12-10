# Contributing to Lomet

Thanks for your interest. Lomet is young and maintained by one person, so
open an issue to talk about a change before you send a large pull request.
Bug reports with a small way to reproduce them are always welcome.

Follow the [Code of Conduct](CODE_OF_CONDUCT.md). For a security problem, do
not open an issue; see [SECURITY.md](SECURITY.md).

## Development

Requirements: Node.js 22.16 or newer, npm,
[gitleaks](https://github.com/gitleaks/gitleaks) for the pre-commit hook, and
Python 3 on macOS and Linux (the terminal tests use its `pty` module).

```sh
npm ci
npm run check   # everything CI runs
```

A change is ready when `npm run check` passes. It runs, in order: Prettier,
ESLint, `tsc`, the build, the license gate and license report check, the
tests with a 90% coverage gate, and the timing tests.

A test that bounds wall time goes in a file named `*.timing.test.ts`.
`npm test` and the coverage run leave these out; `npm run test:timing` runs
them alone, one file at a time, so a loaded machine does not fail them.

Run `npm run hooks` once after cloning. It sets `core.hooksPath` to
`.githooks`, whose pre-commit hook runs gitleaks on your staged changes.
CI runs gitleaks on the full history too.

Read [docs/architecture.md](docs/architecture.md) before changing behavior,
and [docs/memory-design.md](docs/memory-design.md) for the memory. The code
rules are in [CLAUDE.md](CLAUDE.md). It is written for coding agents, and the
same rules apply to people, except the one that keeps agents from
committing. In short:

- Strict TypeScript; expected failures are values, not exceptions.
- Every user-visible string lives in `src/messages.ts` and follows
  [docs/voice.md](docs/voice.md). New output gets exact-string tests under
  `NO_COLOR` and without a TTY.
- `src/` never uses the network, `child_process`, `eval` or `vm`, and only a
  few named modules touch the disk.
- AI-facing output only ever carries cards with status `current`.

Commit messages follow the history: a type and an optional area, then a
short summary in plain words, such as `fix(cli): ...` or `docs(readme): ...`.
Keep each commit to one change.

The website in `site/` is plain HTML and CSS with no build step.
`npm run site` serves it on your computer only, at `http://127.0.0.1:4173/`.

## Rules

- No new runtime dependencies. New dev dependencies need a one-line reason in
  the pull request and a license review: the license gate
  (`scripts/check-licenses.mjs`) fails on anything outside the allowlist, on
  GPL, LGPL and AGPL, and on packages with no clear license. After changing
  dependencies, run `npm run licenses:report` and commit
  `docs/third-party-licenses.md`.
- Do not copy code from other projects. If something is derived from an
  external source, say so in the pull request and record it in
  `THIRD_PARTY_NOTICES.md` with its license.
- Test fixtures must be synthetic text written for this project, not content
  copied from real repositories or real conversations.
- Never commit secrets, tokens, credentials or eval datasets
  (`eval/data/` is ignored).

## Developer Certificate of Origin

Lomet uses the [Developer Certificate of Origin 1.1](https://developercertificate.org/)
(DCO). There is no CLA. Every commit must carry a `Signed-off-by` line that
matches the commit author, which `git commit -s` adds. By signing off you
certify that you wrote the change or otherwise have the right to submit it
under the Apache License 2.0.

## License

By contributing you agree that your contributions are licensed under the
Apache License 2.0 (see [LICENSE](LICENSE)). The license does not grant
rights to the Lomet name, logo, wordmark, favicon, the mascot Tenu or the
brand colors, which are all rights reserved (see
[LICENSE-BRAND](LICENSE-BRAND), which lists where they are). Do not add Tenu
art or a brand color anywhere else; `test/e2e/brand.test.ts` fails if you
do.
