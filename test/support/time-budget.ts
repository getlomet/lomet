// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Wall-clock budgets in the tests are set for Linux and macOS. On a Windows
// laptop the same work under the full parallel suite runs a few times slower
// (Defender scans, slower process start and file I/O), so the same budgets
// fail on a busy machine and pass on an idle one. A budget still catches
// quadratic or exponential work at 3x; it only stops catching load.
const WINDOWS_FACTOR = 3;

/**
 * The wall-time budget, or vitest timeout, for this platform: `baseMs` on
 * Linux and macOS, three times `baseMs` on Windows.
 */
export function timeBudgetMs(baseMs: number, platform: NodeJS.Platform = process.platform): number {
  return platform === "win32" ? baseMs * WINDOWS_FACTOR : baseMs;
}
