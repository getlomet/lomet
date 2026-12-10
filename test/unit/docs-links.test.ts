// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The published docs point only at files that are in the repository: every
// relative markdown link resolves, and every file the license report's
// Assets table names exists. Notes kept outside the repository are named in
// words, never linked.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(".");

function markdownFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? markdownFiles(path.join(dir, entry.name))
        : entry.name.endsWith(".md")
          ? [path.join(dir, entry.name)]
          : [],
    );
}

const DOCS = [
  ...fs
    .readdirSync(ROOT)
    .filter((name) => name.endsWith(".md"))
    .map((name) => path.join(ROOT, name)),
  ...markdownFiles(path.join(ROOT, "docs")),
  ...markdownFiles(path.join(ROOT, "eval")),
].sort();

// `[text](target)`, with no nested brackets or parentheses in the target.
const LINK = /\[[^\]\n]*\]\(([^()\s]+)\)/g;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

// Fenced blocks and inline code spans hold examples, not links.
const FENCED = /^```[^\n]*\n[\s\S]*?^```$/gm;
const CODE_SPAN = /``[^`\n]*``|`[^`\n]*`/g;

function relativeLinks(file: string): string[] {
  const text = fs.readFileSync(file, "utf8").replace(FENCED, "").replace(CODE_SPAN, "");
  return [...text.matchAll(LINK)]
    .map((match) => match[1] ?? "")
    .filter((target) => !HAS_SCHEME.test(target) && !target.startsWith("#"));
}

describe("docs links", () => {
  it("finds the markdown files to check", () => {
    expect(DOCS.map((file) => path.relative(ROOT, file).split(path.sep).join("/"))).toContain(
      "docs/eval/reports/gate1-round2.md",
    );
  });

  it("resolves every relative link to a file in the repository", () => {
    const broken = DOCS.flatMap((file) =>
      relativeLinks(file)
        .map((target) => decodeURI(target.split("#")[0] ?? ""))
        .filter((target) => !fs.existsSync(path.resolve(path.dirname(file), target)))
        .map((target) => `${path.relative(ROOT, file)} -> ${target}`),
    );
    expect(broken).toEqual([]);
  });

  it("starts the README's install from a clone with the clone itself", () => {
    const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
    expect(readme).toContain(
      "```sh\ngit clone https://github.com/getlomet/lomet.git\ncd lomet\nnpm ci\nnpm run build\nnpm link\n```",
    );
  });

  it("leads the README's install with npm, keeps the clone after it, and links no website", () => {
    const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
    const install = readme.slice(
      readme.indexOf("\n## Install\n"),
      readme.indexOf("\n## Connect your AI tool\n"),
    );

    expect(install.indexOf("npm install -g @getlomet/lomet")).toBeGreaterThan(-1);
    expect(install.indexOf("npm install -g @getlomet/lomet")).toBeLessThan(
      install.indexOf("git clone"),
    );
    expect(readme).not.toContain("lomet.dev");
  });

  it("states the secret-project line the same way in the README and the security doc", () => {
    const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
    const security = fs.readFileSync(path.join(ROOT, "docs/security.md"), "utf8");

    expect(readme).toContain(
      "- **Secret**: cards in a secret project stay in that project. They never go to Me, and AI in other projects can't see them.",
    );
    expect(security).toContain(
      "A secret project keeps its cards in the project. They never go to Me, and AI in other projects can't see them.",
    );
    expect(readme + security).not.toMatch(/a project nothing leaves|sends nothing out of/);
  });

  it("names only files that exist in the license report's Assets table", () => {
    const report = fs.readFileSync(path.join(ROOT, "docs/third-party-licenses.md"), "utf8");
    const assets = report.slice(report.indexOf("\n## Assets\n"));
    const named = assets
      .split("\n")
      .filter((line) => line.startsWith("| `"))
      .flatMap((line) => {
        const names = [...(line.split(" | ")[0] ?? "").matchAll(/`([^`]+)`/g)].map(
          (match) => match[1] ?? "",
        );
        // `dir/a.json`, `b.json`: a bare name sits beside the first one.
        const dir = path.posix.dirname(names[0] ?? "");
        return names.map((name) => (name.includes("/") ? name : path.posix.join(dir, name)));
      })
      // Globs name a group of files; the group is checked by its own tests.
      .filter((name) => !name.includes("*"));
    expect(named.length).toBeGreaterThan(5);
    expect(named.filter((name) => !fs.existsSync(path.join(ROOT, name)))).toEqual([]);
  });
});
