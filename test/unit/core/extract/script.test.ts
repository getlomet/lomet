// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

import { describe, expect, it } from "vitest";
import { extractScripts } from "../../../../src/core/extract/script.js";
import { bash, run } from "./helpers.js";

function scripts(markdown: string): { manager: string; name: string; scoped: boolean }[] {
  return run(extractScripts, markdown).map((claim) => ({
    manager: claim.manager,
    name: claim.scriptName,
    scoped: claim.workspaceScoped,
  }));
}

function names(markdown: string): string[] {
  return run(extractScripts, markdown).map((claim) => `${claim.manager}:${claim.scriptName}`);
}

describe("extractScripts", () => {
  it("reads npm run, pnpm run, yarn run and bun run", () => {
    expect(names(bash("npm run build", "pnpm run lint", "yarn run check", "bun run dev"))).toEqual([
      "npm:build",
      "pnpm:lint",
      "yarn:check",
      "bun:dev",
    ]);
  });

  it("maps npm test and npm t to the test script", () => {
    expect(names(bash("npm test", "npm t", "npm tst"))).toEqual([
      "npm:test",
      "npm:test",
      "npm:test",
    ]);
  });

  it("skips npm start, which has a default", () => {
    expect(names(bash("npm start", "pnpm start"))).toEqual([]);
  });

  it("reads pnpm and yarn shorthand script names", () => {
    expect(names(bash("pnpm typecheck", "yarn lint"))).toEqual(["pnpm:typecheck", "yarn:lint"]);
  });

  it("skips pnpm built-in commands", () => {
    expect(
      names(bash("pnpm add -D vitest", "pnpm install", "pnpm why yaml", "pnpm exec tsc")),
    ).toEqual([]);
  });

  it("skips yarn built-in commands", () => {
    expect(names(bash("yarn add react", "yarn install", "yarn why yaml", "yarn"))).toEqual([]);
  });

  it("skips npm commands that are not scripts", () => {
    expect(names(bash("npm install", "npm ci", "npm publish", "npm build"))).toEqual([]);
  });

  it("skips bun <name> unless it is bun run <name>", () => {
    expect(names(bash("bun dev", "bun test", "bun run dev"))).toEqual(["bun:dev"]);
  });

  it("skips bun run on a file", () => {
    expect(names(bash("bun run src/index.ts", "bun run index.ts"))).toEqual([]);
  });

  it("skips npx", () => {
    expect(names(bash("npx vitest run"))).toEqual([]);
  });

  it("skips pnpm dlx", () => {
    expect(names(bash("pnpm dlx create-thing app"))).toEqual([]);
  });

  it("skips yarn dlx", () => {
    expect(names(bash("yarn dlx create-thing app"))).toEqual([]);
  });

  it("skips bunx", () => {
    expect(names(bash("bunx some-tool"))).toEqual([]);
  });

  it("skips global installs", () => {
    expect(
      names(
        bash(
          "npm install -g some-cli",
          "pnpm add --global x",
          "npm i --location=global x",
          "npm i --location global x",
          "yarn global add x",
        ),
      ),
    ).toEqual([]);
  });

  for (const flags of [
    "--filter web",
    "--filter=web",
    "-F web",
    "-r",
    "--recursive",
    "-w",
    "--workspace web",
    "-C packages/web",
    "--dir packages/web",
    "--prefix packages/web",
    "--cwd packages/web",
  ]) {
    it(`marks a command with ${flags} as workspace-scoped`, () => {
      expect(scripts(bash(`pnpm ${flags} run build`))).toEqual([
        { manager: "pnpm", name: "build", scoped: true },
      ]);
    });
  }

  it("marks npm -w after the script name as workspace-scoped", () => {
    expect(scripts(bash("npm run build -w web"))).toEqual([
      { manager: "npm", name: "build", scoped: true },
    ]);
  });

  it("does not read flags after -- as workspace flags", () => {
    expect(scripts(bash("npm run build -- -w"))).toEqual([
      { manager: "npm", name: "build", scoped: false },
    ]);
  });

  it("marks yarn workspace <name> <script> as workspace-scoped", () => {
    expect(scripts(bash("yarn workspace web build", "yarn workspace web add x"))).toEqual([
      { manager: "yarn", name: "build", scoped: true },
    ]);
  });

  it("marks yarn workspaces foreach run as workspace-scoped", () => {
    expect(scripts(bash("yarn workspaces foreach run test", "yarn workspaces list"))).toEqual([
      { manager: "yarn", name: "test", scoped: true },
    ]);
  });

  it("marks a script run after cd as workspace-scoped", () => {
    expect(scripts(bash("cd web && npm run dev"))).toEqual([
      { manager: "npm", name: "dev", scoped: true },
    ]);
  });

  it("skips placeholder script names", () => {
    expect(names(bash("npm run <script>", "pnpm run $NAME", "npm run ..."))).toEqual([]);
  });

  it("reads scripts from inline code", () => {
    expect(names("Run `pnpm run build` first.")).toEqual(["pnpm:build"]);
  });

  it("reads several commands on one line", () => {
    expect(names(bash("pnpm lint && pnpm test"))).toEqual(["pnpm:lint", "pnpm:test"]);
  });

  it("keeps the command line as the claim text", () => {
    const [claim] = run(extractScripts, bash("$ npm run build"));
    expect(claim?.text).toBe("npm run build");
    expect(claim?.location).toEqual({ file: "AGENTS.md", line: 2 });
  });

  it("skips npm run with no script name", () => {
    expect(names(bash("npm run"))).toEqual([]);
  });

  it("consumes the value of a value flag before the subcommand", () => {
    expect(names(bash("pnpm --reporter silent build"))).toEqual(["pnpm:build"]);
  });
});

