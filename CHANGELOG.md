# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-11

### Added

- A local memory for AI tools. Lomet keeps short memory cards (a fact, a
  preference, an event or a rule) in one SQLite database in `~/.lomet`
  (`%USERPROFILE%\.lomet` on Windows). It has no server, no account and no
  network code, and needs Node.js 22.16 or newer.
- Two layers, Me and Project. `lomet project` makes a project for a folder,
  and an AI working there sees Me and that project only. A project can be
  secret: its cards never go to Me or to an AI in another project. A
  project's private words, such as a client's name, are kept out of the
  lessons it gives to Me.
- `lomet mcp`, a stdio MCP server with six tools: `brain_remember`,
  `brain_recall`, `brain_expand`, `brain_correct`, `brain_forget` and
  `brain_propose_lesson`. None of them can approve, pin or delete a card.
- Two Claude Code hooks. At session start and after compaction, Lomet sends
  your approved pinned rules. On each prompt, it keeps the prompt for 24
  hours so it can check what an AI says you said. `lomet install claude-code`
  and `lomet uninstall claude-code` show the change to
  `~/.claude/settings.json` and write it only with `--yes`.
- `lomet install codex` and `lomet install antigravity` print the MCP entry
  for each tool's config file, with full paths. They write nothing.
- A trust gate. Each new card gets its status from where it came from, every
  rule waits for your approval, and only current cards reach an AI. Cards an
  AI saves are marked as added by AI.
- Terminal commands to see and change your memory: `remember`, `list`,
  `show`, `edit`, `pause`, `resume`, `pin`, `unpin`, `approve`, `reject`,
  `undo`, `rules`, `review` for lessons, `ask`, `now`, `privacy`, `where`,
  `changes`, `morning`, `usage`, `view` and `doctor`. Approving, pinning and
  other changes that raise trust need a person at the keyboard and a short
  typed code.
- `lomet delete`, a permanent delete in two steps. The second step needs a
  code typed at a terminal, outside Claude Code.
- A markdown view: your Me cards as markdown pages in the data folder,
  which you can read and edit. Lomet queues each edit for your approval.
- `lomet.mcpb`, an extension for Claude Desktop. It uses Me only, and comes
  with a SHA-256 checksum and a GitHub build attestation. It is not
  code-signed.
- `lomet check` and `lomet init` (experimental). `lomet check` compares the
  facts in AI instruction files (`AGENTS.md`, `CLAUDE.md`, Cursor rules and
  others) with the repository: Node.js and Go versions, the package manager,
  scripts, make targets, paths, conflicts between files, and expiry dates.
  It prints text, JSON or GitHub annotations, and never runs anything from
  the repository.
