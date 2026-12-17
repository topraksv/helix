/**
 * The push half of the sync engine, driven for real.
 *
 * The stand-in is the network and nothing else: a fake PostgREST whose replies
 * the tests choose. The database is real SQLite with the real migrations, and
 * `merge-policy`, `outbound-validation`, `session-epoch` and the status store
 * are the shipped modules.
 *
 * What is asserted here is the rule the outbox exists to keep: **a row leaves
 * the outbox only when the server has said it has it, under the session that
 * sent it.** Every other case — a refusal, a short acknowledgement, a session
 * that was replaced mid-flight — must leave the work on the device, because
 * the outbox is the only record that it is unsent.
 */
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { migrationStatements } from "../helpers";

type Reply = { data: unknown; error: { message: string; code?: string } | null };

const harness = vi.hoisted(() => ({
  db: null as DatabaseSync | null,
  /** What the fake PostgREST does with each upsert, per table. */
  onUpsert: null as ((table: string, rows: Record<string, unknown>[]) => Reply | Promise<Reply>) | null,
  calls: [] as { table: string; count: number }[],
  /** The generation the server holds, per id, for the engine's one keyed read. */
  held: new Map<string, number>(),
  heldDeleted: new Set<string>(),
  /** What the keyed read answers instead of the rows, when set. */
  heldError: null as { message: string } | null,
  /** How each upsert was asked for: its conflict target and what it read back. */
  upserts: [] as { options: unknown; select: unknown }[],
  rpcs: [] as string[],
  /** The cleanup calls reject, as a transport does, instead of answering `{ error }`. */
  rpcRejects: false,
  /** Keyed reads of what the server holds. */
  reads: 0,
  /** Whose session the client holds. */
  sessionUser: "11111111-1111-4111-8111-111111111111" as string | null,
  sessionError: null as { message: string } | null,
  rpcArgs: [] as unknown[],
  /** Whether the server accepts `record_usage`, and whether the client is gone by the time it is called. */
  usageAccepted: false,
  dropClientAfterPurge: false,
  kv: new Map<string, string>(),
  configured: true,
  platform: { OS: "ios" },
  refresh: vi.fn(async (): Promise<unknown> => ({ data: { session: { user: { id: "u" } } }, error: null })),
  diagnostics: { rows: null as unknown, options: null as unknown, error: null as { message: string } | null },
  logger: { devError: vi.fn(), devWarning: vi.fn() },
  uploadDiagnostics: vi.fn(async (..._args: unknown[]) => {}),
  reconcileAttachments: vi.fn(async (..._args: unknown[]) => {}),
}));

vi.mock("react-native", () => ({ Platform: harness.platform }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { extra: {} } } }));
// The engine reaches the write layer for its retry after an update; ids are minted only for new rows.
vi.mock("../../src/db/ids", () => ({ deterministicId: async (key: string) => key, naturalKeys: {} }));
vi.mock("../../src/kit/db/client", async () => {
  const { sqliteClientMock } = await import("../helpers");
  return sqliteClientMock(() => harness.db!);
});
vi.mock("../../src/services/logger", () => harness.logger);
vi.mock("../../src/sync/attachment-mirror", () => ({
  purgeRemoteAttachments: vi.fn(async () => {}),
  reconcileAttachments: harness.reconcileAttachments,
}));
vi.mock("../../src/services/diagnostics", () => ({ uploadDiagnostics: harness.uploadDiagnostics }));
// Not mocked: the screen counter's port lives in the engine and rides the success path.
vi.mock("../../src/kit/services/kv", () => ({
  kv: {
    get: async (key: string) => harness.kv.get(key) ?? null,
    set: async (key: string, value: string) => void harness.kv.set(key, value),
    remove: async (key: string) => void harness.kv.delete(key),
  },
}));

/** A PostgREST that answers only what the engine actually asks it. */
function query(table: string) {
  let rows: Record<string, unknown>[] | null = null;
  let ids: string[] | null = null;
  const upsert = { options: undefined as unknown, select: undefined as unknown };
  const self: Record<string, unknown> = {
    upsert: (value: Record<string, unknown>[], options: unknown) => {
      rows = value;
      upsert.options = options;
      return self;
    },
    select: (columns: unknown) => {
      upsert.select = columns;
      return self;
    },
    order: () => self,
    limit: () => self,
    or: () => self,
    gte: () => self,
    eq: () => self,
    in: (column: string, values: string[]) => {
      ids = column === "id" ? values : [];
      return self;
    },
    abortSignal: async (signal: AbortSignal) => {
      if (signal.aborted) throw new Error("aborted");
      if (rows == null && ids) {
        harness.reads += 1;
        if (harness.heldError) return { data: null, error: harness.heldError };
        // Only the columns asked for, as PostgREST answers.
        const asked = String(upsert.select).split(", ");
        return {
          data: ids.filter((id) => harness.held.has(id)).map((id) => {
            const row: Record<string, unknown> = { id, tombstone_version: harness.held.get(id), deleted_at: harness.heldDeleted.has(id) ? NOW : null };
            return Object.fromEntries(asked.map((column) => [column, row[column]]));
          }),
          error: null,
        };
      }
      if (rows == null) return { data: [], error: null };
      harness.calls.push({ table, count: rows.length });
      harness.upserts.push(upsert);
      // Default: the server takes everything, and echoes it back the way
      // PostgREST's `.select("*")` does after an upsert.
      return harness.onUpsert
        ? harness.onUpsert(table, rows)
        : { data: rows, error: null };
    },
  };
  return self;
}

/** The one insert the engine awaits directly: its diagnostics upload. */
const diagnosticEvents = {
  upsert: async (rows: unknown, options: unknown) => {
    harness.diagnostics.rows = rows;
    harness.diagnostics.options = options;
    return { error: harness.diagnostics.error };
  },
};

vi.mock("../../src/kit/sync/supabase", () => ({
  getSupabase: () => harness.configured
    ? {
        from: (table: string) => (table === "diagnostic_events" ? diagnosticEvents : query(table)),
        // The change probe is absent, which the engine is required to degrade past
        // rather than fail on — so these tests exercise the push without a pull.
        rpc: (name: string, args?: unknown) => {
          harness.rpcs.push(name);
          harness.rpcArgs.push(args);
          if (harness.rpcRejects && name.startsWith("purge_")) return Promise.reject(new Error("offline"));
          if (harness.dropClientAfterPurge && name === "purge_usage_counters") harness.configured = false;
          const answer = { data: null, error: harness.usageAccepted && name === "record_usage" ? null : { message: "missing", code: "PGRST202" } };
          return Object.assign(Promise.resolve(answer), { abortSignal: async () => answer });
        },
        auth: {
          refreshSession: harness.refresh,
          getSession: async () => ({ data: { session: harness.sessionUser ? { user: { id: harness.sessionUser } } : null }, error: harness.sessionError }),
        },
      }
    : null,
}));

