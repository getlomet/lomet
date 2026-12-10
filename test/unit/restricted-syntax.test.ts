// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// no-restricted-imports sees only import declarations, so eslint.config.js
// bans the same modules when they are loaded with a literal import().

import { describe, expect, it } from "vitest";
import { restrictedSyntaxMessages } from "./restricted-syntax.js";

const BANNED = "This module is banned (docs/architecture.md section 13).";
const DISK =
  "Only src/fs/safe-fs.ts, src/fs/data-fs.ts, src/fs/host-config.ts and src/cli/main.ts may touch the disk.";
const PROCESS = "Only src/cli/main.ts may use process. Pass an Environment object.";

describe("import() bans", () => {
  it.each([
    ["src/core/run.ts", 'import("node:child_process")'],
    ["src/store/db.ts", 'import("http")'],
    ["src/cli/main.ts", 'import("node:vm")'],
    ["eval/run.ts", 'import("node:net")'],
  ])("bans a banned module in %s: %s", async (filePath, call) => {
    expect(await restrictedSyntaxMessages(filePath, `void ${call};`)).toEqual([BANNED]);
  });

  it("bans import() of node:module, whose createRequire gets past every ban", async () => {
    expect(
      await restrictedSyntaxMessages("src/cli/main.ts", 'void import("node:module");'),
    ).toEqual([BANNED]);
  });

  it("bans process.getBuiltinModule, even in main.ts", async () => {
    expect(
      await restrictedSyntaxMessages(
        "src/cli/main.ts",
        'process.getBuiltinModule("node:child_process");',
      ),
    ).toEqual(["getBuiltinModule is banned in src; use an import."]);
  });

  it("bans import() of node:fs outside the disk modules", async () => {
    const code = 'void import("node:fs");\nvoid import("fs/promises");';
    expect(await restrictedSyntaxMessages("src/core/run.ts", code)).toEqual([DISK, DISK]);
  });

  it("allows import() of node:fs in the disk modules", async () => {
    expect(await restrictedSyntaxMessages("src/fs/data-fs.ts", 'void import("node:fs");')).toEqual(
      [],
    );
  });

  it("bans import() of node:process outside main.ts", async () => {
    expect(
      await restrictedSyntaxMessages("src/store/db.ts", 'void import("node:process");'),
    ).toEqual([PROCESS]);
  });

  it("leaves import() of other built-ins alone", async () => {
    expect(await restrictedSyntaxMessages("src/core/run.ts", 'void import("node:path");')).toEqual(
      [],
    );
  });
});
