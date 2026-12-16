import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ values: new Map<string, string>(), unreadable: new Set<string>(), unwritable: new Set<string>(), broken: new Set<string>() }));

vi.mock("../../src/kit/services/kv", () => ({
  kv: {
    get: async (key: string) => {
      if (store.unreadable.has(key)) throw new Error("locked");
      return store.values.get(key) ?? null;
    },
    set: async (key: string, value: string) => {
      if (store.broken.has(key)) throw new Error("quota");
      if (!store.unwritable.has(key)) store.values.set(key, value);
    },
    remove: async (key: string) => {
      if (store.broken.has(key)) throw new Error("quota");
      if (!store.unwritable.has(key)) store.values.delete(key);
    },
  },
}));

const { restoreSessionKeys } = await import("../../src/services/session-keys");

const kitKeys = { "helix.auth.owner": "user-a", "helix.auth.last_user": "user-a", "helix.auth.last_email": "a@example.com" };

beforeEach(() => {
  store.values.clear();
  store.unreadable.clear();
  store.unwritable.clear();
  store.broken.clear();
});

describe("a device rolled back from the kit's session", () => {
  it("finds its owner and its offline start under Helix's names", async () => {
    for (const [key, value] of Object.entries(kitKeys)) store.values.set(key, value);
    await restoreSessionKeys();
    expect(Object.fromEntries(store.values)).toEqual({ "helix.local_owner": "user-a", "helix.last_user_id": "user-a", "helix.last_email": "a@example.com" });
  });

  it("brings back no account after Helix's own sign-out has removed its names", async () => {
    for (const [key, value] of Object.entries(kitKeys)) store.values.set(key, value);
    await restoreSessionKeys();
    for (const key of ["helix.local_owner", "helix.last_user_id", "helix.last_email"]) store.values.delete(key);
    await restoreSessionKeys();
    expect(store.values.size).toBe(0);
  });

  it("stops the launch when the kit's owner will not go", async () => {
    store.values.set("helix.auth.owner", "user-a");
    store.unwritable.add("helix.auth.owner");
    await expect(restoreSessionKeys()).rejects.toThrow("did not go");
  });

  it("keeps a pending wipe pending, spelled as Helix reads it", async () => {
    store.values.set("helix.auth.owner", "__wipe_pending__");
    await restoreSessionKeys();
    expect(Object.fromEntries(store.values), "and writes no convenience it never had").toEqual({ "helix.local_owner": "__helix_wipe_pending__" });
  });

  it("leaves Helix's own owner alone, and copies nothing for a device that never had the kit's", async () => {
    store.values.set("helix.local_owner", "user-b");
    store.values.set("helix.auth.owner", "user-a");
    await restoreSessionKeys();
    expect(store.values.get("helix.local_owner")).toBe("user-b");
    store.values.clear();
    await restoreSessionKeys();
    expect(store.values.size).toBe(0);
  });

  it("stops the launch when the owner does not read back, but not for an offline start it cannot copy", async () => {
    store.values.set("helix.auth.owner", "user-a");
    store.unwritable.add("helix.local_owner");
    await expect(restoreSessionKeys()).rejects.toThrow("did not read back");
    store.unwritable.clear();
    store.unreadable.add("helix.auth.last_email");
    store.broken.add("helix.last_user_id");
    store.values.set("helix.auth.last_user", "user-a");
    await restoreSessionKeys();
    expect(store.values.get("helix.local_owner")).toBe("user-a");
    expect([store.values.has("helix.last_user_id"), store.values.has("helix.last_email")]).toEqual([false, false]);

    store.values.delete("helix.local_owner");
    store.unreadable.clear();
    store.unreadable.add("helix.auth.last_user");
    store.values.set("helix.auth.owner", "user-a");
    for (const key of ["helix.last_user_id", "helix.last_email", "helix.auth.last_user", "helix.auth.last_email"]) store.broken.add(key);
    store.values.set("helix.auth.last_email", "a@example.com");
    await restoreSessionKeys();
    expect(store.values.get("helix.local_owner"), "a convenience that will not move costs only a sign-in").toBe("user-a");
  });
});
