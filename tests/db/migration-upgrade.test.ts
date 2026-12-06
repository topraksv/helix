/** Upgrades a database built by an older migration set, and one interrupted mid-migration, to the current schema. */

import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import journal from "../../src/db/migrations/meta/_journal.json";

const MIGRATIONS_DIR = join(process.cwd(), "src/db/migrations");

/**
 * `migrations.js` pulls its `.sql` files through `babel-plugin-inline-import`,
 * which only exists inside the app's Babel pipeline. Reading the same files
 * from disk keeps the runner under test and its input identical to what ships.
 */
const sqlFor = (tag: string): string => readFileSync(join(MIGRATIONS_DIR, `${tag}.sql`), "utf8");

/** The migration whose data repair the retirement test exercises. */
const RETIREMENT_TAG = "0010_retire_legacy_expected_payments";
/** The migration whose token rewrite the mark test exercises. */
const MARK_SLOTS_TAG = "0012_matrix_color_slots";

// Derived, not hard-coded: the interruption must land inside the last migration whatever its size.
const statementCount = (tag: string): number => sqlFor(tag).split("--> statement-breakpoint").length;

let database: DatabaseSync;
/** How many journal entries the runner is allowed to see this time. */
let visibleEntries = journal.entries.length;
/** Fail after this many migration statements; the journal-table setup is excluded. */
let failAfterStatements: number | null = null;

vi.mock("../../src/kit/db/client", () => ({
  getSqliteAsync: async () => ({
    execAsync: async (sql: string) => {
      if (failAfterStatements != null && !sql.includes("__drizzle_migrations")) {
        if (failAfterStatements === 0) {
          failAfterStatements = null;
          throw new Error("injected migration interruption");
        }
        failAfterStatements -= 1;
      }
      database.exec(sql);
    },
    runAsync: async (sql: string, args: unknown[] = []) => { database.prepare(sql).run(...(args as never[])); },
    getFirstAsync: async (sql: string, args: unknown[] = []) => database.prepare(sql).get(...(args as never[])) ?? null,
    getAllAsync: async (sql: string, args: unknown[] = []) => database.prepare(sql).all(...(args as never[])),
  }),
  withTransaction: async (fn: () => Promise<unknown>) => {
    database.exec("BEGIN");
    try {
      const result = await fn();
      database.exec("COMMIT");
      return result;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  },
}));

vi.mock("../../src/db/migrations/migrations", () => ({
  default: {
    get journal() {
      return { ...journal, entries: journal.entries.slice(0, visibleEntries) };
    },
    migrations: Object.fromEntries(
      journal.entries.map((entry) => [`m${String(entry.idx).padStart(4, "0")}`, sqlFor(entry.tag)]),
    ),
  },
}));

const { migrateDb } = await import("../../src/kit/db/migrate");

/** Everything SQLite itself says the database is, order-independent. */
function schemaOf(db: DatabaseSync): string[] {
  return (db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL").all() as {
    type: string;
    name: string;
    sql: string;
  }[])
    .filter((row) => !row.name.startsWith("sqlite_"))
    .map((row) => `${row.type} ${row.name} :: ${row.sql.replace(/\s+/g, " ").trim()}`)
    .sort();
}

const appliedCount = (db: DatabaseSync): number =>
  (db.prepare("SELECT COUNT(*) AS count FROM __drizzle_migrations").get() as { count: number }).count;

const insertExpense = (id: string, amount: number, date: string): void => {
  database.prepare(
    `INSERT INTO transactions (id, user_id, type, amount_minor, currency, amount_try_minor, entry_date, effective_date, status, person_id, created_at, updated_at)
     VALUES (?, 'user-1', 'expense', ?, 'TRY', ?, ?, ?, 'realized', 'person-1', ?, ?)`,
  ).run(id, amount, amount, date, date, `${date}T00:00:00.000Z`, `${date}T00:00:00.000Z`);
};

