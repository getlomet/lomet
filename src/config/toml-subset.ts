// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// A strict TOML subset for ~/.lomet/config.toml (docs/memory-design.md A3):
// tables, bare and dotted keys, basic strings, booleans, decimal integers,
// single-line arrays of those, and comments. Anything else is an error that
// names the line. A hand-written scanner with no regex, linear in the input,
// so a hostile config cannot stall the CLI (memory-design section 5).

export type TomlScalar = string | boolean | number;
export type TomlValue = TomlScalar | readonly TomlScalar[];

export interface TomlEntry {
  /** Full dotted path, for example `view.enabled`. */
  readonly key: string;
  readonly value: TomlValue;
  /** 1-based line of the key. */
  readonly line: number;
  /** 0-based code unit offsets of the value within its line. */
  readonly valueStart: number;
  readonly valueEnd: number;
}

export interface TomlTable {
  /** Full dotted path of a `[header]`. */
  readonly key: string;
  /** 1-based line of the header. */
  readonly line: number;
}

export interface TomlDocument {
  /** In file order. */
  readonly entries: readonly TomlEntry[];
  /** Tables named by a header, in file order. */
  readonly tables: readonly TomlTable[];
}

/** TOML features outside the subset. */
export type TomlFeature =
  | "array-of-tables"
  | "multiline-string"
  | "literal-string"
  | "quoted-key"
  | "inline-table"
  | "float"
  | "special-float"
  | "date-time"
  | "non-decimal-integer"
  | "multiline-array"
  | "nested-array";

export type TomlExpected =
  | "key"
  | "equals"
  | "value"
  | "end-of-line"
  | "closing-bracket"
  | "closing-quote"
  | "comma-or-bracket";

export type TomlProblem =
  | { readonly code: "unsupported"; readonly feature: TomlFeature }
  | { readonly code: "expected"; readonly what: TomlExpected }
  | { readonly code: "invalid-escape" }
  | { readonly code: "control-character" }
  | { readonly code: "invalid-integer" }
  | { readonly code: "integer-out-of-range" }
  | { readonly code: "key-too-deep"; readonly max: number }
  | { readonly code: "duplicate-key"; readonly key: string }
  | { readonly code: "duplicate-table"; readonly key: string }
  | { readonly code: "key-conflict"; readonly key: string };

export interface TomlError {
  /** 1-based. */
  readonly line: number;
  /** 1-based, in UTF-16 code units. */
  readonly column: number;
  readonly problem: TomlProblem;
}

export type TomlParseOutcome =
  | { readonly kind: "ok"; readonly document: TomlDocument }
  | { readonly kind: "error"; readonly error: TomlError };

/**
 * Keys deeper than this are refused. Every key path is compared with its
 * prefixes, so the cap keeps that work linear in the line length.
 */
export const MAX_KEY_SEGMENTS = 8;

const TAB = 0x09;
const SPACE = 0x20;
const QUOTE = 0x22;
const HASH = 0x23;
const APOSTROPHE = 0x27;
const PLUS = 0x2b;
const COMMA = 0x2c;
const MINUS = 0x2d;
const DOT = 0x2e;
const COLON = 0x3a;
const EQUALS = 0x3d;
const BACKSLASH = 0x5c;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;
const UNDERSCORE = 0x5f;
const OPEN_BRACE = 0x7b;
const DEL = 0x7f;
const BOM = 0xfeff;

function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function isLetter(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isBareKeyChar(code: number): boolean {
  return isLetter(code) || isDigit(code) || code === UNDERSCORE || code === MINUS;
}

// Characters a number, date or boolean may be built from. They are read as
// one token, which is then classified.
function isBareValueChar(code: number): boolean {
  return isBareKeyChar(code) || code === PLUS || code === DOT || code === COLON;
}

function isHexDigit(code: number): boolean {
  return isDigit(code) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);
}

/** A scan failure, returned (never thrown) up to parseToml. */
class Failed {
  constructor(
    readonly column: number,
    readonly problem: TomlProblem,
  ) {}
}

function failed(value: unknown): value is Failed {
  return value instanceof Failed;
}

class Cursor {
  position = 0;
  constructor(readonly text: string) {}

  get code(): number {
    return this.position < this.text.length ? this.text.charCodeAt(this.position) : -1;
  }

