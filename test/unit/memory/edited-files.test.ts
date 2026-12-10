// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Per-line, per-window and short-form HMAC fingerprints of files the user
// edited after a delete (docs/memory-design.md section 8.4). Keys are
// fixed test bytes, never a real machine key.

import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { timeBudgetMs } from "../../support/time-budget.js";
import type { FileStamp } from "../../../src/fs/safe-fs.js";
import {
  checkFile,
  checkFileStamped,
  editedFilesJson,
  HEAD_HEX_LENGTH,
  HEAD_LENGTH,
  mergeEditedFiles,
  normalizeLine,
  parseEditedFiles,
  recordHeldFile,
  SQUASHED_TEXT_LIMIT,
  usableLines,
  WINDOWS_PER_FORM,
  withoutTextSeen,
  type EditedViewFile,
  type KeptPrints,
} from "../../../src/memory/edited-files.js";
import type { ViewKey } from "../../../src/memory/view-key.js";
import {
  cleanFileText,
  needlesFor,
  QUOTE_MARKERS,
  squash,
} from "../../../src/memory/view-match.js";

const KEY_HEX = "42".repeat(32);

function testKey(keyHex: string = KEY_HEX, id: string = "c".repeat(32)): ViewKey {
  const keyBytes = Buffer.from(keyHex, "hex");
  return {
    id,
    hmacHex: (text) => createHmac("sha256", keyBytes).update(text, "utf8").digest("hex"),
  };
}

const key = testKey();
const filePath = "export/lomet-wiki/mine/notes.md";

type LinesRecord = Extract<EditedViewFile, { kind: "lines" }>;

function linesRecord(fileText: string, heldTexts: readonly string[]): LinesRecord {
  const record = recordHeldFile(filePath, fileText, heldTexts, key);
  if (record.kind !== "lines") throw new Error(`not checkable: ${JSON.stringify(record)}`);
  return record;
}

