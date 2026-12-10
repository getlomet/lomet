// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Redacts obvious secrets from a prompt before recent_prompts keeps it
// (docs/memory-design.md section 5). People paste
// keys into prompts, and the table holds every project's prompts for 24
// hours. A redacted prompt can no longer verify a quote that holds the
// secret; that is the only cost.
//
// Linear time (section 5 ReDoS rule): PEM blocks are found by a hand scanner
// over indexOf, and each token regex is a fixed-width prefix (a literal, a
// one-character class or a choice of two four-letter literals), a
// fixed-width lookbehind and one character-class run, with nothing after it
// to backtrack into.

/** What a secret is replaced with. */
export const REDACTED_MARKER = "[redacted]";

const PEM_BEGIN = "-----BEGIN";
const PEM_END = "-----END";
const PEM_DASHES = "-----";

// A token must start at a word boundary, so "task-" or "disk-" never match,
// and be long enough that ordinary words do not.
const TOKEN_PATTERNS: readonly RegExp[] = [
  // OpenAI and Anthropic keys: sk-..., sk-proj-..., sk-ant-api03-...
  /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}/g,
  // GitHub tokens: personal (ghp_), OAuth (gho_), user-to-server (ghu_),
  // server-to-server (ghs_) and refresh (ghr_).
  /(?<![A-Za-z0-9_])gh[pousr]_[A-Za-z0-9]{20,}/g,
  // GitHub fine-grained personal access tokens.
  /(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{22,}/g,
  // AWS access key ids: long-term (AKIA) and temporary STS (ASIA). Case
  // sensitive, so "Asia" never matches, and 16 more uppercase letters or
  // digits are needed, so "ASIAN" or "ASIATIC food" do not either.
  /(?<![A-Za-z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}/g,
];

/** The text with PEM blocks and known token shapes replaced by the marker. */
export function redactSecrets(text: string): string {
  let redacted = redactPemBlocks(text);
  for (const pattern of TOKEN_PATTERNS) redacted = redacted.replace(pattern, REDACTED_MARKER);
  return redacted;
}

// File paths, for lessons proposed for Me (memory-design section 10): a path
// names a job's files, so it must not leave the project. Each pattern is a
// fixed-width lookbehind, a fixed prefix and one bounded character, so it
// runs in linear time, except the relative ones below. A path needs two
// parts, so "and/or", "1/2" or "24/7" are not paths; a URL is not one either
// (its slashes follow a colon or a letter).
const PATH_PATTERNS: readonly RegExp[] = [
  // /Users/somchai or ./src/x or ../x/y: a slash at a word start, a part, a slash.
  /(?<![\p{L}\p{N}_./:~-])(?:\.{1,2})?\/[^\s/]+\//u,
  // ~/Work, the home folder.
  /(?<![\p{L}\p{N}_./-])~\/[^\s/]/u,
  // C:\Users or C:/Users, a Windows drive. A URL scheme is longer than one
  // letter, so the lookbehind keeps http:// out.
  /(?<![\p{L}\p{N}_])[A-Za-z]:[\\/][^\s\\/]/u,
  // \\server\share, a Windows network path.
  /(?<![\p{L}\p{N}_\\])\\\\[^\s\\]+\\/u,
  // Relative paths. They start where a run of name characters starts, and
  // no part holds a slash, so each part is read once. src/app/page.tsx: two
  // slashes, then a letter (so a date like 12/05/2026 or 24/7/365 is not one).
  /(?<![\p{L}\p{N}_./:~-])[\p{L}\p{N}_.-]+\/[\p{L}\p{N}_.-]+\/\p{L}/u,
  // Work/final.mov: one slash and a file name with an extension that starts
  // with a letter (so "1/2.5 cups" is not one).
  /(?<![\p{L}\p{N}_./:~-])[\p{L}\p{N}_.-]+\/[\p{L}\p{N}_-]+\.\p{L}/u,
];

/** What `findSensitive` found; the text itself is never echoed. */
export type SensitiveKind = "secret" | "path";

/**
 * Whether the text holds a secret (a key or token `redactSecrets` would
 * replace) or a file path. Secrets are looked for first.
 */
export function findSensitive(text: string): SensitiveKind | undefined {
  if (redactSecrets(text) !== text) return "secret";
  if (PATH_PATTERNS.some((pattern) => pattern.test(text))) return "path";
  return undefined;
}

/**
 * Each block runs from `-----BEGIN` to the `-----` that closes the next
 * `-----END` line, or to the end of that line when the closing dashes are
 * missing, or to the end of the text when there is no `-----END`. Every
 * search starts after the last one, so the scan is linear.
 */
function redactPemBlocks(text: string): string {
  const parts: string[] = [];
  let position = 0;
  for (;;) {
    const begin = text.indexOf(PEM_BEGIN, position);
    if (begin === -1) break;
    parts.push(text.slice(position, begin), REDACTED_MARKER);
    position = pemBlockEnd(text, begin + PEM_BEGIN.length);
  }
  parts.push(text.slice(position));
  return parts.join("");
}

function pemBlockEnd(text: string, from: number): number {
  const end = text.indexOf(PEM_END, from);
  if (end === -1) return text.length;
  // Stops at the first line break (CR or LF, so a CRLF stays whole) or
  // closing dashes, so this scan never reads past where the next search
  // starts.
  for (let index = end + PEM_END.length; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === LINE_FEED || code === CARRIAGE_RETURN) return index;
    if (text.startsWith(PEM_DASHES, index)) return index + PEM_DASHES.length;
  }
  return text.length;
}

const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
