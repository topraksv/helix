/** What the family's shared code reads that is this app's own: a value changes here, never in a kit file. */

/** The app's name as the shared code spells it in this device's keys, files and channels: changing it loses them. */
export const APP = "helix";

/** The name a person reads. */
export const NAME = "Helix";
/** The one account of a build with no Supabase. It predates the UUIDv7/v8 row-id rule; changing it would make the
 * device's rows look like another account's and trigger a protective wipe. */
export const LOCAL_USER_ID = "00000000-0000-0000-0000-000000000001";

/** The key of the app lock's on/off choice, as stored on phones today: changing it turns every lock off. */
export const LOCK_KEY = "helix.biometric";

/** The key of the reminders' on/off choice, as stored on phones today: changing it turns every phone's reminders off. */
export const REMINDERS_KEY = "helix.notifications";
