import { describe, expect, it } from "vitest";
import { bundleSourceUserId, ExportTextBuilder, isValidImportRow, MAX_BACKUP_BYTES, MAX_BACKUP_ROWS, parseExportBundleText, validateBundleRelationships, validateExportBundle } from "../../src/services/backup-validation";
import { SYNCED_TABLES, type SyncedTableName } from "../../src/parts/schema";
import { LOCAL_USER_ID } from "../../src/parts/identity";
import { MAX_ABS_AMOUNT_MINOR } from "../../src/domain/money";
import { MAX_ATTACHMENT_BYTES } from "../../src/domain/attachments";

const timestamp = "2026-07-15T12:00:00.000Z";
const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const sourceUserId = id(1);
const transactionId = id(2);
const categoryId = id(3);
const personId = id(4);
const cardId = id(5);
const transaction = {
  id: transactionId,
  user_id: sourceUserId,
  created_at: timestamp,
  updated_at: timestamp,
  deleted_at: null,
  type: "expense",
  amount_minor: 125_00,
  currency: "TRY",
  fx_rate: null,
  amount_try_minor: 125_00,
  entry_date: "2026-07-15",
  effective_date: "2026-07-15",
  status: "realized",
  category_id: categoryId,
  payment_source_id: null,
  person_id: personId,
  installment_plan_id: null,
  installment_no: null,
  subscription_id: null,
  is_aggregate: 0,
  note: null,
};
const statement = {
  id: id(6),
  user_id: sourceUserId,
  created_at: timestamp,
  updated_at: timestamp,
  deleted_at: null,
  payment_source_id: cardId,
  period_month: "2026-07",
  statement_date: "2026-07-25",
  due_date: "2026-08-05",
};
const person = {
  id: personId,
  user_id: sourceUserId,
  created_at: timestamp,
  updated_at: timestamp,
  deleted_at: null,
  name: "Kendim",
  is_self: 1,
};
const category = {
  id: categoryId,
  user_id: sourceUserId,
  created_at: timestamp,
  updated_at: timestamp,
  deleted_at: null,
  name: "Market",
  kind: "expense",
  icon: null,
  color: null,
  sort_order: 0,
  is_column: 1,
};
const cellNote = {
  id: id(7),
  user_id: sourceUserId,
  created_at: timestamp,
  updated_at: timestamp,
  deleted_at: null,
  month: "2026-07",
  category_id: categoryId,
  body: "Haftalık alışveriş",
};

