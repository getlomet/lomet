// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Secret redaction before recent_prompts keeps a prompt
// (docs/memory-design.md section 5).

import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import { REDACTED_MARKER, redactSecrets } from "../../../src/memory/redact.js";

const TIME_LIMIT_MS = timeBudgetMs(250);

/** The best of three runs, so a busy machine does not fail the test. */
function fastestRunMs(text: string): number {
  let best = Number.POSITIVE_INFINITY;
  for (let run = 0; run < 3; run++) {
    const started = performance.now();
    redactSecrets(text);
    best = Math.min(best, performance.now() - started);
  }
  return best;
}

// Fake keys are built from pieces at run time so the pre-commit secret
// scanner does not flag the fixtures.
const OPENAI_SAMPLE = ["sk-proj-", "Abc123def456", "GHI789jkl012MNO"].join("");
const ANTHROPIC_SAMPLE = ["sk-ant-api03-", "Zx9".repeat(4), "_", "Yw8".repeat(4)].join("");
const GITHUB_BODY = ["A1b2C3d4E5f6G7h8I9j0", "K1l2M3n4O5p6Q7r8"].join("");
const GITHUB_CLASSIC = ["ghp_", GITHUB_BODY].join("");
const GITHUB_FINE = ["github_pat_", "11ABCDEFG0123456789_", "abcdefghijklmnopqrstu"].join("");
const AWS_BODY = ["IOSFODNN", "7EXAMPLE"].join("");
const AWS_ID_SAMPLE = ["AKIA", AWS_BODY].join("");
const AWS_STS_SAMPLE = ["ASIA", AWS_BODY].join("");

