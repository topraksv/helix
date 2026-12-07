import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { convertOutboundRow, prepareOutboundBatch } from "../../src/sync/outbound-validation";
import { SYNCED_TABLES, type SyncedTableName } from "../../src/parts/schema";

const common = {
  id: "0198b3f5-0e39-7b76-8f95-f7679d6b72b1",
  user_id: "0198b3f5-0e39-7b76-8f95-f7679d6b72b2",
  created_at: "2026-07-01T00:00:00.000Z",
  updated_at: "2026-07-01T00:00:00.000Z",
  deleted_at: null,
  tombstone_version: 0,
};
const base = {
  ...common,
  name: "Net değişim",
  definition: JSON.stringify({ op: "income_minus_expense" }),
  sort_order: 0,
};
const policy = {
  allowedColumns: new Set(Object.keys(base)),
  booleanColumns: new Set<string>(),
};
const transaction = {
  ...common,
  type: "expense",
  amount_minor: 10_000,
  currency: "TRY",
  fx_rate: null as string | null,
  amount_try_minor: 10_000,
  entry_date: "2026-07-03",
  purchase_date: null,
  effective_date: "2026-07-03",
  status: "realized",
  category_id: "0198b3f5-0e39-7b76-8f95-f7679d6b72b3",
  payment_source_id: null,
  person_id: "0198b3f5-0e39-7b76-8f95-f7679d6b72b4",
  installment_plan_id: null,
  installment_no: null,
  card_statement_id: null,
  subscription_id: null,
  is_aggregate: false,
  note: null,
};

const transactionPolicy = {
  allowedColumns: new Set(Object.keys(transaction)),
  booleanColumns: new Set(["is_aggregate"]),
};
const investmentRow = {
  ...common,
  product_id: "0198b3f5-0e39-7b76-8f95-f7679d6b72b5",
  kind: "buy",
  operation_date: "2026-07-03",
  quantity: "2",
  unit_price_minor: 10_000,
  total_minor: 20_000,
  cost_basis_minor: 0,
  realized_profit_loss_minor: 0,
  note: null,
  import_key: null,
};