describe("backup validation", () => {
  it("accepts a complete exported row", () => {
    expect(isValidImportRow("transactions", transaction)).toBe(true);
  });

  it.each([
    [1, true],
    [-1, true],
    [MAX_ABS_AMOUNT_MINOR, true],
    [-MAX_ABS_AMOUNT_MINOR, true],
    [MAX_ABS_AMOUNT_MINOR + 1, false],
    [-(MAX_ABS_AMOUNT_MINOR + 1), false],
  ])("keeps a transaction amount of %i on the exact product boundary: %s", (magnitude, valid) => {
    expect(isValidImportRow("transactions", {
      ...transaction,
      amount_minor: magnitude,
      amount_try_minor: magnitude,
    })).toBe(valid);
  });

  it("keeps pre-generation backups recoverable and validates supplied generations", () => {
    expect(isValidImportRow("transactions", { ...transaction, tombstone_version: 2 })).toBe(true);
    expect(isValidImportRow("transactions", { ...transaction, tombstone_version: -1 })).toBe(false);
    expect(isValidImportRow("transactions", { ...transaction, tombstone_version: 1.5 })).toBe(false);
  });

  it("rejects unsafe money, invalid enums and impossible calendar dates", () => {
    expect(isValidImportRow("transactions", { ...transaction, amount_minor: Number.MAX_SAFE_INTEGER + 1 })).toBe(false);
    expect(isValidImportRow("transactions", { ...transaction, amount_minor: 100_000_000_000_000 })).toBe(false);
    expect(isValidImportRow("transactions", { ...transaction, amount_try_minor: -125_00 })).toBe(false);
    expect(isValidImportRow("transactions", { ...transaction, fx_rate: "1000001" })).toBe(false);
    expect(isValidImportRow("transactions", { ...transaction, installment_no: 0 })).toBe(false);
    expect(isValidImportRow("transactions", { ...transaction, type: "refund" })).toBe(false);
    expect(isValidImportRow("transactions", { ...transaction, effective_date: "2026-02-31" })).toBe(false);
    expect(isValidImportRow("transactions", { ...transaction, currency: "NOT-A-CURRENCY" })).toBe(false);
    // The schema's own column types: a flag is 0, 1 or a boolean; text is text; a timestamp parses.
    expect(isValidImportRow("transactions", { ...transaction, is_aggregate: 2 })).toBe(false);
    expect(isValidImportRow("transactions", { ...transaction, note: 5 })).toBe(false);
    expect(isValidImportRow("transactions", { ...transaction, created_at: "yesterday" })).toBe(false);
    expect(isValidImportRow("transactions", { ...transaction, import_key: "" })).toBe(false);
    // Legacy text is restorable up to the column's own ceiling, not the input limit.
    expect(isValidImportRow("transactions", { ...transaction, note: "x".repeat(50_000) })).toBe(true);
    expect(isValidImportRow("transactions", { ...transaction, note: "x".repeat(50_001) })).toBe(false);
  });

  it("requires UUID-shaped primary, owner and relation ids", () => {
    expect(isValidImportRow("transactions", { ...transaction, id: "tx-1" })).toBe(false);
    expect(isValidImportRow("transactions", { ...transaction, person_id: "person-1" })).toBe(false);
    expect(isValidImportRow("transactions", { ...transaction, user_id: "source-user" })).toBe(false);
  });

  it("accepts only the stable legacy local owner outside the UUID rule", () => {
    expect(isValidImportRow("transactions", { ...transaction, user_id: LOCAL_USER_ID })).toBe(true);
    expect(isValidImportRow("transactions", { ...transaction, user_id: "local-user" })).toBe(false);
    expect(isValidImportRow("transactions", { ...transaction, person_id: LOCAL_USER_ID })).toBe(false);
  });

  it("validates persisted statement months and dates", () => {
    expect(isValidImportRow("credit_card_statements", statement)).toBe(true);
    expect(isValidImportRow("credit_card_statements", { ...statement, period_month: "2026-13" })).toBe(false);
    expect(isValidImportRow("credit_card_statements", { ...statement, due_date: "2026-02-30" })).toBe(false);
    expect(isValidImportRow("credit_card_statements", { ...statement, due_date: "2026-07-24" })).toBe(false);
  });

  it("keeps legacy monthly-income backups readable and validates new schedules/budgets", () => {
    const legacyIncome = {
      id: id(11), user_id: sourceUserId, created_at: timestamp, updated_at: timestamp, deleted_at: null,
      name: "Maaş", kind: "salary", default_amount_minor: 50_000_00, currency: "TRY", pay_day: 15,
      person_id: personId, category_id: null, is_active: 1, note: null,
    };
    expect(isValidImportRow("recurring_incomes", legacyIncome)).toBe(true);
    expect(isValidImportRow("recurring_incomes", { ...legacyIncome, recurrence: "monthly", anchor_date: "2026-02-31" })).toBe(false);
    expect(isValidImportRow("recurring_incomes", { ...legacyIncome, recurrence: "weekly", anchor_date: null })).toBe(false);
    expect(isValidImportRow("recurring_incomes", { ...legacyIncome, recurrence: "biweekly", anchor_date: "2026-07-18" })).toBe(true);

    const budget = {
      id: id(12), user_id: sourceUserId, created_at: timestamp, updated_at: timestamp, deleted_at: null,
      category_id: categoryId, month: "2026-07", amount_minor: 10_000_00,
    };
    expect(isValidImportRow("category_budgets", budget)).toBe(true);
    expect(isValidImportRow("category_budgets", { ...budget, amount_minor: 0 })).toBe(false);
  });

  it("validates investment rows and their exact quote relationship", () => {
    const profile = {
      id: id(20), user_id: sourceUserId, created_at: timestamp, updated_at: timestamp,
      deleted_at: null, started_on: "2026-07-01", opening_cash_minor: 10_000_00,
      setup_completed: 1,
    };
    const product = {
      id: id(21), user_id: sourceUserId, created_at: timestamp, updated_at: timestamp,
      deleted_at: null, asset_type: "metal", name: "Gram Altın", market_code: "ALTIN", note: null,
    };
    const operation = {
      id: id(22), user_id: sourceUserId, created_at: timestamp, updated_at: timestamp,
      deleted_at: null, product_id: product.id, kind: "buy", operation_date: "2026-07-02",
      quantity: "2", unit_price_minor: 50_000, total_minor: 100_000,
      cost_basis_minor: 0, realized_profit_loss_minor: 0, note: null, import_key: null,
    };
    expect(isValidImportRow("investment_profiles", profile)).toBe(true);
    expect(isValidImportRow("investment_profiles", { ...profile, started_on: "2999-01-01" })).toBe(false);
    expect(isValidImportRow("investment_products", product)).toBe(true);
    expect(isValidImportRow("investment_products", { ...product, name: "🧭".repeat(120) })).toBe(true);
    expect(isValidImportRow("investment_products", { ...product, name: "🧭".repeat(121) })).toBe(false);
    expect(isValidImportRow("investment_operations", operation)).toBe(true);
    expect(isValidImportRow("investment_operations", { ...operation, import_key: "" })).toBe(false);
    expect(isValidImportRow("investment_operations", { ...operation, operation_date: "2999-01-01" })).toBe(false);
    expect(isValidImportRow("investment_operations", { ...operation, total_minor: 900_000 })).toBe(false);
    // A contribution moves cash and names no quantity; any other kind needs one, with its price.
    const contribution = { ...operation, kind: "contribution", quantity: null, unit_price_minor: null };
    expect(isValidImportRow("investment_operations", contribution)).toBe(true);
    expect(isValidImportRow("investment_operations", { ...contribution, kind: "buy" })).toBe(false);
    expect(isValidImportRow("investment_operations", { ...contribution, unit_price_minor: 50_000 })).toBe(false);
    expect(isValidImportRow("investment_operations", { ...operation, quantity: "2.123456789" })).toBe(false);
    expect(isValidImportRow("investment_operations", { ...operation, unit_price_minor: null })).toBe(false);
    expect(() => validateBundleRelationships(validateExportBundle({
      version: 1,
      exportedAt: timestamp,
      tables: {
        investment_profiles: [profile],
        investment_products: [product],
        investment_operations: [operation],
      },
    }))).not.toThrow();
  });

  it("rejects one invalid row before returning any restore plan", () => {
    const bundle = {
      version: 1,
      exportedAt: timestamp,
      tables: { transactions: [transaction, { ...transaction, id: id(8), status: "unknown" }] },
    };
    expect(() => validateExportBundle(bundle)).toThrow("Geçersiz yedek dosyası");
  });

  it("parses a valid JSON bundle and rejects malformed JSON", () => {
    const bundle = { version: 1, exportedAt: timestamp, tables: { transactions: [transaction] } };
    expect(parseExportBundleText(JSON.stringify(bundle))).toEqual(bundle);
    expect(() => parseExportBundleText("{")).toThrow("Geçersiz yedek dosyası");
  });

  it("accepts the exact byte limit and rejects one byte more", () => {
    const content = JSON.stringify({ version: 1, exportedAt: timestamp, tables: {} });
    const exactLimit = content.padEnd(MAX_BACKUP_BYTES, " ");

    expect(parseExportBundleText(exactLimit).tables).toEqual({});
    expect(() => parseExportBundleText(`${exactLimit} `))
      .toThrow("Yedek dosyası güvenli içe aktarma sınırını aşıyor.");
  });

  it("builds a restorable envelope for every synced table one table at a time", () => {
    const builder = new ExportTextBuilder(timestamp);
    for (const table of Object.keys(SYNCED_TABLES) as SyncedTableName[]) {
      const rows = table === "persons"
        ? [person]
        : table === "categories"
          ? [category]
          : table === "transactions"
            ? [transaction]
            : [];
      builder.addTable(table, rows);
    }
    const bundle = parseExportBundleText(builder.finish());

    expect(Object.keys(bundle.tables)).toHaveLength(Object.keys(SYNCED_TABLES).length);
    expect(() => validateBundleRelationships(bundle)).not.toThrow();
  });

  it("accepts real cancellation/payment timestamps instead of date-only text", () => {
    const subscription = {
      id: id(9), user_id: sourceUserId, created_at: timestamp, updated_at: timestamp, deleted_at: null,
      name: "Servis", amount_minor: 100_00, currency: "TRY", cycle: "monthly", interval_months: 1,
      billing_day: 10, next_due_date: "2026-08-10", payment_source_id: null, category_id: categoryId,
      person_id: personId, is_active: 0, canceled_at: timestamp, trial_end_date: null, auto_pay: 0,
      website_domain: null, logo_source: "initials", logo_ref: null, note: null,
    };
    const expected = {
      id: id(10), user_id: sourceUserId, created_at: timestamp, updated_at: timestamp, deleted_at: null,
      direction: "out", kind: "subscription", ref_id: subscription.id, due_date: "2026-07-10",
      amount_minor: 100_00, currency: "TRY", status: "paid", paid_at: timestamp,
      auto_confirmed: 0, transaction_id: transactionId,
    };
    expect(isValidImportRow("subscriptions", subscription)).toBe(true);
    expect(isValidImportRow("expected_payments", expected)).toBe(true);
  });

  it("rejects domain-invalid rows before backup or sync persistence", () => {
    const subscription = {
      id: id(30), user_id: sourceUserId, created_at: timestamp, updated_at: timestamp, deleted_at: null,
      name: "Servis", amount_minor: 100_00, currency: "TRY", cycle: "monthly", interval_months: 1,
      billing_day: 10, next_due_date: "2026-08-10", payment_source_id: null, category_id: categoryId,
      person_id: personId, is_active: 1, canceled_at: null, trial_end_date: null, auto_pay: 0,
      website_domain: null, logo_source: "initials", logo_ref: null, note: null,
    };
    const income = {
      id: id(31), user_id: sourceUserId, created_at: timestamp, updated_at: timestamp, deleted_at: null,
      name: "Maaş", kind: "salary", default_amount_minor: 50_000, currency: "TRY", pay_day: 15,
      recurrence: "monthly", anchor_date: null, person_id: personId, category_id: null,
      is_active: 1, note: null,
    };
    const plan = {
      id: id(32), user_id: sourceUserId, created_at: timestamp, updated_at: timestamp, deleted_at: null,
      title: "Telefon", kind: "card_installment", total_amount_minor: 120_000, monthly_amount_minor: null,
      installment_count: 3, currency: "TRY", start_month: "2026-07", due_day: 10,
      payment_source_id: cardId, person_id: personId, category_id: categoryId, note: null,
    };
    const fxRate = {
      id: id(33), user_id: sourceUserId, created_at: timestamp, updated_at: timestamp, deleted_at: null,
      currency: "USD", rate_date: "2026-07-15", rate_try: "40.25",
    };
    const cardSource = {
      id: id(34), user_id: sourceUserId, created_at: timestamp, updated_at: timestamp, deleted_at: null,
      name: "Kart", type: "credit_card", person_id: personId, due_day: null, statement_day: null,
      color: null, logo_source: "initials", logo_ref: null, is_active: 1,
    };

    expect(isValidImportRow("subscriptions", { ...subscription, amount_minor: 0 })).toBe(false);
    expect(isValidImportRow("subscriptions", { ...subscription, interval_months: 0 })).toBe(false);
    expect(isValidImportRow("subscriptions", { ...subscription, interval_months: 13 })).toBe(false);
    expect(isValidImportRow(
      "subscriptions",
      { ...subscription, name: "x".repeat(121) },
      { enforceInputLimits: true },
    )).toBe(false);
    expect(isValidImportRow("recurring_incomes", { ...income, default_amount_minor: -1 })).toBe(false);
    // The input limits bind a new write, never a legacy row: each text field is refused only under them.
    const limited = { enforceInputLimits: true };
    const tooLong: [SyncedTableName, Record<string, unknown>, Record<string, unknown>][] = [
      ["subscriptions", subscription, { website_domain: "x".repeat(513) }],
      ["subscriptions", subscription, { logo_ref: "x".repeat(513) }],
      ["subscriptions", subscription, { note: "x".repeat(1_001) }],
      ["recurring_incomes", income, { name: "" }],
      ["recurring_incomes", income, { note: "x".repeat(1_001) }],
    ];
    for (const [table, base, patch] of tooLong) {
      expect(isValidImportRow(table, base, limited), `${table} base`).toBe(true);
      expect(isValidImportRow(table, { ...base, ...patch }, limited), `${table} ${Object.keys(patch)[0]}`).toBe(false);
      expect(isValidImportRow(table, { ...base, ...patch }), `${table} ${Object.keys(patch)[0]} legacy`).toBe(true);
    }
    expect(isValidImportRow("installment_plans", { ...plan, installment_count: 0 })).toBe(false);
    expect(isValidImportRow("installment_plans", { ...plan, installment_count: 601 })).toBe(false);
    expect(isValidImportRow("installment_plans", { ...plan, start_month: "0000-01" })).toBe(false);
    expect(isValidImportRow("installment_plans", { ...plan, total_amount_minor: null, monthly_amount_minor: null })).toBe(false);
    expect(isValidImportRow("fx_rates", { ...fxRate, rate_try: "0" })).toBe(false);
    const payment = { id: id(35), user_id: sourceUserId, created_at: timestamp, updated_at: timestamp, deleted_at: null, statement_id: id(36), paid_on: "2026-07-20", amount_minor: 100, kind: "partial", note: null };
    expect(isValidImportRow("card_statement_payments", payment)).toBe(true);
    for (const bad of [{ amount_minor: 0 }, { statement_id: null }, { paid_on: "2026-02-31" }]) expect(isValidImportRow("card_statement_payments", { ...payment, ...bad })).toBe(false);
    expect(isValidImportRow("card_statement_payments", { ...payment, note: "x".repeat(1_001) }, { enforceInputLimits: true })).toBe(false);
    expect(isValidImportRow("transactions", { ...transaction, amount_minor: 0 })).toBe(false);
    // A card whose cycle nobody knows is a decided state: refusing it here would quarantine the
    // card and stop every table pushed after it. Only a half-filled or impossible pair is refused.
    expect(isValidImportRow("payment_sources", cardSource)).toBe(true);
    expect(isValidImportRow("payment_sources", { ...cardSource, statement_day: 25 })).toBe(false);
    expect(isValidImportRow("payment_sources", { ...cardSource, due_day: 10 })).toBe(false);
    expect(isValidImportRow("payment_sources", { ...cardSource, statement_day: 32, due_day: 10 })).toBe(false);
    expect(isValidImportRow("payment_sources", { ...cardSource, statement_day: 25, due_day: 10 })).toBe(true);
    expect(isValidImportRow("installment_plans", { ...plan, payment_source_id: null })).toBe(false);
    // An early closure's remembered count has the plan count's own bounds.
    expect(isValidImportRow("installment_plans", { ...plan, closed_on: "2026-08-10", original_installment_count: 3 })).toBe(true);
    expect(isValidImportRow("installment_plans", { ...plan, original_installment_count: 0 })).toBe(false);
    expect(isValidImportRow("installment_plans", { ...plan, original_installment_count: 601 })).toBe(false);
    expect(isValidImportRow("installment_plans", { ...plan, total_amount_minor: 0 })).toBe(false);
    for (const [table, base, patch] of [
      ["installment_plans", plan, { title: " " }],
      ["installment_plans", plan, { note: "x".repeat(1_001) }],
      ["payment_sources", cardSource, { name: "" }],
      ["payment_sources", cardSource, { color: "x".repeat(65) }],
      ["payment_sources", cardSource, { logo_ref: "x".repeat(513) }],
    ] as [SyncedTableName, Record<string, unknown>, Record<string, unknown>][]) {
      expect(isValidImportRow(table, base, limited), `${table} base`).toBe(true);
      expect(isValidImportRow(table, { ...base, ...patch }, limited), `${table} ${Object.keys(patch)[0]}`).toBe(false);
      expect(isValidImportRow(table, { ...base, ...patch }), `${table} ${Object.keys(patch)[0]} legacy`).toBe(true);
    }
    // A declared opening is an amount like any other.
    const declaration = {
      id: id(35), user_id: sourceUserId, created_at: timestamp, updated_at: timestamp, deleted_at: null,
      date: "2026-07-31", amount_minor: 1_250_00, declared_minor: 5_000_00, note: null,
    };
    expect(isValidImportRow("balance_adjustments", declaration)).toBe(true);
    expect(isValidImportRow("balance_adjustments", { ...declaration, declared_minor: null })).toBe(true);
    expect(isValidImportRow("balance_adjustments", { ...declaration, declared_minor: 100_000_000_000_000 })).toBe(false);
    expect(isValidImportRow("balance_adjustments", declaration, limited)).toBe(true);
    expect(isValidImportRow("balance_adjustments", { ...declaration, note: "x".repeat(1_001) }, limited)).toBe(false);
  });

  it("rejects legacy expected kinds while they are live but keeps their tombstones restorable", () => {
    const legacy = {
      id: id(40), user_id: sourceUserId, created_at: timestamp, updated_at: timestamp, deleted_at: null,
      direction: "out", kind: "installment", ref_id: id(41), due_date: "2026-07-15",
      amount_minor: 100_00, currency: "TRY", status: "pending", paid_at: null,
      auto_confirmed: 0, transaction_id: null,
    };
    expect(() => validateExportBundle({ version: 1, exportedAt: timestamp, tables: { expected_payments: [legacy] } }))
      .toThrow("Geçersiz yedek dosyası");

    const tombstoneBundle = validateExportBundle({
      version: 1,
      exportedAt: timestamp,
      tables: { expected_payments: [{ ...legacy, deleted_at: timestamp }] },
    });
    expect(() => validateBundleRelationships(tombstoneBundle)).not.toThrow();
  });

  it("keeps legacy user text restorable while new outbound writes use current limits", () => {
    const legacy = { ...transaction, note: "x".repeat(1_001) };
    expect(isValidImportRow("transactions", legacy)).toBe(true);
    expect(isValidImportRow("transactions", legacy, { enforceInputLimits: true })).toBe(false);
  });

  it("validates backup relationships against bundled or existing parent ids", () => {
    const bundle = validateExportBundle({
      version: 1,
      exportedAt: timestamp,
      tables: { persons: [person], categories: [category], transactions: [transaction], cell_notes: [cellNote] },
    });
    expect(() => validateBundleRelationships(bundle)).not.toThrow();

    const partial = validateExportBundle({ version: 1, exportedAt: timestamp, tables: { transactions: [transaction] } });
    expect(() => validateBundleRelationships(partial, {
      persons: new Set([personId]),
      categories: new Set([categoryId]),
    })).not.toThrow();
  });

  it("rejects dangling references, duplicate rows and mixed-account bundles", () => {
    const dangling = validateExportBundle({
      version: 1,
      exportedAt: timestamp,
      tables: { persons: [person], transactions: [transaction], cell_notes: [cellNote] },
    });
    expect(() => validateBundleRelationships(dangling)).toThrow("Geçersiz yedek dosyası");
    expect(() => validateExportBundle({
      version: 1,
      exportedAt: timestamp,
      tables: { persons: [person], categories: [{ ...category, user_id: id(99) }] },
    })).toThrow("Geçersiz yedek dosyası");
    expect(bundleSourceUserId(dangling)).toBe(sourceUserId);
    expect(bundleSourceUserId({ version: 1, exportedAt: timestamp, tables: { persons: [{ id: personId }] } })).toBeNull();
    expect(bundleSourceUserId({ version: 1, exportedAt: timestamp, tables: {} })).toBeNull();

    // A live expected payment must point at a parent the file or the account holds; a definition must be readable and name categories it holds.
    const relate = (tables: Record<string, Record<string, unknown>[]>) => () =>
      validateBundleRelationships({ version: 1, exportedAt: timestamp, tables });
    const owed = { id: id(50), kind: "subscription", ref_id: id(51), deleted_at: null };
    expect(relate({ expected_payments: [owed] })).toThrow(/Beklenen ödemeler bölümündeki 1\. kayıt.*bağlı olduğu kayıt dosyada yok/);
    expect(relate({ expected_payments: [{ ...owed, kind: "installment" }] })).toThrow(/Beklenen ödemeler bölümündeki 1\. kayıt/);
    expect(relate({ expected_payments: [owed], subscriptions: [{ id: id(51) }] })).not.toThrow();
    const column = (definition: unknown) => ({ id: id(52), definition: typeof definition === "string" ? definition : JSON.stringify(definition) });
    const sum = { op: "sum", categoryIds: [categoryId] };
    const difference = { op: "difference", plusCategoryIds: [id(60)], minusCategoryIds: [categoryId] };
    expect(relate({ computed_columns: [column("{")] })).toThrow(/Hesaplanan kolonlar bölümündeki 1\. kayıt.*kolon tanımı okunamıyor/);
    expect(relate({ computed_columns: [column(sum)] })).toThrow(/Hesaplanan kolonlar bölümündeki 1\. kayıt.*bağlı olduğu kayıt dosyada yok/);
    expect(relate({ computed_columns: [column(sum)], categories: [category] })).not.toThrow();
    expect(relate({ computed_columns: [column(difference)], categories: [category] })).toThrow(/bağlı olduğu kayıt dosyada yok/);
    expect(relate({ computed_columns: [column(difference)], categories: [category, { id: id(60) }] })).not.toThrow();
  });

  it("rejects an oversized restore plan before iterating or writing its rows", () => {
    expect(() => validateExportBundle({
      version: 1,
      exportedAt: timestamp,
      tables: { transactions: Array(MAX_BACKUP_ROWS + 1).fill(transaction) },
    })).toThrow("Yedek dosyası güvenli içe aktarma sınırını aşıyor.");
  });

  it("refuses to write a backup past the row or byte ceiling, and writes one at the row ceiling", () => {
    const tooLarge = "Yedek dosyası güvenli içe aktarma sınırını aşıyor.";
    expect(() => new ExportTextBuilder(timestamp).addTable("transactions", Array(MAX_BACKUP_ROWS).fill({}))).not.toThrow();
    expect(() => new ExportTextBuilder(timestamp).addTable("transactions", Array(MAX_BACKUP_ROWS + 1).fill({}))).toThrow(tooLarge);
    const bulky = new ExportTextBuilder(timestamp);
    bulky.addTable("persons", [{ ...person, name: "x".repeat(MAX_BACKUP_BYTES) }]);
    expect(() => bulky.finish()).toThrow(tooLarge);
  });
});

