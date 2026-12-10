// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// `lomet delete --finish --confirm-checked <path>`: a person at a terminal tells Lomet they removed the deleted text from
// a file Lomet cannot check. Only the CLI can do it, only with a terminal,
// only after typing the file's name; it drops only that file from the
// delete's record and keeps the path, and nothing else, in an `attest` op.

import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CliOutput } from "../../../src/cli/app.js";
import { MCP_TOOL_NAMES } from "../../../src/mcp/tools.js";
import { cardCli, ID, MINUTE_MS, type CardCli } from "./card-cli.js";

let cli: CardCli;

beforeEach(() => {
  cli = cardCli();
});

afterEach(() => {
  cli.close();
});

/** Too short for Lomet to check a file for (under 8 characters). */
const SECRET = "PIN 123";
const MINE_REL = "export/lomet-wiki/mine";

function mineDir(): string {
  return path.join(cli.dataDir, "export", "lomet-wiki", "mine");
}

/** stdin and stdout are a terminal: a person at the keyboard, who alone deletes a card in Me. */
const AT_KEYBOARD = { answers: [] } as const;

function codeIn(stdout: string): string {
  const code = /^Delete code: ([A-Z0-9]{6})\. /mu.exec(stdout)?.[1];
  if (code === undefined) throw new Error(`no code in:\n${stdout}`);
  return code;
}

/**
 * Deletes a card with `text` while files in mine/ hold it, so the delete
 * waits on them. Returns the files' OS paths.
 */
function deleteWaitingOn(text: string, names: readonly string[]): readonly string[] {
  const id = cli.idIn(cli.ok(["remember", text]));
  const code = codeIn(cli.ok(["delete", id], AT_KEYBOARD));
  fs.mkdirSync(mineDir(), { recursive: true });
  const files = names.map((name) => path.join(mineDir(), name));
  for (const file of files) fs.writeFileSync(file, `my ${text} here\n`);
  const deleted = cli.run(["delete", id, "--confirm"], { typed: [code] });
  expect(deleted.exitCode).toBe(1);
  return files;
}

function confirmChecked(filePath: string, typed: readonly (string | undefined)[]): CliOutput {
  return cli.run(["delete", "--finish", "--confirm-checked", filePath], { typed });
}

function pendingRecord(): unknown {
  return cli.openDatabase().get("SELECT value FROM meta WHERE key = 'purge_pending'")?.value;
}

function waitingPaths(): readonly string[] {
  const value = pendingRecord();
  if (typeof value !== "string") return [];
  const parsed: unknown = JSON.parse(value);
  const edited: unknown =
    typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "edited") : undefined;
  if (!Array.isArray(edited)) return [];
  return edited.map((entry: unknown) =>
    typeof entry === "object" && entry !== null ? String(Reflect.get(entry, "path")) : "",
  );
}

function parsedRecord(): unknown {
  const value = pendingRecord();
  return typeof value === "string" ? JSON.parse(value) : undefined;
}

/** The record's tombstone op ids, one per deleted card that waits. */
function recordOps(): readonly unknown[] {
  const record = parsedRecord();
  const ops: unknown =
    typeof record === "object" && record !== null ? Reflect.get(record, "ops") : undefined;
  return Array.isArray(ops) ? ops : [];
}

/** The record's entry for a data-dir path, as stored. */
function recordEntry(relative: string): unknown {
  const record = parsedRecord();
  const edited: unknown =
    typeof record === "object" && record !== null ? Reflect.get(record, "edited") : undefined;
  if (!Array.isArray(edited)) return undefined;
  return edited.find(
    (entry: unknown) =>
      typeof entry === "object" && entry !== null && Reflect.get(entry, "path") === relative,
  );
}

/** Deletes one more card while files already wait; its text is put in `file` first. */
function deleteAnotherCard(text: string, file: string): { readonly confirm: () => CliOutput } {
  const id = cli.idIn(cli.ok(["remember", text]));
  const code = codeIn(cli.ok(["delete", id], AT_KEYBOARD));
  fs.appendFileSync(file, `and ${text} too\n`);
  return { confirm: () => cli.run(["delete", id, "--confirm"], { typed: [code] }) };
}

const RECORD_CHANGED = [
  "lomet: this file's record changed while you were asked. Nothing was changed.",
  "Run `lomet doctor`. If the file is still listed, check it again, then confirm.",
  "",
].join("\n");

/** The record and every op as another writer left them while the prompt waited. */
interface Snapshot {
  record: unknown;
  ops: readonly unknown[];
}

function snapshot(into: Snapshot): void {
  into.record = pendingRecord();
  into.ops = opsRows();
}

