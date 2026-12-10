// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Expected failures in the eval harness are values, as in src (CLAUDE.md).

export type Result<T, E> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): { readonly ok: true; readonly value: T } {
  return { ok: true, value };
}

export function err<E>(error: E): { readonly ok: false; readonly error: E } {
  return { ok: false, error };
}
