# Thai holdout result (blind set, measured once)

These are the reference figures for Lomet's Thai retrieval. The dev-set
numbers further down were measured on data the search fixes were tuned against,
so they are labeled dev/tuned and are not a claim.

## Freeze record

The record, `FROZEN.json`, is kept outside the repo.

| Item                    | Value                                                                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Written by              | A maintainer, without seeing the alias or stopword tables or any search code                                                       |
| Frozen at               | 2026-11-28 02:06 (+07:00), before anyone on the Lomet side read the contents                                                       |
| Dataset sha256          | `07ce256a01f2108ddec254ab1a7043d9d22bbbc571fd60d9259be1cd8c6d1522` (rule: `datasetSha256Of` in `eval/thai/dataset.ts`)             |
| questions-holdout.jsonl | 8865 bytes, sha256 `69707c0e85781872c9a1b6ae1f26e4e69f1b88e530afe2dd3ccd438a9100b230`                                              |
| corpus-holdout.jsonl    | 20406 bytes, sha256 `244e424536f8e56c5770158ce190196d73c8d7c82c7b36cbf54de4ff5c2d4199`                                             |
| Size                    | 30 questions (27 scored, 3 absent), 87 facts                                                                                       |
| Code                    | commit `3cf1158` (search code `d129111`), exactly as committed                                                                     |
| Scoring                 | a hit when every `required_fact_ids` is in the top 5; absent questions are scored separately (a hit only when nothing is returned) |
| Runs                    | one run, with no changes before or after                                                                                           |

The holdout is a separate set. It does not change the provisional dev lock
`eval/locks/thai-dataset.lock.json`, and it is not pinned `--final`. The raw
results JSON, `run-holdout-07ce256a.json`, is kept outside the repo.

## Holdout result (reference)

| category                         | n      | plain-files    | bm25           | lomet          |
| -------------------------------- | ------ | -------------- | -------------- | -------------- |
| direct                           | 3      | 3              | 3              | 3              |
| paraphrase                       | 3      | 2              | 1              | 1              |
| colloquial                       | 3      | 3              | 3              | 3              |
| code-switch                      | 3      | 3              | 3              | 3              |
| superseded                       | 3      | 2              | 1              | 2              |
| no-space                         | 3      | 3              | 3              | 3              |
| transliteration                  | 6      | 3              | 3              | 5              |
| numbers                          | 3      | 3              | 3              | 3              |
| **all scored**                   | **27** | **22 (81.5%)** | **20 (74.1%)** | **23 (85.2%)** |
| stale fact in top 5 (superseded) | 3      | 2              | 2              | 0              |
| absent returned nothing          | 3      | 0              | 0              | 0              |

**Gate (Lomet at least 80% and at least 10 points above the best baseline): FAIL.**
Lomet scores 85.2%, which clears the 80% bar. But the best baseline this round
is plain-files at 81.5%, so the margin is +3.7 points, well short of 10.
Against bm25, the external claim baseline, the margin is +11.1 points. With 27
questions, one question is 3.7 points, so these margins are coarse.

No alias, stopword or search code was changed after seeing this result.

Later change (2026-11-28, after review, not tuned on the holdout): ใช้ was
removed from the Thai stopword list because it is a topic verb and broke the
list's own rule. The holdout is spent, so it was not rerun as a claim; the
numbers above are for the code at the time.

## Dev set (tuned, not a claim)

Dev set: 121 questions (111 scored, 10 absent), 223 facts, sha256 `c07900c3…`,
provisional pin `3cf1158`. Two maintainers wrote 50 and 71 questions.

|                              | plain-files | bm25       | lomet before fixes (`cafbcae`) | lomet after fixes (`d129111`) |
| ---------------------------- | ----------- | ---------- | ------------------------------ | ----------------------------- |
| all scored (111)             | 84 (75.7%)  | 86 (77.5%) | 90 (81.1%)                     | 98 (88.3%), +10.8 vs bm25     |
| absent returned nothing (10) | 0           | 0          | 0                              | 0                             |

Things that make the dev figure optimistic:

- **The คุณ stopword.** คุณ was taken off the stopword list after seeing
  q-a-006 (a person named with คุณ) fail on the dev set. The rationale is that honorifics are
  part of names, just as พี่ and น้อง were never on the list. Still, the eval
  prompted the change. Without it, dev was 97/111 (87.4%), +9.9 points, which
  would have missed the gate.
- **Alias overlap.** 47 of the 119 alias entries match a term in a dev
  question. The table was written as general dev vocabulary without reading the
  eval files, but the overlap means dev transliteration gains (8 to 15 of 18)
  are not independent evidence. The holdout's 5 of 6 is the reference figure.

## Gate 1 regression (unofficial)

LongMemEval_S cleaned, Lomet only. The script, `lme-lomet.ts`, is kept
outside the repo and runs outside the lock. It runs code `3793fc8` alone
and with the four search commits applied. Session Recall@5 is 0.909 both before
and after, and no question changed on any metric (0 of 500). The script
reproduces the official round 0 numbers. This is not a Gate 1 result; the
official rerun comes later, together with the preference fixes.

## Post-hoc failure analysis (for later work only)

This analysis was written after the measurement, by reading the holdout
contents. Nothing here was used to change the search.

- **q-h-001 (transliteration), all systems missed.** The query has a short
  part of a transliterated name on its own, while the alias table only knows
  the full forms. A Thai decoy card with a full form ranks first. Partial or
  short transliterations need fuzzy matching (later work), not more table entries.
- **q-h-019 (superseded), all systems missed.** The current card loses to
  cards that share the query's two common words and to a decoy that states
  the old fact. The words carry little topic, so it needs semantic matching.
- **q-h-025 and q-h-027 (paraphrase): Lomet and bm25 missed, plain-files hit.**
  These are pure paraphrases that share no word with their cards. Paraphrase
  is left for later work.
- **Absent 0/3.** Lomet returns 19 to 20 cards because the questions name
  entities that have close neighbors in the corpus. Getting a "nothing found" answer needs a
  calibrated threshold or an answerability check on separate data (later
  work).
- **Where plain-files leads:** its only edge over Lomet is the two
  paraphrase questions above (plain-files 2 of 3, Lomet 1 of 3). Lomet leads on
  transliteration (5 against 3 of 6) and keeps stale facts out of the top 5
  (0 against 2 of 3). With 27 questions, the 10-point margin over the best
  baseline is coarse: it takes three more Lomet hits than plain-files.
