/**
 * Local SQLite schema (Drizzle). Mirrors the Supabase Postgres schema in
 * supabase/migrations for tables and columns. Conventions:
 * - ids are client-generated UUIDv7 strings
 * - money is integer minor units (kuruş), columns end with `_minor`
 * - dates are `YYYY-MM-DD`, months `YYYY-MM`, timestamps ISO-8601 UTC strings
 * - soft delete only: `deleted_at` tombstones (sync requires them)
 *
 * Uniqueness constraints (settings key, fx_rates currency/date, one live
 * cell note per month/category) are DELIBERATELY not mirrored locally: they
 * are enforced by deterministic ids at write time and by Postgres at push
 * time. A local unique index would wedge pull merges — rows sharing one
 * server `updated_at` arrive in id order, so a tombstone can land after the
 * row that replaces it within the same page.
 */

import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { MATRIX_COLOR_TOKENS } from "../domain/matrix-colors";
import { EXPECTED_PAYMENT_KINDS } from "../domain/types";

const syncColumns = {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  /** Monotonic delete generation. A stale client that last saw generation N
   * cannot resurrect a row deleted at N+1, even if its wall clock is newer. */
  tombstoneVersion: integer("tombstone_version").notNull().default(0),
};

export const persons = sqliteTable("persons", {
  ...syncColumns,
  name: text("name").notNull(),
  isSelf: integer("is_self", { mode: "boolean" }).notNull().default(false),
});

export const paymentSources = sqliteTable("payment_sources", {
  ...syncColumns,
  name: text("name").notNull(),
  type: text("type", {
    enum: ["credit_card", "debit_card", "virtual_card", "e_wallet", "cash", "direct_debit", "bank_transfer"],
  }).notNull(),
  personId: text("person_id").notNull(),
  dueDay: integer("due_day"),
  statementDay: integer("statement_day"), // card cut-off day; drives credit_card_statements periods
  color: text("color"),
  logoSource: text("logo_source", { enum: ["brand", "favicon", "manual", "initials"] })
    .notNull()
    .default("initials"),
  logoRef: text("logo_ref"),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
});

export const categories = sqliteTable("categories", {
  ...syncColumns,
  name: text("name").notNull(),
  kind: text("kind", { enum: ["expense", "income"] }).notNull(),
  icon: text("icon"),
  color: text("color"),
  sortOrder: integer("sort_order").notNull().default(0),
  isColumn: integer("is_column", { mode: "boolean" }).notNull().default(false),
  /** Month-table entries in this expense category are balance transfers, not spending. */
  isTransfer: integer("is_transfer", { mode: "boolean" }).notNull().default(false),
});

/** One global investment wallet configuration per account. */
export const investmentProfiles = sqliteTable("investment_profiles", {
  ...syncColumns,
  startedOn: text("started_on").notNull(),
  openingCashMinor: integer("opening_cash_minor").notNull(),
});

export const investmentProducts = sqliteTable("investment_products", {
  ...syncColumns,
  assetType: text("asset_type", {
    enum: ["metal", "currency", "equity", "fund", "crypto", "pension"],
  }).notNull(),
  name: text("name").notNull(),
  /** Static identifier from the existing market-title catalog; never a price feed key. */
  marketCode: text("market_code"),
  note: text("note"),
  /**
   * Intended share of the portfolio, in basis points (10000 = 100%).
   *
   * Basis points rather than a decimal string: a target is compared against a
   * computed weight and summed across products, and integer arithmetic is the
   * same choice `Minor` makes for money. Null means "no target set", which is
   * different from a target of zero.
   */
  targetWeightBp: integer("target_weight_bp"),
});

export const investmentOperations = sqliteTable(
  "investment_operations",
  {
    ...syncColumns,
    productId: text("product_id").notNull(),
    kind: text("kind", { enum: ["existing", "buy", "sell", "contribution"] }).notNull(),
    operationDate: text("operation_date").notNull(),
    /** Canonical positive decimal string with at most eight fractional digits. */
    quantity: text("quantity"),
    unitPriceMinor: integer("unit_price_minor"),
    totalMinor: integer("total_minor").notNull(),
    /** Populated only for sales from deterministic weighted-average replay. */
    costBasisMinor: integer("cost_basis_minor").notNull().default(0),
    realizedProfitLossMinor: integer("realized_profit_loss_minor").notNull().default(0),
    note: text("note"),
    /** Deterministic workbook row key; null for manual actions. */
    importKey: text("import_key"),
  },
  (t) => [
    index("idx_investment_operations_product_date").on(t.productId, t.operationDate),
    index("idx_investment_operations_date").on(t.operationDate),
  ],
);

