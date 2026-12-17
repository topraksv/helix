/**
 * The privacy layer over the kit's reminders (spec §12.1): the choice of lock-screen details, and what turning
 * reminders off takes with it. The mechanism — permission, queue, schedule — is `src/kit/services/reminders.native.ts`,
 * and the plan is `src/parts/reminder-parts.ts`.
 */

import { cancelReminders, disableReminders, enableReminders, replanReminders } from "../kit/services/reminders";
import { setNotificationDetailsEnabled } from "./device-preferences";

/** Request permission only from an explicit settings action. */
export async function enableNotifications(userId: string): Promise<boolean> {
  const on = await enableReminders(userId);
  if (!on) await setNotificationDetailsEnabled(false);
  return on;
}

export async function disableNotifications(): Promise<void> {
  try {
    await disableReminders();
  } finally {
    // Even a device-storage failure must not leave a detailed OS preview
    // scheduled after the user turns notifications off.
    await setNotificationDetailsEnabled(false);
  }
}

/** Privacy-off is fail-closed: detailed pending previews are removed before
 * neutral reminders are rebuilt, so a transient DB error cannot leave them. */
export async function updateNotificationDetails(userId: string, enabled: boolean): Promise<void> {
  if (enabled) await setNotificationDetailsEnabled(true);
  else {
    await cancelReminders();
    await setNotificationDetailsEnabled(false);
  }
  await replanReminders(userId);
}

/** Remove both future and already-presented account details from the device, and the next account's detail choice. */
export async function clearAccountNotifications(): Promise<void> {
  try {
    await cancelReminders();
  } finally {
    await setNotificationDetailsEnabled(false);
  }
}
