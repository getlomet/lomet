// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// Calendar dates as `YYYY-MM-DD` strings, compared in UTC (docs/architecture.md
// section 8). No Date parsing of free text: the shape is checked by hand and
// the day must exist in that month.

const DAY_MS = 24 * 60 * 60 * 1000;

function digitsAt(text: string, start: number, count: number): number | undefined {
  const digits = text.slice(start, start + count);
  return digits.length === count && /^[0-9]+$/.test(digits) ? Number(digits) : undefined;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function daysInMonth(year: number, month: number): number {
  if (month === 2 && isLeapYear(year)) return 29;
  return DAYS_IN_MONTH[month - 1] ?? 0;
}

/** True for a real calendar date written as `YYYY-MM-DD` (2026-02-30 is not). */
export function isCalendarDate(text: string): boolean {
  if (text.length !== 10 || text[4] !== "-" || text[7] !== "-") return false;
  const year = digitsAt(text, 0, 4);
  const month = digitsAt(text, 5, 2);
  const day = digitsAt(text, 8, 2);
  if (year === undefined || month === undefined || day === undefined) return false;
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  return day <= daysInMonth(year, month);
}

function toEpochDay(date: string): number {
  // setUTCFullYear, not Date.UTC, which reads the years 0 to 99 as 1900 to 1999.
  const moment = new Date(0);
  moment.setUTCFullYear(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
  );
  return Math.floor(moment.getTime() / DAY_MS);
}

function assertCalendarDate(date: string): void {
  if (!isCalendarDate(date)) throw new RangeError(`not a calendar date: ${date}`);
}

/**
 * `date` plus `days` calendar days, or undefined when the result is not a
 * `YYYY-MM-DD` date (after 9999-12-31, before 0001-01-01). Throws on a
 * malformed date: callers validate first.
 */
export function addDays(date: string, days: number): string | undefined {
  assertCalendarDate(date);
  const shifted = new Date((toEpochDay(date) + days) * DAY_MS);
  if (Number.isNaN(shifted.getTime())) return undefined;
  const text = shifted.toISOString().slice(0, 10);
  return isCalendarDate(text) ? text : undefined;
}

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  assertCalendarDate(from);
  assertCalendarDate(to);
  return toEpochDay(to) - toEpochDay(from);
}
