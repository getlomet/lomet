<!-- SPDX-License-Identifier: Apache-2.0 -->

# Getting started

Install Lomet, connect an AI tool, and make your first project. For the
commands you use after setup, see [usage.md](usage.md). For what reaches the
AI, see [security.md](security.md).

## Requirements

- Node.js 22.16 or newer. Check with
  `node --version`, and get it from [nodejs.org](https://nodejs.org). Lomet
  uses `node:sqlite`, which is built into Node.js, so it needs no native
  add-on and no runtime dependency. Node.js 22.13 to 22.15 have
  `node:sqlite` without the full-text search Lomet needs.
- An AI tool that speaks MCP over stdio, such as Claude Code or Claude
  Desktop.

## Get Lomet

### From npm

```sh
npm install -g @getlomet/lomet
lomet --version
```

If `npm install -g` fails with a permission error (`EACCES`), your Node.js
is installed for all users, for example from your Linux distribution or the
nodejs.org installer on macOS. Follow
[npm's guide to that error](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally),
or install Node.js with a version manager such as nvm or fnm. Do not use
`sudo`.

With a version manager (nvm, fnm, nvm-windows and others), a global install
belongs to the active Node.js version. After you switch to another version,
install Lomet again, and connect Claude Code again (see below).

### From a clone

To run the newest code, or to work on Lomet:

```sh
git clone https://github.com/getlomet/lomet.git
cd lomet
npm ci
npm run build          # writes dist/cli.js
npm link               # puts lomet on your PATH
lomet --version
```

`dist/cli.js` is the `lomet` command (`bin` in `package.json`), so keep the
clone where it is. If `npm link` fails with a permission error, skip it and
run `node /full/path/to/lomet/dist/cli.js` wherever these docs say `lomet`.
If you plan to commit, run `npm run hooks` once: it points the clone's Git
hooks at `.githooks`.

### Check it

Run `lomet doctor`. On a new install it prints something like this (your
paths and versions differ):

```text
Lomet doctor
Data folder: /home/you/.lomet

ok    Node 24.22.1.
ok    SQLite 3.53.4, with full-text and trigram search.
ok    ICU 78.3 splits Thai text into words for search.
ok    Memory schema version 8, the latest.
ok    /home/you/.lomet/config.toml: the markdown view is on.
      Markdown view: /home/you/.lomet/export/lomet-wiki
warn  No Lomet hook has run yet, so no pinned rules were sent
      at session start or after compaction.
      To connect Claude Code, run `lomet install claude-code`.
note  Recent prompts kept for the quote check: none.
ok    No delete is waiting to finish.

No problems found. 1 warning.
```

The warning that no hook has run is expected until you connect Claude Code.
Ignore it if you use another AI tool.

## Connect your AI tool

### Claude Desktop

Download `lomet.mcpb` from the
[latest release](https://github.com/getlomet/lomet/releases/latest) and
double-click it. The steps are in [install-claude-desktop.md](install-claude-desktop.md).

### Claude Code

1. Run `lomet install claude-code`. It shows the diff to
   `~/.claude/settings.json` and writes nothing.
2. Run `lomet install claude-code --yes` to write it. When the file exists,
   Lomet first saves a copy next to it, as
   `settings.json.lomet-backup-<time>`.
3. Run the `claude mcp add --scope user lomet -- <node> <path>/dist/cli.js mcp`
   line that the install prints. It is long and holds two full paths; copy
   it whole. This registers the MCP server. Lomet never starts other
   programs, so it does not run this line for you.
4. Start a new Claude Code session to load the hooks. `claude mcp list`
   shows `lomet` as connected, and `/mcp` lists it in a session. Ask: "Use
   Lomet to recall what you know about me." Claude Code shows a call to a
   Lomet tool.

`lomet doctor` shows whether each hook ran. On Windows, the install writes
the hooks in Claude Code's exec form, which starts Node.js with no shell, so
they do not need Git Bash. Use Claude Code 2.1.318 or newer on Windows,
which has the exec form.

What the install adds to `settings.json`:

- A `SessionStart` hook, `lomet hook session-start`, once for each of the
  matchers `startup`, `resume`, `clear` and `compact`. It sends your approved
  pinned rules to the AI.
- A `UserPromptSubmit` hook, `lomet hook user-prompt`. It keeps each prompt
  you type, on this computer, for about 24 hours, so Lomet can check quotes
  (see [the trust gate](security.md#the-trust-gate)). It prints nothing.

Each hook has `"timeout": 15`. Other keys and other hooks in the file keep
their values and order. With `--no-markdown-view`, the install also writes
`view.enabled = false` to `config.toml`.

The hooks and the `claude mcp add` line use the absolute path of your Node.js
binary and of `dist/cli.js`. When `node` on your PATH is a link to the
Node.js that runs Lomet, as Homebrew's `/opt/homebrew/bin/node` is, they use
that link, so `brew upgrade` does not break them. A Homebrew formula with no
link on PATH, such as `node@22`, gets its `opt` link instead, for example
`/opt/homebrew/opt/node@22/bin/node`. If either path moves, for
example when you move the clone or switch, remove or upgrade a Node.js
version with nvm, run `lomet install claude-code --yes` again, then
`claude mcp remove --scope user lomet` and the new `claude mcp add` line.
Run the install from a global install or a clone, not through `npx`: npx
runs Lomet from a cache folder, and the hooks stop working when that cache
is cleared.

To remove Lomet from Claude Code, run `lomet uninstall claude-code` (a dry
run) and then `lomet uninstall claude-code --yes`. It backs up
`settings.json`, removes only Lomet's hooks, and prints
`claude mcp remove --scope user lomet` for you to run. Your memory is not
deleted.

The hook details, failure codes and a manual setup are in
[claude-code-hooks.md](claude-code-hooks.md).

### Codex

The Codex CLI, the Codex IDE extension and Codex in the ChatGPT desktop app
share one MCP config, `~/.codex/config.toml`. Run `lomet install codex` and
paste the entry it prints into that file. The entry gives Me only. Lomet
writes nothing there. See [install-codex.md](install-codex.md).

### Antigravity

The Antigravity CLI and IDE read `~/.gemini/config/mcp_config.json`. For
the Antigravity App, Copy Config File Path under Customizations > Installed >
MCP Servers shows the file it reads.
Run `lomet install antigravity` and paste the entry it prints into the file.
The entry gives Me only. Lomet writes nothing there. See [install-antigravity.md](install-antigravity.md).

### Other AI tools

Lomet is a stdio MCP server: the AI tool starts `lomet mcp` and talks to it
over stdin and stdout. Most AI tools take a JSON entry like the ones below.
Use the full path of the Node.js binary and of Lomet's `dist/cli.js`. A
desktop app often does not see the PATH of your terminal, so `node` or
`lomet` alone may not be found.

- The Node.js binary: `command -v node` (macOS, Linux) or `where.exe node`
  (Windows) prints it.
- `dist/cli.js`: in a clone, it is in the clone folder. After
  `npm install -g @getlomet/lomet`, it is in the `@getlomet/lomet` folder under the path that
  `npm root -g` prints.

macOS and Linux:

```json
{
  "mcpServers": {
    "lomet": {
      "command": "/usr/local/bin/node",
      "args": ["/usr/local/lib/node_modules/lomet/dist/cli.js", "mcp"]
    }
  }
}
```

Windows (write each backslash twice in JSON):

```json
{
  "mcpServers": {
    "lomet": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\Users\\you\\AppData\\Roaming\\npm\\node_modules\\lomet\\dist\\cli.js", "mcp"]
    }
  }
}
```

Lomet picks the project from the folder the server starts in, or from
`LOMET_PROJECT`. If you are not sure which folder your AI tool starts it in,
add `"--me-only"` after `"mcp"`, so the tool sees Me only.

Only Claude Code gets the hooks. Other AI tools use the MCP tools only.

If you run `lomet mcp` yourself in a terminal, it prints nothing and waits
for an AI tool to talk to it over stdin. That is normal. Press Ctrl+C to
stop it.

## Your first five minutes

1. Run `lomet remember "I prefer pnpm to npm"` outside any project folder.
   The card goes to Me, which every AI tool you connect sees. It is used at
   once, because you typed it.
2. Open a terminal in your work folder and run `lomet project`. It asks for
   a name, whether the project is secret, and its private words (words kept
   in the project, such as a client's name; Lomet refuses a lesson for Me
   that contains one). It needs you at the keyboard. Skip this step if you
   use only Claude Desktop, which sees Me only.
3. Run `lomet now`. It shows the project, how Lomet knows it (from the
   folder, `--project` or `LOMET_PROJECT`), how many cards the AI sees from
   Me and from the project, and how many other projects it cannot see.
4. Ask your AI: "Use Lomet to recall what you know about me." It finds the
   card from step 1. Then work as usual. The AI saves short cards: a
   preference, a decision, a rule.
5. When the AI suggests a lesson for Me, run `lomet review`. Each lesson shows
   where it was learned and what was left out. Type `a` to approve, `e` to
   edit, `k` to keep it in the project only, `d` to discard, `s` to skip,
   `u` to undo the last one, then press Enter.
6. Every change prints its undo command. `lomet undo` undoes your newest
   change that can still be undone.

## Updating Lomet

Lomet never goes online, so it does not check for updates. To hear about new
versions, open the repository on GitHub and choose Watch > Custom > Releases.

An update can upgrade your memory, and that cannot be reversed: an older
Lomet then refuses to open it. Before you update, close your AI tools and
copy `brain.db` from the data folder somewhere safe (see
[Upgrading the memory schema](usage.md#upgrading-the-memory-schema)).

- **npm:** run `npm install -g @getlomet/lomet@latest`.
- **From a clone:** run `git pull`, then `npm ci` and `npm run build`.
- **Claude Desktop (`.mcpb`):** Claude Desktop does not update a file you
  installed yourself. Download the new `lomet.mcpb` from the
  [latest release](https://github.com/getlomet/lomet/releases/latest) and
  install it the same way as the first time (see
  [install-claude-desktop.md](install-claude-desktop.md)). If the old
  version still shows, remove it in the extension settings and install the
  new file again.

The Claude Desktop extension and the `lomet` command are two copies of
Lomet that share one memory. If you use both, update both: after an upgrade,
the older copy says the memory "was written by a newer version of Lomet".

Your Lomet data in `~/.lomet` is kept. After you update, restart your AI
sessions (or run `/mcp` to reconnect in Claude Code) so a running server
picks up the new build.

## When something does not work

Run `lomet doctor`. It says what is wrong and what to run. It also finishes a
delete that was left unfinished. What it checks is listed in
[usage.md](usage.md#what-you-do-in-the-terminal).
