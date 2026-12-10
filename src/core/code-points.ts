// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Length limits on text from AI clients count code points, as JSON Schema's
// maxLength does, so the MCP schema and the checks behind it agree. Linear,
// and it stops as soon as the limit is passed.

/** True when `text` has more than `limit` code points. */
export function codePointsOver(text: string, limit: number): boolean {
  if (text.length <= limit) return false;
  let index = 0;
  for (let count = 0; index < text.length; count++) {
    if (count >= limit) return true;
    index += (text.codePointAt(index) ?? 0) > 0xffff ? 2 : 1;
  }
  return false;
}