describe("outbound row conversion", () => {
  it("parses and validates computed-column JSON", () => {
    expect(convertOutboundRow("computed_columns", base, policy)).toEqual({
      ok: true,
      row: { ...base, definition: { op: "income_minus_expense" } },
    });
  });

  it("quarantines corrupt inner JSON and unknown columns", () => {
    expect(convertOutboundRow("computed_columns", { ...base, definition: "{" }, policy)).toEqual({ ok: false, reason: "invalid_row" });
    expect(convertOutboundRow("computed_columns", { ...base, injected: true }, policy)).toEqual({ ok: false, reason: "invalid_row" });
  });

  it("keeps a legacy over-limit row pushable when it is a tombstone", () => {
    const legacy = { ...base, name: "x".repeat(121) };
    expect(convertOutboundRow("computed_columns", legacy, policy))
      .toEqual({ ok: false, reason: "invalid_row" });

    const tombstone = {
      ...legacy,
      deleted_at: "2026-07-04T00:00:00.000Z",
      tombstone_version: 1,
    };
    expect(convertOutboundRow("computed_columns", tombstone, policy)).toEqual({
      ok: true,
      row: { ...tombstone, definition: { op: "income_minus_expense" } },
    });
  });

  it("sends a rate as a positive number", () => {
    const rate = { ...common, currency: "USD", rate_date: "2026-07-03", rate_try: "32.5" };
    const ratePolicy = { allowedColumns: new Set(Object.keys(rate)), booleanColumns: new Set<string>() };
    for (const bad of ["NaN", "0", "-1", " ", "", 32.5]) {
      expect(convertOutboundRow("transactions", { ...transaction, fx_rate: bad }, transactionPolicy)).toEqual({ ok: false, reason: "invalid_row" });
      expect(convertOutboundRow("fx_rates", { ...rate, rate_try: bad }, ratePolicy)).toEqual({ ok: false, reason: "invalid_row" });
    }
    expect(convertOutboundRow("transactions", { ...transaction, fx_rate: "32.5" }, transactionPolicy)).toEqual({
      ok: true,
      row: { ...transaction, fx_rate: 32.5 },
    });
    expect(convertOutboundRow("fx_rates", rate, ratePolicy)).toEqual({ ok: true, row: { ...rate, rate_try: 32.5 } });
  });

  // Boolean columns are coerced, not re-rejected: `isValidImportRow` already refuses anything but 0, 1 or a boolean upstream.
  it("refuses a non-boolean in a boolean column upstream, before the coercion loop", () => {
    for (const bad of ["true", 2, -1, {}, []]) {
      expect(
        convertOutboundRow("transactions", { ...transaction, is_aggregate: bad }, transactionPolicy),
        `is_aggregate=${JSON.stringify(bad)}`,
      ).toEqual({ ok: false, reason: "invalid_row" });
    }
  });

  it("leaves out a boolean the row does not carry", () => {
    const category = { ...common, name: "Market", kind: "expense", icon: null, color: null, sort_order: 0, is_column: 1 };
    const categoryPolicy = { allowedColumns: new Set([...Object.keys(category), "is_transfer"]), booleanColumns: new Set(["is_column", "is_transfer"]) };
    expect(convertOutboundRow("categories", category, categoryPolicy)).toEqual({ ok: true, row: { ...category, is_column: true } });
  });

  it("coerces SQLite's 0 and 1 into the booleans PostgREST expects", () => {
    expect(convertOutboundRow("transactions", { ...transaction, is_aggregate: 1 }, transactionPolicy)).toEqual({
      ok: true,
      row: { ...transaction, is_aggregate: true },
    });
    expect(convertOutboundRow("transactions", { ...transaction, is_aggregate: 0 }, transactionPolicy)).toEqual({
      ok: true,
      row: { ...transaction, is_aggregate: false },
    });
  });

  it("pushes each colour scope, including the row mark whose month is null", () => {
    // Every scope nulls a different column, and the push gate runs the same `isValidImportRow` the restore does.
    const mark = { ...common, scope: "row", item_key: common.user_id, month: null as string | null, token: "red" };
    const markPolicy = { allowedColumns: new Set(Object.keys(mark)), booleanColumns: new Set<string>() };
    expect(convertOutboundRow("matrix_colors", mark, markPolicy)).toEqual({ ok: true, row: mark });
    const column = { ...mark, scope: "column", item_key: null as string | null, month: "2026-07" };
    expect(convertOutboundRow("matrix_colors", column, markPolicy)).toEqual({ ok: true, row: column });
    const cell = { ...mark, scope: "cell", month: "2026-07" };
    expect(convertOutboundRow("matrix_colors", cell, markPolicy)).toEqual({ ok: true, row: cell });
    // The shape the month check was written for is still refused.
    expect(convertOutboundRow("matrix_colors", { ...cell, month: "2026-13" }, markPolicy))
      .toEqual({ ok: false, reason: "invalid_row" });
  });

  it("quarantines unsupported currencies before PostgREST", () => {
    expect(convertOutboundRow("transactions", { ...transaction, currency: "NOT-A-CURRENCY" }, transactionPolicy))
      .toEqual({ ok: false, reason: "invalid_row" });
    expect(convertOutboundRow("transactions", { ...transaction, currency: "USD" }, transactionPolicy))
      .toEqual({ ok: true, row: { ...transaction, currency: "USD" } });
  });

  it("quarantines contradictory investment quotes before PostgREST", () => {
    const investmentPolicy = {
      allowedColumns: new Set(Object.keys(investmentRow)),
      booleanColumns: new Set<string>(),
    };
    expect(convertOutboundRow("investment_operations", investmentRow, investmentPolicy)).toEqual({
      ok: true,
      row: investmentRow,
    });
    expect(convertOutboundRow(
      "investment_operations",
      { ...investmentRow, total_minor: 90_000 },
      investmentPolicy,
    )).toEqual({ ok: false, reason: "invalid_row" });
  });

  it("quarantines impossible or future investment dates before PostgREST", () => {
    const profile = {
      ...common,
      started_on: "2026-07-01",
      opening_cash_minor: 1_000,
    };
    const profilePolicy = {
      allowedColumns: new Set(Object.keys(profile)),
      booleanColumns: new Set<string>(),
    };
    expect(convertOutboundRow("investment_profiles", { ...profile, started_on: "2026-02-31" }, profilePolicy))
      .toEqual({ ok: false, reason: "invalid_row" });
    expect(convertOutboundRow("investment_profiles", { ...profile, started_on: "2099-01-01" }, profilePolicy))
      .toEqual({ ok: false, reason: "invalid_row" });

    const operationPolicy = {
      allowedColumns: new Set(Object.keys(investmentRow)),
      booleanColumns: new Set<string>(),
    };
    expect(convertOutboundRow("investment_operations", { ...investmentRow, operation_date: "2026-02-31" }, operationPolicy))
      .toEqual({ ok: false, reason: "invalid_row" });
    expect(convertOutboundRow("investment_operations", { ...investmentRow, operation_date: "2099-01-01" }, operationPolicy))
      .toEqual({ ok: false, reason: "invalid_row" });
  });

  it("pushes an offline investment journal in deterministic replay order", () => {
    // Ids run against the replay order.
    const existingId = "0198b3f5-0e39-7b76-8f95-f7679d6b7203";
    const buyId = "0198b3f5-0e39-7b76-8f95-f7679d6b7202";
    const saleId = "0198b3f5-0e39-7b76-8f95-f7679d6b7201";
    const earlierId = "0198b3f5-0e39-7b76-8f95-f7679d6b7209";
    const row = (id: string, kind: string, date: string) => ({
      ...common,
      id,
      product_id: "0198b3f5-0e39-7b76-8f95-f7679d6b72b5",
      kind,
      operation_date: date,
      quantity: "1",
      unit_price_minor: 10_000,
      total_minor: 10_000,
      cost_basis_minor: kind === "sell" ? 10_000 : 0,
      realized_profit_loss_minor: 0,
      note: null,
      import_key: null,
    });
    const events = [
      row(saleId, "sell", "2026-07-03"),
      row(buyId, "buy", "2026-07-03"),
      row(existingId, "existing", "2026-07-03"),
      row(earlierId, "buy", "2026-07-01"),
    ].map((payload, index) => ({
      id: index + 1,
      row_id: payload.id,
      payload: JSON.stringify(payload),
    }));
    const batch = prepareOutboundBatch("investment_operations", events, base.user_id, {
      allowedColumns: new Set(Object.keys(row("x", "buy", "2026-07-01"))),
      booleanColumns: new Set<string>(),
    });

    expect(batch.rows.map((candidate) => candidate.id)).toEqual([earlierId, existingId, buyId, saleId]);
  });

  it("keeps a healthy row pushable when another row is quarantined", () => {
    const validId = "0198b3f5-0e39-7b76-8f95-f7679d6b72b3";
    const batch = prepareOutboundBatch(
      "computed_columns",
      [
        { id: 1, row_id: base.id, payload: JSON.stringify({ ...base, definition: "{" }) },
        { id: 2, row_id: validId, payload: JSON.stringify({ ...base, id: validId }) },
      ],
      base.user_id,
      policy,
    );

    expect(batch.rows).toHaveLength(1);
    expect(batch.pushedEvents.map((event) => event.row_id)).toEqual([validId]);
    expect(batch.rejected).toEqual([
      expect.objectContaining({ row_id: base.id, reason: "invalid_row" }),
    ]);
  });
});

