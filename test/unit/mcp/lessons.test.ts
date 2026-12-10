// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// brain_propose_lesson over MCP (docs/memory-design.md section 10): the
// tool results word for word, a lesson that never reaches the AI
// until a person approves it, and no word about other layers.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BrainSession } from "../../../src/memory/brain.js";
import { approveLesson, makeProjectSecret, pendingLessonIds } from "../../../src/memory/lessons.js";
import { createProject, findProjectByName } from "../../../src/memory/projects.js";
import { remember } from "../../../src/memory/remember.js";
import { ME_ONLY } from "../../../src/memory/visible.js";
import { mcpInstructions } from "../../../src/messages.js";
import { typed, value } from "../memory/write-context.js";
import { openHarness, type Harness } from "./harness.js";

let harness: Harness;
let session: BrainSession;
let inA: BrainSession;
let inSecret: BrainSession;
let a1: string;
let s1: string;
let otherProjectCard: string;

const WAITING =
  "This lesson is waiting for the user to review. Nothing has been added to Me yet. Tell them to run lomet review.";

beforeEach(() => {
  harness = openHarness({ session: () => session });
  const { store } = harness;
  const project = (name: string, secret = false): string =>
    value(
      createProject(store.context, {
        name,
        secret,
        privateWords: ["Somchai"],
        folder: `/work/${name}`,
      }),
    ).id;
  const projectA = project("MV Client A");
  const projectB = project("Reel Coffee Shop");
  const secret = project("Wedding B", true);
  const card = (text: string, projectId: string | null): string =>
    value(remember(store.context, typed(text, { projectId }))).factId;
  a1 = card("Cut on the downbeat of the Client A chorus", projectA);
  s1 = card("The wedding cut starts on the vows", secret);
  otherProjectCard = card("The coffee shop reel is 30 seconds", projectB);
  inA = { kind: "layer", layer: { kind: "project", projectId: projectA } };
  inSecret = { kind: "layer", layer: { kind: "project", projectId: secret } };
  session = inA;
});

afterEach(() => {
  harness.close();
});

function text(reply: unknown): { readonly text: string; readonly isError: boolean } {
  const result = (reply as { result: { content: [{ text: string }]; isError: boolean } }).result;
  return { text: result.content[0].text, isError: result.isError };
}

function propose(args: Record<string, unknown>): {
  readonly text: string;
  readonly isError: boolean;
} {
  return text(harness.call("brain_propose_lesson", args));
}

const LESSON = { text: "Cut on the first downbeat, not the intro.", source_ids: [] as string[] };

