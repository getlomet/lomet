// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Segmenters for tests: this Node's real ICU, and a stand-in for a Node built
// with small-icu, which has no Thai word data.

import {
  createSearchSegmenter,
  type IntlSegmenterLike,
  type SearchSegmenter,
} from "../../../src/search/segment.js";

/** The ICU version tests record; a fixed value keeps meta deterministic. */
export const TEST_ICU_VERSION = "test-icu";

/** This Node's Intl.Segmenter, with Thai word data (CI and dev use full-icu builds). */
export const icuSegmenter: SearchSegmenter = createSearchSegmenter({
  segmenter: Intl.Segmenter,
  icuVersion: TEST_ICU_VERSION,
});

/** An Intl.Segmenter that, like small-icu, supports no Thai locale. */
export class NoThaiSegmenter {
  static supportedLocalesOf(): readonly string[] {
    return [];
  }

  segment(input: string): Iterable<{ readonly segment: string; readonly isWordLike: boolean }> {
    return [{ segment: input, isWordLike: true }];
  }
}

const noThaiSource: IntlSegmenterLike = NoThaiSegmenter;

/** A segmenter on a Node without Thai segmentation. */
export const noThaiSegmenter: SearchSegmenter = createSearchSegmenter({
  segmenter: noThaiSource,
  icuVersion: "small-icu",
});
