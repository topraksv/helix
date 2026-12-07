import { getTableColumns } from "drizzle-orm";
import { SYNCED_TABLES, type SyncedTableName } from "../parts/schema";
import { isValidImportRow } from "../services/backup-validation";
import {
  classifyOutboxBatch,
  type OutboxEvent,
  type ParsedOutboxEvent,
  type RejectedOutboxEvent,
} from "../kit/sync/merge-policy";

type OutboundConversion =
  | { ok: true; row: Record<string, unknown> }
  | { ok: false; reason: "invalid_row" };

interface OutboundPolicy {
  allowedColumns: ReadonlySet<string>;
  booleanColumns: ReadonlySet<string>;
  /**
   * The columns an update added before the pull after it finished, each with
   * the value the migration gave every row. A row holding that value may hold
   * it only because it was pulled before the column existed, so the column is
   * left out and the server keeps its own (`src/parts/schema.ts` `UNPULLED`).
   */
  unpulled?: ReadonlyMap<string, unknown>;
}

const POLICIES = new Map<SyncedTableName, OutboundPolicy>();

/** The columns and booleans of `table` in this build's schema; the push and a dead letter's retry judge by the same sets. */
export function outboundPolicy(table: SyncedTableName): OutboundPolicy {
  let policy = POLICIES.get(table);
  if (!policy) {
    const columns = Object.values(getTableColumns(SYNCED_TABLES[table]));
    policy = {
      allowedColumns: new Set(columns.map((column) => column.name)),
      booleanColumns: new Set(columns.filter((column) => column.columnType === "SQLiteBoolean").map((column) => column.name)),
    };
    POLICIES.set(table, policy);
  }
  return policy;
}

function leaveOutUnpulled(row: Record<string, unknown>, unpulled: ReadonlyMap<string, unknown> = new Map()): void {
  for (const [column, empty] of unpulled) {
    if (column in row && (row[column] ?? null) === empty) delete row[column];
  }
}

/**
 * Validate and coerce one SQLite outbox snapshot before it can enter a
 * PostgREST batch. A single corrupt inner JSON/numeric field must be
 * quarantinable without making every later event retry forever.
 */
export function convertOutboundRow(
  table: SyncedTableName,
  row: Record<string, unknown>,
  policy: OutboundPolicy,
): OutboundConversion {
  if (Object.keys(row).some((column) => !policy.allowedColumns.has(column))) {
    return { ok: false, reason: "invalid_row" };
  }

  const out: Record<string, unknown> = { ...row };
  if (!isValidImportRow(table, out, { enforceInputLimits: true })) {
    return { ok: false, reason: "invalid_row" };
  }
  // What follows only converts to what PostgREST wants: `isValidImportRow` above
  // already refuses a boolean that is not 0, 1 or a boolean, a definition that
  // does not parse, and a rate that is not a positive decimal string. An absent
  // boolean stays absent, so the server keeps its own value.
  for (const column of policy.booleanColumns) {
    if (column in out && out[column] !== null) out[column] = Boolean(out[column]);
  }
  leaveOutUnpulled(out, policy.unpulled);
  if (table === "computed_columns") out.definition = JSON.parse(String(out.definition));
  if (table === "transactions" && out.fx_rate != null) out.fx_rate = Number(out.fx_rate);
  if (table === "fx_rates") out.rate_try = Number(out.rate_try);
  return { ok: true, row: out };
}

export function prepareOutboundBatch(
  table: SyncedTableName,
  events: OutboxEvent[],
  userId: string,
  policy: OutboundPolicy,
): {
  rows: Record<string, unknown>[];
  pushedEvents: ParsedOutboxEvent[];
  rejected: RejectedOutboxEvent[];
} {
  const classified = classifyOutboxBatch(events, userId);
  const rejected = [...classified.rejected];
  const pushedEvents: ParsedOutboxEvent[] = [];
  const rows: Record<string, unknown>[] = [];
  for (const event of classified.latestByRow.values()) {
    const converted = convertOutboundRow(table, event.row, policy);
    if (!converted.ok) {
      rejected.push({ ...event, reason: converted.reason });
      continue;
    }
    pushedEvents.push(event);
    rows.push(converted.row);
  }
  if (table === "investment_operations") {
    const priority = (kind: unknown) =>
      kind === "existing" ? 0 : kind === "sell" ? 2 : 1;
    rows.sort((a, b) =>
      String(a.operation_date).localeCompare(String(b.operation_date))
      || priority(a.kind) - priority(b.kind)
      || String(a.id).localeCompare(String(b.id)),
    );
  }
  return { rows, pushedEvents, rejected };
}
