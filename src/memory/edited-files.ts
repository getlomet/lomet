// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Files the user edited that still held deleted text after a delete's view
// rewrite (docs/memory-design.md section 8.4). Lomet does not change them,
// and after the commit it no longer knows the text, so `purge_pending`
// keeps a fingerprint per file: HMAC-SHA256 values keyed by the per-machine
// key in view-key.ts, never the text and never a hash of the whole file.
//
// Recorded per file, while the deleting process still knows the text:
// - lines: each line of each deleted text the file holds, as written, as the
//   view shows it and as the view escapes it, and each line of the file that
//   held one of those texts;
// - windows: for each of those forms of
//   a text, squashed the way view-match.ts squashes a file, 4 of its windows
//   of 12 characters from its first 256: the 4 with the lowest HMACs, kept
//   in the order they come in the form. A later check squashes the file the
//   same way and counts the form there when the 4 come in that order within
//   256 characters. So the text is still found after a hard wrap, a reflow,
//   an edit to another word of its line, or a move into a longer line, while
//   4 common pieces scattered over a long file are not taken for it. Every
//   form has 4 windows or none, so the record does not tell how long a text
//   is;
// - short forms: a squashed form of 8 to
//   14 characters, too short to have 4 windows, as one HMAC of the whole
//   form. A later check HMACs every piece of 8 to 14 characters of the
//   squashed file, so a short text (a PIN, a code) is also found after a
//   wrap, an edit to another word of its line, or a move into a longer line.
//   One value per form, whatever its length, so the record does not tell
//   its length within 8 to 14 (only that some form is that short, as a
//   record with no windows already hinted). A form under 8 characters is
//   not stored (it would match by accident; a file holding one is
//   unverifiable, below), and neither is one of 15 or more with fewer than
//   4 different windows (`************`): only its lines are checked.
//
// A line is split on "\n" (a trailing "\r" goes) and normalized as the delete
// check cleans a file: control and invisible characters and U+FE0E/FE0F go,
// then NFC, a trim, and every run of Unicode white space as one space. So a
// zero width space, a tag character, an NBSP or a selector the user's editor
// added, or a save in NFD, leaves the line's HMAC as it was. Lines shorter
// than 8 characters are left out: they match by accident too often.
//
// A file is recorded as unverifiable, never as clean, when the record could
// miss a copy of a deleted text the file holds: the form the file holds (as
// a line, or squashed as for windows), or a line of the file that holds it,
// is shorter than 8 characters, or the
// delete check finds a copy (wrapped, say) that is not inside one line that
// holds the text, and neither the windows nor the short forms find it.
//
// When two deletes record the same path and the joined record is
// unverifiable (one could not check the file, or they used two keys), the
// HMACs either one made are kept beside the reason, so a later check still
// finds that text; an unverifiable file is never counted clean.
//
// A later check counts the file clean only when no line of it has a recorded
// HMAC, no form's windows are there and no short form is. Residual limits: a
// form with neither windows nor a short form (one of 15 or more characters
// with fewer than 4 different windows), or a record from before short forms,
// is found inside a longer line only while that whole line is unchanged
// after the normalize. A text longer than 256 characters of which only the
// tail is left can count clean, as the delete search wants a full copy. A
// Lomet from before short forms ignores the field when it reads a record,
// so it checks short texts by their lines only.
//
// Speed:
// - Heads: for each kept window and short form, the tagged HMAC of its
//   first 4 characters cut to its first 12 bits (3 hex digits), all of the
//   same length, so they tell no length. A check HMACs the 4 characters at
//   each start of the squashed file, cuts the value the same way, and tries
//   the windows and short forms only where it is recorded. A copy has its
//   own first 4 characters there, so the filter never skips a copy; the
//   full HMACs still decide. Used only when the heads cover every window
//   set and short form of the record (a record from before heads, or one
//   joined with such a record, has none and is scanned in full).
//   Why 12 bits: with the key, the
//   4 characters of a full-width head are found by trying them all in
//   minutes. A 12-bit value fits about 1 in 4,096 of the candidates, so
//   the key holder gets a set of them (about 130 for 27 letters, 20,000
//   for 95), not the head. The cost is a start passed by mistake about
//   once in 1,000 at 4 heads, which the full HMACs then reject.
// - A squashed file text over SQUASHED_TEXT_LIMIT characters is not scanned:
//   the file is one Lomet cannot check, never clean. A line HMAC found first
//   still makes it `text`.
// - A "text" cache: when a check finds the text, the entry keeps one keyed
//   value of the file's stamp (size, times, inode) and of the entry itself.
//   A later check that reads the same stamp, with the same entry and key,
//   reuses "text" without a scan. Clean and unknown are never kept.

import { timingSafeEqual } from "node:crypto";
import type { FileStamp } from "../fs/safe-fs.js";
import { displayText, escapeText } from "../view/markdown/line.js";
import { stripControlCharacters, stripInvisibleCharacters } from "../core/sanitize.js";
import type { ViewKey } from "./view-key.js";
import {
  cleanFileText,
  needlesFor,
  QUOTE_MARKERS,
  squash,
  textMatcher,
  type QuoteMarkers,
} from "./view-match.js";

/** Normalized lines shorter than this are not fingerprinted. */
export const MIN_LINE_LENGTH = 8;
/** Characters (code points) in a window. */
export const WINDOW_LENGTH = 12;
/** Windows kept for a form of a text: the ones with the lowest HMACs. */
export const WINDOWS_PER_FORM = 4;
/**
 * Windows are taken from this many first characters of a form, so a copy
 * has its 4 within this span. A long text is found by its start; a span
 * that does not grow with the text tells nothing of its length.
 */
export const WINDOW_SPAN = 256;
/**
 * The longest squashed form kept as a short form: one of 15 code points has
 * exactly 4 windows (12 + 4 - 1), so every form up to here has fewer.
 */
