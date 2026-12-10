// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkFixture,
  fixtureRoot,
  parseCheckJson,
  removeRoot,
  runLomet,
  TODAY,
  tryJunction,
  trySymlink,
  validateCheckJson,
} from "./helpers.js";

const WRONG_LINES = [
  "AGENTS.md",
  "!  line 3 is out of date: says Node 18, .nvmrc says 20",
  "!  line 4 is out of date: `pnpm run lint` but there is no lint script in package.json",
  "!  line 5 is out of date: src/old-helpers.ts does not exist",
  "!  line 6 is out of date: uses npm, the repo uses pnpm (pnpm-lock.yaml)",
  "!  line 7 is out of date: says Go 1.22, go.mod says 1.24",
  "✓  1 fact current",
];

const lines = (...text: readonly string[]): string => `${text.join("\n")}\n`;
const EXPERIMENTAL = "lomet check is experimental. Some lines it flags may still be correct.";
/** Text stdout: the experimental line (D20), then the given lines. */
const textOutput = (...text: readonly string[]): string => lines(EXPERIMENTAL, ...text);
/** GitHub stdout: the text output inside stop-commands, then the annotations. */
const githubOutput = (text: readonly string[], annotations: readonly string[]): string => {
  const block = textOutput(...text);
  const token = createHash("sha256").update(block).digest("hex");
  return `::stop-commands::${token}\n${block}::${token}::\n${lines(...annotations)}`;
};

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) removeRoot(root);
});
function root(name: string): string {
  const created = fixtureRoot(name);
  roots.push(created);
  return created;
}

describe("lomet check, default text output (not a TTY)", () => {
  it("prints the experimental line first in text output", () => {
    expect(checkFixture("wrong").stdout.split("\n")[0]).toBe(EXPERIMENTAL);
  });

  it("folds passes and prints the summary when every fact is current", () => {
    expect(checkFixture("pass")).toEqual({
      stdout: textOutput(
        "✓  6 facts checked, all current",
        "",
        "Tenu found nothing stale. All facts still true.",
      ),
      stderr: "",
      status: 0,
    });
  });

  it("reports each stale fact with its evidence and exits 1", () => {
    expect(checkFixture("wrong")).toEqual({
      stdout: textOutput(...WRONG_LINES, "", "Tenu spotted 5 stale facts."),
      stderr: "",
      status: 1,
    });
  });

  it("warns about facts that expire soon and exits 0", () => {
    expect(checkFixture("near-expiry")).toEqual({
      stdout: textOutput(
        "AGENTS.md",
        "?  line 3 expires in 3 days",
        "?  line 6 expires in 1 day",
        "",
        "Tenu found 2 facts expiring soon.",
      ),
      stderr: "",
      status: 0,
    });
  });

  it("names the reason for every fact it could not check", () => {
    expect(checkFixture("unchecked")).toEqual({
      stdout: textOutput(
        "AGENTS.md",
        "-  line 3 not checked: no Node version set in repo",
        "-  line 4 not checked: no go.mod",
        "-  line 5 not checked: no package.json",
        "-  line 5 not checked: workspace commands are skipped",
        "-  line 6 not checked: package-manager: no package.json",
        "-  line 6 not checked: script: no package.json",
        "-  line 7 not checked: no Makefile",
        "-  line 8 not checked: path is in .gitignore",
        "-  line 9 not checked: path is outside the repo",
        "-  line 10 bad lomet comment: not a real YYYY-MM-DD date",
        "",
        "Tenu could not check 10 facts.",
      ),
      stderr: "",
      status: 0,
    });
  });

  it("checks monorepo docs against ancestors, scopes, nested .gitignore files and templates", () => {
    expect(checkFixture("workspaces")).toEqual({
      stdout: textOutput(
        "apps/site/AGENTS.md",
        "-  line 3 not checked: path is in .gitignore",
        "-  line 9 not checked: workspace commands are skipped",
        "packages/kiwi/src/modules/billing/AGENTS.md",
        "!  line 8 is out of date: `pnpm run release` but there is no release script in packages/kiwi/package.json",
        "-  line 13 not checked: workspace commands are skipped",
        "templates/starter/AGENTS.md",
        "-  line 3 not checked: path: in a template or example folder",
        "-  line 3 not checked: script: in a template or example folder",
        "✓  9 facts current",
        "",
        "Tenu spotted 1 stale fact and could not check 5.",
      ),
      stderr: "",
      status: 1,
    });
  });

  it("reports a conflict when two files disagree and the repo cannot decide", () => {
    expect(checkFixture("conflict")).toEqual({
      stdout: textOutput(
        "AGENTS.md",
        "!  line 3 conflicts with CLAUDE.md line 5: Node 18 vs Node 20",
        "-  line 3 not checked: no Node version set in repo",
        "CLAUDE.md",
        "!  line 5 conflicts with AGENTS.md line 3: Node 20 vs Node 18",
        "-  line 5 not checked: no Node version set in repo",
        "",
        "Tenu spotted 2 stale facts and could not check 2.",
      ),
      stderr: "",
      status: 1,
    });
  });

  it("resolves scripts and paths in a nested AGENTS.md against its own package", () => {
    expect(checkFixture("monorepo")).toEqual({
      stdout: textOutput(
        "packages/web/AGENTS.md",
        "!  line 5 is out of date: `pnpm run storybook` but there is no storybook script in packages/web/package.json",
        "✓  6 facts current",
        "",
        "Tenu spotted 1 stale fact.",
      ),
      stderr: "",
      status: 1,
    });
  });

  it("lists every passing line with --verbose", () => {
    expect(checkFixture("monorepo", ["--verbose"]).stdout).toBe(
      textOutput(
        "AGENTS.md",
        "✓  line 3 is current",
        "✓  line 3 is current",
        "packages/web/AGENTS.md",
        "✓  line 3 is current",
        "✓  line 3 is current",
        "✓  line 4 is current",
        "✓  line 5 is current",
        "!  line 5 is out of date: `pnpm run storybook` but there is no storybook script in packages/web/package.json",
        "",
        "Tenu spotted 1 stale fact.",
      ),
    );
  });

  it("checks only the files under a directory argument", () => {
    const repo = root("monorepo");
    const run = runLomet(["check", "--today", TODAY, "packages/web"], { cwd: repo });
    expect(run.stdout).toContain("packages/web/AGENTS.md");
    expect(run.stdout).toContain("✓  4 facts current");
  });

  it("resolves path arguments against the current directory inside the root", () => {
    const repo = root("monorepo");
    const run = runLomet(["check", "--today", TODAY, "AGENTS.md"], {
      cwd: path.join(repo, "packages", "web"),
    });
    expect(run).toEqual({
      stdout: textOutput(
        "packages/web/AGENTS.md",
        "!  line 5 is out of date: `pnpm run storybook` but there is no storybook script in packages/web/package.json",
        "✓  4 facts current",
        "",
        "Tenu spotted 1 stale fact.",
      ),
      stderr: "",
      status: 1,
    });
  });
});

