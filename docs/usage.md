<!-- SPDX-License-Identifier: Apache-2.0 -->

# Using Lomet

What the AI does with your memory, what you do in the terminal, projects and
lessons, how a permanent delete works, and where your data lives. Setup is in
[getting-started.md](getting-started.md). What reaches the AI, and the trust
rules, are in [security.md](security.md).

What you keep in Lomet are memory cards: one short fact, preference, event or
rule each. Every card shows where it came from and when: typed by you, said
by you in a chat, inferred by the AI, taken from a tool, a web page, a file
or another agent, added by AI from a pipe or script, or a change in the
markdown view (Lomet cannot tell who made it). You can see every card, edit
it, pause it, pin it, undo a change, and delete it for good.

## Day to day

### What the AI does on its own

What to say to your AI, with lines to copy, is in the README:
[Talking to your AI](../README.md#talking-to-your-ai).

Your AI tool starts `lomet mcp` itself and talks to it over stdio. The server
offers six tools:

| Tool                   | What it does                                                                                                          | Changes memory |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------- |
| `brain_remember`       | Saves one card. The AI says where the text came from; the trust gate decides its status.                              | Yes            |
| `brain_recall`         | Finds the current cards that match a query, best first, within a token budget.                                        | No             |
| `brain_expand`         | Shows one current card in full, by id.                                                                                | No             |
| `brain_correct`        | Saves corrected text for a card. The old card stays in use until the correction is current.                           | Yes            |
| `brain_forget`         | Pauses a card. It never deletes anything.                                                                             | Yes            |
| `brain_propose_lesson` | Suggests a lesson for Me from cards of the current project. It waits for `lomet review`. A secret project refuses it. | Yes            |

`brain_recall` and `brain_expand` change no card, so they are marked
read-only. They only record which cards were sent and how often each was
used. That record shows in `lomet privacy`, `where` and `usage`, and nudges
the order of later recalls. Each tool
is marked as reaching nothing outside your computer, and `brain_correct` and
`brain_forget` are also marked as changing an existing card. There is no tool
to approve, pin or delete a card, or to approve a lesson. Those are yours, in
the terminal.

In Claude Code, the `SessionStart` hook sends your approved pinned rules again
when a session starts, resumes, is cleared, or has just been compacted, so
they survive compaction.

### What you do in the terminal

Memory commands:

| Command          | What it does (from `lomet --help`)                              |
| ---------------- | --------------------------------------------------------------- |
| `lomet remember` | Save a memory card                                              |
| `lomet list`     | List your cards                                                 |
| `lomet show`     | Show one card with its source, dates and status                 |
| `lomet edit`     | Change the text or kind of a card                               |
| `lomet pause`    | Set a card aside so the AI stops using it                       |
| `lomet resume`   | Put a set-aside card back in use                                |
| `lomet pin`      | Pin a card; pinned rules are sent at start and after compaction |
| `lomet unpin`    | Unpin a card                                                    |
| `lomet approve`  | Approve a pending card so the AI can use it                     |
| `lomet reject`   | Turn down a pending card                                        |
| `lomet delete`   | Delete a card for good, in two steps                            |
| `lomet undo`     | Undo a change                                                   |
| `lomet rules`    | List your rules and the ones waiting for approval               |

Other commands:

| Command           | What it does (from `lomet --help`)                             |
| ----------------- | -------------------------------------------------------------- |
| `lomet view`      | Show your memory in the terminal                               |
| `lomet where`     | Show where your memory is and which AI tools got each card     |
| `lomet changes`   | List the changes Lomet or an AI made to your memory            |
| `lomet doctor`    | Check that Lomet memory works on this machine                  |
| `lomet project`   | Make a project in this folder, or list your projects           |
| `lomet now`       | Show which project this is and what the AI sees here           |
| `lomet review`    | Review the lessons waiting for Me, one at a time               |
| `lomet privacy`   | Show what each project's AI sees and what was sent             |
| `lomet ask`       | Answer what Lomet wants to double-check in your memory         |
| `lomet morning`   | Show what Lomet or an AI changed in the last 24 hours          |
| `lomet usage`     | Show how your memory is used, with test set results kept apart |
| `lomet mcp`       | Serve Lomet memory to an AI tool (the tool starts it)          |
| `lomet install`   | Connect Lomet memory to an AI tool                             |
| `lomet uninstall` | Remove Lomet memory from an AI tool                            |
| `lomet check`     | Check facts in this repository                                 |
| `lomet init`      | Create lomet.yaml at the repository root                       |

Run `lomet <command> --help` for the flags and exit codes of each one. Some
details:

- `lomet remember <text>` takes `--kind` (`fact`, `preference`, `event` or
  `rule`; default `fact`) and `--scope` (default `global`). A scope is a
  short name: up to 64 letters, digits, `-`, `_`, `.` and `/`, with single
  spaces between words. From a pipe or script, or from an AI, a scope of
  more than one word that reads like an instruction is refused; a one-word
  scope such as `deploy` or `git-commit` is not checked. A card you type is
  used by the AI at once. A rule waits until you approve it.
- A card saved from a pipe or script (no person at the keyboard, or a
  command Claude Code runs; see [Environment variables](#environment-variables))
  is saved too, but marked as added by AI. So are the cards an
  AI saves over MCP. The AI sees such a card as unconfirmed, and one that
  reads like an instruction waits for `lomet approve`. That check is a list
  of English and Thai words, not a guarantee: an instruction in another
  language or other words is not caught
  ([security.md](security.md#the-trust-gate)). `lomet now` and
  `lomet privacy` count these cards, and `lomet list --added-by-ai` lists
  them.
- Changing a card in Me needs a person at the keyboard. In a pipe or inside
  Claude Code, Lomet refuses `lomet edit`, `lomet delete`,
  `lomet undo`, `lomet pause` and `lomet resume` of a card in Me, and
  changes nothing. `lomet pin` and `lomet unpin` need a person at the
  keyboard for every card.
- In a project, `lomet edit` without a person changes only a card added by
  AI, never one you saved. If you approved that card (it has no
  "unconfirmed" label, or it is pinned), the edit sends it back to pending,
  and it waits in `lomet ask` for your approval again. At the keyboard,
  editing such a card asks for the code, and with it the card stays current.
  `lomet edit` of a rule, or into a rule (`--kind rule`), needs a person at
  the keyboard in every layer, so every rule still waits for your approval.
- `lomet approve`, `lomet ask yes`, `lomet pin`, `lomet unpin` and the
  other commands that raise trust also ask you to type a short code that
  Lomet shows on the terminal. Above the code they show the card: its id,
  kind, status and all of its text. `lomet pin` and `lomet unpin`, which
  leave the text as it is, show its first four lines (`lomet show <id>` has
  all of it). If the card changes before you type the code, nothing is
  changed; read it again and run the command again. If the code is wrong,
  Lomet refuses and does not ask again; run the command again for a new
  code. The full
  list, and what the code does and does not prove, are in
  [security.md](security.md#what-only-a-person-can-do).
- Every change prints its undo command, `lomet undo <change id>`. With no id,
  `lomet undo` undoes your newest change that can still be undone. Undoing a
  saved card keeps it as rejected, so the AI does not see it. An undo that
  raises trust, such as one that makes a card current again
  ([the full rule](security.md#what-only-a-person-can-do)), needs you at the
  keyboard and the code, in every layer. The prompt shows the card as the
  undo leaves it. When that card is in another project, Lomet first asks
  for a code to show it.
- `lomet list` leaves out superseded, rejected and archived cards unless you
  pass `--status`. Piped, it prints one line per card and then one line of
  counts, `cards=N superseded=N`.
- `lomet pin` pins a current card. Only pinned rules are sent again at
  startup, resume, clear and after compaction.
- `lomet changes` and `lomet morning` list the changes you did not make:
  cards Lomet archived or replaced, cards an AI tool saved or set aside,
  and cards saved from a pipe or script (added by AI). Most have an undo
  command. `lomet changes` also lists the files you confirmed after a delete,
  by path.
- `lomet ask` shows at most 3 questions a day, by your local date, and never
  asks about the same card twice. A question counts as asked only when you
  run `lomet ask` at the keyboard. Changes found in the markdown view wait
  there too and do not count toward the 3. `lomet ask yes <id>` approves a
  card; `lomet ask no <id>` turns it down.
- `lomet doctor` checks Node.js, SQLite, Thai word splitting, the memory schema,
  `config.toml` and how each hook ran. It warns when other users on this
  machine can open the data folder (not on Windows). It says how many
  recent prompts are kept. When a delete is not finished, it tries to finish
  it and says what is left.

The card commands exit 0 when done, 1 when Lomet did not make the change (for
example, no card has that id), and 2 when the tool could not run.

## Deleting a card for good

A permanent delete has two steps, and the second must be typed by a person.

1. `lomet delete <id>` lists every place in Lomet that holds the card's text
   and prints a 6-character code. In a terminal, it asks about each optional
   place one at a time, and the default is no. With `--also <ref>`, or
   without a terminal, it asks nothing and includes only the places named
   with `--also`.
2. `lomet delete <id> --confirm` asks you to type the code at a prompt.
   When it matches, Lomet shows a new short code, as `lomet approve` does,
   and reads it from the terminal itself (the console on Windows). Type it,
   and Lomet deletes exactly that list. Neither code is taken from a flag,
   the command line or an environment variable.

The confirm needs you at the keyboard, as `lomet approve` does: stdin and
stdout must be a terminal, and neither `CLAUDECODE=1` nor
`CLAUDE_CODE_CHILD_SESSION=1` may be set. In an IDE terminal that sets
`CLAUDECODE=1`, run it in a terminal outside your editor. For a card in Me,
Lomet also refuses the first step without a person at the keyboard (in a
pipe, or inside Claude Code), so an AI cannot start it. For a project's
card, an AI can run the first step, but only a person at a terminal can
confirm. The delete code works for 10 minutes. After 5 wrong delete codes it
is removed, and you start again with step 1.

What a delete removes: the card, its earlier versions, its uses, its search
index rows, the content of every change log entry about it, its markdown view
page, its markdown edits that never took effect, and its original input when
no other card cites it. The optional places are an original input that other
cards share (yes deletes those cards too), related cards (ones that replaced,
corrected or rewrote it, or that it replaced), and the recent prompts Lomet
keeps for quote checks. The change log keeps its entries about the card with
their content removed, and adds one delete entry per card. A delete cannot be
undone.

Lomet makes no backups. The confirm list says that copies of `brain.db`
you made before the delete still hold the card (see
[The data folder](#the-data-folder)).

A delete does not reach a lesson learned from the card. The lesson in Me
keeps its own text and what the AI left out, and either may hold the
card's words. Delete the lesson too, with the same `lomet delete <id>`. To
find it, run `lomet review` before the delete: it shows each waiting lesson
with its original cards. A lesson you approved is a card in Me, so look for
its text in `lomet list`.

The delete is finished only after Lomet has rewritten the markdown view and
cleared SQLite's write-ahead log (`brain.db-wal`). If another process is
still reading, for example the MCP server of another Claude Code session,
Lomet says the delete is not finished and exits 1. The cards are already
gone from what the AI can see. Close the other sessions and run
`lomet doctor` to finish it.

A delete also waits while a file you edited in the view folder (a page you
changed, or a file in `mine/`) may still hold the text. Lomet never changes
your edits. It remembers each such file by keyed fingerprints of its lines,
never the text, and checks it again on every `lomet doctor`. When you remove
the text, or the file, the delete finishes. Some files Lomet cannot check,
for example when the deleted text is shorter than 8 characters; doctor then
asks you to check the file yourself. Once you have removed the text from it:

```sh
lomet delete --finish --confirm-checked <path>
```

Use the path exactly as `lomet doctor` shows it, or the path inside the data
folder (`export/lomet-wiki/mine/pin.md`). Lomet shows the path and asks you
to type the file's name. Like the delete confirm, this runs only in a
terminal, never inside Claude Code. The name is never taken from a flag or an
environment variable.

Lomet refuses this for a file it still finds the text in, and for one it
finds clean (run `lomet doctor` then). When more than one deleted card
waits, Lomet says how many: confirm only if the file holds none of their
texts. Once you type the name, Lomet checks the file again. It refuses if it
now finds the text, finds the file clean or gone, or a delete changed while
it asked. If it still cannot tell, it takes your word and stops waiting for
that file only. It keeps a change log entry with the file's path, never its
text, which `lomet changes` lists. Other files a delete waits on stay listed.
This cannot be undone.

## Me, projects and lessons

Memory has two layers. Cards in **Me** are seen by the AI everywhere. A
**project** keeps cards of its own, which the AI sees only while it works in
that project.

- `lomet project` makes a project in the current folder. It asks for a name,
  whether the project is secret, and its private words.
  `lomet project create "<name>" [--secret] [--private "<words>"] [--folder <path>]`
  takes them as flags instead; `--folder` names a folder other than the
  current one. Both need you at the keyboard: Lomet refuses them in a pipe
  or inside Claude Code.
- `lomet project list` lists your projects.
- `lomet project secret "<name>"` makes a project secret later. It lists
  the Me lessons that came from the project and asks whether to keep them
  in Me or remove them. `lomet project not-secret "<name>"` reverses it and
  asks you to type a code it shows. Both need you at the keyboard.
- `lomet now` shows which project the current folder is, how many cards the
  AI sees from Me and from the project, and how many other projects it
  cannot see. In a pipe, or with `--quiet`, it prints one line of
  `key=value` pairs.

How Lomet picks the project:

- An AI session is in a project when it runs in the project's folder or a
  folder inside it, or when `LOMET_PROJECT` names the project.
- Outside every project, the AI sees Me only, and what it saves goes to Me,
  which every project's AI sees. That also happens after you move or rename
  a project's folder; `lomet doctor` warns about a missing folder.
- To keep a secret project's cards in it, set `LOMET_PROJECT` to its name
  (see [Environment variables](#environment-variables)): outside its folder
  the AI then saves nothing. If `LOMET_PROJECT` names no project, nothing is
  saved at all.
- `lomet remember` in the terminal saves the card to the current project,
  found the same way, or to Me outside every project.

`brain_remember` and `brain_correct` say whether a card went to Me or to
the project. What the AI saves in a project stays in that project. A secret
project keeps everything inside it: the AI in other projects and in Me-only
sessions never sees its cards. The markdown view holds Me cards only.

### Lessons

A lesson is a card for Me learned from a project's cards: something that
would help in every project, such as a way of working. An AI suggests one
with `brain_propose_lesson`; it waits until you decide, and the AI does not
see it in Me before then.

- `lomet review` shows the waiting lessons one at a time: the text, the
  projects it was learned from, what was left out, and the original cards.
  Type `a` to approve (save it in Me), `e` to edit it (it still needs your
  approval), `k` to keep it in the project only, `d` to discard it, `s` to
  skip it for now, or `u` to undo the last `a`, `k` or `d`. Press Enter
  after the key. There is no approve-all.
- `lomet review` needs you at the keyboard: Lomet refuses it in a pipe or
  inside Claude Code. The first `a` of a run asks you to type a code Lomet
  shows, once for the whole run. A wrong code stops the review; what you
  decided before it stays.
- Lomet refuses a lesson for Me that contains a private word. The check is
  an exact whole-word match that ignores case. It misses other spellings,
  the word joined to another word, look-alike letters and translations, so
  read each lesson in `lomet review`.
- A lesson is also refused when it contains a file path or what looks like
  a key or password, when it is too long, or when you discarded the same
  lesson before. A secret project refuses lessons: nothing comes out of it.

### What each project's AI sees

`lomet privacy` lists your projects and what an AI sees in each, which are
secret, the lessons in Me by the project they came from, the cards added by
AI, and the newest cards sent to an AI. A secret project's card sent outside
it is shown as a warning. `--all` lists every card sent, in a terminal only.
In a pipe, or with `--quiet`, it prints one line of counts.

A card counts as sent when Lomet gave it to an AI through its hooks or MCP
tools (`brain_recall`, `brain_expand` and the hook). Lomet does not know
when an AI reads the markdown view's files or runs `lomet` commands such as
`lomet list` or `lomet show`, so those are not listed. A permanent delete
removes a card's send records with it.

## Upgrading the memory schema

Some Lomet updates move the memory schema to a new version. Opening an older
memory upgrades it. The upgrade cannot be reversed: a Lomet build from before
it refuses to open the newer memory. Before you upgrade, close anything that
uses the memory (Claude Code, the MCP server) and copy `brain.db` somewhere
safe.

To update Lomet itself, see
[Updating Lomet](getting-started.md#updating-lomet).

## The data folder

The data folder is `~/.lomet` (on Windows, `%USERPROFILE%\.lomet`). Set
`LOMET_HOME` to an absolute path to use another folder. `lomet where` prints
the path, and so do `lomet view` and the markdown view's `README.md`.

| Path                 | What it holds                                                                           |
| -------------------- | --------------------------------------------------------------------------------------- |
| `brain.db`           | The memory: one SQLite database, with `brain.db-wal` and `brain.db-shm` beside it       |
| `config.toml`        | Memory settings (optional)                                                              |
| `export/lomet-wiki/` | The markdown view (default `view.path`)                                                 |
| `backups/`           | A place for your own copies of `brain.db`. Lomet never writes or deletes anything in it |
| `view-hmac.key`      | The key Lomet uses to fingerprint files you edited after a delete                       |
| `eval/results.json`  | Test set results that `lomet usage` shows, only if you put them there                   |
| `hook-errors.log`    | Only when a hook failure could not be recorded in the database                          |

Lomet does not make backups. To make one, close your AI tools and copy
`brain.db`. If you keep copies in `backups/`, Lomet never deletes them, so a
card you delete for good stays in any copy made before the delete.

When Lomet creates the data folder, it sets it to mode 0700. A folder that
already exists keeps its mode, and `lomet doctor` warns when other users can
access it. `brain.db`, its `-wal` and `-shm` files, and the files Lomet
writes in the data folder get mode 0600. On Windows these modes do not
apply; the folder has the permissions of your user profile.

Several AI sessions and terminal commands can use the memory at the same
time. Keep the data folder on a local disk, not on a network drive or in a
synced folder: Lomet needs a file system that supports SQLite's
write-ahead log, and says so when it does not.

## Environment variables

| Variable         | What it does                                                                                                                                                                                                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LOMET_HOME`     | The data folder, as an absolute path. Default: `~/.lomet`                                                                                                                                                                                                                                 |
| `LOMET_PROJECT`  | The name of the project to use, for the AI's tools and for terminal commands. A secret project is picked by name only from inside its folder. A terminal command in a pipe or script picks any project by name only from inside its folder. If no project has that name, nothing is saved |
| `LOMET_THEME`    | `dark` or `light`: the color theme for your terminal background, for `lomet check`                                                                                                                                                                                                        |
| `LOMET_DEBUG`    | `1` prints the details of an internal error on stderr                                                                                                                                                                                                                                     |
| `NO_COLOR`       | Any value that is not empty turns color off. A terminal keeps bold text                                                                                                                                                                                                                   |
| `CI`             | Any value that is not empty or `false` gives `lomet check` plain output, with no summary line                                                                                                                                                                                             |
| `GITHUB_ACTIONS` | `true` counts as `CI`, and makes `lomet check` default to `--format github`                                                                                                                                                                                                               |
| `TZ`             | The time zone for local dates, such as the 3 questions a day of `lomet ask`                                                                                                                                                                                                               |

These belong to Claude Code, and Lomet reads them:

| Variable                                  | What Lomet does with it                                                                                                                                                                               |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLAUDE_CONFIG_DIR`                       | `lomet install claude-code` finds `settings.json` there. Default: `~/.claude`                                                                                                                         |
| `CLAUDE_PROJECT_DIR`                      | The hooks find the session's project from it                                                                                                                                                          |
| `CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION` | `1` means a command runs inside Claude Code. Lomet then treats it as run by an AI, not by a person at the keyboard. `lomet delete --finish --confirm-checked` checks only `CLAUDE_CODE_CHILD_SESSION` |

Codex's own variable, which Lomet reads:

| Variable     | What Lomet does with it                                                                        |
| ------------ | ---------------------------------------------------------------------------------------------- |
| `CODEX_HOME` | `lomet install codex` names `config.toml` there as the file to paste into. Default: `~/.codex` |

To set `LOMET_PROJECT` for one terminal session, in a POSIX shell (macOS,
Linux, Git Bash):

```sh
export LOMET_PROJECT="Client A"
```

In PowerShell:

```powershell
$env:LOMET_PROJECT = "Client A"
```

An AI tool you start from that terminal inherits it. For an AI tool you
start another way, set it in the tool's MCP settings, under `env`.

### config.toml

`config.toml` is a strict subset of TOML: tables, strings, booleans,
integers, single-line arrays and comments. Unknown keys are errors.

| Key                  | Default               | What it does                                                                    |
| -------------------- | --------------------- | ------------------------------------------------------------------------------- |
| `view.enabled`       | `true`                | Keep a readable markdown copy of your memory                                    |
| `view.path`          | `"export/lomet-wiki"` | Where the markdown view goes, as a relative path inside the data folder         |
| `view.exclude_kinds` | empty                 | Kinds (`fact`, `preference`, `event`, `rule`) to leave out of the markdown view |

```toml
[view]
enabled = true
path = "export/lomet-wiki"
exclude_kinds = ["event"]
```

When you change `view.path`, Lomet stops updating the old folder and leaves
it as it is. Delete the old folder yourself. Until you do, a permanent delete
whose text is still in it says it is not finished.

### The markdown view

When `view.enabled` is true, Lomet writes your current cards as markdown
pages: `README.md`, `index.md`, `rules.md`, `log.md`, and one page per scope
under `topics/`. Cards waiting for approval are shown only as a count. Lomet
rewrites only the pages that changed.

Each page starts with one line in Thai. It says Lomet made the file and that
your edits wait for your approval.

You can edit the pages. Lomet does not overwrite a page you changed; it only
removes lines for cards that are no longer shown or were deleted. It queues
each change it finds as a pending card, which waits in `lomet ask` until you
confirm it. `lomet ask` labels it "A change in the markdown view" and says
Lomet cannot tell who made it: any program that can write those files, an
AI with a file tool among them, makes the same kind of change. Read it
before you say yes. Lomet never writes into a `mine/` folder in the view.
