/**
 * Stateful repository oracle.
 *
 * Unit examples prove individual formulas. This test instead drives the real
 * repository and write layer through one long SQLite journal, then compares
 * every intermediate state with deliberately small arithmetic kept in this
 * file. The oracle does not import the ledger, card-cycle or investment math.
 */
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addInvestmentOperation,
  addTransaction,
  createCategory,
  createPerson,
  deleteInvestmentOperation,
  updateInvestmentOperation,
  deleteTransaction,
  removeInvestmentProductHistory,
  restoreInvestmentOperation,
  restoreTransaction,
  saveInvestmentProduct,
  setupInvestments,
  upsertPaymentSource,
} from "../../src/data/repo";
import { projectInvestmentState } from "../../src/domain/investment-projection";
import { migrationStatements } from "../helpers";

const harness = vi.hoisted(() => ({
  db: null as DatabaseSync | null,
  nextId: 0,
}));

// `reset.ts` records a tidy-up it could not finish, and the recorder reaches
// the device store. Stubbed like the rate services beside it.
vi.mock("../../src/services/logger", () => ({ devWarning: vi.fn(), devError: vi.fn() }));
vi.mock("../../src/kit/sync/supabase", () => ({ getSupabase: () => null }));
vi.mock("../../src/kit/db/client", async () => (await import("../helpers")).sqliteClientMock(() => harness.db!));
vi.mock("../../src/db/ids", () => ({
  newId: () => `model-${String(++harness.nextId).padStart(4, "0")}`,
  deterministicId: async (key: string) => `det:${key}`,
  naturalKeys: new Proxy(
    {},
    {
      get:
        (_target, property) =>
        (...parts: unknown[]) =>
          `${String(property)}|${parts.join("|")}`,
    },
  ),
}));
vi.mock("../../src/services/fx-fetch", () => ({ lookupRate: vi.fn() }));
vi.mock("../../src/services/markets", () => ({ marketSellRateTry: vi.fn() }));
vi.mock("../../src/sync/engine", () => ({ scheduleSync: vi.fn() }));

const USER = "model-user";
const TODAY = "2026-08-09";
// Stryker re-runs this test once per covered mutant; one journal covers the same statements.
const JOURNAL_SEEDS = process.env.STRYKER_MUTATOR_WORKER ? 1 : 100;

interface ModelTransaction {
  id: string;
  type: "expense" | "income" | "transfer";
  amount: number;
  categoryId: string;
  paymentSourceId: string | null;
  purchaseDate: string | null;
  effectiveDate: string;
  cardStatementId: string | null;
  deleted: boolean;
}

interface ModelOperation {
  id: string;
  kind: "buy" | "sell";
  date: string;
  quantity: number;
  total: number;
  deleted: boolean;
}

const pad = (value: number) => String(value).padStart(2, "0");

function addMonth(year: number, month: number): [number, number] {
  return month === 12 ? [year + 1, 1] : [year, month + 1];
}

function cardDates(purchaseDate: string): {
  period: string;
  statement: string;
  due: string;
} {
  const [yearRaw, monthRaw, dayRaw] = purchaseDate.split("-").map(Number);
  let year = yearRaw!;
  let month = monthRaw!;
  if (dayRaw! > 25) [year, month] = addMonth(year, month);
  const [dueYear, dueMonth] = addMonth(year, month);
  return {
    period: `${year}-${pad(month)}`,
    statement: `${year}-${pad(month)}-25`,
    due: `${dueYear}-${pad(dueMonth)}-05`,
  };
}

function roundedRatio(
  total: number,
  numerator: number,
  denominator: number,
): number {
  return Math.floor((2 * total * numerator + denominator) / (2 * denominator));
}

function seededValue(seed: number, index: number, span: number): number {
  return (
    ((Math.imul(seed + 1, 1_664_525) + Math.imul(index + 1, 1_013_904_223)) >>>
      0) %
    span
  );
}

function walletOracle(
  openingCash: number,
  transactions: ModelTransaction[],
  operations: ModelOperation[],
) {
  let cash =
    openingCash +
    transactions
      .filter((row) => !row.deleted && row.type === "transfer")
      .reduce((sum, row) => sum + row.amount, 0);
  let quantity = 0;
  let cost = 0;
  let realized = 0;
  const saleResults = new Map<
    string,
    { costBasisMinor: number; realizedProfitLossMinor: number }
  >();
  const active = operations
    .filter((row) => !row.deleted)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  for (const operation of active) {
    if (operation.kind === "buy") {
      cash -= operation.total;
      quantity += operation.quantity;
      cost += operation.total;
      continue;
    }
    const costBasis =
      operation.quantity === quantity
        ? cost
        : roundedRatio(cost, operation.quantity, quantity);
    const result = operation.total - costBasis;
    cash += operation.total;
    quantity -= operation.quantity;
    cost -= costBasis;
    realized += result;
    saleResults.set(operation.id, {
      costBasisMinor: costBasis,
      realizedProfitLossMinor: result,
    });
  }
  return {
    cash,
    quantity,
    cost,
    averageCost: quantity === 0 ? null : roundedRatio(cost, 1, quantity),
    realized,
    saleResults,
  };
}