  at(offset: number): number {
    const index = this.position + offset;
    return index < this.text.length ? this.text.charCodeAt(index) : -1;
  }

  // A method, not a getter: TypeScript keeps a getter narrowed across the
  // calls that move the cursor.
  atEnd(): boolean {
    return this.position >= this.text.length;
  }

  skipSpace(): void {
    while (this.code === SPACE || this.code === TAB) this.position++;
  }

  fail(problem: TomlProblem, position = this.position): Failed {
    return new Failed(position + 1, problem);
  }
}

function firstControlCharacter(line: string): number {
  for (let index = 0; index < line.length; index++) {
    const code = line.charCodeAt(index);
    if ((code < SPACE && code !== TAB) || code === DEL) return index;
  }
  return -1;
}

/** Expects only spaces and an optional comment up to the end of the line. */
function expectLineEnd(cursor: Cursor): Failed | undefined {
  cursor.skipSpace();
  if (cursor.atEnd() || cursor.code === HASH) return undefined;
  return cursor.fail({ code: "expected", what: "end-of-line" });
}

function readKey(cursor: Cursor): readonly string[] | Failed {
  const segments: string[] = [];
  for (;;) {
    cursor.skipSpace();
    if (cursor.code === QUOTE || cursor.code === APOSTROPHE)
      return cursor.fail({ code: "unsupported", feature: "quoted-key" });
    const start = cursor.position;
    while (isBareKeyChar(cursor.code)) cursor.position++;
    if (cursor.position === start) return cursor.fail({ code: "expected", what: "key" });
    segments.push(cursor.text.slice(start, cursor.position));
    if (segments.length > MAX_KEY_SEGMENTS)
      return cursor.fail({ code: "key-too-deep", max: MAX_KEY_SEGMENTS }, start);
    cursor.skipSpace();
    if (cursor.code !== DOT) return segments;
    cursor.position++;
  }
}

function readBasicString(cursor: Cursor): string | Failed {
  const open = cursor.position;
  if (cursor.at(1) === QUOTE && cursor.at(2) === QUOTE)
    return cursor.fail({ code: "unsupported", feature: "multiline-string" });
  cursor.position++;
  const chunks: string[] = [];
  let runStart = cursor.position;
  for (;;) {
    const code = cursor.code;
    if (code === -1) return cursor.fail({ code: "expected", what: "closing-quote" }, open);
    if (code === QUOTE) {
      chunks.push(cursor.text.slice(runStart, cursor.position));
      cursor.position++;
      return chunks.join("");
    }
    if (code !== BACKSLASH) {
      cursor.position++;
      continue;
    }
    chunks.push(cursor.text.slice(runStart, cursor.position));
    const escaped = readEscape(cursor);
    if (failed(escaped)) return escaped;
    chunks.push(escaped);
    runStart = cursor.position;
  }
}

const SIMPLE_ESCAPES: ReadonlyMap<string, string> = new Map([
  ["b", "\b"],
  ["t", "\t"],
  ["n", "\n"],
  ["f", "\f"],
  ["r", "\r"],
  ['"', '"'],
  ["\\", "\\"],
]);

function readEscape(cursor: Cursor): string | Failed {
  const start = cursor.position;
  const letter = cursor.text[cursor.position + 1] ?? "";
  const simple = SIMPLE_ESCAPES.get(letter);
  if (simple !== undefined) {
    cursor.position += 2;
    return simple;
  }
  const digits = letter === "u" ? 4 : letter === "U" ? 8 : 0;
  if (digits === 0) return cursor.fail({ code: "invalid-escape" }, start);
  let value = 0;
  for (let index = 0; index < digits; index++) {
    const code = cursor.at(2 + index);
    if (!isHexDigit(code)) return cursor.fail({ code: "invalid-escape" }, start);
    value = value * 16 + Number.parseInt(String.fromCharCode(code), 16);
  }
  // Only Unicode scalar values: no surrogates, nothing past U+10FFFF.
  if (value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff))
    return cursor.fail({ code: "invalid-escape" }, start);
  cursor.position += 2 + digits;
  return String.fromCodePoint(value);
}

