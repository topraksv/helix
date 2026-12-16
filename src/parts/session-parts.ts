/**
 * What the shared session (`src/kit/auth/session.ts`) does with Helix's own parts: the documents the device and the
 * bucket hold beside the rows, the account-scoped device state a wipe empties, and what another account must not
 * be shown once this one closes here.
 */
import type { SessionParts } from "../kit/auth/session";
import { getSqliteAsync } from "../kit/db/client";
import { kv } from "../kit/services/kv";
import { setAccountFrozen } from "../data/repo/settings";
import { resetDiagnosticUploads } from "../services/diagnostics";
import { clearRateCache } from "../services/fx-fetch";
import { disconnectMarkets } from "../services/markets";
import { clearAccountNotifications } from "../services/notifications";
import { eraseDeviceAttachments, purgeRemoteAttachments, reconcileAttachments, unsentAttachments } from "../sync/engine";

/** Entry-form defaults (`helix.last.<type>`) hold ids that exist only in one account's workspace; `tests/domain/privacy.test.ts` checks the list against the writer. */
const ENTRY_DEFAULT_KEYS = ["helix.last.income", "helix.last.expense", "helix.last.transfer"];
/** Matrix pins are column keys built from category ids, so they too belong to one workspace; `helix.matrix.pinned` is the pre-split key a device may still hold. */
const MATRIX_PIN_KEYS = ["helix.matrix.pinned", "helix.matrix.pinned.rows", "helix.matrix.pinned.columns"];

/** Documents the bucket was not seen to hold. No owner known counts every owner's: a count that misses one is a wipe that loses it. */
async function unsentDocuments(owner: string): Promise<number> {
  const owners = owner
    ? [owner]
    : (await (await getSqliteAsync()).getAllAsync<{ user_id: string }>("SELECT DISTINCT user_id FROM attachments")).map((row) => row.user_id);
  let count = 0;
  for (const each of owners) count += (await unsentAttachments(each)).count;
  return count;
}

/**
 * Storage has no foreign key to the account, so nothing cascades the documents away, and nothing on the server
 * repeats this removal. A second attempt absorbs a dropped request; past that the account stays and the person
 * retries (owner decision: no deleting with documents left behind).
 */
async function purgeDocuments(owner: string): Promise<void> {
  const purge = () => purgeRemoteAttachments(owner).catch(() => {});
  if (!((await purge()) || (await purge()))) throw new Error("Documents remain in Storage");
}

/** State that names rows of the workspace a wipe empties: kept, it would point the next workspace at ids it lacks. */
async function eraseWorkspaceState(): Promise<void> {
  // The diagnostics watermark is per account: kept, the next owner would skip every incident recorded before they signed in.
  await resetDiagnosticUploads();
  await Promise.all([...ENTRY_DEFAULT_KEYS, ...MATRIX_PIN_KEYS].map((key) => kv.remove(key).catch(() => {})));
}

export const SESSION_PARTS: SessionParts = {
  unsent: [unsentDocuments],
  purge: [(_supabase, owner) => purgeDocuments(owner)],
  forget: [],
  close: [async () => disconnectMarkets(), async () => clearRateCache(), () => clearAccountNotifications(true)],
  erase: [async () => void (await eraseDeviceAttachments()), eraseWorkspaceState],
  flush: [(owner) => reconcileAttachments(owner)],
  frozen: setAccountFrozen,
  deviceLogin: null,
};
