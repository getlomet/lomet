// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// The two layers at the MCP boundary (docs/memory-design.md section 9).
// Every reply is checked as the exact bytes the server would write: a
// session in project A gets Me and A, a Me-only session gets Me, and no
// reply of any tool carries the text or the id of another project's card.
// A secret project's card leaves the server only inside that project.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProject } from "../../../src/memory/projects.js";
import { remember } from "../../../src/memory/remember.js";
import { ME_ONLY, type SessionLayer } from "../../../src/memory/visible.js";
import { recordPrompt, typed, value } from "../memory/write-context.js";
import { isToolError, openHarness, savedId, toolText, type Harness } from "./harness.js";

const NOT_FOUND = "No current card has that id. Call brain_recall to find card ids.";
const MISSING = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

interface World {
  readonly inA: SessionLayer;
  readonly inSecret: SessionLayer;
  readonly projectA: string;
  readonly projectB: string;
  readonly secretProject: string;
  readonly me: string;
  readonly a: string;
  readonly b: string;
  readonly secret: string;
}

let harness: Harness;
let layer: SessionLayer;
/** Set to make the session one whose LOMET_PROJECT names no project. */
let variableUnknown: boolean;
let world: World;

beforeEach(() => {
  layer = ME_ONLY;
  variableUnknown = false;
  harness = openHarness({
    session: () =>
      variableUnknown
        ? { kind: "project-variable-unknown", name: "old-job" }
        : { kind: "layer", layer },
  });
  const { store } = harness;
  const project = (name: string, secret = false): string =>
    value(createProject(store.context, { name, secret, privateWords: [], folder: `/work/${name}` }))
      .id;
  const projectA = project("MV Client A");
  const projectB = project("Reel Coffee Shop");
  const secretProject = project("Wedding B", true);
  const card = (text: string, projectId: string | null): string =>
    value(remember(store.context, typed(text, { projectId }))).factId;
  world = {
    inA: { kind: "project", projectId: projectA },
    inSecret: { kind: "project", projectId: secretProject },
    projectA,
    projectB,
    secretProject,
    me: card("The invoice template is CANARY-ME-11aa", null),
    a: card("The invoice for client A is CANARY-A-22bb", projectA),
    b: card("The invoice for the coffee shop is CANARY-B-33cc", projectB),
    secret: card("The invoice for the wedding is CANARY-SECRET-44dd", secretProject),
  };
});

afterEach(() => {
  harness.close();
});

/** The exact reply line of a tools/call, with a fixed request id so two replies can be compared. */
function raw(name: string, args: Record<string, unknown>): string {
  const reply = harness.sendRaw(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  );
  if (reply === undefined) throw new Error(`no reply to ${name}`);
  return reply;
}

/** What must never be in a reply to a session outside project B and the secret project. */
function foreign(): readonly string[] {
  return ["CANARY-B-33cc", "CANARY-SECRET-44dd", world.b, world.secret];
}

function expectNone(reply: string, forbidden: readonly string[]): void {
  for (const text of forbidden) expect(reply).not.toContain(text);
}

describe("brain_recall", () => {
  it("returns Me cards only to a Me-only session, with no scope given", () => {
    const reply = raw("brain_recall", { query: "invoice" });

    expect(reply).toContain("CANARY-ME-11aa");
    expectNone(reply, [...foreign(), "CANARY-A-22bb", world.a]);
  });

  it("returns Me and project A to a session in A, and nothing of the others", () => {
    layer = world.inA;

    const reply = raw("brain_recall", { query: "invoice" });

    expect(reply).toContain("CANARY-ME-11aa");
    expect(reply).toContain("CANARY-A-22bb");
    expectNone(reply, foreign());
  });

  it("does not reach another project through a scope or a query that names it", () => {
    layer = world.inA;
    for (const args of [
      { query: "invoice coffee shop wedding", scope: "global" },
      { query: "CANARY-B-33cc CANARY-SECRET-44dd", scope: "Reel Coffee Shop" },
      { query: "wedding", budget_tokens: 8000 },
    ]) {
      expectNone(raw("brain_recall", args), foreign());
    }
  });

  it("returns a secret project's card inside that project only", () => {
    layer = world.inSecret;
    expect(raw("brain_recall", { query: "invoice wedding" })).toContain("CANARY-SECRET-44dd");

    layer = ME_ONLY;
    expect(raw("brain_recall", { query: "invoice wedding" })).not.toContain("CANARY-SECRET-44dd");
  });

  it("does not say that cards of another project were left out", () => {
    expect(raw("brain_recall", { query: "invoice" })).not.toContain("did not fit");
  });
});