function classifyBare(token: string): TomlScalar | TomlProblem {
  if (token === "true") return true;
  if (token === "false") return false;
  const signed = token.startsWith("+") || token.startsWith("-");
  const body = signed ? token.slice(1) : token;
  if (body === "inf" || body === "nan") return { code: "unsupported", feature: "special-float" };
  if (!isDigit(body.charCodeAt(0))) return { code: "expected", what: "value" };
  if (body.includes(":") || body.includes("-"))
    return { code: "unsupported", feature: "date-time" };
  const prefix = body.slice(0, 2);
  if (prefix === "0x" || prefix === "0o" || prefix === "0b")
    return { code: "unsupported", feature: "non-decimal-integer" };
  if (body.includes(".") || body.includes("e") || body.includes("E"))
    return { code: "unsupported", feature: "float" };
  return decimalInteger(signed ? token.slice(0, 1) : "", body);
}

function decimalInteger(sign: string, body: string): number | TomlProblem {
  const digits: string[] = [];
  for (let index = 0; index < body.length; index++) {
    const code = body.charCodeAt(index);
    if (isDigit(code)) {
      digits.push(body.charAt(index));
      continue;
    }
    // An underscore must sit between two digits; the body starts with one.
    if (code !== UNDERSCORE || !isDigit(body.charCodeAt(index + 1)))
      return { code: "invalid-integer" };
  }
  if (digits.length > 1 && digits[0] === "0") return { code: "invalid-integer" };
  const value = Number(`${sign}${digits.join("")}`);
  if (!Number.isSafeInteger(value)) return { code: "integer-out-of-range" };
  // -0 reads as 0.
  return value === 0 ? 0 : value;
}

function readScalar(cursor: Cursor): TomlScalar | Failed {
  const code = cursor.code;
  if (code === QUOTE) return readBasicString(cursor);
  if (code === APOSTROPHE) return cursor.fail({ code: "unsupported", feature: "literal-string" });
  if (code === OPEN_BRACE) return cursor.fail({ code: "unsupported", feature: "inline-table" });
  const start = cursor.position;
  while (isBareValueChar(cursor.code)) cursor.position++;
  if (cursor.position === start) return cursor.fail({ code: "expected", what: "value" });
  const scalar = classifyBare(cursor.text.slice(start, cursor.position));
  return typeof scalar === "object" ? cursor.fail(scalar, start) : scalar;
}

function readArray(cursor: Cursor): readonly TomlScalar[] | Failed {
  cursor.position++;
  const items: TomlScalar[] = [];
  for (;;) {
    cursor.skipSpace();
    if (cursor.atEnd() || cursor.code === HASH)
      return cursor.fail({ code: "unsupported", feature: "multiline-array" });
    if (cursor.code === CLOSE_BRACKET) {
      cursor.position++;
      return items;
    }
    if (cursor.code === OPEN_BRACKET)
      return cursor.fail({ code: "unsupported", feature: "nested-array" });
    const item = readScalar(cursor);
    if (failed(item)) return item;
    items.push(item);
    cursor.skipSpace();
    if (cursor.atEnd() || cursor.code === HASH)
      return cursor.fail({ code: "unsupported", feature: "multiline-array" });
    if (cursor.code === CLOSE_BRACKET) {
      cursor.position++;
      return items;
    }
    if (cursor.code !== COMMA) return cursor.fail({ code: "expected", what: "comma-or-bracket" });
    cursor.position++;
  }
}

function readValue(cursor: Cursor): TomlValue | Failed {
  if (cursor.atEnd() || cursor.code === HASH)
    return cursor.fail({ code: "expected", what: "value" });
  return cursor.code === OPEN_BRACKET ? readArray(cursor) : readScalar(cursor);
}

/** Tracks which paths are values and which are tables, as TOML requires. */
class KeySpace {
  private readonly values = new Set<string>();
  /** Tables defined by a header or implicitly by a dotted key. */
  private readonly defined = new Set<string>();
  /** Tables defined by a header. */
  private readonly headers = new Set<string>();
  /** Parents of headers, which a later header may still define. */
  private readonly headerParents = new Set<string>();

  defineTable(segments: readonly string[]): TomlProblem | undefined {
    const key = segments.join(".");
    for (const prefix of prefixes(segments)) {
      if (this.values.has(prefix)) return { code: "key-conflict", key: prefix };
    }
    if (this.values.has(key)) return { code: "key-conflict", key };
    if (this.defined.has(key)) return { code: "duplicate-table", key };
    this.defined.add(key);
    this.headers.add(key);
    for (const prefix of prefixes(segments)) this.headerParents.add(prefix);
    return undefined;
  }

