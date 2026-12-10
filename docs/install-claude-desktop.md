<!-- SPDX-License-Identifier: Apache-2.0 -->

# Install Lomet in Claude Desktop

Claude Desktop runs on macOS and Windows. It installs Lomet from one file,
`lomet.mcpb` (an MCP Bundle, the format once called DXT).

> **Before you start.** You will need a terminal for a few commands, and
> Node.js 22.16 or newer. Rules, and cards Claude concluded on its own, wait
> for your approval, and you approve them in a terminal with `lomet ask`: in
> Claude Desktop, Claude has only Lomet's MCP tools, and none of them
> approves, pins or deletes.

If a label or a step differs from what you see, please
[open an issue](https://github.com/getlomet/lomet/issues).

## Get the file

Download `lomet.mcpb` from the
[latest release](https://github.com/getlomet/lomet/releases/latest) on
GitHub. To check it before you install it, see [Check the file](#check-the-file).

### Build it yourself

In a clone of the repository:

```sh
npm ci
npm run mcpb
```

This builds `dist/cli.js`, then writes `dist/lomet.mcpb`. The file is a zip
with seven entries and nothing else:

| Entry                    | What it is                                           |
| ------------------------ | ---------------------------------------------------- |
| `manifest.json`          | What Claude Desktop reads: name, copy, tools, Node   |
| `server/lomet.js`        | The `lomet` command, the same file as `dist/cli.js`  |
| `server/package.json`    | `{ "type": "module" }`, so Node loads it as ESM      |
| `LICENSE`                | Apache-2.0                                           |
| `LICENSE-BRAND`          | The name, logo, Tenu and colors: all rights reserved |
| `NOTICE`                 | Copyright, and the name and logo note                |
| `THIRD_PARTY_NOTICES.md` | Licenses of the code bundled into `lomet.js`         |

The manifest is `mcpb/manifest.base.json` plus fields taken at build time:
name, version, license, homepage, repository and the Node range from
`package.json`, and the tool list from the server itself (the build starts
`lomet mcp` and asks it for `tools/list`). Entries are sorted and carry one
fixed date, so the same inputs built with the same Node.js give the same
file.

## Check the file

`lomet.mcpb` is not code-signed: no Apple or Windows certificate vouches for
it, and Claude Desktop may say so when you install it. What you can check is
that the file came from this repository's release workflow and has not
changed since.

The release workflow builds `lomet.mcpb` on Linux from the tagged commit
and attaches it to the GitHub release with `lomet.mcpb.sha256`, its SHA-256
checksum ([releasing.md](releasing.md)). Download both into one folder.

- **Checksum.** Linux: `sha256sum -c lomet.mcpb.sha256`. macOS:
  `shasum -a 256 -c lomet.mcpb.sha256`. Both print `lomet.mcpb: OK`. Windows:
  run `certutil -hashfile lomet.mcpb SHA256` and compare the hash it prints
  with the one in `lomet.mcpb.sha256`.
- **Attestation.** With the GitHub CLI,
  `gh attestation verify lomet.mcpb --repo getlomet/lomet` checks the build
  provenance GitHub keeps for the file: which workflow and commit built it.

The checksum file sits next to the bundle, so someone who could replace one
could replace the other. The attestation is kept by GitHub apart from the
release files. Neither one says the code is safe; they say where the file
came from.

To build the same file yourself, check out the release tag and run
`npm ci` and `npm run mcpb` with the same Node.js version as the release
workflow (its log prints it), then compare the hashes. A different Node.js
can give different bytes.

## Steps

1. **Double-click `lomet.mcpb`.** Claude Desktop opens and shows Lomet. If
   nothing happens, open Claude Desktop once, then drag the file onto
   Settings > Extensions. Settings > Extensions > Advanced settings >
   Install Extension works too.
2. **Read what Lomet can do, then click Install.** Claude shows Lomet's name,
   what it does, and what it may access. Lomet runs on your computer and
   sends nothing anywhere by itself. Click Install, then confirm. There are
   no settings to fill in.
3. **Check it.** Start a new chat and ask: "Use Lomet to recall what you know
   about me." Claude shows a Lomet tool step in the chat. On a new install it
   finds no cards yet. That is correct.

The first time Claude uses Lomet in a chat, it asks to allow the tool.
Choose Allow once until you trust it. Lomet's tools save, find, correct and
set aside cards, and suggest lessons. None of them can approve or delete
anything.

## What Claude sees in Claude Desktop

In Claude Desktop, Claude sees Me only. Claude Desktop does not tell Lomet
which folder you have open, so Claude does not see project cards. Lessons you
approve in the terminal go into Me, and Claude Desktop can use those.

The extension starts `lomet mcp --me-only`. With `--me-only`, the server
reads and writes Me only. The folder Claude Desktop starts it in and the
value of `LOMET_PROJECT` do not change that, so a project made in your home
folder does not reach Claude Desktop. Cards Claude saves from Claude Desktop
go into Me.

The instructions the server gives Claude at the start are the same as in
any other AI tool: what Lomet is, when to recall and remember, that cards from
Claude wait for your approval, that only you delete a card, how to propose
a lesson, and the folder the memory is in. They do not name a project.
`brain_propose_lesson` takes lessons from a project's cards, so from
Claude Desktop it answers that there is no current project.

## Where the memory is

In the same place as the terminal: `~/.lomet` (on Windows,
`%USERPROFILE%\.lomet`), or `LOMET_HOME` if Claude Desktop starts Lomet with
it set. So `lomet now` and `lomet review` in a terminal show the same cards
as Claude Desktop. There is no setting for this folder in the extension.

Lomet finds your home folder the way Node.js does: `HOME` on macOS,
`USERPROFILE` on Windows, and your user account's home when those are not
set. It never depends on the folder Claude Desktop starts it in. If there is
no home folder at all, Lomet stops with a message about the data folder. It
does not fall back to another folder.

## In the terminal

Approving cards and lessons happens in a terminal, at the keyboard.
An approval asks you to type a short code Lomet shows. Check Node.js with
`node --version` (22.16 or newer), install the `lomet` command once (see
[getting-started.md](getting-started.md#get-lomet)), then:

```sh
lomet ask          # approve or turn down the cards that wait for you
lomet project      # in your work folder: name it, say if it is secret
lomet now          # which project this is and what the AI sees
lomet review       # approve lessons waiting for Me
```

`lomet now` in a terminal outside every project shows Me only, as Claude
Desktop sees it.

`lomet ask` shows at most 3 questions a day. To approve more than 3 in a
day, list the waiting cards with `lomet ask --all` and approve each with
`lomet ask yes <id>`.

The extension and the `lomet` command are two copies of Lomet that share one
memory. Update both to the same version. After an update that upgrades the
memory, the older copy refuses to open it and says it "was written by a newer
version of Lomet". See [Updating Lomet](getting-started.md#updating-lomet).

## Troubleshooting

- **Double-click does nothing.** Open Claude Desktop once, then drag
  `lomet.mcpb` onto Settings > Extensions.
- **Extensions is missing from Settings.** Your organization turned
  extensions off. Ask your admin.
- **Install fails.** Update Claude Desktop and download the file again.
- **The Lomet tool fails as soon as Claude uses it.** Claude Desktop runs
  extensions with its own built-in Node.js. It may not include
  `node:sqlite`, or the full-text search (FTS5) that Lomet needs. Lomet then
  stops at once and writes this to its error output, which Claude Desktop
  keeps in its logs:

  ```text
  Lomet could not start. This Node.js does not include node:sqlite,
     which Lomet needs (Node.js 22.16 or newer).
     If you are in Claude Desktop, try turning off "Use built-in
     Node.js for MCP" in Settings > Extensions > Advanced, and install
     Node.js 22.16 or newer on this computer.
  ```

  Do what it says: turn off "Use built-in Node.js for MCP" in Settings >
  Extensions > Advanced settings, and install Node.js 22.16 or newer on this
  computer (`node --version`). Or connect Lomet with a
  [manual MCP config](getting-started.md#other-ai-tools) that uses
  that Node.js, and add `"--me-only"` after `"mcp"` in `args` to keep
  Claude Desktop to Me.

## Uninstall

In Claude Desktop, open Settings > Extensions, choose Lomet, and uninstall
it. Uninstalling never deletes your memory. It stays in `~/.lomet` until you
delete it.