describe("extractScripts with directory-scoped commands", () => {
  const scopedFlags = (markdown: string): boolean[] =>
    run(extractScripts, markdown).map((claim) => claim.workspaceScoped);

  it("marks a script after a cd line earlier in the same fenced block as workspace-scoped", () => {
    expect(scopedFlags(bash("pnpm install", "cd apps/site", "pnpm dev", "pnpm lint"))).toEqual([
      true,
      true,
    ]);
  });

  it("marks a script after a pushd line earlier in the same fenced block as workspace-scoped", () => {
    expect(scopedFlags(bash("pushd tools/gen", "npm run gen"))).toEqual([true]);
  });

  it("does not mark a script before the cd line", () => {
    expect(scopedFlags(bash("pnpm build", "cd apps/site", "pnpm dev"))).toEqual([false, true]);
  });

  it("does not carry a cd into the next fenced block", () => {
    expect(scopedFlags(`${bash("cd apps/site", "pnpm dev")}\n\n${bash("pnpm lint")}`)).toEqual([
      true,
      false,
    ]);
  });

  it("marks scripts after a prose hint naming a package directory", () => {
    const markdown = `Run these from within a package directory:\n\n${bash("pnpm dev", "pnpm test")}`;
    expect(scopedFlags(markdown)).toEqual([true, true]);
  });

  it("marks scripts after a comment hint in the fenced block", () => {
    expect(scopedFlags(bash("# From the project directory", "pnpm storybook"))).toEqual([true]);
  });

  it("marks scripts under a heading that names a path", () => {
    expect(scopedFlags("## `apps/site`\n\nStart it with `pnpm dev`.")).toEqual([true]);
  });

  it("marks an inline script whose own sentence names a package directory", () => {
    expect(scopedFlags("Run `pnpm dev` inside the site package.")).toEqual([true]);
  });

  it("checks a script whose comment says it runs from the repo root", () => {
    expect(scopedFlags(bash("pnpm build:docker  # from repo root"))).toEqual([false]);
  });

  it("checks a script after prose that says to run from the root", () => {
    expect(scopedFlags(`Run these from the root:\n\n${bash("pnpm lint")}`)).toEqual([false]);
  });
});
