// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// runCheck end to end over an in-memory repo: discovery, extraction, reality,
// checks and the report. Every file below is synthetic.

import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, type Config } from "../../../src/config/schema.js";
import { discover, type Discovery } from "../../../src/core/discover.js";
import { runCheck, type RunOutcome } from "../../../src/core/run.js";
import type { Report, Result } from "../../../src/core/types.js";
import type { RepoFs } from "../../../src/fs/safe-fs.js";
import { memoryFs, type MemoryFsOptions } from "../memory-fs.js";

const TODAY = "2026-11-20";

function check(
  files: Readonly<Record<string, string>>,
  options: {
    readonly fs?: MemoryFsOptions;
    readonly paths?: readonly string[];
    readonly strict?: boolean;
    readonly config?: Config;
    readonly discovery?: Discovery;
  } = {},
): RunOutcome {
  const repoFs: RepoFs = memoryFs(files, options.fs);
  const config = options.config ?? DEFAULT_CONFIG;
  const discovery =
    options.discovery ??
    discover(repoFs, {
      include: config.include,
      ignore: config.ignore,
      paths: options.paths ?? [],
    });
  return runCheck({ config, discovery, repoFs, today: TODAY, strict: options.strict ?? false });
}

function reportOf(outcome: RunOutcome): Report {
  if (outcome.kind !== "ok") throw new Error(`run failed: ${outcome.problem}`);
  return outcome.report;
}

/** `file:line check status` per result, the shape these tests compare. */
function lines(report: Report): string[] {
  return report.results.map(
    (result: Result) =>
      `${result.location.file}:${String(result.location.line)} ${result.check} ${result.status}`,
  );
}

describe("real-world drift cases", () => {
  it("(a) flags the stale Go version and reports no conflict when go.mod decides", () => {
    const report = reportOf(
      check({
        "go.mod": "module example.test/kiln\n\ngo 1.26.0\n",
        "AGENTS.md": "# Kiln\n\nBuilt with Go 1.25.\n",
        "CLAUDE.md": "# Kiln\n\nThis service targets Go 1.26.\n",
      }),
    );
    expect(lines(report)).toEqual(["AGENTS.md:3 go-version wrong", "CLAUDE.md:3 go-version pass"]);
    expect(report.results[0]?.params).toEqual({
      claimed: "1.25",
      source: "go.mod",
      actual: "1.26.0",
    });
  });

  it("(b) flags a make target the Makefile lacks", () => {
    const report = reportOf(
      check({
        Makefile: ".PHONY: build test\nbuild:\n\tgo build ./...\ntest:\n\tgo test ./...\n",
        "AGENTS.md": "Ship it:\n\n```sh\nmake deploy\n```\n",
      }),
    );
    expect(lines(report)).toEqual(["AGENTS.md:4 make-target wrong"]);
    expect(report.exitCode).toBe(1);
  });

  it("(c) flags a referenced source file that does not exist", () => {
    const report = reportOf(
      check({
        "src/index.ts": "export {};\n",
        "AGENTS.md": "The entry is `src/index.ts`.\nThe adapter lives in `src/beadsAdapter.ts`.\n",
      }),
    );
    expect(lines(report)).toEqual(["AGENTS.md:1 path pass", "AGENTS.md:2 path wrong"]);
    expect(report.results[1]?.params).toEqual({ path: "src/beadsAdapter.ts" });
  });

  it("judges each path on a line separately", () => {
    const report = reportOf(
      check({
        "src/index.ts": "export {};\n",
        "AGENTS.md": "See `src/index.ts` and `src/beadsAdapter.ts`.\n",
      }),
    );
    expect(lines(report)).toEqual(["AGENTS.md:1 path pass", "AGENTS.md:1 path wrong"]);
    expect(report.summary.facts).toBe(2);
  });

  it("reports every broken path on one line", () => {
    const report = reportOf(
      check({ "AGENTS.md": "Gone: `src/a.ts`, `src/b.ts` and `src/a.ts` again.\n" }),
    );
    expect(report.results.map((result) => result.evidence?.actual)).toEqual([
      "src/a.ts",
      "src/b.ts",
    ]);
  });

  it("finds a path one directory down from the instruction file", () => {
    const report = reportOf(
      check({
        "pkg/inner/plugins/loader.py": "x = 1\n",
        "pkg/AGENTS.md": "Loader: `plugins/loader.py`. Gone: `plugins/gone.py`.\n",
      }),
    );
    expect(lines(report)).toEqual(["pkg/AGENTS.md:1 path pass", "pkg/AGENTS.md:1 path wrong"]);
  });

  it("(d) flags npm in a pnpm repo while the script itself passes", () => {
    const report = reportOf(
      check({
        "package.json": JSON.stringify({ name: "web", scripts: { build: "vite build" } }),
        "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
        "AGENTS.md": "Build:\n\n```bash\nnpm run build\n```\n",
      }),
    );
    expect(lines(report)).toEqual(["AGENTS.md:4 package-manager wrong", "AGENTS.md:4 script pass"]);
  });
});

