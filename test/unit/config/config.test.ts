// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  loadConfig,
  MAX_CONFIG_BYTES,
  parseConfigText,
  renderDefaultConfig,
} from "../../../src/config/load.js";
import { DEFAULT_CONFIG, type ConfigError } from "../../../src/config/schema.js";
import type { RepoFs } from "../../../src/fs/safe-fs.js";
import { DEFAULT_CONFIG_TEMPLATE } from "../../../src/messages.js";
import { makeBase, makeRepo, openRepo, removeBase, trySymlink } from "../fixture-repo.js";

function errors(text: string): ConfigError[] {
  const parsed = parseConfigText(text);
  return parsed.kind === "error" ? [...parsed.errors] : [];
}

function config(text: string) {
  const parsed = parseConfigText(text);
  if (parsed.kind !== "ok") throw new Error(JSON.stringify(parsed.errors));
  return parsed.config;
}

describe("parseConfigText", () => {
  it("fills defaults when only the version is given", () => {
    expect(config("version: 1\n")).toEqual(DEFAULT_CONFIG);
  });

  it("reads every key", () => {
    const parsed = config(
      [
        "version: 1",
        "include: [docs/AI.md, ./notes/rules.md]",
        "ignore: ['legacy/**', docs/old]",
        "expiry: { warn_days: 0, verified_ttl_days: 30 }",
        "checks: { path: false, conflict: false }",
      ].join("\n"),
    );
    expect(parsed.include).toEqual(["docs/AI.md", "notes/rules.md"]);
    expect(parsed.ignore).toEqual(["legacy/**", "docs/old"]);
    expect(parsed.expiry).toEqual({ warnDays: 0, verifiedTtlDays: 30 });
    expect(parsed.checks.path).toBe(false);
    expect(parsed.checks.conflict).toBe(false);
    expect(parsed.checks.script).toBe(true);
  });

  it("requires the version", () => {
    expect(errors("include: []\n")).toEqual([{ key: "version", problem: { code: "required" } }]);
  });

  it("treats an empty file as missing the version", () => {
    expect(errors("# only a comment\n")).toEqual([
      { key: "version", problem: { code: "required" } },
    ]);
  });

  it("rejects an unsupported version", () => {
    expect(errors("version: 2\n")).toEqual([
      { key: "version", problem: { code: "unsupported-version", supported: 1 } },
    ]);
  });

  it("rejects a version that is not a number", () => {
    expect(errors("version: '1'\n")).toEqual([
      { key: "version", problem: { code: "wrong-type", expected: "whole-number" } },
    ]);
  });

  it("rejects a document that is not a mapping", () => {
    expect(errors("- a\n- b\n")).toEqual([
      { key: "", problem: { code: "wrong-type", expected: "mapping" } },
    ]);
  });

  it("rejects unknown keys at every level", () => {
    expect(
      errors("version: 1\nincludes: []\nexpiry: { days: 3 }\nchecks: { lint: true }\n"),
    ).toEqual([
      { key: "includes", problem: { code: "unknown-key" } },
      { key: "expiry.days", problem: { code: "unknown-key" } },
      { key: "checks.lint", problem: { code: "unknown-key" } },
    ]);
  });

  it("names the key when warn_days is out of range", () => {
    expect(errors("version: 1\nexpiry: { warn_days: 400 }\n")).toEqual([
      { key: "expiry.warn_days", problem: { code: "out-of-range", min: 0, max: 365 } },
    ]);
  });

  it("rejects negative and fractional numbers", () => {
    expect(errors("version: 1\nexpiry: { warn_days: -1, verified_ttl_days: 1.5 }\n")).toEqual([
      { key: "expiry.warn_days", problem: { code: "out-of-range", min: 0, max: 365 } },
      { key: "expiry.verified_ttl_days", problem: { code: "out-of-range", min: 1, max: 3650 } },
    ]);
  });

  it("rejects wrong types", () => {
    expect(
      errors("version: 1\ninclude: docs/a.md\nignore: [3]\nexpiry: []\nchecks: { path: 'no' }\n"),
    ).toEqual([
      { key: "include", problem: { code: "wrong-type", expected: "list" } },
      { key: "ignore[0]", problem: { code: "wrong-type", expected: "string" } },
      { key: "expiry", problem: { code: "wrong-type", expected: "mapping" } },
      { key: "checks.path", problem: { code: "wrong-type", expected: "boolean" } },
    ]);
  });

  it("rejects a string where a number belongs", () => {
    expect(errors("version: 1\nexpiry: { warn_days: '14' }\n")).toEqual([
      { key: "expiry.warn_days", problem: { code: "wrong-type", expected: "whole-number" } },
    ]);
  });

  it("rejects checks that is not a mapping", () => {
    expect(errors("version: 1\nchecks: true\n")).toEqual([
      { key: "checks", problem: { code: "wrong-type", expected: "mapping" } },
    ]);
  });

  it("rejects absolute, parent and malformed paths", () => {
    expect(
      errors(
        "version: 1\ninclude: [/etc/a.md, ../a.md, 'a\\\\b.md', a//b.md, docs/, 'a*.md', '']\n",
      ).map((error) => [error.key, error.problem]),
    ).toEqual([
      ["include[0]", { code: "invalid-path", reason: "absolute" }],
      ["include[1]", { code: "invalid-path", reason: "dot-dot" }],
      ["include[2]", { code: "invalid-path", reason: "backslash" }],
      ["include[3]", { code: "invalid-path", reason: "empty-segment" }],
      ["include[4]", { code: "invalid-path", reason: "empty-segment" }],
      ["include[5]", { code: "invalid-path", reason: "unsupported-syntax" }],
      ["include[6]", { code: "invalid-path", reason: "empty" }],
    ]);
  });

  it("rejects ignore globs beyond * and **", () => {
    expect(
      errors("version: 1\nignore: ['a/?.md', 'a/[ab].md', '{a,b}', ./]\n").map((e) => e.problem),
    ).toEqual([
      { code: "invalid-path", reason: "unsupported-syntax" },
      { code: "invalid-path", reason: "unsupported-syntax" },
      { code: "invalid-path", reason: "unsupported-syntax" },
      { code: "invalid-path", reason: "empty" },
    ]);
  });

  it("rejects duplicate entries", () => {
    expect(errors("version: 1\ninclude: [a/b.md, ./a/b.md]\n")).toEqual([
      { key: "include[1]", problem: { code: "duplicate-entry" } },
    ]);
  });

  it("reports a YAML syntax error with its position", () => {
    expect(errors("version: 1\ninclude: [a\n")).toEqual([
      { key: "", problem: { code: "syntax", line: 3, column: 1 } },
    ]);
  });

  it("rejects duplicate keys", () => {
    expect(errors("version: 1\nversion: 1\n")[0]?.problem.code).toBe("syntax");
  });

  it("rejects aliases", () => {
    expect(errors("version: 1\nexpiry: &e { warn_days: 3 }\nchecks: *e\n")).toEqual([
      { key: "", problem: { code: "alias-not-allowed" } },
    ]);
  });

  it("rejects custom tags", () => {
    expect(errors("version: 1\ninclude: !!js/function 'x'\n")).toEqual([
      { key: "", problem: { code: "unsupported-tag" } },
    ]);
  });

  it("rejects several documents in one file", () => {
    expect(errors("version: 1\n---\nversion: 1\n")).toEqual([
      { key: "", problem: { code: "multiple-documents" } },
    ]);
  });
});

