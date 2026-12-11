import { monthKeyOf, todayISO, type ISODate, type MonthKey } from "../kit/domain/dates";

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
