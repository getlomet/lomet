// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Hand-written matcher for the simple globs `lomet.yaml` `ignore` accepts
// (docs/architecture.md section 9): `*` matches within one path segment, a `**` segment
// matches zero or more whole segments. No regex is built from the pattern
// (docs/architecture.md section 13). Both levels use the iterative "remember the last
// star and retry from there" walk, which needs no recursion and is bounded by
// pattern length times input length.

export type GlobProblem = "empty" | "absolute" | "dot-dot" | "empty-segment" | "unsupported-syntax";

const UNSUPPORTED_CHARACTERS = ["?", "[", "]", "{", "}", "\\", "!"];

/** Checks a config glob; `undefined` means it is usable. */
export function globProblem(pattern: string): GlobProblem | undefined {
  if (pattern === "") return "empty";
  if (pattern.startsWith("/") || /^[A-Za-z]:/.test(pattern)) return "absolute";
  if (UNSUPPORTED_CHARACTERS.some((character) => pattern.includes(character))) {
    return "unsupported-syntax";
  }
  const segments = trimTrailingSlash(pattern).split("/");
  for (const segment of segments) {
    if (segment === "") return "empty-segment";
    if (segment === "..") return "dot-dot";
    if (segment.includes("**") && segment !== "**") return "unsupported-syntax";
  }
  return undefined;
}

function trimTrailingSlash(text: string): string {
  return text.endsWith("/") ? text.slice(0, -1) : text;
}

function splitSegments(repoPath: string): string[] {
  return trimTrailingSlash(repoPath)
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".");
}

/**
 * Split a path or glob into segments, the same way `matchGlob` does.
 * Used by the compiled gitignore matcher so patterns are split once.
 */
export function globSegments(repoPath: string): string[] {
  return splitSegments(repoPath);
}

/** True when the whole path matches the pattern. */
export function matchGlob(pattern: string, repoPath: string): boolean {
  return matchGlobSegments(splitSegments(pattern), splitSegments(repoPath));
}

/**
 * `matchGlob` on pre-split segments. `length` limits the path to a prefix
 * so a gitignore rule can be tried against each ancestor without allocating.
 */
export function matchGlobSegments(
  pattern: readonly string[],
  segments: readonly string[],
  length = segments.length,
): boolean {
  return matchSegments(pattern, segments, length);
}

/**
 * True when the pattern matches the path or one of its parent directories, so
 * ignoring `docs/old` also ignores `docs/old/AGENTS.md`.
 */
export function matchGlobOrParent(pattern: string, repoPath: string): boolean {
  const patternSegments = splitSegments(pattern);
  const pathSegments = splitSegments(repoPath);
  for (let length = 1; length <= pathSegments.length; length++) {
    if (matchSegments(patternSegments, pathSegments.slice(0, length))) return true;
  }
  return false;
}

function matchSegments(
  pattern: readonly string[],
  segments: readonly string[],
  length = segments.length,
): boolean {
  let patternIndex = 0;
  let segmentIndex = 0;
  let starPattern = -1;
  let starSegment = 0;
  const end = length < segments.length ? length : segments.length;
  while (segmentIndex < end) {
    const patternSegment = pattern[patternIndex];
    if (patternSegment === "**") {
      starPattern = patternIndex;
      starSegment = segmentIndex;
      patternIndex++;
    } else if (
      patternSegment !== undefined &&
      matchSegment(patternSegment, segments[segmentIndex] ?? "")
    ) {
      patternIndex++;
      segmentIndex++;
    } else if (starPattern !== -1) {
      // Let the last `**` swallow one more segment and retry after it.
      patternIndex = starPattern + 1;
      starSegment++;
      segmentIndex = starSegment;
    } else {
      return false;
    }
  }
  while (pattern[patternIndex] === "**") patternIndex++;
  return patternIndex === pattern.length;
}

/** `*` matches any run of characters inside one segment. */
export function matchSegment(pattern: string, segment: string): boolean {
  let patternIndex = 0;
  let textIndex = 0;
  let starPattern = -1;
  let starText = 0;
  while (textIndex < segment.length) {
    const patternChar = pattern[patternIndex];
    if (patternChar === "*") {
      starPattern = patternIndex;
      starText = textIndex;
      patternIndex++;
    } else if (patternChar !== undefined && patternChar === segment[textIndex]) {
      patternIndex++;
      textIndex++;
    } else if (starPattern !== -1) {
      patternIndex = starPattern + 1;
      starText++;
      textIndex = starText;
    } else {
      return false;
    }
  }
  while (pattern[patternIndex] === "*") patternIndex++;
  return patternIndex === pattern.length;
}
