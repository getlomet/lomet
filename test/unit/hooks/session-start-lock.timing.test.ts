// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The SessionStart hook on a locked database, timed. It bounds wall time
// while SQLite's busy handler sleeps, so it runs apart from the parallel
// suite, one file at a time (`npm run test:timing`, vitest.config.ts).

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HOOK_BUSY_TIMEOUT_MS } from "../../../src/cli/hook.js";
import { HOOK_TIMEOUT_SECONDS } from "../../../src/install/claude-code.js";
import { createHookHome, sessionStartJson, stdoutJson, type HookHome } from "./hook-home.js";

let home: HookHome;

beforeEach(() => {
  home = createHookHome();
});

afterEach(() => {
  home.remove();
});

describe("lomet hook session-start", () => {
  it("gives up on a locked database well inside the timeout lomet install writes", () => {
    home.card("Keep commits small.", "approved-pinned-rule");
    const started = performance.now();
    const output = home.whileLocked(() => home.run("session-start", sessionStartJson("compact")));
    const elapsedMs = performance.now() - started;
    expect(stdoutJson(output)?.systemMessage).toContain("(db-rules)");
    // The rules transaction and the error run each wait the full hook busy
    // timeout once (the lock holder is on this thread, so it never lets go):
    // about 4 s, not the 10 s the store-wide 5 s timeout would take. A wall
    // time bound, like the linear-time tests; no output depends on it.
    expect(elapsedMs).toBeGreaterThanOrEqual(2 * HOOK_BUSY_TIMEOUT_MS - 100);
    // Three fifths of the timeout (9 s) still tells 4 s from the 10 s a
    // store-wide 5 s busy timeout would take. Half (7.5 s) failed on the
    // GitHub macos-26-arm64 runner, which took 7.8 to 8.3 s for the same
    // two waits that take about 4 s on Ubuntu.
    expect(elapsedMs).toBeLessThan((HOOK_TIMEOUT_SECONDS * 1000 * 3) / 5);
  });
});
