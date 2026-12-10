// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Set-level rules for the Thai set: at least 100
// items, both splits non-empty, unique item ids, not an example, and, once a
// lock exists, a test split whose hash matches it. Every problem is listed,
// so the authors can fix the set in one pass.

import { checkTestSplit, MIN_ITEMS, type ThaiLock } from "./lock.js";
import { SPLITS, type Split, type ThaiSet } from "./schema.js";

export type ValidationIssue =
  | { readonly kind: "example-set" }
  | { readonly kind: "too-few-items"; readonly count: number; readonly min: number }
  | { readonly kind: "empty-split"; readonly split: Split }
  | { readonly kind: "duplicate-id"; readonly id: string }
  | { readonly kind: "test-split-mismatch"; readonly expected: string; readonly actual: string };

function duplicateIds(set: ThaiSet): readonly string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const item of set.items) {
    if (seen.has(item.id)) duplicates.add(item.id);
    seen.add(item.id);
  }
  return [...duplicates];
}

/**
 * Lists every rule the set breaks; empty means it may be locked (no lock
 * given) or run (lock given).
 */
export function validateThaiSet(set: ThaiSet, lock: ThaiLock | null): readonly ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (set.example) issues.push({ kind: "example-set" });
  if (set.items.length < MIN_ITEMS) {
    issues.push({ kind: "too-few-items", count: set.items.length, min: MIN_ITEMS });
  }
  for (const split of SPLITS) {
    const empty = !set.items.some((item) => item.split === split);
    if (empty) issues.push({ kind: "empty-split", split });
  }
  for (const id of duplicateIds(set)) issues.push({ kind: "duplicate-id", id });
  if (lock !== null) {
    const check = checkTestSplit(lock, set.items);
    if (!check.ok) {
      issues.push({
        kind: "test-split-mismatch",
        expected: check.error.expected,
        actual: check.error.actual,
      });
    }
  }
  return issues;
}
