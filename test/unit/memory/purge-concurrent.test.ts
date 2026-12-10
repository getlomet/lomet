// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Two deletes, or a delete and lomet doctor, finishing at once on one
// brain.db through two connections (docs/memory-design.md section 8.4).
// A finisher must never drop a file the
// other found still holding deleted text, never report finished while the
// other's record is still pending, and a delete whose record another
// finisher removed must still search for its own text.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { err, ok } from "../../../src/core/result.js";
import { listAttestedFiles } from "../../../src/memory/ops.js";
import {
  confirmCheckedFile,
  confirmDelete,
  finishPendingPurge,
  issueDeleteCode,
  OWN_SEARCH_WINDOW_MS,
  readPendingPurge,
  ViewNotClean,
  type Deleted,
  type EditedFileCheck,
  type EditedViewFile,
  type FinishOutcome,
  type ViewRewrite,
} from "../../../src/memory/purge.js";
import { remember } from "../../../src/memory/remember.js";
import type { Database } from "../../../src/store/db.js";
import { openTestStore, typed, value, type TestStore } from "./write-context.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lomet-purge-two-")));
const stores: TestStore[] = [];
let counter = 0;

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

/** Two connections to one new brain.db, as two processes would have. */
function twoConnections(): { first: TestStore; second: TestStore } {
  counter++;
  const file = path.join(base, `brain-${String(counter)}.db`);
  const first = openTestStore({ kind: "file", path: file });
  const second = openTestStore({ kind: "file", path: file });
  // Each store makes ids from its clock; a different millisecond keeps the
  // two processes' ids apart.
  second.advance(1);
  stores.push(first, second);
  return { first, second };
}

const fileOfSecond: EditedViewFile = {
  kind: "lines",
  path: "export/lomet-wiki/mine/second.md",
  keyId: "c".repeat(32),
  lineHmacs: ["b".repeat(64)],
  windowSets: [],
  shortForms: [],
};
const holds = (file: EditedViewFile): EditedFileCheck => ({ file, found: "text" });
const clean: ViewRewrite = () => ok(undefined);

/** lomet doctor's finisher on one connection, at that store's clock. */
function doctorOn(store: TestStore, rewriteView: ViewRewrite): FinishOutcome {
  return finishPendingPurge(store.database, rewriteView, store.context.nowMs());
}

function card(store: TestStore, text: string): string {
  return value(remember(store.context, typed(text))).factId;
}

function confirm(store: TestStore, rootId: string, rewriteView: ViewRewrite): Deleted {
  const issued = value(issueDeleteCode(store.deleteContext, rootId, new Map()));
  return value(confirmDelete(store.context, rootId, issued.code, rewriteView));
}