describe("a card id from another layer", () => {
  it("is not found by brain_expand, with the same bytes as a missing id", () => {
    layer = world.inA;
    const missing = raw("brain_expand", { id: MISSING });

    expect(toolText(JSON.parse(missing))).toBe(NOT_FOUND);
    expect(raw("brain_expand", { id: world.b })).toBe(missing);
    expect(raw("brain_expand", { id: world.secret })).toBe(missing);
    expect(raw("brain_expand", { id: world.a })).toContain("CANARY-A-22bb");

    layer = ME_ONLY;
    expect(raw("brain_expand", { id: world.a })).toBe(missing);
    expect(raw("brain_expand", { id: world.me })).toContain("CANARY-ME-11aa");
  });

  it("is not found by brain_correct, and nothing is written", () => {
    layer = world.inA;
    const cardsBefore = harness.store.count("SELECT count(*) AS n FROM facts");
    const correction = { text: "The invoice is now monthly", origin: "user_stated" };
    const missing = raw("brain_correct", { id: MISSING, ...correction });

    expect(toolText(JSON.parse(missing))).toBe(NOT_FOUND);
    expect(raw("brain_correct", { id: world.b, ...correction })).toBe(missing);
    expect(raw("brain_correct", { id: world.secret, ...correction })).toBe(missing);
    expect(harness.store.count("SELECT count(*) AS n FROM facts")).toBe(cardsBefore);
  });

  it("is not found by brain_forget, and the card stays in use", () => {
    layer = world.inA;
    const missing = raw("brain_forget", { id: MISSING });

    expect(toolText(JSON.parse(missing))).toBe(NOT_FOUND);
    expect(raw("brain_forget", { id: world.b })).toBe(missing);
    expect(raw("brain_forget", { id: world.secret })).toBe(missing);
    expect(harness.store.fact(world.b).status).toBe("current");
    expect(harness.store.fact(world.secret).status).toBe("current");
    expect(harness.afterWrites()).toBe(0);
  });

  it("records no use of a card it did not hand out", () => {
    layer = world.inA;
    raw("brain_expand", { id: world.b });
    raw("brain_expand", { id: world.secret });
    raw("brain_recall", { query: "invoice" });

    expect(
      harness.store.database.all(
        "SELECT DISTINCT fact_id, card_project_id, session_project_id FROM fact_uses ORDER BY fact_id",
      ),
    ).toEqual(
      [
        { fact_id: world.me, card_project_id: null, session_project_id: world.projectA },
        { fact_id: world.a, card_project_id: world.projectA, session_project_id: world.projectA },
      ].sort((first, second) => (first.fact_id < second.fact_id ? -1 : 1)),
    );
  });
});

