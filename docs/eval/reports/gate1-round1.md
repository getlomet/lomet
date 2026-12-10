# Gate 1 retrieval report

Retrieval only. No reader or judge model ran, so these numbers are not answer accuracy.
Compared metric: session Recall@5 over scored questions; abstention questions are left out. Intervals: paired bootstrap, 10000 resamples, seed 20261126, 95%.

## Run

| Item                  | Value                                                            |
| --------------------- | ---------------------------------------------------------------- |
| Generated             | 2026-11-27T21:07:34.499Z                                         |
| Commit                | 29919eac8a86ca1959f718704841ea02587fd9ce                         |
| Dataset sha256        | d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442 |
| Config sha256         | 914943f503692b59823736152da1fc0ff4cc4d9c3a843d398392cfc859e01865 |
| Harness bundle sha256 | 39ca8d025c0d3f5f0bddeb963debf447a55fa593e05130e09c6fc7c0d6a3399f |
| Node                  | v24.22.1                                                         |
| ICU                   | 78.3                                                             |
| Tokenizer             | lomet-search-words-v2+th:icu+icu:78.3                            |

## Lomet vs bm25 (claim baseline)

Lomet does not beat bm25 on session Recall@5: +0.008 (95% CI -0.008 to +0.024) over 470 questions.

### Question types where bm25 wins

| Question type             | Questions | Lomet | bm25  | Difference | Interval                |
| ------------------------- | --------- | ----- | ----- | ---------- | ----------------------- |
| single-session-preference | 30        | 0.833 | 0.867 | -0.033     | 95% CI -0.167 to +0.100 |
| single-session-user       | 64        | 0.984 | 1.000 | -0.016     | 95% CI -0.047 to 0.000  |
| temporal-reasoning        | 127       | 0.888 | 0.890 | -0.002     | 95% CI -0.032 to +0.028 |

### Other question types

| Question type            | Questions | Lomet | bm25  | Difference | Interval                |
| ------------------------ | --------- | ----- | ----- | ---------- | ----------------------- |
| single-session-assistant | 56        | 1.000 | 1.000 | 0.000      | 95% CI 0.000 to 0.000   |
| knowledge-update         | 72        | 0.993 | 0.972 | +0.021     | 95% CI 0.000 to +0.049  |
| multi-session            | 121       | 0.867 | 0.829 | +0.037     | 95% CI +0.010 to +0.067 |

### All metrics, all question types

| Metric                      | Lomet  | bm25    | Difference |
| --------------------------- | ------ | ------- | ---------- |
| Session Recall@5            | 0.922  | 0.914   | +0.008     |
| Session Recall@10           | 0.957  | 0.949   | +0.008     |
| Session NDCG@10             | 0.906  | 0.896   | +0.010     |
| Turn Recall@5               | 0.681  | 0.675   | +0.006     |
| Context tokens per question | 6836.2 | 16416.7 |            |

## Lomet vs plain-files (floor only, no claim is made against it)

Lomet beats plain-files on session Recall@5: +0.120 (95% CI +0.093 to +0.149) over 470 questions.

### Question types where plain-files wins

None.

### Other question types

| Question type             | Questions | Lomet | plain-files | Difference | Interval                |
| ------------------------- | --------- | ----- | ----------- | ---------- | ----------------------- |
| single-session-user       | 64        | 0.984 | 0.938       | +0.047     | 95% CI 0.000 to +0.109  |
| knowledge-update          | 72        | 0.993 | 0.917       | +0.076     | 95% CI +0.035 to +0.125 |
| temporal-reasoning        | 127       | 0.888 | 0.800       | +0.088     | 95% CI +0.041 to +0.138 |
| multi-session             | 121       | 0.867 | 0.753       | +0.113     | 95% CI +0.070 to +0.158 |
| single-session-assistant  | 56        | 1.000 | 0.804       | +0.196     | 95% CI +0.089 to +0.304 |
| single-session-preference | 30        | 0.833 | 0.433       | +0.400     | 95% CI +0.200 to +0.600 |

### All metrics, all question types