describe("normalizeLine", () => {
  it("trims and turns each run of Unicode white space into one space", () => {
    expect(normalizeLine("  my\t\tvault   code\u{3000} 4471 \r")).toBe("my vault code 4471");
  });

  it("trims white space that String.trim keeps, such as U+0085", () => {
    expect(normalizeLine("\u{0085}vault code\u{0085}")).toBe("vault code");
  });

  it("drops zero width spaces, tag characters, bidi controls and escape sequences", () => {
    expect(normalizeLine("my\u{200B} vault\u{E0041} \u{202E}code\u{001B}[31m 4471")).toBe(
      "my vault code 4471",
    );
  });

  it("drops U+FE0E and U+FE0F, even after an emoji", () => {
    expect(normalizeLine("I \u{2764}\u{FE0F} my vault code")).toBe("I \u{2764} my vault code");
    expect(normalizeLine("I \u{2764}\u{FE0E} my vault code")).toBe("I \u{2764} my vault code");
  });

  it("gives a line saved in NFD the same form as in NFC", () => {
    expect(normalizeLine("cafe\u{0301} vault code")).toBe(normalizeLine("caf\u{00E9} vault code"));
  });

  it("turns an NBSP into a space", () => {
    expect(normalizeLine("my\u{00A0}vault code")).toBe("my vault code");
  });

  it("stays linear on a very long line of white space and text", () => {
    const line = `${" \t".repeat(50_000)}x${"  ".repeat(50_000)}`;
    const started = performance.now();
    expect(normalizeLine(line)).toBe("x");
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});

describe("usableLines", () => {
  it("splits on newlines, drops a CR before each, and skips lines under 8 characters", () => {
    expect(usableLines("short\r\nthe vault code\r\n1234567\r\n12345678\n")).toEqual([
      "the vault code",
      "12345678",
    ]);
  });

  it("counts characters, not UTF-16 units", () => {
    expect(usableLines("😀😀😀😀😀😀😀")).toEqual([]);
    expect(usableLines("รหัสห้องนิรภัย")).toEqual(["รหัสห้องนิรภัย"]);
  });

  it("keeps each line once", () => {
    expect(usableLines("the vault code\nthe  vault code\n")).toEqual(["the vault code"]);
  });

  it("counts a line by what is left once invisible characters go", () => {
    expect(usableLines("PIN\u{200B}\u{200B}123\n")).toEqual([]);
  });
});

describe("recordHeldFile", () => {
  it("records HMACs of the deleted lines and of the file lines that held them, never the text", () => {
    const fileText = "# Notes\nMy vault code is 4471, keep it safe\nother line here\n";
    const record = linesRecord(fileText, ["vault code is 4471"]);
    expect(record).toMatchObject({
      kind: "lines",
      path: filePath,
      keyId: key.id,
      lineHmacs: [
        key.hmacHex("vault code is 4471"),
        key.hmacHex("My vault code is 4471, keep it safe"),
      ].sort(),
    });
    expect(JSON.stringify(record)).not.toContain("vault code is 4471");
  });

  it("is unverifiable when there is no key", () => {
    expect(
      recordHeldFile(filePath, "my vault code 4471\n", ["vault code 4471"], undefined),
    ).toEqual({ kind: "unverifiable", path: filePath, reason: "no-key" });
  });

  it("is unverifiable, not clean, when every line of a deleted text is under 8 characters", () => {
    expect(recordHeldFile(filePath, "PIN 4471 and more words here\n", ["4471"], key)).toEqual({
      kind: "unverifiable",
      path: filePath,
      reason: "no-lines",
    });
  });

  it("is unverifiable when any one of the deleted texts it holds is too short", () => {
    const fileText = "the vault code is 4471\nalso 9001\n";
    expect(
      recordHeldFile(filePath, fileText, ["the vault code is 4471", "9001"], key),
    ).toMatchObject({ kind: "unverifiable", reason: "no-lines" });
  });

  it("is unverifiable when the file holds a text whose escaped form is long enough only on a short line", () => {
    // `PIN\*123` is 8 characters, but the file holds `PIN*123`, which is 7.
    expect(recordHeldFile(filePath, "# Notes\nPIN*123\n", ["PIN*123"], key)).toEqual({
      kind: "unverifiable",
      path: filePath,
      reason: "no-lines",
    });
  });

  it("records a short text when the file holds only its escaped form, which is long enough", () => {
    const record = linesRecord("# Notes\nPIN\\*123\n", ["PIN*123"]);
    expect(record).toEqual({
      kind: "lines",
      path: filePath,
      keyId: key.id,
      lineHmacs: [key.hmacHex("PIN\\*123")],
      windowSets: [],
      shortForms: [expect.stringMatching(/^[0-9a-f]{64}$/u)],
      headHmacs: [expect.stringMatching(/^[0-9a-f]{3}$/u)],
    });
    expect(checkFile(record, "# Notes\nPIN\\*123\n", key)).toBe("text");
  });

  it("keeps no short form for a form under 8 characters", () => {
    // Only the escaped `PIN\*123` (8) is kept, not `PIN*123` (7).
    const record = linesRecord("# Notes\nPIN\\*123\n", ["PIN*123"]);
    expect(record.shortForms).toHaveLength(1);
    expect(checkFile(record, "door PIN\\*123 for now\n", key)).toBe("text");
    expect(checkFile(record, "door PIN*123 for now\n", key)).toBe("clean");
  });

  it("is unverifiable when control characters make the text long but the view form is short", () => {
    // As written it is 9 characters; without the controls it is `PIN1234`.
    const withControls = "PIN\u{0001}\u{0007}1234";
    expect(usableLines(withControls)).toEqual([]);
    expect(recordHeldFile(filePath, "# Notes\nPIN1234\n", [withControls], key)).toEqual({
      kind: "unverifiable",
      path: filePath,
      reason: "no-lines",
    });
    expect(
      recordHeldFile(filePath, "the door is PIN1234 for now\n", [withControls], key),
    ).toMatchObject({ kind: "unverifiable", reason: "no-lines" });
  });

  it("records the lines and forms when every line holding the text is long enough", () => {
    const deleted = "PIN*1234 door";
    const fileText = "# Notes\nfront PIN*1234 door code\nback PIN\\*1234 door\n";
    const record = linesRecord(fileText, [deleted]);
    expect(record.lineHmacs).toEqual(
      [
        key.hmacHex("front PIN*1234 door code"),
        key.hmacHex("back PIN\\*1234 door"),
        key.hmacHex(deleted),
        key.hmacHex("PIN\\*1234 door"),
      ].sort(),
    );
    expect(checkFile(record, fileText, key)).toBe("text");
    expect(checkFile(record, "# Notes\nPIN*1234 door\n", key)).toBe("text");
    expect(checkFile(record, "# Notes\nfront door code\n", key)).toBe("clean");
  });
});

describe("recording a line the user's editor changed in ways that draw nothing", () => {
  const deleted = "my secret note";

  it.each([
    ["a zero width space", "my secret\u{200B} note here\n"],
    ["a tag character", "my secret\u{E0041} note here\n"],
    ["an NBSP", "my secret\u{00A0}note here\n"],
  ])("records lines, not no-lines, for %s, and still finds it", (_label, fileText) => {
    const record = linesRecord(fileText, [deleted]);
    expect(checkFile(record, fileText, key)).toBe("text");
  });

  it("records lines for U+FE0F in the file and not in the text, and still finds it", () => {
    const fileText = "I \u{2764}\u{FE0F} my secret\n";
    const record = linesRecord(fileText, ["I \u{2764} my secret"]);
    expect(checkFile(record, fileText, key)).toBe("text");
  });

  it("records lines for U+FE0F in the text and not in the file, and still finds it", () => {
    const fileText = "I \u{2764} my secret\n";
    const record = linesRecord(fileText, ["I \u{2764}\u{FE0F} my secret"]);
    expect(checkFile(record, fileText, key)).toBe("text");
  });

  it("still finds the line after the user saves it in NFD", () => {
    const record = linesRecord("le caf\u{00E9} secret est ici\n", ["caf\u{00E9} secret"]);
    expect(checkFile(record, "le cafe\u{0301} secret est ici\n", key)).toBe("text");
  });

  it("still finds the line after an editor puts a zero width space into it", () => {
    const record = linesRecord(`todo: ${deleted}, rotate it\n`, [deleted]);
    expect(checkFile(record, `todo: my\u{200B} secret note, rotate it\n`, key)).toBe("text");
  });

  it("is clean for a file that holds a longer word that starts with the text", () => {
    const record = linesRecord(`${deleted} here\n`, [deleted]);
    expect(checkFile(record, "my secretive notebook\n", key)).toBe("clean");
    expect(checkFile(record, "my secretive\u{200B} notebook\n", key)).toBe("clean");
  });
});

describe("recording a file that holds the text on one line and wrapped as well", () => {
  const deleted = "the vault code is 4471";

  it("finds the wrapped copy after the user removes the one-line copy", () => {
    const fileText = `# Notes\n${deleted}\nlater: the vault code\nis 4471\n`;
    const record = linesRecord(fileText, [deleted]);
    expect(checkFile(record, "# Notes\nlater: the vault code\nis 4471\n", key)).toBe("text");
  });

  it("is unverifiable when the delete check finds a copy off the recorded lines that the record cannot find", () => {
    // The raw search finds `my vault code` with U+0301 after it; once in NFC
    // the last letter is another character, so no line holds it, and the
    // short form of a text of 13 characters is not in the squashed file.
    const fileText = "# Notes\nmy vault code\nalso my vault code\u{0301} here\n";
    expect(recordHeldFile(filePath, fileText, ["my vault code"], key)).toEqual({
      kind: "unverifiable",
      path: filePath,
      reason: "no-lines",
    });
  });
});

describe("recording a file where a copy starts on a holding line and runs onto the next", () => {
  it("records lines for a short text, and finds that copy by its short form after the first goes", () => {
    // Removing `PIN 4471 then ` later leaves `PIN\n4471`, which the delete
    // check still finds; no line of 8 characters is left to find it.
    const record = linesRecord("PIN 4471 then PIN\n4471\n", ["PIN 4471"]);
    expect(checkFile(record, "PIN\n4471\n", key)).toBe("text");
  });

  it("is unverifiable for a text with neither windows nor a short form", () => {
    // 17 characters with only 3 different windows of 12, too long to be short.
    const repeated = "ab ab ab ab ab ab";
    expect(
      recordHeldFile(filePath, `x ${repeated} then ab ab ab\nab ab ab\n`, [repeated], key),
    ).toEqual({ kind: "unverifiable", path: filePath, reason: "no-lines" });
  });

  it("records lines for a text with windows, and finds that copy after the first goes", () => {
    const deleted = "the vault code is 4471";
    const record = linesRecord(`${deleted} and the vault code\nis 4471\n`, [deleted]);
    expect(checkFile(record, "and the vault code\nis 4471\n", key)).toBe("text");
  });
});

describe("finding the text after a wrap or a move (windows)", () => {
  const deleted = "a long card about the secret server password rotation";
  const record = linesRecord(`- ${deleted} ^f-abc123def456\n`, [deleted]);

  it("keeps one set of windows per form, each of the same size", () => {
    expect(record.windowSets.length).toBeGreaterThan(0);
    expect(record.windowSets.every((set) => set.length === WINDOWS_PER_FORM)).toBe(true);
  });

  it("finds the text after the user's editor hard-wraps its line", () => {
    const wrapped = "- a long card about the secret\n  server password rotation ^f-abc123def456\n";
    expect(checkFile(record, wrapped, key)).toBe("text");
  });

  it("finds the text after a CRLF wrap in NFD with a zero width space", () => {
    const record2 = linesRecord("le caf\u{00E9} du secret serveur ici\n", [
      "le caf\u{00E9} du secret serveur",
    ]);
    expect(checkFile(record2, "le cafe\u{0301} du\r\nsecret\u{200B} serveur\r\n", key)).toBe(
      "text",
    );
  });

  it("finds the text in a blockquote that the user wrapped", () => {
    expect(
      checkFile(record, "> a long card about the secret\n> server password rotation\n", key),
    ).toBe("text");
  });

  it("finds the text moved into a different longer line", () => {
    expect(checkFile(record, `now: ${deleted}, and more words after it\n`, key)).toBe("text");
  });

  it("finds Thai text that the editor wrapped with no space", () => {
    const thai = "ข้อมูลลับของวินคือรหัสผ่านเซิร์ฟเวอร์";
    const thaiRecord = linesRecord(`${thai}\n`, [thai]);
    expect(checkFile(thaiRecord, "ข้อมูลลับของวินคือรหัส\nผ่านเซิร์ฟเวอร์\n", key)).toBe("text");
  });

  it("is clean once the text is gone, with a few of its words left, and for other text", () => {
    // No 12 characters in a row of the text are left.
    expect(checkFile(record, "- a card about rotation\n", key)).toBe("clean");
    expect(checkFile(record, "my secretive notebook\n", key)).toBe("clean");
  });

  it("is clean when the chosen windows are there close together, but out of order", () => {
    // The windows the test key chose for the plain form, put in reverse order
    // in under 244 characters, so only the order rule can reject them.
    const windows = Array.from({ length: deleted.length - 11 }, (_, start) =>
      deleted.slice(start, start + 12),
    );
    const [plainSet = []] = record.windowSets.filter((set) =>
      set.every((windowHmac) => windows.some((window) => key.hmacHex(window) === windowHmac)),
    );
    expect(plainSet).toHaveLength(WINDOWS_PER_FORM);
    const chosen = plainSet.map(
      (windowHmac) => windows.find((window) => key.hmacHex(window) === windowHmac) ?? "",
    );
    const reversed = [...chosen].reverse().join(" | ");
    expect(reversed.length).toBeLessThan(244);
    expect(checkFile(record, `${chosen.join(" | ")}\n`, key)).toBe("text");
    expect(checkFile(record, `${reversed}\n`, key)).toBe("clean");
  });

  it("is clean when every window of the text is there in order, but far apart", () => {
    const windows = Array.from({ length: deleted.length - 11 }, (_, start) =>
      deleted.slice(start, start + 12),
    );
    const filler = ` ${"lorem ipsum ".repeat(30)}`;
    expect(checkFile(record, `${windows.join(filler)}\n`, key)).toBe("clean");
  });

  it("has no windows for a text under 15 characters, only one short form", () => {
    for (const short of ["PIN 4471", "the vault 4471"]) {
      const shortRecord = linesRecord(`door: ${short} here\n`, [short]);
      expect(shortRecord.windowSets).toEqual([]);
      expect(shortRecord.shortForms).toHaveLength(1);
    }
  });

  it("keeps no short form for a form that has 4 windows", () => {
    expect(record.shortForms).toEqual([]);
    // 15 characters: exactly 4 windows.
    const fifteen = linesRecord("door: secret code 771 here\n", ["secret code 771"]);
    expect(fifteen.windowSets).toHaveLength(1);
    expect(fifteen.shortForms).toEqual([]);
  });

  it("finds a text longer than the window span by its start", () => {
    const long = `${"the vault code is 4471 and ".repeat(12)}done`;
    const longRecord = linesRecord(`${long}\n`, [long]);
    const wrapped = long.replaceAll("4471 and", "4471\nand");
    expect(checkFile(longRecord, `${wrapped}\n`, key)).toBe("text");
  });

  it("checks a long file in a short time", () => {
    const started = performance.now();
    expect(checkFile(record, `${"lorem ipsum dolor sit amet ".repeat(20_000)}\n`, key)).toBe(
      "clean",
    );
    // 8 s is 4x the old 2 s bound, same ratio as the 250 ms -> 1000 ms
    // adversarial tests (load-dependent, still catches a quadratic check).
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(8000));
  });
});

describe("finding a short text after a wrap or an edit to its line (short forms)", () => {
  const deleted = "secret code 77";
  const fileText = `notes about ${deleted} today\n`;
  const record = linesRecord(fileText, [deleted]);

  it("finds the text after the user edits another word of its line", () => {
    expect(checkFile(record, `Notes about ${deleted} today\n`, key)).toBe("text");
  });

  it("finds the text after the user rewraps its line to 2 lines", () => {
    expect(checkFile(record, "notes about secret\ncode 77 today\n", key)).toBe("text");
  });

  it.each([
    ["a CRLF wrap in a blockquote", "> notes about secret\r\n> code 77 today\r\n"],
    ["a zero width space put into it", "notes about secret\u{200B} code 77 today\n"],
    ["a move to a line of other words", "# Later\nthe secret code 77 is old\n"],
  ])("finds the text after %s", (_label, changed) => {
    expect(checkFile(record, changed, key)).toBe("text");
  });

  it("finds short Thai text that the editor wrapped with no space", () => {
    const thai = "รหัสเซฟ 4471";
    const thaiRecord = linesRecord(`ตู้: ${thai} นะ\n`, [thai]);
    expect(checkFile(thaiRecord, "ตู้: รหัส\nเซฟ 4471 นะ\n", key)).toBe("text");
  });

  it("is unverifiable, not clean, for Thai text that is 8 characters as a line but 7 squashed", () => {
    // `รหัส ลับ` loses its space between Thai letters once squashed, so it
    // could get no short form, and an edit to another word would hide it.
    expect(recordHeldFile(filePath, "บันทึก รหัส ลับ วันนี้\n", ["รหัส ลับ"], key)).toEqual({
      kind: "unverifiable",
      path: filePath,
      reason: "no-lines",
    });
  });

  it("is clean once the text is removed", () => {
    expect(checkFile(record, "Notes about today\n", key)).toBe("clean");
    expect(checkFile(record, "notes about secret\ntoday\n", key)).toBe("clean");
  });

  it("is clean for a different short text of the same length in a long line", () => {
    expect(checkFile(record, "notes about secret code 78 today\n", key)).toBe("clean");
    expect(checkFile(record, "notes about the door pin 51 today\n", key)).toBe("clean");
  });

  it("keeps one HMAC for the form, never the text, a plain SHA-256 or a line's value", () => {
    expect(record.shortForms).toHaveLength(1);
    const [shortForm = ""] = record.shortForms;
    expect(shortForm).toMatch(/^[0-9a-f]{64}$/u);
    expect(shortForm).not.toBe(createHash("sha256").update(deleted, "utf8").digest("hex"));
    // The line HMAC of the text itself is kept too, and is another value, so
    // the record does not tell which line is a whole short form.
    expect(record.lineHmacs).toContain(key.hmacHex(deleted));
    expect(record.lineHmacs).not.toContain(shortForm);
    expect(JSON.stringify(editedFilesJson([record]))).not.toContain("code 77");
  });

  it("keeps one short form per form that differs, and no length", () => {
    // As written and as the view escapes it: `PIN*1234 x`, `PIN\*1234 x`.
    const escaped = linesRecord("door PIN*1234 x here\n", ["PIN*1234 x"]);
    expect(escaped.shortForms).toHaveLength(2);
    expect(Object.keys(editedFilesJson([escaped])[0] ?? {})).toEqual([
      "path",
      "keyId",
      "lineHmacs",
      "shortForms",
      "headHmacs",
    ]);
  });

  it("checks a record from before short forms by its lines only (the documented limit)", () => {
    const older: EditedViewFile = { ...record, shortForms: [] };
    expect(checkFile(older, fileText, key)).toBe("text");
    expect(checkFile(older, `Notes about ${deleted} today\n`, key)).toBe("clean");
    expect(checkFile(older, "notes about secret\ncode 77 today\n", key)).toBe("clean");
  });

  it("records and checks a long file with a short form in a short time", () => {
    const lorem = "lorem ipsum dolor sit amet ".repeat(20_000);
    const started = performance.now();
    const longRecord = linesRecord(`${lorem}\n${fileText}`, [deleted]);
    expect(longRecord.shortForms).toHaveLength(1);
    expect(checkFile(longRecord, `${lorem}\nNotes about ${deleted} today\n`, key)).toBe("text");
    expect(checkFile(longRecord, `${lorem}\nNotes about today\n`, key)).toBe("clean");
    // The same 8 s bound as the long-file window check: load-dependent, and
    // a check that is quadratic in the file still takes far longer.
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(8000));
  });

  it("checks a file with no repeated pieces in a short time", () => {
    // Seeded pseudo-random words, about 50 KB, so the cache of pieces with
    // no match never helps and every piece is HMACed (about 0.6 s here).
    let seed = 7;
    const randomWords = Array.from({ length: 7_000 }, () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed.toString(36);
    }).join(" ");
    expect(randomWords.length).toBeGreaterThan(45_000);
    const started = performance.now();
    expect(checkFile(record, `${randomWords}\n`, key)).toBe("clean");
    // Linear: 7 HMACs per character at most. A scan quadratic in the file
    // would be minutes at this size.
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(8000));
  });
});

