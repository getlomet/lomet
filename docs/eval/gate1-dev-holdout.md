# Gate 1: dev/holdout analysis of the losses (unofficial)

Unofficial work between round 0 and round 1. No new Gate 1 lock was used for
a claim and no official rerun was made. Numbers are session Recall@5 on the
470 scored questions of LongMemEval_S cleaned, split in two.

## Split (made before any per-question look)

- Seed `lomet-gate1-split-v1`.
- Within each `question_type`, sort the scored question ids by
  `sha256("lomet-gate1-split-v1:" + question_id)` (hex); the first
  `floor(n/2)` are dev, the rest holdout. Abstention questions are excluded.
- Dev 234, holdout 236 (preference 15/15, multi-session 60/61, temporal
  63/64, knowledge-update 36/36, single-session-user 32/32,
  single-session-assistant 28/28). The split file (kept outside the repo)
  has sha256 `04e1f7729dcf0ac76ab81dfe618932a6cb32ad9fecefdd9ba3f2829c1cfe857b`.
- Per-question results were read on dev only. Holdout was read as
  aggregates only.

Method: rebuild each question's store exactly as the adapter does, dump each
recalled card's index scores, and recompute the ranking offline. The
recomputation matched the real recall top 5 sessions on 234/234 dev and
236/236 holdout questions.

## Root causes (single-session-preference, dev misses)

1. Function and request words dominate. Preference questions are phrased as
   requests ("can you suggest some ... that would complement my ..."). Each
   of those words was a term in both the words index and the
   trigram index, and short turns that share only them won under BM25
   normalization.
2. Sessions rank by their single best card, while the evidence in a
   preference session is often spread over several moderately matching turns.
3. No stemming ("guitar" vs "guitars").
4. Vocabulary gaps (photography vs camera/lens), which need semantic matching.

Budget and card count are not causes: removing the token budget or raising
the card limit to 40 changes nothing. In every lost dev question the evidence
session is a candidate but ranked too low.

## Fix and results

English query stopwords (`src/search/stopwords.ts`, commit 915615c): query
side only, same rule as the Thai stopwords, all-stopword queries keep every
word. Measured with the committed code:

| set           | BM25  | before | after | preference before/after | flips (better/worse) |
| ------------- | ----- | ------ | ----- | ----------------------- | -------------------- |
| dev (234)     | 0.907 | 0.894  | 0.907 | 0.733 / 0.800           | 13 / 5               |
| holdout (236) | 0.920 | 0.924  | 0.936 | 0.800 / 0.867           | 13 / 6               |

Holdout per type, before/after: multi-session 0.879/0.890, temporal
0.889/0.908, knowledge-update and the single-session types unchanged.

Rejected or deferred:

- Summing the top 2 or 3 card scores per session raised dev but not holdout
  (top-3 sum: holdout 0.921 vs 0.924). It also changes the frozen session
  ranking rule, so it is a measurement-definition decision, not a Lomet fix.
- Plural expansion (word +/- "s") was mixed on dev; proper light stemming
  may be worth a later look.

## Interaction with the Thai search fixes

The Thai digit folding, Thai stopwords and aliases act on Thai script only.
Rebuilt from the merged code, Lomet's top lists are identical to the
round 0 code on 234/234 dev and 236/236 holdout questions. The English
stopwords leave the Thai dev set unchanged (98/111 hits for Lomet).
