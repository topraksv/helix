/**
 * The server half of sync as Helix's engine meets it: `cloud-core.ts` keeps the clock, the delete generation and
 * the statement that fails whole; this adds what Helix's migrations decide. Every table is keyed by `id` alone and
 * every row is its owner's (`user_id`). PostgREST's conversions are kept: `numeric` columns come back as numbers,
 * a boolean column takes a 0/1 and `computed_columns.definition` is jsonb, so migration 26 refuses a string.
 *
 * The cash guard is migration 17's: a buy that would take free cash below zero is stored deleted on insert and
 * answered with the server's row on update. It leaves out the transfer term (migration 24) and the holdings check,
 * which no case here reaches. The server has neither `own_photo_objects` nor `unnamed_photos`.
 */

import { CloudCore, timestamptz, type Reply, type Row } from "./cloud-core";

const TABLES = [
  "persons", "categories", "category_budgets", "investment_profiles", "investment_products", "payment_sources",
  "computed_columns", "installment_plans", "credit_card_statements", "card_statement_payments", "subscriptions",
  "transactions", "attachments", "matrix_colors", "investment_operations", "price_history", "recurring_incomes",
  "expected_payments", "balance_adjustments", "cell_notes", "settings", "fx_rates",
];
const BOOLEANS = ["amount_is_estimated", "auto_confirmed", "auto_pay", "is_active", "is_aggregate", "is_column", "is_self", "is_transfer"];

/** What a deleted operation, a held position and a sale do to free cash: `investment_operation_cash_effect`. */
const effect = (operation: Row) =>
  operation.deleted_at != null || operation.kind === "existing" ? 0 : operation.kind === "sell" ? Number(operation.total_minor) : -Number(operation.total_minor);

export class FakeCloud extends CloudCore {
  constructor() {
    super({ tables: TABLES, timestamps: ["created_at", "deleted_at", "paid_at", "canceled_at"] });
  }

  protected override keyColumns(): string[] {
    return ["id"];
  }

  protected override stamp(_table: string, row: Row): void {
    for (const column of ["fx_rate", "rate_try"]) if (row[column] != null) row[column] = Number(row[column]);
    for (const column of BOOLEANS) if (row[column] === 0 || row[column] === 1) row[column] = row[column] === 1;
  }

  protected override violates(table: string, next: Row): boolean {
    return table === "computed_columns" && typeof next.definition === "string";
  }

  protected override refused(_table: string, _row: Row, next: Row, old: Row | undefined, uid: string): boolean {
    return (old != null && old.user_id !== uid) || next.user_id !== uid;
  }

  protected override guard(table: string, next: Row, old: Row | undefined, _uid: string, at: number, staged: Map<string, Row>): Row | void {
    if (table !== "investment_operations") return;
    const profile = this.rows("investment_profiles").find((p) => p.user_id === next.user_id && p.deleted_at == null);
    if (!profile) return;
    const cash = Number(profile.opening_cash_minor) + [...staged.values()].filter((o) => o.user_id === next.user_id).reduce((sum, o) => sum + effect(o), 0);
    if (cash - (old ? effect(old) : 0) + effect(next) >= 0) return;
    return old ? { ...old } : { ...next, deleted_at: timestamptz(at), tombstone_version: Math.max(Number(next.tombstone_version), 1) };
  }

  protected override rpc(name: string): Reply | null {
    return name === "own_photo_objects" || name === "unnamed_photos" ? { data: null, error: { message: "no such function", code: "PGRST202" } } : null;
  }
}
