// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Which project a session is in (docs/memory-design.md section 9):
// `--project`, then LOMET_PROJECT, then the deepest project folder that
// holds the working folder. Anything else is unknown, which means Me only.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resolveCurrentProject,
  sessionLayer,
  type CurrentProject,
  type CurrentProjectInputs,
} from "../../../src/memory/current-project.js";
import { createProject, type Project } from "../../../src/memory/projects.js";
import { ME_ONLY } from "../../../src/memory/visible.js";
import { openTestStore, value, type TestStore } from "./write-context.js";

let store: TestStore;
let client: Project;
let teaser: Project;
let wedding: Project;

beforeEach(() => {
  store = openTestStore();
  const make = (name: string, folder: string | null, secret = false): Project =>
    value(createProject(store.context, { name, secret, privateWords: [], folder }));
  client = make("MV Client A", "/work/mv-client-a");
  teaser = make("Teaser", "/work/mv-client-a/teaser");
  wedding = make("Wedding B", "/work/wedding-b", true);
  make("No Folder", null);
});

afterEach(() => {
  store.close();
});

function resolve(inputs: Partial<CurrentProjectInputs>): CurrentProject {
  return value(
    resolveCurrentProject(store.database, {
      flagName: undefined,
      envName: undefined,
      workingFolder: undefined,
      platform: "linux",
      ...inputs,
    }),
  );
}

const UNKNOWN: CurrentProject = {
  kind: "unknown",
  unknownEnvName: null,
  secretOutsideFolder: false,
};