  defineValue(table: readonly string[], segments: readonly string[]): TomlProblem | undefined {
    const full = [...table, ...segments];
    const key = full.join(".");
    if (this.values.has(key)) return { code: "duplicate-key", key };
    if (this.defined.has(key) || this.headerParents.has(key)) return { code: "key-conflict", key };
    // Tables that this dotted key creates inside the current table.
    const created = prefixes(full).slice(table.length);
    for (const prefix of created) {
      if (this.values.has(prefix)) return { code: "key-conflict", key: prefix };
      if (this.headers.has(prefix)) return { code: "duplicate-table", key: prefix };
    }
    for (const prefix of created) this.defined.add(prefix);
    this.values.add(key);
    return undefined;
  }
}

/** Proper prefixes, shortest first: a.b.c gives a, a.b. */
function prefixes(segments: readonly string[]): readonly string[] {
  const result: string[] = [];
  for (let length = 1; length < segments.length; length++) {
    result.push(segments.slice(0, length).join("."));
  }
  return result;
}

/**
 * Splits on LF and drops the CR of a CRLF and a leading byte order mark, so
 * line numbers match the file.
 */
export function tomlLines(text: string): readonly string[] {
  const body = text.charCodeAt(0) === BOM ? text.slice(1) : text;
  return body.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

export function parseToml(text: string): TomlParseOutcome {
  const lines = tomlLines(text);
  const entries: TomlEntry[] = [];
  const tables: TomlTable[] = [];
  const keySpace = new KeySpace();
  let table: readonly string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const lineText = lines[index] ?? "";
    const line = index + 1;
    const control = firstControlCharacter(lineText);
    if (control !== -1)
      return failure(line, new Failed(control + 1, { code: "control-character" }));
    const cursor = new Cursor(lineText);
    cursor.skipSpace();
    if (cursor.atEnd() || cursor.code === HASH) continue;
    if (cursor.code === OPEN_BRACKET) {
      const header = readHeader(cursor, keySpace);
      if (failed(header)) return failure(line, header);
      table = header;
      tables.push({ key: header.join("."), line });
      continue;
    }
    const entry = readEntry(cursor, keySpace, table, line);
    if (failed(entry)) return failure(line, entry);
    entries.push(entry);
  }
  return { kind: "ok", document: { entries, tables } };
}

function readHeader(cursor: Cursor, keySpace: KeySpace): readonly string[] | Failed {
  const start = cursor.position;
  if (cursor.at(1) === OPEN_BRACKET)
    return cursor.fail({ code: "unsupported", feature: "array-of-tables" });
  cursor.position++;
  const segments = readKey(cursor);
  if (failed(segments)) return segments;
  if (cursor.code !== CLOSE_BRACKET)
    return cursor.fail({ code: "expected", what: "closing-bracket" });
  cursor.position++;
  const end = expectLineEnd(cursor);
  if (end !== undefined) return end;
  const problem = keySpace.defineTable(segments);
  return problem === undefined ? segments : cursor.fail(problem, start);
}

function readEntry(
  cursor: Cursor,
  keySpace: KeySpace,
  table: readonly string[],
  line: number,
): TomlEntry | Failed {
  const keyStart = cursor.position;
  const segments = readKey(cursor);
  if (failed(segments)) return segments;
  if (table.length + segments.length > MAX_KEY_SEGMENTS)
    return cursor.fail({ code: "key-too-deep", max: MAX_KEY_SEGMENTS }, keyStart);
  if (cursor.code !== EQUALS) return cursor.fail({ code: "expected", what: "equals" });
  cursor.position++;
  cursor.skipSpace();
  const valueStart = cursor.position;
  const value = readValue(cursor);
  if (failed(value)) return value;
  const valueEnd = cursor.position;
  const end = expectLineEnd(cursor);
  if (end !== undefined) return end;
  const problem = keySpace.defineValue(table, segments);
  if (problem !== undefined) return cursor.fail(problem, keyStart);
  return { key: [...table, ...segments].join("."), value, line, valueStart, valueEnd };
}

function failure(line: number, scan: Failed): TomlParseOutcome {
  return { kind: "error", error: { line, column: scan.column, problem: scan.problem } };
}
