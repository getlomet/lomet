// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { configSha256 } from "../../../eval/lock.js";
import { gate1Setup, gate1SetupWith } from "../../../eval/gate1.js";
import { lometFrozenConfig } from "../../../eval/lomet/adapter.js";
import { createSearchTokenizer, nodeSearchSegmenter } from "../../../eval/tokenize.js";
import { searchWords } from "../../../src/search/segment.js";
import { icuSegmenter, noThaiSegmenter } from "../search/test-segmenter.js";

describe("search tokenizer", () => {
  it("splits text exactly as Lomet's words index does", () => {
    const text = "ฉันใช้pnpmมากกว่าnpm, Ｖim and VIM 22";
    expect(createSearchTokenizer(icuSegmenter).tokenize(text)).toEqual(
      searchWords(text, icuSegmenter).map((word) => word.text),
    );
  });

  it("names the Thai support and the ICU version in its id", () => {
    expect(createSearchTokenizer(icuSegmenter).id).toBe(
      "lomet-search-words-v2+th:icu+icu:test-icu",
    );
    expect(createSearchTokenizer(noThaiSegmenter).id).toBe(
      "lomet-search-words-v2+th:unavailable+icu:small-icu",
    );
  });

  it("says when Node reports no ICU version", () => {
    expect(createSearchTokenizer(nodeSearchSegmenter(null)).id).toBe(
      "lomet-search-words-v2+th:icu+icu:none",
    );
  });
});

describe("gate1Setup", () => {
  it("builds the config from the same segmenter as the tokenizer and Lomet", () => {
    const setup = gate1SetupWith(icuSegmenter);
    expect(setup.config.tokenizer).toBe(setup.tokenizer.id);
    expect(setup.config.lomet).toEqual(lometFrozenConfig(icuSegmenter));
  });

  it("gives the same config hash for the same ICU version", () => {
    expect(configSha256(gate1Setup("77.1").config)).toBe(configSha256(gate1Setup("77.1").config));
  });

  it("changes the config hash when the ICU version changes", () => {
    expect(configSha256(gate1Setup("77.1").config)).not.toBe(
      configSha256(gate1Setup("78.1").config),
    );
  });

  it("changes the config hash when Thai segmentation is unavailable", () => {
    expect(configSha256(gate1SetupWith(icuSegmenter).config)).not.toBe(
      configSha256(gate1SetupWith(noThaiSegmenter).config),
    );
  });

  it("freezes the report's bootstrap: 10000 resamples, a fixed seed, 95%", () => {
    expect(gate1SetupWith(icuSegmenter).config.report.bootstrap).toMatchObject({
      resamples: 10_000,
      seed: 20_261_126,
      confidence: 0.95,
    });
  });
});