export const SHORT_FORM_MAX_LENGTH = WINDOW_LENGTH + WINDOWS_PER_FORM - 2;
// A short form is HMACed after this tag. With a control character in it, it
// is never a normalized line, a window or the key-id input (none of those
// can hold one), so a short-form value never equals a line or window value:
// equal values would tell which recorded line is a whole short form, which
// is to say a line of 8 to 14 characters.
const SHORT_FORM_TAG = "\u{0}short form\u{0}";
// A check remembers at most this many pieces it found no match for, so a
// piece repeated through a long file is HMACed once, and a long file with no
// repeats does not hold millions of strings.
const SHORT_FORM_CACHE_LIMIT = 1 << 16;
/** Characters (code points) of a window or short form a head HMAC is made of. */
export const HEAD_LENGTH = 4;
/** Lowercase hex digits a head keeps of its tagged HMAC: 12 bits. */
export const HEAD_HEX_LENGTH = 3;
// Heads are HMACed after their own tag, so a head is never HMACed from the
// same input as a line, window, short form or key id. A check
// trusts `headHmacs` to cover the record, so any change to HEAD_LENGTH, this
// tag or which pieces get heads needs a new field name: this build would
// otherwise read the new heads as covering and skip real copies. A change
// of HEAD_HEX_LENGTH is safe only because each build reads heads of its
// own width alone: the build before 12-bit heads reads 3 hex digits as no
// heads, and this one reads its 64 as none.
const HEAD_TAG = "\u{0}head\u{0}";
// Exactly HEAD_HEX_LENGTH digits; a test holds the two together.
const HEAD_HEX = /^[0-9a-f]{3}$/;
// A check remembers at most this many heads it HMACed: heads repeat through
// a file far more than longer pieces, so most starts cost a map lookup.
const HEAD_CACHE_LIMIT = 1 << 16;
/**
 * A squashed file text longer than this many characters (code points) is
 * not scanned for windows or short forms: the check is `unknown`, never
 * `clean`. 1,048,576 code points, as safe-fs's read limit is 1,048,576 bytes.
 */
export const SQUASHED_TEXT_LIMIT = 1_048_576;
// The "text" cache value is an HMAC after this tag. The number goes up when
// a change to the check could find less text, so an old value is not used.
const TEXT_SEEN_TAG = "\u{0}text seen 1\u{0}";

const PRESENTATION_SELECTOR = /[\u{FE0E}\u{FE0F}]/gu;
const WHITE_SPACE_RUN = /\p{White_Space}+/gu;
const HMAC_HEX = /^[0-9a-f]{64}$/;
const KEY_ID_HEX = /^[0-9a-f]{32}$/;

export type UnverifiableReason =
  /** No key could be read or created when the file was recorded. */
  | "no-key"
  /**
   * A form of a deleted text the file held, or a line holding it, was under
   * 8 characters, or the file held a copy the record could not find.
   */
  | "no-lines"
  /** A record from before HMACs, with a SHA-256 of the file; it is never checked. */
  | "legacy"
  /**
   * Lomet could not search the place when the text was known (a read error,
   * past the search's depth or file limit), or cannot read its record.
   */
  | "unreadable";

/** The HMACs one key made for a file: what a `lines` entry holds besides its path. */
export interface KeptPrints {
  /** The view-key.ts id of the key the HMACs were made with. */
  readonly keyId: string;
  /** Lowercase hex HMAC-SHA256 values, sorted, no repeats, never empty. */
  readonly lineHmacs: readonly string[];
  /**
   * Per form of a deleted text, WINDOWS_PER_FORM window HMACs in the order
   * the windows come in the form. Empty when no form had enough windows.
   */
  readonly windowSets: readonly (readonly string[])[];
  /**
   * One HMAC per short form of a deleted text (8 to 14 characters once
   * squashed), sorted, no repeats. Empty when no form was short, and in a
   * record from before short forms.
   */
  readonly shortForms: readonly string[];
  /**
   * The tagged head HMAC, cut to HEAD_HEX_LENGTH hex digits, of the first 4
   * characters of each kept window and short form, sorted, no repeats
   * (see Heads above). Absent in a record from before heads, in one joined
   * with such
   * a record, and in one with full-width heads: then no position is skipped.
   */
  readonly headHmacs?: readonly string[];
}

/**
 * When a check found the text: an HMAC of the file's stamp then and of the
 * entry, so a later check of the same file, entry and key reuses "text".
 * Never set for clean or unknown.
 */
interface TextSeen {
  readonly textSeen?: string;
}

/**
 * Set on a page Lomet wrote as it is (its hash is the recorded one, or none
 * is recorded): the user did not edit it. It is recorded because the
 * rewrite that would build it again may not come (the view is off, or its
 * write failed, and view.path may move before doctor runs). The output
 * calls it an old markdown page, not a file the user edited.
 */
interface PageMark {
  readonly page?: true;
}

/**
 * A file in the data dir that held deleted text after a view rewrite, in a
 * part Lomet does not change: mine/, or a page the user edited, or a page
 * Lomet may not rewrite (`page`). `path` is POSIX and relative to the data
 * dir.
 */
export type EditedViewFile =
  | ({ readonly kind: "lines"; readonly path: string } & KeptPrints & TextSeen & PageMark)
  /**
   * Lomet cannot check this file; it stays while the file is there. When
   * two deletes recorded the same path and one of them could not check it
   * (or they used different keys), `prints` keeps every HMAC either delete
   * made, one group per key, so a later check still finds their text.
   * Absent when there are none.
   */
  | ({
      readonly kind: "unverifiable";
      readonly path: string;
      readonly reason: UnverifiableReason;
      readonly prints?: readonly KeptPrints[];
    } & TextSeen &
      PageMark);

/** A file as one run of the view step found it. */
export interface EditedFileCheck {
  readonly file: EditedViewFile;
  /**
   * `text`: a recorded print is still in the file (found now, or by a check
   * of the file in the same state). `unknown`: Lomet cannot tell.
   */
  readonly found: "text" | "unknown";
}

/**
 * One check per path; a file either check cannot tell about stays unknown.
 * A joined record Lomet cannot check is still `text` when a check found the
 * text: its kept HMACs find it again, so the user is told to remove the
 * text, not sent to a confirm that would refuse.
 */
export function mergeChecks(
  first: readonly EditedFileCheck[],
  second: readonly EditedFileCheck[],
): readonly EditedFileCheck[] {
  const all = [...first, ...second];
  return mergeEditedFiles(
    first.map((check) => check.file),
    second.map((check) => check.file),
  ).map((file) => {
    const checks = all.filter((check) => check.file.path === file.path);
    const unknown =
      file.kind === "unverifiable"
        ? checks.every((check) => check.found === "unknown")
        : checks.some((check) => check.found === "unknown");
    return { file, found: unknown ? "unknown" : "text" };
  });
}

