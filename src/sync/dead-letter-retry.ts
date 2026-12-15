import { getSqliteAsync, withTransaction } from "../kit/db/client";
import { fromDbShape, writeRows } from "../data/write";
import { SYNCED_TABLES, type SyncedTableName } from "../parts/schema";
import { clampToInputLimit, isInputWithinLimit } from "../domain/input";
import { commentBeyondInstalments } from "../services/spreadsheet-import";
import { convertOutboundRow, outboundPolicy } from "./outbound-validation";

/** What a retry reports; `unrepairable` means the current local row would be quarantined again, so nothing is queued. */
export type DeadLetterRetry = "requeued" | "missing" | "unsupported" | "unrepairable";

/**
 * Requeue the current local version of a quarantined row (spec §10.3).
 *
 * The dead letter keeps the rejected snapshot for forensics; retrying that payload would fail again, so
 * this re-writes the current owned row. A missing row keeps its dead letter, the only local recovery clue.
 * `convertOutboundRow` is the gate the push runs, so a row that would fail it is not queued.
 */
export async function requeueSyncDeadLetter(
  userId: string,
  deadLetterId: number,
): Promise<DeadLetterRetry> {
  const sqlite = await getSqliteAsync();
  const dead = await sqlite.getFirstAsync<{ table_name: string; row_id: string }>(
    `SELECT table_name, row_id FROM sync_dead_letters WHERE id = ?`,
    [deadLetterId],
  );
  if (!dead) return "missing";
  if (!Object.prototype.hasOwnProperty.call(SYNCED_TABLES, dead.table_name)) return "unsupported";
  const table = dead.table_name as SyncedTableName;
  const current = await sqlite.getFirstAsync<Record<string, unknown>>(
    `SELECT * FROM ${table} WHERE id = ? AND user_id = ?`,
    [dead.row_id, userId],
  );
  if (!current) return "missing";
  // An imported note written past the limit is the one row a retry can mend:
  // the editor refuses to open-and-save it, so nothing else ever could. Which
  // cards the import took as information only is not stored, so a line goes
  // only when a live plan carries its name: one that became no plan is its only record.
  if (table === "cell_notes" && current.deleted_at == null && !isInputWithinLimit(current.body as string, "note")) {
    const titles = await sqlite.getAllAsync<{ title: string }>(
      "SELECT title FROM installment_plans WHERE user_id = ? AND deleted_at IS NULL",
      [userId],
    );
    const planned = new Set(titles.map((row) => row.title.toLocaleLowerCase("tr-TR")));
    const body = current.body as string;
    current.body = commentBeyondInstalments(body, [], (name) => planned.has(name.toLocaleLowerCase("tr-TR"))) ?? clampToInputLimit(body, "note");
  }
  // A copy: `convertOutboundRow` coerces the row it is handed.
  if (!convertOutboundRow(table, { ...current }, outboundPolicy(table)).ok) return "unrepairable";

  // The quarantine stays until the new outbox write succeeds.
  await writeRows(userId, [{ table, row: fromDbShape(table, current) }], false);
  await withTransaction(async () => {
    await sqlite.runAsync(`DELETE FROM sync_dead_letters WHERE id = ?`, [deadLetterId]);
  });
  return "requeued";
}

/**
 * Forget one quarantine, never the row it points at: a retry cannot clear a dead letter whose local row is gone.
 * Returns whether there was anything to forget.
 */
export async function discardSyncDeadLetter(deadLetterId: number): Promise<boolean> {
  const sqlite = await getSqliteAsync();
  const result = await sqlite.runAsync(`DELETE FROM sync_dead_letters WHERE id = ?`, [deadLetterId]);
  return result.changes > 0;
}