describe("runCheck on a multi-file repo", () => {
  const repo: Readonly<Record<string, string>> = {
    ".gitignore": "dist-types/\n",
    ".nvmrc": "22\n",
    "package.json": JSON.stringify({
      name: "monorepo",
      workspaces: ["packages/*"],
      scripts: { lint: "eslint .", test: "vitest run" },
    }),
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    Makefile: "verify:\n\tpnpm lint\n",
    "docs/setup.md": "# Setup\n",
    "packages/web/package.json": JSON.stringify({ scripts: { dev: "vite" } }),
    "packages/web/src/main.ts": "export {};\n",
    "AGENTS.md": [
      "# Agents",
      "",
      "Requires Node 22. See the [setup guide](docs/setup.md).",
      "",
      "```sh",
      "pnpm install",
      "pnpm lint",
      "make verify",
      "```",
      "",
      "Types are emitted to `dist-types/index.d.ts`.",
      "<!-- lomet: expires 2026-11-25 -->",
      "- The staging cluster is shared with the data team.",
    ].join("\r\n"),
    "packages/web/AGENTS.md": [
      "# Web",
      "",
      "Run `pnpm dev` from here. Entry: `./src/main.ts`.",
      "Shared helpers live in `src/helpers.ts`.",
      "<!-- lomet: verified 2026-01-02 -->",
      "- The design tokens come from the brand repo.",
    ].join("\n"),
  };

  it("checks every file and sorts the results", () => {
    const report = reportOf(check(repo));
    expect(lines(report)).toEqual([
      "AGENTS.md:3 node-version pass",
      "AGENTS.md:3 path pass",
      "AGENTS.md:6 package-manager pass",
      "AGENTS.md:7 package-manager pass",
      "AGENTS.md:7 script pass",
      "AGENTS.md:8 make-target pass",
      "AGENTS.md:11 path unchecked",
      "AGENTS.md:13 expiry warn",
      "packages/web/AGENTS.md:3 package-manager pass",
      "packages/web/AGENTS.md:3 path pass",
      "packages/web/AGENTS.md:3 script pass",
      "packages/web/AGENTS.md:4 path wrong",
      "packages/web/AGENTS.md:6 expiry wrong",
    ]);
    expect(report.files).toEqual(["AGENTS.md", "packages/web/AGENTS.md"]);
  });

  it("counts facts and computes the exit code", () => {
    const report = reportOf(check(repo));
    expect(report.summary).toEqual({ facts: 13, wrong: 2, warn: 1, pass: 9, unchecked: 1 });
    expect(report.exitCode).toBe(1);
  });

  it("names the reason for the gitignored path", () => {
    const report = reportOf(check(repo));
    const unchecked = report.results.find((result) => result.status === "unchecked");
    expect(unchecked?.params).toEqual({ reason: "gitignored-path" });
  });

  it("leaves out checks the config turns off", () => {
    const config: Config = {
      ...DEFAULT_CONFIG,
      checks: { ...DEFAULT_CONFIG.checks, path: false, expiry: false },
    };
    const report = reportOf(check(repo, { config }));
    expect(report.results.some((result) => result.check === "path")).toBe(false);
    expect(report.results.some((result) => result.check === "expiry")).toBe(false);
    expect(report.exitCode).toBe(0);
  });
});

