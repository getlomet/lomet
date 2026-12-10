// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Builds the CLI once before any test, so end-to-end tests run the real
// bundle (docs/architecture.md section 14). It goes into a fresh temp directory, not
// dist/, so two vitest processes in one checkout never write the same file;
// tests get its path through builtCliPath() in test/e2e/cli-path.ts. The
// directory is removed after the run.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestProject } from "vitest/node";
import { markEsModuleFolder } from "./module-folder.js";

declare module "vitest" {
  export interface ProvidedContext {
    /** Absolute path of the cli.js built for this test run. */
    lometCliPath: string;
  }
}

export default function setup(project: TestProject): () => void {
  const outdir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-e2e-cli-")));
  const removeOutdir = (): void => {
    fs.rmSync(outdir, { recursive: true, force: true });
  };
  const build = spawnSync(process.execPath, ["scripts/build.mjs", "--outdir", outdir], {
    encoding: "utf8",
  });
  if (build.status !== 0) {
    removeOutdir();
    throw new Error(`build failed:\n${build.stdout}${build.stderr}`);
  }
  markEsModuleFolder(outdir);
  project.provide("lometCliPath", path.join(outdir, "cli.js"));
  return removeOutdir;
}