/** A recorded file this run did not check (the view step did not run). */
export function asRecorded(file: EditedViewFile): EditedFileCheck {
  // Not checked in this run, so Lomet cannot say the text is still there.
  return { file, found: "unknown" };
}

/**
 * The line without control and invisible characters (as the delete check
 * cleans a file) and without U+FE0E and U+FE0F, in NFC, trimmed, with every
 * run of Unicode white space as one space.
 */
export function normalizeLine(line: string): string {
  return stripInvisibleCharacters(stripControlCharacters(line))
    .replace(PRESENTATION_SELECTOR, "")
    .normalize("NFC")
    .replace(WHITE_SPACE_RUN, " ")
    .trim();
}

/**
 * A line as the HMAC pass normalized it: trimmed, white space runs as one
 * space, nothing else. A record does not say which pass made it, so a check
 * HMACs each line both ways; a line from a record made before the full
 * normalize, with a zero width space or in NFD, is still found.
 */
function hmacPassLine(line: string): string {
  return line.trim().replace(WHITE_SPACE_RUN, " ").trim();
}

/** The normalized lines of `text` that are long enough to fingerprint, without repeats. */
export function usableLines(text: string): readonly string[] {
  const lines = new Set<string>();
  for (const raw of splitLines(text)) {
    const normalized = normalizeLine(raw);
    if (longEnough(normalized)) lines.add(normalized);
  }
  return [...lines];
}

/** What the view shows of the text, plain and escaped. */
function viewForms(text: string): readonly string[] {
  const flat = displayText(text);
  return flat === "" ? [] : [flat, escapeText(flat)];
}

/**
 * The record for a file that holds some of the deleted texts. `key` is
 * undefined when no key could be read or created.
 */
export function recordHeldFile(
  filePath: string,
  fileText: string,
  heldTexts: readonly string[],
  key: ViewKey | undefined,
): EditedViewFile {
  if (key === undefined) return { kind: "unverifiable", path: filePath, reason: "no-key" };
  const noLines: EditedViewFile = { kind: "unverifiable", path: filePath, reason: "no-lines" };
  const rawLines = splitLines(fileText);
  const fileLines = rawLines.map(normalizeLine);
  const lines = new Set<string>();
  const windowSets = new Map<string, readonly string[]>();
  const shortForms = new Set<string>();
  const headHmacs = new Set<string>();
  for (const text of heldTexts) {
    const forms = [...new Set(needlesFor(text).map(normalizeLine))].filter((form) => form !== "");
    const holding = new Set<number>();
    fileLines.forEach((line, index) => {
      if (forms.some((form) => line.includes(form))) holding.add(index);
    });
    const holdingLines = [...holding].map((index) => fileLines[index] ?? "");
    // Checkability follows what the file holds, not every form of the text:
    // `PIN*123` escapes to 8 characters, but a file holding only `PIN*123`
    // holds 7. A held form under 8 is never fingerprinted on its own line,
    // so it could stay in the file unseen. A line under 8 is skipped by
    // checkFile, so one that holds the text would count clean while the text
    // is still on it. A held form must also be 8 once squashed: Thai `รหัส ลับ`
    // is 8 as a line but 7 squashed (no space between Thai letters), so it
    // would get no short form, and an edit to another word of its line would
    // make the file look clean.
    const heldForms = forms.filter((form) => holdingLines.some((line) => line.includes(form)));
    const heldFormsLongEnough = heldForms.every(
      (form) => longEnough(form) && longEnough(windowText(form, "keep")),
    );
    if (!heldFormsLongEnough || !holdingLines.every(longEnough)) return noLines;
    const prints = formPrintsOf(text, key);
    // With no line holding it, only the windows and short forms can find the
    // text (it is wrapped, say). Otherwise every copy the delete check finds
    // that is not inside one holding line must be found by them, or removing
    // the recorded lines would make the file look clean while that copy is
    // still there. A part too long to scan counts as not found: the file is
    // unverifiable.
    const findsIn = (part: string): boolean =>
      formsScan(prints, squashedFileTexts(part), key) === "text";
    const found =
      holding.size === 0
        ? findsIn(fileText)
        : otherCopiesFound(text, segmentsAround(rawLines, fileLines, holding, forms), findsIn);
    if (!found) return noLines;
    for (const line of holdingLines) lines.add(line);
    // The forms too, so the text is still found if the user moves it onto a
    // line of its own. They only add matches; they never decide checkability.
    for (const line of [text, ...viewForms(text)].flatMap(usableLines)) lines.add(line);
    for (const set of prints.windowSets) windowSets.set(set.join(","), set);
    for (const shortForm of prints.shortForms) shortForms.add(shortForm);
    for (const headHmac of prints.headHmacs) headHmacs.add(headHmac);
  }
  if (lines.size === 0) return noLines;
  const lineHmacs = [...new Set([...lines].map((line) => key.hmacHex(line)))].sort(byCodeUnits);
  return {
    kind: "lines",
    path: filePath,
    keyId: key.id,
    lineHmacs,
    windowSets: sortedSets(windowSets.values()),
    shortForms: [...shortForms].sort(byCodeUnits),
    ...(headHmacs.size > 0 ? { headHmacs: [...headHmacs].sort(byCodeUnits) } : {}),
  };
}

/**
 * The file with every held form cut out of the holding lines, as the parts
 * left between the cuts. A copy that starts on a holding line and runs onto
 * the next one stays whole in a part; a copy inside one holding line, which
 * that line's HMAC finds, does not.
 */
function segmentsAround(
  rawLines: readonly string[],
  fileLines: readonly string[],
  holding: ReadonlySet<number>,
  forms: readonly string[],
): readonly string[] {
  const segments: string[] = [];
  let run: string[] = [];
  rawLines.forEach((raw, index) => {
    if (!holding.has(index)) {
      run.push(raw);
      return;
    }
    const [first = "", ...rest] = piecesAround(fileLines[index] ?? "", forms);
    run.push(first);
    const last = rest.pop();
    if (last === undefined) return;
    segments.push(run.join("\n"), ...rest);
    run = [last];
  });
  segments.push(run.join("\n"));
  return segments;
}

/**
 * `line` cut at each occurrence of a form, leftmost first, the longest form
 * at a tie. Each form's next occurrence is looked up again only once it is
 * passed, so a line is scanned once per form.
 */