describe("checkFile", () => {
  const deleted = "the vault code is 4471";
  const record = linesRecord(`# Notes\n${deleted}\n`, [deleted]);

  it("finds a deleted line that is still there after other lines changed", () => {
    expect(checkFile(record, `# Notes, rewritten\nnew line here\n${deleted}\n`, key)).toBe("text");
  });

  it("finds it again after the same whitespace normalize and CRLF", () => {
    expect(checkFile(record, "  the vault   code\tis 4471  \r\n", key)).toBe("text");
  });

  it("is clean when only other lines are left", () => {
    expect(checkFile(record, "# Notes\nsomething else entirely\n", key)).toBe("clean");
  });

  it("finds a recorded line that held the text inside a longer line", () => {
    const inside = linesRecord("todo: the vault code is 4471, rotate soon\n", [deleted]);
    expect(checkFile(inside, "# added\ntodo: the vault code is 4471, rotate soon\n", key)).toBe(
      "text",
    );
  });

  it("finds a short text moved into a different longer line", () => {
    const short = linesRecord("door: PIN 4471 here\n", ["PIN 4471"]);
    expect(checkFile(short, "now: PIN 4471 in a new sentence\n", key)).toBe("text");
  });

  it("finds a line that only appears as the view escapes it", () => {
    const shared = "shared [text] in a card";
    const page = linesRecord(`- shared \\[text\\] in a card ^f-abc123def456\n`, [shared]);
    expect(checkFile(page, "shared \\[text\\] in a card\n", key)).toBe("text");
  });

  it("cannot tell without the key, or with another key", () => {
    expect(checkFile(record, `${deleted}\n`, undefined)).toBe("unknown");
    expect(checkFile(record, `${deleted}\n`, testKey("43".repeat(32), "d".repeat(32)))).toBe(
      "unknown",
    );
  });

  it("finds a line recorded by an older Lomet, which kept its zero width space and NFD", () => {
    // The HMAC pass only trimmed and joined white space.
    const line = "my secret\u{200B} cafe\u{0301} note";
    const older: EditedViewFile = {
      kind: "lines",
      path: filePath,
      keyId: key.id,
      lineHmacs: [key.hmacHex(line)],
      windowSets: [],
      shortForms: [],
    };
    expect(checkFile(older, `# Notes\n  ${line}  \n`, key)).toBe("text");
    expect(checkFile(older, "# Notes\nnothing here now\n", key)).toBe("clean");
  });

  it("cannot tell for a legacy record, whatever the file holds", () => {
    const legacy: EditedViewFile = { kind: "unverifiable", path: filePath, reason: "legacy" };
    expect(checkFile(legacy, "anything at all\n", key)).toBe("unknown");
  });
});

describe("guessing a short secret from the record", () => {
  it("cannot be done without the key: no value is a plain SHA-256 of a line, the text or the file", () => {
    const fileText = "PIN 4471\n";
    const record = linesRecord(fileText, ["PIN 4471"]);
    const recorded = new Set([
      ...record.lineHmacs,
      ...record.windowSets.flat(),
      ...record.shortForms,
    ]);
    expect(record.shortForms).toHaveLength(1);
    const sha256 = (text: string): string =>
      createHash("sha256").update(text, "utf8").digest("hex");
    const guesses: string[] = [];
    for (let pin = 0; pin < 10_000; pin++) {
      const line = `PIN ${String(pin).padStart(4, "0")}`;
      guesses.push(sha256(line), sha256(`${line}\n`));
    }
    expect(guesses.filter((guess) => recorded.has(guess))).toEqual([]);
    // With the key, only the same normalized line matches.
    expect(checkFile(record, "PIN 4471\n", key)).toBe("text");
    expect(checkFile(record, "PIN 4472\n", key)).toBe("clean");
    expect(checkFile(record, "PIN  4471 \r\n", key)).toBe("text");
  });

  it("holds no window as plain text or as a plain SHA-256", () => {
    const deleted = "the vault code is 4471";
    const record = linesRecord(`${deleted}\n`, [deleted]);
    const stored = JSON.stringify(editedFilesJson([record]));
    expect(stored).not.toContain("vault code is 4471");
    expect(stored).not.toContain(createHash("sha256").update("e is 4471").digest("hex"));
  });
});