describe("lomet check output modes", () => {
  it("prints no summary and no experimental line with --quiet", () => {
    expect(checkFixture("wrong", ["--quiet"])).toEqual({
      stdout: lines(...WRONG_LINES),
      stderr: "",
      status: 1,
    });
  });

  it("never names Tenu with --quiet, in CI or in GitHub annotations", () => {
    const runs = [
      checkFixture("wrong", ["--quiet"]),
      checkFixture("wrong", [], { CI: "true" }),
      checkFixture("wrong", ["--format=github"], { CI: "true" }),
    ];
    expect(runs.filter((run) => `${run.stdout}${run.stderr}`.includes("Tenu"))).toEqual([]);
    const annotations = checkFixture("wrong", ["--format=github"])
      .stdout.split("\n")
      .filter((line) => line.startsWith("::"));
    expect(annotations.length).toBeGreaterThan(0);
    expect(annotations.filter((line) => line.includes("Tenu"))).toEqual([]);
  });

  it("prints no summary in CI", () => {
    expect(checkFixture("near-expiry", [], { CI: "true" }).stdout).toBe(
      textOutput("AGENTS.md", "?  line 3 expires in 3 days", "?  line 6 expires in 1 day"),
    );
  });

  it("treats CI=false as a local run", () => {
    expect(checkFixture("pass", [], { CI: "false" }).stdout).toContain("Tenu found nothing stale.");
  });

  it("uses 16-color codes from the tokens with --color=always", () => {
    expect(checkFixture("near-expiry", ["--color=always"]).stdout).toBe(
      textOutput(
        "\u001b[1mAGENTS.md\u001b[0m",
        "\u001b[1m\u001b[33m?  \u001b[0mline 3 expires in 3 days",
        "\u001b[1m\u001b[33m?  \u001b[0mline 6 expires in 1 day",
        "",
        "Tenu found 2 facts expiring soon.",
      ),
    );
  });

  it("uses 256-color codes when TERM has 256color", () => {
    const run = checkFixture("wrong", ["--color", "always", "--quiet"], {
      TERM: "xterm-256color",
    });
    expect(run.stdout.split("\n")[1]).toBe(
      "\u001b[1m\u001b[38;5;167m!  \u001b[0mline 3 is out of date: says Node 18, .nvmrc says 20",
    );
    expect(run.stdout.split("\n")[6]).toBe("\u001b[1m\u001b[38;5;143m✓  \u001b[0m1 fact current");
  });

  it("uses truecolor when COLORTERM is truecolor", () => {
    const run = checkFixture("unchecked", ["--color=always", "--quiet"], {
      COLORTERM: "truecolor",
    });
    expect(run.stdout.split("\n")[1]).toBe(
      "\u001b[1m\u001b[38;2;143;145;127m-  \u001b[0mline 3 not checked: no Node version set in repo",
    );
  });

  it("uses the light palette with --theme light", () => {
    const run = checkFixture("near-expiry", ["--color=always", "--theme", "light"], {
      COLORTERM: "24bit",
    });
    expect(run.stdout.split("\n")[2]).toBe(
      "\u001b[1m\u001b[38;2;127;99;32m?  \u001b[0mline 3 expires in 3 days",
    );
  });

  it("uses the light palette from LOMET_THEME", () => {
    const run = checkFixture("wrong", ["--color=always", "--quiet"], {
      LOMET_THEME: "light",
      TERM: "xterm-256color",
    });
    expect(run.stdout.split("\n")[1]).toContain("\u001b[38;5;52m!  ");
  });

  it("keeps color with --color=always even when NO_COLOR is set", () => {
    const run = checkFixture("near-expiry", ["--color=always"], { NO_COLOR: "1" });
    expect(run.stdout).toContain("\u001b[1m\u001b[33m?  \u001b[0m");
  });

  it("prints no escape sequences with NO_COLOR when piped", () => {
    const run = checkFixture("near-expiry", [], { NO_COLOR: "1", TERM: "xterm-256color" });
    expect(run.stdout).not.toContain("\u001b");
  });

  it("turns color off with --no-color after --color=always", () => {
    const run = checkFixture("near-expiry", ["--color=always", "--no-color"]);
    expect(run.stdout).not.toContain("\u001b");
  });

  it("uses ASCII markers with --no-unicode", () => {
    expect(checkFixture("pass", ["--no-unicode"]).stdout).toBe(
      textOutput(
        "ok 6 facts checked, all current",
        "",
        "Tenu found nothing stale. All facts still true.",
      ),
    );
  });

  it("uses ASCII markers when the locale is not UTF-8", () => {
    const secondLine = checkFixture("pass", [], { LANG: "C" }).stdout.split("\n")[1];
    expect(secondLine?.startsWith("ok 6 facts")).toBe(true);
  });

  it("keeps Unicode markers under a UTF-8 locale", () => {
    const secondLine = checkFixture("pass", [], { LANG: "en_US.UTF-8" }).stdout.split("\n")[1];
    expect(secondLine?.startsWith("✓  6 facts")).toBe(true);
  });
});

