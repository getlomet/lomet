// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Help text wraps at min(terminal columns, 80) (D14). Result-line wrapping
// lives in text.ts and does not go through here. A wrapped line continues at
// its description column (the text after a run of two spaces, as in a flag
// table), else at its own indent.

const MIN_TEXT_COLUMNS = 20;
const NARROW_INDENT = 2;

function continuationIndent(line: string): number {
  const indent = line.length - line.trimStart().length;
  const gap = line.indexOf("  ", indent);
  if (gap === -1) return indent;
  let column = gap;
  while (line[column] === " ") column++;
  return column < line.length ? column : indent;
}

function wrapLine(line: string, width: number): string[] {
  if (line.length <= width) return [line];
  const lead = line.length - line.trimStart().length;
  const hang = continuationIndent(line);
  // Indents are kept while they leave room for words. Past that, the line
  // starts at a small indent and continues there.
  const available = width - MIN_TEXT_COLUMNS;
  const start = lead <= available ? lead : Math.min(lead, NARROW_INDENT);
  const pad = " ".repeat(hang <= available ? hang : start);
  const output: string[] = [];
  let current = " ".repeat(start);
  let hasWord = false;
  // Splitting on single spaces keeps runs of spaces as empty words, so the
  // column gaps of a flag table survive.
  for (const word of line.slice(lead).split(" ")) {
    if (hasWord && word !== "" && current.length + 1 + word.length > width) {
      output.push(current.trimEnd());
      current = pad + word;
    } else {
      current += hasWord ? ` ${word}` : word;
    }
    hasWord = true;
  }
  output.push(current);
  return output;
}

/** Wraps every line longer than `width` at spaces. Words longer than a line stay whole. */
export function wrapText(text: string, width: number): string {
  return text
    .split("\n")
    .flatMap((line) => wrapLine(line, width))
    .join("\n");
}
