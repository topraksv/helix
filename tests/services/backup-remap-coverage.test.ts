import { describe, expect, it, vi } from "vitest";

vi.mock("expo-crypto", async () => (await import("../helpers")).expoCryptoMock);

import { deterministicId, naturalKeys } from "../../src/db/ids";
import { applyIdRemap, buildIdRemap, isDeterministicId } from "../../src/services/backup-remap";
import type { ExportBundle } from "../../src/services/backup-validation";

const SOURCE_USER = "11111111-1111-4111-8111-111111111111";
const TARGET_USER = "22222222-2222-4222-8222-222222222222";
const SUBSCRIPTION_ID = "00000000-0000-7000-8000-000000000001";
const STATEMENT_KEY = "stmt:visa:2026-08:0007";

async function coverageBundle(): Promise<ExportBundle> {
  const categoryId = await deterministicId(naturalKeys.seedCategory(SOURCE_USER, "Market"));
  const importedSourceId = await deterministicId(naturalKeys.importSource(SOURCE_USER, "Visa"));
  const onboardingSourceId = await deterministicId(naturalKeys.onboardingSource(SOURCE_USER, 0));
  const planId = await deterministicId(naturalKeys.importInstallmentPlan(SOURCE_USER, "Laptop", 1000, 3, "2026-08"));
  const expectedId = await deterministicId(naturalKeys.expected(SOURCE_USER, "subscription", SUBSCRIPTION_ID, "2026-08-15"));

  return {
    version: 1,
    exportedAt: "2026-08-10T12:00:00.000Z",
    tables: {
      persons: [
        { id: await deterministicId(naturalKeys.selfPerson(SOURCE_USER)) },
        { id: await deterministicId(naturalKeys.onboardingPerson(SOURCE_USER, 1)) },
      ],
      // A column the row lacks reads as empty, the way the id was derived from it.
      categories: [{ id: categoryId, name: "Market" }, { id: await deterministicId(naturalKeys.seedCategory(SOURCE_USER, "")) }],
      payment_sources: [
        { id: importedSourceId, name: "Visa" },
        { id: onboardingSourceId, name: "Cash" },
      ],
      fx_rates: [{ id: await deterministicId(naturalKeys.fxRate(SOURCE_USER, "USD", "2026-08-10")), currency: "USD", rate_date: "2026-08-10" }],
      settings: [{ id: await deterministicId(naturalKeys.setting(SOURCE_USER, "last_entry_at")), key: "last_entry_at" }],
      investment_profiles: [{ id: await deterministicId(naturalKeys.investmentProfile(SOURCE_USER)) }],
      installment_plans: [{
        id: planId,
        title: "Laptop",
        monthly_amount_minor: 1000,
        installment_count: 3,
        start_month: "2026-08",
      }, { id: await deterministicId(naturalKeys.importInstallmentPlan(SOURCE_USER, "", NaN, NaN, "")) }],
      computed_columns: [{ id: await deterministicId(naturalKeys.ccColumn(SOURCE_USER)) }],
      balance_adjustments: [
        { id: await deterministicId(naturalKeys.balanceAdjustment(SOURCE_USER, "2026-08-10")), date: "2026-08-10" },
        { id: await deterministicId(naturalKeys.monthOpeningDeclaration(SOURCE_USER, "2026-08")), date: "2026-07-31", declared_minor: 500_000 },
      ],
      category_budgets: [{
        id: await deterministicId(naturalKeys.categoryBudget(SOURCE_USER, "2026-08", categoryId)),
        month: "2026-08",
        category_id: categoryId,
      }],
      cell_notes: [{
        id: await deterministicId(naturalKeys.cellNote(SOURCE_USER, "2026-08", categoryId)),
        month: "2026-08",
        category_id: categoryId,
      }],
      credit_card_statements: [{
        id: await deterministicId(naturalKeys.cardStatement(SOURCE_USER, importedSourceId, "2026-08")),
        payment_source_id: importedSourceId,
        period_month: "2026-08",
      }],
      subscriptions: [{ id: SUBSCRIPTION_ID }],
      expected_payments: [{
        id: expectedId,
        kind: "subscription",
        ref_id: SUBSCRIPTION_ID,
        due_date: "2026-08-15",
        transaction_id: await deterministicId(naturalKeys.confirmTx(expectedId)),
      }],
      transactions: [
        {
          id: await deterministicId(naturalKeys.installmentTx(planId, 1)),
          installment_plan_id: planId,
          installment_no: 1,
        },
        { id: await deterministicId(naturalKeys.confirmTx(expectedId)) },
        {
          id: await deterministicId(naturalKeys.statementTx(SOURCE_USER, STATEMENT_KEY)),
          import_key: STATEMENT_KEY,
          origin: "statement",
        },
        { id: await deterministicId(naturalKeys.planPayoff(planId)), installment_plan_id: planId, installment_no: null },
      ],
      matrix_colors: [{
        id: await deterministicId(naturalKeys.matrixColor(SOURCE_USER, "cell", categoryId, "2026-08")),
        scope: "cell",
        item_key: categoryId,
        month: "2026-08",
        token: "warning",
      }, { id: await deterministicId(naturalKeys.matrixColor(SOURCE_USER, "", "", "")) }],
    },
  };
}

