// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The main guard of the repo's scripts: whether a module is the script Node
// was started with, so importing it in a test does not run its main().

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Node resolves links for `import.meta.url` but not for `process.argv[1]`,
 * so both sides are compared as real paths. A plain compare is false under
 * a linked folder (`/tmp` on macOS, say): main() would never run and the
 * script would exit 0 having done nothing.
 *
 * @param {string} moduleUrl the caller's `import.meta.url`
 * @param {string | undefined} scriptPath the path Node was started with
 * @returns {boolean}
 */
export function isMain(moduleUrl, scriptPath = process.argv[1]) {
  if (scriptPath === undefined) return false;
  let scriptRealPath;
  try {
    scriptRealPath = realpathSync(scriptPath);
  } catch {
    // Node was started with a path that is gone or not a file path (an
    // inline script, say): it cannot be this module.
    return false;
  }
  return scriptRealPath === realpathSync(fileURLToPath(moduleUrl));
}
