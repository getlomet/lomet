// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// What every system under evaluation returns for one question. The baselines
// and the Lomet adapter implement it.

import type { LmeQuestion } from "./longmemeval/load.js";

export interface Retrieval {
  /** Haystack session ids, best first, each at most once. */
  readonly sessionIds: readonly string[];
  /** Turn ids (see `turnId`), best first, each at most once. */
  readonly turnIds: readonly string[];
  /** Characters of the context this system would hand to a reader. */
  readonly contextChars: number;
}

export interface Retriever {
  readonly name: string;
  retrieve(question: LmeQuestion): Retrieval;
}