function piecesAround(line: string, forms: readonly string[]): readonly string[] {
  const next = forms.map((form) => line.indexOf(form));
  const pieces: string[] = [];
  let from = 0;
  for (;;) {
    let cutAt = -1;
    let cutLength = 0;
    forms.forEach((form, index) => {
      let at = next[index] ?? -1;
      if (at !== -1 && at < from) {
        at = line.indexOf(form, from);
        next[index] = at;
      }
      if (at === -1) return;
      if (cutAt === -1 || at < cutAt || (at === cutAt && form.length > cutLength)) {
        cutAt = at;
        cutLength = form.length;
      }
    });
    if (cutAt === -1) break;
    pieces.push(line.slice(from, cutAt));
    from = cutAt + cutLength;
  }
  pieces.push(line.slice(from));
  return pieces;
}

/** Whether each part where the delete check still finds `text` has it found by `findsIn`. */
function otherCopiesFound(
  text: string,
  parts: readonly string[],
  findsIn: (part: string) => boolean,
): boolean {
  const matcher = textMatcher(text);
  if (matcher === undefined) return true;
  return parts.every((part) => !matcher.holds(part) || findsIn(part));
}

/**
 * Whether a recorded file still holds deleted text, from its text now.
 * `unknown` when the record cannot be checked, or the key is missing or not
 * the one the record was made with. A file Lomet cannot check is `text`
 * when a kept HMAC of the current key finds its text, and `unknown`
 * otherwise, never `clean`: what it could not check may still be there.
 */
export function checkFile(
  file: EditedViewFile,
  fileText: string,
  key: ViewKey | undefined,
): "text" | "clean" | "unknown" {
  if (file.kind === "unverifiable") {
    if (key === undefined) return "unknown";
    const groups = (file.prints ?? []).filter((prints) => prints.keyId === key.id);
    return printsScan(groups, fileText, key) === "text" ? "text" : "unknown";
  }
  if (key?.id !== file.keyId) return "unknown";
  switch (printsScan([file], fileText, key)) {
    case "text":
      return "text";
    case "too-large":
      return "unknown";
    case "none":
      return "clean";
  }
}

/** A recorded file as one check found it, with its entry as it should be kept. */
export interface StampedCheck {
  readonly found: "text" | "clean" | "unknown";
  /**
   * The entry with `textSeen` set for this stamp when the text was found
   * and the file did not change while it was read; without it otherwise.
   */
  readonly file: EditedViewFile;
}

/**
 * checkFile with the "text" cache. When the entry's `textSeen` is
 * the value for this stamp, entry and key, the file is `text` without a
 * scan: a real check found the text in the file as it was with that stamp.
 * Anything else scans in full. Only a `text` result is kept, so a cache
 * never makes a file clean or unknown, and a file changed since (another
 * size, time or inode) is always scanned again.
 */
export function checkFileStamped(
  file: EditedViewFile,
  fileText: string,
  stamp: FileStamp | undefined,
  key: ViewKey | undefined,
): StampedCheck {
  const entryWithoutCache = withoutTextSeen(file);
  if (
    key !== undefined &&
    stamp !== undefined &&
    file.textSeen !== undefined &&
    madeWith(entryWithoutCache, key) &&
    hashesEqual(file.textSeen, textSeenHmac(entryWithoutCache, stamp, key))
  ) {
    return { found: "text", file };
  }
  const found = checkFile(entryWithoutCache, fileText, key);
  if (found !== "text" || stamp === undefined || key === undefined) {
    return { found, file: entryWithoutCache };
  }
  const textSeen = textSeenHmac(entryWithoutCache, stamp, key);
  return { found, file: { ...entryWithoutCache, textSeen } };
}

/** The entry without its "text" cache value: what the record says of the text. */
export function withoutTextSeen(file: EditedViewFile): EditedViewFile {
  const page = pageMark(file);
  if (file.kind === "unverifiable") {
    const { kind, path: filePath, reason, prints } = file;
    return { kind, path: filePath, reason, ...(prints === undefined ? {} : { prints }), ...page };
  }
  const { kind, path: filePath, keyId, lineHmacs, windowSets, shortForms, headHmacs } = file;
  return {
    kind,
    path: filePath,
    keyId,
    lineHmacs,
    windowSets,
    shortForms,
    ...(headHmacs === undefined ? {} : { headHmacs }),
    ...page,
  };
}

function pageMark(file: EditedViewFile): PageMark {
  return file.page === true ? { page: true } : {};
}

/** Whether the key made any of the entry's HMACs. */
function madeWith(file: EditedViewFile, key: ViewKey): boolean {
  if (file.kind === "lines") return file.keyId === key.id;
  return (file.prints ?? []).some((prints) => prints.keyId === key.id);
}

/**
 * The "text" cache value: one keyed HMAC of the stamp and of the entry as
 * stored (path, key id and every HMAC), so another file state, another
 * entry or another key never gives the same value. It holds no text, no
 * length and no HMAC of the text.
 */
function textSeenHmac(file: EditedViewFile, stamp: FileStamp, key: ViewKey): string {
  const stampText = [stamp.size, stamp.mtimeNs, stamp.ctimeNs, stamp.ino, stamp.dev]
    .map(String)
    .join(":");
  const entryText = JSON.stringify(editedFilesJson([file]));
  return key.hmacHex(`${TEXT_SEEN_TAG}${stampText}\u{0}${entryText}`);
}

/** What a scan found: a print, none, or a squashed text too long to scan. */
type Scan = "text" | "none" | "too-large";

/**
 * Whether a line HMAC, a window set or a short form of `groups` (all of the
 * key) is in the file. Line HMACs first; then a squashed text over
 * SQUASHED_TEXT_LIMIT is not scanned.
 */
function printsScan(groups: readonly KeptPrints[], fileText: string, key: ViewKey): Scan {
  const [first, ...rest] = groups;
  if (first === undefined) return "none";
  const prints = rest.reduce(unitedPrints, first);
  if (linesFind(prints.lineHmacs, fileText, key)) return "text";
  return formsScan(prints, squashedFileTexts(fileText), key);
}

