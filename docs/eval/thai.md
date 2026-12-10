# Thai retrieval set

The Thai set measures whether Lomet finds Thai memories. The maintainers write it
(at least 100 questions). Nothing
in it is copied or translated from another dataset. The data stays outside
the repo. The repo keeps only the hashes, in `eval/locks/thai-dataset.lock.json`.

## Format

There is one folder, with a pair of JSONL files for each author:
`questions-<author>.jsonl` and `corpus-<author>.jsonl` (`eval/thai/dataset.ts`).
`<author>` is one letter (`questions-a.jsonl`), never a person's name: file
names go into the pin, which is public. The current pin names `a` and `b`.

- Corpus fact: `id`, `text`, `created_at` (ISO 8601 with an offset), and
  `supersedes` (null, or the id of an older fact that this one replaces).
- Question: `id`, `query`, `required_fact_ids`, `category`, and an optional
  `note`. The categories are direct, paraphrase, colloquial, code-switch,
  superseded, absent, no-space, transliteration and numbers.
- Every corpus file goes into one memory store, and every question is asked
  against all of it.
- Ids must be unique across all files. Every referenced id must exist. A
  required fact may not be one that a later fact superseded.
- An `absent` question has `[]` and is scored apart. The whole set may have
  at most 10 of them.

## Scoring

A question is a hit only when **every** required fact is in the top 5. This
is all-required recall@5, the same k as Gate 1. The runner also reports:

- the mean recall@5;
- stale@5 for superseded questions: a replaced fact appears in the top 5;
- for absent questions, how often a system returned nothing.

Results are broken down per category and per author.

## Systems

- **Lomet:** each question gets a fresh in-memory store. Facts are written
  oldest first, at their own time, with the real `remember`. A fact that has
  `supersedes` is written with the real `correct`, so the old card leaves
  the AI-visible view. The query then goes through the real `recall`, with
  the Gate 1 budget and card limit. Nothing reads the tables.
- **bm25 and plain-files:** each fact is one note file. The tokenizer is
  Lomet's words tokenizer. Superseded notes stay in the files, as they would
  in a notes folder. Only files that score above 0 are returned.

## Commands

```sh
npm run eval:thai -- validate --data <dir>
npm run eval:thai -- pin --data <dir> [--final]
npm run eval:thai -- run --data <dir> [--out <results.json>]
```

- `validate` needs no lock. Authors use it to check their files.
- `pin` writes the lock. Without `--final`, the pin is provisional and a
  later pin replaces it. `--final` needs at least 100 questions, and a final
  pin is never replaced.
- `run` refuses unless every file matches the pin byte for byte.
- `pin` and `run` refuse when git shows an uncommitted change under `eval/`,
  `src/`, `scripts/build-eval-thai.mjs`, `package.json`, `package-lock.json`
  or `tsconfig.json`, and outside a git checkout. Run them from the top of
  the checkout.

The runner is built to `dist/eval-thai/`, apart from `dist/eval/`, so it never
changes the Gate 1 bundle hash.

The older single-file format (`eval/thai/schema.ts`, with tune and test splits)
is still in the repo, but it is not used for this set.
