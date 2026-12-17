import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  get: vi.fn<(key: string) => Promise<string | null>>(),
}));
vi.mock("../../src/kit/services/kv", () => ({
  kv: {
    get: mocks.get,
    set: vi.fn(async (key: string, value: string) => void mocks.storage.set(key, value)),
    remove: vi.fn(async (key: string) => void mocks.storage.delete(key)),
  },
}));

import { loadDevicePreferences, setNotificationDetailsEnabled } from "../../src/services/device-preferences";

describe("device-local notification preferences", () => {
  it("keeps a newer choice when the first storage read resolves late", async () => {
    const pendingReads: Array<(value: string | null) => void> = [];
    mocks.get.mockImplementation(() => new Promise((resolve) => pendingReads.push(resolve)));
    const initialLoad = loadDevicePreferences();

    await setNotificationDetailsEnabled(true);
    for (const resolve of pendingReads) resolve(null);

    expect(await initialLoad).toMatchObject({ notificationDetails: true });
    expect(await loadDevicePreferences()).toEqual({ loaded: true, notificationDetails: true });
  });

  it("holds details off until read, and off when the device cannot be read", async () => {
    vi.resetModules();
    mocks.get.mockImplementation(async () => {
      throw new Error("keychain locked");
    });
    const preferences = await import("../../src/services/device-preferences");

    expect(preferences.useDevicePreferences.getState()).toEqual({ loaded: false, notificationDetails: false });
    expect(await preferences.loadDevicePreferences()).toEqual({ loaded: true, notificationDetails: false });
    expect(preferences.useDevicePreferences.getState()).toEqual({ loaded: true, notificationDetails: false });
  });

  it("shows a choice made after the read at once", async () => {
    vi.resetModules();
    mocks.get.mockImplementation(async () => null);
    const preferences = await import("../../src/services/device-preferences");
    await preferences.loadDevicePreferences();

    await preferences.setNotificationDetailsEnabled(true);

    expect(preferences.useDevicePreferences.getState()).toEqual({ loaded: true, notificationDetails: true });
    expect(await preferences.loadDevicePreferences()).toEqual({ loaded: true, notificationDetails: true });
  });
});
