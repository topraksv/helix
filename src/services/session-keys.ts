/**
 * Helix's session keys and the kit's names for the same values (stage 2, step 20). This build still runs Helix's own
 * session; a later one runs the kit's, which reads the kit's names. A device rolled back from that build finds only
 * the kit's names, and an absent owner reads as the rows from before accounts, which the next sign-in would adopt.
 */

import { kv } from "../kit/services/kv";

const OWNER = { helix: "helix.local_owner", kit: "helix.auth.owner" };
/** The owner key's value for a deleted account whose wipe failed, which each session spells its own way. */
const WIPE_PENDING = { helix: "__helix_wipe_pending__", kit: "__wipe_pending__" };
/** Conveniences for an offline start: a launch without them asks for a sign-in, so a failed copy loses nothing. */
const CONVENIENCES = [
  { helix: "helix.last_user_id", kit: "helix.auth.last_user" },
  { helix: "helix.last_email", kit: "helix.auth.last_email" },
];

/**
 * Move the kit's keys back under Helix's names where Helix's owner is absent, before the session reads them. The
 * owner fails closed: a copy that does not read back throws, and the launch stops on the database screen instead.
 */
export async function restoreSessionKeys(): Promise<void> {
  if ((await kv.get(OWNER.helix)) != null) return;
  const owner = await kv.get(OWNER.kit);
  if (owner == null) return;
  const value = owner === WIPE_PENDING.kit ? WIPE_PENDING.helix : owner;
  await kv.set(OWNER.helix, value);
  if ((await kv.get(OWNER.helix)) !== value) throw new Error("session keys: the device's owner did not read back");
  for (const key of CONVENIENCES) {
    const kept = await kv.get(key.kit).catch(() => null);
    if (kept != null) await kv.set(key.helix, kept).catch(() => {});
    await kv.remove(key.kit).catch(() => {});
  }
  // Helix's sign-out removes only its own names: a kit owner left here would bring a signed-out account back.
  await kv.remove(OWNER.kit);
  if ((await kv.get(OWNER.kit)) != null) throw new Error("session keys: the kit's owner did not go");
}
