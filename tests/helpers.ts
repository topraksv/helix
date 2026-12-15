import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { countsTowardBalance } from "../src/domain/balance";
import type { ISODate } from "../src/domain/calendar";
import { signedBalanceEffect } from "../src/domain/transactions";
import type { AdjustmentLike, TxLike } from "../src/domain/types";

/**
 * Today's balance in one pass: the opening plus every counted row and every
 * adjustment dated today or earlier.
 *
 * A second, deliberately naive path to the ledger chain's figure, for suites that hold the two against each other. `openingBalanceMinor` must be the balance at the anchor `resolveLedgerAnchor` returned: this sums with no month window.
 */
export function directBalance(input: {
  openingBalanceMinor: number;
  transactions: TxLike[];
  adjustments: AdjustmentLike[];
  today: ISODate;
}): number {
  let balance = input.openingBalanceMinor;
  for (const transaction of input.transactions) {
    if (countsTowardBalance(transaction, input.today)) balance += signedBalanceEffect(transaction);
  }
  for (const adjustment of input.adjustments) {
    if (adjustment.date <= input.today) balance += adjustment.amountMinor;
  }
  return balance;
}

let txCounter = 0;

/** Build a TxLike with sensible defaults; amounts in minor units (kuruş). */
export function tx(overrides: Partial<TxLike> & Pick<TxLike, "type" | "amountTryMinor" | "effectiveDate">): TxLike {
  return {
    id: `tx-${++txCounter}`,
    purchaseDate: null,
    status: "realized",
    categoryId: null,
    categoryKind: null,
    paymentSourceId: null,
    personIsSelf: true,
    installmentPlanId: null,
    cardStatementId: null,
    subscriptionId: null,
    isAggregate: false,
    ...overrides,
  };
}

/** "18.822,92" → 1882292 (test readability for Excel golden values). */
export function tl(s: string): number {
  const [intPart, frac = "00"] = s.replace(/\./g, "").split(",");
  if (intPart == null) throw new Error(`Invalid test amount: ${s}`);
  const sign = intPart.startsWith("-") ? -1 : 1;
  return sign * (Math.abs(Number(intPart)) * 100 + Number((frac + "00").slice(0, 2)));
}

export function required<T>(value: T | undefined | null, context = "required test value"): T {
  if (value == null) throw new Error(`Missing ${context}`);
  return value;
}

/**
 * The `src/kit/db/client` surface, backed by a real `node:sqlite` database.
 *
 * Suites that intercept SQL, count acquisitions or simulate a migration failure keep their own adapter.
 *
 * `db` is a getter, not a database: the file is created in `beforeEach`, long
 * after the hoisted `vi.mock` factory that calls this has run. `onAcquire` is
 * for the two suites that assert how OFTEN the driver is reached, which is how
 * they prove a repository call does not re-open the database per row.
 */
export function sqliteClientMock(db: () => DatabaseSync, onAcquire?: () => void) {
  return {
    getSqliteAsync: async () => {
      onAcquire?.();
      return {
        getFirstAsync: async (sql: string, args: unknown[] = []) =>
          db().prepare(sql).get(...(args as never[])) ?? null,
        getAllAsync: async (sql: string, args: unknown[] = []) => db().prepare(sql).all(...(args as never[])),
        runAsync: async (sql: string, args: unknown[] = []) => ({
          changes: Number(db().prepare(sql).run(...(args as never[])).changes),
        }),
        execAsync: async (sql: string) => void db().exec(sql),
      };
    },
    withTransaction: async (task: () => Promise<void>) => {
      db().exec("BEGIN");
      try {
        await task();
        db().exec("COMMIT");
      } catch (error) {
        db().exec("ROLLBACK");
        throw error;
      }
    },
  };
}

/** The `naturalKeys` of `db/ids` as a mock: `name<sep>part<sep>part`, so a test can name the id a repository derives. */
export const naturalKeysProxy = (sep = "|") =>
  new Proxy({}, { get: (_t, p) => (...parts: unknown[]) => `${String(p)}${sep}${parts.join(sep)}` });

/**
 * Every migration statement, in order, ready to `exec` into a fresh database.
 *
 * Read once at module load: migrations do not change between tests.
 */
export const migrationStatements: string[] = (() => {
  const dir = join(process.cwd(), "src/db/migrations");
  return readdirSync(dir)
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort()
    .flatMap((name) => readFileSync(join(dir, name), "utf8").split("--> statement-breakpoint"))
    .map((statement) => statement.trim())
    .filter(Boolean);
})();

/** A fresh in-memory database with every migration applied, for the family's shared suites. */
export function migratedDatabase(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  for (const statement of migrationStatements) db.exec(statement);
  return db;
}

/** What a row needs beyond its own columns to be written here: whose it is. */
export const OWNER: Record<string, unknown> = { userId: "user-1" };

/** expo-crypto's digest on Node's, for `vi.mock("expo-crypto", …)`. */
export const expoCryptoMock = {
  CryptoDigestAlgorithm: { SHA256: "SHA256" },
  digestStringAsync: async (_algorithm: string, value: string) => createHash("sha256").update(value).digest("hex"),
};