describe("runCheck on monorepo layouts (docs/architecture.md D18)", () => {
  const repo: Readonly<Record<string, string>> = {
    "package.json": JSON.stringify({
      name: "orchard",
      scripts: { "build:image": "docker build .", lint: "eslint ." },
    }),
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    "packages/kiwi/package.json": JSON.stringify({ scripts: { dev: "vite" } }),
    "packages/kiwi/src/modules/ledger/entry.ts": "export {};\n",
    "packages/kiwi/src/shims.ts": "export {};\n",
    "packages/kiwi/src/modules/billing/AGENTS.md": [
      "# Billing",
      "",
      "Entries live in `modules/ledger/entry.ts`; shims in `src/shims.ts`.",
      "The old `modules/ledger/gone.ts` is still named here.",
      "",
      "```sh",
      "pnpm build:image  # from repo root",
      "pnpm dev",
      "pnpm nope",
      "cd ../../..",
      "pnpm storybook",
      "```",
    ].join("\n"),
    "apps/site/package.json": JSON.stringify({ scripts: { start: "node ." } }),
    "apps/site/.gitignore": "/.search-store/\n",
    "apps/site/AGENTS.md": [
      "# Site",
      "",
      "The index is built into `.search-store/`.",
      "",
      "Run these from within a package directory:",
      "",
      "```sh",
      "pnpm preview",
      "```",
    ].join("\n"),
    "templates/starter/AGENTS.md": "Edit `src/app.ts` and run `pnpm serve`.\n",
  };

  it("checks each claim against the right place", () => {
    expect(lines(reportOf(check(repo)))).toEqual([
      "apps/site/AGENTS.md:3 path unchecked",
      "apps/site/AGENTS.md:8 package-manager pass",
      "apps/site/AGENTS.md:8 script unchecked",
      "packages/kiwi/src/modules/billing/AGENTS.md:3 path pass",
      "packages/kiwi/src/modules/billing/AGENTS.md:3 path pass",
      "packages/kiwi/src/modules/billing/AGENTS.md:4 path wrong",
      "packages/kiwi/src/modules/billing/AGENTS.md:7 package-manager pass",
      "packages/kiwi/src/modules/billing/AGENTS.md:7 script pass",
      "packages/kiwi/src/modules/billing/AGENTS.md:8 package-manager pass",
      "packages/kiwi/src/modules/billing/AGENTS.md:8 script pass",
      "packages/kiwi/src/modules/billing/AGENTS.md:9 package-manager pass",
      "packages/kiwi/src/modules/billing/AGENTS.md:9 script wrong",
      "packages/kiwi/src/modules/billing/AGENTS.md:11 package-manager pass",
      "packages/kiwi/src/modules/billing/AGENTS.md:11 script unchecked",
      "templates/starter/AGENTS.md:1 package-manager pass",
      "templates/starter/AGENTS.md:1 path unchecked",
      "templates/starter/AGENTS.md:1 script unchecked",
    ]);
  });

  it("names the root package.json for a script only the root defines", () => {
    const report = reportOf(check(repo));
    const pass = report.results.find(
      (result) =>
        result.check === "script" && result.location.line === 7 && result.status === "pass",
    );
    expect(pass?.evidence).toEqual({ source: "package.json", expected: "build:image" });
  });

  it("names the nearest package.json for a script no package.json defines", () => {
    const report = reportOf(check(repo));
    const wrong = report.results.find(
      (result) => result.check === "script" && result.status === "wrong",
    );
    expect(wrong?.evidence).toEqual({ source: "packages/kiwi/package.json", actual: "nope" });
  });

  it("names the nested .gitignore for an ignored directory", () => {
    const report = reportOf(check(repo));
    expect(report.results[0]).toMatchObject({
      params: { reason: "gitignored-path" },
      evidence: { source: "apps/site/.gitignore" },
    });
  });

  it("reports template files as unchecked but still lists them", () => {
    const report = reportOf(check(repo));
    const template = report.results.filter(
      (result) =>
        result.location.file === "templates/starter/AGENTS.md" &&
        result.check !== "package-manager",
    );
    expect(template.map((result) => result.params)).toEqual([
      { reason: "template-file" },
      { reason: "template-file" },
    ]);
    expect(report.files).toContain("templates/starter/AGENTS.md");
  });

  it("checks a template file the config includes", () => {
    const config: Config = { ...DEFAULT_CONFIG, include: ["templates/starter/AGENTS.md"] };
    const report = reportOf(check(repo, { config }));
    const template = report.results.filter(
      (result) => result.location.file === "templates/starter/AGENTS.md",
    );
    expect(template.map((result) => `${result.check} ${result.status}`)).toEqual([
      "package-manager pass",
      "path wrong",
      "script wrong",
    ]);
  });

  it("checks a template file named as an argument", () => {
    const report = reportOf(check(repo, { paths: ["templates/starter/AGENTS.md"] }));
    expect(report.results.some((result) => result.status === "unchecked")).toBe(false);
  });
});

describe("runCheck conflicts", () => {
  it("reports a conflict only where the repo is silent", () => {
    const report = reportOf(
      check({
        "AGENTS.md": "Use Python 3.12 for the scripts.\n",
        "tools/CLAUDE.md": "Scripts need Python 2.7.\n",
      }),
    );
    expect(lines(report)).toEqual([
      "AGENTS.md:1 conflict wrong",
      "tools/CLAUDE.md:1 conflict wrong",
    ]);
    expect(report.results[0]?.related).toEqual([{ file: "tools/CLAUDE.md", line: 1 }]);
  });
});