describe("mergeEditedFiles", () => {
  const first: EditedViewFile = {
    kind: "lines",
    path: filePath,
    keyId: key.id,
    lineHmacs: ["b".repeat(64)],
    windowSets: [["1".repeat(64), "2".repeat(64), "3".repeat(64), "4".repeat(64)]],
    shortForms: ["e".repeat(64), "f".repeat(64)],
  };

  it("joins the HMACs, windows and short forms of one path made with the same key", () => {
    const second: EditedViewFile = {
      ...first,
      lineHmacs: ["a".repeat(64)],
      windowSets: [["5".repeat(64), "6".repeat(64), "7".repeat(64), "8".repeat(64)]],
      shortForms: ["f".repeat(64), "d".repeat(64)],
    };
    expect(mergeEditedFiles([first], [second])).toEqual([
      {
        ...first,
        lineHmacs: ["a".repeat(64), "b".repeat(64)],
        windowSets: [...first.windowSets, ...second.windowSets],
        shortForms: ["d".repeat(64), "e".repeat(64), "f".repeat(64)],
      },
    ]);
  });

  it("keeps a page mark only when both records of the path have it", () => {
    const page: EditedViewFile = { ...first, page: true };
    expect(mergeEditedFiles([page], [page])[0]?.page).toBe(true);
    expect(mergeEditedFiles([page], [first])[0]?.page).toBeUndefined();
  });

  const firstPrints: KeptPrints = {
    keyId: first.keyId,
    lineHmacs: first.lineHmacs,
    windowSets: first.windowSets,
    shortForms: first.shortForms,
  };

  it.each(["no-lines", "unreadable"] as const)(
    "keeps a path Lomet cannot check (%s) as one it cannot check, with the other delete's HMACs",
    (reason) => {
      const pin: EditedViewFile = { kind: "unverifiable", path: filePath, reason };
      const kept = { ...pin, prints: [firstPrints] };
      expect(mergeEditedFiles([pin], [first])).toEqual([kept]);
      expect(mergeEditedFiles([first], [pin])).toEqual([kept]);
    },
  );

  // Records of one path from two deletes: one unreadable, or two keys.
  const lines1: EditedViewFile = {
    kind: "lines",
    path: "mine/a.md",
    keyId: "1".repeat(32),
    lineHmacs: ["aa".repeat(32)],
    windowSets: [],
    shortForms: [],
  };
  const lines2: EditedViewFile = { ...lines1, keyId: "2".repeat(32), lineHmacs: ["bb".repeat(32)] };
  const unreadable: EditedViewFile = {
    kind: "unverifiable",
    path: "mine/a.md",
    reason: "unreadable",
  };

  it("keeps the HMACs of a delete joined after one that could not read the file, in either order", () => {
    const expected = [
      {
        kind: "unverifiable",
        path: "mine/a.md",
        reason: "unreadable",
        prints: [
          { keyId: "1".repeat(32), lineHmacs: ["aa".repeat(32)], windowSets: [], shortForms: [] },
        ],
      },
    ];
    expect(mergeEditedFiles([unreadable], [lines1])).toEqual(expected);
    expect(mergeEditedFiles([lines1], [unreadable])).toEqual(expected);
  });

  it("cannot check a path recorded with two different keys, and keeps both keys' HMACs", () => {
    expect(mergeEditedFiles([lines1], [lines2])).toEqual([
      {
        kind: "unverifiable",
        path: "mine/a.md",
        reason: "no-key",
        prints: [
          { keyId: "1".repeat(32), lineHmacs: ["aa".repeat(32)], windowSets: [], shortForms: [] },
          { keyId: "2".repeat(32), lineHmacs: ["bb".repeat(32)], windowSets: [], shortForms: [] },
        ],
      },
    ]);
  });

  it("joins kept HMACs of the same key and keeps those of another key apart", () => {
    const sameKey: EditedViewFile = {
      ...lines1,
      lineHmacs: ["cc".repeat(32)],
      windowSets: [["1".repeat(64), "2".repeat(64), "3".repeat(64), "4".repeat(64)]],
      shortForms: ["e".repeat(64)],
    };
    const joined = mergeEditedFiles(mergeEditedFiles([unreadable], [lines1]), [lines2, sameKey]);
    expect(joined).toEqual([
      {
        kind: "unverifiable",
        path: "mine/a.md",
        reason: "unreadable",
        prints: [
          {
            keyId: "1".repeat(32),
            lineHmacs: ["aa".repeat(32), "cc".repeat(32)],
            windowSets: sameKey.windowSets,
            shortForms: ["e".repeat(64)],
          },
          { keyId: "2".repeat(32), lineHmacs: ["bb".repeat(32)], windowSets: [], shortForms: [] },
        ],
      },
    ]);
  });

  it("keeps the first reason and every kept HMAC when two unverifiable records join", () => {
    const noLinesKept: EditedViewFile = {
      kind: "unverifiable",
      path: "mine/a.md",
      reason: "no-lines",
      prints: [
        { keyId: "2".repeat(32), lineHmacs: ["bb".repeat(32)], windowSets: [], shortForms: [] },
      ],
    };
    const unreadableKept = mergeEditedFiles([unreadable], [lines1]);
    expect(mergeEditedFiles(unreadableKept, [noLinesKept])).toEqual([
      {
        kind: "unverifiable",
        path: "mine/a.md",
        reason: "unreadable",
        prints: [
          { keyId: "1".repeat(32), lineHmacs: ["aa".repeat(32)], windowSets: [], shortForms: [] },
          { keyId: "2".repeat(32), lineHmacs: ["bb".repeat(32)], windowSets: [], shortForms: [] },
        ],
      },
    ]);
    expect(mergeEditedFiles([noLinesKept], [unreadable])).toEqual([noLinesKept]);
    expect(mergeEditedFiles([unreadable], [{ ...unreadable, reason: "legacy" }])).toEqual([
      unreadable,
    ]);
  });

  it("reads back a joined record with its reason and kept HMACs", () => {
    const withWindows: EditedViewFile = {
      ...lines1,
      windowSets: [["1".repeat(64), "2".repeat(64), "3".repeat(64), "4".repeat(64)]],
      shortForms: ["e".repeat(64)],
    };
    const joined = mergeEditedFiles(mergeEditedFiles([unreadable], [withWindows]), [lines2]);
    expect(parseEditedFiles(JSON.parse(JSON.stringify(editedFilesJson(joined))))).toEqual({
      files: joined,
      legacyHashes: false,
    });
  });
});

describe("checking a file whose record keeps HMACs beside its reason", () => {
  const deleted = "the vault code is 4471";
  const recorded = linesRecord(`# Notes\n${deleted}\n`, [deleted]);
  const pin: EditedViewFile = { kind: "unverifiable", path: filePath, reason: "no-lines" };
  const [joined] = mergeEditedFiles([pin], [recorded]);
  const otherKey = testKey("43".repeat(32), "d".repeat(32));

  it("finds the text when a kept HMAC of the current key is in the file", () => {
    expect(joined?.kind).toBe("unverifiable");
    expect(joined && checkFile(joined, `# Notes\nPIN 123\n${deleted}\n`, key)).toBe("text");
  });

  it("finds the text by a kept window after a wrap", () => {
    const wrapped = "the vault code\nis 4471, rotate it\n";
    expect(checkFile(recorded, wrapped, key)).toBe("text");
    expect(joined && checkFile(joined, wrapped, key)).toBe("text");
  });

  it("finds the text by the key that made it when two keys recorded the file", () => {
    const otherText = "another secret sentence here";
    const byOtherKey = recordHeldFile(filePath, `${otherText}\n`, [otherText], otherKey);
    expect(byOtherKey.kind).toBe("lines");
    const [twoKeys] = mergeEditedFiles([recorded], [byOtherKey]);
    expect(twoKeys).toMatchObject({ kind: "unverifiable", reason: "no-key" });
    expect(twoKeys && checkFile(twoKeys, `${deleted}\n`, key)).toBe("text");
    expect(twoKeys && checkFile(twoKeys, `${otherText}\n`, otherKey)).toBe("text");
    expect(twoKeys && checkFile(twoKeys, `${otherText}\n`, key)).toBe("unknown");
  });

  it("cannot tell, never clean, when no kept HMAC is in the file", () => {
    expect(checkFile(recorded, "# Notes\nPIN 123\n", key)).toBe("clean");
    expect(joined && checkFile(joined, "# Notes\nPIN 123\n", key)).toBe("unknown");
    expect(joined && checkFile(joined, "", key)).toBe("unknown");
  });

  it("cannot tell without the key, or with a key it kept nothing for", () => {
    expect(joined && checkFile(joined, `${deleted}\n`, undefined)).toBe("unknown");
    expect(joined && checkFile(joined, `${deleted}\n`, otherKey)).toBe("unknown");
  });

  it("cannot tell for an older record with no kept HMACs, whatever the file holds", () => {
    const parsed = parseEditedFiles([{ path: filePath, unverifiable: "unreadable" }]);
    expect(parsed).toEqual({
      files: [{ kind: "unverifiable", path: filePath, reason: "unreadable" }],
      legacyHashes: false,
    });
    const [older] = parsed?.files ?? [];
    for (const fileText of ["", "nothing secret here\n", `${deleted}\n`]) {
      expect(older && checkFile(older, fileText, key)).toBe("unknown");
    }
  });
});

