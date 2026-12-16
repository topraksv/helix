/**
 * A device that upgrades with work still waiting, through the shipped engine: `tests/fixtures/upgrade-2.0.7.json` is
 * a snapshot of one on build 2.0.7, frozen as JSON, and never generated here. It holds what the old build left: queued
 * events (an insert, a delete, two edits of one row, a cash purchase behind one the server refused), the four
 * quarantine reasons, every kind of sync cursor (including a bare timestamp from a build before the composite one),
 * `unpulled:`, `retried:` and `attachments-sent:` marks, and the server rows the device had pulled.
 *
 * A raw insert loads it: no current write path makes a cursor, a mark or a quarantine of this age. The first sync
 * under 2.0.8 sends what waited, pulls, then sends the quarantine once more (`retryAside`).
 */

import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { FakeCloud } from "./fake-cloud";
import type { Row } from "./cloud-core";

const harness = vi.hoisted(() => ({ db: null as DatabaseSync | null, cloud: null as unknown as { client(): unknown } }));

vi.mock("../../src/kit/db/client", async () => {
  const { sqliteClientMock } = await import("../helpers");
  return sqliteClientMock(() => harness.db!);
});
vi.mock("../../src/kit/sync/supabase", () => ({ getSupabase: () => harness.cloud.client() }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "2.0.8", extra: {} } } }));
vi.mock("expo-crypto", async () => (await import("../helpers")).expoCryptoMock);
vi.mock("../../src/services/logger", () => ({ devWarning: () => undefined, devError: () => undefined }));
vi.mock("../../src/services/diagnostics", () => ({ uploadDiagnostics: async () => undefined }));
vi.mock("../../src/sync/attachment-mirror", () => ({ purgeRemoteAttachments: async () => undefined, reconcileAttachments: async () => undefined }));
vi.mock("../../src/kit/services/kv", () => ({ kv: { get: async () => null, set: async () => undefined, remove: async () => undefined } }));


const { startSyncSession, stopSyncSession, syncNow } = await import("../../src/sync/engine");
const { migrationStatements } = await import("../helpers");

type Snapshot = {
  user: string;
  outboxSequence: number;
  ids: Record<"X" | "Y" | "P2" | "P3" | "W" | "T1" | "T2" | "T3", string>;
  local: Record<string, Row[]>;
  outbox: (Row & { payload: unknown })[];
  deadLetters: (Row & { payload: unknown })[];
  syncState: { table_name: string; last_pulled_at: string }[];
  server: Record<string, Row[]>;
};
const fixture = JSON.parse(readFileSync("tests/fixtures/upgrade-2.0.7.json", "utf8")) as Snapshot;

/** Every row the server was asked to take, in the order first asked. */
class Spied extends FakeCloud {
  readonly sent: string[] = [];
  protected override stamp(table: string, row: Row): void {
    super.stamp(table, row);
    const key = `${table}:${row.id}`;
    if (!this.sent.includes(key)) this.sent.push(key);
  }
}

const insert = (db: DatabaseSync, table: string, row: Row) =>
  db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...(Object.values(row) as never[]));
/** A payload is the queued row as JSON text; a malformed one is kept as the text it was. */
const text = (payload: unknown) => (typeof payload === "string" ? payload : JSON.stringify(payload));

/** The device as the old build left it, with the server as it was; the session is the caller's. */
function loaded() {
  const db = new DatabaseSync(":memory:");
  for (const statement of migrationStatements) db.exec(statement);
  for (const [table, rows] of Object.entries(fixture.local)) for (const row of rows) insert(db, table, row);
  for (const event of fixture.outbox) insert(db, "outbox", { ...event, payload: text(event.payload) });
  // AUTOINCREMENT never reuses an id, so the sequence stands above the ids the quarantine still names.
  db.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'outbox'").run(fixture.outboxSequence);
  for (const letter of fixture.deadLetters) insert(db, "sync_dead_letters", { ...letter, payload: text(letter.payload) });
  for (const state of fixture.syncState) insert(db, "sync_state", state);
  const cloud = new Spied();
  for (const [table, rows] of Object.entries(fixture.server)) for (const row of rows) cloud.tables.get(table)!.set(String(row.id), row);
  cloud.user = fixture.user;
  harness.db = db;
  harness.cloud = cloud;
  return { db, cloud };
}