| Metric                      | Lomet  | plain-files | Difference |
| --------------------------- | ------ | ----------- | ---------- |
| Session Recall@5            | 0.922  | 0.802       | +0.120     |
| Session Recall@10           | 0.957  | 0.885       | +0.072     |
| Session NDCG@10             | 0.906  | 0.782       | +0.124     |
| Turn Recall@5               | 0.681  | 0.415       | +0.266     |
| Context tokens per question | 6836.2 | 17540.1     |            |

## Round 1 context (added after the run, numbers above unchanged)

**Verdict against the pre-registered rule (mean of Lomet minus bm25 > 0 and
the lower 95% bound > 0): FAIL.** The mean difference is +0.008, but the
interval runs from -0.008 to +0.024, so the lower bound is not above zero.

- Lock: `eval/locks/gate1-round1.lock.json` (file sha256
  `ff2f502a2855ed222eccb993c9a5cb16b824e51eddac964931c93783b613f24f`),
  committed in 29919ea before the run. The run refused nothing and used
  commit 29919ea: bad927b plus the Claude Code task lock (6b78ace) and the
  lock itself. The round 0 lock and the provisional round 1 lock are kept
  unchanged.
- Frozen before the run: LongMemEval_S cleaned (HF revision 98d7416), the
  13-session duplicate rule, session Recall@5 with the best-card session
  ranking (not a top-2 sum), search index format 2, tokenizer v2, paired
  bootstrap with 10,000 resamples and seed 20261126.
- Change since round 0 that touches English retrieval: English query
  stopwords (915615c). The Thai search changes act on Thai script only and
  left every round 0 top list unchanged.
- bm25 and plain-files gave the same per-question results as in round 0
  (0 changes each), so every difference below comes from Lomet.

### Lomet, round 1 vs round 0, by question type

| Question type             | Questions | Round 0 | Round 1 | bm25  |
| ------------------------- | --------- | ------- | ------- | ----- |
| knowledge-update          | 72        | 0.986   | 0.993   | 0.972 |
| multi-session             | 121       | 0.852   | 0.867   | 0.829 |
| single-session-assistant  | 56        | 1.000   | 1.000   | 1.000 |
| single-session-preference | 30        | 0.767   | 0.833   | 0.867 |
| single-session-user       | 64        | 0.984   | 0.984   | 1.000 |
| temporal-reasoning        | 127       | 0.874   | 0.888   | 0.890 |
| All (Session Recall@5)    | 470       | 0.909   | 0.922   | 0.914 |

Per question, Lomet round 1 is better than round 0 on 26 questions, worse on
11 and the same on 433. Against bm25, Lomet is higher on 30 questions and
lower on 15 (round 0: 18 and 19). Context tokens per question: 6,836 in
round 1 (round 0: 6,487; bm25 16,417; plain-files 17,540).

### Dev / holdout view (does not change the verdict)

The stopword fix was chosen while looking at the dev half of a seeded split
(`docs/eval/gate1-dev-holdout.md`, seed `lomet-gate1-split-v1`), so the
holdout half is the fairer check of whether it generalizes.

| Half    | Questions | Lomet | bm25  | Difference |
| ------- | --------- | ----- | ----- | ---------- |
| dev     | 234       | 0.907 | 0.907 | +0.000     |
| holdout | 236       | 0.936 | 0.920 | +0.016     |

An informal paired bootstrap on each half (Python RNG, not the harness, so
only indicative) gives dev -0.023 to +0.022 and holdout -0.005 to +0.038.
Neither half clears the rule on its own.

### Limits

- Retrieval only; no reader or judge model.
- Round 1 is the first of at most two fix rounds. The fix was general (query
  stopwords), not tuned per question, but it was selected on the dev half.
- single-session-preference has 30 questions, so one question moves it by
  0.033.
- Lomet uses about 42% of bm25's context tokens per question; the rule does
  not weigh this.

## After this round

Round 2, the last fix round, ended with no official run: see
[gate1-round2.md](gate1-round2.md). This round 1 report stays the final Gate 1
result.