import { tr } from "../../src/i18n/tr";
import {
  flushOutbox,
  runSyncSessionTask,
  scheduleSync,
  startSyncSession,
  stopSyncSession,
  syncNow,
} from "../../src/sync/engine";
import { useSyncStatus } from "../../src/kit/sync/status";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const NOW = "2026-09-04T09:00:00.000Z";

function queueCategory(rowId: string, fields: Record<string, unknown> = {}): void {
  const row = {
    id: rowId, user_id: USER, created_at: NOW, updated_at: NOW, deleted_at: null,
    name: "Market", kind: "expense", icon: null, color: null,
    sort_order: 0, is_column: 0, is_transfer: 0, tombstone_version: 0, ...fields,
  };
  harness.db!.prepare(
    `INSERT OR REPLACE INTO categories (id, user_id, created_at, updated_at, deleted_at, name, kind, icon, color, sort_order, is_column, is_transfer, tombstone_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(rowId, USER, NOW, NOW, null, String(row.name), "expense", null, null, 0, 0, 0, 0);
  queueEvent(rowId, JSON.stringify(row));
}

function queueEvent(rowId: string, payload: string, table = "categories"): void {
  harness.db!.prepare(
    `INSERT INTO outbox (table_name, row_id, op, payload, idempotency_key, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(table, rowId, "upsert", payload, `${rowId}:${Math.random()}`, NOW);
}

/** A note on a category's month: a row naming another by `category_id`. */
function queueNote(rowId: string, categoryId: string): void {
  queueEvent(rowId, JSON.stringify({
    id: rowId, user_id: USER, created_at: NOW, updated_at: NOW, deleted_at: null, tombstone_version: 0,
    month: "2026-09", category_id: categoryId, body: "not",
  }), "cell_notes");
}

const outboxCount = () =>
  Number((harness.db!.prepare(`SELECT COUNT(*) AS n FROM outbox`).get() as { n: number }).n);

beforeEach(async () => {
  await stopSyncSession();
  vi.useRealTimers();
  harness.db = new DatabaseSync(":memory:");
  for (const statement of migrationStatements) harness.db.exec(statement);
  harness.onUpsert = null;
  harness.calls = [];
  harness.held = new Map();
  harness.heldDeleted = new Set();
  harness.heldError = null;
  harness.upserts = [];
  harness.rpcs = [];
  harness.rpcRejects = false;
  harness.sessionUser = USER;
  harness.sessionError = null;
  harness.reads = 0;
  harness.rpcArgs = [];
  harness.usageAccepted = false;
  harness.dropClientAfterPurge = false;
  harness.kv = new Map();
  harness.configured = true;
  harness.platform.OS = "ios";
  harness.refresh.mockReset();
  harness.refresh.mockResolvedValue({ data: { session: { user: { id: "u" } } }, error: null });
  harness.diagnostics = { rows: null, options: null, error: null };
  harness.logger.devWarning.mockClear();
  harness.logger.devError.mockClear();
  harness.uploadDiagnostics.mockClear();
  harness.reconcileAttachments.mockClear();
  useSyncStatus.getState().set({ state: "idle", error: null, lastSyncAt: null, remoteChangeAt: null });
});

const row = (id: string, deleted: boolean, version: number) => JSON.stringify({
  id, user_id: USER, created_at: NOW, updated_at: NOW, deleted_at: deleted ? NOW : null,
  name: id, kind: "expense", icon: null, color: null,
  sort_order: 0, is_column: 0, is_transfer: 0, tombstone_version: version,
});

/** The usage report is fire-and-forget by design, so the assertion has to wait for it. */
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("what leaves the outbox", () => {
  it("clears a row the server acknowledged", async () => {
    queueCategory("01a06b2c-0000-7000-8000-000000000001");
    startSyncSession(USER);

    await flushOutbox(USER);

    expect(harness.calls).toEqual([{ table: "categories", count: 1 }]);
    expect(outboxCount(), "an acknowledged row is no longer unsent").toBe(0);
  });

  it("sends a row generations ahead once more at the server's, and clears it", async () => {
    const ahead = "01a06b2c-0000-7000-8000-000000000009";
    // Deleted, taken back and deleted again before any of it was sent.
    queueEvent(ahead, row(ahead, true, 2));
    harness.held.set(ahead, 0);
    const sent: number[] = [];
    harness.onUpsert = (_table, rows) => {
      sent.push(Number(rows[0]!.tombstone_version));
      return Number(rows[0]!.tombstone_version) > 1
        ? { data: null, error: { message: "invalid tombstone generation", code: "23514" } }
        : { data: rows.map((row) => ({ ...row, tombstone_version: 1 })), error: null };
    };
    startSyncSession(USER);

    await flushOutbox(USER);

    expect(sent).toEqual([2, 0]);
    expect(outboxCount(), "the row went, so a later sync is not refused on it again").toBe(0);
  });

  it("does not bring back, by stepping down, a row another device deleted", async () => {
    const restored = "01a06b2c-0000-7000-8000-00000000000b";
    // Live here after two deletes taken back; deleted elsewhere meanwhile.
    queueEvent(restored, row(restored, false, 4));
    harness.held.set(restored, 1);
    harness.heldDeleted.add(restored);
    const sent: number[] = [];
    harness.onUpsert = (_table, rows) => {
      sent.push(Number(rows[0]!.tombstone_version));
      return Number(rows[0]!.tombstone_version) > 0
        ? { data: null, error: { message: "invalid tombstone generation", code: "23514" } }
        : { data: rows.map((row) => ({ ...row, deleted_at: NOW, tombstone_version: 1 })), error: null };
    };
    startSyncSession(USER);

    await flushOutbox(USER);

    expect(sent, "one below the server's, which answers with its delete").toEqual([4, 0]);
  });

  it("steps each row of a refused run down by what the server holds of it", async () => {
    const bothDeleted = "01a06b2c-0000-7000-8000-00000000000c";
    const bothLive = "01a06b2c-0000-7000-8000-00000000000d";
    const unknown = "01a06b2c-0000-7000-8000-00000000000e";
    queueEvent(bothDeleted, row(bothDeleted, true, 3));
    queueEvent(bothLive, row(bothLive, false, 2));
    queueEvent(unknown, row(unknown, false, 0));
    harness.held.set(bothDeleted, 1);
    harness.heldDeleted.add(bothDeleted);
    harness.held.set(bothLive, 0);
    const sent: Record<string, number>[] = [];
    harness.onUpsert = (_table, rows) => {
      sent.push(Object.fromEntries(rows.map((each) => [String(each.id), Number(each.tombstone_version)])));
      return sent.length === 1
        ? { data: null, error: { message: "invalid tombstone generation", code: "23514" } }
        : { data: rows, error: null };
    };
    startSyncSession(USER);

    await flushOutbox(USER);

    expect(sent.at(-1), "a delete on both sides and a live row on both go at the server's; one it lacks as it was").toEqual({
      [bothDeleted]: 1,
      [bothLive]: 0,
      [unknown]: 0,
    });
  });

  it("sets aside the refusal of a check no generation explains", async () => {
    queueCategory("01a06b2c-0000-7000-8000-00000000000a");
    harness.held.set("01a06b2c-0000-7000-8000-00000000000a", 0);
    harness.onUpsert = () => ({ data: null, error: { message: "name too long", code: "23514" } });
    startSyncSession(USER);

    expect(await syncNow(USER, false)).toBe(true);

    expect(harness.calls, "asked, found nothing ahead, and not sent again").toHaveLength(1);
    expect(harness.reads, "a run of one is asked about once").toBe(1);
    expect(outboxCount()).toBe(0);
    expect(deadLetters()).toEqual([{ table_name: "categories", row_id: "01a06b2c-0000-7000-8000-00000000000a", reason: "refused" }]);
  });

  /**
   * A restored backup of another account keeps that account's uuidv7 ids, and
   * the server answers its row with 42501. Only that row waits aside; the rest
   * of the run is sent.
   */
  it("sets aside a row another account holds and sends the rest of its run", async () => {
    const theirs = "01a06b2c-0000-7000-8000-000000000001";
    const mine = "01a06b2c-0000-7000-8000-000000000002";
    queueCategory(theirs);
    queueCategory(mine);
    harness.onUpsert = (_table, rows) => rows.some((each) => each.id === theirs)
      ? { data: null, error: { message: 'new row violates row-level security policy (USING expression) for table "categories"', code: "42501" } }
      : { data: rows, error: null };
    startSyncSession(USER);

    expect(await syncNow(USER, false)).toBe(true);

    expect(harness.calls.map((call) => call.count), "the run, then each row alone").toEqual([2, 1, 1]);
    expect(outboxCount()).toBe(0);
    expect(deadLetters()).toEqual([{ table_name: "categories", row_id: theirs, reason: "refused" }]);
  });

  it("holds a cash row behind a refused one, unsent, until nothing of the kind waits aside", async () => {
    const refused = "01a06b2c-0000-7000-8000-000000000001";
    const later = "01a06b2c-0000-7000-8000-000000000002";
    const plain = "01a06b2c-0000-7000-8000-000000000003";
    const note = "01a06b2c-0000-7000-8000-000000000004";
    queueCategory(refused, { is_transfer: 1 });
    queueCategory(later, { is_transfer: 1 });
    queueCategory(plain);
    queueNote(note, later);
    harness.onUpsert = (_table, rows) => rows.some((each) => each.id === refused)
      ? { data: null, error: { message: "new row violates row-level security policy for table \"categories\"", code: "42501" } }
      : { data: rows, error: null };
    startSyncSession(USER);

    expect(await syncNow(USER, false)).toBe(true);
    expect(harness.calls.map((call) => call.count), "the run, the refused row alone, then the plain one; the later transfer is never sent").toEqual([3, 1, 1]);
    expect(deadLetters()).toEqual([{ table_name: "categories", row_id: refused, reason: "refused" }]);
    expect(harness.db!.prepare("SELECT row_id FROM outbox ORDER BY id").all(), "held, so a cash guard cannot store it deleted; and the note naming it, which the server would refuse without it").toEqual([{ row_id: later }, { row_id: note }]);

    harness.calls = [];
    expect(await syncNow(USER, false)).toBe(true);
    expect(harness.calls, "still held while its kind waits aside").toEqual([]);

    harness.db!.exec("DELETE FROM sync_dead_letters");
    await syncNow(USER, false);
    expect(harness.calls, "sent once nothing of its kind waits, then its note").toEqual([{ table: "categories", count: 1 }, { table: "cell_notes", count: 1 }]);
    expect(outboxCount()).toBe(0);
  });

  it("holds a cash row in a later run of the batch, after an earlier run refused one", async () => {
    harness.db!.prepare("INSERT INTO sync_state (table_name, last_pulled_at) VALUES (?, ?)").run("unpulled:categories", JSON.stringify(["color"]));
    const refused = "01a06b2c-0000-7000-8000-000000000001";
    const later = "01a06b2c-0000-7000-8000-000000000002";
    queueCategory(refused, { is_transfer: 1 });
    queueCategory(later, { is_transfer: 1, color: "blue" });
    harness.onUpsert = (_table, rows) => rows.some((each) => each.id === refused)
      ? { data: null, error: { message: "new row violates row-level security policy for table \"categories\"", code: "42501" } }
      : { data: rows, error: null };
    startSyncSession(USER);

    expect(await syncNow(USER, false)).toBe(true);

    expect(harness.calls.map((call) => call.count), "the first run alone; the second, of another shape, is held whole").toEqual([1]);
    expect(harness.db!.prepare("SELECT row_id FROM outbox").all()).toEqual([{ row_id: later }]);
  });

  it("sends a refused cash row's own fix, and holds the others of its kind", async () => {
    const refused = "01a06b2c-0000-7000-8000-000000000001";
    const other = "01a06b2c-0000-7000-8000-000000000002";
    harness.db!.prepare(
      "INSERT INTO sync_dead_letters (outbox_id, table_name, row_id, payload, reason, quarantined_at) VALUES (99, 'categories', ?, ?, 'refused', ?)",
    ).run(refused, JSON.stringify({ id: refused, is_transfer: 1 }), NOW);
    // Not the first run of this version, which sends what waits aside once more.
    harness.db!.prepare("INSERT INTO sync_state (table_name, last_pulled_at) VALUES ('retried:', ?)").run(NOW);
    queueCategory(refused, { is_transfer: 1 });
    queueCategory(other, { is_transfer: 1 });
    startSyncSession(USER);

    expect(await syncNow(USER, false)).toBe(true);

    expect(harness.calls.map((call) => call.count), "the edit goes, and the server taking it clears the clue").toEqual([1]);
    expect(deadLetters()).toEqual([]);
    expect(harness.db!.prepare("SELECT row_id FROM outbox").all()).toEqual([{ row_id: other }]);
    await syncNow(USER, false);
    expect(outboxCount(), "nothing of its kind waits now").toBe(0);
  });

  /** A cash row waits aside, as an earlier push left it; the version's one retry of such rows is already spent. */
  function setAsideCash(table: string, payload: Record<string, unknown>): void {
    harness.db!.prepare(
      "INSERT INTO sync_dead_letters (outbox_id, table_name, row_id, payload, reason, quarantined_at) VALUES (99, ?, ?, ?, 'refused', ?)",
    ).run(table, "01a06b2c-0000-7000-8000-0000000000ff", JSON.stringify(payload), NOW);
    harness.db!.prepare("INSERT OR IGNORE INTO sync_state (table_name, last_pulled_at) VALUES ('retried:', ?)").run(NOW);
  }

  const queueTransaction = (rowId: string, fields: Record<string, unknown>) => queueEvent(rowId, JSON.stringify({
    id: rowId, user_id: USER, created_at: NOW, updated_at: NOW, deleted_at: null, tombstone_version: 0,
    type: "expense", amount_minor: 10_000, currency: "TRY", fx_rate: null, amount_try_minor: 10_000,
    entry_date: "2026-07-03", purchase_date: null, effective_date: "2026-07-03", status: "realized",
    category_id: null, payment_source_id: null, person_id: "01a06b2c-0000-7000-8000-0000000000aa",
    installment_plan_id: null, installment_no: null, card_statement_id: null, subscription_id: null,
    is_aggregate: 0, note: null, ...fields,
  }), "transactions");

  it.each([
    ["investment_operations", {
      product_id: "01a06b2c-0000-7000-8000-0000000000bb", kind: "buy", operation_date: "2026-07-03", quantity: "2",
      unit_price_minor: 10_000, total_minor: 20_000, cost_basis_minor: 0, realized_profit_loss_minor: 0, note: null, import_key: null,
    }],
    ["investment_profiles", { started_on: "2026-01-01", opening_cash_minor: 0 }],
  ] as const)("holds an %s row while any cash row waits aside", async (table, fields) => {
    const id = "01a06b2c-0000-7000-8000-000000000001";
    setAsideCash(table, {});
    queueEvent(id, JSON.stringify({ id, user_id: USER, created_at: NOW, updated_at: NOW, deleted_at: null, tombstone_version: 0, ...fields }), table);
    startSyncSession(USER);

    await syncNow(USER, false);

    expect(harness.calls, "never sent, so a cash guard cannot store it deleted").toEqual([]);
    expect(harness.db!.prepare("SELECT row_id FROM outbox").all()).toEqual([{ row_id: id }]);
  });

  it("holds only a realized transfer among the transactions while a cash row waits aside", async () => {
    const held = "01a06b2c-0000-7000-8000-000000000001";
    const pendingTransfer = "01a06b2c-0000-7000-8000-000000000002";
    const realizedExpense = "01a06b2c-0000-7000-8000-000000000003";
    setAsideCash("transactions", { type: "transfer", status: "realized" });
    queueTransaction(held, { type: "transfer", status: "realized" });
    queueTransaction(pendingTransfer, { type: "transfer", status: "pending" });
    queueTransaction(realizedExpense, { type: "expense", status: "realized" });
    startSyncSession(USER);

    await syncNow(USER, false);

    expect(harness.calls, "the two that no guard takes in another shape go as one run").toEqual([{ table: "transactions", count: 2 }]);
    expect(harness.db!.prepare("SELECT row_id FROM outbox").all()).toEqual([{ row_id: held }]);
  });

  it("sends a cash row after a refused row that moves no cash", async () => {
    const before = "01a06b2c-0000-7000-8000-000000000001";
    const theirs = "01a06b2c-0000-7000-8000-000000000002";
    const after = "01a06b2c-0000-7000-8000-000000000003";
    // Not the first run of this version, whose second push would send a row held in the first.
    harness.db!.prepare("INSERT INTO sync_state (table_name, last_pulled_at) VALUES ('retried:', ?)").run(NOW);
    // A cash row on each side of the refused one, so one follows it in any order the run is sent in.
    queueCategory(before, { is_transfer: 1 });
    queueCategory(theirs);
    queueCategory(after, { is_transfer: 1 });
    harness.onUpsert = (_table, rows) => rows.some((each) => each.id === theirs)
      ? { data: null, error: { message: "new row violates row-level security policy for table \"categories\"", code: "42501" } }
      : { data: rows, error: null };
    startSyncSession(USER);

    await syncNow(USER, false);

    expect(harness.calls.map((call) => call.count), "the run, then each row alone").toEqual([3, 1, 1, 1]);
    expect(outboxCount()).toBe(0);
  });

  it("does not hold a row because a column that is no reference holds a held row's id", async () => {
    const refused = "01a06b2c-0000-7000-8000-000000000001";
    const later = "01a06b2c-0000-7000-8000-000000000002";
    const plain = "01a06b2c-0000-7000-8000-000000000003";
    const note = "01a06b2c-0000-7000-8000-000000000004";
    queueCategory(refused, { is_transfer: 1 });
    queueCategory(later, { is_transfer: 1 });
    queueCategory(plain);
    queueEvent(note, JSON.stringify({
      id: note, user_id: USER, created_at: NOW, updated_at: NOW, deleted_at: null, tombstone_version: 0,
      month: "2026-09", category_id: plain, body: later,
    }), "cell_notes");
    harness.onUpsert = (_table, rows) => rows.some((each) => each.id === refused)
      ? { data: null, error: { message: "new row violates row-level security policy for table \"categories\"", code: "42501" } }
      : { data: rows, error: null };
    startSyncSession(USER);

    await syncNow(USER, false);

    expect(harness.calls.at(-1), "the note names a sent category, and only its text is a held id").toEqual({ table: "cell_notes", count: 1 });
    expect(harness.db!.prepare("SELECT row_id FROM outbox").all()).toEqual([{ row_id: later }]);
  });

  it.each([
    ["a code that only contains the class", { message: "bad", code: "40022" }],
    ["row-level security under no code", { message: "violates row-level security policy", code: "" }],
  ])("keeps the run for %s, which is not a refusal", async (_name, error) => {
    queueCategory("01a06b2c-0000-7000-8000-000000000001");
    queueCategory("01a06b2c-0000-7000-8000-000000000002");
    harness.onUpsert = () => ({ data: null, error });
    startSyncSession(USER);

    expect(await syncNow(USER, false)).toBe(false);

    expect(harness.calls, "the run was asked once, not row by row").toHaveLength(1);
    expect(outboxCount()).toBe(2);
    expect(deadLetters()).toEqual([]);
  });

  it("stops when the session cannot be read, rather than sending under it", async () => {
    queueCategory(ROW);
    harness.sessionError = { message: "storage unreadable" };
    startSyncSession(USER);

    expect(await syncNow(USER, false)).toBe(false);

    expect(harness.calls).toEqual([]);
    expect(outboxCount()).toBe(1);
  });

  it("asks for a sign-in when the client holds no session at all", async () => {
    queueCategory(ROW);
    harness.sessionUser = null;
    startSyncSession(USER);

    expect(await syncNow(USER, false)).toBe(false);

    expect(useSyncStatus.getState().error).toBe(tr.sync.errReauth);
    expect(harness.calls).toEqual([]);
  });

  it("sends nothing under another account's session", async () => {
    queueCategory(ROW);
    harness.sessionUser = OTHER;
    startSyncSession(USER);

    expect(await syncNow(USER, false)).toBe(false);

    expect(useSyncStatus.getState().error, "asks for a sign-in rather than retrying for ever").toBe(tr.sync.errReauth);
    expect(harness.calls).toEqual([]);
    expect(outboxCount()).toBe(1);
    expect(deadLetters()).toEqual([]);
  });

  it("keeps a row the server answers with no signed-in role, which a new session sends", async () => {
    queueCategory(ROW);
    harness.onUpsert = () => ({ data: null, error: { message: "permission denied for table categories", code: "42501" } });
    startSyncSession(USER);

    expect(await syncNow(USER, false)).toBe(false);

    expect(outboxCount()).toBe(1);
    expect(deadLetters()).toEqual([]);
  });

  it("forgets the clue of a row the server has since taken", async () => {
    harness.db!.prepare(
      "INSERT INTO sync_dead_letters (outbox_id, table_name, row_id, payload, reason, quarantined_at) VALUES (99, 'categories', ?, '{}', 'refused', ?)",
    ).run(ROW, NOW);
    queueCategory(ROW);
    startSyncSession(USER);

    expect(await syncNow(USER, false)).toBe(true);

    expect(deadLetters()).toEqual([]);
  });

  it("keeps the run when a row alone meets the network rather than a refusal", async () => {
    queueCategory("01a06b2c-0000-7000-8000-000000000001");
    queueCategory("01a06b2c-0000-7000-8000-000000000002");
    harness.onUpsert = (_table, rows) => rows.length > 1
      ? { data: null, error: { message: "violates check", code: "23514" } }
      : { data: null, error: { message: "Network request failed" } };
    startSyncSession(USER);

    expect(await syncNow(USER, false)).toBe(false);

    expect(harness.logger.devError).toHaveBeenCalledWith("sync", "Error: push categories: Network request failed");
    expect(outboxCount(), "nothing set aside for a failure a later sync can pass").toBe(2);
    expect(deadLetters()).toEqual([]);
  });

  it("keeps the run when what the server holds cannot be read", async () => {
    queueCategory("01a06b2c-0000-7000-8000-00000000000a");
    harness.held.set("01a06b2c-0000-7000-8000-00000000000a", 0);
    harness.heldError = { message: "canceling statement due to statement timeout" };
    harness.onUpsert = () => ({ data: null, error: { message: "invalid tombstone generation", code: "23514" } });
    startSyncSession(USER);

    expect(await syncNow(USER, false)).toBe(false);

    expect(harness.calls).toHaveLength(1);
    expect(harness.logger.devError).toHaveBeenCalledWith("sync", "Error: push categories: canceling statement due to statement timeout");
    expect(outboxCount()).toBe(1);
  });

  /**
   * A short acknowledgement means the server did not take every row, and the
   * engine cannot tell which. Clearing the batch anyway would drop the missing
   * one silently and for ever — the outbox is the only record it existed.
   */
  it("keeps every row when the acknowledgement is short", async () => {
    queueCategory("01a06b2c-0000-7000-8000-000000000001");
    queueCategory("01a06b2c-0000-7000-8000-000000000002");
    harness.onUpsert = (_table, rows) => ({ data: rows.slice(0, 1), error: null });
    startSyncSession(USER);

    expect(await syncNow(USER, false)).toBe(false);

    expect(harness.logger.devError).toHaveBeenCalledWith("sync", "Error: push categories: incomplete acknowledgement");
    expect(outboxCount(), "a partial ack must not empty the batch").toBe(2);
  });

  it("keeps the work when the server refuses the push", async () => {
    queueCategory("01a06b2c-0000-7000-8000-000000000001");
    harness.onUpsert = () => ({ data: null, error: { message: "permission denied" } });
    startSyncSession(USER);

    await flushOutbox(USER);

    expect(outboxCount(), "a refused push leaves the row unsent").toBe(1);
  });

  /**
   * The session epoch, which `ARCHITECTURE.md` lists as a control that must
   * survive simplification: late work from one account must never write for
   * another. Here the reply arrives after the account has been replaced, and
   * the outbox it would have cleared belongs to the account that is gone.
   */
  it("does not clear an outbox for a session that has been replaced", async () => {
    queueCategory("01a06b2c-0000-7000-8000-000000000001");
    harness.onUpsert = (_table, rows) => {
      // The account switches while PostgREST is in flight.
      startSyncSession(OTHER);
      return { data: rows, error: null };
    };
    startSyncSession(USER);

    await flushOutbox(USER);

    expect(outboxCount(), "a stale session may not clear another account's outbox").toBe(1);
  });

  it("sends nothing at all for an account with no live session", async () => {
    queueCategory("01a06b2c-0000-7000-8000-000000000001");
    // Deliberately no `startSyncSession`: a maintenance callback that outlived
    // its sign-out lands exactly here.
    await flushOutbox(USER);

    expect(harness.calls, "a signed-out account must not reach the network").toEqual([]);
    expect(outboxCount()).toBe(1);
  });

  it("sends nothing for an account other than the live one", async () => {
    queueCategory("01a06b2c-0000-7000-8000-000000000001");
    startSyncSession(OTHER);

    await flushOutbox(USER);

    expect(harness.calls).toEqual([]);
    expect(outboxCount()).toBe(1);
  });
});

const ROW = "01a06b2c-0000-7000-8000-000000000001";
const SERVER_STAMP = "2026-09-04T09:00:05.000Z";
const localCategory = (id: string) =>
  harness.db!.prepare(`SELECT name, updated_at FROM categories WHERE id = ?`).get(id) as { name: string; updated_at: string };
const deadLetters = () =>
  harness.db!.prepare(`SELECT table_name, row_id, reason FROM sync_dead_letters ORDER BY outbox_id`).all();

describe("what an acknowledgement changes", () => {
  it("sends an id-conflict upsert, reads every column back and keeps the server's version", async () => {
    queueCategory(ROW);
    harness.onUpsert = (_table, rows) => ({ data: rows.map((row) => ({ ...row, updated_at: SERVER_STAMP })), error: null });
    startSyncSession(USER);

    await flushOutbox(USER);

    expect(harness.upserts).toEqual([{ options: { onConflict: "id" }, select: "*" }]);
    expect(localCategory(ROW).updated_at).toBe(SERVER_STAMP);
  });

  it("does not let an acknowledgement overwrite an edit made while it was in flight", async () => {
    queueCategory(ROW);
    harness.onUpsert = (_table, rows) => {
      queueCategory(ROW, { name: "Yolda düzenlendi" });
      return { data: rows.map((row) => ({ ...row, updated_at: SERVER_STAMP })), error: null };
    };
    startSyncSession(USER);

    await flushOutbox(USER);
    expect(harness.calls, "what was queued after the push began waits for the next").toHaveLength(1);

    expect(localCategory(ROW)).toEqual({ name: "Yolda düzenlendi", updated_at: NOW });
    expect(outboxCount(), "the newer edit is still waiting to be sent").toBe(1);
  });

  it("keeps the batch when the server acknowledges a row it was not sent", async () => {
    queueCategory(ROW);
    harness.onUpsert = (_table, rows) => ({ data: rows.map((row) => ({ ...row, id: "01a06b2c-0000-7000-8000-00000000000f" })), error: null });
    startSyncSession(USER);

    expect(await syncNow(USER, false)).toBe(false);

    expect(harness.logger.devError).toHaveBeenCalledWith("sync", "Error: push categories: unknown acknowledgement");
    expect(outboxCount()).toBe(1);
  });
});

describe("a column an update added, before the pull after it", () => {
  // `migrateDb` names it `unpulled` (tests/db/migration-upgrade.test.ts): a
  // row holding its empty value may hold it only because it was pulled before
  // the column existed, and sent whole it wrote that over the server's.
  it("is left out while empty, and sent once given a value, each shape in an upsert of its own", async () => {
    harness.db!.prepare("INSERT INTO sync_state (table_name, last_pulled_at) VALUES (?, ?)").run("unpulled:categories", JSON.stringify(["color"]));
    const sent: Record<string, unknown>[][] = [];
    harness.onUpsert = (_table, rows) => {
      sent.push(rows);
      return { data: rows, error: null };
    };
    queueCategory("01a06b2c-0000-7000-8000-000000000001");
    queueCategory("01a06b2c-0000-7000-8000-000000000002", { color: "blue" });
    startSyncSession(USER);

    await flushOutbox(USER);

    expect(sent.map((rows) => rows.map((row) => [row.id, "color" in row ? row.color : "left out"]))).toEqual([
      [["01a06b2c-0000-7000-8000-000000000001", "left out"]],
      [["01a06b2c-0000-7000-8000-000000000002", "blue"]],
    ]);
    expect(outboxCount()).toBe(0);
  });
});

describe("what the device refuses to send", () => {
  it("quarantines unsendable rows without asking the server, and says which", async () => {
    queueCategory(ROW, { kind: "bogus" });
    queueCategory("01a06b2c-0000-7000-8000-000000000002", { user_id: OTHER });
    queueEvent("01a06b2c-0000-7000-8000-000000000003", "{not json");
    startSyncSession(USER);

    expect(await syncNow(USER)).toBe(true);

    expect(harness.calls, "nothing sendable means no request at all").toEqual([]);
    expect(outboxCount()).toBe(0);
    expect(deadLetters()).toEqual(expect.arrayContaining([
      { table_name: "categories", row_id: ROW, reason: "invalid_row" },
      { table_name: "categories", row_id: "01a06b2c-0000-7000-8000-000000000002", reason: "wrong_user" },
      { table_name: "categories", row_id: "01a06b2c-0000-7000-8000-000000000003", reason: "malformed_payload" },
    ]));
    expect(deadLetters()).toHaveLength(3);
    expect(harness.logger.devWarning.mock.calls.filter(([scope]) => scope === "sync.quarantine").map(([, message]) => message).sort())
      .toEqual(["invalid_row categories", "malformed_payload categories", "wrong_user categories"]);
    expect(useSyncStatus.getState()).toEqual(expect.objectContaining({ state: "attention", error: tr.sync.errQuarantined }));
  });

  it("sends what an older version set aside once more after an update, and a refusal of its own only once", async () => {
    const setAside = () => {
      harness.db!.exec("DELETE FROM outbox");
      harness.db!.prepare(
        "INSERT INTO sync_dead_letters (outbox_id, table_name, row_id, payload, reason, quarantined_at) VALUES (1, 'categories', ?, '{}', 'invalid_row', ?)",
      ).run(ROW, NOW);
    };
    queueCategory(ROW);
    setAside();
    harness.db!.prepare(
      "INSERT INTO sync_dead_letters (outbox_id, table_name, row_id, payload, reason, quarantined_at) VALUES (2, 'cell_notes', ?, '{}', 'invalid_row', ?)",
    ).run(ROW, NOW);
    harness.db!.prepare("INSERT INTO sync_state (table_name, last_pulled_at) VALUES ('retried:1.9.0', ?)").run(NOW);
    startSyncSession(USER);

    expect(await syncNow(USER)).toBe(true);
    expect(harness.calls).toEqual([{ table: "categories", count: 1 }]);
    expect(deadLetters(), "a note is left to the button, whose retry shortens it").toEqual([{ table_name: "cell_notes", row_id: ROW, reason: "invalid_row" }]);
    expect(harness.db!.prepare("SELECT table_name FROM sync_state WHERE table_name LIKE 'retried:%'").all(), "one marker, this version's").toEqual([{ table_name: "retried:" }]);

    setAside();
    harness.calls = [];
    await syncNow(USER);
    expect(harness.calls, "not sent on every sync").toEqual([]);
    expect(deadLetters()).toHaveLength(2);
  });
});

describe("a completed sync", () => {
  it("records the time, purges old diagnostics, uploads the ring and mirrors attachments", async () => {
    startSyncSession(USER);

    expect(await syncNow(USER)).toBe(true);

    expect(useSyncStatus.getState()).toEqual(expect.objectContaining({ state: "idle", error: null, lastSyncAt: expect.any(String) }));
    expect(harness.rpcs).toContain("purge_expired_diagnostics");
    expect(harness.rpcs, "the screen counts keep the same 180-day window").toContain("purge_usage_counters");
    expect(harness.uploadDiagnostics).toHaveBeenCalledWith(expect.anything(), USER, "ios", "0");
    expect(harness.reconcileAttachments).toHaveBeenCalledWith(USER, expect.any(AbortSignal));

    // None of it can fail the sync, nor leave a rejection nobody handles, which would be recorded as a crash.
    harness.rpcRejects = true;
    harness.reconcileAttachments.mockRejectedValueOnce(new Error("offline"));
    expect(await syncNow(USER)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it("reports the screens counted since the last sync, and survives a server that has no such function", async () => {
    // The stand-in rpc answers PGRST202 for everything: the call is still made, and the refusal costs the sync nothing.
    harness.kv.set("helix.usage_counters.v1", JSON.stringify({ "2026-09-20|tabs.cash-flow": 3 }));
    startSyncSession(USER);

    expect(await syncNow(USER)).toBe(true);
    await settle();

    expect(harness.rpcs).toContain("record_usage");
    expect(harness.rpcArgs[harness.rpcs.indexOf("record_usage")]).toEqual({
      events: [{ day: "2026-09-20", screen: "tabs.cash-flow", count: 3 }],
    });
    // Refused, so nothing is cleared: the next sync sends the same deltas.
    expect(JSON.parse(harness.kv.get("helix.usage_counters.v1") ?? "{}")).toEqual({ "2026-09-20|tabs.cash-flow": 3 });
  });

  it("forgets the screens the server accepted, and keeps them when the client is gone before the upload", async () => {
    const counters = JSON.stringify({ "2026-09-20|tabs.cash-flow": 3 });
    harness.kv.set("helix.usage_counters.v1", counters);
    harness.usageAccepted = true;
    startSyncSession(USER);
    expect(await syncNow(USER)).toBe(true);
    await settle();
    expect(JSON.parse(harness.kv.get("helix.usage_counters.v1") ?? "{}")).toEqual({});

    harness.kv.set("helix.usage_counters.v1", counters);
    harness.rpcs = [];
    harness.dropClientAfterPurge = true;
    expect(await syncNow(USER)).toBe(true);
    await settle();
    expect(harness.rpcs).not.toContain("record_usage");
    expect(harness.kv.get("helix.usage_counters.v1")).toBe(counters);
  });

  it("says nothing about screens when nothing was counted", async () => {
    startSyncSession(USER);

    expect(await syncNow(USER)).toBe(true);
    await settle();

    expect(harness.rpcs).not.toContain("record_usage");
  });

  it("names the platform it ran on", async () => {
    startSyncSession(USER);
    for (const os of ["android", "web", "windows"]) {
      harness.platform.OS = os;
      await syncNow(USER);
    }
    expect(harness.uploadDiagnostics.mock.calls.map((call) => call[2])).toEqual(["android", "web", "web"]);
  });

  it("uploads only this account's incidents, once each, and reports a refusal", async () => {
    startSyncSession(USER);
    await syncNow(USER);
    const port = harness.uploadDiagnostics.mock.calls[0]![0] as { upload: (rows: { user_id: string }[]) => Promise<void> };

    await port.upload([{ user_id: USER }, { user_id: OTHER }]);
    expect(harness.diagnostics.rows).toEqual([{ user_id: USER }]);
    expect(harness.diagnostics.options).toEqual({ onConflict: "user_id,occurred_at,scope,code", ignoreDuplicates: true });

    harness.diagnostics.error = { message: "quota" };
    await expect(port.upload([{ user_id: USER }])).rejects.toThrow("quota");
    harness.configured = false;
    await expect(port.upload([{ user_id: USER }])).rejects.toThrow("unconfigured");
  });

  it("reports an unconfigured project as done and sends nothing", async () => {
    harness.configured = false;
    queueCategory(ROW);
    startSyncSession(USER);

    expect(await syncNow(USER)).toBe(true);
    await flushOutbox(USER);

    expect(useSyncStatus.getState().state).toBe("unconfigured");
    expect(outboxCount()).toBe(1);
  });
});

describe("a failed sync", () => {
  const refuse = (message: string) => {
    harness.onUpsert = () => ({ data: null, error: { message } });
  };

  it("names the cause in the user's terms", async () => {
    queueCategory(ROW);
    startSyncSession(USER);
    for (const [raw, shown] of [
      ["new row violates row-level security policy", tr.sync.errRls],
      ["TypeError: Failed to fetch", tr.sync.errNetwork],
      ["something else", tr.sync.errGeneric],
    ]) {
      refuse(raw!);
      expect(await syncNow(USER)).toBe(false);
      expect(useSyncStatus.getState(), raw).toEqual(expect.objectContaining({ state: "error", error: shown }));
    }
  });

  it("retries after 5 s, doubling each time up to five minutes", async () => {
    vi.useFakeTimers();
    queueCategory(ROW);
    refuse("something else");
    startSyncSession(USER);
    await syncNow(USER);
    for (const wait of [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000]) {
      const before = harness.calls.length;
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(harness.calls.length, `not before ${wait} ms`).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(harness.calls.length, `at ${wait} ms`).toBe(before + 1);
    }
  });

  it("renews an expired token and retries at once, without a second renewal", async () => {
    vi.useFakeTimers();
    queueCategory(ROW);
    let first = true;
    harness.onUpsert = (_table, rows) => {
      if (!first) return { data: rows, error: null };
      first = false;
      return { data: null, error: { message: "JWT expired" } };
    };
    startSyncSession(USER);

    expect(await syncNow(USER)).toBe(false);
    expect(useSyncStatus.getState().state).toBe("syncing");
    await vi.advanceTimersByTimeAsync(0);

    expect(harness.refresh).toHaveBeenCalledTimes(1);
    expect(outboxCount()).toBe(0);
    expect(useSyncStatus.getState().state).toBe("idle");
  });

  it("renews once: a retry the token still fails asks for a sign-in", async () => {
    vi.useFakeTimers();
    queueCategory(ROW);
    refuse("JWT expired");
    startSyncSession(USER);

    await syncNow(USER);
    await vi.advanceTimersByTimeAsync(0);

    expect(harness.refresh).toHaveBeenCalledTimes(1);
    expect(useSyncStatus.getState()).toEqual(expect.objectContaining({ state: "error", error: tr.sync.errReauth }));
  });

  it("asks for a sign-in when the session cannot be renewed, and stops retrying", async () => {
    vi.useFakeTimers();
    queueCategory(ROW);
    refuse("JWT expired");
    startSyncSession(USER);
    for (const reply of [
      { data: { session: null }, error: { name: "AuthApiError", message: "Invalid Refresh Token" } },
      { data: { session: null }, error: null },
    ]) {
      harness.refresh.mockResolvedValueOnce(reply);
      await syncNow(USER);
      expect(useSyncStatus.getState()).toEqual(expect.objectContaining({ state: "error", error: tr.sync.errReauth }));
    }
    const sent = harness.calls.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(harness.calls.length).toBe(sent);
  });

  it("does not renew at all on the retry that follows a renewal", async () => {
    queueCategory(ROW);
    refuse("401 unauthorized");
    startSyncSession(USER);

    await syncNow(USER, false);

    expect(harness.refresh).not.toHaveBeenCalled();
    expect(useSyncStatus.getState().error).toBe(tr.sync.errReauth);
  });

  it("treats a renewal that never reached the server as a network failure", async () => {
    vi.useFakeTimers();
    queueCategory(ROW);
    refuse("JWT expired");
    harness.refresh.mockRejectedValue(new Error("Failed to fetch"));
    startSyncSession(USER);

    await syncNow(USER);
    expect(useSyncStatus.getState()).toEqual(expect.objectContaining({ state: "error", error: tr.sync.errNetwork }));

    const sent = harness.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(harness.calls.length).toBe(sent + 1);
  });

  it("stays quiet when the account changed while it failed", async () => {
    vi.useFakeTimers();
    queueCategory(ROW);
    harness.onUpsert = () => {
      startSyncSession(OTHER);
      return { data: null, error: { message: "something else" } };
    };
    startSyncSession(USER);

    expect(await syncNow(USER)).toBe(false);

    expect(useSyncStatus.getState().state).toBe("syncing");
    const sent = harness.calls.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(harness.calls.length).toBe(sent);
  });
});

describe("when a sync runs", () => {
  it("joins a sync already running and runs once more after it, 250 ms later", async () => {
    vi.useFakeTimers();
    queueCategory(ROW);
    let release!: () => void;
    harness.onUpsert = (_table, rows) => new Promise<Reply>((resolve) => {
      release = () => resolve({ data: rows, error: null });
    });
    startSyncSession(USER);

    const first = syncNow(USER);
    while (harness.calls.length === 0) await vi.advanceTimersByTimeAsync(0);
    const joined = syncNow(USER);
    release();
    await expect(first).resolves.toBe(true);
    await expect(joined).resolves.toBe(true);

    harness.onUpsert = null;
    queueCategory(ROW, { name: "Sonra" });
    await vi.advanceTimersByTimeAsync(249);
    expect(harness.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.calls).toHaveLength(2);
  });

  it("does nothing for an account with no live session", async () => {
    queueCategory(ROW);
    expect(await syncNow(USER)).toBe(false);
    scheduleSync(USER, 0);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(harness.calls).toEqual([]);
  });

  it("debounces scheduled syncs, 1.5 s after the last write by default", async () => {
    vi.useFakeTimers();
    queueCategory(ROW);
    startSyncSession(USER);

    scheduleSync(USER);
    await vi.advanceTimersByTimeAsync(1_000);
    scheduleSync(USER);
    await vi.advanceTimersByTimeAsync(1_499);
    expect(harness.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.calls).toHaveLength(1);
  });

  it("keeps a scheduled sync when the same account is started again, and drops it when the session stops", async () => {
    vi.useFakeTimers();
    queueCategory(ROW);
    startSyncSession(USER);
    scheduleSync(USER, 100);
    startSyncSession(USER);
    await vi.advanceTimersByTimeAsync(100);
    expect(harness.calls).toHaveLength(1);

    queueCategory(ROW, { name: "Sonra" });
    scheduleSync(USER, 100);
    await stopSyncSession(USER);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(harness.calls).toHaveLength(1);
  });

  it("restarts the backoff for a new account", async () => {
    vi.useFakeTimers();
    queueCategory(ROW);
    harness.onUpsert = () => ({ data: null, error: { message: "something else" } });
    startSyncSession(USER);
    await syncNow(USER);
    await vi.advanceTimersByTimeAsync(5_000);

    startSyncSession(OTHER);
    harness.sessionUser = OTHER;
    harness.db!.exec("DELETE FROM outbox");
    queueCategory(ROW, { user_id: OTHER, name: "Diğer" });
    harness.db!.exec(`UPDATE categories SET user_id = '${OTHER}'`);
    await syncNow(OTHER);
    const sent = harness.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(harness.calls.length).toBe(sent + 1);
  });

  it("waits for an in-flight sync and every session task before a session stops", async () => {
    queueCategory(ROW);
    let release!: () => void;
    harness.onUpsert = (_table, rows) => new Promise<Reply>((resolve) => {
      release = () => resolve({ data: rows, error: null });
    });
    startSyncSession(USER);
    let taskDone!: (value: string) => void;
    const task = runSyncSessionTask(USER, () => new Promise<string>((resolve) => (taskDone = resolve)));
    const sync = syncNow(USER);
    await vi.waitFor(() => expect(harness.calls).toHaveLength(1));

    let stopped = false;
    const stop = stopSyncSession(USER).then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(stopped).toBe(false);
    release();
    await sync;
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(stopped, "a session task is still running").toBe(false);
    taskDone("finished");
    await task;
    await stop;
    expect(stopped).toBe(true);
  });

  it("hands back what a session task returns", async () => {
    startSyncSession(USER);
    await expect(runSyncSessionTask(USER, async (signal) => (signal.aborted ? "aborted" : "done"))).resolves.toBe("done");
  });
});