function freshDatabase(): void {
  harness.db?.close();
  harness.nextId = 0;
  harness.db = new DatabaseSync(":memory:");
  for (const statement of migrationStatements) harness.db.exec(statement);
}

describe("repository model oracle", () => {
  beforeEach(() => {
    freshDatabase();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(`${TODAY}T12:00:00.000Z`));
  });

  afterAll(() => {
    harness.db?.close();
    vi.useRealTimers();
  });

  it(`matches balances, category totals, card cycles and investment wallet for ${JOURNAL_SEEDS} seeded 50-step journals`, async () => {
    for (let seed = 0; seed < JOURNAL_SEEDS; seed += 1) {
      freshDatabase();

      const personId = await createPerson(USER, "Ben");
      const expenseCategoryId = await createCategory(USER, {
        name: "Market",
        kind: "expense",
        isTransfer: false,
        sortOrder: 0,
      });
      const incomeCategoryId = await createCategory(USER, {
        name: "Maaş",
        kind: "income",
        isTransfer: false,
        sortOrder: 1,
      });
      const transferCategoryId = await createCategory(USER, {
        name: "Yatırım",
        kind: "expense",
        isTransfer: true,
        sortOrder: 2,
      });
      const cardId = await upsertPaymentSource(USER, {
        name: "Model Kart",
        type: "credit_card",
        personId,
        statementDay: 25,
        dueDay: 5,
      });
      const openingCash = 2_000_000;
      await setupInvestments(USER, {
        startedOn: "2026-01-01",
        openingCashMinor: openingCash,
      });
      const productId = await saveInvestmentProduct(USER, {
        assetType: "equity",
        name: "SASA",
      });

      const transactions: ModelTransaction[] = [];
      const operations: ModelOperation[] = [];
      const snapshots = new Map<string, Record<string, unknown>>();
      const operationSnapshots = new Map<string, Record<string, unknown>>();
      const journal: string[] = [];
      let mutationCount = 0;

      const assertState = async (step: string) => {
        const rows = harness
          .db!.prepare(
            `SELECT id, type, amount_try_minor, category_id, payment_source_id, purchase_date,
                effective_date, card_statement_id, deleted_at
         FROM transactions WHERE user_id = ? ORDER BY id`,
          )
          .all(USER) as Record<string, unknown>[];
        expect(rows, `${step}: transaction count`).toHaveLength(
          transactions.length,
        );
        for (const expected of transactions) {
          const actual = rows.find((row) => row.id === expected.id);
          expect(actual, `${step}: ${expected.id}`).toMatchObject({
            type: expected.type,
            amount_try_minor: expected.amount,
            category_id: expected.categoryId,
            payment_source_id: expected.paymentSourceId,
            purchase_date: expected.purchaseDate,
            effective_date: expected.effectiveDate,
            card_statement_id: expected.cardStatementId,
            deleted_at: expected.deleted ? expect.any(String) : null,
          });
        }

        const liveActual = rows.filter((row) => row.deleted_at == null);
        const actualBalance = liveActual.reduce(
          (sum, row) =>
            sum +
            (row.type === "income"
              ? Number(row.amount_try_minor)
              : -Number(row.amount_try_minor)),
          0,
        );
        const expectedBalance = transactions
          .filter((row) => !row.deleted)
          .reduce(
            (sum, row) =>
              sum + (row.type === "income" ? row.amount : -row.amount),
            0,
          );
        expect(actualBalance, `${step}: balance`).toBe(expectedBalance);

        const categoryTotals = <T>(
          source: readonly T[],
          categoryOf: (row: T) => string,
          amountOf: (row: T) => number,
        ) => {
          const totals = new Map<string, number>();
          for (const row of source) {
            const category = categoryOf(row);
            const amount = amountOf(row);
            totals.set(category, (totals.get(category) ?? 0) + amount);
          }
          return [...totals].sort(([a], [b]) => a.localeCompare(b));
        };
        expect(
          categoryTotals(
            liveActual,
            (row) => String(row.category_id),
            (row) => Number(row.amount_try_minor),
          ),
          `${step}: category totals`,
        ).toEqual(
          categoryTotals(
            transactions.filter((row) => !row.deleted),
            (row) => row.categoryId,
            (row) => row.amount,
          ),
        );

        for (const transaction of transactions.filter(
          (row) => row.paymentSourceId === cardId,
        )) {
          const dates = cardDates(transaction.purchaseDate!);
          const statement = harness
            .db!.prepare(
              "SELECT period_month, statement_date, due_date FROM credit_card_statements WHERE id = ?",
            )
            .get(transaction.cardStatementId!) as Record<string, unknown>;
          expect(statement, `${step}: card ${transaction.id}`).toMatchObject({
            period_month: dates.period,
            statement_date: dates.statement,
            due_date: dates.due,
          });
        }

        const profile = harness
          .db!.prepare(
            "SELECT started_on, opening_cash_minor FROM investment_profiles WHERE user_id = ? AND deleted_at IS NULL",
          )
          .get(USER) as Record<string, unknown>;
        const productRows = harness
          .db!.prepare(
            "SELECT id, asset_type, name FROM investment_products WHERE user_id = ? AND deleted_at IS NULL",
          )
          .all(USER) as Record<string, unknown>[];
        const operationRows = harness
          .db!.prepare(
            `SELECT id, product_id, kind, operation_date, quantity, unit_price_minor, total_minor,
                cost_basis_minor, realized_profit_loss_minor
         FROM investment_operations WHERE user_id = ? AND deleted_at IS NULL ORDER BY operation_date, id`,
          )
          .all(USER) as Record<string, unknown>[];
        const categoryRows = harness
          .db!.prepare(
            "SELECT id, is_transfer FROM categories WHERE user_id = ? AND deleted_at IS NULL",
          )
          .all(USER) as Record<string, unknown>[];
        const actualWallet = projectInvestmentState(
          {
            startedOn: String(profile.started_on),
            openingCashMinor: Number(profile.opening_cash_minor),
          },
          productRows.map((row) => ({
            id: String(row.id),
            assetType: row.asset_type as "equity",
            name: String(row.name),
          })),
          operationRows.map((row) => ({
            id: String(row.id),
            productId: String(row.product_id),
            kind: row.kind as "buy" | "sell",
            operationDate: String(row.operation_date),
            quantity: row.quantity == null ? null : String(row.quantity),
            unitPriceMinor:
              row.unit_price_minor == null
                ? null
                : Number(row.unit_price_minor),
            totalMinor: Number(row.total_minor),
          })),
          liveActual.map((row) => ({
            id: String(row.id),
            type: String(row.type),
            status: "realized",
            deletedAt: null,
            effectiveDate: String(row.effective_date),
            categoryId: String(row.category_id),
            amountTryMinor: Number(row.amount_try_minor),
            personIsSelf: true,
          })),
          categoryRows.map((row) => ({
            id: String(row.id),
            isTransfer: Boolean(row.is_transfer),
          })),
        );
        const expectedWallet = walletOracle(
          openingCash,
          transactions,
          operations,
        );
        expect(actualWallet, `${step}: wallet`).toMatchObject({
          cashMinor: expectedWallet.cash,
          investedCostMinor: expectedWallet.cost,
          realizedProfitLossMinor: expectedWallet.realized,
        });
        expect(actualWallet.products[0], `${step}: holding`).toMatchObject({
          id: productId,
          quantity: String(expectedWallet.quantity),
          costMinor: expectedWallet.cost,
          averageCostMinor: expectedWallet.averageCost,
          realizedProfitLossMinor: expectedWallet.realized,
        });
        for (const [id, result] of expectedWallet.saleResults) {
          expect(
            operationRows.find((row) => row.id === id),
            `${step}: sale cache ${id}`,
          ).toMatchObject({
            cost_basis_minor: result.costBasisMinor,
            realized_profit_loss_minor: result.realizedProfitLossMinor,
          });
        }
      };

      const checkpoint = async (step: string) => {
        journal.push(step);
        mutationCount += 1;
        try {
          await assertState(`seed ${seed}: ${step}`);
        } catch (error) {
          throw new Error(
            `seed ${seed}; minimal failing prefix (${journal.length} mutations): ${journal.join(" -> ")}`,
            { cause: error },
          );
        }
      };

      for (let index = 0; index < 26; index += 1) {
        const kind = (index + seed) % 4;
        const type = (["expense", "income", "expense", "transfer"] as const)[
          kind
        ]!;
        const categoryId = [
          expenseCategoryId,
          incomeCategoryId,
          expenseCategoryId,
          transferCategoryId,
        ][kind]!;
        const paymentSourceId = kind === 2 ? cardId : null;
        const purchaseDate = `2026-${pad(1 + Math.floor(index / 8))}-${pad(3 + seededValue(seed, index, 26))}`;
        const amount = 1_000 + index * 137 + seededValue(seed, index, 500);
        const id = await addTransaction(USER, {
          type,
          amountMinor: amount,
          currency: "TRY",
          fxRate: null,
          amountTryMinor: amount,
          effectiveDate: purchaseDate as `${number}-${number}-${number}`,
          categoryId,
          paymentSourceId,
          personId,
          note: `model-${index}`,
        });
        const dates = paymentSourceId ? cardDates(purchaseDate) : null;
        const row = harness
          .db!.prepare(
            "SELECT card_statement_id FROM transactions WHERE id = ?",
          )
          .get(id) as Record<string, unknown>;
        transactions.push({
          id,
          type,
          amount,
          categoryId,
          paymentSourceId,
          purchaseDate: dates ? purchaseDate : null,
          effectiveDate: dates?.due ?? purchaseDate,
          cardStatementId: dates ? String(row.card_statement_id) : null,
          deleted: false,
        });
        await checkpoint(`transaction add ${index + 1}`);
      }

      for (const index of [2, 7, 13, 19]) {
        const model = transactions[index]!;
        const snapshot = await deleteTransaction(USER, model.id);
        snapshots.set(model.id, snapshot!);
        model.deleted = true;
        await checkpoint(`transaction delete ${index}`);
      }
      for (const index of [7, 19]) {
        const model = transactions[index]!;
        await restoreTransaction(USER, snapshots.get(model.id)!);
        model.deleted = false;
        await checkpoint(`transaction restore ${index}`);
      }

      for (let index = 0; index < 16; index += 1) {
        const sell = index % 3 === 2;
        const quantity = sell ? 1 : 2 + seededValue(seed, index, 2);
        const unitPrice =
          (sell ? 18_000 + index * 100 : 10_000 + index * 125) +
          seededValue(seed, index, 500);
        const total = quantity * unitPrice;
        const id = await addInvestmentOperation(USER, {
          productId,
          kind: sell ? "sell" : "buy",
          operationDate:
            `2026-04-${pad(index + 1)}` as `${number}-${number}-${number}`,
          quantity: String(quantity),
          unitPriceMinor: unitPrice,
          totalMinor: total,
        });
        operations.push({
          id,
          kind: sell ? "sell" : "buy",
          date: `2026-04-${pad(index + 1)}`,
          quantity,
          total,
          deleted: false,
        });
        await checkpoint(`investment operation ${index + 1}`);
      }

      const sale = operations.find((operation) => operation.kind === "sell")!;
      const operationSnapshot = await deleteInvestmentOperation(USER, sale.id);
      operationSnapshots.set(sale.id, operationSnapshot!);
      sale.deleted = true;
      await checkpoint("investment sale delete");
      await restoreInvestmentOperation(USER, operationSnapshots.get(sale.id)!);
      sale.deleted = false;
      await checkpoint("investment sale restore");
      expect(mutationCount, `seed ${seed}: mutation count`).toBe(50);
    }
  }, 60_000);

  it("removes a mistaken product journal and its explicitly selected ledger refund atomically", async () => {

    const personId = await createPerson(USER, "Ben");
    const transferCategoryId = await createCategory(USER, {
      name: "Yatırım",
      kind: "expense",
      isTransfer: true,
      sortOrder: 0,
    });

    await setupInvestments(USER, { startedOn: "2026-01-01", openingCashMinor: 10_000_000 });
    await expect(setupInvestments(USER, { startedOn: "2026-01-01", openingCashMinor: 0 })).rejects.toMatchObject({
      name: "InvestmentDomainError",
      code: "invalid_operation",
    });
    expect(harness.db!.prepare(
      "SELECT COUNT(*) AS count, opening_cash_minor FROM investment_profiles WHERE user_id = ? AND deleted_at IS NULL",
    ).get(USER)).toMatchObject({ count: 1, opening_cash_minor: 10_000_000 });

    const productId = await saveInvestmentProduct(USER, { assetType: "equity", name: "Yanlış ürün" });
    const existingId = await addInvestmentOperation(USER, {
      productId,
      kind: "existing",
      operationDate: "2026-01-02",
      quantity: "2",
      unitPriceMinor: 10_000_000,
      totalMinor: 20_000_000,
    });
    const unrelatedTransferId = await addTransaction(USER, {
      type: "transfer",
      amountMinor: -1_000_000,
      currency: "TRY",
      fxRate: null,
      amountTryMinor: -1_000_000,
      effectiveDate: "2026-01-02",
      categoryId: transferCategoryId,
      paymentSourceId: null,
      personId,
      note: null,
    });
    // Insert the later sale first. SQL row order is not chronology, and an
    // earlier refund must remain selectable when a later sale is written first.
    const laterSaleId = await addInvestmentOperation(USER, {
      productId,
      kind: "sell",
      operationDate: "2026-01-05",
      quantity: "1",
      unitPriceMinor: 10_000_000,
      totalMinor: 10_000_000,
    });
    const refundId = await addTransaction(USER, {
      type: "transfer",
      amountMinor: -10_000_000,
      currency: "TRY",
      fxRate: null,
      amountTryMinor: -10_000_000,
      effectiveDate: "2026-01-04",
      categoryId: transferCategoryId,
      paymentSourceId: null,
      personId,
      note: null,
    });
    const earliestSaleId = await addInvestmentOperation(USER, {
      productId,
      kind: "sell",
      operationDate: "2026-01-03",
      quantity: "1",
      unitPriceMinor: 10_000_000,
      totalMinor: 10_000_000,
    });

    await expect(removeInvestmentProductHistory(USER, productId, [])).rejects.toMatchObject({
      name: "InvestmentDomainError",
      code: "insufficient_cash",
    });
    expect(harness.db!.prepare(
      "SELECT deleted_at FROM investment_products WHERE id = ?",
    ).get(productId)).toMatchObject({ deleted_at: null });
    expect(harness.db!.prepare(
      "SELECT deleted_at FROM transactions WHERE id = ?",
    ).get(refundId)).toMatchObject({ deleted_at: null });

    await expect(removeInvestmentProductHistory(USER, productId, ["not-a-refund"])).rejects.toMatchObject({
      name: "InvestmentDomainError",
      code: "invalid_operation",
    });
    await expect(removeInvestmentProductHistory(USER, productId, [unrelatedTransferId])).rejects.toMatchObject({
      name: "InvestmentDomainError",
      code: "invalid_operation",
    });
    await expect(removeInvestmentProductHistory(USER, productId, [refundId])).resolves.toBe(true);
    expect(harness.db!.prepare(
      "SELECT deleted_at FROM investment_products WHERE id = ?",
    ).get(productId)?.deleted_at).toEqual(expect.any(String));
    expect(harness.db!.prepare(
      "SELECT COUNT(*) AS count FROM investment_operations WHERE product_id = ? AND deleted_at IS NULL",
    ).get(productId)).toMatchObject({ count: 0 });
    expect(harness.db!.prepare(
      "SELECT deleted_at FROM transactions WHERE id = ?",
    ).get(refundId)?.deleted_at).toEqual(expect.any(String));
    expect(harness.db!.prepare(
      "SELECT deleted_at FROM transactions WHERE id = ?",
    ).get(unrelatedTransferId)).toMatchObject({ deleted_at: null });
    expect(harness.db!.prepare(
      "SELECT COUNT(*) AS count FROM investment_operations WHERE id IN (?, ?, ?) AND deleted_at IS NOT NULL",
    ).get(existingId, laterSaleId, earliestSaleId)).toMatchObject({ count: 3 });
  });

  it("rewrites an operation in place and keeps the import key that identifies it", async () => {

    await createPerson(USER, "Ben");
    await setupInvestments(USER, { startedOn: "2026-01-01", openingCashMinor: 10_000_000 });
    const productId = await saveInvestmentProduct(USER, { assetType: "equity", name: "Hisse" });
    const operationId = await addInvestmentOperation(USER, {
      productId,
      kind: "buy",
      operationDate: "2026-01-02",
      quantity: "2",
      unitPriceMinor: 1_000_000,
      totalMinor: 2_000_000,
    });

    // A mistyped quantity is corrected in place rather than deleted and
    // re-entered, so the operation keeps its identity in the journal.
    await updateInvestmentOperation(USER, operationId, {
      productId,
      kind: "buy",
      operationDate: "2026-01-03",
      quantity: "3",
      unitPriceMinor: 1_000_000,
      totalMinor: 3_000_000,
    });

    expect(harness.db!.prepare(
      "SELECT quantity, total_minor, operation_date, import_key FROM investment_operations WHERE id = ?",
    ).get(operationId)).toMatchObject({
      quantity: "3",
      total_minor: 3_000_000,
      operation_date: "2026-01-03",
      import_key: null,
    });
    // Rewriting must not leave a second row behind.
    expect(harness.db!.prepare(
      "SELECT COUNT(*) AS count FROM investment_operations WHERE user_id = ? AND deleted_at IS NULL",
    ).get(USER)).toMatchObject({ count: 1 });
  });

  it("records a contribution that has an amount but no quantity", async () => {
    // A pension contribution buys no countable units -- the owner knows only
    // what left the bank. Requiring a quantity would make the flow unusable.

    await createPerson(USER, "Ben");
    await setupInvestments(USER, { startedOn: "2026-01-01", openingCashMinor: 10_000_000 });
    // Re-running setup with the SAME facts is a no-op, not a conflict: the
    // onboarding screen can be reopened without the owner losing the wallet.
    await expect(setupInvestments(USER, { startedOn: "2026-01-01", openingCashMinor: 10_000_000 }))
      .resolves.toBeUndefined();
    const productId = await saveInvestmentProduct(USER, { assetType: "pension", name: "BES" });

    const id = await addInvestmentOperation(USER, {
      productId,
      kind: "contribution",
      operationDate: "2026-01-02",
      quantity: null,
      unitPriceMinor: null,
      totalMinor: 500_000,
    });

    expect(harness.db!.prepare(
      "SELECT quantity, unit_price_minor, total_minor FROM investment_operations WHERE id = ?",
    ).get(id)).toMatchObject({ quantity: null, unit_price_minor: null, total_minor: 500_000 });

    // A contribution is paid into the wallet like a purchase, so ledger money may fund it but not leave with it.
    const selfId = String((harness.db!.prepare("SELECT id FROM persons WHERE user_id = ? AND is_self = 1").get(USER) as { id: string }).id);
    const contribution = { productId, kind: "contribution" as const, operationDate: "2026-01-03" as const, quantity: null, unitPriceMinor: null, totalMinor: 100_000 };
    const funding = { amountMinor: 100_000, categoryId: null, categoryName: "Yatırım", personId: selfId };
    await expect(addInvestmentOperation(USER, contribution, { ...funding, amountMinor: -100_000 })).rejects.toMatchObject({ code: "invalid_operation" });
    await addInvestmentOperation(USER, contribution, funding);
    expect(harness.db!.prepare("SELECT amount_minor FROM transactions WHERE user_id = ? AND type = 'transfer'").all(USER)).toEqual([{ amount_minor: 100_000 }]);

    // The owner renamed that item and made it an ordinary expense: the next funding opens its own item and leaves theirs alone.
    harness.db!.prepare("UPDATE categories SET name = 'Birikim', is_transfer = 0 WHERE user_id = ? AND name = 'Yatırım'").run(USER);
    await addInvestmentOperation(USER, contribution, funding);
    expect(harness.db!.prepare("SELECT name, is_transfer FROM categories WHERE user_id = ? AND name IN ('Birikim', 'Yatırım') ORDER BY name").all(USER))
      .toEqual([{ name: "Birikim", is_transfer: 0 }, { name: "Yatırım", is_transfer: 1 }]);

    // A negative contribution is money leaving in the wrong direction.
    await expect(addInvestmentOperation(USER, {
      productId,
      kind: "contribution",
      operationDate: "2026-01-03",
      quantity: null,
      unitPriceMinor: null,
      totalMinor: -1,
    })).rejects.toMatchObject({ name: "InvestmentDomainError" });
  });

  it("funds a purchase and banks a sale through the ledger in the same write", async () => {
    const selfId = await createPerson(USER, "Ben");
    const watchedId = await createPerson(USER, "Annem");
    const funding = { amountMinor: 425_000, categoryId: null, categoryName: "Yatırım", personId: selfId };
    // No wallet yet: there is no first day to date the money on.
    await expect(addInvestmentOperation(USER, { productId: "none", kind: "buy", operationDate: "2026-08-01", quantity: "1", unitPriceMinor: 425_000 }, funding))
      .rejects.toMatchObject({ code: "invalid_operation" });
    const marketId = await createCategory(USER, { name: "Market", kind: "expense", isTransfer: false, sortOrder: 3 });
    await setupInvestments(USER, { startedOn: "2026-08-05", openingCashMinor: 0 });
    const productId = await saveInvestmentProduct(USER, { assetType: "metal", name: "Gram Altın" });
    const buy = { productId, kind: "buy" as const, operationDate: "2026-08-01" as const, quantity: "1", unitPriceMinor: 425_000 };
    const transfers = () => harness.db!.prepare(
      "SELECT t.amount_minor, t.effective_date, t.status, t.currency, t.is_aggregate, t.origin, c.name, c.is_transfer, c.is_column, c.icon, c.sort_order FROM transactions t JOIN categories c ON c.id = t.category_id WHERE t.user_id = ? AND t.deleted_at IS NULL ORDER BY t.amount_minor DESC",
    ).all(USER);

    await expect(addInvestmentOperation(USER, buy)).rejects.toMatchObject({ code: "insufficient_cash" });
    // Each refusal leaves nothing behind: the transfer is written with the operation or not at all.
    await expect(addInvestmentOperation(USER, buy, { ...funding, personId: "nobody" })).rejects.toMatchObject({ code: "invalid_operation" });
    await expect(addInvestmentOperation(USER, buy, { ...funding, categoryId: marketId })).rejects.toMatchObject({ code: "invalid_operation" });
    await expect(addInvestmentOperation(USER, buy, { ...funding, categoryId: "missing" })).rejects.toMatchObject({ code: "invalid_operation" });
    await expect(addInvestmentOperation(USER, buy, { ...funding, amountMinor: 424_999 })).rejects.toMatchObject({ code: "insufficient_cash" });
    await expect(addInvestmentOperation(USER, buy, { ...funding, personId: watchedId })).rejects.toMatchObject({ code: "invalid_operation" });
    await expect(addInvestmentOperation(USER, buy, { ...funding, amountMinor: -425_000 })).rejects.toMatchObject({ code: "invalid_operation" });
    await expect(addInvestmentOperation(USER, { ...buy, kind: "existing" }, funding)).rejects.toMatchObject({ code: "invalid_operation" });
    expect(transfers()).toEqual([]);

    await addInvestmentOperation(USER, buy, funding);
    // Dated before the wallet opened, the purchase's money arrives on its first day, or free cash would never see it.
    // The suggested item is created after the owner's own, as a column.
    const funded = { amount_minor: 425_000, effective_date: "2026-08-05", status: "realized", currency: "TRY", is_aggregate: 0, origin: "manual", name: "Yatırım", is_transfer: 1, is_column: 1, icon: "📈", sort_order: 4 };
    expect(transfers()).toEqual([funded]);
    // A sale banks into the item the owner picks, not into a suggested one.
    const categoryId = await createCategory(USER, { name: "Borsa", kind: "expense", isTransfer: true, sortOrder: 5 });

    const sale = { productId, kind: "sell" as const, operationDate: "2026-08-08" as const, quantity: "1", unitPriceMinor: 450_000 };
    await expect(addInvestmentOperation(USER, sale, { ...funding, categoryId, amountMinor: 450_000 })).rejects.toMatchObject({ code: "invalid_operation" });
    await expect(addInvestmentOperation(USER, sale, { ...funding, categoryId, amountMinor: -450_001 })).rejects.toMatchObject({ code: "insufficient_cash" });
    await addInvestmentOperation(USER, sale, { ...funding, categoryId, amountMinor: -450_000 });
    expect(transfers()).toEqual([
      funded,
      { ...funded, amount_minor: -450_000, effective_date: "2026-08-08", name: "Borsa", sort_order: 5 },
    ]);
    expect(harness.db!.prepare("SELECT COUNT(*) AS count FROM categories WHERE user_id = ?").get(USER)).toEqual({ count: 3 });
  });

  it("answers safely for a product or operation that is not there", async () => {
    // Every one of these is reachable from a stale screen on a second device.
    // None of them may throw something the UI cannot name, or write anything.

    await createPerson(USER, "Ben");
    await setupInvestments(USER, { startedOn: "2026-01-01", openingCashMinor: 10_000_000 });

    // Removing a product that is already gone reports "nothing removed".
    expect(await removeInvestmentProductHistory(USER, "no-such-product", [])).toBe(false);
    // Deleting an operation that is already gone returns no snapshot to undo.
    expect(await deleteInvestmentOperation(USER, "no-such-operation")).toBeNull();
    // Adding an operation to an unknown product is a domain error, not a crash.
    await expect(addInvestmentOperation(USER, {
      productId: "no-such-product",
      kind: "buy",
      operationDate: "2026-01-02",
      quantity: "1",
      unitPriceMinor: 1_000,
      totalMinor: 1_000,
    })).rejects.toMatchObject({ name: "InvestmentDomainError", code: "unknown_product" });
  });

  it("refuses a refund selection that names the same ledger row twice", async () => {
    // The selected transactions are tombstoned together with the product. A
    // repeated or empty id would make the count of what was removed a lie.

    await createPerson(USER, "Ben");
    await setupInvestments(USER, { startedOn: "2026-01-01", openingCashMinor: 10_000_000 });
    const productId = await saveInvestmentProduct(USER, { assetType: "equity", name: "Hisse" });

    await expect(removeInvestmentProductHistory(USER, productId, ["tx-1", "tx-1"]))
      .rejects.toMatchObject({ name: "InvestmentDomainError", code: "invalid_operation" });
    await expect(removeInvestmentProductHistory(USER, productId, [""]))
      .rejects.toMatchObject({ name: "InvestmentDomainError", code: "invalid_operation" });
    // A product that never sold anything has no proceeds, so no ledger row can
    // be a refund of it -- selecting one has to be refused rather than guessed.
    await expect(removeInvestmentProductHistory(USER, productId, ["tx-1"]))
      .rejects.toMatchObject({ name: "InvestmentDomainError", code: "invalid_operation" });
  });

  it("refuses a wallet or product the rules forbid, and saves a product in place", async () => {
    await createPerson(USER, "Ben");

    await expect(setupInvestments(USER, { startedOn: "2999-01-01", openingCashMinor: 0 })).rejects.toMatchObject({ code: "invalid_date" });
    await expect(setupInvestments(USER, { startedOn: "2026-02-30", openingCashMinor: 0 })).rejects.toMatchObject({ code: "invalid_date" });
    await expect(setupInvestments(USER, { startedOn: "2026-01-01", openingCashMinor: -1 })).rejects.toMatchObject({ code: "invalid_money" });
    await setupInvestments(USER, { startedOn: "2026-01-01", openingCashMinor: 10_000_000 });

    await expect(saveInvestmentProduct(USER, { assetType: "equity", name: "   " })).rejects.toMatchObject({ code: "unknown_product" });
    await expect(saveInvestmentProduct(USER, { assetType: "equity", name: "x".repeat(121) })).rejects.toMatchObject({ code: "unknown_product" });
    await expect(saveInvestmentProduct(USER, { id: "no-such-product", assetType: "equity", name: "Hisse" }))
      .rejects.toMatchObject({ code: "unknown_product" });

    const id = await saveInvestmentProduct(USER, { assetType: "equity", name: " Hisse ", marketCode: " THYAO ", note: " uzun vade " });
    // A value the removed allocation feature left behind is carried, never cleared.
    harness.db!.prepare("UPDATE investment_products SET target_weight_bp = 2500 WHERE id = ?").run(id);
    expect(harness.db!.prepare("SELECT name, market_code, note FROM investment_products WHERE id = ?").get(id))
      .toEqual({ name: "Hisse", market_code: "THYAO", note: "uzun vade" });

    expect(await saveInvestmentProduct(USER, { id, assetType: "fund", name: "Fon", marketCode: "", note: "" })).toBe(id);
    expect(harness.db!.prepare("SELECT asset_type, name, market_code, note, target_weight_bp, deleted_at FROM investment_products").all())
      .toEqual([{ asset_type: "fund", name: "Fon", market_code: null, note: null, target_weight_bp: 2500, deleted_at: null }]);
  });

  it("refuses to save over a product another device removed", async () => {
    const db = harness.db!;
    await createPerson(USER, "Ben");
    await setupInvestments(USER, { startedOn: "2026-01-01", openingCashMinor: 0 });
    const id = await saveInvestmentProduct(USER, { assetType: "equity", name: "Hisse" });
    db.prepare("UPDATE investment_products SET deleted_at = ? WHERE id = ?").run("2026-01-02T00:00:00.000Z", id);

    await expect(saveInvestmentProduct(USER, { id, assetType: "fund", name: "Fon" }))
      .rejects.toMatchObject({ code: "unknown_product" });
    expect(db.prepare("SELECT name, deleted_at FROM investment_products WHERE id = ?").get(id))
      .toEqual({ name: "Hisse", deleted_at: "2026-01-02T00:00:00.000Z" });
  });

  it("refuses to rewrite an operation that is not live in this account", async () => {
    await expect(updateInvestmentOperation(USER, "no-such-operation", {
      productId: "no-such-product",
      kind: "buy",
      operationDate: "2026-01-03",
      quantity: "1",
      unitPriceMinor: 1_000,
      totalMinor: 1_000,
    })).rejects.toMatchObject({ name: "InvestmentDomainError", code: "unknown_operation" });
  });
});
