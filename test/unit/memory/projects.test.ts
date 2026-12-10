// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Projects (docs/memory-design.md section 9): making one writes the row and
// a `project_create` op together, private words are cleaned and checked, a
// secret project keeps no word but its name, and `lomet undo` refuses a
// project op.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { newestUserUndoable } from "../../../src/cli/card-queries.js";
import { listAutoEdits, undo } from "../../../src/memory/ops.js";
import { EVERY_LAYER } from "../../../src/memory/reach.js";
import {
  cleanProjectText,
  createProject,
  findProjectByFolder,
  findProjectByName,
  listProjects,
  parsePrivateWords,
  type NewProject,
} from "../../../src/memory/projects.js";
import { remember } from "../../../src/memory/remember.js";
import { openTestStore, typed, value, type TestStore, LIBRARY_UNDO } from "./write-context.js";

let store: TestStore;

beforeEach(() => {
  store = openTestStore();
});

afterEach(() => {
  store.close();
});

function project(overrides: Partial<NewProject> = {}): NewProject {
  return {
    name: "MV Client A",
    secret: false,
    privateWords: [],
    folder: "/work/mv-client-a",
    ...overrides,
  };
}

describe("parsePrivateWords", () => {
  it("splits on commas, trims, and drops empty words", () => {
    expect(parsePrivateWords(" Client A ,Somchai,, ABC Studio ,")).toEqual({
      kind: "ok",
      value: ["Client A", "Somchai", "ABC Studio"],
    });
  });

  it("gives no words for an empty or blank answer", () => {
    expect(parsePrivateWords("")).toEqual({ kind: "ok", value: [] });
    expect(parsePrivateWords("  , ,")).toEqual({ kind: "ok", value: [] });
  });

  it("keeps one of words that differ only in case, the first as typed", () => {
    expect(parsePrivateWords("Somchai, SOMCHAI, somchai, Ploy")).toEqual({
      kind: "ok",
      value: ["Somchai", "Ploy"],
    });
  });

  it("refuses a word of one character and names it", () => {
    expect(parsePrivateWords("Somchai, a")).toEqual({
      kind: "error",
      error: { kind: "private-word-too-short", word: "a" },
    });
  });

  it("counts characters, so one emoji is too short and two Thai letters are not", () => {
    expect(parsePrivateWords("😀").kind).toBe("error");
    expect(parsePrivateWords("ชา")).toEqual({ kind: "ok", value: ["ชา"] });
  });

  it("takes control and invisible characters out of a word", () => {
    expect(parsePrivateWords("So\u001b[31mmchai​")).toEqual({
      kind: "ok",
      value: ["Somchai"],
    });
    expect(cleanProjectText("  MV\u0007 Client A‮ ")).toBe("MV Client A");
  });
});

describe("createProject", () => {
  it("stores the project with its name first among the private words", () => {
    const made = value(
      createProject(
        store.context,
        project({ privateWords: ["Client A", "Somchai", "ABC Studio"] }),
      ),
    );

    expect(made).toEqual({
      id: made.id,
      name: "MV Client A",
      secret: false,
      privateTerms: ["MV Client A", "Client A", "Somchai", "ABC Studio"],
      folder: "/work/mv-client-a",
      createdAt: store.isoNow(),
      updatedAt: store.isoNow(),
    });
    expect(listProjects(store.database)).toEqual([made]);
  });

  it("does not store the name twice when it is also typed as a private word", () => {
    const made = value(
      createProject(store.context, project({ privateWords: ["mv client a", "Somchai"] })),
    );
    expect(made.privateTerms).toEqual(["MV Client A", "Somchai"]);
  });

  it("keeps no private word but the name for a secret project", () => {
    const made = value(
      createProject(
        store.context,
        project({ name: "Wedding B", secret: true, privateWords: ["Ploy", "Somchai"] }),
      ),
    );
    expect(made).toMatchObject({ secret: true, privateTerms: ["Wedding B"] });
    expect(store.database.get("SELECT secret, private_terms FROM projects")).toEqual({
      secret: 1,
      private_terms: '["Wedding B"]',
    });
  });

  it("writes a project_create op by the user, with the project as its payload", () => {
    const made = value(createProject(store.context, project()));

    expect(
      store.database.all("SELECT actor, type, fact_id, before_json, after_json, undoes FROM ops"),
    ).toEqual([
      {
        actor: "user",
        type: "project_create",
        fact_id: null,
        before_json: null,
        after_json: JSON.stringify(made),
        undoes: null,
      },
    ]);
  });

  it("refuses an empty name and writes nothing", () => {
    expect(createProject(store.context, project({ name: " ​ " }))).toEqual({
      kind: "error",
      error: { kind: "empty-name" },
    });
    expect(store.count("SELECT count(*) AS n FROM projects")).toBe(0);
    expect(store.count("SELECT count(*) AS n FROM ops")).toBe(0);
  });

  it("refuses a name another project has, whatever the case", () => {
    value(createProject(store.context, project()));

    expect(
      createProject(store.context, project({ name: "mv client a", folder: "/work/other" })),
    ).toEqual({ kind: "error", error: { kind: "name-taken", name: "MV Client A" } });
    expect(store.count("SELECT count(*) AS n FROM projects")).toBe(1);
    expect(store.count("SELECT count(*) AS n FROM ops")).toBe(1);
  });

  it("refuses a folder that already belongs to a project, before it looks at the name", () => {
    const first = value(createProject(store.context, project()));

    expect(createProject(store.context, project())).toEqual({
      kind: "error",
      error: { kind: "folder-taken", project: first },
    });
    expect(createProject(store.context, project({ name: "Other" }))).toEqual({
      kind: "error",
      error: { kind: "folder-taken", project: first },
    });
  });

  it("lets a folder inside a project's folder be a project of its own", () => {
    value(createProject(store.context, project()));
    const inner = value(
      createProject(store.context, project({ name: "Teaser", folder: "/work/mv-client-a/teaser" })),
    );
    expect(findProjectByFolder(store.database, "/work/mv-client-a/teaser")).toEqual(inner);
    expect(findProjectByFolder(store.database, "/work/mv-client-a/teaser/cuts")).toBeUndefined();
  });

  it("allows projects without a folder", () => {
    value(createProject(store.context, project({ name: "One", folder: null })));
    value(createProject(store.context, project({ name: "Two", folder: null })));
    expect(listProjects(store.database).map((made) => made.folder)).toEqual([null, null]);
  });

  it("reports a store error as a value", () => {
    const made = createProject(
      {
        ...store.context,
        database: {
          ...store.database,
          writeTransaction: () => ({
            kind: "error",
            error: { kind: "sqlite-error", errcode: 5, errstr: "busy", message: "busy" },
          }),
        },
      },
      project(),
    );
    expect(made).toMatchObject({ kind: "error", error: { kind: "store" } });
  });
});

