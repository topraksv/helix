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

const { moveSessionKeys } = await import("../../src/services/session-keys");

const helixKeys = { "helix.local_owner": "user-a", "helix.last_user_id": "user-a", "helix.last_email": "a@example.com" };

beforeEach(() => {
  store.values.clear();
  store.unreadable.clear();
  store.unwritable.clear();
  store.broken.clear();
});

describe("a device that ran Helix's own session", () => {
  it("finds its owner and its offline start under the kit's names, and nothing under Helix's", async () => {
    for (const [key, value] of Object.entries(helixKeys)) store.values.set(key, value);
    await moveSessionKeys();
    expect(Object.fromEntries(store.values)).toEqual({ "helix.auth.owner": "user-a", "helix.auth.last_user": "user-a", "helix.auth.last_email": "a@example.com" });
    await moveSessionKeys();
    expect(Object.fromEntries(store.values), "a second launch moves nothing").toEqual({ "helix.auth.owner": "user-a", "helix.auth.last_user": "user-a", "helix.auth.last_email": "a@example.com" });
  });

  it("keeps Helix's owner over one a move cut off halfway already wrote", async () => {
    store.values.set("helix.local_owner", "user-a");
    store.values.set("helix.auth.owner", "user-b");
    await moveSessionKeys();
    expect(Object.fromEntries(store.values)).toEqual({ "helix.auth.owner": "user-a" });
  });

  it("stops the launch when Helix's owner will not go, since it would win a rollback", async () => {
    store.values.set("helix.local_owner", "user-a");
    store.unwritable.add("helix.local_owner");
    await expect(moveSessionKeys()).rejects.toThrow("did not go");
  });

  it("keeps a pending wipe pending, spelled as the kit reads it", async () => {
    store.values.set("helix.local_owner", "__helix_wipe_pending__");
    await moveSessionKeys();
    expect(Object.fromEntries(store.values), "and writes no convenience it never had").toEqual({ "helix.auth.owner": "__wipe_pending__" });
  });

  it("stops the launch when the owner does not read back, but not for an offline start it cannot copy", async () => {
    store.values.set("helix.local_owner", "user-a");
    store.unwritable.add("helix.auth.owner");
    await expect(moveSessionKeys()).rejects.toThrow("did not read back");
    store.unwritable.clear();
    store.unreadable.add("helix.last_email");
    store.broken.add("helix.auth.last_user");
    store.values.set("helix.last_user_id", "user-a");
    await moveSessionKeys();
    expect(store.values.get("helix.auth.owner")).toBe("user-a");
    expect([store.values.has("helix.auth.last_user"), store.values.has("helix.auth.last_email")]).toEqual([false, false]);

    store.values.delete("helix.auth.owner");
    store.unreadable.clear();
    store.unreadable.add("helix.last_user_id");
    store.values.set("helix.local_owner", "user-a");
    for (const key of ["helix.last_user_id", "helix.last_email", "helix.auth.last_user", "helix.auth.last_email"]) store.broken.add(key);
    store.values.set("helix.last_email", "a@example.com");
    await moveSessionKeys();
    expect(store.values.get("helix.auth.owner"), "a convenience that will not move costs only a sign-in").toBe("user-a");
  });

  it("stops the launch when the owner cannot be read, rather than read it as none", async () => {
    store.values.set("helix.local_owner", "user-a");
    store.unreadable.add("helix.local_owner");
    await expect(moveSessionKeys()).rejects.toThrow("locked");
  });
});