describe("cross-account backup remap coverage", () => {
  it("remaps every deterministic row exactly once", async () => {
    const bundle = await coverageBundle();
    const idMap = await buildIdRemap(bundle, SOURCE_USER, TARGET_USER);
    const deterministicRows = Object.entries(bundle.tables).flatMap(([table, rows]) =>
      rows.filter((row) => isDeterministicId(row.id)).map((row) => ({ table, id: String(row.id) })),
    );
    const unresolved = deterministicRows.filter(({ id }) => !idMap.has(id));

    expect(bundle.tables.categories![0]!.id).toMatch(/^\w{8}-\w{4}-8\w{3}-8\w{3}-\w{12}$/);
    expect(unresolved, "every deterministic fixture row must be proven by a resolver").toEqual([]);
    expect(new Set(idMap.values()).size).toBe(deterministicRows.length);
    expect([...idMap.values()].every((id) => isDeterministicId(id))).toBe(true);
  });

  it("keeps a declared opening and a loan payoff on the keys devices already hold", async () => {
    const bundle = await coverageBundle();
    const idMap = await buildIdRemap(bundle, SOURCE_USER, TARGET_USER);
    const planId = String(bundle.tables.installment_plans![0]!.id);
    // Spelled out rather than rebuilt from `naturalKeys`: synced rows were keyed
    // this way, and a restore keying them any other way would fork every one.
    expect(idMap.get(await deterministicId(`baldecl:${SOURCE_USER}:2026-08`))).toBe(await deterministicId(`baldecl:${TARGET_USER}:2026-08`));
    expect(idMap.get(await deterministicId(`planpayoff:${planId}`))).toBe(await deterministicId(`planpayoff:${idMap.get(planId)}`));
  });

  it("leaves a row that proves no natural key on the id it has", async () => {
    const { declaredMonthOf } = await import("../../src/domain/balance-declaration");
    const bundle: ExportBundle = {
      version: 1,
      exportedAt: "2026-08-10T12:00:00.000Z",
      tables: {
        persons: [{ id: await deterministicId("stranger") }],
        // A date that is no date names no month, even when the hash of the garbage it yields would match the id.
        balance_adjustments: [{
          id: await deterministicId(naturalKeys.monthOpeningDeclaration(SOURCE_USER, declaredMonthOf("soon" as never))),
          date: "soon",
        }],
      },
    };
    expect((await buildIdRemap(bundle, SOURCE_USER, TARGET_USER)).size).toBe(0);
  });

  // A value of the wrong shape is the validator's to refuse, so the remap passes it through as it came.
  it("remaps every id a setting or definition embeds, and leaves one it cannot read as it was", () => {
    const [from, to] = [SUBSCRIPTION_ID, "00000000-0000-7000-8000-000000000002"];
    const json = JSON.stringify;
    const settings: [key: string, value: string, remapped: string][] = [
      ["column_years", "[1]", "[1]"],
      ["column_years", "{bad", "{bad"],
      ["year_layouts", json({ 2026: null, 2027: { order: [from, "kept", 7], hidden: "x" }, 2028: { width: 1 } }), json({ 2026: null, 2027: { order: [to, "kept", 7], hidden: "x" }, 2028: { width: 1 } })],
      ["wallet_balances", json({ [from]: 5, other: 1 }), json({ [to]: 5, other: 1 })],
      ["computed_columns_hidden", "{}", "{}"],
      ["computed_columns_hidden", json([from]), json([to])],
      ["import_batch:2026", "[]", "[]"],
      ["import_batch:2026", json({ transactions: [from], cellNotes: "x", adjustments: [from] }), json({ transactions: [to], cellNotes: "x", adjustments: [to] })],
      ["theme", json([from]), json([from])],
    ];
    const definitions: [string, string][] = [["null", "null"], ["{bad", "{bad"], [json({ categoryIds: [from] }), json({ categoryIds: [to] })]];
    // A setting with no key is no setting this module knows, whatever its value holds.
    const keyless = json({ 2026: [from] });
    const out = applyIdRemap({ version: 1, exportedAt: "2026-08-10T12:00:00.000Z", tables: {
      settings: [...settings.map(([key, value]) => ({ key, value })), { value: keyless }],
      computed_columns: definitions.map(([definition]) => ({ definition })),
    } } as ExportBundle, new Map([[from, to]]));
    expect(out.tables.settings!.map((row) => row.value)).toEqual([...settings.map(([, , remapped]) => remapped), keyless]);
    expect(out.tables.computed_columns!.map((row) => row.definition)).toEqual(definitions.map(([, remapped]) => remapped));
  });
});
