# Security policy

## Supported versions

Lomet is an early release. Security fixes go into the next release; only
the latest release is supported.

## Reporting a vulnerability

Do not open a public issue for a security problem. Report it privately with
GitHub's private vulnerability reporting: on this repository, open the
Security tab and choose "Report a vulnerability".

Include the Lomet version (`lomet --version`), your OS and Node.js version,
the command you ran, and the smallest steps, repository or memory that
reproduce the problem. Do not include real secrets or real memory content. We
aim to acknowledge reports within three working days and will tell you when a
fix is out. We are glad to credit you unless you ask us not to.

## What Lomet promises

### The memory

How projects are kept apart, and the rules for secret projects, are explained
in [docs/security.md](docs/security.md). In short:

- Everything stays in one folder on your computer (`~/.lomet`). Lomet has no
  server, no account, no telemetry and no network code in `src/`.
- An AI working in a project sees Me and that project only, never another
  project's cards. A secret project's cards never reach an AI working
  anywhere else, and no lessons come out of it.
- Only cards with status `current` reach an AI. Lomet never gives pending,
  paused, rejected or other cards to the AI.
- No MCP tool approves, pins or deletes a card. In the terminal, those
  changes, and the others that raise trust, need a person at the keyboard
  and a random code typed back from the screen. The details are in
  [docs/security.md](docs/security.md#what-only-a-person-can-do).
- The keyboard check and the code are not proof that a person typed. An AI
  that runs shell commands in a real terminal, or opens a pseudo terminal
  with a script, can read the code and type it with extra work. The code
  makes that harder and visible (the change is marked in the change log, and
  for a card in Me the markdown view's log says "code typed"), not
  impossible.
- An AI that can run commands can still save a card with `lomet remember`,
  for example words from a secret project copied into Me. Lomet marks such a
  card as added by AI, shows it to AIs as unconfirmed, and `lomet now`
  counts it. It does not block it.

The project separation has not been independently audited yet. Cards sent to
an AI reach that AI's provider. Lomet's separation decides what Lomet gives an
AI; it is not a sandbox against an AI that can run commands as you.

Each of these is a security bug: making a card reach an AI it should not,
getting around a keyboard check or a typed code without a terminal (for
example from a pipe, an argument or an environment variable), or making
Lomet change or delete memory without the user. Driving a real terminal and
typing the code shown is a known limit (see above). Report a security bug
privately, as described at the top of this page.

### `lomet check`

`lomet check` reads files in a repository you point it at and treats every
one of them as untrusted input. The threat model is in
`docs/architecture.md` section 13. In short, it:

- never executes code, spawns processes, or evaluates anything from the repository;
- makes no network requests;
- never reads outside the repository root, including through symlinks;
- caps file sizes, file counts, and walk depth;
- cuts each line of an instruction file to 4,000 characters before it
  matches patterns on it, so the work per line is bounded;
- strips terminal control sequences from repository text before printing it,
  and escapes GitHub Actions workflow commands.

A way to break any of these is a security bug. Report it privately, as
described above.

### Releases

Before it publishes, the release workflow
checks that the version tag is on a commit of `main` and matches
`package.json`. GitHub runs the workflow file of the tagged commit, so these
checks stop mistakes, not someone who can push a tag: that person can tag a
commit whose workflow skips them. What stops that person is settings on
GitHub and npm, not files: a tag ruleset that lets only maintainers push `v*`
tags, an `npm` environment that needs a reviewer and takes only version
tags, and npm trusted publishing bound to that environment. Each npm release
carries npm provenance. `lomet.mcpb`, the Claude Desktop bundle, is
built in the same workflow and attached to the GitHub release with a SHA-256
file and a GitHub build attestation. It is not code-signed. How to check it:
[docs/install-claude-desktop.md](docs/install-claude-desktop.md#check-the-file).
How a release is made, and its limits: [docs/releasing.md](docs/releasing.md).
