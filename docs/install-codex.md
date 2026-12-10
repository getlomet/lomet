<!-- SPDX-License-Identifier: Apache-2.0 -->

# Connect Lomet to Codex

The Codex CLI, the Codex IDE extension and Codex in the ChatGPT desktop app
read their MCP servers from one file, `~/.codex/config.toml`
(`%USERPROFILE%\.codex\config.toml` on Windows). One entry there connects
all of them. ChatGPT on the web does not read this file, so Lomet is not
available there. This setup follows the
[Codex MCP docs](https://developers.openai.com/codex/mcp).

You need Node.js 22.16 or newer and Lomet installed (see
[Get Lomet](getting-started.md#get-lomet)). Lomet's hooks are for Claude
Code only; Codex uses Lomet through its MCP tools.

## Set it up

Run `lomet install codex` and paste the entry it prints into
`~/.codex/config.toml`. It prints the entry with the full paths of the
Node.js binary and of Lomet's `dist/cli.js`, and the file it goes in. When
`node` on your PATH is a link to the Node.js that runs Lomet, as Homebrew's
is, it prints that link, which still works after `brew upgrade`. A Mac with
Node.js from Homebrew shows, for example:

```text
To connect Codex, add this to /Users/you/.codex/config.toml:

[mcp_servers.lomet]
command = '/opt/homebrew/bin/node'
args = ['/opt/homebrew/lib/node_modules/lomet/dist/cli.js', 'mcp', '--me-only']
startup_timeout_sec = 30

Put it at the end of the file.
If the file already has [mcp_servers.lomet], replace that entry.
The Codex CLI, the Codex IDE extension and Codex in the ChatGPT desktop app
read this file.

Or run this once instead:
  codex mcp add lomet -- /opt/homebrew/bin/node /opt/homebrew/lib/node_modules/lomet/dist/cli.js mcp --me-only
It does not set startup_timeout_sec, so Codex waits the default 10 seconds.
Adding startup_timeout_sec = 30 to the entry gives a slow start more time.

The paths are those of the Node.js and Lomet that ran this command.
If you upgrade Node.js, run this again and replace the entry.

Nothing was written.
Lomet does not edit this file.
```

Lomet never writes the file, so `lomet install codex` takes no `--yes`. If
you set `CODEX_HOME`, it shows `$CODEX_HOME/config.toml` instead. The
`codex mcp add` line is printed on macOS and Linux only.

## Set it up by hand

Use the full path of the Node.js binary and of Lomet's `dist/cli.js`. An app
started from the Dock, Finder or the Start menu does not get your terminal's
PATH, so `node`, `npx` or `lomet` alone may not be found there, for example
when Node.js comes from nvm or Homebrew.

- Node.js: `command -v node` (macOS, Linux) or `where.exe node` (Windows).
- Lomet: add `lomet/dist/cli.js` to the folder that `npm root -g` prints.
  In a clone, it is `dist/cli.js` in the clone folder.

Add this to `~/.codex/config.toml`, with your two paths:

```toml
[mcp_servers.lomet]
command = "/opt/homebrew/bin/node"
args = ["/opt/homebrew/lib/node_modules/lomet/dist/cli.js", "mcp", "--me-only"]
startup_timeout_sec = 30
```

On Windows, put the paths in single quotes, so TOML keeps the backslashes:

```toml
[mcp_servers.lomet]
command = 'C:\Program Files\nodejs\node.exe'
args = ['C:\Users\you\AppData\Roaming\npm\node_modules\lomet\dist\cli.js', 'mcp', '--me-only']
startup_timeout_sec = 30
```

On macOS and Linux, `codex mcp add` writes the same entry without the
timeout:

```sh
codex mcp add lomet -- "$(command -v node)" "$(npm root -g)/lomet/dist/cli.js" mcp --me-only
```

`--me-only` keeps Codex to Me, whatever folder Codex starts the server in.
`startup_timeout_sec = 30` gives a slow first start more room than the
default of 10 seconds.

If you only use Codex from a terminal where `npx` works, the short form is
`command = "npx"` with `args = ["-y", "@getlomet/lomet", "mcp", "--me-only"]` and
`startup_timeout_sec = 30`. A first `npx` download can take longer than
the default 10 seconds.

## Project cards

To let Codex see a project's cards, add an entry to that project's own
`.codex/config.toml`. Codex reads it only in projects you trust. Set `cwd`
to the project folder and leave out `--me-only`:

```toml
[mcp_servers.lomet]
command = "/opt/homebrew/bin/node"
args = ["/opt/homebrew/lib/node_modules/lomet/dist/cli.js", "mcp"]
cwd = "/Users/you/work/client-a"
```

Make the folder a project first, with `lomet project` in it. In that project
Codex merges the entry with the global one key by key, so the project keeps
the global `startup_timeout_sec`. The file holds paths on your computer, so
add it to `.gitignore`.

## Check it

`codex mcp list` shows `lomet`. In the CLI, `/mcp` lists the running
servers. In the ChatGPT desktop app, open Settings > MCP servers; in the IDE
extension, the gear menu > MCP servers. Then ask: "Use Lomet to recall what
you know about me."

Recall and expand are marked read-only, which Codex can use to skip its
prompt. Its approval settings decide whether it asks before the other four,
which change memory. `codex exec` cannot ask, so there those four do not run
unless the settings allow them.

To remove it, run `codex mcp remove lomet`, or delete the entry. Your memory
stays in `~/.lomet`. `lomet uninstall codex` prints the same steps; Lomet
wrote nothing for Codex, so it has nothing of its own to remove.
