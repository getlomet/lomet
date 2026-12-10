# Lomet eval harness

Retrieval eval for Gate 1 (see [`docs/eval/gate1.md`](../docs/eval/gate1.md)).
It is built to `dist/eval/` by `scripts/build-eval.mjs` and is never
shipped in the npm package. It needs no network and no paid service: it scores
retrieval only, with no LLM reader or judge.

## Data

The harness runs on LongMemEval-cleaned (LongMemEval_S, cleaned), which the
user downloads to a local path. **The dataset is never committed, copied or
redistributed.** Pass its path with `--data`. If you keep it inside the
checkout, put it under `eval/data/`, which is gitignored.

LongMemEval is MIT-licensed. Its attribution and source are in
[`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md#longmemeval-data-used-by-the-eval-harness-not-shipped).
No LongMemEval code or text is copied into this repo; the harness only reads
the published JSON shape.

## Claims

**External claims compare Lomet against the BM25 baseline.** Plain-files is a
floor only: it has no IDF and no stopwords, so beating it shows little. A
result may say Lomet beats plain-files only next to its BM25 result. The lock
and every results document name the two roles (`baselines.claim` is `bm25`,
`baselines.floor` is `plain-files`).

## Commands

```sh
npm run eval:lock -- --data <path>/longmemeval_s_cleaned.json
npm run eval:run -- --data <path>/longmemeval_s_cleaned.json [--out <results.json>] [--report <report.md>]
```

Relative paths are taken from the directory you ran npm in (`INIT_CWD`). The
whole procedure, the Lomet adapter and how to read the report are in
[`docs/eval/gate1.md`](../docs/eval/gate1.md).

- `eval:lock` checks that the file is in LongMemEval shape, then writes
  `eval/locks/gate1.lock.json`: the sha256 of the dataset file, question
  counts, the frozen config with its own sha256, the sha256 of the built
  harness bundle (`dist/eval/`) and the esbuild version that built it. The
  lock holds no dataset text. Commit it **before** the first run. It is never
  edited after results are seen, so `eval:lock` refuses to replace a lock for
  a different dataset, config or harness. It also refuses when `git status`
  shows uncommitted changes in `eval/`, `src/`, `scripts/build-eval.mjs`,
  `package.json`, `package-lock.json` or `tsconfig.json`: the bundle is
  built from all of these, so the locked bundle can be rebuilt from a commit.
- `eval:run` refuses to run unless all of these hold, checked in this order
  and before it reads the dataset:
  - the sha256 of the freshly built `dist/eval/` matches the lock;
  - the frozen config matches the lock;
  - `git status --porcelain -- eval/` is empty (untracked files count;
    gitignored `eval/data/` does not), so the `eval/` code and the lock are
    committed. `src/` modules in the bundle are pinned by the bundle hash,
    and were committed when the lock was made, so this check stays on
    `eval/`;
  - the dataset bytes match the lock.

  Locks must live under `eval/locks/` (`--lock` elsewhere is refused), so the
  git check always covers them. Both commands must run from the top of the
  git checkout, which `npm run` does.

  It prints a JSON results document (ids, question types and numbers only)
  with one summary per system (plain-files, bm25, then Lomet) and the report
  data. `--out` must point outside the repo or under `eval/data/`.
  `--report` also writes the markdown report (`eval/report.ts`): question
  types, counts and numbers only, no ids. It follows the `--out` rule, so it
  can never replace the lock or another tracked file, and it may not be the
  dataset or the results file. Both paths are checked before anything runs.
  The report is written first, so a failed report write prints no results.
  When the JSON goes to stdout, the line saying where the report went goes
  to stderr.

The bundle hash is sha256 over `<path>\0<sha256 of file>\n` for every file in
`dist/eval/`, sorted by POSIX path. `scripts/build-eval.mjs` removes its
earlier output before each build, so stale files cannot change it; it stops
instead of deleting anything else it finds there. `--outdir <dir>` builds
somewhere other than `dist/eval/` (the tests do, so test processes in one
checkout never share a build), and `lock.js` and `run.js` hash the directory
they run from. The hand-run Claude Code recipe (`eval/claude-code/README.md`) is
built apart, as `claude-code-run.js` in `dist/eval-cc/` (`--cc-outdir <dir>`
elsewhere), so a change to that recipe never changes the hash the Gate 1 lock
pins. The recipe hashes its own directory the same way and records that hash
and its esbuild version in each batch's `runs.json`. The two output
directories must be separate, and neither may hold the other. Its sources are
under `eval/`, so `eval:lock` still refuses while the recipe has uncommitted
changes. The bundle includes every `src/` module the harness imports,
and its bytes depend on the esbuild version in `package-lock.json`: run from
the commit that made the lock, after `npm ci`. The build compiles the esbuild
version into the bundle, and when the hash does not match the lock and the
versions differ, `eval:run` says so. The git check is the one use of `child_process` in
`eval/` (`eval/git.ts`). It runs `git rev-parse --show-toplevel` and
`git status` with fixed arguments and no shell. `--no-optional-locks` means
it never writes the index. `GIT_*` variables are dropped, so it always checks
the checkout it runs in, and `LC_ALL=C` keeps git's errors in English.

Exit codes: 0 done, 1 refused or failed, 2 usage error.

## Definitions (frozen in the lock)

- **Files both baselines search:** one markdown file per session (date
  heading, then `**role:** content` per turn), built in memory, tokenized with
  the same tokenizer as Lomet's words index. The date heading and role
  labels are part of the file, so they can match. Turns are ranked for
  turn-level metrics by turn text only (no heading, no role label). Session
  ids are kept out of the file text, because LongMemEval names evidence
  sessions `answer_...`. Ties go to the newer file, then the later file in the
  haystack. The context handed to a reader is the top 5 files.
- **Baseline `plain-files` (floor):** a file scores one point per distinct
  query term it contains, case-folded.
- **Baseline `bm25` (claims):** Okapi BM25 with `k1 = 1.2` and `b = 0.75`,
  both frozen in the config. For each distinct query term `t` in document
  `D`: `idf(t) * tf * (k1 + 1) / (tf + k1 * (1 - b + b * |D| / avgdl))`, with
  `idf(t) = ln(1 + (N - n(t) + 0.5) / (n(t) + 0.5))`. `N`, `n(t)` and `avgdl`
  come from the documents being ranked: one question's haystack sessions, or
  its turns.
- **Tokenizer:** Lomet's own search words (`src/search/segment.ts`, through
  `createSearchTokenizer` in `eval/tokenize.ts`): text folded (NFC, lower
  case), split at script boundaries (Thai, other letters, digits), then each
  Thai run segmented with `Intl.Segmenter('th', { granularity: 'word' })`.
  Its id names whether Thai segmentation was available and the ICU version,
  and is part of the frozen config, so a lock made on one ICU refuses a run on
  another.
- **Repeated sessions:** the published LongMemEval_S cleaned file repeats a
  haystack session within one question in 13 of 500 questions (same id,
  identical turns, a different date; never an evidence session). The loader
  keeps such a session once, at its first position and date, for all three
  systems. A repeated id whose turns differ is refused. The rule is frozen in
  the config (`duplicateSessions`).
- **Lomet:** see [`docs/eval/gate1.md`](../docs/eval/gate1.md#the-lomet-adapter).
- **Metrics:** session level (evidence = `answer_session_ids`) and turn level
  (evidence = turns with `has_answer: true`, id `<session id>_<turn number>`).
  Recall@k is the share of evidence ids in the top k, for k = 5 and 10.
  RecallAll@k is 1 only when every evidence id is in the top k. NDCG@10 uses
  binary relevance. Context tokens are characters / 4, rounded up.
  Abstention questions (ids ending `_abs`) are excluded. The primary metric is
  session Recall@5.