/** Whether a line of the file, normalized either way, has a recorded HMAC. */
function linesFind(lineHmacs: readonly string[], fileText: string, key: ViewKey): boolean {
  for (const raw of splitLines(fileText)) {
    const normalized = normalizeLine(raw);
    const checked = new Set([normalized, hmacPassLine(raw)]);
    for (const line of checked) {
      if (!longEnough(line)) continue;
      const lineHmac = key.hmacHex(line);
      if (lineHmacs.some((recorded) => hashesEqual(recorded, lineHmac))) return true;
    }
  }
  return false;
}

/** What a record keeps of the squashed forms of a text. */
interface FormPrints {
  readonly windowSets: readonly (readonly string[])[];
  readonly shortForms: readonly string[];
  readonly headHmacs?: readonly string[];
}

/** The form as a file is squashed for windows: cleaned, then squash, trimmed. */
function windowText(text: string, quotes: QuoteMarkers): string {
  return squash(cleanFileText(text), quotes).trim();
}

/**
 * For each form of `text` (as written, as the view shows and escapes it,
 * with and without blockquote markers at line starts), squashed: a short
 * form's HMAC when it is MIN_LINE_LENGTH to SHORT_FORM_MAX_LENGTH
 * characters, or else the WINDOWS_PER_FORM windows among its first
 * WINDOW_SPAN characters with the lowest HMACs, in the order they first come
 * in the form. A form under MIN_LINE_LENGTH has neither, and so does a
 * longer one with fewer different windows. With them, the head HMAC of each
 * kept window and short form.
 */
function formPrintsOf(
  text: string,
  key: ViewKey,
): FormPrints & { readonly headHmacs: readonly string[] } {
  const sets = new Map<string, readonly string[]>();
  const shortForms = new Set<string>();
  const headHmacs = new Set<string>();
  for (const form of [text, ...needlesFor(text)]) {
    for (const quotes of QUOTE_MARKERS) {
      const chars = Array.from(windowText(form, quotes));
      if (chars.length <= SHORT_FORM_MAX_LENGTH) {
        if (chars.length >= MIN_LINE_LENGTH) {
          shortForms.add(shortFormHmac(chars.join(""), key));
          headHmacs.add(headHmac(chars.slice(0, HEAD_LENGTH).join(""), key));
        }
        continue;
      }
      const chosen = windowSetOf(chars.slice(0, WINDOW_SPAN), key);
      if (chosen === undefined) continue;
      const set = chosen.map((window) => window.windowHmac);
      sets.set(set.join(","), set);
      for (const window of chosen) headHmacs.add(headHmac(window.head, key));
    }
  }
  return {
    windowSets: sortedSets(sets.values()),
    shortForms: [...shortForms],
    headHmacs: [...headHmacs],
  };
}

/** A kept window: its HMAC, and its first HEAD_LENGTH characters for its head HMAC. */
interface ChosenWindow {
  readonly windowHmac: string;
  readonly head: string;
}

/** The lowest WINDOWS_PER_FORM windows by HMAC, in form order, or undefined with fewer windows. */
function windowSetOf(chars: readonly string[], key: ViewKey): readonly ChosenWindow[] | undefined {
  const firstAt = new Map<string, number>();
  for (let start = 0; start + WINDOW_LENGTH <= chars.length; start++) {
    const window = chars.slice(start, start + WINDOW_LENGTH).join("");
    if (!firstAt.has(window)) firstAt.set(window, start);
  }
  if (firstAt.size < WINDOWS_PER_FORM) return undefined;
  return [...firstAt]
    .map(([window, start]) => ({
      windowHmac: key.hmacHex(window),
      head: chars.slice(start, start + HEAD_LENGTH).join(""),
      start,
    }))
    .sort((first, second) => byCodeUnits(first.windowHmac, second.windowHmac))
    .slice(0, WINDOWS_PER_FORM)
    .sort((first, second) => first.start - second.start)
    .map(({ windowHmac, head }) => ({ windowHmac, head }));
}

function shortFormHmac(form: string, key: ViewKey): string {
  return key.hmacHex(`${SHORT_FORM_TAG}${form}`);
}

/**
 * The head's tagged HMAC cut to its first HEAD_HEX_LENGTH hex digits: what
 * a record stores and what a check compares. The full value is never kept.
 */
function headHmac(head: string, key: ViewKey): string {
  return key.hmacHex(`${HEAD_TAG}${head}`).slice(0, HEAD_HEX_LENGTH);
}

/**
 * Whether a window set or a short form is in the squashed file texts. A
 * text over SQUASHED_TEXT_LIMIT is not scanned (`too-large`), even for a
 * record with neither: such a file is never counted clean.
 */
function formsScan(prints: FormPrints, squashedTexts: readonly string[], key: ViewKey): Scan {
  if (squashedTexts.some(overLimit)) return "too-large";
  if (prints.windowSets.length === 0 && prints.shortForms.length === 0) return "none";
  const heads = headFilterOf(prints, key);
  const found =
    windowsFind(prints.windowSets, squashedTexts, key, heads) ||
    shortFormsFind(prints.shortForms, squashedTexts, key, heads);
  return found ? "text" : "none";
}

/** Whether a text is over SQUASHED_TEXT_LIMIT characters (code points). */
function overLimit(squashed: string): boolean {
  // Code points are never more than UTF-16 units, so most texts need no count.
  if (squashed.length <= SQUASHED_TEXT_LIMIT) return false;
  return squashed.length - surrogatePairs(squashed) > SQUASHED_TEXT_LIMIT;
}

/**
 * Says whether a start can begin a kept window or short form, from the head
 * HMAC of its first HEAD_LENGTH characters. Undefined passes every start.
 */
type HeadFilter = ((head: string) => boolean) | undefined;

/**
 * The record's heads as a filter, only when they cover every window set and
 * short form; otherwise none, and every start is tried as before heads.
 */
function headFilterOf(prints: FormPrints, key: ViewKey): HeadFilter {
  const covering = coveringHeads(prints);
  if (covering === undefined) return undefined;
  const wanted = new Set(covering);
  const known = new Map<string, boolean>();
  return (head) => {
    let passes = known.get(head);
    if (passes === undefined) {
      passes = wanted.has(headHmac(head, key));
      if (known.size < HEAD_CACHE_LIMIT) known.set(head, passes);
    }
    return passes;
  };
}