describe("resolveCurrentProject", () => {
  it("finds the project whose folder is the working folder", () => {
    expect(resolve({ workingFolder: "/work/wedding-b" })).toEqual({
      kind: "project",
      project: wedding,
      source: "folder",
    });
  });

  it("finds the project whose folder holds the working folder", () => {
    expect(resolve({ workingFolder: "/work/mv-client-a/footage/day-2" })).toEqual({
      kind: "project",
      project: client,
      source: "folder",
    });
  });

  it("takes the deepest project when one project's folder is inside another's", () => {
    expect(resolve({ workingFolder: "/work/mv-client-a/teaser/cuts" })).toEqual({
      kind: "project",
      project: teaser,
      source: "folder",
    });
    expect(resolve({ workingFolder: "/work/mv-client-a/teaser" }).kind).toBe("project");
  });

  it("does not take a folder whose name only starts like a project's folder", () => {
    expect(resolve({ workingFolder: "/work/mv-client-a-old" })).toEqual(UNKNOWN);
    expect(resolve({ workingFolder: "/work/wedding-b2/photos" })).toEqual(UNKNOWN);
  });

  it("is unknown above every project folder, and without a working folder", () => {
    expect(resolve({ workingFolder: "/work" })).toEqual(UNKNOWN);
    expect(resolve({ workingFolder: "/" })).toEqual(UNKNOWN);
    expect(resolve({})).toEqual(UNKNOWN);
  });

  it("uses the platform's path separator", () => {
    const windows = value(
      createProject(store.context, {
        name: "Win Job",
        secret: false,
        privateWords: [],
        folder: "C:\\Work\\job",
      }),
    );
    expect(resolve({ workingFolder: "C:\\Work\\job\\cuts", platform: "win32" })).toEqual({
      kind: "project",
      project: windows,
      source: "folder",
    });
    expect(resolve({ workingFolder: "C:\\Work\\job-old", platform: "win32" })).toEqual(UNKNOWN);
  });

  it("puts LOMET_PROJECT before the folder, whatever the case of the name", () => {
    expect(resolve({ envName: "teaser", workingFolder: "/work/wedding-b" })).toEqual({
      kind: "project",
      project: teaser,
      source: "env",
    });
  });

  it("means Me only when LOMET_PROJECT names no project, and does not fall back to the folder", () => {
    const current = resolve({ envName: "old-job", workingFolder: "/work/mv-client-a" });
    expect(current).toEqual({
      kind: "unknown",
      unknownEnvName: "old-job",
      secretOutsideFolder: false,
    });
    expect(sessionLayer(current)).toEqual(ME_ONLY);
  });

  it("takes a secret project from LOMET_PROJECT only inside its folder", () => {
    expect(resolve({ envName: "wedding b", workingFolder: "/work/wedding-b/edit" })).toEqual({
      kind: "project",
      project: wedding,
      source: "env",
    });
    const outside = resolve({ envName: "Wedding B", workingFolder: "/work/mv-client-a" });
    expect(outside).toEqual({
      kind: "unknown",
      unknownEnvName: "Wedding B",
      secretOutsideFolder: true,
    });
    expect(sessionLayer(outside)).toEqual(ME_ONLY);
    expect(resolve({ envName: "Wedding B", workingFolder: undefined })).toMatchObject({
      kind: "unknown",
      secretOutsideFolder: true,
    });
  });

  it("refuses --project naming any project outside its folder when every name needs it", () => {
    for (const name of ["Wedding B", "Teaser"]) {
      const outside = resolveCurrentProject(store.database, {
        flagName: name,
        envName: undefined,
        workingFolder: "/work/mv-client-a",
        platform: "linux",
        everyNameNeedsFolder: true,
      });
      expect(outside).toEqual({ kind: "error", error: { kind: "no-such-project", name } });
    }
    expect(
      resolve({
        flagName: "Teaser",
        workingFolder: "/work/mv-client-a/teaser/cuts",
        everyNameNeedsFolder: true,
      }),
    ).toEqual({ kind: "project", project: teaser, source: "flag" });
    expect(resolve({ flagName: "Wedding B", workingFolder: "/work/mv-client-a" })).toMatchObject({
      kind: "project",
      source: "flag",
    });
  });

  it("takes any project from LOMET_PROJECT only inside its folder when every name needs it", () => {
    expect(
      resolve({
        envName: "MV Client A",
        workingFolder: "/work/wedding-b",
        everyNameNeedsFolder: true,
      }),
    ).toEqual({ kind: "unknown", unknownEnvName: "MV Client A", secretOutsideFolder: false });
    expect(
      resolve({ envName: "Wedding B", workingFolder: undefined, everyNameNeedsFolder: true }),
    ).toEqual({ kind: "unknown", unknownEnvName: "Wedding B", secretOutsideFolder: true });
    expect(
      resolve({
        envName: "MV Client A",
        workingFolder: "/work/mv-client-a/footage",
        everyNameNeedsFolder: true,
      }),
    ).toEqual({ kind: "project", project: client, source: "env" });
    // An AI session (MCP, hooks) leaves it out: a project that is not secret is taken anywhere.
    expect(resolve({ envName: "MV Client A", workingFolder: "/work/wedding-b" })).toEqual({
      kind: "project",
      project: client,
      source: "env",
    });
  });

  it("treats an empty LOMET_PROJECT as not set", () => {
    expect(resolve({ envName: "", workingFolder: "/work/wedding-b" })).toEqual({
      kind: "project",
      project: wedding,
      source: "folder",
    });
  });

  it("puts --project before LOMET_PROJECT and the folder", () => {
    expect(
      resolve({ flagName: "Teaser", envName: "Wedding B", workingFolder: "/work/wedding-b" }),
    ).toEqual({ kind: "project", project: teaser, source: "flag" });
  });

  it("refuses a --project name that is no project, even when the folder is one", () => {
    expect(
      resolveCurrentProject(store.database, {
        flagName: "mv client",
        envName: "Wedding B",
        workingFolder: "/work/wedding-b",
        platform: "linux",
      }),
    ).toEqual({ kind: "error", error: { kind: "no-such-project", name: "mv client" } });
  });
});

describe("sessionLayer", () => {
  it("is Me and the project for a known project, and Me only otherwise", () => {
    expect(sessionLayer(resolve({ workingFolder: "/work/wedding-b" }))).toEqual({
      kind: "project",
      projectId: wedding.id,
    });
    expect(sessionLayer(UNKNOWN)).toEqual(ME_ONLY);
  });
});
