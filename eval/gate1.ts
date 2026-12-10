// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// What eval:lock and eval:run build on this Node before they start: Lomet's
// search segmenter (its ICU version included), the tokenizer the baselines
// share with it, and the frozen config. Both entry points use this one
// function, so a lock and a run on the same Node always agree.

import type { SearchSegmenter } from "../src/search/segment.js";
import { gate1Config, type FrozenConfig } from "./config.js";
import { lometFrozenConfig } from "./lomet/adapter.js";
import { createSearchTokenizer, nodeSearchSegmenter, type Tokenizer } from "./tokenize.js";

export interface Gate1Setup {
  readonly segmenter: SearchSegmenter;
  readonly tokenizer: Tokenizer;
  readonly config: FrozenConfig;
}

/** The Gate 1 setup for a Node that reports this ICU version (`process.versions.icu`). */
export function gate1Setup(icuVersion: string | null): Gate1Setup {
  return gate1SetupWith(nodeSearchSegmenter(icuVersion));
}

export function gate1SetupWith(segmenter: SearchSegmenter): Gate1Setup {
  const tokenizer = createSearchTokenizer(segmenter);
  return { segmenter, tokenizer, config: gate1Config(tokenizer, lometFrozenConfig(segmenter)) };
}
