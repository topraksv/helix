/**
 * Recurrence engine: advancing next-due dates for subscriptions and
 * recurring incomes. The nominal billing day is preserved across months and
 * clamped into short months (Jan 31 → Feb 28 → Mar 31, not Mar 28).
 */

import {
  addMonthsToKey,
  addDaysISO,
  clampDayToMonth,
  daysBetweenISO,
  isMonthDay,
  monthKeyOf,
  monthOf,
  yearOf,
  type ISODate,
  type MonthKey,
} from "../kit/domain/dates";

/**
 * Hard upper bound on how many steps a recurrence walk may take before it is
 * treated as corrupt data. 6000 monthly steps = 500 years — far beyond any
 * legitimate schedule, so hitting it means a bad anchor/interval slipped past
 * validation. The loops break at this bound instead of spinning forever.
 */
const MAX_RECURRENCE_STEPS = 6000;
export const MAX_SUBSCRIPTION_INTERVAL_MONTHS = 12;

/** A safe, positive integer month interval, or null when the value is invalid. */
function safeIntervalMonths(intervalMonths: number): number | null {
  return Number.isInteger(intervalMonths)
    && intervalMonths >= 1
    && intervalMonths <= MAX_SUBSCRIPTION_INTERVAL_MONTHS
    ? intervalMonths
    : null;
}

/** Due date for a nominal billing day within a given month (clamped). */
export function dueDateInMonth(month: MonthKey, billingDay: number): ISODate {
  return clampDayToMonth(yearOf(month), monthOf(month), billingDay);
}

/**
 * Advance a due date by the cycle interval. `billingDay` is the user's
 * nominal day; pass it explicitly so clamping never becomes sticky.
 */
export function advanceDueDate(current: ISODate, intervalMonths: number, billingDay: number): ISODate {
  const nextMonth = addMonthsToKey(monthKeyOf(current), intervalMonths);
  return dueDateInMonth(nextMonth, billingDay);
}

/** First due date strictly after `after`, starting from `from`. */
export function nextDueAfter(
  from: ISODate,
  after: ISODate,
  intervalMonths: number,
  billingDay: number,
): ISODate {
  // Guard against a non-positive interval: advancing by 0 months never moves
  // the date, so the loops below would spin forever. Fall back to a single
  // month step so a corrupt interval still yields a finite, sane date.
  const step = safeIntervalMonths(intervalMonths) ?? 1;
  let due = dueDateInMonth(monthKeyOf(from), billingDay);
  if (due < from) due = advanceDueDate(due, step, billingDay);
  for (let i = 0; due <= after && i < MAX_RECURRENCE_STEPS; i++) {
    due = advanceDueDate(due, step, billingDay);
  }
  return due;
}

/** All due dates of a rule that fall inside [fromInclusive, toInclusive]. */
export function dueDatesInRange(
  anchorDue: ISODate,
  intervalMonths: number,
  billingDay: number,
  fromInclusive: ISODate,
  toInclusive: ISODate,
): ISODate[] {
  // A non-positive/NaN interval can never advance the date — without this guard
  // the loop spins forever and freezes the app (a corrupt subscription row from
  // a hand-edited backup or a tampered sync could set interval_months = 0).
  // Treat it as "no schedule" rather than looping.
  if (safeIntervalMonths(intervalMonths) == null) return [];
  // Same source of corruption, same fail-closed answer: a billing day outside
  // 1–31 has no due date to clamp into a month, so there is no schedule.
  if (!isMonthDay(billingDay)) return [];
  const dates: ISODate[] = [];
  let due = anchorDue;
  // Rewind is not needed: callers always pass anchorDue <= range start or inside it.
  for (let i = 0; due <= toInclusive && i < MAX_RECURRENCE_STEPS; i++) {
    if (due >= fromInclusive) dates.push(due);
    due = advanceDueDate(due, intervalMonths, billingDay);
  }
  return dates;
}

/** Calendar-day recurrence that stays stable across timezone/DST boundaries. */
export function dayIntervalDatesInRange(
  anchor: ISODate,
  intervalDays: number,
  fromInclusive: ISODate,
  toInclusive: ISODate,
): ISODate[] {
  if (!Number.isInteger(intervalDays) || intervalDays < 1 || anchor > toInclusive) return [];
  let due = anchor;
  if (due < fromInclusive) {
    const elapsedDays = daysBetweenISO(anchor, fromInclusive);
    due = addDaysISO(anchor, Math.floor(elapsedDays / intervalDays) * intervalDays);
    if (due < fromInclusive) due = addDaysISO(due, intervalDays);
  }
  const dates: ISODate[] = [];
  for (let i = 0; due <= toInclusive && i < MAX_RECURRENCE_STEPS; i++) {
    if (due >= fromInclusive) dates.push(due);
    due = addDaysISO(due, intervalDays);
  }
  return dates;
}
