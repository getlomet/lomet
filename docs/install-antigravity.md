<!-- SPDX-License-Identifier: Apache-2.0 -->

# Connect Lomet to Antigravity

The Antigravity CLI (`agy`) and the Antigravity IDE read MCP servers from
`~/.gemini/config/mcp_config.json`, and from `.agents/mcp_config.json` in a
workspace. For the Antigravity App, Antigravity's docs give no path:
Customizations > Installed > MCP Servers > Copy Config File Path shows the
file it reads. This setup follows Antigravity's
[MCP docs](https://antigravity.google/docs/mcp).

You need Node.js 22.16 or newer and Lomet installed (see
[Get Lomet](getting-started.md#get-lomet)). Lomet's hooks are for Claude
Code only; Antigravity uses Lomet through its MCP tools.

## Set it up

Run `lomet install antigravity` and paste the entry it prints into
`~/.gemini/config/mcp_config.json`. It prints the entry with the full paths
of the Node.js binary and of Lomet's `dist/cli.js`, and the file it goes in.
When `node` on your PATH is a link to the Node.js that runs Lomet, as
Homebrew's is, it prints that link, which still works after `brew upgrade`.
A Mac with Node.js from Homebrew shows, for example:

```text
To connect Antigravity, add this to /Users/you/.gemini/config/mcp_config.json:

{
  "mcpServers": {
    "lomet": {
      "command": "/opt/homebrew/bin/node",
      "args": ["/opt/homebrew/lib/node_modules/lomet/dist/cli.js", "mcp", "--me-only"]
    }
  }
}

If the file already has "mcpServers", add only the "lomet" entry inside it.
If it already has a "lomet" entry, replace it.
The Antigravity CLI and IDE read this file. To see the file the App reads,
use Customizations > Installed > MCP Servers > Copy Config File Path.

Or run this once instead:
  agy mcp add lomet -- /opt/homebrew/bin/node /opt/homebrew/lib/node_modules/lomet/dist/cli.js mcp --me-only

The paths are those of the Node.js and Lomet that ran this command.
If you upgrade Node.js, run this again and replace the entry.

Nothing was written.
Lomet does not edit this file.
```

Lomet never writes the file, so `lomet install antigravity` takes no
`--yes`. The `agy mcp add` line is printed on macOS and Linux only. For the
App, paste the entry into the file that Copy Config File Path gives. On
Windows, `~` is your user folder.

## Set it up by hand

Use the full path of the Node.js binary and of Lomet's `dist/cli.js`. An app
started from the Dock, Finder or the Start menu does not get your terminal's
PATH, so `node`, `npx` or `lomet` alone may not be found there, for example
when Node.js comes from nvm or Homebrew.

- Node.js: `command -v node` (macOS, Linux) or `where.exe node` (Windows).
- Lomet: add `lomet/dist/cli.js` to the folder that `npm root -g` prints.
  In a clone, it is `dist/cli.js` in the clone folder.

Add this to `~/.gemini/config/mcp_config.json`, with your two paths. If the
file already has `mcpServers`, add only the `lomet` entry.

```json
{
  "mcpServers": {
    "lomet": {
      "command": "/opt/homebrew/bin/node",
      "args": ["/opt/homebrew/lib/node_modules/lomet/dist/cli.js", "mcp", "--me-only"]
    }
  }
}
```

On Windows, write each backslash twice, as in
`"C:\\Program Files\\nodejs\\node.exe"`.

On macOS and Linux, `agy mcp add` writes the same entry:

```sh
agy mcp add lomet -- "$(command -v node)" "$(npm root -g)/lomet/dist/cli.js" mcp --me-only
```

`--me-only` keeps Antigravity to Me, whatever folder Antigravity starts the
server in. Antigravity waits up to 5 minutes for a server to start, so no
timeout setting is needed.

## Project cards

To let the Antigravity CLI or IDE see a project's cards, put the entry in
the project's workspace file, `.agents/mcp_config.json`, instead. The CLI
and the IDE read that file. Set `cwd` to the project folder and leave out
`--me-only`:

```json
{
  "mcpServers": {
    "lomet": {
      "command": "/opt/homebrew/bin/node",
      "args": ["/opt/homebrew/lib/node_modules/lomet/dist/cli.js", "mcp"],
      "cwd": "/Users/you/work/client-a"
    }
  }
}
```

Make the folder a project first, with `lomet project` in it. Then remove the
global `lomet` entry. Antigravity runs one server per name and keeps the one
that is already running, so with both entries the project one may never
start. Do not rename it either: a second Lomet server would save to Me.
Without the global entry, other workspaces have no Lomet, so add the entry
to each project that needs it. The file holds paths on your computer, so add
it to `.gitignore`.

## Check it

`agy mcp list` shows the global `lomet` entry, and `/mcp` in the CLI shows
whether it is connected. A project entry in `.agents/mcp_config.json` is not
listed there. In the App, see Customizations > Installed > MCP
Servers; in the IDE, the agent panel's ... menu > MCP Servers. Then ask: "Use
Lomet to recall what you know about me." Antigravity asks before it runs a
tool from a server you have not allowed. To allow Lomet's tools without a
prompt in the CLI, add `mcp(lomet/*)` to `permissions.allow` in
`~/.gemini/antigravity-cli/settings.json`. In the App and the IDE, add it to
the allow list in the permission settings.

To remove it, run `agy mcp remove lomet`, or delete the entry. Your memory
stays in `~/.lomet`. `lomet uninstall antigravity` prints the same steps;
Lomet wrote nothing for Antigravity, so it has nothing of its own to remove.
