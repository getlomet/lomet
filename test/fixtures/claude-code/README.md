# SYNTHETIC Claude Code transcripts

Every `.jsonl` file here was written by hand for the Claude Code scorer tests
(`test/unit/eval/claude-code/`). None was recorded from Claude Code, and none
is an evaluation task. Each file starts with a `{"type":"synthetic", ...}`
line saying so; the scorer reads that line as an unknown event and skips it.

The shapes follow the `claude -p --output-format stream-json --verbose
--include-hook-events` events the scorer reads (`system` init, hook_response
and compact_boundary, `assistant`, `user` tool results, `result`). Replace or
extend them with real recorded transcripts after the first approved run.