// Each case asserts the BASE row is accepted first, so a fixture typo cannot make every
// rejection pass for the wrong reason.
const syncRow = { user_id: sourceUserId, created_at: timestamp, updated_at: timestamp, deleted_at: null, tombstone_version: 0 };

const attachment = {
  ...syncRow,
  id: id(20),
  transaction_id: transactionId,
  file_name: "fatura.pdf",
  stored_name: "0198f2aa1c2d7e3f8a9b000000000001.pdf",
  mime_type: "application/pdf",
  byte_size: 2048,
  kind: "receipt",
};

const matrixColour = { ...syncRow, id: id(21), scope: "cell", item_key: categoryId, month: "2026-07", token: "green" };

const investmentProduct = {
  ...syncRow,
  id: id(22),
  asset_type: "equity",
  name: "Türk Hava Yolları",
  market_code: "THYAO",
  note: null,
  target_weight_bp: 2_500,
};

describe("per-table restore rules", () => {
  const refuses = (
    table: SyncedTableName,
    base: Record<string, unknown>,
    cases: [string, Record<string, unknown>][],
  ) => {
    expect(isValidImportRow(table, base), `${table} base row must be valid`).toBe(true);
    for (const [why, patch] of cases) {
      expect(isValidImportRow(table, { ...base, ...patch }), `${table}: ${why}`).toBe(false);
    }
  };

  it("refuses an attachment whose stored name could address another directory", () => {
    // `stored_name` becomes a path inside the app's attachment directory. The
    // file never leaves the device, and neither may the ability to name where
    // it lives.
    refuses("attachments", attachment, [
      ["a traversal segment", { stored_name: "../escape.pdf" }],
      ["a path separator", { stored_name: "sub/dir.pdf" }],
      ["a bare dot", { stored_name: "." }],
      ["a bare double dot", { stored_name: ".." }],
      ["a backslash", { stored_name: "a\\b.pdf" }],
      ["an empty name", { stored_name: "" }],
      ["a name past the alphabet", { stored_name: "aç.pdf" }],
      ["an unlisted mime type", { mime_type: "application/zip" }],
      ["an unlisted kind", { kind: "contract" }],
      ["a zero byte size", { byte_size: 0 }],
      ["a byte size past the cap", { byte_size: MAX_ATTACHMENT_BYTES + 1 }],
      ["a fractional byte size", { byte_size: 10.5 }],
      ["an empty owning transaction", { transaction_id: "" }],
      ["a file name that is a path", { file_name: "../../etc/passwd" }],
    ]);
  });

  it("refuses a setting whose value is not JSON, and a definition naming an id that is not a UUID", () => {
    const setting = { ...syncRow, id: id(24), key: "theme", value: "{}" };
    refuses("settings", setting, [["a value that is not JSON", { value: "{" }]]);
    expect(isValidImportRow("settings", { ...setting, key: "" }, { enforceInputLimits: true })).toBe(false);
    expect(isValidImportRow("settings", { ...setting, key: "" })).toBe(true);

    const column = { ...syncRow, id: id(25), name: "Toplam", sort_order: 0, definition: JSON.stringify({ op: "sum", categoryIds: [categoryId] }) };
    refuses("computed_columns", column, [
      ["a category id that is not a UUID", { definition: JSON.stringify({ op: "sum", categoryIds: ["market"] }) }],
      ["a minus side id that is not a UUID", { definition: JSON.stringify({ op: "difference", plusCategoryIds: [categoryId], minusCategoryIds: ["market"] }) }],
    ]);
    expect(isValidImportRow("computed_columns", { ...column, definition: JSON.stringify({ op: "difference", plusCategoryIds: [categoryId], minusCategoryIds: [id(60)] }) })).toBe(true);
  });

  it("refuses a matrix colour whose coordinates do not match its scope", () => {
    // A row mark carrying a month is a row another client version reads as a
    // cell, which is how two devices come to disagree about what is coloured.
    refuses("matrix_colors", matrixColour, [
      ["a row mark carrying a month", { scope: "row", month: "2026-07" }],
      ["a column mark carrying an item", { scope: "column" }],
      ["a cell mark missing its month", { month: null }],
      ["a cell mark missing its item", { item_key: null }],
      ["an unknown scope", { scope: "quarter" }],
      ["a month that is not a month key", { month: "2026-13" }],
      ["an unknown colour name", { token: "purple" }],
    ]);
    // A retired slot name still RESTORES — an old backup keeps its marks —
    // while `matrix-colors.ts` rewrites it to the current vocabulary.
    expect(isValidImportRow("matrix_colors", { ...matrixColour, token: "critical" })).toBe(true);
  });

  it("accepts all three scopes, including the row mark whose month is null", () => {
    // The fixture is a cell mark; a row mark with a null month is the shape `month` is nullable
    // for, and refusing it dead-letters the mark and fails a whole backup.
    expect(isValidImportRow("matrix_colors", { ...matrixColour, scope: "row", item_key: categoryId, month: null })).toBe(true);
    expect(isValidImportRow("matrix_colors", { ...matrixColour, scope: "column", item_key: null, month: "2026-07" })).toBe(true);
  });

  it("refuses a negative cost basis, which no replay can produce", () => {
    // Restore and push must agree: the weighted replay divides a non-negative running cost.
    const operation = {
      ...syncRow,
      id: id(23),
      product_id: id(22),
      kind: "sell",
      operation_date: "2026-07-01",
      quantity: "1.5",
      unit_price_minor: 100,
      total_minor: 150,
      cost_basis_minor: 0,
      realized_profit_loss_minor: 0,
      note: null,
      import_key: null,
    };
    expect(isValidImportRow("investment_operations", operation)).toBe(true);
    expect(isValidImportRow("investment_operations", { ...operation, cost_basis_minor: 120 })).toBe(true);
    expect(isValidImportRow("investment_operations", { ...operation, cost_basis_minor: -1 })).toBe(false);
    // A realized loss is a real outcome and stays allowed.
    expect(isValidImportRow("investment_operations", { ...operation, realized_profit_loss_minor: -50 })).toBe(true);
  });

  it("refuses an investment product outside its catalogue and limits", () => {
    refuses("investment_products", investmentProduct, [
      ["an unknown asset type", { asset_type: "nft" }],
      ["a blank name", { name: "   " }],
      ["a name past the limit", { name: "a".repeat(121) }],
      ["an empty market code", { market_code: "" }],
      ["a negative target weight", { target_weight_bp: -1 }],
      ["a target weight past 100%", { target_weight_bp: 10_001 }],
      ["a fractional target weight", { target_weight_bp: 12.5 }],
    ]);
    // A product with no target set is not a product with a zero target.
    expect(isValidImportRow("investment_products", { ...investmentProduct, target_weight_bp: null })).toBe(true);
  });
});

