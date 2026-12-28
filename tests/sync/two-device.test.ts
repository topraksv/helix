/**
 * Sync end to end: two devices of one account, each a real SQLite database under the real migrations and the real
 * repository calls, through the shipped engine, against `fake-cloud.ts`, which keeps the server's clock, its delete
 * generations and its cash guard. Only the network is a stand-in.
 *
 * The rule the outbox keeps: a row leaves it only when the server has said it has it.
 */

import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NewTransaction } from "../../src/data/repo/transactions";
import { FakeCloud } from "./fake-cloud";

const harness = vi.hoisted(() => ({ db: null as DatabaseSync | null, cloud: null as unknown as { client(): unknown }, kv: new Map<string, string>() }));

vi.mock("../../src/kit/db/client", async () => {
  const { sqliteClientMock } = await import("../helpers");
  return sqliteClientMock(() => harness.db!);
});
vi.mock("../../src/kit/sync/supabase", () => ({ getSupabase: () => harness.cloud.client() }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-file-system", () => ({ File: class {}, Paths: { cache: "/tmp" } }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "2.0.0", extra: {} } } }));
vi.mock("expo-crypto", async () => (await import("../helpers")).expoCryptoMock);
vi.mock("../../src/services/logger", () => ({ devWarning: () => undefined, devError: () => undefined }));
vi.mock("../../src/services/diagnostics", () => ({ uploadDiagnostics: async () => undefined }));
vi.mock("../../src/sync/attachment-mirror", () => ({ purgeRemoteAttachments: async () => undefined, reconcileAttachments: async () => undefined }));
vi.mock("../../src/kit/services/kv", () => ({
  kv: {
    get: async (key: string) => harness.kv.get(key) ?? null,
    set: async (key: string, value: string) => void harness.kv.set(key, value),
    remove: async (key: string) => void harness.kv.delete(key),
  },
}));

const { addTransaction, deleteTransaction, restoreTransaction, updateTransaction } = await import("../../src/data/repo/transactions");
const { createPerson } = await import("../../src/data/repo/accounts");
const { createCategory } = await import("../../src/data/repo/categories");
const { saveComputedColumn } = await import("../../src/data/repo/computed");
const { addInvestmentOperation, saveInvestmentProduct, setupInvestments, updateInvestmentOperation } = await import("../../src/data/repo/investments");
const { performDataReset } = await import("../../src/data/repo/reset");
const { buildExportText, importBundle } = await import("../../src/services/export-import");
const { discardSyncDeadLetter } = await import("../../src/sync/dead-letter-retry");
const { fromDbShape, nowIso, writeRows } = await import("../../src/data/write");
const { deterministicId, naturalKeys } = await import("../../src/db/ids");
const { startSyncSession, stopSyncSession, syncNow } = await import("../../src/sync/engine");
const { useSyncStatus } = await import("../../src/kit/sync/status");
const { migrationStatements } = await import("../helpers");

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
/** Another account's operation id, sorted before any new id so it is the first the engine sends. */
const FOREIGN = "00000000-0000-4000-8000-000000000001";
/** A row another device committed late, with an id of its own. */
const LATE = "44444444-4444-4444-8444-444444444444";

type Name = "A" | "B";
let cloud: FakeCloud;
let devices: Record<Name, DatabaseSync>;
let signedIn = USER;

/** Work on one device with its sync session open, as the app holds one while signed in. */
async function on<T>(device: Name, work: () => Promise<T>): Promise<T> {
  harness.db = devices[device];
  cloud.user = signedIn = USER;
  startSyncSession(USER);
  try {
    return await work();
  } finally {
    await stopSyncSession();
  }
}

const sync = () => syncNow(signedIn);
const table = (device: Name, name: string, where = "1") => devices[device].prepare(`SELECT * FROM ${name} WHERE ${where}`).all() as Record<string, unknown>[];
const local = (device: Name, id: string, name = "transactions") => table(device, name, `id = '${id}'`)[0];
const outbox = (device: Name) => table(device, "outbox").length;
const serverRow = (name: string, id: string) => cloud.rows(name).find((row) => row.id === id);
const asked = (from: number, request: string) => cloud.requests.slice(from).filter((entry) => entry === request);

interface Seed {
  personId: string;
  categoryId: string;
}
/** A person and a category made on A, which every row below needs; B has them once it syncs. */
const seeded = (): Promise<Seed> =>
  on("A", async () => {
    const personId = await createPerson(USER, "Ben");
    const categoryId = await createCategory(USER, { name: "Market", kind: "expense", isTransfer: false, sortOrder: 0 });
    await sync();
    return { personId, categoryId };
  });
/** `seeded`, with B synced and so holding them. */
const seededBoth = async (): Promise<Seed> => {
  const seed = await seeded();
  await on("B", sync);
  return seed;
};

const expense = (seed: Seed, note: string | null = null): NewTransaction => ({
  type: "expense",
  amountMinor: 1000,
  currency: "TRY",
  fxRate: null,
  amountTryMinor: 1000,
  effectiveDate: "2026-01-02",
  categoryId: seed.categoryId,
  paymentSourceId: null,
  personId: seed.personId,
  note,
});
const edit = (seed: Seed, note: string) => {
  const { type, amountMinor, currency, fxRate, amountTryMinor, effectiveDate, categoryId, paymentSourceId, personId } = expense(seed);
  return { type, amountMinor, currency, fxRate, amountTryMinor, effectiveDate, categoryId, paymentSourceId, personId, note };
};
/** The row as a screen holds it, to edit. */
const held = (device: Name, id: string) => fromDbShape("transactions", local(device, id)!);

beforeEach(() => {
  cloud = new FakeCloud();
  cloud.user = USER;
  harness.cloud = cloud;
  harness.kv.clear();
  devices = { A: new DatabaseSync(":memory:"), B: new DatabaseSync(":memory:") };
  for (const device of Object.values(devices)) for (const statement of migrationStatements) device.exec(statement);
  useSyncStatus.getState().set({ state: "idle", error: null, lastSyncAt: null, remoteChangeAt: null });
});

describe("two devices of one account", () => {
  it("carries a row's creation, edit and delete each way", async () => {
    const seed = await seeded();
    const id = await on("A", async () => {
      const added = await addTransaction(USER, expense(seed, "ilk"));
      expect(await sync()).toBe(true);
      return added;
    });

    const mark = cloud.requests.length;
    const firstSync = await on("B", async () => {
      expect(await sync()).toBe(true);
      return cloud.requests.slice(mark);
    });
    await on("B", async () => {
      expect(local("B", id)?.note).toBe("ilk");
      await updateTransaction(USER, held("B", id), edit(seed, "B düzenledi"));
      await sync();
    });
    expect(firstSync, "a workspace that never pulled has nothing to skip").not.toContain("rpc sync_cursors");
    expect(firstSync.find((request) => request.startsWith("select"))).toBe("select settings");
    expect(table("B", "sync_state", "table_name = 'transactions'")[0]?.last_pulled_at).toMatch(/^\d{4}-\d\d-\d\dT[\d:]+\.\d{6}Z\|[0-9a-f-]{36}$/);

    await on("A", async () => {
      await sync();
      expect(local("A", id)?.note).toBe("B düzenledi");
      await deleteTransaction(USER, id);
      await sync();
    });
    await on("B", sync);

    for (const device of ["A", "B"] as const) {
      expect(local(device, id), device).toMatchObject({ tombstone_version: 1 });
      expect(local(device, id)?.deleted_at, device).not.toBeNull();
    }
    expect(serverRow("transactions", id)).toMatchObject({ tombstone_version: 1 });
    expect(outbox("A")).toBe(0);
  });

  /** A device's own acknowledged writes come back through the same pull, so "did the remote win?" alone would announce the user's own save. */
  it("announces what the other device changed, and nothing of its own or of a first pull", async () => {
    const seed = await seeded();
    const id = await on("A", async () => {
      const added = await addTransaction(USER, expense(seed, "ilk"));
      await sync();
      return added;
    });
    const announced = () => useSyncStatus.getState().remoteChangeAt;
    await on("B", async () => {
      await sync();
      expect(announced(), "a first pull is hydration, not someone else's change").toBeNull();
      await updateTransaction(USER, held("B", id), edit(seed, "B düzenledi"));
      await sync();
      expect(announced(), "B's own save comes back with its own timestamp").toBeNull();
    });
    await on("A", async () => {
      await sync();
      expect(local("A", id)?.note).toBe("B düzenledi");
      expect(announced(), "A's visible copy was replaced by B's edit").not.toBeNull();
      useSyncStatus.getState().set({ remoteChangeAt: null });
      await updateTransaction(USER, held("A", id), edit(seed, "A yazdı"));
      await sync();
      await sync();
      expect(local("A", id)?.note).toBe("A yazdı");
      expect(announced(), "A's own write is never announced").toBeNull();
    });
  });

  it("keeps a delete over an edit from a device that never saw it", async () => {
    const seed = await seededBoth();
    const id = await on("A", async () => {
      const added = await addTransaction(USER, expense(seed, "canlı"));
      await sync();
      return added;
    });
    await on("B", sync);
    await on("B", () => updateTransaction(USER, held("B", id), edit(seed, "B çevrimdışı düzenledi")));
    await on("A", async () => {
      await deleteTransaction(USER, id);
      await sync();
    });
    await on("B", async () => {
      await sync();
      expect(local("B", id)?.deleted_at, "B's edit is newer by the clock, but it never saw generation 1").not.toBeNull();
    });
    await on("A", sync);
    expect(serverRow("transactions", id)?.deleted_at).not.toBeNull();
    expect(local("A", id)?.deleted_at).not.toBeNull();
    expect(outbox("B")).toBe(0);
  });

  it("settles two edits of one row on the last push, on both devices", async () => {
    const seed = await seededBoth();
    const id = await on("A", async () => {
      const added = await addTransaction(USER, expense(seed, "başlangıç"));
      await sync();
      return added;
    });
    await on("B", sync);
    await on("A", () => updateTransaction(USER, held("A", id), edit(seed, "A sürümü")));
    await on("B", () => updateTransaction(USER, held("B", id), edit(seed, "B sürümü")));
    await on("A", sync);
    await on("B", sync);
    await on("A", sync);
    expect(local("A", id)?.note).toBe("B sürümü");
    expect(local("B", id)?.note).toBe("B sürümü");
    expect(serverRow("transactions", id)?.note).toBe("B sürümü");
  });

  it("sends an offline creation on reconnect, keeps the outbox through a failed push and stores a row pushed twice once", async () => {
    const seed = await seededBoth();
    const id = await on("A", async () => {
      const added = await addTransaction(USER, expense(seed, "çevrimdışı"));
      cloud.failOn.set("upsert transactions", { message: "Failed to fetch" });
      expect(await sync()).toBe(false);
      expect(serverRow("transactions", added), "nothing reached the server").toBeUndefined();
      expect(table("A", "outbox", "table_name = 'transactions'"), "the outbox is the only copy").toHaveLength(1);
      expect(local("A", added)?.note).toBe("çevrimdışı");
      expect(await sync()).toBe(true);
      return added;
    });
    await on("B", async () => {
      await sync();
      expect(local("B", id)?.note).toBe("çevrimdışı");
    });
    expect(outbox("A")).toBe(0);

    const mark = cloud.requests.length;
    await on("A", async () => {
      await updateTransaction(USER, held("A", id), edit(seed, "çevrimdışı"));
      await sync();
    });
    await on("B", sync);
    expect(asked(mark, "upsert transactions"), "the same row was sent again").toHaveLength(1);
    expect(cloud.rows("transactions").filter((row) => row.id === id)).toHaveLength(1);
    expect(table("B", "transactions", `id = '${id}'`)).toHaveLength(1);
  });

  it("pulls a row that committed two seconds behind what the device has already pulled", async () => {
    const seed = await seededBoth();
    const first = await on("A", async () => {
      const added = await addTransaction(USER, expense(seed, "ilk"));
      await sync();
      return added;
    });
    await on("B", sync);
    cloud.insertLate("transactions", { ...serverRow("transactions", first), id: LATE, note: "geç işlendi" }, 2_000_000);
    // A table is pulled again only when its head moves, so the late row is found at the table's next change.
    await on("A", async () => {
      await addTransaction(USER, expense(seed, "sonra"));
      await sync();
    });
    await on("B", async () => {
      await sync();
      expect(local("B", LATE)?.note).toBe("geç işlendi");
    });
  });

  it("sends a delete undone and redone before a push as one generation the server accepts", async () => {
    const seed = await seededBoth();
    const ids = await on("A", async () => {
      const added = [await addTransaction(USER, expense(seed, "bir")), await addTransaction(USER, expense(seed, "iki")), await addTransaction(USER, expense(seed, "üç"))];
      await sync();
      return added;
    });
    await on("A", async () => {
      for (const id of ids) {
        const snapshot = await deleteTransaction(USER, id);
        await restoreTransaction(USER, snapshot!);
        await deleteTransaction(USER, id);
        expect(local("A", id)).toMatchObject({ tombstone_version: 2 });
      }
      const mark = cloud.requests.length;
      expect(await sync()).toBe(true);
      // The keyed read learns the server's generation; the last select is the pull's.
      expect(cloud.requests.slice(mark).filter((request) => request.endsWith(" transactions"))).toEqual([
        "upsert transactions",
        "select transactions",
        "upsert transactions",
        "select transactions",
      ]);
      expect(outbox("A")).toBe(0);
    });
    await on("B", sync);
    for (const id of ids) {
      expect(serverRow("transactions", id)).toMatchObject({ tombstone_version: 1 });
      expect(local("B", id), "B pulls the delete at generation 1").toMatchObject({ tombstone_version: 1 });
      expect(local("B", id)?.deleted_at).not.toBeNull();
    }
  });
});

describe("the server's cash guard", () => {
  /** A wallet of 100 and a product, on A and then on B. */
  async function wallet() {
    const productId = await on("A", async () => {
      await setupInvestments(USER, { startedOn: "2026-01-01", openingCashMinor: 100 });
      const product = await saveInvestmentProduct(USER, { assetType: "equity", name: "Fon" });
      await sync();
      return product;
    });
    await on("B", sync);
    return productId;
  }
  const buy = (productId: string, total: number, extra: { id?: string; operationDate?: string } = {}) =>
    addInvestmentOperation(USER, { productId, kind: "buy", operationDate: "2026-01-03", quantity: "1", unitPriceMinor: total, totalMinor: total, ...extra });

  /** Another account's operation under `FOREIGN`, which this account's push is refused. */
  async function foreignOperation(productId: string) {
    cloud.user = OTHER;
    await cloud.client().from("investment_operations")
      .upsert([{ id: FOREIGN, user_id: OTHER, product_id: productId, kind: "buy", operation_date: "2026-01-02", total_minor: 10, deleted_at: null, tombstone_version: 0 }], { onConflict: "id" })
      .select()
      .abortSignal(new AbortController().signal);
  }

  it("stores the second of two purchases that overdraw the wallet deleted, on the server and on both devices", async () => {
    const productId = await wallet();
    const first = await on("A", () => buy(productId, 80));
    const second = await on("B", () => buy(productId, 80));
    await on("A", sync);
    await on("B", async () => {
      await sync();
      expect(local("B", second, "investment_operations")?.deleted_at, "the server's answer is the device's").not.toBeNull();
    });
    await on("A", sync);
    expect(serverRow("investment_operations", first)?.deleted_at).toBeNull();
    expect(serverRow("investment_operations", second)).toMatchObject({ tombstone_version: 1 });
    expect(serverRow("investment_operations", second)?.deleted_at).not.toBeNull();
    expect(local("A", second, "investment_operations")?.deleted_at, "A learns of it on its pull").not.toBeNull();
    expect(local("A", first, "investment_operations")?.deleted_at).toBeNull();
  });

  it("holds a purchase behind a refused one, and sends it live once the refused one is dismissed", async () => {
    const productId = await wallet();
    await foreignOperation(productId);
    const y = await on("A", async () => {
      await buy(productId, 30, { id: FOREIGN, operationDate: "2026-01-02" });
      const later = await buy(productId, 30);
      expect(await sync()).toBe(true);
      return later;
    });
    expect(table("A", "sync_dead_letters")).toMatchObject([{ row_id: FOREIGN, reason: "refused" }]);
    expect(table("A", "outbox", "table_name = 'investment_operations'").map((event) => event.row_id), "Y waits behind X").toEqual([y]);
    expect(serverRow("investment_operations", y), "Y never reached the server").toBeUndefined();
    expect(serverRow("investment_operations", FOREIGN)?.user_id, "X is still the other account's").toBe(OTHER);

    await on("A", async () => {
      const [letter] = table("A", "sync_dead_letters");
      expect(await discardSyncDeadLetter(Number(letter!.id))).toBe(true);
      await sync();
    });
    expect(serverRow("investment_operations", y)).toMatchObject({ user_id: USER, deleted_at: null });
    expect(table("A", "outbox", "table_name = 'investment_operations'")).toHaveLength(0);
    await on("B", async () => {
      await sync();
      expect(local("B", y, "investment_operations")?.deleted_at).toBeNull();
    });
  });

  it("keeps an edit held behind a refused row over another device's, though the pull moves on", async () => {
    const productId = await wallet();
    const y = await on("A", async () => {
      const added = await buy(productId, 30);
      await sync();
      return added;
    });
    await on("B", sync);
    await foreignOperation(productId);
    const reprice = (total: number) => updateInvestmentOperation(USER, y, { productId, kind: "buy", operationDate: "2026-01-03", quantity: "1", unitPriceMinor: total, totalMinor: total });
    const cursor = () => table("A", "sync_state", "table_name = 'investment_operations'")[0]?.last_pulled_at;
    await on("A", async () => {
      await buy(productId, 30, { id: FOREIGN, operationDate: "2026-01-02" });
      await reprice(40);
    });
    await on("B", async () => {
      await reprice(50);
      await sync();
    });
    const before = cursor();
    await on("A", async () => {
      expect(await sync()).toBe(true);
      expect(local("A", y, "investment_operations")?.total_minor, "the pull leaves the unsent edit").toBe(40);
    });
    expect(serverRow("investment_operations", y)?.total_minor, "B's edit is the server's meanwhile").toBe(50);
    expect(cursor(), "the pull moved on, not waiting for the edit").not.toBe(before);

    await on("A", async () => {
      await discardSyncDeadLetter(Number(table("A", "sync_dead_letters")[0]!.id));
      await sync();
    });
    await on("B", sync);
    expect(serverRow("investment_operations", y)?.total_minor, "A's edit is the last push").toBe(40);
    for (const device of ["A", "B"] as const) expect(local(device, y, "investment_operations")?.total_minor, device).toBe(40);
    expect(outbox("A")).toBe(0);
  });
});

describe("what PostgREST converts", () => {
  it("round-trips fx_rate and a computed column's definition", async () => {
    const seed = await seeded();
    const definition = { op: "sum", categoryIds: [seed.categoryId] };
    const { id, column } = await on("A", async () => {
      const added = await addTransaction(USER, { ...expense(seed), currency: "USD", fxRate: "32.5", amountTryMinor: 32_500 });
      const saved = await saveComputedColumn(USER, { name: "Toplam", definition: definition as never, sortOrder: 0 });
      await sync();
      return { id: added, column: saved };
    });
    expect(serverRow("transactions", id)?.fx_rate, "numeric on the server").toBe(32.5);
    expect(serverRow("computed_columns", column)?.definition, "jsonb on the server").toEqual(definition);
    await on("B", sync);
    expect(local("B", id)?.fx_rate, "text on the device").toBe("32.5");
    expect(typeof local("B", column, "computed_columns")?.definition).toBe("string");
    expect(JSON.parse(String(local("B", column, "computed_columns")?.definition))).toEqual(definition);
    expect(local("B", column, "computed_columns")?.definition).toBe(local("A", column, "computed_columns")?.definition);
  });
});

describe("a reset and a restore", () => {
  /** A reset reaches other devices as ordinary deletes, including one that was offline with a queued edit to a cleared row and a row the reset never saw. */
  it("keeps a cleared row cleared and leaves what the offline device wrote before it knew", async () => {
    const seed = await seeded();
    const id = await on("A", async () => {
      const added = await addTransaction(USER, expense(seed, "ortak"));
      await sync();
      return added;
    });
    const written = await on("B", async () => {
      await sync();
      await updateTransaction(USER, held("B", id), edit(seed, "B çevrimdışı düzenledi"));
      return addTransaction(USER, expense(seed, "B çevrimdışı yazdı"));
    });
    await on("A", async () => {
      expect(await performDataReset(USER, { scopes: ["ledger"], range: { from: null, to: null } })).toMatchObject({ deleted: 1 });
      await sync();
    });
    await on("B", sync);
    await on("A", sync);

    for (const device of ["A", "B"] as const) {
      expect(local(device, id)?.deleted_at, `${device}: the queued edit does not bring the row back`).not.toBeNull();
      expect(local(device, written), `${device}: a row the reset never saw is not its to clear`).toMatchObject({ deleted_at: null, note: "B çevrimdışı yazdı" });
    }
  });

  it("does not take back, on a restore, what another device wrote after the backup", async () => {
    const seed = await seeded();
    const id = await on("A", async () => {
      const added = await addTransaction(USER, expense(seed, "yedekteki"));
      await sync();
      return added;
    });
    const backup = (await on("A", () => buildExportText(USER))) as string;
    await on("A", async () => {
      await updateTransaction(USER, held("A", id), edit(seed, "A sonra düzenledi"));
      await sync();
    });
    // B has not pulled: its restore's first move is the catch-up sync.
    await on("B", async () => {
      await importBundle(USER, JSON.parse(backup));
      await sync();
    });
    await on("A", sync);
    expect(local("A", id)?.note).toBe("A sonra düzenledi");
    expect(local("B", id)?.note).toBe("A sonra düzenledi");
    expect(serverRow("transactions", id)?.note).toBe("A sonra düzenledi");
  });

  /** The server stores a row made afresh over a delete as that delete, and an app that keeps the delete takes that answer. */
  it("keeps a rate deleted elsewhere deleted when this device writes it afresh", async () => {
    const rate = { id: await deterministicId(naturalKeys.fxRate(USER, "USD", "2026-01-02")), currency: "USD", rateDate: "2026-01-02", rateTry: "32.5" };
    await on("B", async () => {
      await writeRows(USER, [{ table: "fx_rates", row: { ...rate, deletedAt: null } }], false);
      await sync();
      await writeRows(USER, [{ table: "fx_rates", row: { ...rate, deletedAt: nowIso() } }], false);
      await sync();
    });
    await on("A", async () => {
      await writeRows(USER, [{ table: "fx_rates", row: { ...rate, deletedAt: null } }], false);
      await sync();
    });
    await on("B", sync);

    expect(serverRow("fx_rates", rate.id)).toMatchObject({ tombstone_version: 1 });
    expect(serverRow("fx_rates", rate.id)?.deleted_at).not.toBeNull();
    for (const device of ["A", "B"] as const) {
      expect(local(device, rate.id, "fx_rates"), device).toMatchObject({ tombstone_version: 1 });
      expect(local(device, rate.id, "fx_rates")?.deleted_at, device).not.toBeNull();
    }
    expect(outbox("A")).toBe(0);
  });
});

describe("two people", () => {
  it("never share: a sign-in holds no invitation, even one it would take", async () => {
    const { heldInvite } = await import("../../src/sync/sharing");
    expect([await heldInvite(), await heldInvite({ take: true })]).toEqual([null, null]);
  });
});
