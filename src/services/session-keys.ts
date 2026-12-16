/**
 * Helix's session keys and the kit's names for the same values (stage 2, step 20). This build still runs Helix's own
 * session; a later one runs the kit's, which reads the kit's names. A device rolled back from that build finds only
 * the kit's names, and an absent owner reads as the rows from before accounts, which the next sign-in would adopt.
 */

import { kv } from "../kit/services/kv";

// Named constants, not a map: the privacy wiring test reads every `kv.set` key as a reviewed literal or `*_KEY`.
const OWNER_KEY = "helix.local_owner";
const KIT_OWNER_KEY = "helix.auth.owner";
/** The owner key's value for a deleted account whose wipe failed, which each session spells its own way. */
const WIPE_PENDING = { helix: "__helix_wipe_pending__", kit: "__wipe_pending__" };
/** Conveniences for an offline start: a launch without them asks for a sign-in, so a failed copy loses nothing. */
const LAST_USER_KEY = "helix.last_user_id";
const LAST_EMAIL_KEY = "helix.last_email";
const KIT_LAST_USER_KEY = "helix.auth.last_user";
const KIT_LAST_EMAIL_KEY = "helix.auth.last_email";

/**
 * Move the kit's keys back under Helix's names where Helix's owner is absent, before the session reads them. The
 * owner fails closed: a copy that does not read back throws, and the launch stops on the database screen instead.
 */
export async function restoreSessionKeys(): Promise<void> {
  if ((await kv.get(OWNER_KEY)) != null) return;
  const owner = await kv.get(KIT_OWNER_KEY);
  if (owner == null) return;
  const value = owner === WIPE_PENDING.kit ? WIPE_PENDING.helix : owner;
  await kv.set(OWNER_KEY, value);
  if ((await kv.get(OWNER_KEY)) !== value) throw new Error("session keys: the device's owner did not read back");
  const lastUser = await kv.get(KIT_LAST_USER_KEY).catch(() => null);
  if (lastUser != null) await kv.set(LAST_USER_KEY, lastUser).catch(() => {});
  const lastEmail = await kv.get(KIT_LAST_EMAIL_KEY).catch(() => null);
  if (lastEmail != null) await kv.set(LAST_EMAIL_KEY, lastEmail).catch(() => {});
  await kv.remove(KIT_LAST_USER_KEY).catch(() => {});
  await kv.remove(KIT_LAST_EMAIL_KEY).catch(() => {});
  // Helix's sign-out removes only its own names: a kit owner left here would bring a signed-out account back.
  await kv.remove(KIT_OWNER_KEY);
  if ((await kv.get(KIT_OWNER_KEY)) != null) throw new Error("session keys: the kit's owner did not go");
}