describe("parseEditedFiles", () => {
  it("reads back the page mark it writes", () => {
    const page: EditedViewFile = {
      kind: "lines",
      path: filePath,
      keyId: "c".repeat(32),
      lineHmacs: ["a".repeat(64)],
      windowSets: [],
      shortForms: [],
      page: true,
    };
    const unchecked: EditedViewFile = {
      kind: "unverifiable",
      path: filePath,
      reason: "no-lines",
      page: true,
    };
    const stored: unknown = JSON.parse(JSON.stringify(editedFilesJson([page, unchecked])));
    expect(parseEditedFiles(stored)).toEqual({ files: [page, unchecked], legacyHashes: false });
  });

  it("reads an older record with a SHA-256 as legacy, never as a hash to compare", () => {
    expect(parseEditedFiles([{ path: filePath, sha256: "d".repeat(64) }])).toEqual({
      files: [{ kind: "unverifiable", path: filePath, reason: "legacy" }],
      legacyHashes: true,
    });
  });

  it("reads an entry with a key id that is not 32 hex digits as one Lomet cannot check", () => {
    expect(parseEditedFiles([{ path: filePath, keyId: "x", lineHmacs: ["a".repeat(64)] }])).toEqual(
      {
        files: [{ kind: "unverifiable", path: filePath, reason: "unreadable" }],
        legacyHashes: false,
      },
    );
  });

  it("reads a record from before windows and short forms as one with neither", () => {
    const keyId = "c".repeat(32);
    expect(parseEditedFiles([{ path: filePath, keyId, lineHmacs: ["a".repeat(64)] }])).toEqual({
      files: [
        {
          kind: "lines",
          path: filePath,
          keyId,
          lineHmacs: ["a".repeat(64)],
          windowSets: [],
          shortForms: [],
        },
      ],
      legacyHashes: false,
    });
  });

  it("writes a record with no windows and no short forms as the HMAC pass did", () => {
    const keyId = "c".repeat(32);
    const plain: EditedViewFile = {
      kind: "lines",
      path: filePath,
      keyId,
      lineHmacs: ["a".repeat(64)],
      windowSets: [],
      shortForms: [],
    };
    expect(JSON.stringify(editedFilesJson([plain]))).toBe(
      JSON.stringify([{ path: filePath, keyId, lineHmacs: ["a".repeat(64)] }]),
    );
  });

  it.each([
    ["windows", "the vault code is 4471"],
    ["short forms", "secret code 77"],
  ])("reads back what it writes, %s included", (_label, deleted) => {
    const record = linesRecord(`notes: ${deleted}\n`, [deleted]);
    expect(record.windowSets.length + record.shortForms.length).toBeGreaterThan(0);
    expect(parseEditedFiles(JSON.parse(JSON.stringify(editedFilesJson([record]))))).toEqual({
      files: [record],
      legacyHashes: false,
    });
  });

  it("reads short forms it cannot parse as a file Lomet cannot check, never a clean one", () => {
    const keyId = "c".repeat(32);
    for (const shortForms of [
      {},
      "a".repeat(64),
      ["x"],
      [7],
      ["A".repeat(64)],
      [["a".repeat(64)]],
    ]) {
      const parsed = parseEditedFiles([
        { path: filePath, keyId, lineHmacs: ["a".repeat(64)], shortForms },
      ]);
      expect(parsed).toEqual({
        files: [{ kind: "unverifiable", path: filePath, reason: "unreadable" }],
        legacyHashes: false,
      });
      const [file] = parsed?.files ?? [];
      expect(file && checkFile(file, "nothing secret here\n", key)).toBe("unknown");
    }
  });

  it("reads windows it cannot parse as a file Lomet cannot check", () => {
    const keyId = "c".repeat(32);
    for (const windowSets of [{}, [["a".repeat(64)]], [["x", "y", "z", "w"]]]) {
      expect(
        parseEditedFiles([{ path: filePath, keyId, lineHmacs: ["a".repeat(64)], windowSets }]),
      ).toEqual({
        files: [{ kind: "unverifiable", path: filePath, reason: "unreadable" }],
        legacyHashes: false,
      });
    }
  });

  const keptGroup = {
    keyId: "c".repeat(32),
    lineHmacs: ["a".repeat(64)],
    windowSets: [],
    shortForms: [],
  };

  it("writes kept HMACs under prints, never as a key id and line HMACs an older Lomet reads as lines", () => {
    const kept: EditedViewFile = {
      kind: "unverifiable",
      path: filePath,
      reason: "no-lines",
      prints: [keptGroup],
    };
    const [stored = {}] = editedFilesJson([kept]);
    expect(stored).toEqual({
      path: filePath,
      unverifiable: "no-lines",
      prints: [{ keyId: "c".repeat(32), lineHmacs: ["a".repeat(64)] }],
    });
    expect(Object.keys(stored)).toEqual(["path", "unverifiable", "prints"]);
  });

  it("writes an unverifiable record with nothing kept as it did before", () => {
    const plain: EditedViewFile = { kind: "unverifiable", path: filePath, reason: "unreadable" };
    expect(JSON.stringify(editedFilesJson([plain]))).toBe(
      JSON.stringify([{ path: filePath, unverifiable: "unreadable" }]),
    );
    expect(parseEditedFiles([{ path: filePath, unverifiable: "unreadable", prints: [] }])).toEqual({
      files: [plain],
      legacyHashes: false,
    });
  });

  it("reads kept HMACs it cannot parse as a file Lomet cannot check, with none of them used", () => {
    for (const prints of [
      {},
      "a".repeat(64),
      [7],
      [null],
      [{ keyId: "x", lineHmacs: ["a".repeat(64)] }],
      [{ keyId: "c".repeat(32), lineHmacs: [] }],
      [{ keyId: "c".repeat(32), lineHmacs: ["x"] }],
      [{ keyId: "c".repeat(32) }],
      [{ ...keptGroup, shortForms: ["x"] }],
      [{ ...keptGroup, windowSets: [["a".repeat(64)]] }],
      [keptGroup, { keyId: "c".repeat(32), lineHmacs: ["x"] }],
    ]) {
      const parsed = parseEditedFiles([{ path: filePath, unverifiable: "no-lines", prints }]);
      expect(parsed).toEqual({
        files: [{ kind: "unverifiable", path: filePath, reason: "unreadable" }],
        legacyHashes: false,
      });
      const [file] = parsed?.files ?? [];
      expect(file && checkFile(file, "nothing secret here\n", key)).toBe("unknown");
    }
  });

  it("is undefined only for a value that is not a list", () => {
    expect(parseEditedFiles({ path: filePath })).toBeUndefined();
  });
});

/** A stamp as safe-fs gives it; `at` stands for the file's times. */
function stampOf(size: number, at = 1_700_000_000_000_000_000n): FileStamp {
  return { size: BigInt(size), mtimeNs: at, ctimeNs: at, ino: 42n, dev: 7n };
}

const HEX_64 = /^[0-9a-f]{64}$/u;