/** Nothing was written after the snapshot taken at the prompt. */
function expectUnchangedSince(taken: Snapshot): void {
  expect(pendingRecord()).toBe(taken.record);
  expect(opsRows()).toEqual(taken.ops);
  expect(attestRows()).toEqual([]);
}

function opsRows(): readonly unknown[] {
  return cli.openDatabase().all("SELECT * FROM ops ORDER BY rowid");
}

function attestRows(): readonly unknown[] {
  return cli
    .openDatabase()
    .all("SELECT actor, fact_id, before_json, after_json, undoes FROM ops WHERE type = 'attest'");
}

const PROMPT_COPY = [
  "A delete is waiting for this file, and Lomet cannot check it:",
  "Confirm only if you have removed the deleted text yourself.",
  "Lomet checks the file once more after you type its name.",
  "If it still cannot tell, it takes your word and stops waiting for it.",
  "This cannot be undone.",
];

describe("lomet delete --finish --confirm-checked", () => {
  it("asks for the file's name at a prompt that shows the path, then stops waiting for it", () => {
    const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
    const prompted: string[] = [];

    const output = cli.run(["delete", "--finish", "--confirm-checked", pin], {
      typed: ["pin.md"],
      prompted,
    });

    expect(prompted).toEqual([
      [
        "A delete is waiting for this file, and Lomet cannot check it:",
        `  ${pin}`,
        "Confirm only if you have removed the deleted text yourself.",
        "Lomet checks the file once more after you type its name.",
        "If it still cannot tell, it takes your word and stops waiting for it.",
        "This cannot be undone.",
        "Type the file name (pin.md) to confirm: ",
      ].join("\n"),
    ]);
    expect(output).toEqual({
      stdout: [
        "You confirmed that this file no longer has the deleted text:",
        `  ${pin}`,
        "Lomet stopped waiting for it. See `lomet changes`.",
        "The delete is finished.",
        "",
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });
    expect(pendingRecord()).toBeUndefined();
    // The user's file is left as it is.
    expect(fs.readFileSync(pin, "utf8")).toBe(`my ${SECRET} here\n`);
  });

  it("says how many deleted cards wait when there is more than one", () => {
    const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
    expect(deleteAnotherCard("PIN 456", pin).confirm().exitCode).toBe(1);
    expect(recordOps()).toHaveLength(2);
    const prompted: string[] = [];

    const output = cli.run(["delete", "--finish", "--confirm-checked", pin], {
      typed: ["pin.md"],
      prompted,
    });

    expect(prompted).toEqual([
      [
        "2 deletes are waiting for this file, and Lomet cannot check it:",
        `  ${pin}`,
        "Confirm only if you have removed the text of all 2 deletes yourself.",
        "Lomet checks the file once more after you type its name.",
        "If it still cannot tell, it takes your word and stops waiting for it.",
        "This cannot be undone.",
        "Type the file name (pin.md) to confirm: ",
      ].join("\n"),
    ]);
    for (const line of prompted
      .join("\n")
      .split("\n")
      .filter((line) => !line.includes(pin))) {
      expect(line.length, line).toBeLessThanOrEqual(80);
    }
    expect(output.exitCode).toBe(0);
    expect(output.stdout).toContain("The delete is finished.\n");
    expect(pendingRecord()).toBeUndefined();
  });

  it("stores only the data-dir path in the attest op, never the deleted text", () => {
    const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);

    expect(confirmChecked(pin, ["pin.md"]).exitCode).toBe(0);

    expect(attestRows()).toEqual([
      {
        actor: "user",
        fact_id: null,
        before_json: null,
        after_json: JSON.stringify({ path: `${MINE_REL}/pin.md` }),
        undoes: null,
      },
    ]);
    expect(JSON.stringify(opsRows())).not.toContain(SECRET);
  });

  it("accepts the data-dir path as the record stores it", () => {
    deleteWaitingOn(SECRET, ["pin.md"]);

    const output = confirmChecked(`${MINE_REL}/pin.md`, ["pin.md"]);

    expect(output.exitCode).toBe(0);
    expect(output.stdout).toContain(`  ${path.join(mineDir(), "pin.md")}\n`);
    expect(pendingRecord()).toBeUndefined();
  });

  it("drops only that file when several are waiting, and the delete stays not finished", () => {
    const [a = "", b = ""] = deleteWaitingOn(SECRET, ["a.md", "b.md"]);
    expect(waitingPaths()).toEqual([`${MINE_REL}/a.md`, `${MINE_REL}/b.md`]);

    const output = confirmChecked(a, ["a.md"]);

    expect(output.exitCode).toBe(1);
    expect(output.stdout).toBe(
      [
        "You confirmed that this file no longer has the deleted text:",
        `  ${a}`,
        "Lomet stopped waiting for it. See `lomet changes`.",
        "",
      ].join("\n"),
    );
    expect(output.stderr).toBe(
      [
        "lomet: the delete is not finished.",
        "The cards are gone and the AI cannot see them. Still left:",
        "  - a file you edited may still have the text;",
        "    Lomet cannot check it",
        "To finish:",
        "  1. Check this file and remove the text if it is still there:",
        `     ${b}`,
        "     Then run `lomet delete --finish --confirm-checked <path>`",
        "  2. Run `lomet doctor`",
        "",
      ].join("\n"),
    );
    expect(waitingPaths()).toEqual([`${MINE_REL}/b.md`]);
    expect(cli.run(["doctor"]).stdout).toContain(b);

    // The second file, confirmed too, finishes the delete.
    expect(confirmChecked(b, ["b.md"]).stdout).toContain("The delete is finished.\n");
    expect(pendingRecord()).toBeUndefined();
    expect(attestRows()).toHaveLength(2);
  });

  it("keeps the delete open until a checkpoint scrubs the file's old record", () => {
    const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
    const reader = cli.openDatabase();
    reader.exec("BEGIN");
    reader.get("SELECT count(*) AS n FROM facts");

    const output = confirmChecked(pin, ["pin.md"]);

    expect(output.exitCode).toBe(1);
    expect(output.stdout).not.toContain("The delete is finished.");
    expect(output.stderr).toBe(
      [
        "lomet: the delete is not finished.",
        "The cards are gone and the AI cannot see them. Still left:",
        "  - the database log may hold a check of the file, not the text;",
        "    memory is in use",
        "To finish:",
        "  1. Close AI sessions and other programs that use Lomet",
        "  2. Run `lomet doctor`",
        "",
      ].join("\n"),
    );
    expect(waitingPaths()).toEqual([]);
    reader.exec("COMMIT");
    expect(cli.run(["doctor"]).stdout).toContain("\nok    Finished an earlier delete.");
    expect(pendingRecord()).toBeUndefined();
  });

  it("still says the log may hold the text when the delete's own checkpoint was left", () => {
    // The reader is there before the delete, so the delete cannot scrub the
    // log of the card's text either.
    cli.ok(["list"]);
    const reader = cli.openDatabase();
    reader.exec("BEGIN");
    reader.get("SELECT count(*) AS n FROM facts");
    const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);

    const output = confirmChecked(pin, ["pin.md"]);
    reader.exec("COMMIT");

    expect([output.exitCode, output.stderr]).toEqual([
      1,
      expect.stringContaining("  - the database log may hold the text; memory is in use\n"),
    ]);
  });

  describe("refuses, and changes nothing", () => {
    function unchanged(run: () => CliOutput): CliOutput {
      const recordBefore = pendingRecord();
      const opsBefore = opsRows();
      const output = run();
      expect(output.exitCode).toBe(1);
      expect(output.stdout).toBe("");
      expect(pendingRecord()).toBe(recordBefore);
      expect(opsRows()).toEqual(opsBefore);
      return output;
    }

    it("when stdin is not a terminal, without asking", () => {
      const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
      const prompted: string[] = [];

      const output = unchanged(() =>
        cli.run(["delete", "--finish", "--confirm-checked", pin], {
          typed: ["pin.md"],
          stdinTTY: false,
          prompted,
        }),
      );

      expect(output.stderr).toBe(
        [
          "lomet: a file is confirmed only in a terminal. Nothing was changed.",
          "Run the command yourself in a terminal, then type the file name when asked.",
          "",
        ].join("\n"),
      );
      expect(prompted).toEqual([]);
    });

    it("when an AI tool runs it without a terminal, and says so", () => {
      const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);

      const output = unchanged(() =>
        cli.run(["delete", "--finish", "--confirm-checked", pin], { env: { CLAUDECODE: "1" } }),
      );

      expect(output.stderr).toBe(
        [
          "lomet: a file is confirmed only in a terminal. Nothing was changed.",
          "It looks like an AI tool ran this command. Run it yourself in a terminal.",
          "",
        ].join("\n"),
      );
    });

    it("inside a Claude Code session, even with a terminal", () => {
      const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
      const prompted: string[] = [];

      const output = unchanged(() =>
        cli.run(["delete", "--finish", "--confirm-checked", pin], {
          typed: ["pin.md"],
          env: { CLAUDE_CODE_CHILD_SESSION: "1" },
          prompted,
        }),
      );

      expect(output.stderr).toBe(
        [
          "lomet: a file cannot be confirmed in a Claude Code session. Nothing was changed.",
          "Run the command yourself in a terminal, then type the file name when asked.",
          "",
        ].join("\n"),
      );
      expect(prompted).toEqual([]);
    });

    it("when the typed name is not the file's name", () => {
      const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);

      for (const typed of ["pin", "PIN.md", "notes.md", pin, "yes"]) {
        const output = unchanged(() => confirmChecked(pin, [typed]));
        expect(output.stderr).toBe(
          [
            "lomet: that is not the file name. Nothing was changed.",
            "Run the command again and type pin.md when asked.",
            "",
          ].join("\n"),
        );
      }
      expect(waitingPaths()).toEqual([`${MINE_REL}/pin.md`]);
      expect(attestRows()).toEqual([]);
    });

    it("when another delete changes the file's record while the prompt waits", () => {
      const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
      const atPrompt: Snapshot = { record: undefined, ops: [] };

      const output = cli.run(["delete", "--finish", "--confirm-checked", pin], {
        typed: ["pin.md"],
        whilePrompted: () => {
          // As another delete's finisher would: the same path, joined into
          // a different entry.
          const database = cli.openDatabase();
          const value = String(pendingRecord());
          const changed = value.replace('"unverifiable":"no-lines"', '"unverifiable":"unreadable"');
          expect(changed).not.toBe(value);
          database.exec("BEGIN IMMEDIATE");
          database.run("UPDATE meta SET value = ? WHERE key = 'purge_pending'", [changed]);
          database.exec("COMMIT");
          snapshot(atPrompt);
        },
      });

      expect(output).toEqual({ stdout: "", stderr: RECORD_CHANGED, exitCode: 1 });
      expectUnchangedSince(atPrompt);
      expect(waitingPaths()).toEqual([`${MINE_REL}/pin.md`]);
    });

    it("when another card is deleted while the prompt waits, though the file's entry stays the same", () => {
      const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
      // Too short to check as well, so it records no HMACs and the joined
      // entry stays as it was (N1); only the record's ops list changes.
      const another = deleteAnotherCard("PIN 456", pin);
      const entryBefore = recordEntry(`${MINE_REL}/pin.md`);
      expect(recordOps()).toHaveLength(1);
      const atPrompt: Snapshot = { record: undefined, ops: [] };
      const prompted: string[] = [];

      const output = cli.run(["delete", "--finish", "--confirm-checked", pin], {
        typed: ["pin.md"],
        prompted,
        whilePrompted: () => {
          expect(another.confirm().exitCode).toBe(1);
          snapshot(atPrompt);
        },
      });

      expect(output).toEqual({ stdout: "", stderr: RECORD_CHANGED, exitCode: 1 });
      expect(prompted[0]).toContain("A delete is waiting for this file");
      expect(recordEntry(`${MINE_REL}/pin.md`)).toEqual(entryBefore);
      expect(recordOps()).toHaveLength(2);
      expectUnchangedSince(atPrompt);
    });

    it("when the file has the deleted text Lomet can find by the time the name is typed", () => {
      // Recorded by its lines; the path is a folder before the prompt, so
      // Lomet cannot check it, and a file with the text again once asked.
      const [notes = ""] = deleteWaitingOn("Token abc secret", ["notes.md"]);
      fs.rmSync(notes);
      fs.mkdirSync(notes);
      const atPrompt: Snapshot = { record: undefined, ops: [] };

      const output = cli.run(["delete", "--finish", "--confirm-checked", notes], {
        typed: ["notes.md"],
        whilePrompted: () => {
          fs.rmdirSync(notes);
          fs.writeFileSync(notes, "my Token abc secret here\n");
          snapshot(atPrompt);
        },
      });

      expect(output).toEqual({
        stdout: "",
        stderr: [
          `lomet: ${notes} still has the deleted text. Nothing was changed.`,
          "Remove the text, then run `lomet doctor`.",
          "",
        ].join("\n"),
        exitCode: 1,
      });
      expectUnchangedSince(atPrompt);
      expect(waitingPaths()).toEqual([`${MINE_REL}/notes.md`]);
    });

    it("when the file is gone by the time the name is typed", () => {
      const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
      const atPrompt: Snapshot = { record: undefined, ops: [] };

      const output = cli.run(["delete", "--finish", "--confirm-checked", pin], {
        typed: ["pin.md"],
        whilePrompted: () => {
          fs.rmSync(pin);
          snapshot(atPrompt);
        },
      });

      expect(output).toEqual({
        stdout: "",
        stderr: [
          `lomet: no deleted text is in ${pin}, or the file is gone. Nothing was changed.`,
          "Run `lomet doctor` to finish the delete.",
          "",
        ].join("\n"),
        exitCode: 1,
      });
      expectUnchangedSince(atPrompt);
    });

    it("when no name is typed", () => {
      const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);

      for (const typed of ["", "   ", undefined]) {
        const output = unchanged(() => confirmChecked(pin, [typed]));
        expect(output.stderr).toBe(
          [
            "lomet: no file name was typed. Nothing was changed.",
            "Run the command again and type the file name when asked.",
            "",
          ].join("\n"),
        );
      }
    });

    it("when no delete is waiting for the path, without asking", () => {
      const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
      const other = path.join(mineDir(), "other.md");
      const prompted: string[] = [];

      const output = unchanged(() =>
        cli.run(["delete", "--finish", "--confirm-checked", other], {
          typed: ["other.md"],
          prompted,
        }),
      );

      expect(output.stderr).toBe(
        [
          `lomet: no delete is waiting for ${other}. Nothing was changed.`,
          "Run `lomet doctor` and paste the path exactly as shown there.",
          "",
        ].join("\n"),
      );
      expect(prompted).toEqual([]);
      // A path that only looks like it (relative to the current folder) is not it.
      expect(unchanged(() => confirmChecked("pin.md", ["pin.md"])).stderr).toContain(
        "lomet: no delete is waiting for pin.md.",
      );
      expect(pin).not.toBe("pin.md");
    });

    it("when the delete is already finished", () => {
      const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
      expect(confirmChecked(pin, ["pin.md"]).exitCode).toBe(0);

      const output = unchanged(() => confirmChecked(pin, ["pin.md"]));

      expect(output.stderr).toContain(`lomet: no delete is waiting for ${pin}.`);
      expect(attestRows()).toHaveLength(1);
    });

    it("when Lomet still finds the deleted text in the file", () => {
      // Long enough to check: the file is recorded by its lines and still holds them.
      const [notes = ""] = deleteWaitingOn("Token abc secret", ["notes.md"]);

      const output = unchanged(() => confirmChecked(notes, ["notes.md"]));

      expect(output.stderr).toBe(
        [
          `lomet: ${notes} still has the deleted text. Nothing was changed.`,
          "Remove the text, then run `lomet doctor`.",
          "",
        ].join("\n"),
      );
    });

    it("when a later delete's text, which Lomet can still find, is in a file it could not check", () => {
      // The first delete cannot check the
      // file; the second records it by HMACs, which the joined entry keeps.
      const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
      const second = deleteAnotherCard("Token abc secret", pin).confirm();
      expect(second.exitCode).toBe(1);
      const entry = recordEntry(`${MINE_REL}/pin.md`);
      expect(entry).toMatchObject({ unverifiable: "no-lines" });
      expect(entry).not.toHaveProperty("lineHmacs");
      const prints: unknown = Reflect.get(entry ?? {}, "prints");
      const groups: readonly unknown[] = Array.isArray(prints)
        ? prints.map((group: unknown) => group)
        : [];
      expect(groups).toHaveLength(1);
      const [kept] = groups;
      const field = (name: string): unknown =>
        typeof kept === "object" && kept !== null ? Reflect.get(kept, name) : undefined;
      expect(field("keyId")).toMatch(/^[0-9a-f]{32}$/u);
      const keptLines = field("lineHmacs");
      expect(Array.isArray(keptLines) && keptLines.length > 0).toBe(true);
      // The delete and doctor ask the user to remove the text, not to
      // confirm a file the confirm would refuse.
      for (const listed of [second.stderr, cli.run(["doctor"]).stdout]) {
        expect(listed).toContain(`Remove the text from ${pin} yourself`);
        expect(listed).not.toContain("--confirm-checked");
      }
      const prompted: string[] = [];

      const output = unchanged(() =>
        cli.run(["delete", "--finish", "--confirm-checked", pin], { typed: ["pin.md"], prompted }),
      );

      expect(output.stderr).toBe(
        [
          `lomet: ${pin} still has the deleted text. Nothing was changed.`,
          "Remove the text, then run `lomet doctor`.",
          "",
        ].join("\n"),
      );
      expect(prompted).toEqual([]);
      expect(waitingPaths()).toEqual([`${MINE_REL}/pin.md`]);
      expect(attestRows()).toEqual([]);
    });

    it("when a later delete's text Lomet can find is put back while the prompt waits", () => {
      const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
      expect(deleteAnotherCard("Token abc secret", pin).confirm().exitCode).toBe(1);
      fs.writeFileSync(pin, "my PIN 123 here\n");
      const atPrompt: Snapshot = { record: undefined, ops: [] };

      const output = cli.run(["delete", "--finish", "--confirm-checked", pin], {
        typed: ["pin.md"],
        whilePrompted: () => {
          fs.appendFileSync(pin, "and Token abc secret too\n");
          snapshot(atPrompt);
        },
      });

      expect(output).toEqual({
        stdout: "",
        stderr: [
          `lomet: ${pin} still has the deleted text. Nothing was changed.`,
          "Remove the text, then run `lomet doctor`.",
          "",
        ].join("\n"),
        exitCode: 1,
      });
      expectUnchangedSince(atPrompt);
    });

    it("when doctor kept the text it found for the file as it is", () => {
      const [notes = ""] = deleteWaitingOn("Token abc secret", ["notes.md"]);
      cli.run(["doctor"]);
      expect(recordEntry(`${MINE_REL}/notes.md`)).toHaveProperty(
        "textSeen",
        expect.stringMatching(/^[0-9a-f]{64}$/u),
      );
      const prompted: string[] = [];

      const output = unchanged(() =>
        cli.run(["delete", "--finish", "--confirm-checked", notes], {
          typed: ["notes.md"],
          prompted,
        }),
      );

      expect(output.stderr).toBe(
        [
          `lomet: ${notes} still has the deleted text. Nothing was changed.`,
          "Remove the text, then run `lomet doctor`.",
          "",
        ].join("\n"),
      );
      expect(prompted).toEqual([]);
    });

    it("when the text is put back and doctor keeps it while the prompt waits", () => {
      // Doctor sets the entry's "text" cache value under the prompt. That is
      // not a changed record: the check under the lock refuses on the text.
      const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
      expect(deleteAnotherCard("Token abc secret", pin).confirm().exitCode).toBe(1);
      fs.writeFileSync(pin, "my PIN 123 here\n");
      const atPrompt: Snapshot = { record: undefined, ops: [] };

      const output = cli.run(["delete", "--finish", "--confirm-checked", pin], {
        typed: ["pin.md"],
        whilePrompted: () => {
          fs.appendFileSync(pin, "and Token abc secret too\n");
          cli.run(["doctor"]);
          expect(recordEntry(`${MINE_REL}/pin.md`)).toHaveProperty("textSeen");
          snapshot(atPrompt);
        },
      });

      expect(output).toEqual({
        stdout: "",
        stderr: [
          `lomet: ${pin} still has the deleted text. Nothing was changed.`,
          "Remove the text, then run `lomet doctor`.",
          "",
        ].join("\n"),
        exitCode: 1,
      });
      expectUnchangedSince(atPrompt);
    });

    it("when Lomet finds the file clean now, and doctor then finishes", () => {
      const [notes = ""] = deleteWaitingOn("Token abc secret", ["notes.md"]);
      fs.writeFileSync(notes, "nothing here now\n");

      const output = unchanged(() => confirmChecked(notes, ["notes.md"]));

      expect(output.stderr).toBe(
        [
          `lomet: no deleted text is in ${notes}, or the file is gone. Nothing was changed.`,
          "Run `lomet doctor` to finish the delete.",
          "",
        ].join("\n"),
      );
      expect(cli.run(["doctor"]).stdout).toContain("\nok    Finished an earlier delete.");
      expect(attestRows()).toEqual([]);
    });
  });

  it("takes the user's word for a file whose kept HMACs Lomet no longer finds in it", () => {
    const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
    expect(deleteAnotherCard("Token abc secret", pin).confirm().exitCode).toBe(1);
    // The later delete's text is gone; the short one Lomet cannot check is left.
    fs.writeFileSync(pin, "my PIN 123 here\n");

    const output = confirmChecked(pin, ["pin.md"]);

    expect(output.exitCode).toBe(0);
    expect(waitingPaths()).toEqual([]);
    expect(attestRows()).toHaveLength(1);
  });

  it("checks again, past a kept text value, once the file changed", () => {
    const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
    expect(deleteAnotherCard("Token abc secret", pin).confirm().exitCode).toBe(1);
    cli.run(["doctor"]);
    expect(recordEntry(`${MINE_REL}/pin.md`)).toHaveProperty("textSeen");
    // The later delete's text is gone; the file's size changed.
    fs.writeFileSync(pin, "my PIN 123 here\n");

    const output = confirmChecked(pin, ["pin.md"]);

    expect(output.exitCode).toBe(0);
    expect(waitingPaths()).toEqual([]);
    expect(attestRows()).toHaveLength(1);
  });

  it("shows a path and name with a hidden character escaped, and takes the name as shown", () => {
    const [hidden = ""] = deleteWaitingOn(SECRET, ["pin\u200B.md"]);
    const shownPath = hidden.replace("\u200B", "\\u{200B}");
    const prompted: string[] = [];

    expect(confirmChecked(hidden, ["pin.md"]).stderr).toContain(
      "lomet: that is not the file name. Nothing was changed.\n" +
        "Run the command again and type pin\\u{200B}.md when asked.\n",
    );
    const output = cli.run(["delete", "--finish", "--confirm-checked", shownPath], {
      typed: ["pin\\u{200B}.md"],
      prompted,
    });

    expect(prompted[0]).toContain(`\n  ${shownPath}\n`);
    expect(prompted[0]).toContain("Type the file name (pin\\u{200B}.md) to confirm: ");
    expect(prompted.join("")).not.toContain("\u200B");
    expect(output.exitCode).toBe(0);
    expect(output.stdout).toContain(`  ${shownPath}\n`);
    expect(output.stdout).not.toContain("\u200B");
    expect(attestRows()).toEqual([
      expect.objectContaining({
        after_json: JSON.stringify({ path: `${MINE_REL}/pin\u200B.md` }),
      }),
    ]);
  });

  // Skipped on Windows: a file name there cannot hold the backslash of `\u{200B}`.
  it.skipIf(process.platform === "win32")(
    "takes a path as written over one that only looks the same once escaped",
    () => {
      // One file is named with a real U+200B, the other with the six
      // characters `\u{200B}`; both are shown the same way.
      const literal = "pin\\u{200B}.md";
      const [hidden = "", written = ""] = deleteWaitingOn(SECRET, ["pin\u200B.md", literal]);
      expect(waitingPaths()).toHaveLength(2);
      const prompted: string[] = [];

      const output = cli.run(["delete", "--finish", "--confirm-checked", written], {
        typed: [literal],
        prompted,
      });

      expect(output.exitCode).toBe(1);
      expect(prompted[0]).toContain(`\n  ${written}\n`);
      expect(attestRows()).toEqual([
        expect.objectContaining({ after_json: JSON.stringify({ path: `${MINE_REL}/${literal}` }) }),
      ]);
      expect(waitingPaths()).toEqual([`${MINE_REL}/pin\u200B.md`]);
      expect(hidden).not.toBe(written);
    },
  );

  it("keeps its copy within 80 columns, apart from the paths", () => {
    const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
    const prompted: string[] = [];
    const confirmed = cli.run(["delete", "--finish", "--confirm-checked", pin], {
      typed: ["pin.md"],
      prompted,
    });

    const lines = [...prompted.join("\n").split("\n"), ...confirmed.stdout.split("\n")].filter(
      (line) => !line.includes(pin),
    );
    expect(lines.length).toBeGreaterThan(PROMPT_COPY.length);
    for (const line of lines) expect(line.length, line).toBeLessThanOrEqual(80);
  });
});