describe("--strict", () => {
  it("fails on expiring facts", () => {
    expect(checkFixture("near-expiry", ["--strict"]).status).toBe(1);
  });

  it("fails on unchecked facts", () => {
    expect(checkFixture("unchecked", ["--strict"]).status).toBe(1);
  });

  it("still passes when every fact is current", () => {
    expect(checkFixture("pass", ["--strict"]).status).toBe(0);
  });
});

describe("--format json", () => {
  for (const name of [
    "pass",
    "wrong",
    "near-expiry",
    "unchecked",
    "conflict",
    "monorepo",
    "workspaces",
  ]) {
    it(`matches the schema for the ${name} fixture`, () => {
      const run = checkFixture(name, ["--format", "json"]);
      const document: unknown = JSON.parse(run.stdout);
      expect(validateCheckJson(document), JSON.stringify(validateCheckJson.errors)).toBe(true);
      expect(run.stderr).toBe("");
    });
  }

  it("matches each fixture's expected summary", () => {
    for (const name of [
      "pass",
      "wrong",
      "near-expiry",
      "unchecked",
      "conflict",
      "monorepo",
      "workspaces",
      "mixed",
      "warn-unchecked",
      "empty",
    ]) {
      const expected: unknown = JSON.parse(
        fs.readFileSync(path.join("test", "fixtures", name, "expected.json"), "utf8"),
      );
      const document = parseCheckJson(checkFixture(name, ["--format", "json"]).stdout);
      expect({ fixture: name, summary: document.summary }).toEqual({
        fixture: name,
        ...Object(expected),
      });
    }
  });

  it("uses the text line as the message and never colors or names Tenu", () => {
    const run = checkFixture("wrong", ["--format=json", "--color=always"]);
    expect(run.stdout).not.toContain("\u001b");
    expect(run.stdout).not.toContain("Tenu");
    const document = parseCheckJson(run.stdout);
    expect(document.results[0]?.message).toBe(
      "line 3 is out of date: says Node 18, .nvmrc says 20",
    );
  });

  it("keeps json output free of the experimental line", () => {
    const run = checkFixture("wrong", ["--format=json"]);
    expect(run.stdout).not.toContain(EXPERIMENTAL);
    expect(run.stdout.startsWith("{")).toBe(true);
  });

  it("matches the example in docs/json-output.md", () => {
    const doc = fs.readFileSync(path.join("docs", "json-output.md"), "utf8");
    const example = doc.slice(
      doc.indexOf("```json\n") + "```json\n".length,
      doc.lastIndexOf("```"),
    );
    expect(checkFixture("conflict", ["--format", "json"]).stdout).toBe(example);
  });

  it("reports the unchecked reason code", () => {
    const run = checkFixture("unchecked", ["--format", "json"]);
    const document = parseCheckJson(run.stdout);
    expect(document.results.map((result) => result.reason)).toEqual([
      "no-node-source",
      "no-go-mod",
      "no-package-json",
      "workspace-scoped-command",
      "no-package-json",
      "no-package-json",
      "no-makefile",
      "gitignored-path",
      "path-outside-root",
      "annotation-malformed",
    ]);
  });

  it("reports the template-file reason and the nested .gitignore as evidence", () => {
    const document = parseCheckJson(checkFixture("workspaces", ["--format", "json"]).stdout);
    const unchecked = document.results.filter((result) => result.status === "unchecked");
    expect(unchecked.map((result) => result.reason)).toEqual([
      "gitignored-path",
      "workspace-scoped-command",
      "workspace-scoped-command",
      "template-file",
      "template-file",
    ]);
    expect(unchecked[0]?.evidence).toEqual({ source: "apps/site/.gitignore" });
  });
});

