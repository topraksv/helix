/**
 * Helix's month arithmetic over the kit's calendar (`src/kit/domain/dates.ts`): month keys, a month's days, and the
 * rules a monthly table entry follows. Dates stay local `YYYY-MM-DD` strings, months `YYYY-MM` keys.
 */

import { addMonthsToKey, isISODate, monthKeyOf, todayISO, type ISODate, type MonthKey } from "../kit/domain/dates";

// One import path for Helix: a split import line in every caller costs more than this re-export.
export * from "../kit/domain/dates";

const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const MONTH_END_DAY = 31;

/** Whether a value is a well-formed `YYYY-MM` key with a real month. Route params need it: `lastDayOf` THROWS on a bad month. */
export function isMonthKey(value: unknown): value is MonthKey {
  return typeof value === "string" && MONTH_KEY_RE.test(value) && Number(value.slice(0, 4)) >= 1;
}

export function isMonthDay(value: string | number): boolean {
  const day = Number(value);
  return Number.isInteger(day) && day >= 1 && day <= MONTH_END_DAY;
}

export function assertISODate(value: string): ISODate {
  if (!isISODate(value)) throw new Error(`Invalid ISO date: ${value}`);
  return value;
}

export function yearOf(key: MonthKey | ISODate): number {
  return Number(key.slice(0, 4));
}

export function monthOf(key: MonthKey | ISODate): number {
  return Number(key.slice(5, 7));
}

export function dayOf(date: ISODate): number {
  return Number(date.slice(8, 10));
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  const lengths = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const days = lengths[month - 1];
  if (days == null) throw new Error(`Invalid month: ${month}`);
  return days;
}

export function makeMonthKey(year: number, month: number): MonthKey {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

/**
 * Clamp a nominal day-of-month (e.g. billing day 31) into the given month.
 * Fails closed on 0, NaN or negative days: they would otherwise become strings
 * like `"2026-03-00"` that sort and filter as real dates. Generation sites
 * guard with `isMonthDay` and skip rather than invent a date.
 */
export function clampDayToMonth(year: number, month: number, day: number): ISODate {
  if (!isMonthDay(day)) throw new Error(`Invalid day of month: ${day}`);
  return `${makeMonthKey(year, month)}-${String(Math.min(day, daysInMonth(year, month))).padStart(2, "0")}`;
}

/** Whole months from `a` to `b` (b - a). */
export function monthDiff(a: MonthKey, b: MonthKey): number {
  return yearOf(b) * 12 + monthOf(b) - (yearOf(a) * 12 + monthOf(a));
}

/** Inclusive range of month keys; an end before the start is none, as `Array.from` reads a negative length as 0. */
export function monthRange(start: MonthKey, end: MonthKey): MonthKey[] {
  return Array.from({ length: monthDiff(start, end) + 1 }, (_, i) => addMonthsToKey(start, i));
}

export function firstDayOf(key: MonthKey): ISODate {
  return `${key}-01`;
}

export function lastDayOf(key: MonthKey): ISODate {
  return clampDayToMonth(yearOf(key), monthOf(key), MONTH_END_DAY);
}

/**
 * The LOCAL calendar day a stored UTC timestamp falls on. Slicing the first ten
 * characters reads the UTC day, which is behind the local one for hours of
 * every day east of UTC. Null for absent or unparseable input.
 */
export function localDayOfTimestamp(timestamp: unknown): ISODate | null {
  // A number is a timestamp `Date` accepts and this contract does not.
  if (typeof timestamp !== "string") return null;
  const parsed = new Date(timestamp);
  return Number.isNaN(parsed.getTime()) ? null : todayISO(parsed);
}

/**
 * Pick the day used by a transaction created from a monthly table cell.
 * The current month is anchored to today so it affects the current balance;
 * selecting another month is itself explicit historical/future intent.
 */
export function dateForMonthEntry(month: MonthKey, today: ISODate = todayISO()): ISODate {
  return monthKeyOf(today) === month ? today : `${month}-15`;
}

/** A start/entry month may never sit in the future: the current month is the latest allowed. */
export function isCurrentOrFutureMonth(month: MonthKey, today: ISODate = todayISO()): boolean {
  return month >= monthKeyOf(today);
}

/** The server's day, UTC+14 (migration 47): a stored row may carry another device's today, a typed date only ours. */
export const serverTodayISO = (): ISODate => new Date(Date.now() + 504e5).toISOString().slice(0, 10) as ISODate;