describe("runCheck with files it cannot read", () => {
  it("reports an unreadable discovered file as unchecked at line 1", () => {
    const report = reportOf(
      check(
        { "AGENTS.md": "x\n", "CLAUDE.md": "Requires Node 20.\n" },
        { fs: { unreadable: ["AGENTS.md"] } },
      ),
    );
    expect(report.results[0]).toEqual({
      check: "instruction-file",
      status: "unchecked",
      location: { file: "AGENTS.md", line: 1 },
      messageId: "fact.unchecked",
      params: { reason: "file-unreadable" },
    });
    expect(lines(report)).toContain("CLAUDE.md:1 node-version unchecked");
  });

  it("reports a discovered file over the size cap as too large", () => {
    const report = reportOf(check({ "AGENTS.md": "x\n" }, { fs: { tooLarge: ["AGENTS.md"] } }));
    expect(report.results[0]?.params).toEqual({ reason: "file-too-large" });
    expect(report.exitCode).toBe(0);
  });

  it("fails the run when a file named as an argument cannot be read", () => {
    const outcome = check(
      { "docs/rules.md": "x\n" },
      { paths: ["docs/rules.md"], fs: { tooLarge: ["docs/rules.md"] } },
    );
    expect(outcome).toEqual({
      kind: "argument-error",
      path: "docs/rules.md",
      problem: "file-too-large",
    });
  });

  it("fails the run when an argument does not exist", () => {
    expect(check({ "AGENTS.md": "" }, { paths: ["nope.md"] })).toEqual({
      kind: "argument-error",
      path: "nope.md",
      problem: "file-missing",
    });
  });

  it("reports a missing include as unchecked", () => {
    const config: Config = { ...DEFAULT_CONFIG, include: ["docs/ai.md"] };
    const report = reportOf(check({ "AGENTS.md": "" }, { config }));
    expect(lines(report)).toEqual(["docs/ai.md:1 instruction-file unchecked"]);
    expect(report.results[0]?.params).toEqual({ reason: "file-missing" });
  });

  it("maps every skip reason to an unchecked file result", () => {
    const discovery: Discovery = {
      files: [],
      aliases: [],
      truncated: true,
      skipped: [
        { path: "a/AGENTS.md", reason: "outside-root", origin: "discovered" },
        { path: "b/AGENTS.md", reason: "broken-link", origin: "discovered" },
        { path: "c/AGENTS.md", reason: "not-a-file", origin: "include" },
        { path: "d/AGENTS.md", reason: "unreadable", origin: "discovered" },
        { path: "e/AGENTS.md", reason: "invalid-path", origin: "include" },
        { path: "locked", reason: "unreadable", origin: "walk" },
      ],
    };
    const report = reportOf(check({}, { discovery }));
    expect(report.results.map((result) => [result.location.file, result.params])).toEqual([
      ["a/AGENTS.md", { reason: "file-outside-root" }],
      ["b/AGENTS.md", { reason: "file-missing" }],
      ["c/AGENTS.md", { reason: "file-unreadable" }],
      ["d/AGENTS.md", { reason: "file-unreadable" }],
      ["e/AGENTS.md", { reason: "file-unreadable" }],
    ]);
    expect(report.truncated).toBe(true);
  });

  it("maps every read failure to an unchecked file result", () => {
    const discovery: Discovery = {
      files: [
        { path: "gone.md", scopeDir: ".", origin: "include" },
        { path: "far.md", scopeDir: ".", origin: "include" },
        { path: "dir.md", scopeDir: ".", origin: "include" },
      ],
      aliases: [],
      truncated: false,
      skipped: [],
    };
    const report = reportOf(
      check({ "dir.md/x": "" }, { discovery, fs: { outsideRoot: ["far.md"] } }),
    );
    expect(report.results.map((result) => [result.location.file, result.params])).toEqual([
      ["dir.md", { reason: "file-unreadable" }],
      ["far.md", { reason: "file-outside-root" }],
      ["gone.md", { reason: "file-missing" }],
    ]);
  });

  it("fails with --strict when the only problem is an unreadable file", () => {
    const report = reportOf(
      check({ "AGENTS.md": "x" }, { strict: true, fs: { unreadable: ["AGENTS.md"] } }),
    );
    expect(report.exitCode).toBe(1);
  });
});

describe("runCheck on a hostile instruction file", () => {
  it("checks a file under 1 MiB whose claims are too many to spread into one call", () => {
    const report = reportOf(check({ "a/x.ts": "", "AGENTS.md": "`a/`\n".repeat(149_000) }));
    expect(report.results.length).toBe(149_000);
  });

  it("probes each repo path once, however often the file names it", () => {
    const repoFs = memoryFs({ "AGENTS.md": "`src/gone.ts`\n".repeat(50) });
    let probes = 0;
    const countingFs: RepoFs = {
      ...repoFs,
      stat: (relPath) => {
        if (relPath === "src/gone.ts") probes += 1;
        return repoFs.stat(relPath);
      },
    };
    const discovery = discover(countingFs, {
      include: DEFAULT_CONFIG.include,
      ignore: DEFAULT_CONFIG.ignore,
      paths: [],
    });
    runCheck({
      config: DEFAULT_CONFIG,
      discovery,
      repoFs: countingFs,
      today: TODAY,
      strict: false,
    });
    expect(probes).toBe(1);
  });
});
