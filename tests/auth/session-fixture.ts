import { setAccountFrozen } from "../../src/data/repo/settings";
import type { RowWrite } from "../../src/kit/db/mutations";

/** For the kit's session test: no Helix row names a photo, and the device keeps no photo of its own. */
export const namePhoto: ((userId: string) => Promise<void>) | null = null;
export const keepPhoto: (() => Promise<unknown>) | null = null;
/** Helix's frozen flag, as its parts write it: under the account named, since a sign-in writes it before the store names one. */
export const frozen = setAccountFrozen;
/** Helix keeps no list of the account's sign-ins. */
export const logins = null as { record: (device: string, login: import("../../src/kit/domain/logins").DeviceLogin) => Promise<void>; read: () => Promise<{ key: string; value: string }[]> } | null;
/** One of the person's rows: a note kept as a setting stands in for any table, the wipe being the same. */
export const note = (id: string, value: string): RowWrite => ({ table: "settings", row: { id, userId: "user-a", key: `note.${id}`, value, deletedAt: null } });