/**
 * Push order is a real constraint, not a comment.
 *
 * `pushOutbox` uploads one table at a time in `SYNCED_TABLES` declaration
 * order, and Postgres enforces composite `(user_id, id)` foreign keys. A table
 * appended in the wrong position therefore does not fail a type check or a
 * local write — it fails in production, on the first push after a fresh
 * sign-in, with rows the client believes it has sent. The order is derived from
 * the migrations that actually define the constraints rather than restated by
 * hand, so adding a relation is enough to make this test speak.
 */
describe("push order satisfies the server's foreign keys", () => {
  const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "../../supabase/migrations");
  const CREATE_TABLE = /create table\s+(?:if not exists\s+)?(?:public\.)?"?(\w+)"?\s*\(([\s\S]*?)\n\s*\);/g;
  const ALTER_TABLE = /alter table\s+(?:only\s+)?(?:public\.)?"?(\w+)"?([\s\S]*?);/g;
  const REFERENCES = /references\s+(?:public\.)?"?(\w+)"?/g;

  function foreignKeys(): { child: string; parent: string }[] {
    const edges = new Map<string, { child: string; parent: string }>();
    for (const file of readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).sort()) {
      const sql = readFileSync(join(migrationsDir, file), "utf8").toLowerCase();
      for (const pattern of [CREATE_TABLE, ALTER_TABLE]) {
        pattern.lastIndex = 0;
        for (const statement of sql.matchAll(pattern)) {
          const child = statement[1]!;
          REFERENCES.lastIndex = 0;
          for (const reference of statement[2]!.matchAll(REFERENCES)) {
            edges.set(`${child}->${reference[1]}`, { child, parent: reference[1]! });
          }
        }
      }
    }
    return [...edges.values()];
  }

  it("declares every parent table before the tables that reference it", () => {
    const order = Object.keys(SYNCED_TABLES) as SyncedTableName[];
    const position = new Map(order.map((table, index) => [table as string, index]));
    const relations = foreignKeys().filter(
      (edge) => position.has(edge.child) && position.has(edge.parent),
    );
    // A parser that quietly stops matching would make this test vacuous.
    expect(relations.length).toBeGreaterThanOrEqual(15);
    for (const { child, parent } of relations) {
      expect(
        position.get(parent)!,
        `${parent} must be pushed before ${child}`,
      ).toBeLessThan(position.get(child)!);
    }
  });
});