/**
 * The heads, when they can stand for every window set and short form: a
 * record with neither needs none. A record with some and no heads (from
 * before them, joined with one from before them, or an empty list) gets no
 * filter, so nothing is skipped that the record could find. Neither does
 * one with a head that is not HEAD_HEX_LENGTH hex digits: a cut value never
 * equals a full-width one, so such heads would skip every start, copies too.
 */
function coveringHeads(prints: FormPrints): readonly string[] | undefined {
  if (prints.windowSets.length === 0 && prints.shortForms.length === 0) return [];
  const heads = prints.headHmacs;
  if (heads === undefined || heads.length === 0 || !heads.every(isHeadHex)) return undefined;
  return heads;
}

/** The file squashed with blockquote markers kept and dropped, once each when they differ. */
function squashedFileTexts(fileText: string): readonly string[] {
  const squashedTexts: string[] = [];
  for (const quotes of QUOTE_MARKERS) {
    const squashed = windowText(fileText, quotes);
    if (!squashedTexts.includes(squashed)) squashedTexts.push(squashed);
  }
  return squashedTexts;
}

/**
 * Whether a squashed file text has, for some set, its windows in the set's
 * order with the last starting at most WINDOW_SPAN - WINDOW_LENGTH after
 * the first. A copy of the form has them exactly so: the squash makes the
 * copy the same characters as the form.
 */
function windowsFind(
  windowSets: readonly (readonly string[])[],
  squashedTexts: readonly string[],
  key: ViewKey,
  heads: HeadFilter,
): boolean {
  if (windowSets.length === 0) return false;
  const wanted = new Set(windowSets.flat());
  const hmacOf = new Map<string, string>();
  for (const squashed of squashedTexts) {
    const positions = new Map<string, number[]>();
    const chars = Array.from(squashed);
    for (let start = 0; start + WINDOW_LENGTH <= chars.length; start++) {
      // A window whose head is not recorded is not a kept window.
      if (heads !== undefined && !heads(chars.slice(start, start + HEAD_LENGTH).join(""))) {
        continue;
      }
      const window = chars.slice(start, start + WINDOW_LENGTH).join("");
      let windowHmac = hmacOf.get(window);
      if (windowHmac === undefined) {
        windowHmac = key.hmacHex(window);
        hmacOf.set(window, windowHmac);
      }
      if (!wanted.has(windowHmac)) continue;
      const list = positions.get(windowHmac);
      if (list === undefined) positions.set(windowHmac, [start]);
      else list.push(start);
    }
    if (windowSets.some((set) => inOrderWithinSpan(set, positions))) return true;
  }
  return false;
}

/**
 * Whether a squashed file text has a piece of MIN_LINE_LENGTH to
 * SHORT_FORM_MAX_LENGTH characters whose HMAC is a recorded short form. A
 * copy of the form is such a piece, however the file wraps it, since the
 * squash makes it the same characters. Every start in the whole text is
 * tried; only a piece that begins or ends with a space is skipped, since a
 * form is trimmed and never does. The HMACs are looked up in a set of the
 * recorded values, as windowsFind does, and the scan stops at the first one
 * found. With `heads`, a start whose first HEAD_LENGTH characters are no
 * recorded head is skipped: a copy of a form starts with the form's head.
 */
function shortFormsFind(
  shortForms: readonly string[],
  squashedTexts: readonly string[],
  key: ViewKey,
  heads: HeadFilter,
): boolean {
  if (shortForms.length === 0) return false;
  const wanted = new Set(shortForms);
  const notWanted = new Set<string>();
  for (const squashed of squashedTexts) {
    const ends = codePointEnds(squashed);
    for (let start = 0; start + MIN_LINE_LENGTH <= ends.length; start++) {
      const from = start === 0 ? 0 : (ends[start - 1] ?? 0);
      if (squashed.startsWith(" ", from)) continue;
      if (heads !== undefined && !heads(squashed.slice(from, ends[start + HEAD_LENGTH - 1]))) {
        continue;
      }
      const lastCount = Math.min(ends.length, start + SHORT_FORM_MAX_LENGTH);
      for (let count = start + MIN_LINE_LENGTH; count <= lastCount; count++) {
        const piece = squashed.slice(from, ends[count - 1]);
        if (piece.endsWith(" ") || notWanted.has(piece)) continue;
        if (wanted.has(shortFormHmac(piece, key))) return true;
        if (notWanted.size < SHORT_FORM_CACHE_LIMIT) notWanted.add(piece);
      }
    }
  }
  return false;
}

/** For each code point of `text`, the code-unit index just after it. */
function codePointEnds(text: string): readonly number[] {
  const ends: number[] = [];
  let at = 0;
  for (const char of text) {
    at += char.length;
    ends.push(at);
  }
  return ends;
}

/** Whether the windows of `set` start in its order, all within the span. */
function inOrderWithinSpan(
  set: readonly string[],
  positions: ReadonlyMap<string, readonly number[]>,
): boolean {
  const lists = set.map((windowHmac) => positions.get(windowHmac) ?? []);
  const [firsts = [], ...laters] = lists;
  const maxGap = WINDOW_SPAN - WINDOW_LENGTH;
  return firsts.some((first) => {
    let previous = first;
    for (const list of laters) {
      // The earliest start after the one before keeps the chain shortest.
      const next = firstAfter(list, previous);
      if (next === undefined || next - first > maxGap) return false;
      previous = next;
    }
    return true;
  });
}

/** The first value in ascending `list` greater than `after`, by binary search. */
function firstAfter(list: readonly number[], after: number): number | undefined {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((list[middle] ?? Number.POSITIVE_INFINITY) <= after) low = middle + 1;
    else high = middle;
  }
  return list[low];
}

// Code-unit order, never the locale's.
function byCodeUnits(first: string, second: string): number {
  return first < second ? -1 : first > second ? 1 : 0;
}

function sortedSets(sets: Iterable<readonly string[]>): readonly (readonly string[])[] {
  return [...sets]
    .map((set) => ({ set, joinedSet: set.join(",") }))
    .sort((first, second) => byCodeUnits(first.joinedSet, second.joinedSet))
    .map((entry) => entry.set);
}

function splitLines(text: string): readonly string[] {
  return text.split("\n").map((raw) => (raw.endsWith("\r") ? raw.slice(0, -1) : raw));
}

