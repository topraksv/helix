/** Helix's month arithmetic over the kit's calendar. */

import { describe, expect, it } from "vitest";

import { addDaysISO, addMonthsToKey, assertISODate, clampDayToMonth, daysBetweenISO, daysInMonth, firstDayOf, isISODate, isMonthDay, isMonthKey, lastDayOf, localDayOfTimestamp, makeMonthKey, monthRange } from "../../src/domain/calendar";

describe("calendar", () => {
  it("asserts a real day and refuses another", () => {
    expect(assertISODate("2026-12-31")).toBe("2026-12-31");
    expect(() => assertISODate("2026-02-31")).toThrow(/Invalid ISO date/);
  });

  it("reads a month key, anchored at both ends, and refuses a route param that is not one", () => {
    for (const key of ["0001-01", "2026-01", "2026-07", "2026-12", "1999-10"]) expect(isMonthKey(key)).toBe(true);
    const monthLike = { toString: () => "2026-01", slice: (start: number, end: number) => "2026-01".slice(start, end) };
    for (const bad of ["garbage", "0000-01", "x2026-01", "2026-01x", "2026-13", "2026-00", "2026-99", "2026-7", "", "../etc", "2026", "2026-012026-01", null, undefined, 202607, monthLike]) {
      expect(isMonthKey(bad)).toBe(false);
    }
    // The reason the guard exists: the range helpers throw on exactly those values, during render.
    for (const bad of ["garbage", "2026-13", "", "../etc"]) expect(() => lastDayOf(bad)).toThrow(/Invalid month/);
  });

  it("pads the year to four digits and ranges months inclusively", () => {
    expect(makeMonthKey(7, 2)).toBe("0007-02");
    expect(monthRange("2026-02", "2026-01")).toEqual([]);
    expect(monthRange("2026-03", "2026-01")).toEqual([]);
    expect(monthRange("2026-01", "2026-01")).toEqual(["2026-01"]);
  });

  it("keeps month and day algebra across the full 400-year Gregorian cycle", () => {
    for (let year = 2000; year < 2400; year += 1) {
      for (let month = 1; month <= 12; month += 1) {
        const key = makeMonthKey(year, month);
        const next = addMonthsToKey(key, 1);
        const last = lastDayOf(key);
        expect(monthRange(key, next)).toEqual([key, next]);
        expect(isISODate(last)).toBe(true);
        expect(addDaysISO(last, 1)).toBe(firstDayOf(next));
        expect(daysBetweenISO(firstDayOf(key), firstDayOf(next))).toBe(daysInMonth(year, month));
      }
    }
  });

  it("clamps a month-end day of 31 into the month, and invents no day outside 1–31", () => {
    expect([isMonthDay("31"), isMonthDay(1)]).toEqual([true, true]);
    expect(clampDayToMonth(2026, 2, 31)).toBe("2026-02-28");
    expect(clampDayToMonth(2024, 2, 31)).toBe("2024-02-29");
    expect(clampDayToMonth(2026, 4, 31)).toBe("2026-04-30");
    expect(clampDayToMonth(2026, 3, 15)).toBe("2026-03-15");
    // A fabricated "2026-03-00" would sort and compare as a real date.
    for (const day of [0, -5, 32, 99, NaN, 1.5, Infinity]) expect(() => clampDayToMonth(2026, 3, day)).toThrow(/invalid day of month/i);
    for (const value of ["", "0", "32", "2.5", "not-a-day"]) expect(isMonthDay(value)).toBe(false);
  });

  // The timezone-dependent half is locale-timezone.test.ts.
  it("reads a stored timestamp as a calendar day, and invents none", () => {
    expect(localDayOfTimestamp("2026-08-18T09:00:00.000Z")).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    // A number is a plausible timestamp everywhere except this contract.
    for (const value of [null, undefined, "", "not a timestamp", "2026-13-45T99:00:00.000Z", 1_755_000_000_000, { createdAt: "2026-08-18" }]) {
      expect(localDayOfTimestamp(value)).toBeNull();
    }
  });
});
