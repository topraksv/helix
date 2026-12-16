/**
 * Helix's retry of what sync set aside (spec §10.3): the kit's (`src/kit/sync/dead-letters.ts`), which queues the
 * current owned row only if the push would take it, with the one repair a retry can make.
 */

import { getSqliteAsync } from "../kit/db/client";
import { dismissDeadLetter, retryDeadLetter, type DeadLetterRetry } from "../kit/sync/dead-letters";
import type { SyncedTableName } from "../parts/schema";
import { clampToInputLimit, isInputWithinLimit } from "../domain/input";
import { commentBeyondInstalments } from "../services/spreadsheet-import";

/**
 * An imported note written past the limit is the one row a retry can mend: the editor refuses to open-and-save it,
 * so nothing else ever could. Which cards the import took as information only is not stored, so a line goes only
 * when a live plan carries its name: one that became no plan is its only record.
 */
async function repaired(userId: string, table: SyncedTableName, row: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (table !== "cell_notes" || row.deleted_at != null || isInputWithinLimit(row.body as string, "note")) return row;
  const sqlite = await getSqliteAsync();
  const titles = await sqlite.getAllAsync<{ title: string }>("SELECT title FROM installment_plans WHERE user_id = ? AND deleted_at IS NULL", [userId]);
  const planned = new Set(titles.map(({ title }) => title.toLocaleLowerCase("tr-TR")));
  const body = row.body as string;
  return { ...row, body: commentBeyondInstalments(body, [], (name) => planned.has(name.toLocaleLowerCase("tr-TR"))) ?? clampToInputLimit(body, "note") };
}

export const requeueSyncDeadLetter = (userId: string, deadLetterId: number): Promise<DeadLetterRetry> =>
  retryDeadLetter(deadLetterId, { owner: userId, repair: (table, row) => repaired(userId, table, row) });

/** Forget one quarantine, never the row it points at; says whether there was anything to forget. */
export const discardSyncDeadLetter = dismissDeadLetter;
