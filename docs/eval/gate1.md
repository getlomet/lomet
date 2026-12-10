# Gate 1: Lomet vs the baselines on LongMemEval-cleaned

Gate 1 asks one question: does Lomet's retrieval beat a baseline on
LongMemEval_S cleaned? This page says how the
run is done, what Lomet does in it, and how to read the report. The harness
itself is described in [`eval/README.md`](../../eval/README.md).

The eval is retrieval only. No reader or judge model runs, so no paid
service is used, and the numbers are not answer accuracy. The report says so
in its first line.

## Procedure

1. A maintainer downloads LongMemEval_S cleaned to a local path, outside the
   repo or under the gitignored `eval/data/`. It is never committed.
2. From a clean checkout of the commit to be measured, after `npm ci`:

   ```sh
   npm run eval:lock -- --data <path>/longmemeval_s_cleaned.json
   ```

   This writes `eval/locks/gate1.lock.json`: the dataset sha256, the frozen
   config (metrics, both baselines, Lomet's settings, the bootstrap) with its
   own sha256, and the sha256 of the built harness. A second maintainer reviews the
   baseline and Lomet definitions in it. Commit the lock **before
   the first run**. It is never edited after results are seen.

3. Run:

   ```sh
   npm run eval:run -- --data <path>/longmemeval_s_cleaned.json \
     --out <outside the repo>/gate1-results.json \
     --report <outside the repo>/gate1-report.md
   ```

   The run refuses, before reading the dataset, when the harness, the config
   or `eval/` differ from the lock. The config holds the ICU version, so run
   on a Node with the same ICU as the lock.
   Expect about 3 seconds per question on a full haystack (about 500 turns),
   so roughly half an hour for the whole set: every turn goes through the
   real write path, whose duplicate check reads every current card.

4. Publish the report as written, losses included.
   If Lomet loses, at most two fix rounds follow. Each round gets a new lock
   from a new commit, and every round's report is kept.

## The Lomet adapter

`eval/lomet/adapter.ts`. Everything below is frozen in the lock under
`config.lomet`, and none of it was tuned on LongMemEval.

- **One store per question.** Each question gets a fresh in-memory SQLite
  store, opened, migrated and closed through `src/store/db.ts`, like any
  Lomet process.
- **One card per turn.** Every non-blank turn of the haystack becomes an
  episode and a card through `remember`, the same write path as
  `lomet remember`. The card holds the turn text only: session ids and role
  labels stay out, as in the baselines, because evidence sessions are named
  `answer_...`.
- **Every card is current.** Turns are remembered as typed by the user
  (`user_typed`, kind `fact`), so the trust gate makes each card current.
  Gate 1 measures retrieval, not the trust gate: an assistant turn stored as
  AI-inferred would be pending, could never be recalled, and questions about
  what the assistant said would be lost by design.
- **Dates.** Sessions are written oldest first, with the session date as the
  injected clock, so card ids, recency and duplicate handling follow the
  dates. An exact duplicate turn supersedes the older card, as it would for a
  user. An unknown date counts as the oldest, as in the baselines' tie order.
- **The query.** The question goes through `recall`, the function behind
  `brain_recall`, at the question date (or the newest session date when that
  is later). Recall reads only the `ai_visible_layers` view, so a superseded
  card can never be scored. The budget is the largest an MCP client may ask
  for (8000 tokens) and the card limit is the one an MCP client gets (20). A
  question longer than the 1000-character query limit is cut to it.
- **Ranking.** Sessions and turns rank in the order of their best recalled
  card. A session no recalled card came from is not ranked, so it counts as a
  miss at every k.
- **Context tokens.** The recalled cards' text plus the renderer's overhead
  per card, at 4 characters per token: what Claude Code would receive. The
  baselines count the top 5 session files.
- **Tokenizer.** Both baselines tokenize with Lomet's own search words
  (`src/search/segment.ts`), so all three systems split Thai and Latin text
  the same way.

## The report

`eval/report.ts`. It is in the JSON results under `report`, and `--report`
writes it as markdown.

- **Run metadata:** time, commit (read from `.git`; "unknown" when HEAD
  cannot be read), dataset, config and harness sha256, Node and ICU versions,
  tokenizer.
- **One section per baseline,** BM25 (the claim baseline) first, plain-files
  (a floor only) second.
- **Verdict line.** Lomet beats a baseline when the mean of Lomet minus
  baseline on session Recall@5, over scored questions, is above 0 **and** the
  lower bound of the 95% interval is above 0.
- **Losses first.** The first table lists every question type where the
  baseline scores higher, largest loss first. Ties and wins follow in a
  second table. A type with no loss says "None.".
- **All metrics:** session Recall@5 and @10, session NDCG@10, turn Recall@5
  and context tokens, overall, for both systems.
- **Interval:** paired percentile bootstrap. Each of 10,000 resamples draws n
  scored questions with replacement and averages Lomet minus baseline. The
  draws come from xorshift32 started from the frozen seed (20261126), afresh
  for every comparison, so the same results always give the same report. The
  interval is the sorted resample means at positions 250 and 9749, counting
  from 0.

Abstention questions (`_abs`) and questions with no evidence session are left
out of every number. The report holds question types, counts and numbers
only, never question ids or dataset text.