describe("keeping a found text for a file that has not changed", () => {
  const deleted = "the vault code is 4471";
  const fileText = `# Notes\n${deleted}\n`;
  const record = linesRecord(fileText, [deleted]);
  const stamp = stampOf(fileText.length);

  function seen(file: EditedViewFile = record): EditedViewFile {
    const checked = checkFileStamped(file, fileText, stamp, key);
    expect(checked.found).toBe("text");
    return checked.file;
  }

  it("keeps one keyed value when a check finds the text", () => {
    const cached = seen();
    expect(cached.textSeen).toMatch(HEX_64);
    expect(withoutTextSeen(cached)).toEqual(record);
  });

  it("finds the text again from the kept value, with no scan, while the stamp is the same", () => {
    // The text given is clean: only the kept value can say "text" here.
    const cached = seen();
    expect(checkFileStamped(cached, "nothing here now\n", stamp, key)).toEqual({
      found: "text",
      file: cached,
    });
  });

  it.each([
    ["size", { ...stamp, size: stamp.size + 1n }],
    ["modification time", { ...stamp, mtimeNs: stamp.mtimeNs + 1n }],
    ["change time", { ...stamp, ctimeNs: stamp.ctimeNs + 1n }],
    ["inode", { ...stamp, ino: stamp.ino + 1n }],
    ["device", { ...stamp, dev: stamp.dev + 1n }],
  ])("scans again when the file's %s changed, and keeps no value once clean", (_label, changed) => {
    const cached = seen();
    expect(checkFileStamped(cached, "nothing here now\n", changed, key)).toEqual({
      found: "clean",
      file: record,
    });
    const still = checkFileStamped(cached, fileText, changed, key);
    expect(still.found).toBe("text");
    expect(still.file.textSeen).toMatch(HEX_64);
    expect(still.file.textSeen).not.toBe(cached.textSeen);
  });

  it("scans again, and keeps nothing, when the file changed while it was read (no stamp)", () => {
    const cached = seen();
    expect(checkFileStamped(cached, "nothing here now\n", undefined, key)).toEqual({
      found: "clean",
      file: record,
    });
    expect(checkFileStamped(record, fileText, undefined, key)).toEqual({
      found: "text",
      file: record,
    });
  });

  it("scans again when the entry changed: another HMAC, another path", () => {
    const cached = seen();
    if (cached.kind !== "lines") throw new Error("not lines");
    const moreHmacs: EditedViewFile = {
      ...cached,
      lineHmacs: [...record.lineHmacs, "f".repeat(64)],
    };
    expect(checkFileStamped(moreHmacs, "nothing here now\n", stamp, key).found).toBe("clean");
    const moved: EditedViewFile = { ...cached, path: "export/lomet-wiki/mine/other.md" };
    expect(checkFileStamped(moved, "nothing here now\n", stamp, key).found).toBe("clean");
  });

  it("never reuses the value with another key, even one with the same id", () => {
    const cached = seen();
    const sameIdOtherBytes = testKey("43".repeat(32));
    expect(checkFileStamped(cached, "nothing here now\n", stamp, sameIdOtherBytes).found).toBe(
      "clean",
    );
    expect(checkFileStamped(cached, fileText, stamp, testKey(KEY_HEX, "d".repeat(32)))).toEqual({
      found: "unknown",
      file: record,
    });
    expect(checkFileStamped(cached, fileText, stamp, undefined)).toEqual({
      found: "unknown",
      file: record,
    });
  });

  it("never keeps a value for a clean or an unknown result", () => {
    expect(checkFileStamped(record, "nothing here now\n", stamp, key)).toEqual({
      found: "clean",
      file: record,
    });
    const pin: EditedViewFile = { kind: "unverifiable", path: filePath, reason: "no-lines" };
    expect(checkFileStamped(pin, fileText, stamp, key)).toEqual({ found: "unknown", file: pin });
  });

  it("keeps a value for a file Lomet cannot check whose kept HMACs find the text", () => {
    const pin: EditedViewFile = { kind: "unverifiable", path: filePath, reason: "no-lines" };
    const [joined] = mergeEditedFiles([pin], [record]);
    if (joined === undefined) throw new Error("no joined entry");
    const cached = seen(joined);
    expect(cached.textSeen).toMatch(HEX_64);
    expect(checkFileStamped(cached, "nothing here now\n", stamp, key).found).toBe("text");
    // Changed: scanned again, and a file Lomet cannot check is never clean.
    expect(checkFileStamped(cached, "nothing here now\n", stampOf(3), key)).toEqual({
      found: "unknown",
      file: joined,
    });
  });

  it("holds no text, no plain hash and no HMAC of the text", () => {
    const value = seen().textSeen ?? "";
    expect(value).not.toContain("vault code is 4471");
    expect(record.lineHmacs).not.toContain(value);
    expect(record.windowSets.flat()).not.toContain(value);
    expect(value).not.toBe(createHash("sha256").update(deleted, "utf8").digest("hex"));
    expect(value).not.toBe(createHash("sha256").update(fileText, "utf8").digest("hex"));
  });

  it("drops the value when two entries of one path join", () => {
    const cached = seen();
    expect(mergeEditedFiles([cached], [record])).toEqual([record]);
    expect(mergeEditedFiles([record], [cached])).toEqual([record]);
    const [joined] = mergeEditedFiles(
      [{ kind: "unverifiable", path: filePath, reason: "no-lines" }],
      [cached],
    );
    expect(joined?.textSeen).toBeUndefined();
  });

  it("writes the value last, and reads it back", () => {
    const cached = seen();
    const [stored = {}] = editedFilesJson([cached]);
    expect(Object.keys(stored).at(-1)).toBe("textSeen");
    expect(parseEditedFiles(JSON.parse(JSON.stringify([stored])))).toEqual({
      files: [cached],
      legacyHashes: false,
    });
  });

  it("reads a value it cannot parse as no value, so the file is scanned", () => {
    const [stored = {}] = editedFilesJson([record]);
    for (const textSeen of ["x", 7, "A".repeat(64), ["a".repeat(64)], null]) {
      const parsed = parseEditedFiles([{ ...stored, textSeen }]);
      expect(parsed).toEqual({ files: [record], legacyHashes: false });
      const [file] = parsed?.files ?? [];
      expect(file && checkFileStamped(file, "nothing here now\n", stamp, key).found).toBe("clean");
    }
  });
});

describe("a squashed file text over the limit", () => {
  // 1,048,576 code points; the filler squashes to itself (no white space).
  const atLimit = "ab".repeat(SQUASHED_TEXT_LIMIT / 2);
  const deleted = "secret code 77";
  const record = linesRecord(`notes about ${deleted} today\n`, [deleted]);
  const pin: EditedViewFile = { kind: "unverifiable", path: filePath, reason: "no-lines" };
  const [joined] = mergeEditedFiles([pin], [record]);

  it("is 1,048,576 characters, counted as code points", () => {
    expect(SQUASHED_TEXT_LIMIT).toBe(1_048_576);
  });

  it(
    "scans a file just at the limit and finds it clean",
    { timeout: timeBudgetMs(120_000) },
    () => {
      expect(checkFile(record, atLimit, key)).toBe("clean");
    },
  );

  it("cannot tell, never clean, for a file one character over", () => {
    expect(checkFile(record, `${atLimit}a`, key)).toBe("unknown");
    expect(joined && checkFile(joined, `${atLimit}a`, key)).toBe("unknown");
  });

  it("cannot tell, never clean, when the text over the limit is only wrapped", () => {
    expect(checkFile(record, `${atLimit}\nnotes about secret\ncode 77 today\n`, key)).toBe(
      "unknown",
    );
  });

  it("still finds the text by a line HMAC first", () => {
    const withLine = `${atLimit}\nnotes about ${deleted} today\n`;
    expect(checkFile(record, withLine, key)).toBe("text");
    expect(joined && checkFile(joined, withLine, key)).toBe("text");
  });

  it("cannot tell for a record with neither windows nor short forms over the limit", () => {
    const linesOnly: EditedViewFile = { ...record, windowSets: [], shortForms: [] };
    expect(checkFile(linesOnly, `${atLimit}a`, key)).toBe("unknown");
  });

  it("counts characters, not UTF-16 units", { timeout: timeBudgetMs(120_000) }, () => {
    const astral = `${"ab".repeat((SQUASHED_TEXT_LIMIT - 20) / 2)}${"\u{1F600}".repeat(20)}`;
    expect(astral.length).toBeGreaterThan(SQUASHED_TEXT_LIMIT);
    expect(checkFile(record, astral, key)).toBe("clean");
    expect(checkFile(record, `${astral}\u{1F600}`, key)).toBe("unknown");
  });

  it("records a file whose only copy is past the limit as one Lomet cannot check", () => {
    expect(
      recordHeldFile(filePath, `${atLimit}\nnotes about secret\ncode 77 today\n`, [deleted], key),
    ).toEqual(pin);
  });

  it("keeps no text value for a file over the limit", () => {
    expect(checkFileStamped(record, `${atLimit}a`, stampOf(1), key)).toEqual({
      found: "unknown",
      file: record,
    });
  });
});

/** The record without heads, as an older Lomet wrote it. */
function withoutHeads(record: LinesRecord): LinesRecord {
  const { kind, path, keyId, lineHmacs, windowSets, shortForms } = record;
  return { kind, path, keyId, lineHmacs, windowSets, shortForms };
}

const HEX_3 = /^[0-9a-f]{3}$/u;

/** A seeded pseudo-random source in [0, 1) (mulberry32), so a failure repeats. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * The full-width tagged head HMAC of every 4 characters of every squashed
 * form of `deleted`: a superset of the heads a record of it keeps, as the
 * dev build before 12-bit heads stored them.
 */
function fullHeadHmacsOf(deleted: string): readonly string[] {
  const fullHeads = new Set<string>();
  for (const form of [deleted, ...needlesFor(deleted)]) {
    for (const quotes of QUOTE_MARKERS) {
      const chars = Array.from(squash(cleanFileText(form), quotes).trim());
      for (let start = 0; start + HEAD_LENGTH <= chars.length; start++) {
        const head = chars.slice(start, start + HEAD_LENGTH).join("");
        fullHeads.add(key.hmacHex(`\u{0}head\u{0}${head}`));
      }
    }
  }
  return [...fullHeads];
}