describe("--format github", () => {
  const ANNOTATIONS = [
    "::error file=AGENTS.md,line=3,title=lomet::line 3 is out of date: says Node 18, .nvmrc says 20",
    "::error file=AGENTS.md,line=4,title=lomet::line 4 is out of date: `pnpm run lint` but there is no lint script in package.json",
    "::error file=AGENTS.md,line=5,title=lomet::line 5 is out of date: src/old-helpers.ts does not exist",
    "::error file=AGENTS.md,line=6,title=lomet::line 6 is out of date: uses npm, the repo uses pnpm (pnpm-lock.yaml)",
    "::error file=AGENTS.md,line=7,title=lomet::line 7 is out of date: says Go 1.22, go.mod says 1.24",
  ];

  it("prints the text lines and then one error per stale fact", () => {
    expect(checkFixture("wrong", ["--format", "github"])).toEqual({
      stdout: githubOutput([...WRONG_LINES, "", "Tenu spotted 5 stale facts."], ANNOTATIONS),
      stderr: "",
      status: 1,
    });
  });

  it("is selected automatically under GitHub Actions, without a summary", () => {
    expect(checkFixture("wrong", [], { GITHUB_ACTIONS: "true" }).stdout).toBe(
      githubOutput(WRONG_LINES, ANNOTATIONS),
    );
  });

  it("emits warnings for expiring facts", () => {
    expect(checkFixture("near-expiry", [], { GITHUB_ACTIONS: "true" }).stdout).toBe(
      githubOutput(
        ["AGENTS.md", "?  line 3 expires in 3 days", "?  line 6 expires in 1 day"],
        [
          "::warning file=AGENTS.md,line=3,title=lomet::line 3 expires in 3 days",
          "::warning file=AGENTS.md,line=6,title=lomet::line 6 expires in 1 day",
        ],
      ),
    );
  });

  it("emits no annotation for unchecked facts", () => {
    const stdout = checkFixture("unchecked", [], { GITHUB_ACTIONS: "true" }).stdout;
    expect(stdout.split("\n").filter((line) => /^::(error|warning) /u.test(line))).toEqual([]);
  });

  // A colon is not allowed in a Windows file name.
  it.skipIf(process.platform === "win32")("escapes file names in annotation properties", () => {
    const repo = root("wrong");
    fs.renameSync(path.join(repo, "AGENTS.md"), path.join(repo, "a,b:c%.md"));
    const run = runLomet(["check", "--today", TODAY, "--format", "github", "a,b:c%.md"], {
      cwd: repo,
    });
    expect(run.stdout).toContain(
      "::error file=a%2Cb%3Ac%25.md,line=3,title=lomet::line 3 is out of date: says Node 18, .nvmrc says 20\n",
    );
  });

  it("keeps the explicit --format text over GITHUB_ACTIONS, inside stop-commands", () => {
    const block = textOutput(...WRONG_LINES);
    const token = createHash("sha256").update(block).digest("hex");
    expect(checkFixture("wrong", ["--format", "text"], { GITHUB_ACTIONS: "true" }).stdout).toBe(
      `::stop-commands::${token}\n${block}::${token}::\n`,
    );
  });
});