describe("finding and listing projects", () => {
  it("lists projects by name, whatever the case", () => {
    for (const [name, folder] of [
      ["wedding B", "/w"],
      ["MV Client A", "/m"],
      ["Reel Coffee Shop", "/r"],
    ] as const) {
      value(createProject(store.context, project({ name, folder })));
    }
    expect(listProjects(store.database).map((made) => made.name)).toEqual([
      "MV Client A",
      "Reel Coffee Shop",
      "wedding B",
    ]);
  });

  it("finds a project by name whatever the case, and not by part of a name", () => {
    const made = value(createProject(store.context, project()));
    expect(findProjectByName(store.database, "mv CLIENT a")).toEqual(made);
    expect(findProjectByName(store.database, "  MV Client A  ")).toEqual(made);
    expect(findProjectByName(store.database, "mv client")).toBeUndefined();
    // A LIKE pattern is only text here.
    expect(findProjectByName(store.database, "MV%")).toBeUndefined();
  });
});

describe("a project op and undo", () => {
  it("is refused as not undoable, and changes nothing", () => {
    const made = value(createProject(store.context, project()));
    const opId = store.database.get("SELECT id FROM ops WHERE type = 'project_create'")?.id;
    if (typeof opId !== "string") throw new Error("no project_create op");

    expect(undo(store.context, opId, LIBRARY_UNDO)).toEqual({
      kind: "error",
      error: { kind: "not-undoable", type: "project_create" },
    });
    expect(listProjects(store.database)).toEqual([made]);
    expect(store.count("SELECT count(*) AS n FROM ops")).toBe(1);
  });

  it("refuses a project_update op the same way", () => {
    store.write(
      `INSERT INTO ops (id, at, actor, type, before_json, after_json)
       VALUES ('01PROJECTUPDATE', ?, 'user', 'project_update', '{}', '{}')`,
      [store.isoNow()],
    );
    expect(undo(store.context, "01PROJECTUPDATE", LIBRARY_UNDO)).toEqual({
      kind: "error",
      error: { kind: "not-undoable", type: "project_update" },
    });
  });

  it("is passed over by undo without an id, which takes the newest card change", () => {
    const { factId } = value(remember(store.context, typed("We deploy on Fridays")));
    value(createProject(store.context, project()));

    const newest = newestUserUndoable(store.database, EVERY_LAYER);

    expect(
      store.database.get("SELECT type, fact_id FROM ops WHERE id = ?", [newest ?? ""]),
    ).toEqual({ type: "remember", fact_id: factId });
  });

  it("is never listed as a change that can be undone", () => {
    store.write(
      `INSERT INTO ops (id, at, actor, type, before_json, after_json)
       VALUES ('01SYSTEMPROJECT', ?, 'system', 'project_update', '{}', '{}')`,
      [store.isoNow()],
    );
    expect(listAutoEdits(store.database)).toMatchObject([
      { opId: "01SYSTEMPROJECT", type: "project_update", undoable: false },
    ]);
  });
});
