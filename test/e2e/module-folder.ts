// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Node reads a .js file as an ES module or as CommonJS from the nearest
// package.json. The bundles the tests build sit in temp folders, which on
// Windows are under the user's home, so a package.json there with no "type"
// would decide: Node 22.19 then warns MODULE_TYPELESS_PACKAGE_JSON on
// stderr, and every test that expects an empty stderr fails. The npm package
// and the .mcpb carry "type": "module" next to the bundle; the tests do the
// same.

import * as fs from "node:fs";
import * as path from "node:path";

/** Writes a package.json with "type": "module" into `folder`. */
export function markEsModuleFolder(folder: string): void {
  fs.writeFileSync(path.join(folder, "package.json"), '{ "type": "module" }\n');
}