describe("symlinked instruction files", () => {
  it("checks a CLAUDE.md that links to AGENTS.md once, as an alias", (context) => {
    const repo = root("symlink-alias");
    if (!trySymlink("AGENTS.md", path.join(repo, "CLAUDE.md"))) {
      context.skip();
      return;
    }
    const text = runLomet(["check", "--today", TODAY], { cwd: repo });
    expect(text.stdout).toBe(
      textOutput(
        "✓  1 fact checked, all current",
        "",
        "Tenu found nothing stale. All facts still true.",
      ),
    );
    const json = runLomet(["check", "--today", TODAY, "--format", "json"], { cwd: repo });
    const document = parseCheckJson(json.stdout);
    expect(document.files).toEqual([
      { path: "AGENTS.md" },
      { path: "CLAUDE.md", aliasOf: "AGENTS.md" },
    ]);
  });

  it("never reads through a link that leaves the root", (context) => {
    const repo = root("path-escape");
    const outside = path.join(path.dirname(repo), `${path.basename(repo)}-outside`);
    roots.push(outside);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "notes.md"), "OUTSIDE-SECRET Node 12\n");
    fs.writeFileSync(path.join(outside, "CLAUDE.md"), "OUTSIDE-SECRET Use Node 12.\n");
    const linked =
      trySymlink(outside, path.join(repo, "docs", "external"), "dir") &&
      trySymlink(path.join(outside, "CLAUDE.md"), path.join(repo, "CLAUDE.md"));
    if (!linked) {
      context.skip();
      return;
    }
    const run = runLomet(["check", "--today", TODAY], { cwd: repo });
    expect(run).toEqual({
      stdout: textOutput(
        "AGENTS.md",
        "-  line 3 not checked: path is outside the repo",
        "CLAUDE.md",
        "-  line 1 not checked: file is outside the repo",
        "",
        "Tenu could not check 2 facts.",
      ),
      stderr: "",
      status: 0,
    });
  });

  it("refuses a path argument that links outside the root", (context) => {
    const repo = root("path-escape");
    const outside = path.join(path.dirname(repo), `${path.basename(repo)}-outfile`);
    roots.push(outside);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "AGENTS.md"), "OUTSIDE-SECRET\n");
    if (!trySymlink(path.join(outside, "AGENTS.md"), path.join(repo, "linked.md"))) {
      context.skip();
      return;
    }
    expect(runLomet(["check", "linked.md"], { cwd: repo })).toEqual({
      stdout: "",
      stderr: lines(
        "lomet: linked.md is outside the repository.",
        "Pass a path inside this repository, or run `lomet check` with no path.",
      ),
      status: 2,
    });
  });

  it("walks a directory symlink given as a path argument under the target path", (context) => {
    const repo = root("pass");
    fs.mkdirSync(path.join(repo, "pkg"));
    fs.renameSync(path.join(repo, "AGENTS.md"), path.join(repo, "pkg", "AGENTS.md"));
    const linked =
      tryJunction("pkg", path.join(repo, "mirror")) ||
      trySymlink("pkg", path.join(repo, "mirror"), "dir");
    if (!linked) {
      context.skip();
      return;
    }
    const run = runLomet(["check", "mirror", "--today", TODAY, "--verbose"], { cwd: repo });
    expect(run.status).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout).toContain("pkg/AGENTS.md");
    expect(run.stdout).not.toContain("mirror/AGENTS.md");
  });
});