describe("what an AI client writes", () => {
  it("goes to the session's project", () => {
    layer = world.inA;
    recordPrompt(harness.store, "note that client A pays within 30 days", world.projectA);

    const reply = harness.call("brain_remember", {
      text: "client A pays within 30 days",
      origin: "user_stated",
      quote: "client A pays within 30 days",
    });

    expect(harness.store.fact(savedId(reply)).projectId).toBe(world.projectA);
    layer = ME_ONLY;
    expect(raw("brain_recall", { query: "pays within 30 days" })).not.toContain("30 days");
  });

  it("goes to Me in a Me-only session", () => {
    recordPrompt(harness.store, "remember that I bill in baht");

    const reply = harness.call("brain_remember", {
      text: "I bill in baht",
      origin: "user_stated",
      quote: "I bill in baht",
    });

    expect(harness.store.fact(savedId(reply)).projectId).toBeNull();
  });

  it("tells the AI that a card saved in a project stays in that project", () => {
    layer = world.inA;
    const reply = harness.call("brain_remember", { text: "Client A uses Figma", origin: "file" });
    expect(toolText(reply)).toBe(
      "Saved in this project for the user to review. It is not used until the user approves it, and you will not see it before then.",
    );

    const stated = harness.call("brain_remember", {
      text: "Client A uses Sketch",
      origin: "user_stated",
    });
    expect(toolText(stated)).toBe(
      `Saved as card ${savedId(stated)} in this project. It is marked unconfirmed until the user confirms it.`,
    );
  });

  it("tells the AI that a card saved outside any project went to Me, which every project shares", () => {
    // A session whose folder is in no project is a Me-only session.
    const reply = harness.call("brain_remember", {
      text: "The wedding venue is the river hotel",
      origin: "user_stated",
    });
    expect(toolText(reply)).toBe(
      `Saved as card ${savedId(reply)} in Me, which every project shares. It is marked unconfirmed until the user confirms it.`,
    );
    expect(toolText(harness.call("brain_remember", { text: "Likes tea", origin: "web" }))).toBe(
      "Saved in Me for the user to review. It is not used until the user approves it, and you will not see it before then.",
    );
  });

  it("tells the AI which layer a correction was saved in", () => {
    layer = world.inA;
    const inProject = harness.call("brain_correct", {
      id: world.a,
      text: "The invoice for client A is monthly",
      origin: "ai_inferred",
    });
    expect(toolText(inProject)).toBe(
      `Saved in this project for the user to review. Card ${world.a} stays in use until the user approves the change.`,
    );

    layer = ME_ONLY;
    const inMe = harness.call("brain_correct", {
      id: world.me,
      text: "The invoice template is v2",
      origin: "user_stated",
    });
    expect(toolText(inMe)).toBe(
      `Saved in Me for the user to review. Card ${world.me} stays in use until the user approves the change.`,
    );
  });

  it("does not replace or name another project's card with the same text", () => {
    layer = world.inA;
    recordPrompt(harness.store, "The invoice for the coffee shop is CANARY-B-33cc", world.projectA);

    const reply = raw("brain_remember", {
      text: "The invoice for the coffee shop is CANARY-B-33cc",
      origin: "user_stated",
      quote: "The invoice for the coffee shop is CANARY-B-33cc",
    });

    expect(reply).not.toContain(world.b);
    expect(reply).not.toContain("replaces");
    expect(harness.store.fact(world.b).status).toBe("current");
  });

  it("says that a corrected Me card was kept, when the session is in a project", () => {
    layer = world.inA;
    recordPrompt(
      harness.store,
      "for this client the invoice template is the long one",
      world.projectA,
    );

    const reply = harness.call("brain_correct", {
      id: world.me,
      text: "the invoice template is the long one",
      origin: "user_stated",
      quote: "the invoice template is the long one",
    });

    const id = String(
      harness.store.database.get("SELECT id FROM facts ORDER BY id DESC LIMIT 1")?.id,
    );
    expect(toolText(reply)).toBe(
      `Saved as card ${id} in this project. Card ${world.me} belongs to Me, which every project shares, so it was not replaced.`,
    );
    expect(harness.store.fact(id).projectId).toBe(world.projectA);
    expect(harness.store.fact(world.me).status).toBe("current");
  });

  it("says the same for a correction that waits for the user", () => {
    layer = world.inA;

    const reply = harness.call("brain_correct", {
      id: world.me,
      text: "the invoice template is the short one",
    });

    expect(toolText(reply)).toBe(
      `Saved in this project for the user to review. Card ${world.me} belongs to Me, which every project shares, so it stays in use.`,
    );
    expect(
      harness.store.database.get(
        "SELECT status, project_id, corrects_id FROM facts ORDER BY id DESC LIMIT 1",
      ),
    ).toEqual({ status: "pending", project_id: world.projectA, corrects_id: null });
  });

  it("still replaces a card of the session's own project", () => {
    layer = world.inA;
    recordPrompt(harness.store, "The invoice for client A is quarterly now", world.projectA);

    const reply = harness.call("brain_correct", {
      id: world.a,
      text: "The invoice for client A is quarterly now",
      origin: "user_stated",
      quote: "The invoice for client A is quarterly now",
    });

    expect(toolText(reply)).toBe(
      `Saved as card ${savedId(reply)} in this project. It replaces card ${world.a}.`,
    );
  });
});

