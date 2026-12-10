// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The GitHub workflows, read as YAML: every action is pinned by a full commit
// SHA, CI checks registry signatures, and the release runs only from a
// version tag on main, with the fewest permissions each job needs
// (docs/releasing.md). These tests read the files; they cannot run a workflow.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const WORKFLOWS = path.resolve(".github", "workflows");

interface Step {
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Readonly<Record<string, unknown>>;
}

interface Job {
  readonly needs?: string | readonly string[];
  readonly environment?: string;
  readonly permissions?: Readonly<Record<string, string>>;
  readonly steps: readonly Step[];
}

interface Workflow {
  readonly on: unknown;
  readonly permissions?: Readonly<Record<string, string>>;
  readonly jobs: Readonly<Record<string, Job>>;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readWorkflow(name: string): Workflow {
  const parsed: unknown = parse(fs.readFileSync(path.join(WORKFLOWS, name), "utf8"));
  if (!isRecord(parsed) || !isRecord(parsed.jobs)) throw new Error(`${name} has no jobs`);
  for (const job of Object.values(parsed.jobs)) {
    if (!isRecord(job) || !Array.isArray(job.steps))
      throw new Error(`${name} has a job without steps`);
  }
  // Validated just above: a mapping of jobs, each with a list of steps.
  return parsed as unknown as Workflow;
}

function job(workflow: Workflow, name: string): Job {
  const found = workflow.jobs[name];
  if (found === undefined) throw new Error(`no job ${name}`);
  return found;
}

function runs(found: Job): readonly string[] {
  return found.steps.flatMap((step) => (step.run === undefined ? [] : [step.run.trim()]));
}

const workflowNames = fs
  .readdirSync(WORKFLOWS)
  .filter((name) => name.endsWith(".yml"))
  .sort();
const release = readWorkflow("release.yml");
const ci = readWorkflow("ci.yml");

describe("every workflow", () => {
  it("finds the workflows to check", () => {
    expect(workflowNames).toEqual(["ci.yml", "codeql.yml", "release.yml"]);
  });

  it("pins every action by a full commit SHA with its version beside it", () => {
    const unpinned = workflowNames.flatMap((name) =>
      fs
        .readFileSync(path.join(WORKFLOWS, name), "utf8")
        .split("\n")
        .filter((line) => /^\s*-?\s*uses:/u.test(line))
        .filter((line) => !/uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d/u.test(line))
        .map((line) => `${name}: ${line.trim()}`),
    );
    expect(unpinned).toEqual([]);
  });

  it("checks out without keeping the token", () => {
    const kept = workflowNames.flatMap((name) =>
      Object.entries(readWorkflow(name).jobs).flatMap(([jobName, found]) =>
        found.steps
          .filter((step) => step.uses?.startsWith("actions/checkout@") === true)
          .filter((step) => step.with?.["persist-credentials"] !== false)
          .map(() => `${name} ${jobName}`),
      ),
    );
    expect(kept).toEqual([]);
  });
});

describe("ci.yml", () => {
  it("checks registry signatures right after installing", () => {
    const steps = runs(job(ci, "licenses"));
    expect(steps.indexOf("npm audit signatures")).toBe(
      steps.indexOf("npm ci --ignore-scripts") + 1,
    );
  });
});

describe("release.yml", () => {
  it("runs only on a pushed version tag", () => {
    expect(release.on).toEqual({ push: { tags: ["v[0-9]+.[0-9]+.[0-9]+"] } });
  });

  it("grants nothing at the top, so each job names what it needs", () => {
    expect(release.permissions).toEqual({});
    expect(Object.keys(release.jobs)).toEqual(["verify", "publish", "github-release"]);
  });

  it("checks the tag is on main and matches package.json before anything else", () => {
    const verify = job(release, "verify");
    expect(verify.permissions).toEqual({ contents: "read" });
    expect(verify.steps[0]?.with?.["fetch-depth"]).toBe(0);
    const script = runs(verify).join("\n");
    expect(script).toContain('git merge-base --is-ancestor "${tag_commit}" origin/main');
    expect(script).toContain("^v[0-9]+\\.[0-9]+\\.[0-9]+$");
    expect(script).toContain(
      `test "v$(node -p 'require("./package.json").version')" = "\${GITHUB_REF_NAME}"`,
    );
    expect(runs(verify)).toEqual(
      expect.arrayContaining(["npm audit signatures", "npm run check", "npm run package:check"]),
    );
  });

  it("publishes to npm only after the checks, behind the npm environment, with provenance", () => {
    const publish = job(release, "publish");
    expect(publish.needs).toBe("verify");
    expect(publish.environment).toBe("npm");
    expect(publish.permissions).toEqual({ contents: "read", "id-token": "write" });
    expect(runs(publish)).toContain("npm audit signatures");
    expect(runs(publish).at(-1)).toBe("npm publish --provenance --access public");
  });

  it("builds lomet.mcpb with a SHA-256 file and an attestation, and attaches both", () => {
    const githubRelease = job(release, "github-release");
    expect(githubRelease.needs).toBe("publish");
    expect(githubRelease.permissions).toEqual({
      contents: "write",
      "id-token": "write",
      attestations: "write",
    });
    expect(runs(githubRelease)).toContain("npm run mcpb");
    expect(runs(githubRelease)).toContain("sha256sum lomet.mcpb > lomet.mcpb.sha256");
    const attest = githubRelease.steps.find(
      (step) => step.uses?.startsWith("actions/attest-build-provenance@") === true,
    );
    expect(attest?.with).toEqual({ "subject-path": "dist/lomet.mcpb" });
    expect(runs(githubRelease).at(-1)).toMatch(
      /^gh release create "\$\{GITHUB_REF_NAME\}" dist\/lomet\.mcpb dist\/lomet\.mcpb\.sha256 \\/u,
    );
  });

  it("gives write access to contents in the release job only", () => {
    const writers = Object.entries(release.jobs)
      .filter(([, found]) => found.permissions?.contents === "write")
      .map(([name]) => name);
    expect(writers).toEqual(["github-release"]);
  });
});
