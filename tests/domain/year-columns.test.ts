import { describe, expect, it } from "vitest";
import { dateForMonthEntry, isCurrentOrFutureMonth } from "../../src/domain/entry-month";
import { addMonthsToKey, monthKeyOf } from "../../src/kit/domain/dates";
import { categoriesForYear, orderLedgerCategories, resolveYearColumns } from "../../src/domain/year-columns";

describe("dateForMonthEntry", () => {
  it("uses today for the current month so a quick entry affects today's balance", () => {
    expect(dateForMonthEntry("2026-07", "2026-07-16")).toBe("2026-07-16");
  });

  it("uses a deterministic day when another month was explicitly selected", () => {
    expect(dateForMonthEntry("2026-06", "2026-07-16")).toBe("2026-06-15");
    expect(dateForMonthEntry("2026-08", "2026-07-16")).toBe("2026-08-15");
  });
});

describe("resolveYearColumns", () => {
  const cat = (id: string, isColumn = true) => ({ id, isColumn });

  it("falls back to all active columns when the year has no recording", () => {
    const cats = [cat("a"), cat("b"), cat("hidden", false)];
    expect(resolveYearColumns(cats, {}, 2026, 2026, new Set())).toEqual([cat("a"), cat("b")]);
  });

  it("shows exactly the recorded columns for a recorded year, ordered by sortOrder", () => {
    const cats = [cat("a"), cat("b"), cat("c")];
    // Membership is {a, c} (from column_years), but the DISPLAY order follows
    // the category order (sortOrder), so reordering columns reflects in the
    // table — NOT the stored column_years order (which would be ["c","a"]).
    const out = resolveYearColumns(cats, { "2025": ["c", "a"] }, 2025, 2026, new Set());
    expect(out.map((c) => c.id)).toEqual(["a", "c"]);
  });

  it("reordering categories (sortOrder) reorders a recorded year's columns", () => {
    // Same membership, categories now in a different order → columns follow it.
    const reordered = [cat("c"), cat("b"), cat("a")];
    const out = resolveYearColumns(reordered, { "2025": ["a", "c"] }, 2025, 2026, new Set());
    expect(out.map((c) => c.id)).toEqual(["c", "a"]);
  });

  it("surfaces an unrecorded column that gained data in the year", () => {
    const cats = [cat("a"), cat("b")];
    const out = resolveYearColumns(cats, { "2025": ["a"] }, 2025, 2026, new Set(["b"]));
    expect(out.map((c) => c.id)).toEqual(["a", "b"]);
  });

  it("live year shows unclaimed columns but keeps claimed ones confined", () => {
    const cats = [cat("a"), cat("b"), cat("manual")];
    // "b" is claimed by 2025 only → it must NOT bleed into 2026;
    // "manual" is unclaimed → it appears in the live year.
    const out = resolveYearColumns(cats, { "2025": ["b"], "2026": ["a"] }, 2026, 2026, new Set());
    expect(out.map((c) => c.id)).toEqual(["a", "manual"]);
  });

  it("ignores dangling ids and de-duplicates", () => {
    const cats = [cat("a")];
    const out = resolveYearColumns(cats, { "2025": ["ghost", "a", "a"] }, 2025, 2026, new Set());
    expect(out.map((c) => c.id)).toEqual(["a"]);
  });

  it("honors the visibility toggle even for recorded columns with data", () => {
    const cats = [cat("visible"), cat("hidden", false)];
    const out = resolveYearColumns(
      cats,
      { "2025": ["visible", "hidden"] },
      2025,
      2026,
      new Set(["hidden"]),
    );
    expect(out.map((category) => category.id)).toEqual(["visible"]);
  });

  it("never admits inactive recorded ids or duplicates active recorded members", () => {
    const categories = [cat("active"), cat("inactive", false), cat("new")];
    expect(resolveYearColumns(categories, { "2026": ["active", "inactive", "active"] }, 2026, 2027, new Set()))
      .toEqual([cat("active")]);
  });

  describe("synced membership records", () => {
    const categories = [
      { id: "a", isColumn: true },
      { id: "b", isColumn: true },
    ];

    it("keeps honouring a well-formed membership record", () => {
      expect(resolveYearColumns(categories, { "2026": ["a"] }, 2026, 2026, new Set()).map((c) => c.id)).toEqual([
        "a",
        "b",
      ]);
      expect(resolveYearColumns(categories, { "2026": ["a"] }, 2026, 2030, new Set()).map((c) => c.id)).toEqual(["a"]);
    });

    it("ignores a malformed entry instead of crashing the matrix render", () => {
      // `column_years` is a synced value parsed with an unchecked cast.
      for (const malformed of [5, "abc", null, { nested: true }]) {
        const record = { "2026": malformed } as unknown as Record<string, string[]>;
        expect(resolveYearColumns(categories, record, 2026, 2026, new Set()).map((category) => category.id))
          .toEqual(["a", "b"]);
      }
      const otherYearMalformed = { "2025": 5, "2026": ["a"] } as unknown as Record<string, string[]>;
      expect(resolveYearColumns(categories, otherYearMalformed, 2026, 2030, new Set()).map((category) => category.id))
        .toEqual(["a"]);
    });
  });
});