describe("lomet changes after a file is confirmed", () => {
  it("lists the confirmed file by its path, and no deleted text", () => {
    const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
    cli.advance(MINUTE_MS);
    expect(confirmChecked(pin, ["pin.md"]).exitCode).toBe(0);

    const output = cli.run(["changes"]);

    expect(output).toEqual({
      stdout: [
        "No changes by Lomet or an AI tool yet.",
        "Of your own changes, only files you confirmed after a delete are listed.",
        "",
        "Files you confirmed after a delete: 1",
        "",
        "2026-11-26 03:01 UTC  You confirmed this file no longer has the deleted text:",
        `  ${pin}`,
        "  This change cannot be undone.",
        "",
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });
    expect(output.stdout).not.toContain(SECRET);
    for (const line of output.stdout.split("\n").filter((line) => !line.includes(pin))) {
      expect(line.length, line).toBeLessThanOrEqual(80);
    }
  });

  it("keeps the path after the delete's record is gone", () => {
    const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
    expect(confirmChecked(pin, ["pin.md"]).exitCode).toBe(0);
    expect(pendingRecord()).toBeUndefined();
    fs.rmSync(pin);

    expect(cli.run(["changes"]).stdout).toContain(`\n  ${pin}\n`);
  });

  it("still lists a confirmed file whose path a later card delete cleared", () => {
    // The file is named after a card's id, so deleting that card clears the
    // attest op's after_json too (purge.ts scrubs every op that names it).
    const kept = "Notes on the staging server";
    const keptId = cli.idIn(cli.ok(["remember", kept]));
    const [named = ""] = deleteWaitingOn(SECRET, [`${keptId}.md`]);
    expect(confirmChecked(named, [`${keptId}.md`]).exitCode).toBe(0);
    const code = codeIn(cli.ok(["delete", keptId], AT_KEYBOARD));
    expect(cli.run(["delete", keptId, "--confirm"], { typed: [code] }).exitCode).toBe(0);
    expect(attestRows()).toEqual([expect.objectContaining({ after_json: null })]);

    const output = cli.run(["changes"]);

    expect(output).toEqual({
      stdout: [
        "No changes by Lomet or an AI tool yet.",
        "Of your own changes, only files you confirmed after a delete are listed.",
        "",
        "Files you confirmed after a delete: 1",
        "",
        "2026-11-26 03:00 UTC  You confirmed this file no longer has the deleted text:",
        "  (path removed by a delete)",
        "  This change cannot be undone.",
        "",
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });
    expect(output.stdout).not.toContain(SECRET);
    expect(output.stdout).not.toContain(kept);
  });

  it("still lists a confirmed file whose stored path is unreadable", () => {
    // Not the card-purge write: Lomet never writes a payload like this.
    const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
    expect(confirmChecked(pin, ["pin.md"]).exitCode).toBe(0);
    const database = cli.openDatabase();
    database.exec("BEGIN IMMEDIATE");
    database.run("UPDATE ops SET after_json = ? WHERE type = 'attest'", ["{}"]);
    database.exec("COMMIT");

    const output = cli.run(["changes"]);

    expect(output.exitCode).toBe(0);
    expect(output.stdout).toContain("  (path not kept)\n");
    expect(output.stdout).not.toContain("(path removed by a delete)");
    expect(output.stdout).not.toContain(pin);
    expect(output.stdout).not.toContain(SECRET);
  });

  it("keeps the usual line when no file was confirmed", () => {
    expect(cli.run(["changes"]).stdout).toBe(
      [
        "No changes by Lomet or an AI tool yet.",
        "Changes you make yourself are not listed here.",
        "",
      ].join("\n"),
    );
  });
});

describe("undo and a confirmed file", () => {
  function attestOpId(): string {
    const id = cli.openDatabase().get("SELECT id FROM ops WHERE type = 'attest'")?.id;
    if (typeof id !== "string") throw new Error("no attest op");
    return id;
  }

  it("refuses to undo the attest op, and puts nothing back", () => {
    const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
    expect(confirmChecked(pin, ["pin.md"]).exitCode).toBe(0);
    const opId = attestOpId();
    expect(opId).toMatch(new RegExp(`^${ID}$`, "u"));
    const opsBefore = opsRows();

    const output = cli.run(["undo", opId]);

    expect(output).toEqual({
      stdout: "",
      stderr: [
        `lomet: change ${opId}, a file confirmation, cannot be undone.`,
        "If the file still has the deleted text, remove it yourself.",
        "",
      ].join("\n"),
      exitCode: 1,
    });
    expect(opsRows()).toEqual(opsBefore);
    expect(pendingRecord()).toBeUndefined();
  });

  it("passes over the attest op when undo has no id, as it does a delete", () => {
    const [pin = ""] = deleteWaitingOn(SECRET, ["pin.md"]);
    expect(confirmChecked(pin, ["pin.md"]).exitCode).toBe(0);

    const output = cli.run(["undo"]);

    expect(output.stderr).toContain("lomet: there is no change of yours left to undo.");
    expect(pendingRecord()).toBeUndefined();
  });
});

describe("the confirm-checked arguments", () => {
  it.each([
    [
      ["delete", "--finish"],
      "lomet: `lomet delete` needs both --finish and --confirm-checked <path>.",
    ],
    [
      ["delete", "--confirm-checked", "x.md"],
      "lomet: `lomet delete` needs both --finish and --confirm-checked <path>.",
    ],
    [
      ["delete", "ID", "--confirm", "--finish", "--confirm-checked", "x.md"],
      "lomet: `--finish` and `--confirm` cannot be used together.",
    ],
    [
      ["delete", "--finish", "--confirm-checked", "x.md", "--also", "prompts"],
      "lomet: `--finish` and `--also` cannot be used together.",
    ],
    [
      ["delete", "--finish", "--confirm-checked", "x.md", "x.md"],
      "lomet: unexpected argument `x.md`.",
    ],
    [["delete", "--finish", "--confirm-checked="], "lomet: `--confirm-checked` needs a value."],
    [
      ["delete", "--finish=x.md", "--confirm-checked", "x.md"],
      "lomet: `--finish` has an invalid value `x.md`.",
    ],
  ])("refuses %j before anything opens", (argv, firstLine) => {
    const output = cli.run(argv, { typed: ["x.md"] });

    expect(output.exitCode).toBe(2);
    expect(output.stderr.split("\n")[0]).toBe(firstLine);
    expect(fs.existsSync(path.join(cli.dataDir, "brain.db"))).toBe(false);
  });

  it("never echoes a delete code typed after --confirm", () => {
    const output = cli.run(["delete", "ID", "--confirm", "ABC234", "--finish"]);

    expect(output.exitCode).toBe(2);
    expect(output.stderr).not.toContain("ABC234");
  });
});

describe("over MCP", () => {
  it("has no tool that finishes a delete or confirms a file", () => {
    expect(MCP_TOOL_NAMES).toEqual([
      "brain_remember",
      "brain_recall",
      "brain_expand",
      "brain_correct",
      "brain_forget",
      "brain_propose_lesson",
    ]);
  });
});
