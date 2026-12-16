/**
 * Helix's session keys move to the kit's names (stage 2, step 20). The build before this one ran Helix's own session
 * and copied the kit's names back, so a rollback goes one build back and finds what it reads (`docs/DELIVERY.md`).
 * An owner left under Helix's name would win that rollback over the account this build opened, so it must go.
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
 * Move Helix's keys to the kit's names before the session reads them; Helix's owner wins, as a move cut off halfway
 * left it. The owner fails closed: a copy that does not read back, or an old owner that will not go, throws, and the
 * launch stops on the database screen instead.
 */
export async function moveSessionKeys(): Promise<void> {
  const owner = await kv.get(OWNER_KEY);
  if (owner == null) return;
  // Untranslated, the kit would read the marker as an account with unsent rows and refuse every sign-in.
  const value = owner === WIPE_PENDING.helix ? WIPE_PENDING.kit : owner;
  await kv.set(KIT_OWNER_KEY, value);
  if ((await kv.get(KIT_OWNER_KEY)) !== value) throw new Error("session keys: the device's owner did not read back");
  await kv.get(LAST_USER_KEY).then(async (user) => {
    if (user != null) await kv.set(KIT_LAST_USER_KEY, user);
  }).catch(() => {});
  await kv.get(LAST_EMAIL_KEY).then(async (email) => {
    if (email != null) await kv.set(KIT_LAST_EMAIL_KEY, email);
  }).catch(() => {});
  await kv.remove(LAST_USER_KEY).catch(() => {});
  await kv.remove(LAST_EMAIL_KEY).catch(() => {});
  await kv.remove(OWNER_KEY);
  if ((await kv.get(OWNER_KEY)) != null) throw new Error("session keys: Helix's owner did not go");
}