describe("orderLedgerCategories", () => {
  it("keeps the two settings lists grouped and preserves each list's drag order", () => {
    const categories = [
      { id: "salary", kind: "income" as const, sortOrder: 1 },
      { id: "rent", kind: "expense" as const, sortOrder: 4 },
      { id: "freelance", kind: "income" as const, sortOrder: 0 },
      { id: "market", kind: "expense" as const, sortOrder: 2 },
      { id: "bills", kind: "expense" as const, sortOrder: 3 },
    ];

    expect(orderLedgerCategories(categories).map((category) => category.id)).toEqual([
      "market",
      "bills",
      "rent",
      "freelance",
      "salary",
    ]);
    expect(categories.map((category) => category.id)).toEqual([
      "salary",
      "rent",
      "freelance",
      "market",
      "bills",
    ]);
  });
});

// The start-month pickers (onboarding, opening-balance) and the bulk-entry
// stepper all guard against choosing a FUTURE month with this helper. The
// current calendar month is the latest allowed value.
describe("isCurrentOrFutureMonth", () => {
  const today = "2026-07-12";
  const thisMonth = monthKeyOf(today); // "2026-07"

  it("is false for any past month (past entry is allowed)", () => {
    expect(isCurrentOrFutureMonth("2026-06", today)).toBe(false);
    expect(isCurrentOrFutureMonth("2025-12", today)).toBe(false);
    expect(isCurrentOrFutureMonth(addMonthsToKey(thisMonth, -1), today)).toBe(false);
  });

  it("is true for the current month (it is the upper bound, so +1 is blocked)", () => {
    expect(isCurrentOrFutureMonth(thisMonth, today)).toBe(true);
  });

  it("is true for any future month", () => {
    expect(isCurrentOrFutureMonth("2026-08", today)).toBe(true);
    expect(isCurrentOrFutureMonth("2027-01", today)).toBe(true);
    expect(isCurrentOrFutureMonth(addMonthsToKey(thisMonth, 1), today)).toBe(true);
  });

  it("handles year boundaries (December current month)", () => {
    const dec = "2026-12-31";
    expect(isCurrentOrFutureMonth("2026-11", dec)).toBe(false);
    expect(isCurrentOrFutureMonth("2026-12", dec)).toBe(true);
    expect(isCurrentOrFutureMonth("2027-01", dec)).toBe(true);
  });
});

describe("a year's own layout", () => {
  const col = (id: string, kind: "expense" | "income" = "expense") => ({ id, isColumn: true, kind, sortOrder: 0 });
  const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

  it("orders only that year, inside each kind, leaving what it never placed behind", () => {
    const cats = [col("a"), col("b"), col("c"), col("i", "income")];
    expect(ids(resolveYearColumns(cats, {}, 2025, 2026, new Set(), { order: ["c", "i", "a"] }))).toEqual(["c", "a", "b", "i"]);
    expect(ids(resolveYearColumns(cats, {}, 2026, 2026, new Set()))).toEqual(["a", "b", "c", "i"]);
  });

  it("hides a column in that year unless the year holds data under it", () => {
    const cats = [col("a"), col("b")];
    expect(ids(resolveYearColumns(cats, {}, 2025, 2026, new Set(), { hidden: ["a"] }))).toEqual(["b"]);
    expect(ids(resolveYearColumns(cats, {}, 2025, 2026, new Set(["a"]), { hidden: ["a"] }))).toEqual(["a", "b"]);
  });

  it("offers a form only the day's year, keeping what is no column and what the row already holds", () => {
    const cats = [col("old"), col("now"), { ...col("free"), isColumn: false }];
    const context = { columnYears: { "2025": ["old"], "2026": ["now"] }, layouts: {}, transactions: [], currentYear: 2026 };
    expect(ids(categoriesForYear(cats, context, 2026))).toEqual(["now", "free"]);
    expect(ids(categoriesForYear(cats, context, 2025))).toEqual(["old", "free"]);
    expect(ids(categoriesForYear(cats, context, 2026, "old"))).toEqual(["now", "free", "old"]);
    expect(ids(categoriesForYear(cats, context, 2026, "now"))).toEqual(["now", "free"]);
  });

  it("leaves an unclaimed column to the latest year any row reaches, and counts data only in its own year", () => {
    const cats = [col("old"), col("now"), col("loose")];
    const context = { columnYears: { "2025": ["old"], "2026": ["now"] }, layouts: {}, currentYear: 2026 };
    const row = (categoryId: string, effectiveDate: string) => ({ categoryId, effectiveDate, amountTryMinor: 5 });
    expect(ids(categoriesForYear(cats, { ...context, transactions: [row("now", "2025-03-01")] }, 2026))).toEqual(["loose", "now"]);
    expect(ids(categoriesForYear(cats, { ...context, transactions: [row("old", "2027-01-01"), row("now", "2025-03-01")] }, 2026))).toEqual(["now"]);
  });

  it("counts a year's data and a later year's existence from live rows only", () => {
    const cats = [col("old"), col("now")];
    const row = { categoryId: "old", effectiveDate: "2026-03-01", amountTryMinor: 5 };
    const context = { columnYears: { "2025": ["old"], "2026": ["now"] }, layouts: {}, currentYear: 2026 };
    expect(ids(categoriesForYear(cats, { ...context, transactions: [row] }, 2026))).toEqual(["now", "old"]);
    expect(ids(categoriesForYear(cats, { ...context, transactions: [{ ...row, deletedAt: "x" }] }, 2026))).toEqual(["now"]);
    expect(ids(categoriesForYear(cats, { ...context, transactions: [{ ...row, amountTryMinor: 0 }] }, 2026))).toEqual(["now"]);
  });
});
