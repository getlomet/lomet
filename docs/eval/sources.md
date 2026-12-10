# Gate 1 data sources

Where the data for the Gate 1 retrieval eval came from. The data itself is
never committed, copied or redistributed (eval/README.md, "Data"). This page
records only where it was fetched, which version, its sha256 and its license.

## LongMemEval_S cleaned

| Field            | Value                                                                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Dataset          | `xiaowu0162/longmemeval-cleaned` on Hugging Face, split `longmemeval_s_cleaned`                                                              |
| File             | `longmemeval_s_cleaned.json`                                                                                                                 |
| URL              | <https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/98d7416c24c778c2fee6e6f3006e7a073259d48f/longmemeval_s_cleaned.json> |
| Dataset revision | `98d7416c24c778c2fee6e6f3006e7a073259d48f` (Hugging Face commit, last modified 2025-09-19T23:48:16Z)                                         |
| Bytes            | 277383467                                                                                                                                    |
| sha256           | `d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442` (matches the `x-linked-etag` Hugging Face served for the file)            |
| Questions        | 500, of which 30 are abstention (`_abs`) questions                                                                                           |
| Fetched          | 2026-11-27T17:39Z (2026-11-28 00:39, Asia/Bangkok), by a maintainer, to a local folder outside the repo                                      |
| License          | MIT                                                                                                                                          |
| Code repository  | <https://github.com/xiaowu0162/LongMemEval> (default branch head `9e0b455f4ef0e2ab8f2e582289761153549043fc` when checked)                    |

License evidence, both read on the date above:

- The Hugging Face dataset card at that revision declares `license: mit` in
  its metadata, and the dataset API lists the tag `license:mit`.
- The GitHub repository's `LICENSE` file is the MIT License,
  "Copyright (c) 2024 Di Wu".

## Repeated sessions in this file

At this revision the file repeats a haystack session within one question
(same session id, identical turns, a different date) in **13 of 500
questions**, once each: **13 duplicate sessions** in total. 12 of these
questions are scored and 1 is an abstention question; no repeated session is
an evidence session. The harness keeps each repeat once, at its first
position and date, for all three systems, and refuses a repeated id whose
turns differ (`duplicateSessions` in the frozen config, commit 1e3ce25).

Attribution is in [`THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md).
The sha256 above is the one pinned in `eval/locks/gate1.lock.json`.
