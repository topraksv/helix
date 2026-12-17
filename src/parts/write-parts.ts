/**
 * This app's part of the kit's write layer (`src/kit/db/mutations.ts`). Every
 * row names whose it is in `user_id`, stamped by `src/data/write.ts`, and a
 * write refuses another account's row under the same id. Nothing here imports
 * the write layer, not even a type: the module graph allows no cycle.
 */

import type { SyncedTableName } from "./schema";

/**
 * A row as `writeRows` stores it: with the stored age, whatever the caller
 * built. Helix's repositories build rows afresh over existing ids, and no
 * write here means to make a row anew (FAMILY "A row made afresh over a live
 * one keeps the values its write leaves empty"); a new row keeps the age it
 * names, as a restored backup does.
 */
export const shapeWrite = (_table: SyncedTableName, row: Record<string, unknown>, existing: Record<string, unknown> | null): Record<string, unknown> =>
  ({ ...row, createdAt: existing?.created_at ?? row.createdAt });

/** A written row as it is stored, for an undo to check nothing changed since: as written. */
export const asStored = (_table: SyncedTableName, row: Record<string, unknown>) => row;

/** No column is the server's to stamp. */
export const SERVER_STAMPED = [] as const;

/** A row an undone write made, as its tombstone keeps it: whole. */
export const unmade = (_table: SyncedTableName, row: Record<string, unknown>) => row;

/** Every write set aside waits for the person (`pendingOutboxCount`). */
export const ASKS_THE_PERSON = "1";

/** No table is kept beside the synced ones. */
export const LOCAL_TABLES = [] as const;

/** The column naming whose row it is. */
export const OWNER_COLUMN: string | null = "user_id";