describe("renderDefaultConfig", () => {
  it("parses back to the default config", () => {
    expect(config(renderDefaultConfig())).toEqual(DEFAULT_CONFIG);
  });

  it("fills every placeholder", () => {
    expect(renderDefaultConfig()).not.toContain("{");
    expect(DEFAULT_CONFIG_TEMPLATE).toContain("{warnDays}");
  });

  it("follows the voice rules: no em or en dashes", () => {
    expect(renderDefaultConfig()).not.toMatch(/[–—]/);
  });
});

describe("loadConfig", () => {
  const base = makeBase("config");
  afterAll(() => {
    removeBase(base);
  });

  function repo(files: Record<string, string>): RepoFs {
    return makeRepo(base, files).repoFs;
  }

  it("uses defaults when the root has no lomet.yaml", () => {
    expect(loadConfig(repo({}))).toEqual({ kind: "ok", config: DEFAULT_CONFIG, source: "default" });
  });

  it("reads lomet.yaml at the root", () => {
    const outcome = loadConfig(repo({ "lomet.yaml": "version: 1\nexpiry: { warn_days: 7 }\n" }));
    expect(outcome.kind === "ok" && outcome.config.expiry.warnDays).toBe(7);
    expect(outcome.kind === "ok" && outcome.source).toBe("file");
  });

  it("reports validation errors with the file path", () => {
    expect(loadConfig(repo({ "lomet.yaml": "version: 3\n" }))).toEqual({
      kind: "error",
      path: "lomet.yaml",
      errors: [{ key: "version", problem: { code: "unsupported-version", supported: 1 } }],
    });
  });

  it("fails when an explicit config path is missing", () => {
    expect(loadConfig(repo({}), "conf/lomet.yaml")).toEqual({
      kind: "error",
      path: "conf/lomet.yaml",
      errors: [{ key: "", problem: { code: "missing" } }],
    });
  });

  it("reads an explicit config path", () => {
    expect(loadConfig(repo({ "conf/l.yaml": "version: 1\n" }), "conf/l.yaml").kind).toBe("ok");
  });

  it("refuses a config larger than 64 KiB", () => {
    const big = `version: 1\n#${"x".repeat(MAX_CONFIG_BYTES)}\n`;
    expect(loadConfig(repo({ "lomet.yaml": big }))).toMatchObject({
      kind: "error",
      errors: [{ problem: { code: "too-large", maxBytes: 65536 } }],
    });
  });

  it("refuses a directory", () => {
    const repoFs = repo({ "lomet.yaml/x": "" });
    expect(loadConfig(repoFs)).toMatchObject({ errors: [{ problem: { code: "not-a-file" } }] });
  });

  it("reports an invalid explicit path as unreadable", () => {
    expect(loadConfig(repo({}), "../x.yaml")).toMatchObject({
      errors: [{ problem: { code: "unreadable" } }],
    });
  });

  it("refuses a config symlinked outside the root", (context) => {
    const outside = path.join(base, "outside.yaml");
    fs.writeFileSync(outside, "version: 1\n");
    const { root } = makeRepo(base, {});
    if (!trySymlink(outside, path.join(root, "lomet.yaml"))) context.skip();
    expect(loadConfig(openRepo(root))).toMatchObject({
      errors: [{ problem: { code: "outside-root" } }],
    });
  });
});