export const computedColumns = sqliteTable("computed_columns", {
  ...syncColumns,
  name: text("name").notNull(),
  /** Zod-validated JSON, see src/domain/computed-columns.ts */
  definition: text("definition").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const installmentPlans = sqliteTable("installment_plans", {
  ...syncColumns,
  title: text("title").notNull(),
  kind: text("kind", { enum: ["card_installment", "loan"] }).notNull(),
  totalAmountMinor: integer("total_amount_minor"),
  monthlyAmountMinor: integer("monthly_amount_minor"),
  installmentCount: integer("installment_count").notNull(),
  currency: text("currency").notNull().default("TRY"),
  startMonth: text("start_month").notNull(), // YYYY-MM
  dueDay: integer("due_day"),
  paymentSourceId: text("payment_source_id"),
  personId: text("person_id").notNull(),
  categoryId: text("category_id"),
  note: text("note"),
  /** The day an early closure paid the plan off; null while it runs. */
  closedOn: text("closed_on"),
  /** The instalment count the plan had before it was closed, so the closure can be undone. */
  originalInstallmentCount: integer("original_installment_count"),
});

/**
 * Immutable statement dates per card/period. Amount is intentionally derived
 * from linked transactions so refunds and edits cannot leave a stale cached
 * total. Old periods stay available after the card's cycle settings change.
 */
export const creditCardStatements = sqliteTable(
  "credit_card_statements",
  {
    ...syncColumns,
    paymentSourceId: text("payment_source_id").notNull(),
    periodMonth: text("period_month").notNull(),
    statementDate: text("statement_date").notNull(),
    dueDate: text("due_date").notNull(),
  },
  (t) => [
    index("idx_card_statement_source_period").on(t.paymentSourceId, t.periodMonth),
    index("idx_card_statement_due").on(t.dueDate),
  ],
);

/**
 * A payment the owner made against one statement, by hand. A statement with
 * none is paid in full on its due date; one with any is settled by them
 * instead (`settleCardStatements`).
 */
export const cardStatementPayments = sqliteTable(
  "card_statement_payments",
  {
    ...syncColumns,
    statementId: text("statement_id").notNull(),
    paidOn: text("paid_on").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    kind: text("kind", { enum: ["full", "minimum", "partial"] }).notNull(),
    note: text("note"),
  },
  (t) => [index("idx_statement_payment_statement").on(t.statementId)],
);

export const transactions = sqliteTable(
  "transactions",
  {
    ...syncColumns,
    type: text("type", { enum: ["expense", "income", "transfer"] }).notNull(),
    amountMinor: integer("amount_minor").notNull(),
    currency: text("currency").notNull().default("TRY"),
    fxRate: text("fx_rate"), // decimal string, null for TRY
    amountTryMinor: integer("amount_try_minor").notNull(),
    entryDate: text("entry_date").notNull(),
    /** Real-world purchase/occurrence date. For card expenses, effectiveDate
     *  is the statement due date that affects the ledger. */
    purchaseDate: text("purchase_date"),
    effectiveDate: text("effective_date").notNull(),
    status: text("status", { enum: ["pending", "realized"] }).notNull(),
    categoryId: text("category_id"),
    paymentSourceId: text("payment_source_id"),
    personId: text("person_id").notNull(),
    installmentPlanId: text("installment_plan_id"),
    installmentNo: integer("installment_no"),
    cardStatementId: text("card_statement_id"),
    subscriptionId: text("subscription_id"),
    isAggregate: integer("is_aggregate", { mode: "boolean" }).notNull().default(false),
    note: text("note"),
    /**
     * Where this row came from. Null on every row written before provenance
     * existed, which reads as "unknown", never as "typed by hand" — the
     * distinction matters because duplicate review treats an imported row and
     * a hand-entered one differently.
     */
    origin: text("origin", { enum: ["manual", "spreadsheet", "statement", "expected"] }),
    /**
     * Stable identity of the source line this row was created from: a
     * workbook cell, a statement line. Two imports of the same document
     * produce the same key, which is what makes a re-import idempotent
     * instead of doubling the ledger. Null for anything hand-entered.
     */
    importKey: text("import_key"),
    /**
     * The expense this row refunds. Deliberately no foreign key on the server:
     * both rows live in this table and can reach it in different push batches.
     * A link to a row this device does not hold reads as no link.
     */
    refundOfTransactionId: text("refund_of_transaction_id"),
  },
  (t) => [
    index("idx_tx_effective").on(t.effectiveDate),
    index("idx_tx_refund_of").on(t.refundOfTransactionId),
    index("idx_tx_import_key").on(t.importKey),
    index("idx_tx_category_effective").on(t.categoryId, t.effectiveDate),
    index("idx_tx_plan").on(t.installmentPlanId),
    index("idx_tx_card_statement").on(t.cardStatementId),
    index("idx_tx_subscription").on(t.subscriptionId),
  ],
);

export const subscriptions = sqliteTable("subscriptions", {
  ...syncColumns,
  name: text("name").notNull(),
  amountMinor: integer("amount_minor").notNull(),
  /** Fixed charges use the amount as truth; variable charges use it as a forecast. */
  amountMode: text("amount_mode", { enum: ["fixed", "variable"] }).notNull().default("fixed"),
  currency: text("currency").notNull().default("TRY"),
  cycle: text("cycle", { enum: ["monthly", "yearly", "custom"] }).notNull(),
  intervalMonths: integer("interval_months").notNull().default(1),
  billingDay: integer("billing_day").notNull(),
  nextDueDate: text("next_due_date").notNull(),
  paymentSourceId: text("payment_source_id"),
  categoryId: text("category_id"),
  personId: text("person_id").notNull(),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  canceledAt: text("canceled_at"),
  trialEndDate: text("trial_end_date"),
  autoPay: integer("auto_pay", { mode: "boolean" }).notNull().default(false),
  websiteDomain: text("website_domain"),
  logoSource: text("logo_source", { enum: ["brand", "favicon", "manual", "initials"] })
    .notNull()
    .default("initials"),
  logoRef: text("logo_ref"),
  note: text("note"),
});

export const priceHistory = sqliteTable("price_history", {
  ...syncColumns,
  subscriptionId: text("subscription_id").notNull(),
  amountMinor: integer("amount_minor").notNull(),
  currency: text("currency").notNull(),
  effectiveFrom: text("effective_from").notNull(),
});

export const recurringIncomes = sqliteTable("recurring_incomes", {
  ...syncColumns,
  name: text("name").notNull(),
  kind: text("kind", { enum: ["salary", "rent", "allowance", "other"] })
    .notNull()
    .default("salary"),
  defaultAmountMinor: integer("default_amount_minor").notNull(),
  currency: text("currency").notNull().default("TRY"),
  payDay: integer("pay_day").notNull(),
  recurrence: text("recurrence", { enum: ["monthly", "weekly", "biweekly"] }).notNull().default("monthly"),
  anchorDate: text("anchor_date"),
  personId: text("person_id").notNull(),
  categoryId: text("category_id"),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  note: text("note"),
});

export const categoryBudgets = sqliteTable(
  "category_budgets",
  {
    ...syncColumns,
    categoryId: text("category_id").notNull(),
    month: text("month").notNull(),
    amountMinor: integer("amount_minor").notNull(),
  },
  (t) => [index("idx_budget_month_category").on(t.month, t.categoryId)],
);

export const expectedPayments = sqliteTable(
  "expected_payments",
  {
    ...syncColumns,
    direction: text("direction", { enum: ["in", "out"] }).notNull(),
    // Legacy installment/loan expecteds remain in old tombstones, but only
    // subscription and recurring-income rows are live producers now.
    kind: text("kind", { enum: EXPECTED_PAYMENT_KINDS }).notNull(),
    refId: text("ref_id").notNull(),
    dueDate: text("due_date").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    /** Variable subscription rows start with the rule's estimate until the user enters the invoice. */
    amountIsEstimated: integer("amount_is_estimated", { mode: "boolean" }).notNull().default(false),
    currency: text("currency").notNull().default("TRY"),
    status: text("status", { enum: ["pending", "paid", "late", "skipped"] }).notNull().default("pending"),
    paidAt: text("paid_at"),
    autoConfirmed: integer("auto_confirmed", { mode: "boolean" }).notNull().default(false),
    transactionId: text("transaction_id"),
  },
  (t) => [index("idx_expected_status_due").on(t.status, t.dueDate)],
);

export const balanceAdjustments = sqliteTable("balance_adjustments", {
  ...syncColumns,
  date: text("date").notNull(),
  amountMinor: integer("amount_minor").notNull(), // signed
  note: text("note"),
  /**
   * Set on a declaration: the balance at the end of `date` was this figure.
   * `amountMinor` then keeps the difference it made when it was written, which
   * is all a client without declarations can read (spec §2.2).
   */
  declaredMinor: integer("declared_minor"),
});

export const cellNotes = sqliteTable("cell_notes", {
  ...syncColumns,
  month: text("month").notNull(), // YYYY-MM
  categoryId: text("category_id").notNull(),
  body: text("body").notNull(),
});

/**
 * A receipt, invoice or warranty document kept beside a transaction.
 *
 * The METADATA syncs; the bytes never leave the device. The sync pipeline
 * carries PostgREST JSON rows, so a blob column would push whole documents
 * through it, and every device would hold every other device's files. A row
 * whose `storedName` is missing locally is therefore a normal state, not a
 * corruption: it means the file lives on another device, and the UI says so.
 */
export const attachments = sqliteTable(
  "attachments",
  {
    ...syncColumns,
    transactionId: text("transaction_id").notNull(),
    /** User-visible name, sanitized at write time; never a path. */
    fileName: text("file_name").notNull(),
    /** Opaque device-local basename inside the app's attachment directory. */
    storedName: text("stored_name").notNull(),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    kind: text("kind", { enum: ["receipt", "invoice", "warranty", "other"] }).notNull().default("other"),
  },
  (t) => [index("idx_attachment_transaction").on(t.transactionId)],
);

/**
 * A semantic colour a person put on one row, column or cell of Mali Tablo.
 *
 * The value is a TOKEN, never a colour: the palette owns what each token looks
 * like in light and dark, so a marked cell keeps its meaning and its contrast
 * when the theme changes, and a future palette change cannot strand a stored
 * hex value at 1.4:1 on a surface it was never measured against.
 */
export const matrixColors = sqliteTable(
  "matrix_colors",
  {
    ...syncColumns,
    /** What is marked: a whole item row, a whole month column, or one cell. */
    scope: text("scope", { enum: ["row", "column", "cell"] }).notNull(),
    /** Item/computed-column key for row and cell scopes; null for a column. */
    itemKey: text("item_key"),
    /** Month key for column and cell scopes; null for a row. */
    month: text("month"),
    token: text("token", { enum: MATRIX_COLOR_TOKENS }).notNull(),
  },
  (t) => [index("idx_matrix_color_lookup").on(t.scope, t.month, t.itemKey)],
);

export const settings = sqliteTable("settings", {
  ...syncColumns,
  key: text("key").notNull(),
  value: text("value").notNull(), // JSON-encoded
});

export const fxRates = sqliteTable("fx_rates", {
  ...syncColumns,
  currency: text("currency").notNull(),
  rateDate: text("rate_date").notNull(),
  rateTry: text("rate_try").notNull(), // decimal string
});

/** Local-only: outbox of pending mutations to push (never synced itself). */
export const outbox = sqliteTable(
  "outbox",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    tableName: text("table_name").notNull(),
    rowId: text("row_id").notNull(),
    op: text("op", { enum: ["upsert"] }).notNull().default("upsert"),
    payload: text("payload").notNull(), // JSON row snapshot
    idempotencyKey: text("idempotency_key").notNull().unique(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("idx_outbox_table_id").on(t.tableName, t.id),
    index("idx_outbox_table_row_id_id").on(t.tableName, t.rowId, t.id),
  ],
);

/** Local-only quarantine. Invalid/cross-account outbox payloads are preserved
 *  for diagnostics instead of being silently discarded or blocking sync. */
export const syncDeadLetters = sqliteTable("sync_dead_letters", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  outboxId: integer("outbox_id").notNull().unique(),
  tableName: text("table_name").notNull(),
  rowId: text("row_id").notNull(),
  payload: text("payload").notNull(),
  reason: text("reason", { enum: ["malformed_payload", "wrong_user", "invalid_row", "refused"] }).notNull(),
  quarantinedAt: text("quarantined_at").notNull(),
});

/** Local-only: per-table pull cursor. */
export const syncState = sqliteTable("sync_state", {
  tableName: text("table_name").primaryKey(),
  lastPulledAt: text("last_pulled_at").notNull(),
});

/**
 * The `sync_state` key under which `migrateDb` names the columns an update
 * added, as a JSON list, until the pull after it has finished: the push leaves
 * such a column out while it holds the migration's empty value.
 */
export const UNPULLED = "unpulled:";

/** Tables that participate in Supabase sync, in FK-safe upsert order. */
export const SYNCED_TABLES = {
  persons,
  categories,
  category_budgets: categoryBudgets,
  investment_profiles: investmentProfiles,
  investment_products: investmentProducts,
  payment_sources: paymentSources,
  computed_columns: computedColumns,
  installment_plans: installmentPlans,
  credit_card_statements: creditCardStatements,
  card_statement_payments: cardStatementPayments,
  subscriptions,
  transactions,
  attachments,
  matrix_colors: matrixColors,
  investment_operations: investmentOperations,
  price_history: priceHistory,
  recurring_incomes: recurringIncomes,
  expected_payments: expectedPayments,
  balance_adjustments: balanceAdjustments,
  cell_notes: cellNotes,
  settings,
  fx_rates: fxRates,
} as const;

export type SyncedTableName = keyof typeof SYNCED_TABLES;

/** Every row is its owner's alone (`user_id`, written on the device), so the server keys each by `id`. */
export const SERVER_KEYS = Object.fromEntries(Object.keys(SYNCED_TABLES).map((table) => [table, ["id"] as readonly string[]])) as Record<SyncedTableName, readonly string[]>;

/** The kit's file table, by name only: no Helix row names a photo, so the device keeps none (`src/kit/sync/photos.ts`). */
export const FILE_TABLES = ["photos"] as const;

export type { Database } from "../sync/database.types";