describe("brain_propose_lesson", () => {
  it("says the lesson waits for the user, and never returns its id", () => {
    const reply = propose({ ...LESSON, source_ids: [a1], left_out: ["client names"] });
    expect(reply).toEqual({ text: WAITING, isError: false });
    const [id] = pendingLessonIds(harness.store.database);
    expect(reply.text).not.toContain(id ?? "none");
  });

  it("says a new source was added when the same lesson is already waiting", () => {
    propose({ ...LESSON, source_ids: [a1] });
    expect(propose({ ...LESSON, source_ids: [a1] })).toEqual({
      text: "This lesson is already waiting for review, and a new source was added. Nothing has been added to Me yet. Tell them to run lomet review.",
      isError: false,
    });
  });

  it("keeps the lesson out of recall until a person approves it", () => {
    propose({ ...LESSON, text: "Zebra cuts land on the downbeat", source_ids: [a1] });
    expect(text(harness.call("brain_recall", { query: "zebra downbeat" })).text).not.toContain(
      "Zebra",
    );
    const [id] = pendingLessonIds(harness.store.database);
    value(approveLesson(harness.store.context, id ?? ""));
    expect(text(harness.call("brain_recall", { query: "zebra downbeat" })).text).toContain(
      "Zebra cuts land on the downbeat",
    );
  });

  it("never says where a lesson kept in Me came from, once its project is secret", () => {
    propose({ ...LESSON, text: "Zebra cuts land on the downbeat", source_ids: [a1] });
    const [id = ""] = pendingLessonIds(harness.store.database);
    value(approveLesson(harness.store.context, id));
    const projectA = findProjectByName(harness.store.database, "MV Client A")?.id ?? "";
    value(makeProjectSecret(harness.store.context, projectA, "keep", [id]));
    expect(harness.store.count("SELECT count(*) AS n FROM lessons_kept_from")).toBe(1);

    for (const where of [{ kind: "layer", layer: ME_ONLY } as const, inA]) {
      session = where;
      const replies = [
        text(harness.call("brain_recall", { query: "zebra downbeat" })).text,
        text(harness.call("brain_expand", { id })).text,
      ];
      expect(replies[0]).toContain("Zebra cuts land on the downbeat");
      for (const reply of replies) {
        expect(reply).not.toContain("MV Client A");
        expect(reply).not.toContain(projectA);
      }
    }
  });

  it("refuses from a secret project with its exact words", () => {
    session = inSecret;
    expect(propose({ ...LESSON, source_ids: [s1] })).toEqual({
      text: "This project is secret, so its lessons stay here. Nothing was sent to Me.",
      isError: true,
    });
  });

  it("refuses from a session in no project", () => {
    session = { kind: "layer", layer: ME_ONLY };
    expect(propose({ ...LESSON, source_ids: [a1] })).toEqual({
      text: "There's no current project, so no project lesson was sent to Me. Ask the user to pick a project; lomet project list shows the names.",
      isError: true,
    });
  });

  it("refuses when LOMET_PROJECT names no project", () => {
    session = { kind: "project-variable-unknown", name: "old-job" };
    expect(propose({ ...LESSON, source_ids: [a1] }).text).toBe(
      'LOMET_PROJECT is set to "old-job", but there\'s no project with that name. Nothing was saved, so the card did not go to Me. Ask the user to fix the name; lomet project list shows the names.',
    );
  });

  it("answers a card of another project exactly as a missing one", () => {
    const foreign = harness.sendRaw(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "brain_propose_lesson",
          arguments: { ...LESSON, source_ids: [otherProjectCard] },
        },
      }),
    );
    const missing = harness.sendRaw(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "brain_propose_lesson",
          arguments: { ...LESSON, source_ids: ["01ZZZZZZZZZZZZZZZZZZZZZZZZ"] },
        },
      }),
    );
    expect(foreign).toBe(missing);
    expect(foreign).toContain("No current card has that id.");
  });

  it("refuses a private word without naming it", () => {
    const reply = propose({ text: "Ask somchai before the cut", source_ids: [a1] });
    expect(reply).toEqual({
      text: "This lesson wasn't sent to Me: it contains a private word from this project. Rewrite it without private words, or keep it in this project only.",
      isError: true,
    });
    expect(reply.text.toLowerCase()).not.toContain("somchai");
  });

  it("refuses a key or a path, saying which and never echoing it", () => {
    const key = "sk-abcdefghijklmnopqrstuvwxyz123456";
    const secret = propose({ text: `Use ${key} for uploads`, source_ids: [a1] });
    expect(secret.isError).toBe(true);
    expect(secret.text).toContain("looks like a key or a password");
    expect(secret.text).not.toContain(key);
    expect(propose({ text: "Export to /Users/me/out first", source_ids: [a1] }).text).toContain(
      "it contains a file path",
    );
  });

  it("checks its arguments: a list of ids, at least one, and strings only", () => {
    expect(propose({ text: "x", source_ids: "abc" }).text).toBe(
      "source_ids must be a list of strings.",
    );
    expect(propose({ text: "x", source_ids: [] }).text).toBe("source_ids needs at least one item.");
    expect(propose({ text: "x", source_ids: [a1], left_out: [1] }).text).toBe(
      "left_out must be a list of strings.",
    );
    expect(propose({ text: "x", source_ids: Array.from({ length: 51 }, () => a1) }).text).toBe(
      "source_ids has more than 50 items.",
    );
    expect(propose({ text: "x", source_ids: [a1], left_out: ["y".repeat(201)] }).text).toBe(
      "left_out is longer than 200 characters.",
    );
    expect(propose({ source_ids: [a1] }).text).toBe(
      "brain_propose_lesson needs the argument text.",
    );
  });

  it("refuses a lesson longer than one review screen, and keeps nothing", () => {
    expect(propose({ text: "y".repeat(601), source_ids: [a1] })).toEqual({
      text: "This lesson wasn't sent to Me: it is longer than 600 characters. Rewrite it shorter, or keep it in this project only.",
      isError: true,
    });
    expect(pendingLessonIds(harness.store.database)).toEqual([]);
    expect(propose({ text: "y".repeat(600), source_ids: [a1] }).isError).toBe(false);
  });

  it("describes itself in exact words: lomet review, a secret project, no private words", () => {
    const reply = harness.send({ jsonrpc: "2.0", id: 9, method: "tools/list" }) as {
      result: { tools: { name: string; description: string }[] };
    };
    expect(
      reply.result.tools.find((candidate) => candidate.name === "brain_propose_lesson")
        ?.description,
    ).toBe(
      "Suggest a lesson for Me, the memory every project shares, from cards of the current project. Write it so it holds for any project, and list in left_out what you cut. Do not include private words. A secret project refuses this tool, and its lessons stay in the project. The lesson waits until the user approves it with lomet review; you will not see it in Me before then.",
    );
    expect(mcpInstructions("/d").split("\n")).toContain(
      "Propose only a lesson that holds for any project. Write it without private words, names, prices, file paths or other details of this job. Do not propose from a secret project. Tell the user to run lomet review. Do not say the lesson is saved in Me until they approve it.",
    );
  });

  it("lists its arguments in the tool schema", () => {
    const reply = harness.send({ jsonrpc: "2.0", id: 9, method: "tools/list" }) as {
      result: { tools: { name: string; inputSchema: Record<string, unknown> }[] };
    };
    const tool = reply.result.tools.find((candidate) => candidate.name === "brain_propose_lesson");
    expect(tool?.inputSchema).toMatchObject({
      required: ["text", "source_ids"],
      properties: {
        text: { type: "string", maxLength: 600 },
        source_ids: { type: "array", minItems: 1, maxItems: 50, items: { type: "string" } },
        left_out: { type: "array", maxItems: 20 },
      },
    });
  });
});