/** The record with its heads as full-width tagged HMACs, as the dev build stored them. */
function withFullWidthHeads(record: LinesRecord, deleted: string): LinesRecord {
  const heads = new Set(record.headHmacs ?? []);
  const fullHeads = fullHeadHmacsOf(deleted).filter((full) =>
    heads.has(full.slice(0, HEAD_HEX_LENGTH)),
  );
  return { ...record, headHmacs: [...fullHeads].sort() };
}

/** Each case: the deleted text, the file as recorded, and the file after edits. */
const PREFILTER_CASES: readonly (readonly [string, string, readonly string[]])[] = [
  [
    "secret code 77",
    "notes about secret code 77 today\n",
    [
      "Notes about secret code 77 today\n",
      "notes about secret\ncode 77 today\n",
      "> notes about secret\r\n> code 77 today\r\n",
      "notes about secret\u{200B} code 77 today\n",
      "# Later\nthe secret code 77 is old\n",
      "Notes about today\n",
      "notes about secret\ntoday\n",
      "notes about secret code 78 today\n",
      "notes about the door pin 51 today\n",
    ],
  ],
  [
    "the vault code is 4471",
    "# Notes\nthe vault code is 4471\n",
    [
      "the vault\ncode is 4471\n",
      "the vault\r\ncode\u{200B} is 4471\r\n",
      "> the vault code\n> is 4471\n",
      "todo: the vault code is 4471, rotate it\n",
      "the vault code is gone\n",
      "is 4471 the vault code\n",
      "nothing here\n",
    ],
  ],
  [
    "รหัสเซฟ 4471",
    "ตู้: รหัสเซฟ 4471 นะ\n",
    ["ตู้: รหัส\nเซฟ 4471 นะ\n", "ตู้: รหัสเซฟ นะ\n", "รหัสเซฟ 4472\n"],
  ],
  [
    "รหัสตู้เซฟของบ้านคือ 4471 อย่าบอกใคร",
    "บันทึก รหัสตู้เซฟของบ้านคือ 4471 อย่าบอกใคร\n",
    [
      "บันทึก รหัสตู้เซฟ\nของบ้านคือ 4471 อย่าบอกใคร\n",
      "> รหัสตู้เซฟของบ้าน\n> คือ 4471 อย่าบอกใคร\n",
      "บันทึก รหัสตู้เซฟของบ้านคือ อย่าบอกใคร\n",
    ],
  ],
  [
    "PIN*1234 x",
    "door PIN*1234 x here\n",
    ["door PIN\\*1234 x here, moved\n", "door PIN*1234\nx here\n", "door PIN*1235 x here\n"],
  ],
  [
    "key \u{1F511} is 4471",
    "my key \u{1F511} is 4471 now\n",
    ["My key \u{1F511}\nis 4471 now\n", "my key \u{1F511} is now\n"],
  ],
  // Astral characters inside the head itself, for a short form and a window.
  [
    "\u{1F511}\u{1F512} code 4471",
    "notes \u{1F511}\u{1F512} code 4471 here\n",
    ["notes \u{1F511}\u{1F512}\ncode 4471 here\n", "notes \u{1F511} code 4471 here\n"],
  ],
  [
    "\u{1F511}\u{1F512}\u{1F513} the safe code is 4471 now",
    "x \u{1F511}\u{1F512}\u{1F513} the safe code is 4471 now\n",
    [
      "x \u{1F511}\u{1F512}\u{1F513} the safe\ncode is 4471 now\n",
      "x \u{1F511}\u{1F512} the safe code is now\n",
    ],
  ],
  // Combining marks: written in NFD, the file in NFC, and a mark in the head.
  [
    "cafe\u{0301} code 4471",
    "notes caf\u{00E9} code 4471 here\n",
    ["notes caf\u{00E9}\ncode 4471 here\n", "notes cafe\u{0301} code 4472 here\n"],
  ],
  [
    "e\u{0301}\u{0323}te\u{0301} the vault code is 4471",
    "x e\u{0301}\u{0323}te\u{0301} the vault code is 4471\n",
    [
      "x \u{1EB9}\u{0301}t\u{00E9} the vault\ncode is 4471\n",
      "x \u{00E9}t\u{00E9} the vault code\n",
    ],
  ],
  // A lone surrogate in the text and the file.
  [
    "\u{D800}ab secret 4471",
    "notes \u{D800}ab secret 4471 here\n",
    ["notes \u{D800}ab\nsecret 4471 here\n", "notes ab secret 4471 here\n"],
  ],
  [
    "a long card about the secret server password rotation",
    "> a long card about the secret server password rotation\n",
    [
      "> a long card about the secret\n> server password rotation\n",
      ">> a long card about the\n>> secret server password rotation\n",
      "a long card about the server rotation\n",
    ],
  ],
];