describe("tool errors in lomet check", () => {
  it("rejects a path argument outside the root", () => {
    const repo = root("pass");
    expect(runLomet(["check", ".."], { cwd: repo })).toEqual({
      stdout: "",
      stderr: lines(
        "lomet: .. is outside the repository.",
        "Pass a path inside this repository, or run `lomet check` with no path.",
      ),
      status: 2,
    });
  });

  it("rejects a path argument that does not exist", () => {
    const repo = root("pass");
    expect(runLomet(["check", "docs/missing.md"], { cwd: repo })).toEqual({
      stdout: "",
      stderr: lines(
        "lomet: could not find docs/missing.md.",
        "Check the path. It must be a file or folder inside this repository.",
      ),
      status: 2,
    });
  });

  it("rejects a --config file that does not exist", () => {
    const repo = root("pass");
    expect(runLomet(["check", "--config", "other.yaml"], { cwd: repo })).toEqual({
      stdout: "",
      stderr: lines(
        "lomet: could not find other.yaml.",
        "Check the path. It must be a file or folder inside this repository.",
      ),
      status: 2,
    });
  });

  it("names the key when lomet.yaml is invalid", () => {
    const repo = root("pass");
    fs.writeFileSync(path.join(repo, "lomet.yaml"), "version: 1\nexpiry:\n  warn_dayz: 3\n");
    expect(runLomet(["check"], { cwd: repo })).toEqual({
      stdout: "",
      stderr: lines(
        "lomet: lomet.yaml has an unknown key `expiry.warn_dayz`.",
        "Fix lomet.yaml, or run `lomet init --force` to start again from the defaults.",
      ),
      status: 2,
    });
  });

  it("applies a valid --config file", () => {
    const repo = root("wrong");
    fs.writeFileSync(
      path.join(repo, "strict.yaml"),
      "version: 1\nchecks:\n  node-version: false\n  go-version: false\n  script: false\n  path: false\n  package-manager: false\n",
    );
    expect(runLomet(["check", "--config", "strict.yaml"], { cwd: repo })).toEqual({
      stdout: textOutput("Tenu found no facts to check."),
      stderr: "",
      status: 0,
    });
  });

  it("rejects an invalid --today date", () => {
    const run = checkFixture("pass", ["--today", "2026-02-30"]);
    expect(run.status).toBe(2);
    expect(run.stderr).toBe(
      lines(
        "lomet: `--today` has an invalid value `2026-02-30`.",
        "See `lomet check --help` for the flags you can use.",
      ),
    );
  });
});

describe("docs/samples are real output", () => {
  const SAMPLES: readonly (readonly [string, string])[] = [
    ["wrong", "check-wrong"],
    ["near-expiry", "check-near"],
    ["pass", "check-pass"],
    ["unchecked", "check-unchecked"],
    ["mixed", "check-mixed"],
    ["warn-unchecked", "check-warn-unchecked"],
    ["empty", "check-empty"],
  ];

  for (const [fixture, sample] of SAMPLES) {
    it(`${sample}.txt matches a run on the ${fixture} fixture`, () => {
      const run = checkFixture(fixture, [], { LANG: "en_US.UTF-8" });
      expect(run.stderr).toBe("");
      const recorded = fs.readFileSync(path.join("docs", "samples", `${sample}.txt`), "utf8");
      expect(run.stdout).toBe(recorded);
    });
  }

  it("pins the mixed, warn plus unchecked and empty summary lines", () => {
    const summary = (name: string): string | undefined =>
      fs
        .readFileSync(path.join("docs", "samples", `${name}.txt`), "utf8")
        .trimEnd()
        .split("\n")
        .pop();
    expect(summary("check-mixed")).toBe(
      "Tenu spotted 2 stale facts and 2 expiring soon, and could not check 1.",
    );
    expect(summary("check-warn-unchecked")).toBe(
      "Tenu found 2 facts expiring soon and could not check 1.",
    );
    expect(summary("check-empty")).toBe("Tenu found no facts to check.");
  });

  it("exits 1 for the mixed run and 0 for the other two", () => {
    expect(checkFixture("mixed").status).toBe(1);
    expect(checkFixture("warn-unchecked").status).toBe(0);
    expect(checkFixture("empty").status).toBe(0);
  });
});