/**
 * Both lists, one record per path, in first-seen order. Two records of one
 * path are joined so that neither loses an HMAC: two `lines` records of the
 * same key stay `lines`, with their HMACs together. Anything else is a file
 * Lomet cannot check, with the first unverifiable record's reason (`no-key`
 * for two keys) and every HMAC of both kept in `prints`, one group per key,
 * so a later check still finds either delete's text.
 */
export function mergeEditedFiles(
  first: readonly EditedViewFile[],
  second: readonly EditedViewFile[],
): readonly EditedViewFile[] {
  const byPath = new Map<string, EditedViewFile>();
  for (const file of [...first, ...second]) {
    const earlier = byPath.get(file.path);
    byPath.set(file.path, earlier === undefined ? file : joined(earlier, file));
  }
  return [...byPath.values()];
}

function joined(left: EditedViewFile, right: EditedViewFile): EditedViewFile {
  // A page only while neither record says the user edited the file.
  const page = left.page === true && right.page === true ? { page: true as const } : {};
  if (left.kind === "lines" && right.kind === "lines" && left.keyId === right.keyId) {
    // A joined entry is a new entry: no "text" cache of either side is kept.
    return { kind: "lines", path: left.path, ...unitedPrints(left, right), ...page };
  }
  const reason =
    left.kind === "unverifiable"
      ? left.reason
      : right.kind === "unverifiable"
        ? right.reason
        : "no-key";
  const prints = printsByKey([...keptPrintsOf(left), ...keptPrintsOf(right)]);
  return {
    kind: "unverifiable",
    path: left.path,
    reason,
    ...(prints.length > 0 ? { prints } : {}),
    ...page,
  };
}

/** The HMAC groups a record holds: a `lines` record's own, or the kept ones. */
function keptPrintsOf(file: EditedViewFile): readonly KeptPrints[] {
  if (file.kind === "unverifiable") return file.prints ?? [];
  const { keyId, lineHmacs, windowSets, shortForms, headHmacs } = file;
  return [
    { keyId, lineHmacs, windowSets, shortForms, ...(headHmacs === undefined ? {} : { headHmacs }) },
  ];
}

/** One group per key id, in first-seen order, each the union of that key's groups. */
function printsByKey(groups: readonly KeptPrints[]): readonly KeptPrints[] {
  const byKeyId = new Map<string, KeptPrints>();
  for (const group of groups) {
    const earlier = byKeyId.get(group.keyId);
    byKeyId.set(group.keyId, earlier === undefined ? group : unitedPrints(earlier, group));
  }
  return [...byKeyId.values()];
}

/**
 * Two groups of one key as one: every HMAC of both, sorted, no repeats.
 * Heads only when both sides' heads cover their own windows and short
 * forms; one side without them leaves the joined group with none, so the
 * check skips no start (a group from before heads must be scanned in full).
 */
function unitedPrints(left: KeptPrints, right: KeptPrints): KeptPrints {
  const lineHmacs = [...new Set([...left.lineHmacs, ...right.lineHmacs])].sort(byCodeUnits);
  const windowSets = new Map<string, readonly string[]>();
  for (const set of [...left.windowSets, ...right.windowSets]) windowSets.set(set.join(","), set);
  const shortForms = [...new Set([...left.shortForms, ...right.shortForms])].sort(byCodeUnits);
  const leftHeads = coveringHeads(left);
  const rightHeads = coveringHeads(right);
  const headHmacs =
    leftHeads === undefined || rightHeads === undefined
      ? []
      : [...new Set([...leftHeads, ...rightHeads])].sort(byCodeUnits);
  return {
    keyId: left.keyId,
    lineHmacs,
    windowSets: sortedSets(windowSets.values()),
    shortForms,
    ...(headHmacs.length > 0 ? { headHmacs } : {}),
  };
}

/**
 * The JSON form stored in `purge_pending`: paths, key ids and HMACs only.
 * `windowSets` and `shortForms` are each left out when empty, so such a
 * record reads the same in a Lomet from before them. An unverifiable
 * record's kept HMACs go under `prints`, left out when there are none: a
 * Lomet from before them ignores the field and reads the file as one it
 * cannot check, never as a `lines` record it could count clean. The
 * `headHmacs` (in a group, left out when empty) and `textSeen` (on the
 * entry, only after a check found the text) are fields an older Lomet
 * ignores and drops when it writes the record back: it then scans in full.
 * `page` (only when set) changes no check, only how the output names the
 * file.
 */
export function editedFilesJson(files: readonly EditedViewFile[]): readonly object[] {
  return files.map((file) => {
    const textSeen = file.textSeen === undefined ? {} : { textSeen: file.textSeen };
    const page = pageMark(file);
    if (file.kind === "lines") {
      return { path: file.path, ...printsJson(file), ...textSeen, ...page };
    }
    const prints = file.prints ?? [];
    return {
      path: file.path,
      unverifiable: file.reason,
      ...(prints.length === 0 ? {} : { prints: prints.map(printsJson) }),
      ...textSeen,
      ...page,
    };
  });
}

function printsJson(prints: KeptPrints): object {
  const headHmacs = prints.headHmacs ?? [];
  return {
    keyId: prints.keyId,
    lineHmacs: prints.lineHmacs,
    ...(prints.windowSets.length === 0 ? {} : { windowSets: prints.windowSets }),
    ...(prints.shortForms.length === 0 ? {} : { shortForms: prints.shortForms }),
    ...(headHmacs.length === 0 ? {} : { headHmacs }),
  };
}

export interface ParsedEditedFiles {
  readonly files: readonly EditedViewFile[];
  /** A legacy record held a SHA-256 of a file; it leaves the store when rewritten. */
  readonly legacyHashes: boolean;
}

const UNVERIFIABLE_REASONS: readonly UnverifiableReason[] = [
  "no-key",
  "no-lines",
  "legacy",
  "unreadable",
];

/**
 * A missing field is no files (a record from before the field); a value
 * that is not a list is undefined. A legacy record `{ path, sha256 }` is read
 * as a file Lomet cannot check: its hash is never compared. Any other entry
 * Lomet cannot read (written by hand, or by a newer Lomet) still names its
 * file, so it is a file Lomet cannot check, never a clean one. So is an
 * unverifiable entry whose kept `prints` Lomet cannot read: none of them is
 * used. An entry with no path names nothing to check and is left out.
 */
