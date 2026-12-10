// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The pure parts of scripts/license-report.mjs, on a SYNTHETIC lockfile.
// Importing the script does not run its main().

import { describe, expect, it } from "vitest";
import {
  buildRows,
  bundledPackageNames,
  composeReport,
  isPlainPermissive,
  renderGenerated,
  repositoryUrl,
} from "../../../scripts/license-report.mjs";

const lock = {
  packages: {
    "": { devDependencies: { "fake-yaml": "^1.0.0", "fake-tool": "^2.0.0" } },
    "node_modules/fake-yaml": { version: "1.0.0", license: "ISC", dev: true },
    "node_modules/fake-tool": {
      version: "2.0.0",
      license: "MIT",
      dev: true,
      dependencies: { "fake-css": "^3.0.0" },
    },
    "node_modules/fake-css": { version: "3.0.0", license: "MPL-2.0", dev: true },
    "node_modules/fake-css-linux-x64": {
      version: "3.0.0",
      license: "MPL-2.0",
      dev: true,
      optional: true,
      os: ["linux"],
      cpu: ["x64"],
    },
    "node_modules/fake-tool/node_modules/fake-yaml": {
      version: "0.9.0",
      license: "ISC",
      dev: true,
    },
    "node_modules/fake-runtime": { version: "1.2.3", license: "LGPL-3.0-only" },
  },
};

const manifests: Record<string, unknown> = {
  "node_modules/fake-yaml": {
    repository: { type: "git", url: "git+https://github.com/a/yaml.git" },
  },
  "node_modules/fake-tool": { repository: "github:b/tool" },
  "node_modules/fake-css-linux-x64": { repository: "c/css" },
};

const rows = buildRows(lock, (key: string) => manifests[key], new Set(["fake-yaml"]));

describe("repositoryUrl", () => {
  it.each([
    ["git+https://github.com/a/b.git", "https://github.com/a/b"],
    ["git://github.com/a/b.git", "https://github.com/a/b"],
    ["git@github.com:a/b.git", "https://github.com/a/b"],
    ["ssh://git@github.com/a/b.git", "https://github.com/a/b"],
    ["github:a/b", "https://github.com/a/b"],
    ["gitlab:a/b", "https://gitlab.com/a/b"],
    ["a/b", "https://github.com/a/b"],
    ["http://example.org/a/b#readme", "https://example.org/a/b"],
  ])("turns %s into an https URL", (input, expected) => {
    expect(repositoryUrl(input)).toBe(expected);
  });

  it("reads the url of a repository object and ignores anything else", () => {
    expect(repositoryUrl({ url: "a/b" })).toBe("https://github.com/a/b");
    expect(repositoryUrl(undefined)).toBeUndefined();
    expect(repositoryUrl("not a url")).toBeUndefined();
  });
});

describe("isPlainPermissive", () => {
  it.each([
    ["MIT", true],
    ["(MIT OR Apache-2.0)", true],
    ["MIT OR GPL-3.0-only", true],
    ["MIT AND CC-BY-4.0", false],
    ["MPL-2.0", false],
    ["unknown", false],
  ])("judges %s as %s", (expression, expected) => {
    expect(isPlainPermissive(expression)).toBe(expected);
  });
});

describe("buildRows", () => {
  it("lists every name and version once, sorted, with its scope and source", () => {
    expect(rows.map((row) => [row.name, row.version, row.scope, row.source])).toEqual([
      ["fake-css", "3.0.0", "dev", "https://www.npmjs.com/package/fake-css/v/3.0.0"],
      [
        "fake-css-linux-x64",
        "3.0.0",
        "dev",
        "https://www.npmjs.com/package/fake-css-linux-x64/v/3.0.0",
      ],
      ["fake-runtime", "1.2.3", "runtime", "https://www.npmjs.com/package/fake-runtime/v/1.2.3"],
      ["fake-tool", "2.0.0", "dev", "https://github.com/b/tool"],
      ["fake-yaml", "0.9.0", "dev", "https://www.npmjs.com/package/fake-yaml/v/0.9.0"],
      ["fake-yaml", "1.0.0", "dev", "https://github.com/a/yaml"],
    ]);
  });

  it("marks only the top-level copy of a bundled package as bundled", () => {
    const yamlRows = rows.filter((row) => row.name === "fake-yaml");
    expect(yamlRows.map((row) => [row.version, row.bundled])).toEqual([
      ["0.9.0", false],
      ["1.0.0", true],
    ]);
  });

  it("names the packages that pull a dependency in", () => {
    expect(rows.find((row) => row.name === "fake-css")?.dependents).toEqual(["fake-tool"]);
  });
});

describe("bundledPackageNames", () => {
  it("reads package names, scoped or not, from esbuild metafile inputs", () => {
    const names = bundledPackageNames({
      inputs: {
        "src/cli/main.ts": {},
        "node_modules/yaml/dist/index.js": {},
        "node_modules/@scope/pkg/lib/a.js": {},
      },
    });
    expect([...names].sort()).toEqual(["@scope/pkg", "yaml"]);
  });
});

describe("renderGenerated", () => {
  const report = renderGenerated(rows);

  it("accepts a dev-only copyleft package that is not shipped", () => {
    expect(report).toContain(
      "| fake-css | 3.0.0 | MPL-2.0 | dev | fake-tool | Acceptable: dev-only, not bundled into dist/cli.js and not in the npm package |",
    );
  });

  it("flags a runtime package whose license is not plain permissive", () => {
    expect(report).toContain(
      "| fake-runtime | 1.2.3 | LGPL-3.0-only | runtime | unknown | **FLAG**: shipped or bundled; needs a license review before release |",
    );
  });

  it("counts packages per license", () => {
    expect(report).toContain("| ISC | 2 |\n| MPL-2.0 | 2 |");
  });
});

describe("composeReport", () => {
  it("keeps the hand-written Assets section of the current report", () => {
    const current = "old generated text\n\n## Assets\n\nhand-written rows\n";
    expect(composeReport("new generated text\n", current)).toBe(
      "new generated text\n\n## Assets\n\nhand-written rows\n",
    );
  });

  it("flags a report that has no Assets section", () => {
    expect(composeReport("generated\n", undefined)).toBe(
      "generated\n\n## Assets\n\n**FLAG**: the hand-written Assets section is missing.\n",
    );
  });
});
