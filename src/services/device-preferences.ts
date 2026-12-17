/** Device-local privacy choices. Never sync consent to another device. */

import { create } from "zustand";
import { kv } from "../kit/services/kv";

const NOTIFICATION_DETAILS_KEY = "helix.notification-details";

interface DevicePreferences {
  loaded: boolean;
  notificationDetails: boolean;
}

export const useDevicePreferences = create<DevicePreferences>(() => ({
  loaded: false,
  notificationDetails: false,
}));

let loadPromise: Promise<DevicePreferences> | null = null;
/**
 * Choices made in this process. A storage read that was already on its way when
 * one was made is older than it, so the read fills in only what nobody chose.
 */
const chosen: Partial<Omit<DevicePreferences, "loaded">> = {};

function commitPreferences(patch: Partial<Omit<DevicePreferences, "loaded">>): void {
  Object.assign(chosen, patch);
  const current = useDevicePreferences.getState();
  const next = { ...current, ...patch };
  useDevicePreferences.setState(next);
  if (current.loaded) loadPromise = Promise.resolve(next);
}

/** Load once per app process; lock-screen details intentionally default off. */
export function loadDevicePreferences(): Promise<DevicePreferences> {
  if (!loadPromise) {
    loadPromise = kv.get(NOTIFICATION_DETAILS_KEY)
      .then((notificationDetails) => ({ loaded: true, notificationDetails: notificationDetails === "true" }))
      .catch(() => ({ loaded: true, notificationDetails: false }))
      .then((stored) => {
        const next = { ...stored, ...chosen };
        useDevicePreferences.setState(next);
        return next;
      });
  }
  return loadPromise;
}

export async function setNotificationDetailsEnabled(enabled: boolean): Promise<void> {
  await kv.set(NOTIFICATION_DETAILS_KEY, String(enabled));
  commitPreferences({ notificationDetails: enabled });
}
