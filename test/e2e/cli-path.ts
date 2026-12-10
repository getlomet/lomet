// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The bundle test/e2e/global-setup.ts built for this run, in its own temp
// directory (the ProvidedContext key is declared there). Tests never run
// dist/cli.js, which `npm run build` owns.

import { inject } from "vitest";

export function builtCliPath(): string {
  return inject("lometCliPath");
}
