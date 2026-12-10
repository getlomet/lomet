// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Points git at .githooks so the gitleaks pre-commit hook runs. Contributors
// run it once after cloning, as `npm run hooks`. It is not an npm lifecycle
// script, so installing the package never runs it. Skips quietly outside a
// git checkout.

import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";

if (existsSync(".git") && existsSync(".githooks/pre-commit")) {
  execFileSync("git", ["config", "--local", "core.hooksPath", ".githooks"], { stdio: "inherit" });
}
