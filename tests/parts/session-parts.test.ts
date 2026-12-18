/** Helix's parts of the shared session: what they count, refuse and empty (the session's own order is the kit's test). */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  owners: ["user-a", "user-b"],
  unsent: { "user-a": 1, "user-b": 2 } as Record<string, number>,
  purges: [] as boolean[],
  calls: [] as string[],
  removed: [] as string[],
  keychainLocked: "",
}));

vi.mock("../../src/kit/db/client", () => ({
  getSqliteAsync: async () => ({ getAllAsync: async (sql: string) => (sql === "SELECT DISTINCT user_id FROM attachments" ? mocks.owners.map((user_id) => ({ user_id })) : []) }),
}));
vi.mock("../../src/kit/services/kv", () => ({
  kv: {
    remove: async (key: string) => {
      if (key === mocks.keychainLocked) throw new Error("keychain locked");
      mocks.removed.push(key);
    },
  },
}));
vi.mock("../../src/data/repo/settings", () => ({ setAccountFrozen: async () => {} }));
vi.mock("../../src/services/diagnostics", () => ({ resetDiagnosticUploads: async () => void mocks.calls.push("diagnostics") }));
vi.mock("../../src/services/fx-fetch", () => ({ clearRateCache: () => void mocks.calls.push("rates") }));
vi.mock("../../src/services/markets", () => ({ disconnectMarkets: () => void mocks.calls.push("markets") }));
vi.mock("../../src/services/notifications", () => ({ clearAccountNotifications: async () => void mocks.calls.push("notifications") }));
vi.mock("../../src/sync/engine", () => ({
  unsentAttachments: async (owner: string) => ({ count: mocks.unsent[owner] ?? 0, verified: true }),
  purgeRemoteAttachments: async () => {
    const next = mocks.purges.shift();
    if (next === undefined) throw new Error("Failed to fetch");
    return next;
  },
  eraseDeviceAttachments: async () => (mocks.calls.push("documents"), 3),
  reconcileAttachments: async (owner: string) => void mocks.calls.push(`reconcile:${owner}`),
}));

const { SESSION_PARTS } = await import("../../src/parts/session-parts");

beforeEach(() => {
  mocks.purges = [];
  mocks.calls = [];
  mocks.removed = [];
  mocks.keychainLocked = "";
});

describe("Helix's session parts", () => {
  it("counts the owner's unsent documents, and every owner's when none is known", async () => {
    const [unsent] = SESSION_PARTS.unsent;
    expect(await unsent!("user-b")).toBe(2);
    expect(await unsent!(""), "a count that missed one would be a wipe that loses it").toBe(3);
  });

  it("takes the documents down on a second try, and refuses the delete past it", async () => {
    const [purge] = SESSION_PARTS.purge;
    mocks.purges = [false, true];
    await expect(purge!(null as never, "user-a")).resolves.toBeUndefined();
    mocks.purges = [false];
    await expect(purge!(null as never, "user-a"), "a thrown attempt counts as one that failed").rejects.toThrow("Documents remain");
  });

  it("closes the account's streams and notifications, and sends its documents before a sign-out counts them", async () => {
    for (const close of SESSION_PARTS.close) await close();
    for (const flush of SESSION_PARTS.flush) await flush("user-a");
    expect(mocks.calls).toEqual(["markets", "rates", "notifications", "reconcile:user-a"]);
  });

  it("empties the documents and the state that names the workspace's rows", async () => {
    for (const erase of SESSION_PARTS.erase) await erase();
    expect(mocks.calls).toEqual(["documents", "diagnostics"]);
    expect(mocks.removed).toEqual(["helix.last.income", "helix.last.expense", "helix.last.transfer", "helix.matrix.pinned", "helix.matrix.pinned.rows", "helix.matrix.pinned.columns"]);
    expect(SESSION_PARTS.deviceLogin).toBeNull();
    expect(SESSION_PARTS.forget, "an ended session keeps the person's preferences").toEqual([]);
    // One key the keychain will not give up does not stop the rest, nor the wipe.
    mocks.removed = [];
    mocks.keychainLocked = "helix.last.income";
    await SESSION_PARTS.erase[1]!();
    expect(mocks.removed).toHaveLength(5);
  });
});
