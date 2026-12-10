# Voice for CLI copy

These rules apply to every string in `src/messages.ts`. A maintainer reviews
every change to that file.

## General rules

1. Use plain words and short sentences in simple English.
2. No jokes, no sarcasm, no emoji. No em or en dashes.
3. Result lines never name Tenu. Developers scan and grep them.
4. Copy must read the same with `--no-unicode` and `NO_COLOR`; it is plain text.

## Tenu in the CLI

1. Tenu speaks in two places only: the one summary line at the end of
   `lomet check`, and the `lomet init` welcome.
2. Never in errors, warnings, stderr or refusals, and never in memory
   commands (ask, morning, usage, view, where, changes, doctor, delete) or
   their help. Do not name the ask box after Tenu.
3. Never in text an AI reads: MCP replies, hook context, JSON, annotations.
4. Never with `--quiet` or in CI.
5. A Tenu line must carry a count or a fact, except the fixed `lomet init`
   welcome. No catchphrases. Only the counts change from run to run, not
   the wording.

## Lines in use

- `lomet check is experimental. Some lines it flags may still be correct.` (first line of text output, not in `--quiet`; see D20 in [architecture.md](./architecture.md))
- `!  line 12 is out of date`
- `?  line 18 expires in 3 days`
- `✓  line 4 is current`
- `✓  14 facts checked, all current`
- `-  line 9 not checked: no package.json`
- `Tenu spotted 1 stale fact and 1 expiring soon.`
- `Tenu spotted N stale facts.`
- `Tenu spotted N stale facts and N expiring soon, and could not check N.`
- `Tenu found N facts expiring soon.` / `Tenu found 1 fact expiring soon.` (only `?` results)
- `Tenu found N facts expiring soon and could not check N.`
- `Tenu found no facts to check.` (the run found no facts)
- `Tenu found nothing stale. All facts still true.`
- `Tenu could not check N facts.` (unchecked results; never presented as a pass)
- `Tenu spotted N stale facts and could not check N.`
- `Created lomet.yaml` / `Tenu will watch your facts from here. Run `lomet check` any time.`
