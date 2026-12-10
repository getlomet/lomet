// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Expected failures are values (CLAUDE.md). Modules with many outcome kinds
// keep their own unions; this pair is for the plain "worked, or failed with
// this reason" case.

export type Result<T, E> =
  { readonly kind: "ok"; readonly value: T } | { readonly kind: "error"; readonly error: E };

export function ok<T>(value: T): { readonly kind: "ok"; readonly value: T } {
  return { kind: "ok", value };
}

export function err<E>(error: E): { readonly kind: "error"; readonly error: E } {
  return { kind: "error", error };
}
