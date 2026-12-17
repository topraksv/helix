/**
 * Bounded computed-column engine (spec §1.6 explicitly forbids a free-form
 * formula engine). Definitions are validated JSON restricted to a whitelisted
 * op set; evaluation only reads pre-aggregated month data.
 *
 * The validator is hand-written because a Zod schema here put 11% of the web
 * entry chunk behind four object shapes; every other boundary guard in the
 * tree is hand-written for the same reason.
 *
 * The order matters: a discriminated union on `op`, then strict keys, then each
 * field, then the cross-field uniqueness rule. Anything looser is a formula
 * engine with extra steps, which §1.6 forbids by name.
 */

import { monthColumnBasis, type MonthLedger } from "./balance";
import type { Minor } from "./money";

export const MAX_COMPUTED_CATEGORY_IDS = 500;

export type ComputedColumnDefinition =
  | { op: "sum"; categoryIds: string[] }
  | { op: "difference"; plusCategoryIds: string[]; minusCategoryIds: string[] }
  | { op: "income_minus_expense" }
  | { op: "cc_split"; part: "single" | "installment" };

const fail = (message: string): never => {
  throw new Error(message);
};

/** A plain object. An array is `typeof "object"` and is not one. */
function asRecord(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    fail("Expected an object");
  }
  return raw as Record<string, unknown>;
}

/** Refuse any key the branch did not declare, so an unknown op's payload cannot ride along inside a known one. */
function rejectUnknownKeys(value: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(`Unrecognized key: ${key}`);
  }
}

/** A non-empty list of non-empty strings, bounded at both ends. */
function categoryIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) fail("Expected an array");
  const list = raw as unknown[];
  if (list.length < 1) fail("At least one category is required");
  if (list.length > MAX_COMPUTED_CATEGORY_IDS) {
    fail(`At most ${MAX_COMPUTED_CATEGORY_IDS} categories are allowed`);
  }
  return list.map((entry) => {
    if (typeof entry !== "string") fail("Expected a string");
    if ((entry as string).length < 1) fail("Expected a non-empty string");
    return entry as string;
  });
}

/** Checked after the shape: a duplicate only means something once both sides are lists of ids. */
function requireUniqueIds(ids: readonly string[]): void {
  if (new Set(ids).size !== ids.length) {
    fail("Computed categories must be unique");
  }
}

export function parseDefinition(raw: unknown): ComputedColumnDefinition {
  const value = asRecord(raw);
  switch (value.op) {
    case "sum": {
      rejectUnknownKeys(value, ["op", "categoryIds"]);
      const categoryIds = categoryIdList(value.categoryIds);
      requireUniqueIds(categoryIds);
      return { op: "sum", categoryIds };
    }
    case "difference": {
      rejectUnknownKeys(value, ["op", "plusCategoryIds", "minusCategoryIds"]);
      const plusCategoryIds = categoryIdList(value.plusCategoryIds);
      const minusCategoryIds = categoryIdList(value.minusCategoryIds);
      requireUniqueIds([...plusCategoryIds, ...minusCategoryIds]);
      return { op: "difference", plusCategoryIds, minusCategoryIds };
    }
    case "income_minus_expense": {
      rejectUnknownKeys(value, ["op"]);
      return { op: "income_minus_expense" };
    }
    case "cc_split": {
      rejectUnknownKeys(value, ["op", "part"]);
      if (value.part !== "single" && value.part !== "installment") {
        fail("Expected 'single' or 'installment'");
      }
      return { op: "cc_split", part: value.part as "single" | "installment" };
    }
    default:
      return fail("Unknown computed column op");
  }
}

/** Pre-aggregated month slice the evaluator is allowed to see. */
export interface MonthAggregates {
  byCategory: Map<string, Minor>;
  incomeMinor: Minor;
  expenseMinor: Minor;
  ccSingleMinor: Minor;
  ccInstallmentMinor: Minor;
}

export function evaluateComputedColumn(def: ComputedColumnDefinition, data: MonthAggregates): Minor {
  switch (def.op) {
    case "sum":
      return def.categoryIds.reduce((sum, id) => sum + (data.byCategory.get(id) ?? 0), 0);
    case "difference": {
      const plus = def.plusCategoryIds.reduce((sum, id) => sum + (data.byCategory.get(id) ?? 0), 0);
      const minus = def.minusCategoryIds.reduce((sum, id) => sum + (data.byCategory.get(id) ?? 0), 0);
      return plus - minus;
    }
    case "income_minus_expense":
      return data.incomeMinor - data.expenseMinor;
    case "cc_split":
      return def.part === "single" ? data.ccSingleMinor : data.ccInstallmentMinor;
  }
}

/** A month's computed value: its ledger figures plus the credit-card split, if any. */
export function evaluateMonthColumn(
  def: ComputedColumnDefinition,
  month: MonthLedger,
  card: { singleMinor: Minor; installmentMinor: Minor } | undefined,
): Minor {
  return evaluateComputedColumn(def, {
    ...monthColumnBasis(month),
    ccSingleMinor: card?.singleMinor ?? 0,
    ccInstallmentMinor: card?.installmentMinor ?? 0,
  });
}
