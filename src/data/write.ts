/**
 * Helix's writes: what its repositories call, over the family's write layer
 * (`src/kit/db/mutations.ts`). Each row is stamped with whose it is, and a
 * person's own entry moves `last_entry_at` on in the same transaction.
 */

import type { SQLiteDatabase } from "expo-sqlite";
import { getSqliteAsync } from "../kit/db/client";
import { fromDbShape, nowIso, writeRowBatches, type RowWrite } from "../kit/db/mutations";
import type { SyncedTableName } from "../parts/schema";
import type { AnySettingKey } from "../domain/settings";
import { deterministicId, naturalKeys } from "../db/ids";

export { fromDbShape, nowIso, type RowWrite };

type WriteRowsValidator = (sqlite: SQLiteDatabase) => Promise<void>;

/**
 * Atomic multi-row write + outbox + last_entry_at bump.
 * `isUserEntry=false` for machine writes (fx cache, sync merges are separate).
 */
export async function writeRows(userId: string, writes: RowWrite[], isUserEntry = true): Promise<void> {
  await writeRowBatchesAtomically(userId, [writes], isUserEntry);
}

/**
 * An edit may race a remote delete while its form is open. Keep that stale
 * snapshot from reviving a tombstone; explicit restore flows use `restoreRow`
 * and remain the only way to bring a deleted record back.
 */
export async function assertLiveRow(
  sqlite: SQLiteDatabase,
  table: SyncedTableName,
  userId: string,
  id: string,
): Promise<void> {
  const row = await sqlite.getFirstAsync<{ id: string }>(
    `SELECT id FROM ${table} WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
    [id, userId],
  );
  if (!row) throw new Error(`Cannot edit missing ${table} row`);
}

/**
 * Explicit undo is allowed to clear only a tombstone owned by this session.
 * A snapshot can outlive its screen or arrive from a stale callback; letting
 * `writeRows` stamp it with the caller's user id would otherwise insert a
 * missing row (or overwrite a later row with the same id) as a new restore.
 */
export async function assertRestorableRows(
  sqlite: SQLiteDatabase,
  userId: string,
  writes: readonly RowWrite[],
): Promise<void> {
  for (const write of writes) {
    const id = write.row.id;
    if (typeof id !== "string" || id === "" || write.row.userId !== userId) {
      throw new Error(`Cannot restore ${write.table} row from another account`);
    }
    const existing = await sqlite.getFirstAsync<{ user_id: string; deleted_at: string | null }>(
      `SELECT user_id, deleted_at FROM ${write.table} WHERE id = ?`,
      [id],
    );
    if (!existing || existing.user_id !== userId || existing.deleted_at == null) {
      throw new Error(`Cannot restore ${write.table} row without its tombstone`);
    }
  }
}

/** Run a domain invariant check inside the same serialized transaction that
 * persists the proposed rows. No competing local write can land between the
 * check and the outbox-backed commit. */
export async function writeRowsValidated(
  userId: string,
  writes: RowWrite[],
  validate: WriteRowsValidator,
  isUserEntry = true,
): Promise<void> {
  await writeRowBatchesAtomically(userId, [writes], isUserEntry, validate);
}

/** Restore one semantic undo unit only after every target passes the restore boundary. */
export async function restoreRows(
  userId: string,
  writes: RowWrite[],
  validate?: WriteRowsValidator,
): Promise<void> {
  await writeRowsValidated(userId, writes, async (sqlite) => {
    await assertRestorableRows(sqlite, userId, writes);
    await validate?.(sqlite);
  });
}

/**
 * Consume bounded batches inside one transaction. Large restores therefore do
 * not allocate a second full copy, while preserving the all-or-nothing row +
 * outbox contract. `validate` checks before the first row, `validateAfter` on
 * what was written.
 */
export async function writeRowBatchesAtomically(
  userId: string,
  batches: Iterable<readonly RowWrite[]>,
  isUserEntry = true,
  validate?: WriteRowsValidator,
  validateAfter?: WriteRowsValidator,
): Promise<void> {
  const lastEntryId = isUserEntry ? await deterministicId(naturalKeys.setting(userId, "last_entry_at")) : null;
  const sqlite = await getSqliteAsync();
  await writeRowBatches((async function* () {
    if (validate) await validate(sqlite);
    for (const batch of batches) yield batch.map(({ table, row }) => ({ table, row: { ...row, userId } }));
    if (lastEntryId) {
      yield [{ table: "settings", row: { id: lastEntryId, userId, deletedAt: null, key: "last_entry_at", value: JSON.stringify(nowIso()) } }];
    }
  })(), { after: validateAfter && (() => validateAfter(sqlite)) });
}

/** Tombstone delete. Returns the previous row snapshot for undo. */
export async function softDelete(
  userId: string,
  table: SyncedTableName,
  id: string,
): Promise<Record<string, unknown> | null> {
  const sqlite = await getSqliteAsync();
  const previous = await sqlite.getFirstAsync<Record<string, unknown>>(
    `SELECT * FROM ${table} WHERE id = ? AND user_id = ?`,
    [id, userId],
  );
  if (!previous) return null;
  const row = { ...fromDbShape(table, previous), deletedAt: nowIso() };
  await writeRows(userId, [{ table, row }]);
  return previous;
}

/** Restore a snapshot captured before delete/edit (undo). */
export async function restoreRow(
  userId: string,
  table: SyncedTableName,
  snapshot: Record<string, unknown>,
): Promise<void> {
  await restoreRows(userId, [{ table, row: { ...fromDbShape(table, snapshot), deletedAt: null } }]);
}

/** Read a setting value (JSON-decoded) or null. */
export async function readSetting<T>(userId: string, key: AnySettingKey): Promise<T | null> {
  const sqlite = await getSqliteAsync();
  const row = await sqlite.getFirstAsync<{ value: string }>(
    `SELECT value FROM settings WHERE user_id = ? AND key = ? AND deleted_at IS NULL`,
    [userId, key],
  );
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

/**
 * One settings row, ready for `writeRows`. Exposed so callers that write
 * SEVERAL settings which are a single semantic unit can put them in one
 * transaction instead of chaining `writeSetting` calls — a failure between two
 * such calls leaves the pair half-applied.
 */
export async function settingRow(userId: string, key: string, value: unknown): Promise<RowWrite> {
  const id = await deterministicId(naturalKeys.setting(userId, key));
  return { table: "settings", row: { id, key, value: JSON.stringify(value), deletedAt: null } };
}

export async function writeSetting(userId: string, key: AnySettingKey, value: unknown, isUserEntry = false): Promise<void> {
  await writeRows(userId, [await settingRow(userId, key, value)], isUserEntry);
}