const letters = (db: DatabaseSync) => (db.prepare("SELECT table_name, row_id, reason FROM sync_dead_letters").all() as Row[]).map((l) => `${l.reason} ${l.table_name}:${l.row_id}`).sort();
const marks = (db: DatabaseSync) => (db.prepare("SELECT table_name FROM sync_state WHERE table_name LIKE 'retried:%'").all() as Row[]).map((s) => s.table_name);

/** What a sync that ran to the end leaves, whether or not an earlier one was cut off. */
function expectUpgraded(db: DatabaseSync, cloud: Spied): void {
  const { ids } = fixture;
  const settings = fixture.outbox.find((event) => event.table_name === "settings")!.row_id as string;
  expect(cloud.sent, "the queued rows by table, then the two the retry put back; the held purchase never goes").toEqual([
    `transactions:${ids.T1}`, `transactions:${ids.T2}`, `transactions:${ids.T3}`, `settings:${settings}`,
    `persons:${ids.P2}`, `investment_operations:${ids.X}`,
  ]);
  expect(letters(db), "the retry repairs what a valid row can mend; the rest waits with its reason").toEqual([
    `invalid_row persons:${ids.P3}`,
    `refused investment_operations:${ids.X}`,
    `wrong_user persons:${ids.W}`,
  ]);
  expect(db.prepare("SELECT table_name, row_id FROM outbox").all()).toEqual([{ table_name: "investment_operations", row_id: ids.Y }]);
}

it("sends what waited under the old build, retries the quarantine once and leaves every mark in its place", async () => {
  const { ids, user } = fixture;
  const { db, cloud } = loaded();

  startSyncSession(user);
  try {
    expect(await syncNow(user)).toBe(true);
  } finally {
    await stopSyncSession();
  }

  expectUpgraded(db, cloud);
  expect(cloud.rows("transactions").find((row) => row.id === ids.T3), "two events of one row go as the newer").toMatchObject({ amount_minor: 1200, note: "ikinci düzenleme" });

  const state = Object.fromEntries((db.prepare("SELECT table_name, last_pulled_at FROM sync_state").all() as { table_name: string; last_pulled_at: string }[]).map((s) => [s.table_name, s.last_pulled_at]));
  const before = Object.fromEntries(fixture.syncState.map((s) => [s.table_name, s.last_pulled_at]));
  expect(state[`attachments-sent:${user}`]).toBe(before[`attachments-sent:${user}`]);
  expect(state["unpulled:categories"]).toBeUndefined();
  expect(marks(db)).toEqual(["retried:2.0.8"]);
  const newest = fixture.server.persons!.map((row) => ({ id: String(row.id), at: String(row.updated_at) })).sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).at(-1)!;
  expect(state.persons, "a bare timestamp replays its own instant, and becomes a keyset cursor").toBe(`${newest.at.replace("+00:00", "Z")}|${newest.id}`);
});

it("keeps what waited and retries the quarantine once when the first sync is cut off after its push", async () => {
  const { user } = fixture;
  const { db, cloud } = loaded();
  const quarantined = letters(db);
  const persons = () => cloud.requests.filter((request) => request === "upsert persons").length;

  startSyncSession(user);
  try {
    cloud.failOn.set("rpc sync_cursors", { message: "Failed to fetch" });
    expect(await syncNow(user), "the pull failed").toBe(false);
    expect(cloud.sent, "the push went whole").toHaveLength(4);
    expect(letters(db), "nothing was set aside by the cut").toEqual(quarantined);
    expect(persons(), "the retry waits for the pull").toBe(0);
    expect(marks(db), "the old mark stands until the retry has run").toEqual(["retried:2.0.7"]);

    expect(await syncNow(user)).toBe(true);
  } finally {
    await stopSyncSession();
  }

  expectUpgraded(db, cloud);
  expect(persons(), "the quarantined person went once across both runs").toBe(1);
  expect(marks(db)).toEqual(["retried:2.0.8"]);
});