describe("the quote check", () => {
  const UNCONFIRMED = "It is marked unconfirmed until the user confirms it.";
  const QUOTE = "the wedding venue is the river house";

  function rememberQuoted(): string {
    return toolText(
      harness.call("brain_remember", { text: QUOTE, origin: "user_stated", quote: QUOTE }),
    );
  }

  it("is not vouched for by a prompt typed in another project, secret or not", () => {
    for (const typedIn of [world.projectB, world.secretProject]) {
      harness.store.write("DELETE FROM recent_prompts");
      recordPrompt(harness.store, `remember that ${QUOTE}`, typedIn);
      for (const session of [ME_ONLY, world.inA]) {
        layer = session;
        expect(rememberQuoted()).toContain(UNCONFIRMED);
      }
    }
  });

  it("is vouched for by a prompt typed in the card's own layer", () => {
    recordPrompt(harness.store, `remember that ${QUOTE}`, world.projectA);
    layer = world.inA;
    expect(rememberQuoted()).not.toContain(UNCONFIRMED);

    recordPrompt(harness.store, `remember that ${QUOTE}`, null);
    layer = ME_ONLY;
    expect(rememberQuoted()).not.toContain(UNCONFIRMED);
  });

  it("does not take a Me prompt for a project card", () => {
    recordPrompt(harness.store, `remember that ${QUOTE}`, null);
    layer = world.inA;
    expect(rememberQuoted()).toContain(UNCONFIRMED);
  });
});

describe("a session whose LOMET_PROJECT names no project", () => {
  const REFUSED =
    'LOMET_PROJECT is set to "old-job", but there\'s no project with that name. Nothing was saved, so the card did not go to Me. Ask the user to fix the name; lomet project list shows the names.';

  it("saves nothing with brain_remember or brain_correct", () => {
    variableUnknown = true;
    const cardsBefore = harness.store.count("SELECT count(*) AS n FROM facts");
    const opsBefore = harness.store.count("SELECT count(*) AS n FROM ops");

    const remembered = harness.call("brain_remember", { text: "We ship on Fridays" });
    const corrected = harness.call("brain_correct", { id: world.me, text: "We ship on Mondays" });

    expect(toolText(remembered)).toBe(REFUSED);
    expect(isToolError(remembered)).toBe(true);
    expect(toolText(corrected)).toBe(REFUSED);
    expect(isToolError(corrected)).toBe(true);
    expect(harness.store.count("SELECT count(*) AS n FROM facts")).toBe(cardsBefore);
    expect(harness.store.count("SELECT count(*) AS n FROM ops")).toBe(opsBefore);
    expect(harness.afterWrites()).toBe(0);
  });

  it("pauses nothing with brain_forget", () => {
    variableUnknown = true;
    const opsBefore = harness.store.count("SELECT count(*) AS n FROM ops");

    const forgotten = harness.call("brain_forget", { id: world.me });

    expect(toolText(forgotten)).toBe(REFUSED);
    expect(isToolError(forgotten)).toBe(true);
    expect(harness.store.fact(world.me).status).toBe("current");
    expect(harness.store.count("SELECT count(*) AS n FROM ops")).toBe(opsBefore);
    expect(harness.afterWrites()).toBe(0);
  });

  it("still reads Me only", () => {
    variableUnknown = true;
    const reply = raw("brain_recall", { query: "invoice" });

    expect(reply).toContain("CANARY-ME-11aa");
    expectNone(reply, [...foreign(), "CANARY-A-22bb", world.a]);
  });
});

describe("brain_forget of a Me card", () => {
  it("is not found from a project session, with the same bytes as a missing id, and the card stays in use", () => {
    layer = world.inA;
    const missing = raw("brain_forget", { id: MISSING });

    expect(raw("brain_forget", { id: world.me })).toBe(missing);
    expect(harness.store.fact(world.me).status).toBe("current");
    expect(harness.afterWrites()).toBe(0);
  });

  it("pauses the card from a Me-only session", () => {
    expect(toolText(harness.call("brain_forget", { id: world.me }))).toContain(world.me);
    expect(harness.store.fact(world.me).status).toBe("paused");
  });

  it("still pauses the session's own project card", () => {
    layer = world.inA;
    harness.call("brain_forget", { id: world.a });
    expect(harness.store.fact(world.a).status).toBe("paused");
  });
});
