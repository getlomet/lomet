// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { extractExpiry } from "../../../../src/core/extract/expiry.js";
import { extractClaims } from "../../../../src/core/extract/index.js";
import { parseLines } from "../../../../src/core/markdown.js";
import type { Claim } from "../../../../src/core/types.js";
import { run } from "./helpers.js";

const NESTED = { path: "packages/web/AGENTS.md", scopeDir: "packages/web" };

function claims(markdown: string): Claim[] {
  return extractClaims(parseLines(markdown), NESTED);
}

function summary(markdown: string): string[] {
  return claims(markdown).map((claim) => `${String(claim.location.line)}:${claim.kind}`);
}

describe("extractClaims", () => {
  it("returns claims of every kind sorted by line, then kind", () => {
    const markdown = [
      "Use Node 20 and run `pnpm test`.",
      "",
      "```sh",
      "make verify",
      "```",
      "See [docs](./docs/a.md). <!-- lomet: expires 2027-01-31 -->",
    ].join("\n");
    expect(summary(markdown)).toEqual([
      "1:node-version",
      "1:package-manager",
      "1:script",
      "4:make-target",
      "6:path",
      "6:expiry",
    ]);
  });

  it("records the file, line and scope directory", () => {
    const [claim] = claims("Node 20");
    expect(claim?.location).toEqual({ file: "packages/web/AGENTS.md", line: 1 });
    expect(claim?.scopeDir).toBe("packages/web");
  });

  it("suppresses claims on the next non-blank line after lomet: ignore", () => {
    expect(summary("<!-- lomet: ignore -->\n\nNode 16\nNode 20")).toEqual(["4:node-version"]);
  });

  it("suppresses claims on its own line with a trailing lomet: ignore", () => {
    expect(summary("Node 16 <!-- lomet: ignore -->\nNode 20")).toEqual(["2:node-version"]);
  });

  it("suppresses a whole fenced block after lomet: ignore", () => {
    expect(summary("<!-- lomet: ignore -->\n```sh\nmake a\nmake b\n```\n`make c`")).toEqual([
      "6:make-target",
    ]);
  });

  it("suppresses the whole file with lomet: ignore-file anywhere", () => {
    expect(summary("Node 20\n\nmore text <!-- lomet: ignore-file -->")).toEqual([]);
  });

  it("strips control characters from claim text", () => {
    const [claim] = claims("Node 20 \u001b[31mred");
    expect(claim?.text).toBe("Node 20");
  });

  it("caps claim text at 200 characters", () => {
    const [claim] = claims(`\`make ${"a".repeat(300)}\``);
    expect(claim?.text.length).toBe(200);
  });
});

describe("extractExpiry", () => {
  it("puts an expires claim on the fact line", () => {
    const [claim] = run(
      extractExpiry,
      "<!-- lomet: expires 2026-12-31 -->\n- Deploys go to staging.",
    );
    expect(claim).toMatchObject({ form: "expires", date: "2026-12-31", location: { line: 2 } });
  });

  it("reads verified with and without ttl", () => {
    const found = run(
      extractExpiry,
      "A. <!-- lomet: verified 2026-11-01 -->\nB. <!-- lomet: verified 2026-11-01 ttl=30d -->",
    );
    expect(found).toMatchObject([
      { form: "verified", verified: "2026-11-01", ttlDays: "default" },
      { form: "verified", verified: "2026-11-01", ttlDays: 30 },
    ]);
  });

  it("turns a malformed directive into a malformed claim", () => {
    const [claim] = run(extractExpiry, "Fact. <!-- lomet: expires 2026-02-30 -->");
    expect(claim).toMatchObject({
      form: "malformed",
      malformed: "bad-date",
      location: { line: 1 },
    });
  });

  it("reports a standalone directive with nothing after it on its own line", () => {
    const [claim] = run(extractExpiry, "Fact.\n\n<!-- lomet: expires 2026-12-31 -->\n");
    expect(claim).toMatchObject({
      form: "malformed",
      malformed: "no-target",
      location: { line: 3 },
    });
  });

  it("keeps the comment as the claim text", () => {
    const [claim] = run(extractExpiry, "Fact. <!-- lomet: expires 2026-12-31 -->");
    expect(claim?.text).toBe("<!-- lomet: expires 2026-12-31 -->");
  });

  it("produces no claim for ignore directives", () => {
    expect(run(extractExpiry, "A <!-- lomet: ignore -->")).toEqual([]);
  });
});
