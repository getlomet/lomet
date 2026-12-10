<!-- SPDX-License-Identifier: Apache-2.0 -->

<p align="center"><img src="docs/assets/lomet-lockup.svg" alt="Lomet" width="320"></p> <!-- The logo is all rights reserved, see NOTICE. -->

# Lomet

Lomet is a memory for the AI tools you work with, kept on your own computer.
It stores short memory cards and shares them with Claude Code, Claude Desktop
and other MCP tools. You decide what each AI sees and which lessons carry
over between projects.

> Project info stays in the project. Lessons carry over to your other work only when you approve them.

Cards live in two layers, Me and Project, and a project can be secret:

- **Me**: what every AI tool you connect knows about you, such as your style, your tools and the lessons you approved.
- **Project**: one for each piece of work, usually one folder or repository. AI working in a project sees Me and that project, never another project's cards.
- **Secret**: cards in a secret project stay in that project. They never go to Me, and AI in other projects can't see them.

A lesson is something learned in one project that would help in all of
them, such as a way of working. An AI can suggest one; it reaches Me only
after you approve it.

A card is one short line, and you can see and change every one of them:

```text
$ lomet remember "I prefer pnpm to npm"
Remembered card 01M8AWQBW000A2GF2GCHW8S85N. The AI can use it.
   Saved in Me. The AI can see it in every project.
To undo this, run `lomet undo 01M8AWQBW1ZK7RT3VX2MJ9Q4DC`.
```

**Status: early.** Expect changes. Close your AI tools and copy
`~/.lomet/brain.db` before you update.

## Install

