# Gate 1 round 2 report (NO-GO, no official run)

Round 2 was the last fix round allowed by the Gate 1 rules. Its one change,
query-side English plural variants, was pre-registered (commit `ad38b64`, see
Evidence) before the code existed and before any measurement. The measurement
below is unofficial (a provisional lock, dev and holdout only). Under the
pre-registered go / no-go rule the result is **NO-GO**: there is no official
round 2 run, and [round 1](gate1-round1.md) stays the final Gate 1 result.

## Verdict under the pre-registered rule

The pre-registration allows an official run only if Lomet's holdout session
Recall@5 with the new code is strictly above round 1's (0.935876) and Thai dev
stays at >= 98/111.

| Check                          | Required   | Round 2  | Met |
| ------------------------------ | ---------- | -------- | --- |
| Lomet holdout session Recall@5 | > 0.935876 | 0.931003 | no  |
| Thai dev hits                  | >= 98/111  | 98/111   | yes |

The first check fails, so the decision is no-go.

## Numbers

Session Recall@5, the same 470 scored questions split by `split.json`
(seed `lomet-gate1-split-v1`, dev 234 / holdout 236, sha256
`04e1f7729dcf0ac76ab81dfe618932a6cb32ad9fecefdd9ba3f2829c1cfe857b`). The
holdout aggregate was looked at once, with no per-question view.

| Set           | Lomet round 2 | Lomet round 1 | bm25   | Lomet r2 - bm25 (95% CI)     | Lomet r2 - r1 (95% CI)       |
| ------------- | ------------- | ------------- | ------ | ---------------------------- | ---------------------------- |
| dev (234)     | 0.9128        | 0.9073        | 0.9073 | +0.0056 (-0.0157 to +0.0262) | +0.0055 (-0.0109 to +0.0222) |
| holdout (236) | 0.9310        | 0.9359        | 0.9199 | +0.0111 (-0.0086 to +0.0331) | -0.0049 (-0.0190 to +0.0099) |

The intervals were computed **outside the harness**: a paired bootstrap in a
Python script with Python's RNG, 10,000 resamples, seed 20261126. They are not
the harness's intervals and are not a Gate 1 verdict. bm25 gave the same
result as round 1 on every question, so the runs are comparable.

### By question type, holdout (change versus round 1 in questions)

| Question type             | Questions | Round 2 | Round 1 | bm25  | Change |
| ------------------------- | --------- | ------- | ------- | ----- | ------ |
| knowledge-update          | 36        | 0.986   | 0.986   | 0.986 | +0.00  |
| multi-session             | 61        | 0.876   | 0.890   | 0.851 | -0.82  |
| single-session-assistant  | 28        | 1.000   | 1.000   | 1.000 | +0.00  |
| single-session-preference | 15        | 0.933   | 0.867   | 0.867 | +1.00  |
| single-session-user       | 32        | 1.000   | 1.000   | 1.000 | +0.00  |
| temporal-reasoning        | 64        | 0.887   | 0.908   | 0.886 | -1.33  |

Guard (from the pre-registration): **temporal-reasoning fell by 1.33 questions on the
holdout**, more than the 1-question threshold, so it is reported here.

### By question type, dev

| Question type             | Questions | Round 2 | Round 1 | bm25  | Change |
| ------------------------- | --------- | ------- | ------- | ----- | ------ |
| knowledge-update          | 36        | 1.000   | 1.000   | 0.958 | +0.00  |
| multi-session             | 60        | 0.870   | 0.843   | 0.807 | +1.62  |
| single-session-assistant  | 28        | 1.000   | 1.000   | 1.000 | +0.00  |
| single-session-preference | 15        | 0.800   | 0.800   | 0.867 | +0.00  |
| single-session-user       | 32        | 0.969   | 0.969   | 1.000 | +0.00  |
| temporal-reasoning        | 63        | 0.863   | 0.869   | 0.895 | -0.33  |

On dev, 14 questions changed (9 up, 5 down). None of them showed the code
contradicting the written rules, so the one allowed dev correction was not
used.

### Thai dev

`eval:thai` on the Thai dev set: Lomet 98/111 hits, the same as before, with
no question changing (bm25 86/111, plain-files 84/111).

## Deviations from the pre-registration

1. The provisional lock is committed in the repo at
   `eval/locks/gate1-round2-provisional.lock.json`. The pre-registration said it would
   be kept outside the repo, but the harness refuses locks outside
   `eval/locks/`.
2. The pre-registration names `src/search/words.ts` for the `letter` script value; that
   file does not exist, and the value is defined in `src/search/segment.ts`.
   Behavior is as written.
3. Two readings of the rules the pre-registration left open: a word with any character
   outside a to z (for example an accented letter) gets no variants, and "y"
   counts as a consonant before a final "y" (so a word ending in "yy" gets the
   "ies" form).

## Run notes

- All results come from one run, started at 05:32 and finished at 06:10
  (Asia/Bangkok, 28 November 2026), exit code 0, from commit `624609e` under the
  provisional lock (config sha256
  `ff2ff4b03d071822021359067379e5f7eb12a4e91e7fe5a4296da818780a5a45`, bundle
  sha256 `03a3849b42d81c5b9fd3ad184e2ca52aa18e377e63dd04bab433c74a0ad126a4`).
- A second run was started by mistake while the first was still running. It
  was killed within 25 seconds, before it wrote any result. Its build step
  rebuilt the harness bundle from the same commit while the first run was
  already running.

## Evidence

The round 2 branch (from `7baa36e`) was kept unmerged as the record:

| Commit    | Content                                                                                      |
| --------- | -------------------------------------------------------------------------------------------- |
| `ad38b64` | pre-registration, committed before the code and any run                                      |
| `d6c55f6` | `src/search/plurals.ts` and the `queryTerms` wiring                                          |
| `796c5c5` | search tokenizer id `lomet-search-words-v3`, docs                                            |
| `624609e` | provisional lock (sha256 `808a4f5b7629fed3c0cab133ca6ab75b37a935e55d20e23481f70266ed76aac9`) |

The plural variants are not merged.

## Claim

Round 1 is the final Gate 1 result: Lomet does not beat bm25 on session
Recall@5 (+0.008, 95% CI -0.008 to +0.024, 470 questions). The claim wording
stays: recall comparable to bm25 (no significant difference) on LongMemEval_S
cleaned, using about 58% less context (6,836 against 16,417 tokens per
question). Never "beats bm25".