describe("redactSecrets", () => {
  it("redacts OpenAI and Anthropic keys", () => {
    expect(redactSecrets(`use ${OPENAI_SAMPLE} and ${ANTHROPIC_SAMPLE} now`)).toBe(
      `use ${REDACTED_MARKER} and ${REDACTED_MARKER} now`,
    );
  });

  it("redacts GitHub classic and fine-grained tokens", () => {
    expect(redactSecrets(`token=${GITHUB_CLASSIC}\n${GITHUB_FINE}.`)).toBe(
      `token=${REDACTED_MARKER}\n${REDACTED_MARKER}.`,
    );
  });

  it.each(["ghp_", "gho_", "ghu_", "ghs_", "ghr_"])("redacts a GitHub %s token", (prefix) => {
    const token = [prefix, GITHUB_BODY].join("");
    expect(redactSecrets(`export GH_TOKEN=${token}\n`)).toBe(
      `export GH_TOKEN=${REDACTED_MARKER}\n`,
    );
  });

  it("redacts a GitHub token of exactly 20 characters after the prefix", () => {
    expect(redactSecrets(["gho_", "a".repeat(20)].join(""))).toBe(REDACTED_MARKER);
  });

  it("redacts a fine-grained token of exactly 22 characters after the prefix", () => {
    expect(redactSecrets(["github_pat_", "A_".repeat(11)].join(""))).toBe(REDACTED_MARKER);
  });

  it("redacts an AWS access key id", () => {
    expect(redactSecrets(`AWS_ACCESS_KEY_ID="${AWS_ID_SAMPLE}"`)).toBe(
      `AWS_ACCESS_KEY_ID="${REDACTED_MARKER}"`,
    );
  });

  it("redacts a temporary AWS access key id", () => {
    expect(redactSecrets(`aws_access_key_id = ${AWS_STS_SAMPLE}\r\n`)).toBe(
      `aws_access_key_id = ${REDACTED_MARKER}\r\n`,
    );
  });

  it.each([
    ["ASIAN", "Try the ASIAN noodle place."],
    ["Asia", "We ship to Asia and Europe."],
    ["ASIATIC food", "ASIATIC food is on the menu."],
    ["a lowercase run", ["asia", "iosfodnn7example"].join("")],
    ["a lowercase AKIA run", ["akia", "iosfodnn7example"].join("")],
    ["ASIA with spaces in the run", "ASIA PACIFIC REGION OFFICE 2026"],
  ])("leaves %s alone", (_name, text) => {
    expect(redactSecrets(text)).toBe(text);
  });

  it.each([
    ["ghp_", ["ghp_", "a".repeat(19)].join("")],
    ["gho_", ["gho_", "a".repeat(19)].join("")],
    ["ghu_", ["ghu_", "a".repeat(19)].join("")],
    ["ghs_", ["ghs_", "a".repeat(19)].join("")],
    ["ghr_", ["ghr_", "a".repeat(19)].join("")],
    ["github_pat_", ["github_pat_", "A".repeat(21)].join("")],
    ["AKIA", ["AKIA", "A".repeat(15)].join("")],
    ["ASIA", ["ASIA", "A".repeat(15)].join("")],
  ])("leaves a %s token that is one character too short alone", (_prefix, text) => {
    expect(redactSecrets(`token ${text} end`)).toBe(`token ${text} end`);
  });

  it.each([
    ["ghp_", ["xghp_", GITHUB_BODY].join("")],
    ["gho_", ["xgho_", GITHUB_BODY].join("")],
    ["ghs_", ["9ghs_", GITHUB_BODY].join("")],
    ["ghr_", ["_ghr_", GITHUB_BODY].join("")],
    ["github_pat_", ["xgithub_pat_", "A".repeat(30)].join("")],
    ["AKIA", ["x", AWS_ID_SAMPLE].join("")],
    ["ASIA", ["EURASIA", AWS_BODY].join("")],
  ])("leaves a %s token glued after a letter, digit or underscore alone", (_prefix, text) => {
    expect(redactSecrets(text)).toBe(text);
  });

  it("does not take a gh token for another gh prefix", () => {
    const text = ["ghx_", GITHUB_BODY].join("");
    expect(redactSecrets(text)).toBe(text);
  });

  it("redacts a PEM block from BEGIN to the end of its END line", () => {
    const pem = [
      "-----BEGIN RSA PRIVATE " + "KEY-----",
      "MIIEowIBAAKCAQEA7",
      "-----END RSA PRIVATE " + "KEY-----",
    ].join("\r\n");
    expect(redactSecrets(`key:\r\n${pem}\r\nthanks`)).toBe(`key:\r\n${REDACTED_MARKER}\r\nthanks`);
  });

  it("redacts an unterminated PEM block to the end of the text", () => {
    expect(redactSecrets("here -----BEGIN PRIVATE " + "KEY-----\nMIIEvQIBADANBg\nmore")).toBe(
      `here ${REDACTED_MARKER}`,
    );
  });

  it("redacts an END line without closing dashes to the end of that line", () => {
    expect(redactSecrets("-----BEGIN KEY-----\nabc\n-----END KEY\nafter")).toBe(
      `${REDACTED_MARKER}\nafter`,
    );
  });

  it("keeps the CRLF after an END line without closing dashes", () => {
    expect(redactSecrets("-----BEGIN KEY-----\r\nabc\r\n-----END KEY\r\nafter")).toBe(
      `${REDACTED_MARKER}\r\nafter`,
    );
  });

  it("redacts to the end of the text when the END line is cut off", () => {
    expect(redactSecrets("key -----BEGIN KEY-----\nabc\n-----END KE")).toBe(
      `key ${REDACTED_MARKER}`,
    );
  });

  it("leaves ordinary words that contain the prefixes alone", () => {
    const text = "run the task-runner-for-all-the-builds, a disk-space check, sk-learn, AKIA1";
    expect(redactSecrets(text)).toBe(text);
  });

  it("leaves a prompt without secrets unchanged", () => {
    expect(redactSecrets("We use pnpm, not npm.")).toBe("We use pnpm, not npm.");
  });

  it.each([
    ["repeated sk- prefixes", "sk-".repeat(33_334)],
    ["short sk- tokens", "sk-abcdefghijklmnopqrs ".repeat(4_348)],
    ["repeated AKIA", "AKIA".repeat(25_000)],
    ["repeated ASIA", "ASIA".repeat(25_000)],
    ["ASIA followed by short runs", "ASIAABCDEFGHIJKLMNO ".repeat(5_000)],
    ["repeated ghp_ prefixes", "ghp_".repeat(25_000)],
    ["repeated gho_ prefixes", "gho_".repeat(25_000)],
    ["mixed gh prefixes", "ghp_gho_ghu_ghs_ghr_".repeat(5_000)],
    ["short gh tokens", "ghs_abcdefghijklmnopqrs ".repeat(4_167)],
    ["repeated github_pat_ prefixes", "github_pat_".repeat(9_091)],
    ["BEGIN without END", "-----BEGIN".repeat(10_000)],
    ["blocks without line breaks", "-----BEGIN x-----END x-----".repeat(3_704)],
    ["END lines without closing dashes", "-----BEGIN-----END----".repeat(4_546)],
    ["dashes", "-".repeat(100_000)],
  ])("finishes on 100000 characters of %s in under 250 ms", (_name, text) => {
    expect(text.length).toBeGreaterThanOrEqual(100_000);
    expect(fastestRunMs(text)).toBeLessThan(TIME_LIMIT_MS);
  });
});