export function parseEditedFiles(value: unknown): ParsedEditedFiles | undefined {
  if (value === undefined) return { files: [], legacyHashes: false };
  if (!Array.isArray(value)) return undefined;
  const files: EditedViewFile[] = [];
  let legacyHashes = false;
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const filePath: unknown = Reflect.get(item, "path");
    if (typeof filePath !== "string") continue;
    const unverifiable: unknown = Reflect.get(item, "unverifiable");
    const sha256: unknown = Reflect.get(item, "sha256");
    const ownPrints = parsePrints(item);
    // A cache value Lomet cannot read is no cache: the file is scanned.
    const seenValue: unknown = Reflect.get(item, "textSeen");
    const textSeen = isHmacHex(seenValue) ? { textSeen: seenValue } : {};
    const page = Reflect.get(item, "page") === true ? { page: true as const } : {};
    if (ownPrints !== undefined) {
      files.push(
        ownPrints.lineHmacs.length === 0
          ? { kind: "unverifiable", path: filePath, reason: "no-lines", ...page }
          : { kind: "lines", path: filePath, ...ownPrints, ...textSeen, ...page },
      );
    } else if (isReason(unverifiable)) {
      const kept = parseKeptPrints(Reflect.get(item, "prints"));
      files.push(
        kept === undefined
          ? // Kept HMACs Lomet cannot read could be the only ones that find
            // the text: none are used, and the file is never counted clean.
            { kind: "unverifiable", path: filePath, reason: "unreadable" }
          : {
              kind: "unverifiable",
              path: filePath,
              reason: unverifiable,
              ...(kept.length > 0 ? { prints: kept } : {}),
              ...textSeen,
              ...page,
            },
      );
    } else if (typeof sha256 === "string") {
      legacyHashes = true;
      files.push({ kind: "unverifiable", path: filePath, reason: "legacy" });
    } else {
      files.push({ kind: "unverifiable", path: filePath, reason: "unreadable" });
    }
  }
  return { files, legacyHashes };
}

/**
 * A key id and its HMACs as a `lines` entry stores them, or undefined when
 * any of them is missing or not well formed. `lineHmacs` may be empty here;
 * the caller decides what an empty list means.
 */
function parsePrints(item: unknown): KeptPrints | undefined {
  if (typeof item !== "object" || item === null) return undefined;
  const keyId: unknown = Reflect.get(item, "keyId");
  const lineHmacs: unknown = Reflect.get(item, "lineHmacs");
  if (typeof keyId !== "string" || !KEY_ID_HEX.test(keyId) || !Array.isArray(lineHmacs)) {
    return undefined;
  }
  const hexes = lineHmacs.filter(isHmacHex);
  const windowSets = parseWindowSets(Reflect.get(item, "windowSets"));
  const shortForms = parseShortForms(Reflect.get(item, "shortForms"));
  if (hexes.length !== lineHmacs.length || windowSets === undefined || shortForms === undefined) {
    return undefined;
  }
  const headHmacs = parseHeadHmacs(Reflect.get(item, "headHmacs"));
  return {
    keyId,
    lineHmacs: hexes,
    windowSets,
    shortForms,
    ...(headHmacs === undefined ? {} : { headHmacs }),
  };
}

/**
 * Heads are only a filter, never a print: a value Lomet cannot read, or an
 * empty list, is no heads, and the file is scanned in full. Never
 * unreadable, since no heads can only find more. Full-width heads (64 hex
 * digits, from a dev build before 12-bit heads) are values Lomet cannot
 * read: the list is dropped, not cut, so the file is scanned in full and
 * the next write of the record leaves them out. A list mixing the two
 * widths is dropped too.
 */
function parseHeadHmacs(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const heads = value.filter(isHeadHex);
  return heads.length === value.length ? heads : undefined;
}

function isHeadHex(entry: unknown): entry is string {
  return typeof entry === "string" && HEAD_HEX.test(entry);
}

/**
 * An unverifiable entry's kept HMAC groups. Missing is none (a record from
 * before them, or one with nothing kept). Anything else that is not a list
 * of well-formed groups, each with at least one line HMAC as Lomet writes
 * them, is undefined.
 */
function parseKeptPrints(value: unknown): readonly KeptPrints[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const groups: KeptPrints[] = [];
  for (const entry of value) {
    const group = parsePrints(entry);
    if (group === undefined || group.lineHmacs.length === 0) return undefined;
    groups.push(group);
  }
  return groups;
}

/**
 * Missing is none (a record from before windows). Anything else that is not
 * a list of sets of exactly WINDOWS_PER_FORM HMACs is undefined: a set Lomet
 * cannot read could be the only one that finds a wrapped copy.
 */
function parseWindowSets(value: unknown): readonly (readonly string[])[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const sets: (readonly string[])[] = [];
  for (const set of value) {
    if (!Array.isArray(set) || set.length !== WINDOWS_PER_FORM) return undefined;
    const hexes = set.filter(isHmacHex);
    if (hexes.length !== set.length) return undefined;
    sets.push(hexes);
  }
  return sets;
}

/**
 * Missing is none (a record from before short forms: its short texts are
 * checked by their lines only, as they were). Anything else that is not a
 * list of HMACs is undefined: a value Lomet cannot read could be the only
 * one that finds a short text, so the file must not count clean.
 */
function parseShortForms(value: unknown): readonly string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const hexes = value.filter(isHmacHex);
  return hexes.length === value.length ? hexes : undefined;
}

function isHmacHex(entry: unknown): entry is string {
  return typeof entry === "string" && HMAC_HEX.test(entry);
}

function isReason(value: unknown): value is UnverifiableReason {
  return UNVERIFIABLE_REASONS.some((reason) => reason === value);
}

/** Lengths in code points, so Thai or an emoji counts as the characters it is. */
function longEnough(line: string): boolean {
  if (line.length < MIN_LINE_LENGTH) return false;
  if (line.length >= MIN_LINE_LENGTH * 2) return true;
  return line.length - surrogatePairs(line) >= MIN_LINE_LENGTH;
}

/** A high surrogate and the low one after it are one code point: how many such pairs. */
function surrogatePairs(text: string): number {
  let pairs = 0;
  for (let index = 1; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    const previous = text.charCodeAt(index - 1);
    if (unit >= 0xdc00 && unit <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff) pairs++;
  }
  return pairs;
}

/** Compared in constant time for equal lengths (the codeHash pattern in purge.ts). */
export function hashesEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}