Lomet needs [Node.js](https://nodejs.org) 22.16 or newer. Check with
`node --version`.

```sh
npm install -g @getlomet/lomet
lomet --version     # prints the version number
lomet doctor        # checks Node.js, SQLite and the data folder
```

If `npm install -g` fails with a permission error (`EACCES`), your Node.js
is installed for all users. Follow
[npm's guide to that error](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally),
or install Node.js with a version manager such as nvm or fnm.

Until you connect Claude Code, `lomet doctor` warns that no Lomet hook has
run yet. That is expected, and you can ignore it if you use another AI tool.

Lomet runs on macOS, Linux and Windows.

### From a clone

To run the newest code, or to work on Lomet:

```sh
git clone https://github.com/getlomet/lomet.git
cd lomet
npm ci
npm run build
npm link
```

Keep this folder: the `lomet` command runs from it. If `npm link` fails with
a permission error, skip it and run `node /full/path/to/lomet/dist/cli.js`
wherever these docs say `lomet`. If you plan to commit, run `npm run hooks`
once: it points the clone's Git hooks at `.githooks`.

## Connect your AI tool

### Claude Desktop

Download `lomet.mcpb` from the
[latest release](https://github.com/getlomet/lomet/releases/latest) and
double-click it. In Claude Desktop, Claude sees Me only, because Claude
Desktop does not tell Lomet which folder you have open. You still need the
`lomet` command in a terminal to approve lessons and make projects. Step by
step: [docs/install-claude-desktop.md](docs/install-claude-desktop.md).

### Claude Code

```sh
lomet install claude-code          # shows the change to ~/.claude/settings.json, writes nothing
lomet install claude-code --yes    # backs the file up, then adds Lomet's hooks
```

Then copy and run the `claude mcp add` line it prints. It is long and holds
two full paths. Lomet never runs other programs, so it does not run that
line for you. Start a new Claude Code session and ask: "Use Lomet to recall
what you know about me." Claude Code shows a call to a Lomet tool.

### Codex and Antigravity

```sh
lomet install codex          # prints the entry for ~/.codex/config.toml, writes nothing
lomet install antigravity    # prints the entry for ~/.gemini/config/mcp_config.json, writes nothing
```

Paste the entry it prints into that file. The entry gives the tool Me only.
The guides below show how to add a project's cards. The entry holds the full
paths of Node.js and Lomet. The Codex CLI, the Codex IDE extension and
Codex in the ChatGPT desktop app share the Codex file; the Antigravity CLI
and IDE read the other. For the Antigravity App, Copy Config File Path under
Customizations > Installed > MCP Servers shows the file it reads. Details
and a setup by hand:
[docs/install-codex.md](docs/install-codex.md) and
[docs/install-antigravity.md](docs/install-antigravity.md).

### Other AI tools

Lomet is a stdio MCP server started with `lomet mcp`. Add it to your AI
tool's MCP settings. The JSON entry, with the full paths it needs, is in
[docs/getting-started.md](docs/getting-started.md#other-ai-tools).

If something does not connect, run `lomet doctor`. It says what is wrong and
what to run. More detail: [docs/getting-started.md](docs/getting-started.md).

## First five minutes

```sh
lomet remember "I prefer pnpm to npm"   # outside a project: a card in Me
lomet project      # in your work folder: name it, say if it is secret, add private words
lomet now          # which project this is and what the AI sees
```

Then ask your AI to recall what it knows about you. It finds the card. When
an AI suggests a lesson for Me, run `lomet review` to approve, edit or
discard it. Every change prints its own undo command.

A project does nothing for Claude Desktop, or for Codex and Antigravity with
the entry above. They see Me only.

## Talking to your AI

You don't need a special command, a `/` or an `@`. Lomet tells your AI to
check your memory when what you said before may matter, and to save what you
ask it to keep. Talk in your own words, in any language; capital letters
don't matter.

Your AI decides when to check, so it may skip it. To be sure, name Lomet:

```text
Use Lomet to remember that I deliver edits as ProRes 422.
Use Lomet to recall what you know about me.
Use Lomet to recall what we decided about the logo.
Use Lomet to fix the card about my editor: I use Neovim now.
Use Lomet to stop using the card about my old address.
```

Cards your AI saves are marked as added by AI. A rule, a card that reads
like an instruction, and anything the AI concluded on its own wait for your
approval. `lomet ask --all` lists them. In tools other than Claude Code,
Lomet cannot check your words, so saved cards are labeled unconfirmed.
Deleting a card for good is only in the terminal: `lomet delete`.

## Your data

Everything stays in one folder on your computer, the data folder: `~/.lomet`
(on Windows, `%USERPROFILE%\.lomet`; set `LOMET_HOME` to use another). Lomet
has no server and no account, and it sends nothing anywhere. A project's
private words, such as a client's name, are kept out of lessons for Me. Here
is who sees what.

|                  | You | AI in this project | AI in other projects        | AI provider            |
| ---------------- | --- | ------------------ | --------------------------- | ---------------------- |
| Me               | Yes | Yes                | Yes                         | Only cards the AI uses |
| A project        | Yes | Yes                | No                          | Only cards the AI uses |
| A secret project | Yes | Yes                | No, and no lessons leave it | Only cards the AI uses |
| Private words    | Yes | Yes                | Only if they reach Me       | Only cards the AI uses |

- When your AI uses a card, that card reaches the AI's provider (for example
  Anthropic or OpenAI), like everything else you send it. `lomet privacy`
  lists the cards Lomet sent.
- Outside a project's folder, for example after you move or rename it, the
  AI sees Me only, and what it saves goes to Me, where the AI in every
  project can see it.
- The project separation has not been independently audited yet, and the
  check that a person is at the keyboard is not proof. The limits are in
  [docs/security.md](docs/security.md#limits). To report a security
  problem, see [SECURITY.md](SECURITY.md).

## Commands

| Command          | What it does                                               |
| ---------------- | ---------------------------------------------------------- |
| `lomet project`  | Make a project in this folder, or list your projects       |
| `lomet now`      | Show which project this is and what the AI sees here       |
| `lomet review`   | Review the lessons waiting for Me, one at a time           |
| `lomet privacy`  | Show what each project's AI sees and what was sent         |
| `lomet remember` | Save a memory card                                         |
| `lomet list`     | List your cards                                            |
| `lomet show`     | Show one card with its source, dates and status            |
| `lomet edit`     | Change the text or kind of a card                          |
| `lomet approve`  | Approve a pending card so the AI can use it                |
| `lomet delete`   | Delete a card for good, in two steps                       |
| `lomet undo`     | Undo a change                                              |
| `lomet view`     | Show your memory in the terminal                           |
| `lomet where`    | Show where your memory is and which AI tools got each card |
| `lomet doctor`   | Check that Lomet memory works on this machine              |
| `lomet install`  | Connect Lomet memory to an AI tool                         |
| `lomet mcp`      | Serve Lomet memory to an AI tool (the tool starts it)      |
| `lomet check`    | Check facts in this repository                             |

`lomet --help` lists every command, and `lomet <command> --help` gives its
flags and exit codes. The full list is in [docs/usage.md](docs/usage.md).

## Updating Lomet

Lomet never goes online, so it does not check for updates. Run
`npm install -g @getlomet/lomet@latest`, or in a clone `git pull`, `npm ci` and
`npm run build`. Your data in `~/.lomet` is kept, but an update can upgrade
the memory, and that cannot be reversed: close your AI tools and copy
`brain.db` first. If you use the Claude Desktop extension too, update both.
More: [Updating Lomet](docs/getting-started.md#updating-lomet).

## Uninstall

```sh
lomet uninstall claude-code --yes   # removes Lomet's hooks; prints a claude mcp remove line to run
npm uninstall -g @getlomet/lomet    # also removes an npm link
```

`lomet uninstall codex` and `lomet uninstall antigravity` print how to
remove the entry. In Claude Desktop, remove Lomet in Settings > Extensions.
Your memory stays in `~/.lomet` until you delete that folder.

## The fact checker

Lomet also ships `lomet check`, an experimental, offline checker for the facts
in AI instruction files (`AGENTS.md`, `CLAUDE.md`, Cursor rules and others).
It checks Node.js and Go versions, the package manager, scripts, make targets,
paths, conflicts between files, and expiry dates. It never runs anything from
the repository. See [docs/check.md](docs/check.md).

## Docs

- [Getting started](docs/getting-started.md): install, connect an AI tool, make a first project
- [Claude Desktop](docs/install-claude-desktop.md): the `.mcpb` extension
- [Codex](docs/install-codex.md): the MCP entry for the Codex CLI, the IDE extension and Codex in the ChatGPT desktop app
- [Antigravity](docs/install-antigravity.md): the MCP entry for the Antigravity CLI, IDE and App
- [Claude Code hooks](docs/claude-code-hooks.md): what the hooks send and store, failure codes, manual setup
- [Using Lomet](docs/usage.md): cards, projects, lessons, delete, the data folder
- [Privacy, projects and security](docs/security.md): what reaches the AI, secret projects, the trust gate
- [The fact checker](docs/check.md): `lomet check` and `lomet init`
- [JSON output](docs/json-output.md): the shape of `lomet check --format json`
- [Evaluation](docs/evaluation.md): what was measured and the results
- Project files: [CHANGELOG.md](CHANGELOG.md), [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [SECURITY.md](SECURITY.md), [third-party licenses](docs/third-party-licenses.md)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Commits are signed off with `git commit -s`.

## License

Code: [Apache-2.0](LICENSE). Contributions use the [DCO](CONTRIBUTING.md) (`git commit -s`).
The Lomet name, logo, the mascot Tenu and the brand colors are not covered by the Apache license. All rights reserved. See [LICENSE-BRAND](LICENSE-BRAND).

## About

Lomet is made by Win ([@iwincws](https://x.com/iwincws)), who works with AI every day and wanted one memory that stays his. Questions and bugs: [GitHub issues](https://github.com/getlomet/lomet/issues).