// A restore rejects the whole bundle on one bad row, so the refusal names the section, the row and the rule.
describe("backup rejection says where", () => {
  const envelope = (tables: Record<string, unknown[]>) => ({
    version: 1,
    exportedAt: "2026-08-23T00:00:00.000Z",
    tables,
  });
  const personRow = () => ({
    id: id(41),
    user_id: sourceUserId,
    created_at: timestamp,
    updated_at: timestamp,
    deleted_at: null,
    tombstone_version: 0,
    name: "Ben",
    is_self: 1,
  });

  it("names the section and the 1-based row for a malformed row", () => {
    const good = { ...personRow(), id: "11111111-1111-7111-8111-111111111111" };
    const bad = { ...personRow(), id: "not-a-uuid" };
    expect(() => validateExportBundle(envelope({ persons: [good, bad] })))
      .toThrowError(/Kişiler bölümündeki 2\. kayıt/);
  });

  it("names a duplicate id as a duplicate, not as a shape problem", () => {
    const row = { ...personRow(), id: "11111111-1111-7111-8111-111111111111" };
    expect(() => validateExportBundle(envelope({ persons: [row, { ...row }] })))
      .toThrowError(/2\. kayıt.*aynı kimlik/);
  });

  it("says the envelope is unreadable rather than blaming a row", () => {
    expect(() => validateExportBundle({ version: 99, exportedAt: "2026-08-23T00:00:00.000Z", tables: {} }))
      .toThrowError(/dosya başlığı okunamıyor/);
  });

  it("refuses what is not an object at all, and a section that is not a list", () => {
    for (const raw of [null, "backup", 0]) {
      expect(() => validateExportBundle(raw)).toThrowError(/^Geçersiz yedek dosyası$/);
    }
    expect(() => validateExportBundle(envelope({ persons: "x" } as unknown as Record<string, unknown[]>)))
      .toThrowError(/Kişiler bölümündeki 1\. kayıt/);
  });

  it("names a section by its own key when it has no title of its own", () => {
    const payment = { ...syncRow, id: id(70), statement_id: id(71), paid_on: "2026-07-20", amount_minor: 0, kind: "partial", note: null };
    expect(() => validateExportBundle(envelope({ card_statement_payments: [payment] })))
      .toThrowError(/card_statement_payments bölümündeki 1\. kayıt/);
  });

  it("names an unrecognised section", () => {
    expect(() => validateExportBundle(envelope({ not_a_table: [] } as Record<string, unknown[]>)))
      .toThrowError(/tanınmayan bir bölüm/);
  });
});
