/**
 * What the sync engine's core asks of Helix (`src/kit/sync/engine.ts`). Spec §10.1. Helix shares no container, and a pulled
 * page tells nothing beyond its own rows. Its rules are the stricter checks and conversions its engine kept before
 * the kit's: every value is checked as an import is (`isValidImportRow`) both ways, three columns are stored as text
 * that the server holds as `numeric` or `jsonb`, an investment's operations go in the order the cash guard reads
 * them, and a cash row waits while a refused one waits aside.
 */

import type { getSqliteAsync } from "../kit/db/client";
import type { SyncRules } from "../kit/sync/merge-policy";
import { serverTodayISO } from "../domain/calendar";
import { isValidImportRow } from "../services/backup-validation";
import type { SyncedTableName } from "./schema";

/** A table and column no row holds: Helix shares nothing, so no membership opens a container. */
export const CONTAINER: { readonly table: string; readonly column: string } = { table: "containers", column: "container_id" };

export async function pulledRows(_sqlite: Awaited<ReturnType<typeof getSqliteAsync>>, _table: SyncedTableName, _taken: readonly Record<string, unknown>[]): Promise<void> {}

/**
 * Rows a server cash guard takes in another shape instead of refusing (migrations 16, 17, 22, 24, 26, 47): an
 * investment operation or profile and a realized transfer are stored deleted, a category's transfer mark is put
 * back. Sent after a refused row of the same kind, which the server's cash lacks, one could be, and the device
 * would take that answer as the user's. The refused row's own newer events still go: they are how it is fixed.
 */
function movesCash(table: string, row: Record<string, unknown>): boolean {
  if (table === "investment_operations" || table === "investment_profiles") return true;
  if (table === "transactions") return row.type === "transfer" && row.status === "realized";
  return row.is_transfer === true;
}

/** `movesCash` asked of what waits aside, whose payload is the outbox event's. */
const CASH_ASIDE_SQL = `SELECT row_id FROM sync_dead_letters WHERE reason = 'refused' AND json_valid(payload)
  AND (table_name IN ('investment_operations', 'investment_profiles')
    OR (table_name = 'transactions' AND json_extract(payload, '$.type') = 'transfer' AND json_extract(payload, '$.status') = 'realized')
    OR (table_name = 'categories' AND json_extract(payload, '$.is_transfer') = 1))`;

/** Held positions first, then buys before sales on a day, so the cash guard never sees a sale before its buy. */
const operationRank = (kind: unknown) => (kind === "existing" ? 0 : kind === "sell" ? 2 : 1);

export const RULES: SyncRules = {
  accepts: (table, row, way) =>
    isValidImportRow(table as SyncedTableName, row, way === "push" ? { enforceInputLimits: true, today: serverTodayISO() } : { today: serverTodayISO() }),
  codecs: { transactions: { fx_rate: "decimal" }, fx_rates: { rate_try: "decimal" }, computed_columns: { definition: "json" } },
  order: (table, a, b) =>
    table !== "investment_operations"
      ? 0
      : String(a.operation_date).localeCompare(String(b.operation_date)) || operationRank(a.kind) - operationRank(b.kind) || String(a.id).localeCompare(String(b.id)),
  behind: { sql: CASH_ASIDE_SQL, holds: movesCash },
  // Helix's tombstone trigger makes nothing afresh (FAMILY.md): a rate fetched over a reset made elsewhere stays reset.
  madeAfresh: false,
};