describe("skipping starts by a head HMAC", () => {
  it("finds exactly what a check without heads finds", () => {
    const outcomes = new Set<string>();
    for (const [deleted, recordedText, laterTexts] of PREFILTER_CASES) {
      const record = recordHeldFile(filePath, recordedText, [deleted], key);
      // A case Lomet records as unverifiable compares too (unknown both ways).
      const headless = record.kind === "lines" ? withoutHeads(record) : record;
      if (record.kind === "lines") expect(record.headHmacs?.length ?? 0).toBeGreaterThan(0);
      for (const later of [recordedText, ...laterTexts]) {
        const withHeads = checkFile(record, later, key);
        expect([deleted, later, withHeads]).toEqual([
          deleted,
          later,
          checkFile(headless, later, key),
        ]);
        outcomes.add(withHeads);
      }
    }
    // Both outcomes occur, so the comparison is not empty.
    expect([...outcomes].sort()).toEqual(["clean", "text"]);
  });

  it("finds exactly what a check without heads finds on seeded random edits", () => {
    const random = seededRandom(0x5eed_f1);
    const pick = <T>(choices: readonly T[]): T => {
      const choice = choices[Math.floor(random() * choices.length)];
      if (choice === undefined) throw new Error("no choices");
      return choice;
    };
    // set: wraps, CRLF, zero width, quote markers, combining marks,
    // emoji and Thai, a dropped or changed character.
    const inserts = ["\n", "\r\n", "\u{200B}", "\n> ", " ", "\u{0301}", "\u{1F511}", "ก", "x"];
    const outcomes = new Map<string, number>();
    for (const [deleted, recordedText] of PREFILTER_CASES) {
      const record = recordHeldFile(filePath, recordedText, [deleted], key);
      if (record.kind !== "lines") continue;
      const headless = withoutHeads(record);
      for (let state = 0; state < 60; state++) {
        const chars = Array.from(recordedText);
        for (let edit = 1 + Math.floor(random() * 3); edit > 0; edit--) {
          const at = Math.floor(random() * (chars.length + 1));
          const kind = random();
          if (kind < 0.6) chars.splice(at, 0, pick(inserts));
          else if (kind < 0.8) chars.splice(at, 1);
          else chars.splice(at, 1, pick(chars));
        }
        const later = chars.join("");
        const withHeads = checkFile(record, later, key);
        expect([deleted, later, withHeads]).toEqual([
          deleted,
          later,
          checkFile(headless, later, key),
        ]);
        outcomes.set(withHeads, (outcomes.get(withHeads) ?? 0) + 1);
      }
    }
    expect([...outcomes.keys()].sort()).toEqual(["clean", "text"]);
  });

  it("uses the heads: with heads that are not the text's, a wrapped copy is skipped", () => {
    const record = linesRecord("notes about secret code 77 today\n", ["secret code 77"]);
    const rewrapped = "notes about secret\ncode 77 today\n";
    expect(checkFile(record, rewrapped, key)).toBe("text");
    const otherHead = record.headHmacs?.includes("000") === true ? "001" : "000";
    expect(checkFile({ ...record, headHmacs: [otherHead] }, rewrapped, key)).toBe("clean");
  });

  it("finds the same with every 12-bit head recorded as with none", () => {
    // Every start passes the filter, so only the full HMACs decide.
    const everyHead = Array.from({ length: 4096 }, (_, value) =>
      value.toString(16).padStart(3, "0"),
    );
    for (const [deleted, recordedText, laterTexts] of PREFILTER_CASES) {
      const record = recordHeldFile(filePath, recordedText, [deleted], key);
      if (record.kind !== "lines") continue;
      for (const later of [recordedText, ...laterTexts]) {
        expect(checkFile({ ...record, headHmacs: everyHead }, later, key)).toBe(
          checkFile(withoutHeads(record), later, key),
        );
      }
    }
  });

  it("keeps one head per kept window and short form, of 4 characters, never a length", () => {
    expect(HEAD_LENGTH).toBe(4);
    // A short form of 8 and one of 14: one head each.
    expect(linesRecord("notes ABCD1234 x\n", ["ABCD1234"]).headHmacs).toHaveLength(1);
    expect(linesRecord("notes ABCDEFGH123456 x\n", ["ABCDEFGH123456"]).headHmacs).toHaveLength(1);
    const long = linesRecord("x\nthe vault code is 4471\n", ["the vault code is 4471"]);
    expect(long.headHmacs?.length).toBeLessThanOrEqual(WINDOWS_PER_FORM);
  });

  it("holds no plain text, plain hash or untagged HMAC of a head", () => {
    const deleted = "secret code 77";
    const record = linesRecord(`notes about ${deleted} today\n`, [deleted]);
    const [head = ""] = record.headHmacs ?? [];
    expect(head).toMatch(HEX_3);
    const start = deleted.slice(0, HEAD_LENGTH);
    // The tagged HMAC, cut: not the untagged HMAC or a plain hash, cut alike.
    expect(head).toBe(key.hmacHex(`\u{0}head\u{0}${start}`).slice(0, HEAD_HEX_LENGTH));
    expect(head).not.toBe(key.hmacHex(start).slice(0, HEAD_HEX_LENGTH));
    const plainHash = createHash("sha256").update(start, "utf8").digest("hex");
    expect(head).not.toBe(plainHash.slice(0, HEAD_HEX_LENGTH));
    expect(JSON.stringify(editedFilesJson([record]))).not.toContain(start);
  });

  it("stores each head as 12 bits, never the full head HMAC, in the record or its JSON", () => {
    expect(HEAD_HEX_LENGTH).toBe(3);
    for (const [deleted, recordedText] of PREFILTER_CASES) {
      const record = recordHeldFile(filePath, recordedText, [deleted], key);
      if (record.kind !== "lines") continue;
      const heads = record.headHmacs ?? [];
      expect(heads.length).toBeGreaterThan(0);
      // With the round trip below, this holds the parse width to HEAD_HEX_LENGTH.
      for (const head of heads)
        expect([head, head.length]).toEqual([expect.stringMatching(HEX_3), HEAD_HEX_LENGTH]);
      const fullHeads = fullHeadHmacsOf(deleted);
      expect(fullHeads.map((full) => full.slice(0, HEAD_HEX_LENGTH)).sort()).toEqual(
        expect.arrayContaining([...heads]),
      );
      const stored = JSON.stringify(editedFilesJson([record]));
      // The record has 64-hex values (line HMACs), none of them a full head.
      const storedHexes = stored.match(/[0-9a-f]{64}/gu) ?? [];
      expect(storedHexes.length).toBeGreaterThan(0);
      for (const full of fullHeads) expect(storedHexes).not.toContain(full);
    }
  });

  it("scans in full once joined with a record from before heads", () => {
    const first = linesRecord("notes about secret code 77 today\n", ["secret code 77"]);
    const older = withoutHeads(linesRecord("notes about door pin 5150 today\n", ["door pin 5150"]));
    const [joined] = mergeEditedFiles([first], [older]);
    if (joined?.kind !== "lines") throw new Error("not lines");
    expect(joined.headHmacs).toBeUndefined();
    const rewrapped = "notes about door\npin 5150 today\n";
    expect(checkFile(joined, rewrapped, key)).toBe("text");
    // With the first record's heads alone, the older text would be skipped.
    const firstHeads = first.headHmacs ?? [];
    expect(checkFile({ ...joined, headHmacs: firstHeads }, rewrapped, key)).toBe("clean");
  });

  it("joins the heads of two records that both have them", () => {
    const first = linesRecord("notes about secret code 77 today\n", ["secret code 77"]);
    const second = linesRecord("notes about door pin 5150 today\n", ["door pin 5150"]);
    const [joined] = mergeEditedFiles([first], [second]);
    if (joined?.kind !== "lines") throw new Error("not lines");
    expect(joined.headHmacs).toEqual(
      [...(first.headHmacs ?? []), ...(second.headHmacs ?? [])].sort(),
    );
    expect(checkFile(joined, "notes about door\npin 5150 today\n", key)).toBe("text");
  });

  it("scans in full when one of two kept groups of the current key has no heads", () => {
    const first = linesRecord("notes about secret code 77 today\n", ["secret code 77"]);
    const older = withoutHeads(linesRecord("notes about door pin 5150 today\n", ["door pin 5150"]));
    const group = ({
      keyId,
      lineHmacs,
      windowSets,
      shortForms,
      headHmacs,
    }: LinesRecord): KeptPrints => ({
      keyId,
      lineHmacs,
      windowSets,
      shortForms,
      ...(headHmacs === undefined ? {} : { headHmacs }),
    });
    // Two groups of one key, as a hand-edited or older record may hold.
    const kept: EditedViewFile = {
      kind: "unverifiable",
      path: filePath,
      reason: "no-lines",
      prints: [group(first), group(older)],
    };
    expect(checkFile(kept, "notes about door\npin 5150 today\n", key)).toBe("text");
    expect(checkFile(kept, "notes about secret\ncode 77 today\n", key)).toBe("text");
  });

  it("keeps the heads when the other record has neither windows nor short forms", () => {
    const first = linesRecord("notes about secret code 77 today\n", ["secret code 77"]);
    const linesOnly: EditedViewFile = { ...withoutHeads(first), windowSets: [], shortForms: [] };
    const [joined] = mergeEditedFiles([linesOnly], [first]);
    if (joined?.kind !== "lines") throw new Error("not lines");
    expect(joined.headHmacs).toEqual(first.headHmacs);
  });

  it("scans in full when the heads are an empty list", () => {
    const record = linesRecord("notes about secret code 77 today\n", ["secret code 77"]);
    const rewrapped = "notes about secret\ncode 77 today\n";
    expect(checkFile({ ...record, headHmacs: [] }, rewrapped, key)).toBe("text");
  });

  it("reads heads it cannot parse as none, never as an unreadable entry", () => {
    const record = linesRecord("notes about secret code 77 today\n", ["secret code 77"]);
    const [stored = {}] = editedFilesJson([record]);
    const [head = ""] = record.headHmacs ?? [];
    for (const headHmacs of [
      [],
      "a".repeat(64),
      ["x"],
      [7],
      ["A".repeat(64)],
      {},
      ["a".repeat(64)],
      [head, "a".repeat(64)],
      ["ab"],
      ["abcd"],
      ["AB1"],
    ]) {
      const parsed = parseEditedFiles([{ ...stored, headHmacs }]);
      expect(parsed).toEqual({ files: [withoutHeads(record)], legacyHashes: false });
    }
  });

  it("round-trips 12-bit heads through the stored JSON", () => {
    const record = linesRecord("notes about secret code 77 today\n", ["secret code 77"]);
    expect(parseEditedFiles(editedFilesJson([record]))).toEqual({
      files: [record],
      legacyHashes: false,
    });
  });
});

describe("a record with full-width heads, from the dev build before 12-bit heads", () => {
  it("reads them as no heads and still finds the text in every file that holds it", () => {
    const outcomes = new Set<string>();
    for (const [deleted, recordedText, laterTexts] of PREFILTER_CASES) {
      const record = recordHeldFile(filePath, recordedText, [deleted], key);
      if (record.kind !== "lines") continue;
      const old = withFullWidthHeads(record, deleted);
      expect(old.headHmacs?.length ?? 0).toBeGreaterThan(0);
      for (const head of old.headHmacs ?? []) expect(head).toMatch(HEX_64);
      const parsed = parseEditedFiles(editedFilesJson([old]));
      expect(parsed).toEqual({ files: [withoutHeads(record)], legacyHashes: false });
      for (const later of [recordedText, ...laterTexts]) {
        const expected = checkFile(withoutHeads(record), later, key);
        // Read from the store, and also handed over as is, never read as covering.
        expect([later, checkFile(parsed?.files[0] ?? old, later, key)]).toEqual([later, expected]);
        expect([later, checkFile(old, later, key)]).toEqual([later, expected]);
        outcomes.add(expected);
      }
    }
    expect([...outcomes].sort()).toEqual(["clean", "text"]);
  });

  it("finds a wrapped copy that full-width heads, if trusted, would have skipped", () => {
    const deleted = "secret code 77";
    const old = withFullWidthHeads(
      linesRecord(`notes about ${deleted} today\n`, [deleted]),
      deleted,
    );
    expect(checkFile(old, "notes about secret\ncode 77 today\n", key)).toBe("text");
  });

  it("drops full-width heads when joined, and the next write leaves them out", () => {
    const deleted = "secret code 77";
    const record = linesRecord(`notes about ${deleted} today\n`, [deleted]);
    const old = withFullWidthHeads(record, deleted);
    const [joined] = mergeEditedFiles([old], [record]);
    if (joined?.kind !== "lines") throw new Error("not lines");
    expect(joined.headHmacs).toBeUndefined();
    const [parsed] = parseEditedFiles(editedFilesJson([old]))?.files ?? [];
    expect(JSON.stringify(editedFilesJson(parsed === undefined ? [] : [parsed]))).not.toContain(
      "headHmacs",
    );
  });
});