describe("boot migration", () => {
  beforeEach(() => {
    database = new DatabaseSync(":memory:");
    visibleEntries = journal.entries.length;
    failAfterStatements = null;
  });

  it("lists migrations in the order the resume rule compares", () => {
    // Applied in `when` order, which is what the resume rule compares against.
    const times = journal.entries.map((entry) => entry.when);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it("keeps a meta snapshot for exactly the migrations that move the schema", () => {
    // `meta/NNNN_snapshot.json` is drizzle-kit's record of the schema AFTER a
    // migration, and `generate` diffs `schema.ts` against the newest one. A
    // data-only migration moves no schema, so drizzle writes no snapshot and
    // the previous one stays current — 0010 and 0012 are both pure `UPDATE`.
    //
    // This is asserted because the gap reads like a defect: `meta/` holds
    // fewer snapshots than the journal has entries, and an audit has already
    // raised that as a broken folder once. The rule is snapshot-iff-DDL, so
    // state it where it can fail rather than explaining it again in prose.
    for (const entry of journal.entries) {
      const movesSchema = /^\s*(CREATE|ALTER|DROP)\b/im.test(sqlFor(entry.tag));
      const snapshot = join(MIGRATIONS_DIR, "meta", `${String(entry.idx).padStart(4, "0")}_snapshot.json`);
      expect(existsSync(snapshot), `${entry.tag} ${movesSchema ? "moves" : "does not move"} the schema`).toBe(movesSchema);
    }
  });

  it("lands a half-migrated install on exactly the fresh schema", async () => {
    // Every intermediate version, not just the newest one: an install can have
    // stopped at any release.
    for (let stopped = 1; stopped < journal.entries.length; stopped += 1) {
      const fresh = new DatabaseSync(":memory:");
      const upgraded = new DatabaseSync(":memory:");

      database = fresh;
      visibleEntries = journal.entries.length;
      await migrateDb();

      database = upgraded;
      visibleEntries = stopped;
      await migrateDb();
      expect(appliedCount(upgraded), `stopped at ${stopped}`).toBe(stopped);

      visibleEntries = journal.entries.length;
      await migrateDb();

      expect(schemaOf(upgraded), `install stopped at migration ${stopped}`).toEqual(schemaOf(fresh));
      expect(appliedCount(upgraded)).toBe(journal.entries.length);
    }
  });

  it("carries an existing ledger through the upgrade", async () => {
    // The whole point. A schema that matches but loses the rows is worse than
    // one that fails loudly.
    visibleEntries = 1;
    await migrateDb();
    insertExpense("tx-1", 12345, "2026-01-15");

    visibleEntries = journal.entries.length;
    await migrateDb();

    const row = database.prepare("SELECT id, amount_try_minor, effective_date FROM transactions WHERE id = ?").get("tx-1");
    expect(row).toMatchObject({ id: "tx-1", amount_try_minor: 12345, effective_date: "2026-01-15" });
  });

  it("pulls a table again when an update gives it a column, and names the column until then", async () => {
    // A row pulled before its column existed holds the migration's empty value; sent whole, its next edit overwrote the other device's value.
    const added = journal.entries.findIndex((entry) => entry.tag.startsWith("0014_"));
    visibleEntries = added;
    await migrateDb();
    database.prepare("INSERT INTO sync_state (table_name, last_pulled_at) VALUES (?, ?)").run("transactions", "2026-09-01T00:00:00.000Z|x");
    database.prepare("INSERT INTO sync_state (table_name, last_pulled_at) VALUES (?, ?)").run("categories", "2026-09-01T00:00:00.000Z|y");

    visibleEntries = journal.entries.length;
    await migrateDb();

    const state = Object.fromEntries((database.prepare("SELECT table_name, last_pulled_at FROM sync_state").all() as { table_name: string; last_pulled_at: string }[])
      .map((row) => [row.table_name, row.last_pulled_at]));
    expect(state).toEqual({
      categories: "2026-09-01T00:00:00.000Z|y",
      "unpulled:balance_adjustments": JSON.stringify(["declared_minor"]),
      "unpulled:installment_plans": JSON.stringify(["closed_on", "original_installment_count"]),
      "unpulled:transactions": JSON.stringify(["refund_of_transaction_id"]),
    });
  });

  it("retires a legacy installment expected row without deleting its tombstone", async () => {
    // Pinned to the migration under test, not to "the last one".
    const retirement = journal.entries.findIndex((entry) => entry.tag === RETIREMENT_TAG);
    expect(retirement, `${RETIREMENT_TAG} is missing from the journal`).toBeGreaterThan(-1);
    visibleEntries = retirement;
    await migrateDb();
    database.prepare(
      `INSERT INTO expected_payments (
        id, user_id, created_at, updated_at, deleted_at, tombstone_version,
        direction, kind, ref_id, due_date, amount_minor, amount_is_estimated,
        currency, status, paid_at, auto_confirmed, transaction_id
      ) VALUES (?, ?, ?, ?, NULL, 0, 'out', 'installment', ?, ?, ?, 0, 'TRY', 'pending', NULL, 0, NULL)`,
    ).run(
      "legacy-expected",
      "user-1",
      "2026-08-10T00:00:00.000Z",
      "2026-08-10T00:00:00.000Z",
      "plan-1",
      "2026-08-15",
      10_000,
    );

    visibleEntries = retirement + 1;
    await migrateDb();

    expect(database.prepare(
      "SELECT deleted_at IS NOT NULL AS deleted, tombstone_version FROM expected_payments WHERE id = ?",
    ).get("legacy-expected")).toMatchObject({ deleted: 1, tombstone_version: 1 });
  });

  it("rolls back an interrupted migration and resumes it without losing the ledger", async () => {
    visibleEntries = journal.entries.length - 1;
    await migrateDb();
    insertExpense("tx-interrupted", 54321, "2026-02-15");
    const before = schemaOf(database);

    visibleEntries = journal.entries.length;
    // Interrupt the final statement of the final migration, whatever shape it
    // has: a multi-statement migration proves a partial application is rolled
    // back, and a single-statement one proves the entry is not recorded.
    const lastTag = journal.entries.at(-1)!.tag;
    failAfterStatements = statementCount(lastTag) - 1;
    await expect(migrateDb()).rejects.toThrow("injected migration interruption");
    expect(appliedCount(database)).toBe(journal.entries.length - 1);
    expect(schemaOf(database)).toEqual(before);

    await migrateDb();
    expect(appliedCount(database)).toBe(journal.entries.length);
    expect(database.prepare("SELECT amount_try_minor FROM transactions WHERE id = ?").get("tx-interrupted"))
      .toEqual({ amount_try_minor: 54321 });
  });

  /**
   * A mark the owner made is invisible once its token stops resolving, so the
   * rename of the five meaning-named slots has to rewrite what is already
   * stored rather than leave it to be filtered out on read.
   */
  it("carries every retired mark slot onto its hue", async () => {
    const slots = journal.entries.findIndex((entry) => entry.tag === MARK_SLOTS_TAG);
    expect(slots, `${MARK_SLOTS_TAG} must be in the journal`).toBeGreaterThan(0);
    visibleEntries = slots;
    await migrateDb();

    const legacy = [
      ["m-critical", "critical", "red"],
      ["m-warning", "warning", "orange"],
      ["m-neutral", "neutral", "yellow"],
      ["m-info", "info", "yellow"],
      ["m-success", "success", "green"],
    ] as const;
    for (const [id, token] of legacy) {
      database.prepare(
        `INSERT INTO matrix_colors (id, user_id, scope, item_key, month, token, created_at, updated_at)
         VALUES (?, 'user-1', 'cell', 'cat-1', '2026-08', ?, '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z')`,
      ).run(id, token);
    }

    visibleEntries = slots + 1;
    await migrateDb();

    for (const [id, , expected] of legacy) {
      expect(
        database.prepare("SELECT token, updated_at FROM matrix_colors WHERE id = ?").get(id),
        `${id} keeps its mark`,
      ).toEqual({ token: expected, updated_at: "2026-08-01T00:00:00.000Z" });
    }
  });

  it("applies nothing on a second boot", async () => {
    await migrateDb();
    const before = schemaOf(database);
    await migrateDb();
    expect(appliedCount(database)).toBe(journal.entries.length);
    expect(schemaOf(database)).toEqual(before);
    for (const table of ["transactions", "categories", "persons", "settings", "outbox", "sync_dead_letters", "investment_operations"]) {
      expect(before.some((entry) => entry.startsWith(`table ${table} ::`)), table).toBe(true);
    }
  });
});

describe("outbox lookup indexes", () => {
  function indexedOutbox(): DatabaseSync {
    const db = new DatabaseSync(":memory:");
    db.exec(`CREATE TABLE outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      table_name TEXT NOT NULL,
      row_id TEXT NOT NULL,
      op TEXT NOT NULL DEFAULT 'upsert',
      payload TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    )`);
    for (const statement of sqlFor("0006_odd_darwin").split("--> statement-breakpoint")) {
      if (statement.trim()) db.exec(statement);
    }
    return db;
  }

  const indexColumns = (db: DatabaseSync, name: string): string[] =>
    (db.prepare(`PRAGMA index_info(${name})`).all() as { name: string }[]).map((column) => column.name);

  it("ships indexes matching both sync-engine lookup patterns", () => {
    const db = indexedOutbox();

    expect(indexColumns(db, "idx_outbox_table_id")).toEqual(["table_name", "id"]);
    expect(indexColumns(db, "idx_outbox_table_row_id_id")).toEqual(["table_name", "row_id", "id"]);
  });

  it("uses the indexes for batch selection and acknowledgement checks", () => {
    const db = indexedOutbox();
    const batchPlan = db
      .prepare("EXPLAIN QUERY PLAN SELECT id, payload, row_id FROM outbox WHERE table_name = ? ORDER BY id ASC LIMIT 200")
      .all("transactions") as { detail: string }[];
    const acknowledgementPlan = db
      .prepare("EXPLAIN QUERY PLAN SELECT id FROM outbox WHERE table_name = ? AND row_id = ? ORDER BY id DESC LIMIT 1")
      .all("transactions", "row-1") as { detail: string }[];

    expect(batchPlan.map((step) => step.detail).join("\n")).toContain("idx_outbox_table_id");
    expect(acknowledgementPlan.map((step) => step.detail).join("\n")).toContain("idx_outbox_table_row_id_id");
  });
});
