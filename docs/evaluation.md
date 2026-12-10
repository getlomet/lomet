<!-- SPDX-License-Identifier: Apache-2.0 -->

# Evaluation

The short version: on the one retrieval test that has been run, Lomet ties a
BM25 baseline. It does not beat it. This page gives the numbers, what they
do and do not measure, and how to run the test again.

## What was measured

Gate 1 is a retrieval-only test on LongMemEval_S cleaned, with 470 scored
questions. No reader or judge model runs, so it does not measure answer
accuracy. It asks one thing: for each question, are the sessions that hold
the evidence among the top results? The procedure is in
[eval/gate1.md](eval/gate1.md).

The compared metric is session Recall@5. Two baselines run on the same data:
bm25, the baseline the claim is made against, and plain-files, which is a
floor only.

## Result: a tie with bm25

Round 1 is the final Gate 1 result. The full report is
[eval/reports/gate1-round1.md](eval/reports/gate1-round1.md).

The rule was written down before the run: the mean of Lomet minus bm25 on
session Recall@5 must be above 0, and the lower bound of the 95% interval
must be above 0 too.

**Result: FAIL.**

| System | Session Recall@5 |
| ------ | ---------------- |
| Lomet  | 0.922            |
| bm25   | 0.914            |

The difference is +0.008, with a 95% interval from -0.008 to +0.024 (paired
bootstrap, 10,000 resamples). The lower bound is not above 0, so Lomet ties
bm25 on retrieval. It does not beat it.

### By question type

Session Recall@5, Lomet against bm25, copied from the round 1 report.

| Question type             | Questions | Lomet | bm25  | Difference | Interval                |
| ------------------------- | --------- | ----- | ----- | ---------- | ----------------------- |
| single-session-preference | 30        | 0.833 | 0.867 | -0.033     | 95% CI -0.167 to +0.100 |
| single-session-user       | 64        | 0.984 | 1.000 | -0.016     | 95% CI -0.047 to 0.000  |
| temporal-reasoning        | 127       | 0.888 | 0.890 | -0.002     | 95% CI -0.032 to +0.028 |
| single-session-assistant  | 56        | 1.000 | 1.000 | 0.000      | 95% CI 0.000 to 0.000   |
| knowledge-update          | 72        | 0.993 | 0.972 | +0.021     | 95% CI 0.000 to +0.049  |
| multi-session             | 121       | 0.867 | 0.829 | +0.037     | 95% CI +0.010 to +0.067 |

## Context returned per question

In this harness, on this dataset, Lomet returned 6,836 tokens of context per
question and bm25 returned 16,417, which is about 58% fewer. The Gate 1 rule
does not weigh this, and the figure says nothing about other data or other
setups.

## Against the plain-files floor

Lomet scores 0.922 and plain-files 0.802 on session Recall@5: a difference of
+0.120, with a 95% interval from +0.093 to +0.149. Plain-files is a floor
only. No claim is made against it.

## Round 2

Round 2 allowed one fix, written down before the code existed. Under its own
rule it was NO-GO: Lomet's holdout session Recall@5 had to be above 0.935876,
and it was 0.931003. So there was no official round 2 run, and round 1
stands. The record is
[eval/reports/gate1-round2.md](eval/reports/gate1-round2.md).

## Thai holdout

A blind Thai set was measured once: 27 scored questions. These are reference
figures only, and the sample is small. Its own gate (Lomet at least 80% and
at least 10 points above the best baseline) failed: Lomet cleared 80%, but
was 3.7 points above plain-files.

| System      | Hits  |
| ----------- | ----- |
| Lomet       | 23/27 |
| bm25        | 20/27 |
| plain-files | 22/27 |

The record is [eval/thai-holdout.md](eval/thai-holdout.md).

## Run it again

The steps are in [eval/gate1.md](eval/gate1.md), and the harness is described
in [eval/README.md](../eval/README.md). You supply the dataset from a local
path. Datasets are never committed to this repository. LongMemEval is under
the MIT license; see [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