describe("two deletes finishing at once", () => {
  it("keeps the other delete's edited file and does not report finished when it committed during the steps", () => {
    const { first, second } = twoConnections();
    const firstId = card(first, "The vault code is 4471");
    const secondId = card(second, "The safe code is 9001");
    let other: Deleted | undefined;

    const deleted = confirm(first, firstId, () => {
      // While the first delete's view step runs, the second delete commits
      // and finishes on its own connection, finding a file with its text.
      other = confirm(second, secondId, () => err(new ViewNotClean(false, [holds(fileOfSecond)])));
      return ok(undefined);
    });

    expect(other?.finish).toMatchObject({
      kind: "not-finished",
      failures: [{ step: "view-edited" }],
      edited: [holds(fileOfSecond)],
    });
    expect(deleted.finish).toEqual({
      kind: "not-finished",
      checkpointLeft: false,
      viewLeft: false,
      failures: [{ step: "concurrent" }],
      edited: [],
    });
    expect(readPendingPurge(first.database)).toMatchObject({
      view: true,
      edited: [fileOfSecond],
      ops: [...deleted.tombstoneOpIds, ...(other?.tombstoneOpIds ?? [])],
    });
  });

  it("never lets another finisher report finished before a delete has searched for its own text", () => {
    const { first, second } = twoConnections();
    const secondId = card(second, "The safe code is 9001");
    let doctor: FinishOutcome | undefined;
    let transactions = 0;
    // The first write transaction of the confirm is the purge. Right after it
    // commits, and before the second delete reads its record, lomet doctor
    // on the other connection finishes that record without knowing the text.
    const racing: Database = {
      ...second.database,
      writeTransaction: <T>(work: () => T) => {
        const outcome = second.database.writeTransaction(work);
        transactions++;
        if (transactions === 1) doctor = doctorOn(first, clean);
        return outcome;
      },
    };
    const issued = value(issueDeleteCode(second.deleteContext, secondId, new Map()));
    const searched: (readonly EditedViewFile[])[] = [];

    const deleted = value(
      confirmDelete({ ...second.context, database: racing }, secondId, issued.code, (earlier) => {
        searched.push(earlier);
        return err(new ViewNotClean(false, [holds(fileOfSecond)]));
      }),
    );

    // Doctor does not know the second delete's text, so it may not count the
    // view step done while that delete's own search is still to come.
    expect(doctor).toEqual({
      kind: "not-finished",
      checkpointLeft: false,
      viewLeft: false,
      failures: [{ step: "concurrent" }],
      edited: [],
    });
    expect(searched).toEqual([[]]);
    expect(deleted.finish).toMatchObject({
      kind: "not-finished",
      viewLeft: true,
      failures: [{ step: "view-edited" }],
      edited: [holds(fileOfSecond)],
    });
    expect(readPendingPurge(first.database)).toMatchObject({
      ops: deleted.tombstoneOpIds,
      view: true,
      edited: [fileOfSecond],
    });
  });

  it("still runs a delete's own view step when another finisher removed its record first", () => {
    const { first, second } = twoConnections();
    const secondId = card(second, "The safe code is 9001");
    let transactions = 0;
    // As above, but the doctor runs long after the purge, so it takes the
    // marker for one left by a process that stopped, and removes the record.
    first.advance(OWN_SEARCH_WINDOW_MS + 1);
    let doctor: FinishOutcome | undefined;
    const racing: Database = {
      ...second.database,
      writeTransaction: <T>(work: () => T) => {
        const outcome = second.database.writeTransaction(work);
        transactions++;
        if (transactions === 1) doctor = doctorOn(first, clean);
        return outcome;
      },
    };
    const issued = value(issueDeleteCode(second.deleteContext, secondId, new Map()));
    const searched: (readonly EditedViewFile[])[] = [];

    const deleted = value(
      confirmDelete({ ...second.context, database: racing }, secondId, issued.code, (earlier) => {
        searched.push(earlier);
        return err(new ViewNotClean(false, [holds(fileOfSecond)]));
      }),
    );

    expect(doctor).toEqual({ kind: "finished", tombstoneOpIds: deleted.tombstoneOpIds });
    expect(searched).toEqual([[]]);
    expect(deleted.finish).toMatchObject({
      kind: "not-finished",
      failures: [{ step: "view-edited" }],
      edited: [holds(fileOfSecond)],
    });
    expect(readPendingPurge(first.database)).toMatchObject({ edited: [fileOfSecond] });
  });

  it("lets doctor finish once the delete has run its own search", () => {
    const { first, second } = twoConnections();
    const firstId = card(first, "The vault code is 4471");
    const deleted = confirm(first, firstId, () => err("disk full"));
    expect(doctorOn(second, clean)).toEqual({
      kind: "finished",
      tombstoneOpIds: deleted.tombstoneOpIds,
    });
  });

  it("keeps a file the slower finisher found holding the text after the faster one removed the record", () => {
    const { first, second } = twoConnections();
    const firstId = card(first, "The vault code is 4471");
    // A delete that left its file, for two doctors to finish.
    confirm(first, firstId, () => err(new ViewNotClean(false, [holds(fileOfSecond)])));
    let faster: FinishOutcome | undefined;

    const slower = doctorOn(first, (earlier) => {
      // The other doctor reads the same record, finds the file clean (the
      // user was removing the text) and removes the record.
      faster = doctorOn(second, clean);
      return err(new ViewNotClean(false, earlier.map(holds)));
    });

    expect(faster).toMatchObject({ kind: "finished" });
    expect(slower).toMatchObject({
      kind: "not-finished",
      viewLeft: true,
      failures: [{ step: "view-edited" }],
      edited: [holds(fileOfSecond)],
    });
    expect(readPendingPurge(second.database)).toMatchObject({
      view: true,
      edited: [fileOfSecond],
    });
  });

  describe("a doctor that read the record before the user confirmed a file", () => {
    const notes: EditedViewFile = {
      kind: "unverifiable",
      path: "export/lomet-wiki/mine/notes.md",
      reason: "no-lines",
    };
    const unknown = (file: EditedViewFile): EditedFileCheck => ({ file, found: "unknown" });

    /** A delete on `first` that left `files` waiting, Lomet unable to tell for each. */
    function deleteLeaving(first: TestStore, files: readonly EditedViewFile[]): void {
      const id = card(first, "The vault code is 4471");
      confirm(first, id, () => err(new ViewNotClean(false, files.map(unknown))));
    }

    /** `lomet delete --finish --confirm-checked` for `file` on `store`. */
    function confirmChecked(store: TestStore, file: EditedViewFile) {
      const record = readPendingPurge(store.database);
      return confirmCheckedFile(
        store.context,
        { file, ops: record?.ops ?? [] },
        () => "unknown",
        clean,
      );
    }

    it("does not list the confirmed file again", () => {
      const { first, second } = twoConnections();
      deleteLeaving(first, [notes, fileOfSecond]);

      const doctor = doctorOn(second, (earlier) => {
        // The user confirms notes.md while doctor checks the files.
        value(confirmChecked(first, notes));
        return err(new ViewNotClean(false, earlier.map(unknown)));
      });

      expect({
        doctor,
        record: readPendingPurge(first.database)?.edited,
        again: confirmChecked(first, notes),
        attests: listAttestedFiles(first.database).map((attest) => attest.path),
      }).toEqual({
        doctor: {
          kind: "not-finished",
          checkpointLeft: false,
          viewLeft: true,
          failures: [{ step: "view-edited" }],
          edited: [unknown(fileOfSecond)],
        },
        record: [fileOfSecond],
        again: { kind: "error", error: { kind: "not-waiting" } },
        attests: [notes.path],
      });
    });

    it("does not bring the delete back once the confirm finished it", () => {
      const { first, second } = twoConnections();
      deleteLeaving(first, [notes]);

      const doctor = doctorOn(second, (earlier) => {
        value(confirmChecked(first, notes));
        return err(new ViewNotClean(false, earlier.map(unknown)));
      });

      expect([doctor.kind, readPendingPurge(first.database)]).toEqual(["finished", undefined]);
    });

    it("keeps the file when doctor found the text in it", () => {
      const { first, second } = twoConnections();
      deleteLeaving(first, [notes]);

      doctorOn(second, (earlier) => {
        value(confirmChecked(first, notes));
        return err(new ViewNotClean(false, earlier.map(holds)));
      });

      expect(readPendingPurge(first.database)?.edited).toEqual([notes]);
    });

    it("keeps the file a later delete recorded again after the confirm", () => {
      const { first, second } = twoConnections();
      deleteLeaving(first, [notes]);
      const laterId = card(first, "The safe code is 9001");

      doctorOn(second, (earlier) => {
        value(confirmChecked(first, notes));
        // A new delete finds its own text in notes.md and records it again.
        confirm(first, laterId, () => err(new ViewNotClean(false, [unknown(notes)])));
        return err(new ViewNotClean(false, earlier.map(unknown)));
      });

      expect(readPendingPurge(first.database)?.edited).toEqual([notes]);
    });
  });

  describe("what the log may hold after a confirm", () => {
    const pin: EditedViewFile = {
      kind: "unverifiable",
      path: "export/lomet-wiki/mine/pin.md",
      reason: "no-lines",
    };
    const unknown = (file: EditedViewFile): EditedFileCheck => ({ file, found: "unknown" });

    it("is only the file's HMACs when the delete had scrubbed its text", () => {
      const { first } = twoConnections();
      confirm(first, card(first, "The vault code is 4471"), () =>
        err(new ViewNotClean(false, [unknown(pin)])),
      );
      const ops = readPendingPurge(first.database)?.ops ?? [];
      const confirmed = value(
        confirmCheckedFile(first.context, { file: pin, ops }, () => "unknown", clean),
      );
      expect(confirmed.logMayHoldText).toBe(false);
    });

    it("may be text when another delete joined the record after the confirm", () => {
      const { first, second } = twoConnections();
      confirm(first, card(first, "The vault code is 4471"), () =>
        err(new ViewNotClean(false, [unknown(pin)])),
      );
      const laterId = card(second, "The safe code is 9001");
      const ops = readPendingPurge(first.database)?.ops ?? [];
      const confirmed = value(
        confirmCheckedFile(
          first.context,
          { file: pin, ops },
          () => "unknown",
          () => {
            // While the confirm's finish steps run, another delete commits
            // and leaves its own step.
            confirm(second, laterId, () => err("disk full"));
            return ok(undefined);
          },
        ),
      );
      expect(confirmed.logMayHoldText).toBe(true);
    });
  });

  it("joins the HMACs both finishers recorded for one file", () => {
    const { first, second } = twoConnections();
    const firstId = card(first, "The vault code is 4471");
    const secondId = card(second, "The safe code is 9001");
    const firstLines: EditedViewFile = { ...fileOfSecond, lineHmacs: ["a".repeat(64)] };

    confirm(first, firstId, () => {
      confirm(second, secondId, () => err(new ViewNotClean(false, [holds(fileOfSecond)])));
      return err(new ViewNotClean(false, [holds(firstLines)]));
    });

    expect(readPendingPurge(second.database)).toMatchObject({
      edited: [{ ...fileOfSecond, lineHmacs: ["a".repeat(64), "b".repeat(64)] }],
    });
  });
});
