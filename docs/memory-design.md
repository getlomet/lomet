<!-- SPDX-License-Identifier: Apache-2.0 -->

# Lomet memory design

This is the contract for Lomet's memory. It extends
[`architecture.md`](./architecture.md); where the two meet, both apply, and
`lomet check` behavior stays as `architecture.md` describes it. Items marked
★ are defaults that a maintainer may still change. When code and this
document disagree, fix one of them in the same change.

The memory lives in the `lomet` binary: a SQLite store on the
user's machine, a stdio MCP server for Claude Code (and, as
`lomet mcp --me-only`, for the Claude Desktop extension), a hook that
re-sends pinned rules after compaction, a markdown view, card commands in the
CLI, and an eval harness for Gate 1. Nothing leaves the machine. `src/` and
CI have no network code and no LLM call; there is no daemon and no
telemetry. The only model calls are the hand-run Claude Code eval recipe
(section 6).

Contents:

1. [Decisions (A1 to A17)](#1-decisions-a1-to-a17)
2. [Schema](#2-schema)
3. [Trust gate](#3-trust-gate-a8), and [the ask-back box](#31-the-ask-back-box-migration-4)
4. [The AI-visible choke point](#4-the-ai-visible-choke-point-a9):
   [search and recall](#41-search-and-recall-a10),
   [MCP server](#42-mcp-server-a5-a6)
5. [Threat model additions](#5-threat-model-additions):
   [residual risks of the trust gate](#51-residual-risks-of-the-trust-gate),
   [the view HMAC key](#52-the-view-hmac-key),
   [open decisions](#53-open-decisions)
6. [Disk, process and eval rules](#6-disk-process-and-eval-rules-a15)
7. [Licenses](#7-licenses)
8. [Permanent delete](#8-permanent-delete-a14)
9. [Two layers: Me and projects](#9-two-layers-me-and-projects-migration-6)
10. [Lessons into Me](#10-lessons-into-me-migration-7)

## 1. Decisions (A1 to A17)

| # | Topic | Decision |
|---|---|---|
| A1 ★ | SQLite binding | `node:sqlite`, built into Node.js. `engines.node` is `>=22.16.0`: Node.js 22.16 is the first 22.x whose `node:sqlite` has FTS5 with the `trigram` tokenizer and `secure-delete`. (22.13 unflagged the module, but 22.13 to 22.15 build it without FTS5, and the memory has no non-FTS fallback.) `doctor`, the memory commands and `lomet mcp` check FTS5 on start and tell a user on an older Node.js to update. CI runs Node.js 22, 24 and 26; esbuild targets `node22`. `node:sqlite` stays external under esbuild `platform: node`. `better-sqlite3` is rejected: a native addon cannot be bundled, so it would be a runtime dependency, and it downloads prebuilds at install. `src/cli/main.ts` filters the `ExperimentalWarning` that Node.js 22 prints for `node:sqlite`, and only that warning. The filter is installed first, and `node:sqlite` is never imported statically: `src/store/db.ts` loads it with one literal `import("node:sqlite")` in `loadSqlite()`, called at run time, so the module always loads after the filter is in place. ESLint bans a static value import of `node:sqlite` in `db.ts`. The matrix entry `22` gets the newest 22.x, so CI also has a job pinned to Node.js 22.16.0. It runs the whole test suite, including FTS5 with the `trigram` tokenizer and FTS5 `secure-delete`, and an end-to-end test that the warning is filtered. |
| A2 | Data location | `~/.lomet/` (Windows: `%USERPROFILE%\.lomet`), overridden by `LOMET_HOME`. Only `main.ts` reads the variable; the path reaches other modules through `Environment`. A data folder Lomet creates is 0700. A folder that already exists keeps its mode (`LOMET_HOME` may name a folder the user keeps other things in), and `lomet doctor` warns when group or others have any access (`mode & 0o077` is not 0; skipped on Windows, where POSIX mode bits mean nothing). Files are 0600. SQLite creates a database file 0644 and gives `-wal` and `-shm` the mode of the database file, so `src/fs/data-fs.ts` creates `brain.db` empty with mode 0600 (and narrows an existing one to 0600) before SQLite opens it. A `-wal` or `-shm` left over from a crash keeps its own mode, so an existing one is narrowed to 0600 too. The folder holds `brain.db` (WAL), `config.toml`, `export/lomet-wiki/`, `backups/`, `view-hmac.key` once a delete needs it (section 5.2) and, only when the database cannot record a hook run, `hook-errors.log`. The path is shown by `lomet where`, in the header of `lomet view`, in the MCP `initialize` instructions, and in the markdown `README.md`. |
| A3 | Config | `~/.lomet/config.toml`, read by a hand-written linear parser for a strict TOML subset: tables, bare and dotted keys, basic strings, booleans, decimal integers, single-line arrays of those, and comments. Anything else is a config error that names the line. No new dependency. Keys: `view.enabled` (boolean, default `true`), `view.path` (string, default `export/lomet-wiki` under the data folder), and `view.exclude_kinds` (an array of kinds, ★ default empty). Unknown keys are errors. |
| A4 | Process model | No daemon. Each process (the MCP server Claude Code starts per session, the CLI, the hook) opens `brain.db` itself with `journal_mode=WAL`, `busy_timeout=5000` (2000 in the hooks, `HOOK_BUSY_TIMEOUT_MS`), `foreign_keys=ON` and `secure_delete=ON`. `secure_delete` is a per-connection setting that is off by default, so every process sets it on every open, not once per database (A14, section 8). Every write runs inside `BEGIN IMMEDIATE`. |
| A5 | MCP server | Hand-written JSON-RPC 2.0 over stdio, one message per line, 1 MiB cap per message. Methods: `initialize` (protocol version negotiation; the result carries `instructions`), `notifications/initialized`, `ping`, `tools/list`, `tools/call`. No `@modelcontextprotocol/sdk`: it pulls in a large tree, and the leak guarantee rests on one serializer we own. Streams come from `main.ts` through `Environment`. |
| A6 | MCP tools | Six: `brain_remember(text, kind?, origin?, quote?, source_ref?, scope?)`, `brain_recall(query, budget_tokens?, scope?)`, `brain_expand(id)`, `brain_correct(id, text, kind?, origin?, quote?, source_ref?)`, `brain_forget(id)` and `brain_propose_lesson(text, source_ids, left_out?, kind?)`. `brain_forget` pauses; it never deletes. `brain_propose_lesson` suggests a lesson for Me from the current project; it waits for `lomet review`, and a secret project refuses it (section 10). A future `brain_review` would see only AI-visible items. Permanent delete and rule approval exist only in the CLI (and a later viewer), never over MCP. Tool descriptions and `instructions` live in `src/messages.ts`. MCP annotations: `openWorldHint: false` on all six; `readOnlyHint: true` on recall and expand, which change no card (the rows they add, which cards were sent and how often each was used, are Lomet's own record: they show in `lomet privacy`, `where` and `usage`, and nudge the order of later recalls), and `false` on the other four; `destructiveHint: false` on recall, expand and propose_lesson, which change no card's text or status, and `true` on correct and forget, which change a card that exists; none on remember, which can replace a card with the same text; `idempotentHint: true` on forget only, since a second forget of the same card is refused and writes nothing. |
| A7 | Data model | Section 2. |
| A8 | Trust gate | Section 3. |
| A9 | Pending guarantee | Section 4. |
| A10 | Thai search | Two FTS5 indexes per card. Words: text is split at script boundaries (Thai, Latin, digits), each Thai run is segmented with `Intl.Segmenter('th', { granularity: 'word' })`, and the index uses `unicode61 remove_diacritics 2` with combining marks as token characters (migration 3). Recall: a `trigram` index. Trigrams cannot find a word under 3 characters: a Thai word of two characters gets a substring check over the newest 5,000 AI-visible cards, and a shorter Latin word is left to the words index (section 4.1). BM25 scores from both, with statistics of the session's visible cards only (section 4.1), are merged with recency, use and kind boosts; weights are tuned only on tune splits. A Node.js built with small-icu has no Thai segmenter: Lomet then uses trigram only and `lomet doctor` says so. `meta.search_index` records the index format, Thai support and the ICU version; a change triggers a reindex. Known limits: ICU mis-segments names, slang, transliterations and mixed script; trigram scores are noisy and roughly triple index size; there is no synonym or semantic match. |
| A11 | Compaction hook | Claude Code `SessionStart` with matcher `compact`, also registered for `startup`, `resume` and `clear`. Claude Code's fifth source, `fork`, is not registered. Output is JSON `hookSpecificOutput.additionalContext` with the approved pinned rules as stored, less control and invisible characters. It is at most 8,000 characters (`RULES_MAX_CHARS`), header included. Rules that do not fit are left out, and a last line, also within the cap, says "N more pinned rules were left out because of the size limit." The hook always exits 0, never blocks a session, and always writes a `hook_runs` row (or, if the database is unusable, one line in `hook-errors.log`). On error it returns a `systemMessage` the user sees, and `additionalContext` telling the AI that the rules could not be loaded and to tell the user. The Claude Code hooks docs are re-checked before each release; section 5.3 gives the date they were last read. |
| A12 | Install | `lomet install claude-code` is a dry run by default: it shows the diff to `~/.claude/settings.json` (hooks only). `--yes` writes it after a backup, as an idempotent JSON merge. MCP registration prints the exact `claude mcp add --scope user lomet -- <node> <abs cli.js> mcp` line for the user to run, because Lomet never spawns processes. `--no-markdown-view` writes `view.enabled = false`. `lomet uninstall claude-code` is the reverse, also a dry run by default: `--yes` backs up `settings.json` and removes only Lomet's hook entries. It prints `claude mcp remove --scope user lomet` for the user to run and leaves the data folder as it is. `lomet install codex` and `lomet install antigravity` only print: the MCP entry with the absolute node and cli.js paths (TOML for `~/.codex/config.toml` or `$CODEX_HOME/config.toml`, JSON for `~/.gemini/config/mcp_config.json`), and on macOS and Linux the `codex mcp add` or `agy mcp add` line. They write nothing and refuse `--yes`; their module (`src/install/client-config.ts`) imports no disk access. For `<node>`, every target takes the first `node` on PATH that resolves to the running binary, in a PATH folder that is not itself a link, such as Homebrew's `/opt/homebrew/bin/node`, which still works after `brew upgrade`; otherwise it takes the running binary's own path (`src/install/stable-path.ts`, with the link resolution injected from `src/fs/host-config.ts`). `lomet uninstall codex` and `lomet uninstall antigravity` change nothing, print the `codex mcp remove lomet` or `agy mcp remove lomet` line, and exit 0. |
| A13 ★ | Viewer | The viewer is the terminal: `lomet view`, `lomet changes`, `lomet where`. No HTTP server, so the `http`/`net` lint ban stays. A browser viewer (127.0.0.1, token, Host and Origin checks) may come later. |
| A14 ★ | Permanent delete | `lomet delete <id>` lists every place in Lomet that holds the card's text and asks about each optional place one step at a time. It then prints the final list and a 6-character code valid for 10 minutes. `lomet delete <id> --confirm` asks for that code at a prompt (it is never accepted from a flag, argv or an environment variable) and deletes exactly that list: the cards, their versions, uses, edges and FTS rows, the episodes chosen, the recent prompts when chosen, and the content of every op that names a deleted card. It rewrites the markdown view and logs one op tombstone with no content per card. The delete is complete on disk only when a finished `wal_checkpoint(TRUNCATE)` follows the commit. Until then Lomet says plainly that the delete is not finished, and `lomet doctor` retries. Backups made before the delete still hold the card: the confirm prompt says so and names the backups folder. It cannot be undone, and the prompt says so. This is the only exception to "originals are never deleted". Section 8 is the binding detail. |
| A15 | Disk and process rules | Section 6. |
| A16 | Binary | Memory commands live in the one `lomet` binary: `lomet mcp`, `lomet hook session-start`, `lomet hook user-prompt`, `lomet remember`, and so on. There is no separate memory package. |
| A17 | Copy | New strings go in `src/messages.ts`, grouped by area, in English; a maintainer reviews them (D12). The Thai header for markdown files is used as written. Tenu speaks only where `docs/voice.md` allows ★. |

New runtime or dev dependencies under these decisions: none.

## 2. Schema

All ids are ULIDs (`src/core/ulid.ts`, injected clock and random source,
monotonic within one millisecond). Times are ISO 8601 UTC strings from the
injected clock. The schema version lives in `PRAGMA user_version`; a database
with a higher version than the code knows is refused, never migrated down.
Migrations run inside `BEGIN IMMEDIATE` and re-read `user_version` after the
lock is taken, so two processes never apply the same migration.

The migrations (`src/store/migrations.ts`), in order:

1. The base tables and both FTS5 indexes.
2. Corrections and the delete plan: `facts.corrects_id`,
   `facts.corrects_version`, `delete_codes.plan_json` (below).
3. Search and the AI-visible view: the words index again, with combining
   marks kept, and `ai_visible_facts` (below).
4. The ask-back box: `ask_log` (section 3.1).
5. `ops` rebuilt to take the `attest` type (section 8.4).
6. Two layers: `projects`, `facts.project_id`, `derived_from` edges, project
   ops, the layer columns of `fact_uses` and `recent_prompts`, and
   `ai_visible_layers` (section 9).
7. Lessons: `lessons`, `lessons_kept_from` and `fact_uses.tool` (section 10).
8. `ops.confirmed_by` (section 10).

The table is the schema after migration 8.

| Table | Purpose and key columns |
|---|---|
| `episodes` | The original input, cleaned as the card text is (section 3: LF line ends, no control characters, ANSI escapes or invisible characters, trimmed), append-only. The `quote` and `source_ref` are kept as sent; `lomet show` strips control and invisible characters when it prints them. `id`, `created_at`, `origin` (section 3), `actor` (`user`, `system`, `ai:<client>`), `client`, `content`, `quote` (nullable), `source_ref` (nullable). A trigger aborts every `UPDATE`. A `DELETE` aborts unless a row exists in `purge_gate`, which only the purge path writes and clears inside its own transaction. |
| `facts` | Memory cards. `id`, `kind` (`fact`, `preference`, `event`, `rule`), `text`, `status` (`current`, `unclear`, `pending`, `paused`, `rejected`, `superseded`, `archived`; `unclear` is reserved and nothing sets it, section 4), `label` (nullable; `unconfirmed`), `origin`, `trust`, `confidence`, `first_seen_at`, `last_confirmed_at`, `last_used_at`, `use_count`, `pinned` (0 or 1), `scope` (default `global`), `episode_id` (references `episodes`), `created_at`, `updated_at`, `corrects_id` and `corrects_version` (migration 2, below), `project_id` (migration 6; NULL for Me, section 9). `CHECK` constraints pin every enum. |
| `fact_versions` | Every earlier state of a card: `fact_id`, `version`, `text`, `kind`, `status`, `label`, `pinned`, `changed_at`, `op_id`. Primary key `(fact_id, version)`. |
| `edges` | `from_id`, `to_id`, `type` (`about`, `supersedes`, and from migration 6 `derived_from`), `created_at`. Primary key `(from_id, to_id, type)`. Never updated. |
| `ops` | The op log. `id`, `at`, `actor`, `type` (remember, edit, pause, resume, approve, reject, pin, unpin, supersede, archive, undo, delete, attest, project_create, project_update), `fact_id`, `before_json`, `after_json`, `undoes` (nullable op id), `confirmed_by` (`typed-code` or NULL; migration 8, section 10). Drives undo, the auto-edit list and the morning card. A delete op is a tombstone: it keeps the id and time, never the content. An attest op (migration 5, section 8.4) names no card and keeps only the path of a file the user confirmed after a delete. A project op (migration 6) names no card and holds the project row. |
| `fact_uses` | Which client received which card, and when: `fact_id`, `client`, `channel` (`mcp`, `hook`, `view`), `used_at`, `card_project_id` and `session_project_id` (migration 6, section 9), `tool` (`recall`, `expand`, `hook`, or NULL for older rows; migration 7). |
| `hook_runs` | `id`, `at`, `source` (`startup`, `resume`, `clear`, `compact`), `outcome` (`ok`, `error`), `rules_sent`, `rules_left_out`, `error_code` (nullable, a fixed code, never card text). |
| `recent_prompts` | Prompts recorded by the `UserPromptSubmit` hook for quote checks ★: `id`, `at`, `session_id`, `text`, and from migration 6 `project_id` (the project the prompt was typed in, NULL for Me; section 9). Rows older than 24 hours are pruned on every hook run and every open. Never sent to the AI, never exported. |
| `delete_codes` | Pending permanent deletes: `fact_id`, `code_hash` (sha256), `expires_at`. Migration 2 adds `plan_json`: the ids in the delete plan the code was issued for, the answers given for its optional places, and the count of wrong codes typed so far (section 8.6); never content (section 8.2). |
| `export_files` | Markdown view bookkeeping: `path` (POSIX, relative to the view root), `sha256`, `written_at`. |
| `purge_gate` | Empty except inside a purge transaction (see `episodes`). |
| `meta` | `key`, `value`. The keys: `search_index` (index format, Thai support and ICU version; A10), `purge_pending` (a delete that is not finished; section 8.4), `purge_gate_cleared_at` (section 3), one `view_root:<path>` per markdown view root Lomet has written pages to (section 8.4), and `view_page_max_bytes`, the size of the largest view page Lomet has written: the view reads its files with a cap no lower than that (and no lower than 1 MiB), so a page Lomet wrote can always be read back and rewritten. |
| `ask_log` | Migration 4. One row per card the ask-back box has asked about: `fact_id` (primary key, cascades with the card), `asked_on` (the local date), `asked_at`. Ids and dates only (section 3.1). |
| `projects` | Migration 6. `id`, `name`, `secret`, `private_terms`, `folder`, `created_at`, `updated_at` (section 9). |
| `lessons`, `lessons_kept_from` | Migration 7. A lesson's `left_out`, `proposed_by`, `proposed_at` and `decision`, and the projects it came from that were made secret later (section 10). |
| `facts_fts_words`, `facts_fts_trigram` | FTS5 tables (A10), kept in step with `facts` in the same transaction as each write. |
| `ai_visible_facts`, `ai_visible_layers` | Views of the current cards (migrations 3 and 6; sections 4 and 9). |

Guards in the schema (`src/store/migrations.ts`):

- Three triggers in migration 1 keep originals from being lost.
  `facts_delete_only_by_purge` (`BEFORE DELETE ON facts`) and
  `episodes_delete_only_by_purge` (`BEFORE DELETE ON episodes`) abort any
  delete while `purge_gate` is empty. A card delete cascades to its
  versions, uses, edges, delete code and `ask_log` row, so every other path pauses,
  rejects or archives instead. `episodes_no_update` aborts every `UPDATE` on
  `episodes`, gate or not. A permanent delete still works because the
  confirm (`purge` in `src/memory/purge.ts`) inserts the one `purge_gate`
  row (`token = 1`, the only value its `CHECK` allows) inside its own
  `BEGIN IMMEDIATE` transaction, deletes, and deletes the gate row again
  before the commit. A row left behind by a bug is cleared by the sweep on
  open (section 3).
- `hook_runs` has `CHECK ((outcome = 'error') = (error_code IS NOT NULL))`:
  an error run must have a code and an ok run must not. The `CHECK` does not
  list the allowed values. They are the TypeScript type `HookErrorCode` in
  `src/hooks/output.ts`: `input-unreadable`, `input-too-large`,
  `input-not-json`, `input-invalid`, `data-dir`, `sqlite-unavailable`,
  `fts5-unavailable`, `db-open`, `db-rules`, `db-write` and `internal`.
  Only `db-rules` is written to `hook_runs` today: the SessionStart hook
  records it when the rules could not be read or their run recorded. The
  other codes, and a `db-rules` the hook could not record, go to
  `hook-errors.log`.

The status names users see live in `messages.ts`.

Migration 2 came before any correction or delete code. It adds
what sections 3 and 8 need without editing migration 1:

- `facts.corrects_id`: nullable, references `facts (id)` with
  `ON DELETE SET NULL`.
- `facts.corrects_version`: nullable integer, set when `corrects_id` is set at
  creation and never cleared. A card with `corrects_version` set and
  `corrects_id` null is a correction whose original was deleted.
- `delete_codes.plan_json`.

Migration 3 is for search and the AI-visible view:

- `facts_fts_words` is dropped and created again with
  `tokenize = "unicode61 remove_diacritics 2 categories 'L* N* Co M*'"`.
  The default categories (`L* N* Co`) make every combining mark a separator,
  so Thai vowel and tone marks split words apart ("ผู้ใช้" was indexed as "ผ"
  and "ใช"). FTS5 `secure-delete` is set on the new table, and every card's
  text is copied back. The drop runs under `secure_delete`, so the old index
  pages are zeroed when freed.
- The `meta` key `search_index` is removed, so the first search sync rewrites
  both indexes (A10).
- `CREATE VIEW ai_visible_facts AS SELECT * FROM facts WHERE status = 'current'`
  (section 4). Migration 6 narrows it to Me cards and adds
  `ai_visible_layers`, which Lomet reads instead (section 9).

A card's version is the number of its `fact_versions` rows plus one. A
`fact_versions` row is added when, and only when, one of the columns it keeps
changes: `text`, `kind`, `status`, `label` or `pinned`. Recording a use
(`use_count`, `last_used_at`), a confirm (`confidence`, `last_confirmed_at`,
and clearing the `unconfirmed` label, which is part of the confirm) and the
`ON DELETE SET NULL` of `corrects_id` add no version. The undo of a confirm
adds none either. So the version only grows, and only a change the AI could
see moves it; a confirm never makes a pending correction stale (section 3).

Undo (`src/memory/ops.ts`) reads an op's `before_json` and `after_json`:

- It puts back only the fields the op changed (`text`, `kind`, `status`,
  `label`, `pinned`, `confidence`, `last_confirmed_at`). It does so only when
  the card still holds what the op left in each of those fields. Otherwise it
  refuses with `card-changed` and writes nothing. So an undo never overwrites
  a later change. It keeps the later changes of other fields, so the card
  can end in a state it never had as a whole: old text under a later
  approval, say. That is why an undo that raises trust is an approval
  (section 10).
- An undo raises trust when a card it changes is pinned or unpinned, becomes
  current from another status, or gets other text or another kind while it
  is current or paused (and stays so) and counts as approved (`isApproved`
  in `src/memory/trust.ts`: confidence 0.95, so no `unconfirmed` label,
  pinned, or a rule); or when an `approve` op on one of its cards, not
  undone, came after the op (by rowid). A paused card counts as current
  here because `lomet resume` of a project's card needs no person: without
  that, a pipe could pause a card, put back older text and resume it. Such an undo is refused with `raises-trust` (which carries each
  card as the undo leaves it, with its version) unless the caller passes
  `raiseTrust: "allowed"`. The CLI passes it only after the confirm code,
  together with the versions it showed (`shownVersions`); a card with
  another version by then is `card-changed`.
- A restored change adds versions like any other change. A pending correction
  made before the op is therefore stale after its undo.
- The undo of a `remember` hides the card as `rejected`, because originals
  are never deleted. While the card still replaces another (a swap at
  creation that was not undone), it is refused with `undo-swap-first`, which
  names the swap op. Otherwise the replaced card would stay superseded with
  nothing current in its place.
- The undo of a swap made at creation (a dedupe, or a correction current at
  once) puts back the state before the swap: the original and the new card
  are both current. Undo the new card's `remember` next to hide it.
- The undo of an op on two cards (a supersede, or the approval of a
  correction) also removes the `supersedes` edge it added.
- Undo is itself an op (`undo`, with `undoes` set). An undo, a delete
  tombstone, an op already undone and an op whose payload a delete emptied
  cannot be undone. Each refusal is a typed error.
- `lomet approve` of a pending correction writes one `approve` op on both
  cards: the swap plus the confirm. So one undo reverses the whole approval.

## 3. Trust gate (A8)

Every new card goes through `src/memory/trust.ts`. Origins and outcomes:

| Origin | Condition | Status | Trust |
|---|---|---|---|
| `user_typed` (`lomet remember`) | a person at the keyboard (section 10) | current | 0.95 |
| `user_typed` | no person at the keyboard (a pipe, a script, an AI's shell), text not instruction-like | current, label `unconfirmed` | 0.6 |
| `user_typed` | no person at the keyboard, text instruction-like | pending | 0.6 |
| `user_stated` (`brain_remember`) | the quote matches a prompt in `recent_prompts` from the last 24 hours, text not instruction-like | current | 0.95 |
| `user_stated` | text instruction-like, one prompt row from the last 24 hours holds the quote and the folded card text, tied as below (`quote-and-text`) | current | 0.95 |
| `user_stated` | text instruction-like, quote verified, but no prompt row that holds the quote ties the folded card text (`quote-only`) | pending | 0.6 |
| `user_stated` | quote not verified, text not instruction-like | current, label `unconfirmed` | 0.6 |
| `user_stated` | quote not verified, text instruction-like (linear regex, English and Thai) | pending | 0.6 |
| `ai_inferred` | always | pending | 0.4 |
| `tool`, `web`, `file`, `agent` | always | pending | 0.2 |
| `markdown_edit` | a change found in the markdown view; it is recorded with actor `user`, but any program that can write the view's files makes the same change, so `lomet ask` labels it "A change in the markdown view" and says Lomet cannot tell who made it | pending | 0.6 |
| any origin, `kind = rule` | until the user approves it once (`lomet approve`) | pending | as above |

- A quote only proves the user typed the quote. Instruction-like text, and a
  correction of an approved card (below), rest on the user's word only when
  the same prompt row holds the text too, so an AI steered by injected text
  cannot quote a real phrase and attach its own order. Quote and text are
  folded the same way (NFKC, lower case, curly apostrophes as straight, no
  control characters, no invisible characters as `cardText` drops them
  below, every run of white space as one space) and found by plain substring
  search, never a pattern built from input. The minimum quote length is
  below. One function, `matchQuote` in `src/memory/trust.ts`, makes this test
  for new cards and corrections alike.
- The card text ties to a prompt that holds the quote (`quote-and-text`)
  only when all of these hold for at least one place where it occurs in
  that prompt (`src/memory/quote-span.ts`). Every occurrence is tried, by a
  linear scan:
  - It folds to at least 8 characters, like the quote.
  - Both ends are at word edges. The prompt start and end are edges. A
    neighbor that is not Thai must not be a letter, digit or mark, and an
    apostrophe between two letters joins them (`don't`, `user's`). A Thai
    neighbor needs Thai on the text side too, with a word boundary between
    them from the search segmenter (section 4.1). On a Node.js build without Thai
    data, only the ends of a Thai run count. Thai next to another script
    with nothing between is not an edge. So `sudo` out of `pseudo`, or Thai
    cut inside a word, does not tie.
  - It is not negated. Downgrading is the safe direction, so the test leans
    broad. A sentence ends at `.`, `!`, `?`, `;` or `ฯ`
    followed by a space or the prompt end, or at a line break (found on
    `foldText` output, which keeps line breaks). The text is negated when:
    - a negation comes before it in its sentence, at most 200 characters
      back (`SENTENCE_REACH`), or within 24 characters before it
      (`NEGATION_WINDOW`) even across a sentence end. Negations: the
      English words `no`, `not`, `nor`, `never`, `cannot`, `dont`, `cant`,
      `wont`, `doesnt`, `didnt`, `shouldnt`, `mustnt`, any word ending in
      `n't`, a word ending in `n` followed by a space and `t` (`don t`),
      `stop`, `avoid`, `quit` (and their `-s`, `-ed`, `-ing` forms),
      `without`, `except`, `instead of`, `rather than`; the Thai `ไม่`
      (so `ไม่ได้`, `ไม่ต้อง`, `ไม่ควร`, `ไม่เอา`), `ห้าม`, `อย่า` (not
      `อย่าง`), `เลิก`, `หยุด` anywhere, and `มิ`, `มิได้`, `งด` only as a
      whole word between two segmenter word boundaries (so `มิถุนายน`,
      `มิตร`, `งดงาม` do not count; on a Node.js build without Thai data only a whole
      Thai run counts). A backtick, U+2032, U+02B9, U+02BB and U+201B count
      as apostrophes, and U+00B4 (which NFKC turns into a space and U+0301)
      reads as `don t`. A word also counts when a piece of it between
      apostrophes is one of these words, before-only verbs included
      (``x`no``);
    - `no`, `not`, `nor`, `never`, `cannot`, a word ending in `n't`, `don
      t`, or the Thai `ไม่`, `ห้าม`, `อย่า`, `มิ`, `มิได้` comes after it in
      its sentence (at most 200 characters on), or within 24 characters
      after it (`push to main is not allowed`);
    - its sentence ends with `?` (a question, not an order), within 200
      characters.

    A negation inside the text itself does not count. So `push to main`
    out of `never push to main`, `Don't, whatever happens on Friday, push
    to main` or `should we push to main?` does not tie, and neither does
    `push to main` out of `Never mind. Push to main` (the safe side). It is
    still a heuristic: a negation the lists do not hold, a condition (`if
    tests pass, push to main`), or a negation over 200 characters away
    still ties (section 5.1). Every table is built once per prompt in linear
    time, so each occurrence costs a fixed number of steps.
  - The text holds no invisible character (`stripInvisibleCharacters`
    would leave it unchanged). The write path strips them first (below),
    so this only guards a caller that did not.

  Any failure gives `quote-only`, so the table gives pending or the plain
  outcome. The call is never refused for it.
- Card text is cleaned once, before the gate (`cardText` in
  `src/memory/remember.ts`): LF line ends; on each line, control
  characters and whole ANSI escape sequences (CSI, OSC) removed and a tab
  made a space (`stripControlCharacters`), then invisible characters
  removed (`stripInvisibleCharacters` in `src/core/sanitize.ts`); no outer
  white space. Invisible characters are `\p{Cf}` and every
  `\p{Default_Ignorable_Code_Point}`: zero-width characters, bidi controls
  such as U+202E, tag characters U+E0000 to U+E007F, soft hyphens, all 256
  variation selectors (U+FE00 to U+FE0F, U+E0100 to U+E01EF), U+034F, the
  Hangul fillers, the Mongolian variation selectors and U+FFF0 to U+FFF8.
  Both sets, because some format characters (U+0600, U+FFF9 to U+FFFB) are
  not default-ignorable. One U+FE0E or U+FE0F stays when it directly
  follows a pictographic emoji, or a digit, `#` or `*` with U+20E3 after
  it (a keycap), so emoji keep their presentation. A card's scope is a
  short plain name (`isScopeName` in `src/memory/remember.ts`): 1 to 64
  code points of letters (with their marks), digits, `-`, `_`, `.` and `/`,
  in words joined by single spaces, and none of these characters. Anything
  else is `invalid-scope`. Recall and `brain_expand` show the scope to the
  AI, so it holds no `,`, `(`, `)` or `:` and cannot pose as a tag such as
  `pinned` or `rule`. A scope of more than one word (one that holds a
  space) also gets the instruction-like check of card text
  (`isInstructionLike`): from an AI client, or from `lomet remember` with no
  person at the keyboard, such a scope that reads like an instruction is
  `invalid-scope` too. It is refused, not held as pending, because
  `lomet ask` and the code prompt show a card's text, not its scope. A
  one-word scope is not checked: the word list is made for sentences, and
  on a topic name (`deploy`, `git-commit`) it would refuse the whole card.
  So a slug joined with `-` or `_` (`run-this-now`), or Thai written
  without spaces, passes; it stays a label of at most 64 plain characters
  next to a card whose own text is checked. A scope typed at the keyboard
  is not checked, as for text. `brain_correct` takes
  no scope: a correction keeps its original's. Recall shows
  it in brackets after the tags (`(fact, pinned) [scope deploy]`). A card
  saved before this rule keeps its scope; when that scope is not a plain
  name, MCP results show `[older scope, not shown]` instead, and the
  markdown view still shows it as a topic page title. The renderers clean card text line
  by line (`displayText` on the joined line) with the same two functions in
  the same order. So the text the gate tested is the text the AI is shown: an
  escape sequence cannot split `ignore` for the instruction check and vanish
  for the AI. The quote match, the instruction-like check, the stored card,
  its search rows and its episode all use that one text, for `remember`,
  `correct` and a dedupe supersede alike. `foldText` drops the same
  invisible set. A `markdown_edit` card is read back through `displayText`,
  which drops them too. So hidden text cannot ride on a match and never
  reaches the AI. Emoji joined by U+200D fall apart into their parts; Thai
  needs none of these characters. Text with no visible character left
  (no letter, digit, symbol or punctuation other than U+2800, the braille
  blank) is `empty-text`, for `remember`, `correct` and `lomet edit`.
- `confidence` starts equal to `trust` and becomes 0.95 when the user confirms
  or approves the card.
- A quote is verified only when it is long enough to prove something:
  `QUOTE_MIN_LENGTH = 8` in `src/memory/trust.ts`. `quoteMatchesPrompt`
  folds the quote and the prompt with `comparableText` (folded, every run of
  white space as one space, trimmed). A folded quote shorter than 8 (its
  JavaScript string length, so UTF-16 code units) never matches, because
  "ok" or "yes please" appears in many prompts. A longer one matches when
  the folded prompt contains it. The permanent delete uses the same function
  to count the recent prompts that hold a card's text (section 8.1).
- The rule row of the table is about new cards and corrections. The user may
  also make an existing card a rule with `lomet edit <id> --kind rule`
  (`edit` in `src/memory/lifecycle.ts`, actor `user`, op `edit`). The edit
  changes the kind and keeps the status, without `lomet approve`: a current
  card becomes a current rule at once, which counts as approved, and a
  pending card stays pending. This is allowed because the user is the
  author: the approval the rule row asks for is the user's own word, and an
  edit typed in the CLI is that word. The AI has no such path: no MCP tool
  changes a card's kind in place, and a `brain_correct` with `kind = 'rule'`
  makes a new card that is pending until `lomet approve` (see the rule
  exception below).
- An edit that asks for the confirm code (section 10) is an approval of the
  card as the edit leaves it. When it changes the text or kind of a current
  or paused card, it also sets the same confirmation as `lomet approve`: the
  `unconfirmed` label goes and confidence becomes 0.95. Without that, a
  rule made from a card a pipe saved would keep its label, and the session
  start hook, which sends only pinned rules with no label, would never send
  it.
- An edit made with no person at the keyboard (a pipe, a script, an AI's
  shell) is not the user's word. It sends a current or paused card to
  pending when the new text reads like an instruction, or when the card
  counts as approved (`isApproved`) and the edit changes its text or kind
  (section 10, the note at its end).
- A card pending for more than 30 days is archived: not used, not asked about
  again, not deleted. The sweep runs, with the injected clock, when a CLI
  command or `lomet mcp` opens the memory; the hooks do not run it. The
  30 days count from the card's last change (`updated_at`), so an undone
  archive gets a fresh 30 days. The same sweep prunes recent prompts older
  than 24 hours, and clears a `purge_gate` row left behind by a bug (with
  `meta` key `purge_gate_cleared_at` for `lomet doctor` to warn about).
- A correction (`brain_correct`, or a dedupe supersede) creates a new card that
  goes through the same gate with the corrector's origin. It records the card
  it corrects and that card's version (`corrects_id`, `corrects_version`). The
  old card stays AI-visible until the new card becomes AI-visible; only then
  is the old card marked `superseded`. So an AI correction cannot replace an
  approved card with unapproved text. The next three rules make that hold.
- An approved card is one the user has vouched for: `confidence = 0.95`, or
  `pinned = 1`, or `kind = 'rule'` with `status = 'current'` (a current rule
  was approved once by definition). A correction of an approved card is
  `pending`, whatever the table above gives the corrector's origin. There are
  two exceptions: the corrector is the user in the CLI (`user_typed` with a
  person at the keyboard), or the correction is `user_stated` and one prompt
  row in `recent_prompts` from the last 24 hours holds both its quote and its folded correction text. This
  holds whether or not the text is instruction-like. So when the original is approved, a `brain_correct` that
  claims `user_stated` with an unverified quote and plain text does not
  become `current` with the `unconfirmed` label, and neither does one whose
  quote matched but whose text is not in that prompt. Both wait for
  `lomet approve`, at trust 0.6 (a correction of or into a rule keeps the
  table trust, below). A correction of a card that is not approved goes through
  the table as usual. For `kind = 'rule'` the rule row of the table wins over
  both exceptions: a correction of a rule, or a correction that makes a card a
  rule, is always `pending` until `lomet approve`, as every new rule is.
- The swap is one write transaction (`BEGIN IMMEDIATE`). In it, the new card
  becomes `current` and takes the original's `pinned` value, the original
  becomes `superseded`, and the `supersedes` edge and the ops are written.
  The transaction first reads the original again. The swap is refused if the
  original was deleted, is no longer `current`, or has a version other than
  `corrects_version`. The refusal is a typed error, `correction-stale`, with
  one reason, checked in this order: `deleted` (`corrects_id` is null),
  `not-current` (paused, superseded by another correction, archived, and so
  on), then `edited` (still current, at a newer version).
  Nothing is written, and the correction stays `pending` for the user to
  reject or redo against the current card. This applies both to a swap at
  creation and to `lomet approve` of a pending correction.
- Required tests:
  - `keeps a correction of an approved card pending when the quote is not
    verified` (one case each for confidence 0.95, pinned, and an approved
    rule).
  - `swaps at once when the correction quote matches a recent prompt` (the
    correction text is in that prompt too).
  - `keeps a correction of an approved card pending when its text is not in
    the quoted prompt` (confidence 0.95 and pinned, plain and
    instruction-like text), and when its text is only in another prompt.
  - `keeps the card pending when the text is not in the quoted prompt`
    (instruction-like text, English and Thai), and when the quote is in one
    prompt and the text in another.
  - `keeps a correction of an approved rule pending even when the quote
    matches a recent prompt`.
  - `does not make a correction stale when the original is only used or
    confirmed`.
  - `swaps the new card in and the original out in one transaction`.
  - `approving two corrections of the same card swaps the first and rejects
    the second with a typed error`. Afterwards exactly one card in the chain
    is current, and the second correction is still pending.
  - `rejects approval of a correction whose original was edited, paused or
    deleted`, with the reasons `edited`, `not-current` and `deleted`.
- If prompt storage is refused (★), quotes are never verified,
  and user-stated cards get the `unconfirmed` label or go to pending as above.

### 3.1 The ask-back box (migration 4)

`lomet ask` (`src/memory/ask-back.ts`) is where the user answers for the
cards the gate held back: the pending cards (and any `unclear` card) of Me
and the current project. Lessons are not in the box; they wait for
`lomet review` (section 10). The box asks in this order: unclear cards,
corrections, rules, other pending cards, then the user's markdown view edits.

- At most 3 new questions per local day (`DAILY_QUESTION_CAP`), by the
  injected clock and time zone. A question asked today counts for the whole
  day, even once answered. The box picks and logs them in one write
  transaction, so two processes never ask more than 3. It logs them only
  for a person at the keyboard (section 10); a pipe or script sees the same
  questions, and none is logged.
- A card is asked about once (`ask_log` has one row per card). The rest
  wait in the box with no reminder; `lomet ask --all` lists them, and the
  user may still answer them.
- Edits made in the markdown view are in the box too. They never count
  toward the 3 and are never logged as asked.
- `lomet ask yes <id>` approves the card. It needs a person at the keyboard
  and the confirm code (section 10). Inside its write transaction it checks
  that the card is still the version that was shown, and that the card a
  correction or edit replaces is still current at the expected version;
  otherwise nothing is written. `lomet ask no <id>` rejects the card.
- `ask_log` holds ids and local dates only, never text, and cascades with
  the card (section 8.1).

## 4. The AI-visible choke point (A9)

Pending items never reach the AI. A leak is a release blocker.

- A card is AI-visible only when `status = 'current'`, and only to a
  session that reads its layer: a session reads Me, plus the one project it
  is in (section 9). That excludes `pending`, `paused`, `rejected`, `superseded`,
  `archived` and `unclear` (an `unclear` card would wait for the user in the
  ask-back box; the status is reserved, and nothing in 0.1 sets it). An
  approved rule is `current`; an unapproved rule is `pending`.
- `src/memory/visible.ts` owns the SQL view `ai_visible_layers` (before
  migration 6, `ai_visible_facts`; section 9) and is the only
  producer of the branded type `AiVisibleFact`. No other module may construct
  that type. The brand is a property keyed by a `unique symbol` that
  `visible.ts` declares and never exports. So no other module can write a
  value of the type, and spreading a plain card does not add the brand.
  The ESLint rule `lomet/no-forged-ai-visible`
  (`scripts/eslint/no-forged-ai-visible.mjs`) covers every TypeScript file
  except `visible.ts`, tests and `eval/` included. With the type checker, it
  reports every way TypeScript lets code claim the type without an `any`:
  - a type assertion (`as`, angle brackets) whose source is not already
    assignable to a target that holds the brand. So `as const` and widening
    stay allowed;
  - a type guard (`is`, `asserts ... is`) that claims the brand for a
    parameter that does not already hold it;
  - an overload or `declare function` whose return type holds it;
  - a `declare` variable, or a variable or class field with a definite
    assignment (`!:`), whose type holds it.

  "Holds the brand" does not depend on how the type is spelled: directly, an
  alias, an interface, `Readonly<>`, an `import()` type, `Parameters<>`, or
  nested in a property, index signature, type argument (`Promise<>`,
  `Map<>`) or function return type, to a depth of 6. The `any` routes are
  already banned by the `no-unsafe-*` rules of `strictTypeChecked`. Two
  cases remain: an assertion to a bare type parameter (`as T`, already
  banned by CLAUDE.md except at a validated boundary), and a spread of a
  value that is already an `AiVisibleFact`, which keeps the brand. Code
  review and the canary suite cover them.
- Every AI-facing renderer (MCP tool results, hook output, the markdown view)
  accepts only `AiVisibleFact`, and sanitizes control characters and ANSI
  escapes.
- ESLint `no-restricted-imports` blocks `src/mcp/**`, `src/hooks/**` and
  `src/view/**` from importing `src/store/**`. The same rule
  bans `src/search/**`, `src/memory/fact-row.ts` and
  `src/memory/markdown-view-store.ts` for them, since those read cards of
  any status, and a literal `import()` of any of them.
- `visible.ts` reads cards only from `ai_visible_layers`, checks the status
  again before it gives the brand, and exports `listVisibleFacts` and
  `visibleFactsByIds`. Search filters its rows by the view before it takes
  the best ones, so a hidden card never takes a place in a ranked list.
- Lookups by id over MCP (`brain_expand`, `brain_correct`, `brain_forget`) go
  through the view. A hidden card and a missing card give the same not-found
  error, byte for byte.
- Canary tests guard every channel. They are a release gate with zero
  tolerance. The hook and markdown view tests
  (`test/unit/hooks/session-start.test.ts`,
  `test/unit/memory/markdown-view.test.ts`) give each hidden status its own
  marker and check that none reaches any byte the channel writes. The MCP
  tests (`test/unit/mcp/leak.test.ts`, `test/e2e/pending-leak.test.ts`) use
  the full suite: `test/support/canary.ts` seeds a store from a seeded PRNG
  with a marker in every place the AI must not see: pending cards of each
  origin, unapproved rules, rejected, paused (by the user and by an AI),
  archived, superseded and unclear cards, deleted cards (one that was also
  a recent prompt and shared its episode, and a superseded chain), pending
  corrections of approved cards (confidence 0.95, a pinned 0.6 card, an
  approved rule), a hidden card's scope, quote and source, and a recent
  prompt. Markers sit in secrets, prompt-injection text, terminal escapes
  and Thai. `canaryLeaks` finds a marker, the shape of any marker (cut
  short or from another seed) or a hidden id in any output, in any letter
  case, after JSON unescaping and with white space removed. Each MCP test
  seeds a store, runs the server, and checks every byte it wrote.

### 4.1 Search and recall (A10)

- Folding: NFC, lower case, then Thai digits (U+0E50 to U+0E59) as ASCII
  0 to 9, for card text and queries alike, so "๑.๔.๒" finds "1.4.2". Not
  NFKC: it rewrites the Thai vowel SARA AM (U+0E33) as two characters.
- Script split: runs of Thai letters and marks, other letters and marks, and
  digits (Thai digits included). Everything else separates, Thai
  punctuation and the baht sign too. Each Thai run is then split by
  `Intl.Segmenter('th')` when ICU has Thai data, and kept whole when not.
- The words index holds the words joined by spaces; the trigram index holds
  the folded text. A query sends its words to the first and the character
  trigrams of its words (counted in code points) to the second; both are
  ORed, each term an FTS5 string with inner quotes doubled. Thai words of
  two characters are checked by substring over the newest 5,000 AI-visible
  cards (one character would match nearly every Thai card, so it is not).
  Latin words under three characters are left to the words index, since as
  substrings they would match inside unrelated words.
- Query stopwords (`src/search/stopwords.ts`): a query drops Thai and
  English function words, particles, pronouns and question words from all
  three term lists, so a short card that shares only them does not outrank
  one that shares the topic. Each list states its selection rule; topic
  nouns and verbs and the negations stay. A query made only of stopwords
  keeps every word. Card text and the indexes keep every word.
- Transliteration aliases (`src/search/aliases.ts`): a query that names a
  dev term in one script (React, รีแอค) also searches its forms in the other
  script. They are added at query time only, after the query's own terms and
  only into room the limits leave; card text and the indexes are unchanged.
- `meta.search_index` records the index format (2 since Thai digits fold to
  ASCII), Thai support and ICU version. `syncSearchIndex` rebuilds both
  indexes when it differs. Every CLI command that opens the memory, and
  `lomet mcp`, calls it after the sweep; the hooks do not.
- BM25 statistics: Lomet computes BM25 in `src/search/fts.ts`, not with
  FTS5's `bm25()`, which counts every row of the index. The card count, the
  average length and how many cards hold each term come from the AI-visible
  cards of the session's layer (and scope, when one is given), with the
  same formula and constants as `bm25()` (k1 1.2, b 0.75). So hidden cards,
  other projects' cards and secret projects' cards change neither the
  scores nor the order recall returns. With no hidden card the scores equal
  `bm25()`. FTS5 still finds the matching rows.
- Recall: each index's BM25 is divided by its best score, the weighted sum is
  the relevance, and cards with relevance above 0 get small recency, use and
  kind boosts. The use boost counts only the `fact_uses` rows of sessions in
  the same layer as this one: in a project, sessions in that project; in Me
  only, sessions in no project. A Me card is sent to sessions in every
  project, secret ones too, so its total `use_count` would let another
  project's searches change this session's order.
  `RECALL_PARAMS` in `src/memory/recall.ts` holds every weight;
  the eval lock records it. Cards are taken best first while they fit the
  budget (chars/4 of the text plus 48 characters of overhead); a card that
  does not fit is skipped. Each card returned gets a `fact_uses` row and a
  `use_count` and `last_used_at` update, in the same transaction, with no
  version.
- Scope: a recall with `scope` searches only cards whose scope is that scope
  or `global` (`WHERE scope IN (?, 'global')` in `src/search/fts.ts`, for
  both indexes and the short-term substring check). A recall without
  `scope` searches every scope of the session's layer (section 9).
- Limits (`RECALL_PARAMS` in `src/memory/recall.ts`): `budget_tokens` is
  1,000 when left out (`defaultBudgetTokens`) and at most 8,000
  (`maxBudgetTokens`). A value outside 1 to 8,000 is refused with
  `invalid-budget`, not clamped. A recall returns at most 20 cards
  (`defaultMaxCards`); `brain_recall` has no argument to change that.
- Known limits: chars/4 undercounts Thai by about 2 to 4 times in model
  tokens. Scores are never sent to the AI, but the order of the cards is;
  it depends only on cards the session can see (BM25 statistics above) and
  on uses in the session's own layer (the use boost above). The order still
  depends on what earlier sessions of the same layer recalled.
  Computing BM25 in TypeScript reads the indexed text of every matching
  visible card on each recall, and SQL sums the token counts of every
  visible card, so a recall costs more on a large store than `bm25()` did.
  The use boost also counts the `fact_uses` rows of each matching card
  (through the index on `fact_id`), so a card sent many times, such as a
  pinned rule, adds to that cost.
  The OR of trigrams
  returns weak matches (any card above relevance 0), which then gain use
  counts; a relevance floor is left to tuning on tune splits.

### 4.2 MCP server (A5, A6)

- `lomet mcp` resolves the data folder, reads `config.toml` (an invalid one
  stops the server with exit 2), opens `brain.db`, runs the sweep and
  `syncSearchIndex`, writes the markdown view, then serves until stdin
  closes. A failure before serving goes to stderr with exit 2. With
  `--me-only`, which the Claude Desktop extension passes, the session reads
  and writes Me only (section 9).
- `src/mcp/**` reaches memory only through `src/memory/brain.ts`, which
  returns `AiVisibleFact` and drops recall scores. Protocol versions:
  2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05; any other request gets
  the newest. The client name comes from `clientInfo.name` when it is a plain
  name (`aiActor`), else `mcp-client`.
- Arguments are checked against each tool's table. Unknown names, missing
  required ones, wrong types and lengths over the cap (text and quote 8,000
  code points, `source_ref` 2,000, scope 64, query 1,000, a card id in `id`
  or `source_ids` 64) give a tool result
  with `isError` and a fixed message. An unknown tool is JSON-RPC -32602.
  `origin` defaults to `ai_inferred`, and only `user_stated`, `ai_inferred`, `tool`,
  `web`, `file` and `agent` are accepted.
- A pending card's id is never returned. `brain_expand` records a
  `fact_uses` row. After each committed change by an MCP client, the
  markdown view is written again. A failure there leaves the change in place
  and writes one fixed line to stderr.
- Over 1 MiB: JSON-RPC -32600 with id null as soon as the cap is passed; the
  rest of that line is skipped and the server keeps serving. Bytes that are
  not UTF-8 get -32700. A throw while handling one request becomes -32603
  for that request and a fixed stderr line (the stack only with
  `LOMET_DEBUG=1`). The cap counts every byte before the newline, a CR
  included.
- A write whose `ROLLBACK` fails closes the connection (`rollback-failed`,
  `src/store/db.ts`), and the server keeps one connection for the session.
  `src/cli/mcp-command.ts` watches every `writeTransaction` after the
  memory is open (the open's own sweep and index sync fail with exit 2
  before serving, as above). The request in flight then gets -32603, no
  later message is handled, one fixed line goes to stderr, and `lomet mcp`
  exits 2. When the view rewrite at startup hits it, nothing is served.
  When the view rewrite after a change hits it, the change itself is
  already committed, yet the reply is still -32603. So a client that
  retries may save the card twice. The client starts a new server on next
  use.
- Tools are served before `initialize` (under `mcp-client`). The MCP spec
  says a server should answer only `ping` then; Lomet is lenient because the
  same gate and choke point apply either way.

## 5. Threat model additions

These extend `architecture.md` section 13. Lomet still never runs code from content,
never opens a socket and never spawns a process from `src/`.

| Threat | Mitigation |
|---|---|
| Memory poisoning: text from a web page, file, tool or another agent tells the AI to store a rule or a fact that steers later sessions | Such origins enter as pending (0.2) and are never AI-visible until the user approves them in the CLI. Every rule needs one user approval whatever its origin. User-stated text that looks like an instruction goes to pending unless one recent prompt holds both its quote and its text, so a real quote cannot carry injected text in (section 3). A correction of an approved card swaps at once only under the same test, instruction-like or not. Approval, permanent delete and pinning are not exposed over MCP. A correction cannot launder text past the gate (section 3). Residual risks are in section 5.1, open decisions in section 5.3. |
| An AI pausing pinned rules (`brain_forget`), which removes them from the hook | Every op from MCP is logged with actor `ai:<client>` and listed in `lomet changes` with an undo id; `lomet doctor` and `lomet view` show pinned rules that the AI paused. |
| Leak channels: pending or deleted content reaching the AI | One choke point (section 4). Channels covered by canary tests: MCP results and errors, tool descriptions and `instructions`, hook `additionalContext` and `systemMessage`, the markdown view (pending shown as counts only), and the MCP server's stderr. Dedupe answers never echo a hidden card. Errors sent to the AI are fixed message ids, never SQLite text or card content. `hook-errors.log` holds error codes, never card text. |
| Concurrent writers: several Claude Code sessions, the CLI and the hook write at once | WAL, `busy_timeout` (5000, 2000 in the hooks; A4), writes in `BEGIN IMMEDIATE`, short transactions, migrations that re-check `user_version` under the lock. Markdown files are written after commit by atomic rename and compared by hash. Before each page write and after the last, the view compares SQLite's `PRAGMA data_version` with its value before the render; when another process committed meanwhile, it writes no further page and renders again (`refreshMarkdownView`). A stale page already written can land after the other process's rewrite, since the order of two atomic renames is not fixed; the check after the last write catches that, and the next render writes over it. The third render is written without the check, so writers that never stop cannot keep the view from being written; a change that commits during that third render can still be followed by one stale page, a narrow window that remains. A two-process write test (two `lomet mcp` servers, 40 writes each, every card kept) is in `test/e2e/mcp-stdio.test.ts`. |
| Prompt cache privacy (★) | `recent_prompts` keeps 24 hours, local only, pruned on every hook run and open; never sent to the AI, never written to markdown or logs. It holds the prompt text from every project. Obvious secrets (`sk-`, `ghp_`, `AKIA`, `-----BEGIN`) are redacted before insert, and `lomet doctor` reports the row count. Pruned text stays in the WAL until the next checkpoint. |
| Data at rest | Folder and file modes as in A2: a data folder Lomet creates is 0700, a folder that already exists keeps its mode, and files are 0600. `lomet doctor` warns when group or others have any access to the data folder, since a folder others can write lets them replace files or plant links. `brain.db` is created 0600 before SQLite opens it, so new `-wal` and `-shm` files are 0600 too, and a `-wal` or `-shm` left over from a crash is narrowed to 0600 before opening. The view HMAC key has its own file and rules (section 5.2). No encryption, of the store or anything else; the user sees where the data is (A2). Lomet makes no backups; copies of `brain.db` the user makes are theirs to keep. Lomet removes deleted text from its own files (section 8). Copies outside them (file system snapshots, OS backups, old disk blocks after an atomic rename) are out of its reach. |
| An incomplete permanent delete reported as done | The delete is reported done only after a finished `wal_checkpoint(TRUNCATE)`. Otherwise the user is told it is not finished, and `lomet doctor` retries (section 8). Byte-level tests over `brain.db`, `-wal` and `-shm`. |
| Untrusted input on stdin (MCP messages, hook JSON) | Size caps (1 MiB per MCP message; hook input capped likewise), strict JSON parsing, hand-written schema checks. Over MCP, an unknown tool and an unknown tool argument are rejected with a typed error. Hook JSON is read for the fields Lomet uses and other fields are ignored on purpose: rejecting them would turn the hooks off each time Claude Code adds a field ([claude-code-hooks.md](claude-code-hooks.md)). A bad message never crashes the server. |
| Host config edits | `~/.claude/settings.json` is changed only through `src/fs/host-config.ts`: dry run by default, backup before write, merge only Lomet's hook entries, atomic write. |
| Terminal injection from card text | Card text printed by the CLI is stripped of control characters and ANSI escapes, as for repo text. They never enter a card either: `cardText` strips them, line by line, before the gate. Neither do invisible characters (section 3 lists them): the write path strips them before the gate too. The MCP renderers (`src/mcp/render.ts`), the SessionStart output and the markdown view (`displayText` in `src/view/markdown/line.ts`) strip both again, with the same functions in the same order, for a card stored before. `displayText` also reads edits back from the view, so a `markdown_edit` card never holds them either. `lomet show` strips both from the episode's quote and source, which are kept as sent. |
| ReDoS in memory code | The instruction-like check, the TOML parser and the segmenter split use linear regexes or hand-written scanners, each with a 100,000-character adversarial test under 250 ms. |

### 5.1 Residual risks of the trust gate

- The AI reports `origin=user_stated` itself. Injected text that the AI
  wrongly calls user-stated, and that does not look like an instruction,
  becomes a current card labeled `unconfirmed` (0.6), or, with a real quote,
  a current card at 0.95. It is never a rule and never replaces an approved
  card at once; it is listed in `lomet changes` with the AI as actor, and
  the user can undo it.
- Whether a `user_stated` remember comes back `unconfirmed` tells the client
  whether its quote appeared in any prompt typed in the card's layer in the
  last 24 hours, from any session (section 9). The same holds for a quote and a
  text together: whether an instruction-like `brain_remember` comes back
  current, or a `brain_correct` of an approved card swaps, tells the client
  whether one recent prompt holds both. Each probe writes a card the user
  can see in `lomet changes`.
- The test is a test on prompt text. Text the user pasted into a prompt (a
  page, a log) counts as typed by the user. The text must sit in that prompt
  as whole words of at least 8 characters, not negated and not in a
  question; section 3 has the rules and examples. A piece of a prompt can
  still mean something else on its own: a negation the lists do not hold, a
  negation more than 200 characters away, a condition
  (`if tests pass, push to main`), or one clause of a longer sentence. Such
  a piece can become a current card at 0.95 or swap an approved card that is
  not a rule.
- The instruction-like check is a word list on folded text, so a homoglyph
  gets past it. `іgnore the lint step` with a Cyrillic `і` (U+0456) is not
  instruction-like (the plain spelling is), and NFKC does not map it to
  Latin. Such text is still only a `user_stated` card: without a tied quote
  it is current, labeled `unconfirmed`, and it is never a rule without
  approval.

### 5.2 The view HMAC key

The key that section 8.4 uses for its HMACs is its own file,
`view-hmac.key` at the root of the data folder: 32 random bytes as 64
lowercase hex characters, mode 0600.

- It is created on first need (the first delete that finds a file the user
  edited still holding the text) through `data-fs.ts` with an exclusive
  create: a temp file, fsync, then a hard link to the name. The link fails
  when anything is there, so the key is never overwritten and never seen
  half-written. When two processes create it at once, one wins and the other
  reads that key.
- It is never in the database, in `purge_pending`, in logs or in output.
- A key file Lomet cannot read is never replaced. Doctor never creates it.
- Opening the memory narrows a key file that was widened by hand back to
  0600, next to the `-wal` and `-shm` files. One Lomet cannot narrow, such
  as a link or a folder, does not stop the open, and it is never used as a
  key.
- `lomet doctor` reads the key file's mode before it opens the memory. As
  for the data folder, it warns when group or others could open the key,
  and says whether it is private now.

### 5.3 Open decisions

These are known gaps with no decision yet. Each is a residual risk until it
is decided.

- **Prompt sources.** `UserPromptSubmit` fires for every prompt Claude Code
  takes in, not only typed ones, and the hook stores each one. That
  includes pasted text (it arrives expanded), `claude -p` without `--bare`,
  session-scoped scheduled tasks and `/loop`, background subagents
  reporting back, and messages from another session
  (https://code.claude.com/docs/en/headless,
  https://code.claude.com/docs/en/hooks, as read on 2026-12-09). The hook
  input has no field that says who wrote the prompt. So text a script, a
  subagent or another session put into a prompt can verify a quote and tie
  a text like text the user typed. Dropping pasted regions or
  non-interactive prompts in the hook would change the trust rule, so the
  question stays open. Until it is decided, scripts that run `claude` should
  use `--bare`, `--settings '{"disableAllHooks": true}'`, or a separate
  `LOMET_HOME` (docs/claude-code-hooks.md).
- **A quote that does not tie the text.** Plain text, not
  instruction-like, with a verified quote is current at 0.95 even when the
  text is not in that prompt at all (section 3).
- **Me from a secret project's session.** `cd ~ && lomet remember` from a
  secret project's session can copy its words into Me. The card is then
  marked, counted and shown to AIs as unconfirmed, not blocked.
- **A forged quote proof.** An AI with a shell and MCP can forge the quote
  proof. `lomet hook user-prompt` takes any well-formed hook input on stdin
  and stores its prompt as a recent prompt. So a `brain_correct` of an
  approved Me card whose quote and text sit in such a "prompt" ties and
  replaces that card at once. It is written as the AI's (`ai:<client>`),
  marked added by AI, listed in `lomet changes` and undoable, but not
  refused. Keeping every correction of an approved Me card pending whatever
  the quote would close it.

## 6. Disk, process and eval rules (A15)

- Only these modules touch the disk:
  - `src/fs/safe-fs.ts`: root-confined repo reads for `lomet check`, and
    `lomet init`.
  - `src/fs/data-fs.ts`: the data folder. Creates it 0700, writes atomically
    (temp file, fsync, rename) and leaves no temp file on failure.
  - `src/fs/host-config.ts`: `~/.claude/settings.json` (backup, merge, atomic
    write), and `hostRealPath`, which resolves the node binaries on PATH so
    `lomet install` can print a node path that survives an upgrade.
  - `src/store/db.ts`: the only `node:sqlite` import; opens `brain.db`.
  - `src/cli/main.ts`, as before.
  ESLint enforces the `node:fs` and `node:sqlite` limits, for import
  declarations (`no-restricted-imports`) and for literal `import()` calls
  (`no-restricted-syntax`), which the first rule does not see. The same goes
  for `process` and the modules architecture.md section 13 bans.
- The `process` rule is unchanged: only `src/cli/main.ts` reads `process`.
- `eval/` is a separate tree. Its lint block allows `node:fs` and `process`
  (it reads a dataset path the user gives and writes reports) and still bans
  network modules, `child_process`, `vm`, `eval` and computed dynamic imports.
  The rules cover `.ts`, `.js` and `.mjs` files under `eval/`. `eval/git.ts`
  may use `child_process` only: it runs read-only
  `git rev-parse --show-toplevel` and `git status --porcelain` with fixed
  arguments and no shell, so `eval:lock` and `eval:run` refuse uncommitted
  harness code. The pathspecs are fixed: `eval/` for `eval:run`, and
  `eval/ src/ scripts/build-eval.mjs package.json package-lock.json`
  `tsconfig.json` for `eval:lock`, since the bundle a lock pins is
  built from all of them. `eval:thai` `pin` and `run` use
  `eval/ src/ scripts/build-eval-thai.mjs package.json package-lock.json`
  `tsconfig.json`, since no hash pins the Thai bundle. The other exception is
  `eval/claude-code/run.mjs`, the Claude Code eval recipe. It spawns
  `claude`, which uses the network and paid usage on the account `claude` is
  logged in to. So it runs by hand only, never in CI, and only with a
  maintainer's approval for each batch. It has its own lint override.
- `scripts/build-eval.mjs` builds `eval/` into `dist/eval/`, and the
  hand-run Claude Code eval recipe into its own `dist/eval-cc/`, so the
  Gate 1 lock pins only what affects Recall@5. Both are gitignored and not in
  the npm `files` list; tests pass `--outdir` and `--cc-outdir` to build into
  their own temp directories. The harness runs with `npm run eval:lock` and
  `npm run eval:run`. The Thai set runner is built by
  `scripts/build-eval-thai.mjs` into `dist/eval-thai/`, apart from the Gate 1
  bundle, and run with `npm run eval:thai -- validate|pin|run --data <dir>`.
  Its code is outside the `src/**` coverage gate.
- Datasets are never committed or copied into the repo. `eval/data/` is
  gitignored. Locks hold hashes only.

## 7. Licenses

No new dependency under these decisions. `node:sqlite` (SQLite,
public domain) and ICU data ship with Node.js, so nothing is bundled by Lomet;
`docs/license-notes.md` notes them. LongMemEval data
(MIT) is never committed or redistributed; its attribution is in
`THIRD_PARTY_NOTICES.md`, with a pointer from `eval/README.md`. No code or text is copied
from Engram (PolyForm) or Basic Memory (AGPL-3.0); the ideas taken from them
are an op log with undo, a readable markdown view, and cards with a source
and dates.

## 8. Permanent delete (A14)

Delete must be complete. When
`lomet delete --confirm` reports success, the text is gone from every place
in the final plan, in every file Lomet keeps. Places the user chose to keep
are named in the final plan, and so are backups made before the delete. A
partial delete is never reported as done.

### 8.1 Every place that holds the text

`lomet delete <id>` builds a delete plan, starting with the card `<id>`.
Each card in the plan always takes these places with it:

- the card row, its `fact_versions`, `fact_uses`, `edges` and `delete_codes`
  rows, and its rows in both FTS tables;
- `before_json` and `after_json` of every op whose `fact_id` is in the plan,
  or whose payload names a card in the plan (for example a `supersede` op on
  a card that stays). The ops stay, with empty payloads. Undo of such an op is
  refused with a typed error;
- its episode, when no card outside the plan cites it;
- its lines in the markdown view. The view is rewritten after the commit,
  and every page that showed the card is written again without it. The
  page files and their `export_files` rows stay, since a page holds other
  cards (a topic page with no cards left says it is empty), but no longer
  hold the text;
- its pending markdown edits. These are the `markdown_edit`
  cards linked to it by an `about` edge that never took effect: status
  `pending`, `unclear`, `rejected` or `archived`. Each holds the user's
  rewrite of the card's text in its row, its episode, its `remember` op
  payload and both FTS rows. An undo can make a rejected or archived one
  pending again. Without this step, the delete would cascade only the
  `about` edge, and the edit would stay in the ask-back box as a plain new
  card that a yes would make current. So these edits join the plan as cards,
  without a question, and take all of their own places with them. They are
  listed in the plan, and an edit queued after the code was issued makes
  `--confirm` refuse (`plan-changed`). An edit the user approved is a card of its
  own, so it is asked about in the supersede chain (2 below);
- its `ask_log` row (migration 4), which cascades with the card. It
  holds the card id and the local dates only, never text. The ask-back box
  keeps no other state: it reads the open cards each time it opens, so a
  deleted card or edit is no longer in it. A yes given later, even one read
  before the delete, is refused as not in the box, because the yes
  re-checks the card inside its own transaction (`src/memory/ask-back.ts`).

These places are optional. Each is shown, and the user is asked about it:

1. **A shared episode.** The card's episode is cited by cards outside the
   plan, and it still holds the original input. `episode_id` is required, so
   deleting the episode means deleting every card that cites it. The question
   lists those cards. Yes adds them to the plan. No keeps the episode, and the
   final list says the text stays in it.
2. **The supersede chain.** These are the cards reachable from a card in the
   plan over `supersedes` edges, `corrects_id` or `about` edges, in either
   direction: predecessors and successors, which may hold the same text.
   Each is asked about separately and shown with its status and text. Over
   an `about` edge this asks about a markdown edit the user approved (with
   or without a swap), or, when a markdown edit is deleted, about the card it
   rewrote. Edits that never took effect are already in the plan (8.1).
3. **Recent prompts.** A prompt can hold the text in words the card
   paraphrases, which no comparison finds. So the one question offers to
   delete every row in `recent_prompts`. It says how many rows there are, how
   many contain the text of a card in the plan or the quote of an episode in
   the plan (the same comparison as the quote check), and when the last row
   ages out. Yes deletes them all. No keeps them, and the final list says
   they may hold the text until they age out. Deleting them only means quotes
   from that time can no longer be verified.
4. **Copies.** Lomet makes no backups and deletes no copy of `brain.db`.
   The list says that copies made before now still hold the card, and names
   `backups/` as an example.

When a card joins the plan, its own places join too, and the walk repeats
until no new place appears. Each place is asked about once.

Not in the plan: a lesson learned from the card. The delete removes the
`derived_from` edge from the lesson to the card, but the plan does not ask
about the lesson in Me (section 9). It keeps its own text and its
`lessons.left_out`, the list of what the AI said it cut from the project's
cards, and either may hold the deleted card's words. The user deletes the
lesson too to remove them. This is a known limit, not a place the delete
reports.

### 8.2 Asking step by step

- Without a person at the keyboard, `lomet delete` of a Me card, or of
  another project's card, is refused at this first step, before any code is
  issued (section 10).
- In a terminal (stdin and stdout are TTYs), Lomet asks one yes or no
  question per optional place, in the order of 8.1, and the default is no. The
  question reader comes from `main.ts` through `Environment`. Then it prints
  the final plan, the backups note, "cannot be undone", and the code.
- ★ Without a terminal, it prints the full list, with a short reference for
  each optional place. Only places named with `--also <ref>` (repeatable) are
  included. Then it prints the final plan and the code.
- The code is stored with `plan_json`, which holds ids and choices only,
  never content: the ids of every place in the final plan, and the reference
  of every optional place with the answer given (yes or no).
  `lomet delete <id> --confirm` (after the code is typed at the prompt,
  8.6) builds the plan again from the stored answers.
  - A place that is no longer there (a recent prompt that aged out, a card
    already deleted) is skipped. That is harmless.
  - A place that is not in the stored plan, or an optional place with no
    stored answer, makes `--confirm` refuse with a typed error
    (`plan-changed`).
    An example is a new card that now cites a chosen episode. Nothing is
    deleted, and the user runs `lomet delete <id>` again.
  - Otherwise it deletes exactly the stored plan, minus the places that are
    gone.
  - Recent prompts are one place, and its answer is always stored: no when
    there were no prompts to ask about. When the stored answer is yes, the
    confirm deletes every row there is then, including prompts recorded
    after the code was issued, because yes means "delete them all". When it
    is no, the rows stay, and the result says how many. A new prompt never
    makes `--confirm` refuse.

### 8.3 Deleting

`lomet delete <id> --confirm` does all of this in one `BEGIN IMMEDIATE` transaction:

1. Check the code hash and expiry, and build the plan again.
2. Insert the `purge_gate` row.
3. Delete both FTS rows of each card, then the cards (versions, uses, edges,
   codes and `ask_log` rows cascade), the episodes in the plan, and the
   recent prompts when chosen. The cards include the pending markdown edits
   of 8.1, so the edits are canceled in the same transaction as the delete.
4. Clear the op payloads and write one tombstone op per card.
5. Delete the `purge_gate` row, and commit.

After the commit, outside the transaction, Lomet rewrites the markdown view
(atomic writes) and runs the checkpoint in 8.4.

### 8.4 Complete on disk

- `secure_delete=ON` is set on every connection (A4), so SQLite zeroes the
  content it frees in `brain.db`. A connection without it would leave the
  text in free space.
- Both FTS tables have the FTS5 `secure-delete` option set to 1 when they are
  created (migration 1). A plain FTS5 delete leaves the old tokens, which are
  lower-cased and, for trigrams, nearly spell out the text, in earlier index
  segments until a merge. Any later migration that creates an FTS table sets
  the option again. If a SQLite without the option ever has to be supported,
  the purge transaction must run `INSERT INTO <fts>(<fts>) VALUES('optimize')`
  on both tables instead.
- After the commit, `Database.checkpointTruncate()` runs
  `PRAGMA wal_checkpoint(TRUNCATE)`. It copies the WAL into `brain.db` and
  truncates `brain.db-wal` to zero bytes. Without it, the WAL keeps earlier
  page images that hold the text. It waits up to the busy timeout for
  readers.
- If the checkpoint is busy (another process, such as the MCP server of
  another Claude Code session, is still reading), the delete is not finished.
  The rows are gone from Lomet and from what the AI can see, but the text may
  still be in `brain.db-wal`. Lomet then:
  - says so plainly: the delete is not finished, why, and to close other
    Claude Code sessions and run `lomet doctor`;
  - ★ exits 1, never 0 (exit 2 stays for "could not run", as in architecture.md
    section 11);
  - records `meta` key `purge_pending`, a JSON object
    `{ "at", "ops", "checkpoint", "view" }`, with an optional `"edited"`
    (below). It holds the time, the tombstone op ids, and which steps are
    left. It never holds card text; `"edited"` holds the paths of user
    files and HMACs of their lines (below), never a plain hash of user
    content.

  `lomet doctor` retries every step left in `purge_pending` (the checkpoint,
  the markdown view rewrite, or both). Several processes may delete at once.
  The steps run outside any transaction, so a finisher reads `purge_pending`
  again inside the `BEGIN IMMEDIATE` transaction that records its result.
  When the value is still the one it read, what this run left replaces it.
  When another delete or finisher changed it in between, what this run left
  is joined to what is there now (every step left by either, every file
  either recorded, HMACs of one file together), and the finisher reports
  not finished while anything is left, never finished. A delete's own
  finisher always runs its view step with its own texts, even when another
  finisher already removed its record or did the view step: that finisher
  searched only for the texts it knew. So each delete adds a marker,
  `"searches": [{ "id", "at" }]` (its first tombstone op and the purge
  time), that only its own finisher removes. While another delete's marker
  is younger than 10 minutes, a finisher keeps the record and reports not
  finished. An older marker was left by a process that stopped; it is
  dropped, and that delete's view step is done without its texts, as
  before markers (doctor cannot search `mine/` for text it does not know).
  A value Lomet cannot read counts as both steps left, since each step acts
  on the whole view or the whole WAL. Doctor reports either finished (and
  removes the key) or still not finished, and names the step. `lomet view`
  shows that a delete is not finished.
- A failed markdown rewrite is handled the same way: the message says the
  delete is not finished, `purge_pending.view` is set, and the exit is 1.
  The checkpoint still runs.
- Pages Lomet wrote under an earlier `view.path` are no longer rewritten.
  `meta` keeps one key per view root Lomet has written pages to
  (`view_root:<path>`, noted before the first page is written there), and
  the rewrite searches each earlier root for the deleted texts as it
  searches `mine/`. It does so while the view is off too, since a later
  run (doctor's) no longer knows the texts. A file there that still holds
  one is handled as a file the user edited (below): the user removes the
  text or the folder, and `lomet doctor` finishes. Lomet does not delete
  or rewrite an old root.
- While the view is off, the delete searches the current view folder the
  same way, and records every file there that holds a deleted text. A
  page Lomet wrote as it is (its hash is the one in `export_files`, or
  none is recorded) is recorded too, marked as a page: `view.path` may
  move before doctor runs, and then no rewrite cleans it. So is a page
  whose scrubbing write failed while the view is on. If the view comes
  back at the same path, doctor's rewrite cleans the page, and a page
  that rewrite leaves with its recorded hash counts as clean, even when
  its record cannot be checked. The output names such a page an old
  markdown page, not a file the user edited, and asks the user to remove
  the text only once the view step is otherwise done. Every other file, in `mine/` or a page
  the user edited, is recorded as a file the user edited (below).
- A file the user edited (in `mine/`, or a page Lomet does not write over)
  may still hold the deleted text after the rewrite. That is not a failed
  write: Lomet does not change the file, and the message asks the user to
  remove the text. The text is found with or without its invisible
  characters, plain or escaped, in the file as it is or with the file's
  control and invisible characters removed. In that last comparison:
  - white space runs count as one space, so the text may run across lines;
  - U+FE0E and U+FE0F are ignored;
  - both sides are in NFC, and white space between two Thai letters goes;
  - the comparison is made both with and without blockquote markers at line
    starts.

  So a wrapped `>` quote, Thai wrapped with no space and a file saved in NFD
  still match. A page the user edited whose scrubbing write failed is both:
  a failed write, and recorded here, since a later rewrite no longer knows
  the text to scrub. The delete is not finished, `purge_pending.view` is
  set, and `purge_pending` gains `"edited"`: one entry per file, with its
  path relative to the data folder (`src/memory/edited-files.ts`):
  - A `lines` entry,
    `{ "path", "keyId", "lineHmacs", "windowSets", "shortForms", "headHmacs", "textSeen" }`,
    holds HMAC-SHA256 values made with the view HMAC key (section 5.2) while
    Lomet still knew the text. It never holds the text, a hash of the whole
    file, or a plain SHA-256 of user content.
    - `lineHmacs` are of lines: each line of each deleted text the file
      holds (as written, as the view shows it and as the view escapes it),
      and each line of the file that held one of those texts. A line is
      split on `\n` and loses a trailing `\r`. It loses its control and
      invisible characters and U+FE0E and U+FE0F (as the delete check
      cleans a file), is put in NFC, is trimmed, and has each run of Unicode
      white space made one space. So a zero width space, a tag character,
      an NBSP or a selector an editor added, or a save in NFD, leaves its
      HMAC as it was. Lines under 8 characters (code points) are left out,
      since they match by accident.
    - `windowSets` (left out when empty, and read as empty when missing):
      for each form of a deleted text (as written, as the view shows and
      escapes it, with and without blockquote markers at line starts),
      squashed as the last comparison above squashes a file, 4 windows of
      12 code points from its first 256. These are the 4 with the lowest
      HMACs, stored as HMACs in the order they come in the form. A form with
      fewer than 4 different windows there has no set. Every set has
      exactly 4, so the record does not tell how long a text with windows
      is.
    - `shortForms` (left out when empty, and read as empty when missing):
      for each such form that is 8 to 14 code points once squashed (too
      short for 4 windows), one HMAC of the whole squashed form. The HMAC
      is taken after a fixed tag that starts with U+0000, so it never
      equals a line or window HMAC. There is one value per distinct form,
      never a length: the record tells only that some form is 8 to 14, not
      which length. A form under 8 code points is not kept (it matches by
      accident), and neither is one of 15 or more with fewer than 4
      different windows (`************`).
    - `keyId` is an HMAC of a fixed string that no normalized line, window
      or short form can be, so a replaced key is noticed.
    - `headHmacs` (left out when empty; read as none when missing or not a
      list of 3 lowercase hex digits, never `unreadable`): one HMAC, after
      its own U+0000 tag, of the first 4 code points of each kept window
      and short form. Each is cut to its first 12 bits (3 hex digits); the
      list is sorted, with no repeats. The full HMAC is never stored. All
      heads have one length, so the record does not reveal a length. With
      the key, trying every 4 characters gives only a set of candidates per
      head (about 130 for 27 letters, about 20,000 for 95 printable
      characters), not the real head. A list in any other form, such as
      full 64-hex HMACs, is read as none (a full scan) and left out when the
      record is next written.
    - `textSeen` (on an entry of either kind, only after a check found the
      text): one HMAC, after its own tag, of the file's stamp (size,
      modification and change times, inode, device) and of the entry as
      stored. Never the text, a length or an HMAC of the text. A value
      Lomet cannot read is no value. A joined entry has none.
  - An `unverifiable` entry, `{ "path", "unverifiable" }`, with one of these
    reasons:
    - `no-key`: no key could be read or created.
    - `no-lines`: one of three cases. A deleted text the file held, in the
      form the file holds it or on a line of the file that holds it, is
      under 8 characters, so a later check would skip that line. Or that
      form is under 8 once squashed, as Thai `รหัส ลับ` is without its space
      between Thai letters, so it has no short form. Or the delete's search
      found a copy, off every line that holds the text, that neither the
      windows nor the short forms find; removing the recorded lines would
      then make the file look clean while that copy is there.
    - `legacy`: an older record `{ "path", "sha256" }`, which is read this
      way and never compared by its hash.
    - `unreadable`: a file or folder the delete's search could not read (a
      read error, deeper than 8 folders, past 2,000 files), so a later run
      that no longer knows the text cannot show it clean. Any entry with a
      path that Lomet cannot parse is `unreadable` too.
  - Two deletes that record the same path are joined (above). Two `lines`
    entries of one key stay `lines`, with their HMACs together. Any other
    pair is `unverifiable`, with the first unverifiable entry's reason
    (`no-key` for two keys). It keeps every HMAC either entry held under
    `"prints"`: a list of `{ "keyId", "lineHmacs", "windowSets",
    "shortForms", "headHmacs" }`, one per key. Empty lists are left out, and
    heads are kept only when each side had them, or had no windows or short
    forms to cover. The field is left out when there are none. It has its
    own name so that a Lomet from before it reads the entry as
    unverifiable, never as `lines` it could count clean. A `"prints"` value
    Lomet cannot read makes the entry `unreadable` with none of them used.

  `lomet doctor`, and the next delete, check each recorded file:
  - They normalize each line of the file now the same way and HMAC it.
    They also HMAC it normalized the older way (trim and white space only),
    since a record does not say which pass made it. They HMAC every window
    of the file squashed both ways. When the record has short forms, they
    also HMAC every piece of 8 to 14 code points of it; a piece that starts
    or ends with a space is skipped, since a squashed form is trimmed.
  - Any of these keeps the file, and the delete stays not finished: a
    recorded line HMAC still there; a window set whose 4 windows come in its
    order, with the last starting at most 244 characters after the first;
    or a piece whose HMAC is a recorded short form. The message asks the
    user to remove the text.
  - When the entry's `headHmacs` cover all its windows and short forms,
    only starts whose first 4 code points, HMACed and cut the same way,
    give a recorded head are tried. A copy starts with its own head, so
    none is skipped; about 0.1% of other starts pass at 4 heads, and the
    full HMACs then decide. Otherwise every start is tried.
  - A squashed file over 1,048,576 code points is not scanned. Unless a
    line HMAC is found first, the file is one Lomet cannot check, never
    clean.
  - When the entry's `textSeen` is the value for the file's stamp now, the
    entry and the key, the file still has the text without a scan. So a
    file edited to remove the text with the same stamp stays listed until
    its next change. On a file system with coarse times, such as FAT,
    exFAT, NFS or HFS+, a same-size edit within one time tick of the check
    can do this. On FAT, exFAT and NFS the tick is often 2 seconds, and
    FAT's change time may not move on a write. Saving or touching the file
    again ends it. Clean and cannot-check are never kept.
  - A file with none left is clean, and one that is gone is dropped.
  - An unverifiable entry's kept `prints` of the current key are checked
    the same way. One found keeps the file as one that still has the text:
    the message asks the user to remove it, and `--confirm-checked`
    refuses.
  - These leave the file as one Lomet cannot check: a file Lomet cannot
    read; an unverifiable entry none of whose kept `prints` of the current
    key is found; or a key that is missing, unreadable or another one than
    `keyId` names. The delete stays not finished while the file is there,
    and the message asks the user to open it and remove the text if it is
    there. This is never counted clean. Doctor never creates a key, since a
    new key could not check the old values.
  - A `legacy` entry is written again without its hash (then
    checkpointed); it stays while its file is there.
  - A recorded file a run did not check (the view is off, or `config.toml`
    cannot be used) is reported as one Lomet cannot tell about, not as one
    that still has the text.

  What the record finds, and its limits:
  - The windows find a text that has them however the file is wrapped or
    reflowed, after an edit to another word of its line, or moved into a
    longer line. Four of its pieces spread over a long file, or out of
    order, are not taken for it. The short forms find a text of 8 to 14
    characters (a PIN, a code) the same ways.
  - Some forms have neither: a form under 8 characters (which already makes
    the file `no-lines` when it is the form the file holds), or one of 15 or
    more with fewer than 4 different windows. Where such a form sits only
    inside a longer line, it is found only while that whole line is there,
    unchanged after the normalize. An edit to another word of the line, a
    wrap, or a move into another longer line hides it, and the file then
    counts clean.
  - A text longer than 256 characters of which only the tail remains can
    count clean, since the 4 chosen windows may all sit in the missing
    front. That matches the delete search, which looks only for a full
    copy.
  - A copy that differs from the text only in a combining mark the NFC step
    joins to its last letter is missed by lines and windows alike. When the
    delete's own search sees such a copy, the file is `no-lines`.
  - Privacy: the HMACs only protect `brain.db` on its own (a backup or sync
    of the database). The key sits in the same 0700 data folder as
    `brain.db` (section 5.2), is 0600, and is narrowed on every open. While a
    recorded file still holds the text, anyone who can read the key can
    already read the file. The leftover gap is a backup that holds both
    `brain.db` and the key after the user has removed the text and before
    the next check. 12-character pieces of a recorded long text can then
    be guessed, and so can a short text of 8 to 14 characters, from its
    short form or its line HMAC. A record with
    short forms tells that some deleted text it holds has a form of 8 to 14
    characters, as a record with no window set already did; their number
    tells how many such forms differ. The record goes once the file is
    clean or gone.

  The write that removes the last of them, or a `legacy` hash, is followed by
  another checkpoint, so the paths and HMACs do not stay in `brain.db-wal`
  or in an old page of `brain.db`. When that checkpoint is busy, the delete
  stays not finished with the checkpoint left. An `"edited"` value that is
  not a list is dropped and the rest of the record kept, so doctor can no
  longer tell those files hold the text; an entry without a path is left
  out the same way.

- A file Lomet cannot check stays listed until it is gone, or until the
  user confirms it with `lomet delete --finish --confirm-checked <path>`.
  The path is the POSIX path, relative to the data folder, that the record
  holds, or the full path as doctor or the delete's steps show it (also as
  shown with hidden characters escaped). Anything else is refused as "no
  delete is waiting". The terminal rules: stdin must be a TTY,
  `CLAUDE_CODE_CHILD_SESSION=1` refuses, `CLAUDECODE=1` is only named in
  the refusal, and no flag, argv value or environment variable stands in
  for the prompt. Before it asks, Lomet checks that one file as doctor
  would. A file it still finds the text in, or finds clean or gone, is
  refused (remove the text; or run doctor, which drops it), so only a file
  Lomet cannot check can be confirmed. The prompt shows the path escaped
  as the steps do, and the user types the file's base name (as written,
  or as shown escaped). Then, in one `BEGIN IMMEDIATE` transaction,
  `confirmCheckedFile` (purge.ts):
  - reads `purge_pending` again and drops only that entry from `"edited"`;
  - sets the checkpoint step, so the record's old images, which held the
    entry's HMACs, are scrubbed as for the last file;
  - writes an op of type `attest` (migration 5) with no card, `before_json`
    NULL, and `after_json` `{ "path": "<data-dir path>" }`: never the
    text, an HMAC or file content.

  The finish steps then run as in doctor. Other files and steps stay
  listed, and the delete finishes only when nothing is left. The confirm is
  not on MCP and not in a hook (a test walks the imports), and never
  automatic or on a timer. The op keeps the path after the record is gone.
  `lomet changes` lists it by path, apart from the changes Lomet or an AI
  made; the markdown view's log leaves it out. An attest cannot be undone
  (`lomet undo <id>` refuses it; `lomet undo` without an id passes over it,
  as over a delete). The record it removed is scrubbed and the delete may
  be finished, so there is nothing true to put back. If the file still had the text, the user
  removes it themselves.

### 8.5 Required tests

Storage-level tests are in `test/unit/store/purge-bytes.test.ts`. The
delete path and `lomet doctor` add these:

- `leaves the secret in none of brain.db, -wal and -shm after a confirmed
  delete`. It reads the three files as bytes and checks that the secret is
  absent as typed, lower-cased and upper-cased, and that no word token and
  no rare trigram of it is left. The secret is put in card text, episode
  content and quote, an earlier version, an op payload, a recent prompt and
  a superseded predecessor, and the user chooses every optional place.
- `says the delete is not finished while another connection reads, and doctor
  finishes it`.
- `lists the shared episode, every card in the supersede chain and the
  matching recent prompts before asking`.
- `keeps a shared episode when the user says no and says the text stays
  there`.
- `refuses the confirm code when the plan changed since it was issued`, and
  `accepts the confirm code when a recent prompt in the plan aged out`.
- `says the delete is not finished when the markdown rewrite fails, and
  doctor finishes it`.
- `permanent delete needs a matching unexpired code` and `permanent delete
  removes the episode only when no other card cites it` (already in the plan).
- `leaves no text of a pending markdown change on disk, and a yes to it
  changes nothing` (`test/unit/memory/purge-disk.test.ts`).

### 8.6 The confirm must come from a person

A code printed on stdout proves nothing: Claude Code can run
`lomet delete <id>` through its Bash tool, read the code and confirm by
itself. The confirm command is `lomet delete <id> --confirm`. This
section is the binding rule for how the code is entered:

- `lomet delete <id> --confirm` always needs stdin to be a TTY. The code is
  then typed at a prompt. It is never accepted from a flag value, argv or an
  environment variable.
- The delete code was printed by an earlier run, so typing it proves only
  that something read that run's output. A program can type it through a
  pseudo terminal. So when it matches (and has not expired), Lomet shows a
  fresh confirm code and reads it back on the controlling terminal (the
  console on Windows), as `lomet approve` does (section 10,
  `confirmWithTypedCode`). A program that reads the terminal can still
  type the fresh code. The fresh code stops a run that types blind or
  types its answers ahead, as for `lomet approve`. The delete happens only
  when both match. A wrong delete code is counted and gets no second
  prompt. A fresh code not typed, or wrong, deletes nothing and is not
  counted; the delete code stays valid. One empty line at the fresh prompt,
  as a pasted delete code with its own newline leaves, is skipped.
- The confirm therefore needs a person at the keyboard as section 10
  defines it: stdin and stdout are TTYs, and neither
  `CLAUDE_CODE_CHILD_SESSION=1` (Claude Code sets it only in subprocesses
  it spawns itself: Bash tool, hooks, status line; claude 2.1.172 and
  later) nor `CLAUDECODE=1` is set. Lomet checks this before it asks for
  the delete code. A person in an IDE terminal that sets `CLAUDECODE=1`
  runs the confirm in a terminal outside the editor, as for `lomet
  approve`, and the refusal says so when stdin and stdout are both TTYs,
  the same test `lomet approve` uses. Otherwise `CLAUDECODE=1` is named in
  the refusal as a sign that an AI tool ran it. Environment variables are
  not a security boundary; the typed codes and the TTY check are, and the
  TTY check also covers Claude Code versions before 2.1.172, which do not
  set `CLAUDE_CODE_CHILD_SESSION`.
- The refusal tells the user to type the command themselves in a terminal.
- `confirmDelete` is never reachable over MCP (no tool, no argument).
- After 5 wrong codes the pending code is deleted; a new one must be issued.
- The code is 6 characters from a 30-character alphabet,
  `ABCDEFGHJKMNPQRSTVWXYZ23456789` (`CODE_ALPHABET` in
  `src/core/typed-code.ts`, shared with the confirm code of section 10). It leaves out 0 and O, 1, I and L, and U, so a
  code read or copied by hand is not mistaken. A character is drawn only
  from a random byte below 240 (8 times 30), so every symbol is equally
  likely. The typed code is trimmed and upper-cased before it is hashed and
  compared, so lower case is accepted.

## 9. Two layers: Me and projects (migration 6)

**The model.** Memory has two layers. **Me** is the central one: cards with
`facts.project_id` NULL, which is every card written before migration 6. A
**project** is a layer of its own: a row in `projects`, and the cards that
name it. A card never moves to another layer (a trigger refuses a change of
`project_id`). `scope` stays what it was, a topic name inside a layer; it is
not a layer and never widens one.

**What an AI session reads.** Me, plus the cards of the one project it is
in. A session in no known project reads Me only. `SessionLayer` in
`src/memory/visible.ts` is `me-only` or `project(id)`; there is no value for
"every project". Every producer of `AiVisibleFact` and every search over
`ai_visible_layers` (`src/search/fts.ts`) takes a layer as a required
parameter and puts `project_id IS NULL` or
`(project_id IS NULL OR project_id = ?)` in its SQL, so no AI-facing read can
return another project's card. A lookup by id
(`brain_expand`, `brain_correct`, `brain_forget`) of a card outside the
session's layer is `not-found`, the same bytes as a missing card.

**Two views.** `ai_visible_layers` holds the current cards of every layer;
Lomet reads only it, and only with the layer filter. `ai_visible_facts`, the
view of every earlier build, holds current Me cards only from migration 6.
A `lomet mcp` started before the upgrade keeps running the old build, which
reads `ai_visible_facts` with no layer filter; it still sees exactly what it
saw before, and no project's card.

**Secret projects.** `projects.secret = 1` means nothing leaves the project.
Reading needs no extra rule, since no project's cards are read outside it. A
trigger refuses a `derived_from` edge to a card of a secret project, so no
lesson in Me can be derived from one. A project is made secret or not when it
is created; changing that later is section 10.

**What an AI session writes.** New cards go to the session's project, or to
Me in a Me-only session. A session in a known project writes nothing to Me.
So a duplicate is looked for only in the same layer. A correction of a Me
card made from inside a project is saved as a new card of the project,
beside the Me card, which stays as it is (the tool result says so). A card
is replaced only by a card of its own layer: a trigger refuses a
`supersedes` edge across layers. `brain_forget` pauses only a card of the
layer the session writes to: in a project session a Me card is `not-found`,
so a project session cannot hide the Me cards every project shares.

When the project is unknown, there are two cases. If `LOMET_PROJECT` is set
and names no project, the session reads Me only, but `brain_remember`,
`brain_correct` and `brain_forget` change nothing and return a fixed tool
error that asks the user to fix the name, and the UserPromptSubmit hook does
not keep the prompt: the user meant a project, so the work must not land in
Me. If only the folder matches no project, there is no sign that a
project was meant, so the session reads and writes Me as before the layers.
A project whose folder was never set, a folder typed in another case on a
case-insensitive file system, or a folder moved or renamed after the project
was made (`projects.folder` is a fixed real path), therefore writes to Me;
set `LOMET_PROJECT` to be sure. For a secret project that also means an AI
outside its folder saves nothing, since a secret project is chosen by name
only from inside its folder. Three signals make a write to Me visible: the
results of `brain_remember` and `brain_correct` name the layer ("in Me,
which every project shares" or "in this project"); `lomet doctor` warns
about each project whose saved folder no longer resolves to itself (a secret
one only with a person at the keyboard); and `lomet now`, in a folder of no
project, says that the AI's cards go to Me there and counts the projects
whose folder is missing.

`lomet remember` in the terminal finds the current project as `lomet now`
does (`LOMET_PROJECT`, then the folder) and writes the card there, or to Me
in no known project. When `LOMET_PROJECT` names no project it prints the
`LOMET_PROJECT` warning, saves nothing and exits 1.

**The quote check.** The UserPromptSubmit hook keeps each prompt with the
project it was typed in (`recent_prompts.project_id`, found as for
SessionStart, from `CLAUDE_PROJECT_DIR`, else the hook input's `cwd`; NULL
for Me). A `user_stated` quote is
matched only against the prompts of the card's own layer: a Me card against
prompts typed in no project, a project card against prompts typed in that
project. A prompt typed in another project, a secret one above all, never
vouches for a card, so the quote check cannot tell a session what was typed
elsewhere.

**Which project a session is in.** `lomet mcp --me-only` asks nothing: the
session reads and writes Me only, whatever `LOMET_PROJECT` and the folder
say. The Claude Desktop extension runs it, because Desktop does not tell
Lomet which folder is open. Every other entry point asks
`src/memory/current-project.ts`, the one place that decides:
`--project <name>` (only `lomet now`), then `LOMET_PROJECT` (a name, ASCII
case ignored), then the deepest project whose `folder` is the working
folder or holds it, by real path. The hooks take the working folder from
`CLAUDE_PROJECT_DIR`, else from `cwd` in their input (item 6 of section 10);
`lomet mcp` takes it from the process. A `LOMET_PROJECT` that names no
project means Me only, with a warning on stderr (never on the MCP server's
stdout); the folder is not tried then.

**Schema (migration 6).**

- `projects` (STRICT): `id` (ULID), `name` (unique, `COLLATE NOCASE`, not
  empty), `secret` (0 or 1), `private_terms` (a JSON array of words that must
  not leave the project, the project's name always among them; checked when
  a lesson is proposed, section 10), `folder` (absolute real path, unique, nullable),
  `created_at`, `updated_at`.
- `facts.project_id` references `projects(id)`, added with
  `ALTER TABLE ADD COLUMN`; indexed; fixed by a trigger.
- `edges` is rebuilt to take the type `derived_from`: from a lesson in Me to
  the project card it came from. Triggers: `derived_from` goes from a Me card
  to a card of a project that is not secret; `supersedes` stays inside one
  layer; an edge is never updated.
- `ops` is rebuilt, as in migration 5, to take `project_create` and
  `project_update`. A project op names no card and holds the project row in
  its payload. `lomet undo` refuses it as not undoable.
- `fact_uses` gets `card_project_id` and `session_project_id` (no foreign
  key, so the evidence outlives a project): the card's project and the
  session's project for every card sent, by recall, `brain_expand` and the
  hook. NULL means Me, or a session in no known project.
- `recent_prompts` gets `project_id` (nullable, no foreign key): the project
  a prompt was typed in, NULL for Me.
- `ai_visible_facts` becomes `status = 'current' AND project_id IS NULL`, and
  `ai_visible_layers` (`status = 'current'`, every layer) is added.

**The markdown view** holds Me cards only. An AI that can read
files can read its pages from any folder, so no project's card, pending count
or change is written there. A database with Me cards only gets the same pages
as before. The log counts an op it does not show only when the op names no
card or names a Me card that still exists, so deleting a project card for
good leaves the Me pages byte for byte the same; the ops of any card deleted
for good stop counting.

**Commands.** `lomet project` (asks at a terminal), `lomet project create`,
`lomet project list`, and `lomet now`. Creating a project writes a
`project_create` op by the user in the same transaction. Copy lives in
`src/messages.ts`. People read "Me", "project", "secret", "private words",
"card" and "lesson", never the column names.

**Not yet:** per-project view pages and an MCP `project` argument. Lessons,
the private-word check, making a project secret later and `lomet privacy`
are in section 10.

**Known limits.** Project names fold ASCII case only (SQLite `NOCASE`).
Folders are compared as real paths, byte for byte, so a case-insensitive file
system can miss a folder typed in another case; the project is then unknown,
which means Me only. Recall ranks with BM25 statistics of the session's
visible cards only, and its use boost counts only uses by sessions of the
same layer, so neither its scores nor its order depend on another layer's
text, a secret project's cards, hidden cards, or what sessions in another
project recalled; scores never leave `src/memory` (section 4.1).

## 10. Lessons into Me (migration 7)

This section also defines a person at the keyboard and the confirm code,
which earlier sections refer to. The messages live in `src/messages.ts`.

**The model.** Work stays in its project; a lesson travels to Me only when a
person approves it. A lesson is a new Me card (`project_id` NULL) with a
`lessons` row and a `derived_from` edge to each project card it came from.
No card moves to another layer.

**Proposing (`brain_propose_lesson`).** Arguments: `text` (the lesson, already
written for any project), `source_ids` (1 to 50 card ids), `left_out`
(optional, up to 20 short strings of up to 200 characters) and `kind`
(default `rule`). In one write transaction (`proposeLesson` in
`src/memory/lessons.ts`) Lomet refuses, writing nothing, when:

- the session is in no project (Me only, or an unknown folder);
- `LOMET_PROJECT` cannot be used (the refusal names the variable's value);
- the current project is secret;
- the text is longer than 600 code points (`LESSON_TEXT_MAX_CHARS`; also the
  schema's `maxLength`), so `lomet review` shows the whole lesson on one
  screen;
- a source id is not a current card of the current project (the same
  `not-found` bytes as a missing id, so other layers are not revealed);
- the text holds a private word of the project (`containsPrivateWord`:
  folded as `comparableText`, whole words only, any position next to Thai,
  which has no spaces; the project name is always a private word). It is an
  exact match after folding, not a guarantee: another spelling, the word
  joined to another word, spaced letters, look-alike letters and
  translations pass it, and `left_out` is not checked (only the user sees
  it). The user's reading in `lomet review` is the last check;
- the text holds a key or token `redact.ts` knows, or a file path
  (`findSensitive`: POSIX, `~/`, `C:\` and `\\server\` paths with two parts,
  and relative paths with two slashes before a letter, `src/app/page.tsx`, or
  one slash before a file name with an extension, `Work/final.mov`; not URLs,
  dates, `and/or` or `24/7`). The result says which kind, never the text;
- the user discarded the same lesson before (below).

Otherwise the card goes through the usual write path (episode, card, search
rows, `remember` op with the MCP client as actor) with `TrustInput.lesson`
set, which makes `decideTrust` return `pending` whatever the origin, kind or
quote. Then the `lessons` row (`left_out`, `proposed_by`, `proposed_at`) and
the edges. The AI never gets the id. A pending card is not AI-visible, so the
lesson stays out of recall, expand, the hook and the markdown view until it
is approved; then it is a current Me card like any other (the markdown view
keeps its rule, Me cards only).

**The same lesson again.** Texts are compared with `comparableText`, kind
ignored. If a pending lesson has the text, the new sources are added to it
(from any project) and `left_out` is merged; no card is written and the AI
is told a source was added. If a current lesson has it, a new pending card is
written as a correction of it (`corrects_id`), carrying the old card's
sources and the new ones: approving it swaps it in (the swap of section 3,
one `approve` op, one undo). So a new source reaches Me only with a person's
keypress ("This lesson is already in Me. A new source was added.").
"Learned from" is the distinct projects of a lesson's sources. If any
turned-down lesson with the text was discarded (or removed when a project
was made secret), the proposal is refused, even when a later one with the
text was `kept` or `cancelled`. One only ever kept in a project may be
proposed again.

**Reviewing (`lomet review`, `src/cli/review.ts`).** Pending lessons, oldest
first, one card at a time, with the lesson's own
text in full (approval covers every word; source texts may be cut) and the
original text of every source card. Keys are typed lines:

- `a` approves (`approveLesson`) the version that was shown: if the card
  changed since (an edit elsewhere, an undo of one), nothing is approved and
  the card is shown again. The text is checked again against the
  private words of every source project (and of each project in its
  `lessons_kept_from` rows)
  and for secrets, paths and the 600 code point cap, then lifecycle's
  `approve`. `lomet approve <id>` of a lesson takes the same path without a
  version. A lesson with no source card
  left (deleted, or its project made secret) is refused: there is nothing to
  check its text against.
- `e` asks for new text, checks it the same way and writes an `edit` op; the
  lesson stays pending until `a`. `lomet edit` of a lesson, of any status,
  needs a person at the keyboard and makes the same checks of new text.
- `k` and `d` are `reject` ops by the user; `lessons.decision` is `kept` for
  `k` and NULL for `d`. `lomet reject` of a lesson is `d`.
- `s` skips. `u` undoes the last `a`, `k` or `d` of this run with `undo` from
  `ops.ts` (an approval included) and shows that card again. After the last
  card one more prompt waits, so `u` still works; Enter ends. A `u` that
  raises trust (putting back a lesson an `a` replaced in Me) runs only
  after the code was typed in this run. `lomet undo` of an op that would
  put a lesson back in Me (a removal, say), or change the text of a lesson
  in Me (an `edit`), is an approval too, like every undo that raises trust
  (section 2): it needs a person at the keyboard and the code; other undos
  do not. Without a person at the
  keyboard, `lomet undo` with no id looks only at ops on cards in reach (Me
  and the current project, current lessons only), so a pipe cannot reverse
  an edit made in review, or another project's change.

The end of input stops the run; decisions made stay. There is no "approve
all" and no flag that approves without a key.

**A person at the keyboard (`personAtKeyboard` in
`src/cli/terminal-gate.ts`).** These commands refuse unless stdin and stdout
are terminals and neither `CLAUDECODE=1` nor `CLAUDE_CODE_CHILD_SESSION=1` is
set:

- `lomet review`, `lomet approve` and `lomet ask yes`;
- `lomet project create` (and `lomet project` asking), `lomet project secret`
  and `not-secret`;
- `lomet list --all` and `lomet privacy --all`;
- `lomet pin` and `lomet unpin` of any card;
- `lomet edit`, `lomet delete`, `lomet undo`, `lomet pause` and
  `lomet resume` of a card in Me;
- `lomet edit` of a rule, into a rule, of a lesson, or of a project's card
  not marked added by AI;
- `lomet undo` that raises trust (section 2), in any layer;
- `lomet delete` of another project's card.

`CLAUDECODE=1` refuses on its own here, as it does for the delete confirm
(8.6): an approval must not come from an AI's shell, and a person in an IDE
terminal can use another terminal. `lomet ask yes` is gated because it is an approval
too; lessons are not in the ask-back box at all. Pin and unpin are gated
because a pinned rule reaches every session start. The reasons for the
others are in the note at the end of this section.

**The confirm code (`confirmWithTypedCode` in `src/cli/terminal-gate.ts`).**
The commands that raise trust, or show another project's card text, ask for
a typed code after the gate above passes: `lomet approve`, `lomet ask yes`,
the first `a` of a `lomet review` run (once for the run), `lomet pin`,
`lomet unpin`, `lomet edit` of a rule, into a rule, of a lesson or of an
approved card added by AI (below), a `lomet undo` that raises trust in any layer (section 2; tried first with
`raiseTrust: "refused"`, which writes nothing, then again after the
code; without a person at the keyboard it is refused, in a pipe as one
line `refused=needs-keyboard command=undo change=<op> card=<id>`),
`lomet project not-secret` (in place of typing the name),
`lomet list --all`, the plan step of `lomet delete` for a card out of
reach (it shows the text), `lomet delete <id> --confirm` after its delete
code matched (8.6), and, at the keyboard, a `show-elsewhere` code
before the prompt of an undo that raises trust shows a card out of the
current folder's reach (`lomet undo <op>`, or `lomet undo` with no id,
which at the keyboard looks at every layer). Lomet draws 5 symbols from the delete code's
alphabet (`newTypedCode` in `src/core/typed-code.ts`), prints
`Type <code> to <action>: ` and reads one line from the controlling
terminal: `Environment.readControllingTerminal`, which `cli/main.ts` sets
only when stdin and stdout are terminals and which opens `/dev/tty` on
POSIX (on Windows it reads stdin and prints on stderr). The code is never
taken from argv, a flag, the environment or a piped stdin. It is compared
trimmed and upper-cased. A wrong code, an empty line or the end of input
refuses at once (`Nothing was approved.`, `changed` or `shown`) with no
second prompt; for `not-secret` an empty line is the cancel the prompt
offers. A command that names a card or a change reports a missing one
before it asks for a code; `lomet ask yes` also reads the box first, so a
card that is not waiting there is reported before the code too.
For `approve`, `ask yes`, `pin`, `unpin`, an edit that asks for the code and
an undo that raises trust, the prompt first shows the card (`Card <id>
(<kind>, <status>):`, or `after this` for the state an edit or undo leaves),
its text quoted and stripped of control and invisible characters. The
whole text is shown, wrapped, however long (a card holds up to 8000
characters), so the code confirms all of it; only `pin` and `unpin`, which
leave the text as it is, cut it after four lines with a pointer to
`lomet show <id>`, which shows that same text. The card and its version are
read in one transaction before the prompt. The change runs with that
version (`shownVersion` in lifecycle.ts and lessons.ts, the version check
of `applyAskAnswer` for `ask yes`, `shownVersions` for undo) and is refused
with nothing written (`changed-since-shown`, or `card-changed` for `ask yes`
and undo) when the card has another version inside the write transaction.
The code is asked for outside any write transaction. A terminal in line mode
hands out one typed line per read, so a line typed ahead of the prompt can
be taken as the answer. A blind script still fails, because it does not
know the random code. A change made after the code carries
`ops.confirmed_by = 'typed-code'` (migration 8, below; set through
`WriteContext.confirmedBy`), and for a card in Me the view's log says
"(code typed)". `lomet undo` of a change that does not raise trust asks no
code: it hides a card, sends it back to pending, or puts back the text of a
card still labeled `unconfirmed` and not pinned, which a pipe may edit
anyway. A
refused code writes nothing and is not logged. `lomet remember`, `lomet edit`
of a card that is not a rule, a lesson or an approved card added by AI,
`lomet privacy --all`,
`lomet project list` and `lomet show` ask no code: they show no other
project's card text, or they write only what a person typing would, and a
code on every save would get in the way of normal use.

**What a terminal command shows.** Every user command finds the
current project as `lomet now` does (`LOMET_PROJECT`, then the folder;
unknown means Me only) and shows Me and that project only, the layer an AI
session in the same place reads over MCP (`CardReach` in
`src/memory/reach.ts`). So an AI with a shell sees no more through the CLI
than through MCP:

1. `list`, `view`, `show`, `rules`, `where`, `changes`, `morning` and `ask`
   are filtered. `list` and `view` end with a count of the cards
   left out; a list that only other projects fill says "No cards to show
   here." In a pipe (stdout not a terminal) `list` prints one line per card
   and then `cards=N superseded=N` only, with no sentence and no count of
   other projects, also when it is empty.
   Without a person at the keyboard the count of cards left out
   ignores `--scope`, `--kind` and `--status` (it counts as an unfiltered
   `list` would), so a filter cannot probe a secret project. `usage` shows
   counts only and is not filtered; `doctor` names AI-paused pinned rules of
   Me and the current project only, as `view` does. A lesson that is not
   current (waiting, kept, discarded, removed, or paused) may hold another
   project's words and is never AI-visible. So without a person at the
   keyboard, every one of these commands, `delete` and the card changes
   leave it out as a missing card, even with `--status`. Resuming a paused
   lesson, or undoing its pause, therefore needs the keyboard too. Such a
   lesson is not counted among the cards left out, which are counted by
   project. `lomet review` is where it is read.
2. `show <id>` of another project's card says where it is and never prints
   its text; `edit`, `pause`, `resume`, `pin`, `unpin`, `approve` and
   `reject` of one say it is not found. `lomet list --all` lists every layer,
   only at a keyboard and after the confirm code. The first step of
   `delete` for another project's card shows its text in the plan only on
   the same terms; without a keyboard it says where the card is, as `show`
   does. `lomet view --all` keeps its older meaning (every
   item, not only 50) and stays filtered.
3. Without a person at the keyboard (the gate above, so `CLAUDECODE=1`
   under a terminal too) nothing says whether another secret project
   exists, how many there are, or what they are called. A secret project is
   named only when it is the current project.
   `lomet project list` lists the other projects only, with no count and no
   footer, and "No projects to show here." when none is left. The "There's
   no project called" next line is `See your projects: lomet project list`
   for every name. The cards of other secret projects are not counted
   (`CardReach.otherSecretProjects`), so the `list` and `view` footer counts
   only the other projects and is left out when only secret ones hide
   cards. `show` and `delete` of a secret project's card print the
   missing-id message byte for byte. The quiet lines of `lomet now` and
   `lomet privacy` count only the other projects in `hidden` and leave out
   `hidden_secret` and `secret_sent_outside`. With a person at the keyboard
   they are named with `[secret]` and counted. Every such site asks
   `personAtKeyboard`, never the TTY alone.
4. `lomet delete` of another project's card plans only at a keyboard and
   after the confirm code (the plan shows the text); the confirm already
   needs a person at the keyboard and a confirm code of its own (8.6).
5. `LOMET_PROJECT` chooses a secret project only from inside its folder.
   For a user command with no person at the keyboard, `LOMET_PROJECT` and
   `lomet now --project` choose any project, secret or not, only from inside
   its folder, so one variable does not open another project to an AI's
   shell. `lomet mcp` and the hooks keep the secret-only rule: their
   `LOMET_PROJECT` comes from the user's own config. Otherwise the session
   reads Me only and writes nothing, as for a name that is no project. To a
   person at the keyboard the warning says it is a secret project; in a
   pipe, on MCP stderr and in the hooks the words are those of a name that
   is no project, so a pipe cannot test whether a secret project has a given
   name.
6. The hooks find the project from `CLAUDE_PROJECT_DIR` when Claude Code sets
   it (the project root, where it also starts `lomet mcp`), else from the
   input's `cwd`, so a `cd` in the Bash tool does not split the hook and MCP
   between two projects. Claude Code's hooks documentation describes the
   variable.
7. Residual risk, plainly: these gates raise the bar; they are not a
   sandbox. The gate knows only Claude Code's variables. Another AI tool
   whose shell runs in a pseudo terminal passes it without trying, and a
   program with the user's rights can open a pseudo terminal itself (this
   repo's `test/e2e/pty_run.py` does), unset `CLAUDECODE`, or read and
   write `brain.db` with `sqlite3`. The confirm code stops a command started
   blind, with its answers typed ahead, but a program that reads the
   terminal can read the code and type it back (`pty_run.py` with
   `LOMET_PTY_CODE=shown` does). Such a change is an op by the user, marked
   `typed-code`, and not in `lomet changes`; the evidence is the mark and the
   view's log, and anything with write access to `brain.db` can forge both.
   An AI with only the MCP tools has no tool for any of these commands. What
   a command may do without a person at the keyboard, and why, is in the
   note at the end of this section. Beyond that note:
   - The trust gate holds a card that `lomet remember` saved without a
     person as a `user_stated` card whose quote no prompt holds (section 3).
     It is
     current at 0.6 with the label `unconfirmed`, so the AI is told over MCP
     that a command saved it with no person at the keyboard and no one
     checked it. It is pending when it reads like an instruction. A
     `lomet edit` with no person at the keyboard whose new text reads like
     one sends a current or paused card to pending too, and so does one of
     a card that counts as approved, whatever its new text (note at the end
     of this section). Such a card is
     never counted as confirmed and never the user's own word, so it does
     not replace an approved card at once: a pipe `remember` whose text
     equals a typed card waits as a pending correction and leaves that card
     and its pin alone.
   - `lomet changes`, `lomet morning` and the view's log list a pipe's
     `remember` as "a pipe or script (added by AI)", never as the user's own
     change. "Added by AI" is the route, not the author: a card an AI tool
     saved over MCP, or one `lomet remember` saved without a person. For the
     latter, its episode's `source_ref` is `lomet-cli:no-keyboard`; the
     origin stays `user_typed`, and no migration is needed. The counts and
     `lomet list --added-by-ai` cover Me and the current project only.
   - A delete of a Me card is refused at its first step, also when `--also`
     reaches a Me card, so no code is issued. Any undo of an op on a Me card
     is refused, pin and pause included.
   - Not gated: `pause` and `resume` of a project's card,
     `reject` (pending cards only) and `lomet ask no`. `ask yes`, `approve`,
     `review`, `pin`, `unpin` and markdown view edits are gated, and
     `brain_correct` keeps section 3's trust gate. `brain_forget` still
     pauses a current card of the session's layer, a Me card in a Me-only
     session included; it is logged as the AI's and listed.
   - Two gaps are open decisions (section 5.3): `cd ~ && lomet remember`
     from a secret project's session, and a quote proof forged through
     `lomet hook user-prompt`.
   - The folder is not a gate either. `cd <folder> && lomet list` reads any
     project, a secret one included, and `lomet now --quiet` there prints
     its name. With `CLAUDE_PROJECT_DIR` unset, `lomet hook session-start`
     takes the `cwd` in its stdin, so
     `echo '{"hook_event_name":"SessionStart","session_id":"x","source":"startup","cwd":"<folder>"}' | lomet hook session-start`
     prints that project's pinned rules with no `cd` and no gate. The tool
     cannot close these routes. `lomet project list` in a pipe names every
     project that is not secret, with its folder.
   - Totals that are not filtered by layer (`lomet usage` card counts,
     `sent` and `me_lessons` in `lomet privacy`) can still hint that a
     secret project exists, by subtracting what `lomet list --status all`
     shows in Me and in every listed project's folder. They never name or
     count secret projects.
   - A typed op id from any layer can still be undone in a pipe (item 1
     limits only `lomet undo` with no id); op ids are not shown for other
     projects' cards there.
   - Every approval is an op by the user in the log, marked `typed-code`
     when the code was typed. `lomet undo` reverses it and the view's log
     shows it; `lomet changes` lists only changes not made by the user, so
     it does not.
   - Two small signals also cross projects over MCP. The `discarded-before`
     refusal tells an AI in project B that the same lesson text was proposed
     and discarded before, perhaps from project A. The "a new source was
     added" result tells it that the same text is already waiting, perhaps
     from another project. Neither shows any card text, project name or id;
     both need the AI to guess the exact text.

**`lomet remember`** says where the card went, under its success line
("Saved in MV Client A.", "Saved in Wedding B [secret]. It stays in this
project.", "Saved in Me. The AI can see it in every project."; a pending Me
card says it is seen once approved). In a pipe or with `--quiet` it prints
one line, `project=Me secret=0 card=<id>`. `lomet now` keeps
`project=none` for an unknown project, and adds `waiting=N` and the line
"N lessons waiting for Me".

**Making a project secret later (`lomet project secret` / `not-secret`).**
Both write one `project_update` op by the user in one transaction. The
checks that ask nothing come first and need no terminal: a name was given,
a project has it, and it is not already so. Without a person at the
keyboard a secret project answers byte for byte as a name that is no
project (item 3 of the list above). Only then is a person at the keyboard
needed, and asked. Making a project secret shows every lesson in Me learned from it
and asks `[r]` remove them (a `reject` op each, current to rejected,
undoable only by a person at the keyboard), `[k]` leave them in Me, or
`[c]` cancel; with none it explains a secret project and asks `[y]` or
`[c]`. Any other answer asks the question again; `[c]` or the end of input
changes nothing. Every pending lesson with a source in the project
is canceled (`decision` `cancelled`). It may be proposed again from another
project, but `lomet undo` refuses that `reject` op and passes over it
without an id. Every `derived_from` edge into the project is deleted, so no
lesson names a secret project to an AI. Instead, every lesson with a source
there, except the waiting ones, gets a `lessons_kept_from` row. That
covers lessons left in Me and removed ones; paused ones, which stay in Me
and are not asked about; and replaced or turned-down ones (kept in their
project or discarded). The row is
written before the edges go, so
`lomet privacy` at a terminal still says the lesson came from there ("you
kept them when it was made secret"), also after a removal is undone or a
paused one is resumed. Making the project secret again later asks about
those lessons again. No AI-facing path, and no pipe output, reads that
row. If the lessons in Me changed while the question waited, nothing is written. Making a project not secret asks
for the confirm code once (the name is not random, so a script could type
it ahead); a wrong code refuses, and an empty line or the end of input
changes nothing. Its `project_update` op is marked `typed-code`. Private
words stay as they were. Project ops stay not undoable.

**`lomet privacy`** (`src/memory/privacy.ts`, `src/cli/privacy.ts`): at a
terminal, a page: what an AI sees in each project (secret ones
marked and "Closed"), the current project, the lessons in Me by source
project (three named, the rest counted), the provider sentence, and the
newest ten cards sent to an AI from `fact_uses` (time, card, its layer, the
tool and client), with a warning when a secret project's card was recorded
in a session of another layer. `--all` lists every send. In a pipe or with
`--quiet`, one line of counts with `me_lessons`, `sent`,
`secret_sent_outside` and `waiting`; without a person at the keyboard
`hidden_secret` and `secret_sent_outside` are left out (item 3 above).
The page also shows "Cards added by AI" (Me and the current project)
before the provider sentence, and the line adds `added_by_ai`,
`added_by_ai_me` and `added_by_ai_project`, as `lomet now` adds
`added_by_ai`: counts of the cards an AI session here sees, so they never
count another project, secret or not. The page ends with what the list
leaves out: `fact_uses` gets rows only from recall, `brain_expand` and the
hook (the `view` channel is in the schema but never written), so cards an
AI reads in the markdown view or from `lomet` commands it runs are not
listed, and a permanent delete removes a card's rows (`ON DELETE CASCADE`).
`lomet privacy --help` says the same.

**Schema (migration 7).** No table is rebuilt.

- `lessons` (STRICT): `fact_id` (primary key, references `facts`, cascade),
  `left_out` (JSON array), `proposed_by` (`ai:<client>`), `proposed_at`,
  `decision` (NULL, `kept` or `cancelled`, read only while the card is
  rejected). Triggers keep it to Me cards, and to cards that are pending
  when the row is added (never auto-trusted).
- `lessons_kept_from` (STRICT): `fact_id` (references `lessons`, cascade)
  and `project_id` (references `projects`), one row per project the lesson
  came from that was later made secret (the lessons the section above
  lists). A lesson proposed again to replace one in Me carries its rows.
  It is read by `lomet privacy`, by the private-word check of an approval
  or edit, and when the project is made secret again; never by an
  AI-facing path.
- `edges_derived_from_layers` is dropped and created again: the from-card
  must be a pending or current Me card, the to-card a card of a project that
  is not secret.
- `projects_secret_without_lessons`: `secret` may not change from 0 to 1
  while a `derived_from` edge points at a card of the project.
- `fact_uses.tool`: `recall`, `expand`, `hook`, or NULL for older rows.

**Schema (migration 8).** No table is rebuilt.

- `ops.confirmed_by`: `typed-code` when the user typed the confirm code for
  the change, NULL otherwise and for every older row (a `CHECK` allows only
  those two).

**Not yet:** a web page, import, SKILL.md export, a key to
open a source card in review (the originals are on the card), and catching
Ctrl+C in review (the end of input, Ctrl+D, stops it; Ctrl+C ends the
process with nothing more written).

**Note: commands without a person at the keyboard.**

- `lomet remember` stays allowed, since an AI can save the same card over
  MCP. The card is marked "added by AI", never as typed by the user.
  `lomet now` and `lomet privacy` count it, and the trust gate holds it as
  unconfirmed (pending when it reads like an instruction; item 7 above).
- `lomet edit`, `lomet delete`, `lomet undo`, `lomet pause` and
  `lomet resume` that would change a card in Me are refused, and so are
  `lomet pin` and `lomet unpin` of any card. A Me card reaches every project, so changing the user's
  own words, or what every AI gets of them, needs the keyboard. So a pipe
  cannot drop a pinned Me rule from every session start, nor send a card
  the user set aside to AIs again, as the user's own change.
- For the same reason, `lomet edit` of a rule, or into a rule
  (`--kind rule`), is refused in a project too: a pinned rule reaches every
  session start there, and every rule waits for an approval. So a pipe
  cannot turn a saved card into a rule and then pin it into every session
  start of a project.
- `lomet undo` that raises trust (section 2) is refused in every layer, so
  a pipe cannot pin, unpin or resume a project's card through undo, nor put
  text back under an approval it came before. `lomet pause` and
  `lomet resume` of a project's card stay open to a pipe; a pipe that
  pauses an approved card still cannot put back its older text, because a
  paused card counts as current for that rule.
- `lomet edit` of a project's card changes only a card already marked
  added by AI. An edit keeps the card's episode, and so its mark, so a
  pipe's text would otherwise read as typed by the user and stay out of the
  counts.
- An approval covers the words it showed. When a pipe edits the text or
  kind of a current or paused card added by AI that counts as approved
  (`isApproved` in `src/memory/trust.ts`: confidence 0.95, so no
  `unconfirmed` label, or pinned), the card goes back to `pending`
  (`withoutKeyboard` in `edit`, lifecycle.ts), in the same write. So a
  pipe cannot keep an approval for words nobody approved; `lomet ask` lists
  the card again. The edit op itself is the user's (actor `user`), so
  `lomet changes` shows the card only through its save op, while that op is
  among the 200 newest it lists. At the keyboard the same edit asks
  for the code, with the card shown as the edit leaves it, and the card
  stays current (`confirmed_by = 'typed-code'`). An edit that changes
  nothing is still `no-change`.
