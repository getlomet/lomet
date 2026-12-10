// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { nodeVersionCheck } from "../../../src/checks/node-version.js";
import type { NodeVersionClaim, RepoReality, Result } from "../../../src/core/types.js";
import { context, directory, nodeClaim, reality, unreadable } from "./helpers.js";

function judge(claim: NodeVersionClaim, repo: RepoReality): Result {
  const [result] = nodeVersionCheck.run([claim], repo, context());
  if (result === undefined) throw new Error("no result");
  return result;
}

function root(files: Parameters<typeof directory>[1]): RepoReality {
  return reality(directory(".", files));
}

describe("node-version check", () => {
  it("passes a major that matches .nvmrc", () => {
    const result = judge(nodeClaim(20), root({ nvmrc: "20.11.0\n" }));
    expect(result).toMatchObject({ status: "pass", messageId: "fact.current" });
    expect(result.evidence).toEqual({ source: ".nvmrc", expected: "20" });
  });

  it("flags a major that differs from .nvmrc", () => {
    const result = judge(nodeClaim(18, "exact", { line: 12 }), root({ nvmrc: "20\n" }));
    expect(result).toEqual({
      check: "node-version",
      status: "wrong",
      location: { file: "AGENTS.md", line: 12 },
      messageId: "node-version.mismatch",
      params: { claimed: "18", source: ".nvmrc", actual: "20" },
      evidence: { source: ".nvmrc", expected: "20", actual: "18" },
    });
  });

  it("flags a major below the engines minimum", () => {
    const result = judge(nodeClaim(16), root({ packageJson: { engines: { node: ">=18" } } }));
    expect(result).toMatchObject({
      status: "wrong",
      params: { claimed: "16", source: "package.json engines.node", actual: ">=18" },
    });
  });

  it("passes a major inside the engines range", () => {
    expect(judge(nodeClaim(22), root({ packageJson: { engines: { node: ">=18" } } })).status).toBe(
      "pass",
    );
  });

  it("flags a major above a bounded engines range", () => {
    const result = judge(nodeClaim(24), root({ packageJson: { engines: { node: ">=18 <23" } } }));
    expect(result).toMatchObject({ status: "wrong", params: { actual: ">=18 <=22" } });
  });

  it("passes a minimum claim that the pinned version satisfies", () => {
    expect(judge(nodeClaim(18, "min"), root({ nvmrc: "20" })).status).toBe("pass");
  });

  it("flags a minimum claim above the pinned version", () => {
    const result = judge(nodeClaim(22, "min"), root({ nvmrc: "20" }));
    expect(result).toMatchObject({ status: "wrong", params: { claimed: ">=22", actual: "20" } });
  });

  it("flags a minimum claim below the engines minimum", () => {
    const result = judge(
      nodeClaim(16, "min"),
      root({ packageJson: { engines: { node: ">=18" } } }),
    );
    expect(result).toMatchObject({ status: "wrong", params: { claimed: ">=16" } });
  });

  it("passes a minimum claim above the engines minimum", () => {
    const repo = root({ packageJson: { engines: { node: ">=18" } } });
    expect(judge(nodeClaim(20, "min"), repo).status).toBe("pass");
  });

  it("reads volta.node as a pin", () => {
    const result = judge(nodeClaim(18), root({ packageJson: { volta: { node: "20.11.0" } } }));
    expect(result).toMatchObject({
      status: "wrong",
      params: { source: "package.json volta.node", actual: "20" },
    });
  });

  it("reads .node-version", () => {
    expect(judge(nodeClaim(22), root({ nodeVersion: "22.1.0" })).status).toBe("pass");
  });

  it("uses the nearest directory with a Node source", () => {
    const repo = reality(
      directory(".", { nvmrc: "20" }),
      directory("packages/web", { nvmrc: "22" }),
    );
    const result = judge(nodeClaim(22, "exact", { file: "packages/web/AGENTS.md" }), repo);
    expect(result.evidence?.source).toBe("packages/web/.nvmrc");
  });

  it("falls back to the root when the package has no Node source", () => {
    const repo = reality(directory(".", { nvmrc: "20" }), directory("packages/web"));
    const result = judge(nodeClaim(18, "exact", { file: "packages/web/AGENTS.md" }), repo);
    expect(result.status).toBe("wrong");
  });

  it("is unchecked with no Node source", () => {
    expect(judge(nodeClaim(20), root({ packageJson: {} })).params).toEqual({
      reason: "no-node-source",
    });
  });

  it("is unchecked when .nvmrc is an alias", () => {
    const result = judge(nodeClaim(20), root({ nvmrc: "lts/*" }));
    expect(result).toMatchObject({
      status: "unchecked",
      params: { reason: "node-source-alias" },
      evidence: { source: ".nvmrc" },
    });
  });

  it("is unchecked when the engines range cannot be read", () => {
    const result = judge(nodeClaim(20), root({ packageJson: { engines: { node: "<=22" } } }));
    expect(result.params).toEqual({ reason: "node-range-unsupported" });
  });

  it("is unchecked when package.json is not valid JSON", () => {
    const result = judge(nodeClaim(20), root({ packageJson: "{ not json" }));
    expect(result.params).toEqual({ reason: "node-source-invalid" });
  });

  it("is unchecked when .nvmrc cannot be read", () => {
    const repo = reality({ ...directory("."), nvmrc: unreadable(".nvmrc") });
    expect(judge(nodeClaim(20), repo).params).toEqual({ reason: "node-source-invalid" });
  });

  it("is unchecked when pinned versions disagree", () => {
    const result = judge(nodeClaim(20), root({ nvmrc: "20", nodeVersion: "22" }));
    expect(result.params).toEqual({ reason: "node-sources-disagree" });
  });

  it("still flags a claim the engines minimum rules out when .nvmrc is an alias", () => {
    const repo = root({ nvmrc: "lts/*", packageJson: { engines: { node: ">=20" } } });
    expect(judge(nodeClaim(18), repo).status).toBe("wrong");
  });

  it("does not confirm a claim while another source is an alias", () => {
    const repo = root({ nvmrc: "lts/*", packageJson: { engines: { node: ">=20" } } });
    expect(judge(nodeClaim(22), repo).status).toBe("unchecked");
  });
});
