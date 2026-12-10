// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The esbuild options for dist/cli.js. scripts/build.mjs uses them, and
// end-to-end tests that must not write to dist/ build the same bundle into
// a temp directory of their own.

import { fileURLToPath } from "node:url";

/**
 * @param {string} outfile
 * @param {string} version
 * @returns {import("esbuild").BuildOptions}
 */
export function cliBuildOptions(outfile, version) {
  return {
    entryPoints: [fileURLToPath(new URL("../src/cli/main.ts", import.meta.url))],
    outfile,
    platform: "node",
    format: "esm",
    // Node 22.16 is the floor (engines): the first 22.x whose node:sqlite has FTS5.
    target: "node22",
    bundle: true,
    minify: false,
    sourcemap: false,
    // Keeps "/*!" comments where they are: the src/brand/ files start with
    // one, so the all-rights-reserved notice sits next to the Tenu code in
    // dist/cli.js (LICENSE-BRAND). test/e2e/brand.test.ts checks it.
    legalComments: "inline",
    // The bundled yaml package is CommonJS and requires Node built-ins such as
    // "process"; an ESM bundle has no `require`, so the banner provides one.
    banner: {
      js: [
        "#!/usr/bin/env node",
        'import { createRequire as lometCreateRequire } from "node:module";',
        "const require = lometCreateRequire(import.meta.url);",
      ].join("\n"),
    },
    define: { __LOMET_VERSION__: JSON.stringify(version) },
    logLevel: "warning",
    metafile: true,
  };
}
