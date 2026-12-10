<!-- SPDX-License-Identifier: Apache-2.0 -->

# Claude Code hooks

Lomet ships two Claude Code hooks in the `lomet` binary.
`lomet install claude-code` writes
them into `~/.claude/settings.json` (see "Settings by hand" below for the
manual fallback).

| Command                    | Event              | Matchers                                | What it does                                                                         |
| -------------------------- | ------------------ | --------------------------------------- | ------------------------------------------------------------------------------------ |
| `lomet hook session-start` | `SessionStart`     | `compact`, `startup`, `resume`, `clear` | Sends the user's approved pinned rules to the AI as `additionalContext`.             |
| `lomet hook user-prompt`   | `UserPromptSubmit` | none                                    | Keeps the prompt in `recent_prompts` for 24 hours, for quote checks. Prints nothing. |

## What Lomet relies on

This section follows Claude Code's
[hooks documentation](https://code.claude.com/docs/en/hooks) and
[headless documentation](https://code.claude.com/docs/en/headless).

Input (JSON on stdin, one object):

- Every event: `session_id` (string) and `hook_event_name` (string). Lomet
  also gets `transcript_path`, `cwd`, `permission_mode` and others, and
  reads only `cwd` of those.
- `SessionStart`: `source`, one of `startup`, `resume`, `clear`, `compact`
  or `fork`. `compact` means the session was just compacted, and `fork`
  that it was forked from another session. Lomet registers a matcher for
  the first four only, so a forked session gets no rules from Lomet.
- `UserPromptSubmit`: `prompt` (string).

Both hooks pick the session's project from the `CLAUDE_PROJECT_DIR`
environment variable, which Claude Code sets to the project root where the
session started, or from `cwd` in the input when that is not set
(`docs/memory-design.md` section 9). A missing or unusable folder does not
fail the hook: the session then gets the rules of Me only.

Output (on exit 0, Claude Code parses stdout as JSON):

- `hookSpecificOutput.hookEventName` and
  `hookSpecificOutput.additionalContext`: text added to the AI's context.
- `systemMessage`: a message shown to the user.
- Plain, non-JSON stdout from `SessionStart` and `UserPromptSubmit` is added
  to the AI's context. So the prompt hook prints nothing on success.
- Claude Code caps each hook output string at 10,000 characters. Above that
  it saves the text to a file and gives the AI a short preview. Lomet caps
  its own context at 8,000, so the rules arrive in full.
- Exit code 2 from `UserPromptSubmit` rejects the prompt. Lomet always exits
  0, so it never blocks a session or a prompt.
- `timeout` is in seconds.
- A command hook has two forms. Shell form: `command` is a line that a
  shell runs. Exec form: `command` is the program and `args` its
  arguments, and Claude Code starts the program with no shell. On Windows,
  Claude Code runs a shell-form hook in Git Bash, or in PowerShell when Git
  Bash is not installed. So `lomet install claude-code` writes the
  hooks in exec form on Windows, and in shell form on macOS and Linux.
  Use Claude Code 2.1.318 or newer on Windows, which has the exec form.

## Behavior

`lomet hook session-start`:

- Reads the pinned rules the user approved: cards with `kind = 'rule'`,
  `status = 'current'`, `pinned = 1` and no label, through the AI-visible
  producer in `src/memory/visible.ts`. Pending, paused, rejected, archived,
  superseded and unclear cards, unpinned rules, and pinned cards that are
  not rules never go out. A canary test covers this channel.
- Sends them oldest first, verbatim, with control characters and ANSI
  escapes removed. A rule's later lines are indented under its item. The
  context is capped at 8,000 characters. A rule that does not fit is left out,
  and the last line says how many were left out.
- Reads the rules, records one `hook_runs` row (`source`, `outcome`,
  `rules_sent`, `rules_left_out`, `error_code`) and a `fact_uses` row with
  channel `hook` and client `claude-code` for each rule sent, and prunes
  `recent_prompts` older than 24 hours, all in one transaction. So a card
  that another process pauses or deletes meanwhile is either sent and
  recorded, or not sent. If the record fails, no rule is sent.
- When there is no pinned rule, it prints nothing.

`lomet hook user-prompt`:

- Records the prompt in `recent_prompts` with its session id and the
  project it was typed in (found as for SessionStart, NULL for Me; a quote
  is checked only against prompts of the card's own layer),
  unless it is blank, and prunes rows older than 24 hours, in one transaction.
- Prompts are never sent to the AI, written to markdown or written to a log.

### What `recent_prompts` stores

- The text of every prompt typed in Claude Code while the hook is installed,
  from every project, not only the current one. The hook is installed in the
  user settings, so it runs in every session.
- Not only typed prompts. `UserPromptSubmit` also fires in these cases:
  - `claude -p` run without `--bare`, which loads hooks as an interactive
    session does;
  - session-scoped scheduled tasks, including each `/loop` run;
  - a background subagent reporting back to the session that started it;
  - a message another session sends to your conversation.

  Pasted text arrives expanded. The hook input has no field that says who
  wrote the prompt. Lomet stores all of these prompts, so such a prompt can
  verify a quote and tie a card text as if you typed it. A script that runs
  `claude` with untrusted text in the prompt should keep Lomet's hook out of
  that run. Use `--bare` (skips hooks; needs `ANTHROPIC_API_KEY`),
  `--settings '{"disableAllHooks": true}'`, or a separate `LOMET_HOME`.

- Each row keeps the prompt text, the session id, the project (or none) and
  the time. Rows older than 24 hours are deleted on every hook run.
- Obvious secrets are replaced with `[redacted]` before the row is written:
  tokens starting with `sk-` or one of the GitHub prefixes `ghp_`, `gho_`,
  `ghu_`, `ghs_`, `ghr_` (at least 20 characters after the prefix),
  `github_pat_` tokens (at least 22), AWS key ids (`AKIA` or `ASIA` and 16
  uppercase letters or digits), and PEM blocks from `-----BEGIN` to the end
  of the `-----END ...-----` line, or to the end of the prompt when there is no
  `-----END`. Other secrets are kept as typed. A redacted prompt can no
  longer verify a quote that held the secret.
- The rows stay on this machine, in `brain.db` in the data folder. They are
  never sent anywhere.
- Deleted rows leave the database tables at once, but their text stays in
  `brain.db-wal` until the next WAL checkpoint.
- `lomet doctor` reports the row count and the oldest row
  (`recentPromptsSummary` in `src/memory/hook-store.ts`). A permanent delete
  (`lomet delete`) offers to remove every row.

## Failures are visible

Every run exits 0. On failure:

- The user sees a `systemMessage` with a fixed code, for example:

  ```text
  Lomet could not load your pinned rules (db-open). Claude Code will continue without them.
  ```

- For `session-start`, the AI also gets `additionalContext` telling it that the
  rules could not be loaded and to tell the user.
- A `hook_runs` row with `outcome = 'error'` records the failure. When that
  is not possible (the input had no valid source, the data folder or the
  database is unusable, or the write failed), `hook-errors.log` in the data
  folder gets one line: `<time> <hook> <source or -> <code>`. It holds the latest
  failure only, because data-fs writes whole files and has no append.
- A throw before the hook runs (reading stdin, loading SQLite) also exits 0
  with the `internal` message. An EPIPE on stdout or stderr is dropped,
  because Claude Code has already stopped reading.

More about how the hooks behave:

- A `source` other than `startup`, `resume`, `clear` and `compact` is
  `input-invalid`: the session starts without rules and the user is told.
  The settings Lomet writes do not run the hook for any other source.
- The rules are read and recorded in one `BEGIN IMMEDIATE` transaction.
  While another process writes, a hook waits for its lock. The hooks open
  `brain.db` with a 2 s busy timeout instead of the usual 5 s
  (`HOOK_BUSY_TIMEOUT_MS` in `src/cli/hook.ts`). A `session-start` run
  waits for the write lock at most four times (the WAL switch on a fresh
  database, a pending migration, the rules transaction, and the error run
  after it fails), `user-prompt` at most three; a read during WAL recovery
  could add one more. So the wait is 10 s at worst, below the 15 s timeout;
  normally the hook does not wait at all. When the lock does not come, the
  hook fails open as described above. Both hooks have a test with the write
  lock held.
- The input check reads only the fields Lomet uses and ignores the rest, on
  purpose: rejecting unknown fields would turn off the rules every time
  Claude Code adds a field. `docs/memory-design.md` section 5 rejects
  unknown fields for MCP tool arguments only.

| Code                 | Meaning                                                                                      |
| -------------------- | -------------------------------------------------------------------------------------------- |
| `input-unreadable`   | stdin could not be read.                                                                     |
| `input-too-large`    | stdin was over 1 MiB.                                                                        |
| `input-not-json`     | stdin was not UTF-8 JSON.                                                                    |
| `input-invalid`      | Not an object, the wrong event, or a missing or bad `session_id`, `source` or `prompt`.      |
| `data-dir`           | The data folder could not be found or created.                                               |
| `sqlite-unavailable` | This Node.js has no `node:sqlite`. The message says to update Node.js to 22.16 or newer.     |
| `fts5-unavailable`   | This `node:sqlite` has no FTS5 (Node.js 22.13 to 22.15). The message says to update Node.js. |
| `db-open`            | `brain.db` could not be opened or migrated.                                                  |
| `db-rules`           | The rules could not be read, or their run recorded. No rule was sent.                        |
| `db-write`           | An error run or the prompt could not be written.                                             |
| `internal`           | A Lomet bug. `LOMET_DEBUG=1` prints the stack on stderr.                                     |

## Settings by hand

`lomet install claude-code` adds the hooks to `~/.claude/settings.json`. It
is a dry run by default and shows the diff; `--yes` writes it, after a
backup. The JSON below is a fallback for adding the hooks by hand. It differs
from what `lomet install` writes only in shape: the install writes one
`SessionStart` group per matcher.

Both set `"timeout": 15` on each hook. That is a ceiling for Claude Code, not
a target. The hooks aim to finish far faster (one small SQLite transaction).
On any failure, including a busy database, they fail open: exit 0, a
`systemMessage`, and never a blocked session or prompt.

Use the absolute path of the Node.js binary and of `dist/cli.js`. After
`npm install -g @getlomet/lomet`, `dist/cli.js` is in the `@getlomet/lomet` folder under the
path that `npm root -g` prints:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "matcher": "compact|startup|resume|clear",
        "hooks": [
          {
            "type": "command",
            "command": "/abs/node /abs/lomet/dist/cli.js hook session-start",
            "timeout": 15
          }
        ]
      }
    ],
    "UserPromptSubmit": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "/abs/node /abs/lomet/dist/cli.js hook user-prompt",
            "timeout": 15
          }
        ]
      }
    ]
  }
}
```

On Windows, use the exec form, as `lomet install claude-code` does: the
Node.js binary in `command`, and the path of `dist/cli.js`, `hook` and the
hook name in `args`. Write each backslash twice in the JSON:

```json
{
  "type": "command",
  "command": "C:\\Program Files\\nodejs\\node.exe",
  "args": ["C:\\Users\\you\\lomet\\dist\\cli.js", "hook", "session-start"],
  "timeout": 15
}
```

Claude Code starts the exec form with no shell, so it works with or
without Git Bash, and the paths need no quotes. A shell-form line such as
`"C:\...\node.exe" "C:\...\cli.js" hook session-start` runs in Git Bash,
but not in PowerShell, which Claude Code uses when Git Bash is not
installed: PowerShell does not run a line that starts with a quoted path.

If the hooks fail on Windows, please
[open an issue](https://github.com/getlomet/lomet/issues).

Try one by hand (macOS and Linux):

```sh
echo '{"session_id":"s1","hook_event_name":"SessionStart","source":"compact"}' \
  | node dist/cli.js hook session-start
```
