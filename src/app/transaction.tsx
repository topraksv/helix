/** Transaction entry modal — smart defaults, TR amount input, FX preview,
 *  future-dated payments (§2.2) and inline installment plan creation. */

import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Redirect, Stack, useLocalSearchParams, useRouter } from "expo-router";
import ArrowDownLeft from "lucide-react-native/icons/arrow-down-left";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import CalendarClock from "lucide-react-native/icons/calendar-clock";
import TrendingUp from "lucide-react-native/icons/trending-up";
import Undo2 from "lucide-react-native/icons/undo-2";
import WalletCards from "lucide-react-native/icons/wallet-cards";
import type { LucideIcon } from "lucide-react-native";
import { addTransaction, createInstallmentPlan, CreditCardCycleRequiredError, deletePlan, deleteTransaction, RefundExceedsExpenseError, updateTransaction } from "../data/repo";
import {
  useAllTransactionsState,
  useAttachmentsState,
  useCategoriesState,
  useYearCategories,
  useInvestmentCategoriesState,
  useInvestmentOperationsState,
  useInvestmentProductsState,
  useInvestmentProfilesState,
  useLedgerState,
  useInvestmentWalletSnapshot,
  usePersonsState,
  useSourcesState,
  useUserId,
  useWalletDrawStarts,
  useAnsweredForId,
} from "../data/hooks";
import { isWalletDraw } from "../domain/balance-declaration";
import { combineLiveStates } from "../data/live-state";
import { classifyRecordId } from "../domain/route-params";
import { previewTryMinor, resolveTransactionSave } from "../domain/transaction-draft";
import { monthOnlyTransferDate } from "../domain/investment-projection";
import { assertISODate, dayOf, isISODate, isMonthDay, type ISODate, lastDayOf, type MonthKey, monthKeyOf, todayISO, yearOf } from "../domain/calendar";
import { isValidCardCycle, statementForPurchase, statementPeriod } from "../domain/card-statements";
import { formatMinorCompact, formatMinorInput } from "../domain/money";
import { installmentSplitText } from "../ui/installment-text";
import { deriveStartMonth, isValidInstallmentCount, paidByToday } from "../domain/installments";
import { ensureFreshRates, lookupRate, useFxRates } from "../services/fx-fetch";
import { categoryIconComponent } from "../ui/category-icon";
import { PaymentSourceLogo } from "../ui/logo";
import { scheduleSync } from "../sync/engine";
import { dateLabel, monthLabel, tr } from "../i18n/tr";
import { Amount, Body, Button, Card, CardList, ChipPicker, ChoiceTile, DataGateScreen, DataStateNotice, Divider, Field, FieldNote, HeroCard, Label, ListRow, MetricStrip, MoneyField, MonthStepper, PanelHeader, Screen, SectionHeader, Select } from "../ui/components";
import { useSubmitOnEnter } from "../ui/keyboard";
import { DateField } from "../ui/calendar";
import { kv } from "../kit/services/kv";
import { useRotatingPlaceholder } from "../kit/ui/placeholders";
import { iconSize, radius, spacing, type, useTheme, weight } from "../ui/theme";
import { CurrencySelect, optionChipPressStyle } from "../ui/currency-picker";
import { selectionTapIfChanged, successNotice } from "../kit/ui/haptics";
import { navigateBack } from "../kit/ui/navigation";
import { buildSaveSummary, type SavedTransaction, type SaveSummary } from "../domain/save-summary";
import { provenanceOf } from "../domain/provenance";
import { refundLeftMinor } from "../domain/transactions";
import { AttachmentPanel } from "../ui/attachment-panel";
import { devError } from "../services/logger";
import { useOperationGuard } from "../ui/operation-guard";
import { balanceLine, showSaveResult } from "../ui/save-result";
import { useDirtyExitGuard, useDraftDirty } from "../kit/ui/dirty-exit";
import { WorkspaceSplit } from "../ui/workspace-layout";
import { assignedPersonId, PersonAssignment } from "../ui/person-assignment";
import { categoryCreateAction, sourceCreateActions } from "../ui/inline-create";
import { appError } from "../kit/ui/dialog";
import { showNotice } from "../kit/ui/undo";

/** What an expense paid from an account says when it is a card bill. */
const CARD_BILL = /kredi\s*kart|kart\s*(borc|borç|ekstre|ödeme|odeme)|ekstre/i;

type EntryType = "expense" | "income" | "transfer";

type ExistingTx = ReturnType<typeof useAllTransactionsState>["data"][number];
type ExistingSource = ReturnType<typeof useSourcesState>["data"][number];

function EntryTypeChoice({
  label,
  icon: Icon,
  tone,
  selected,
  onPress,
}: {
  label: string;
  icon: LucideIcon;
  tone: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <ChoiceTile label={label} selected={selected} onPress={onPress} tone={tone}>
      <View style={{ width: 30, height: 30, borderRadius: radius.sm, alignItems: "center", justifyContent: "center", backgroundColor: tone + "1A" }}>
        <Icon accessible={false} size={17} color={tone} strokeWidth={2.2} />
      </View>
    </ChoiceTile>
  );
}

/**
 * The expense a new refund is opened for (spec §2.2). Only a live, positive,
 * single expense can take one — the repository holds the same rule — and while
 * the rows are still loading the screen waits instead of opening a plain form.
 */
function refundTargetOf(
  state: { data: ExistingTx[]; status: string },
  record: NonNullable<ReturnType<typeof classifyRecordId>>,
  refundOf: string | undefined,
  intent: string | undefined,
) {
  const wanted = record.mode === "new" ? refundOf : undefined;
  const target = wanted
    ? state.data.find((row) => row.id === wanted && row.type === "expense" && row.amountMinor > 0 && !row.installmentPlanId && !row.refundOfTransactionId)
    : undefined;
  return {
    target,
    /** The key a form that is not an edit mounts under, so each kind of new entry starts clean. */
    newFormKey: target ? `refund-${target.id}` : `new-${intent ?? "default"}`,
    waiting: Boolean(wanted) && !target && state.status === "loading",
  };
}

/**
 * What a save says about today's balance. A row on or before a stated balance
 * is absorbed by it, so nothing is claimed; an edit's effect is new minus old,
 * which this row alone cannot say, so it keeps the plain sentence.
 */
function balanceParts(summary: SaveSummary, ledger: { actualBalanceMinor: number; balanceStatedThrough: ISODate | null } | null, balanceDate: string): string[] {
  if (ledger?.balanceStatedThrough != null && balanceDate <= ledger.balanceStatedThrough) return [];
  const line = summary.kind === "created" ? balanceLine(ledger?.actualBalanceMinor ?? null, summary.effect.balanceMinor, tr.saved.balance) : null;
  if (line) return [line];
  return summary.effect.balanceMinor !== 0 ? [tr.tx.savedBalanceEffect(formatMinorCompact(summary.effect.balanceMinor))] : [];
}

export default function TransactionModal() {
  const { id, intent, refundOf } = useLocalSearchParams<{ id?: string; intent?: string; refundOf?: string }>();
  const record = classifyRecordId(id);
  const txState = useAllTransactionsState();
  const existing = record?.mode === "edit" ? txState.data.find((t) => t.id === record.id) : undefined;
  const answeredForThisId = useAnsweredForId(txState, record, existing != null);
  if (!record) return <Redirect href="/(tabs)/cash-flow" />;
  if (record.mode === "edit" && !existing) {
    if (!answeredForThisId) {
      return <DataGateScreen status={txState.status} retry={txState.retry} scroll={false} />;
    }
    return <Redirect href="/(tabs)/cash-flow" />;
  }
  if (existing?.installmentPlanId) {
    return <Redirect href={{ pathname: "/installment-new", params: { id: existing.installmentPlanId } }} />;
  }
  if (intent === "investment-refund" && record.mode === "new") {
    return <InvestmentRefundForm transactionsState={txState} />;
  }
  const refund = refundTargetOf(txState, record, refundOf, intent);
  if (refund.waiting) {
    return <DataGateScreen status={txState.status} retry={txState.retry} scroll={false} />;
  }
  return (
    <TransactionForm
      key={existing?.id ?? refund.newFormKey}
      existing={existing}
      refundOf={refund.target}
      investmentRefund={intent === "investment-refund"}
    />
  );
}

function InvestmentRefundForm({ transactionsState }: { transactionsState: ReturnType<typeof useAllTransactionsState> }) {
  const userId = useUserId();
  const router = useRouter();
  const { palette } = useTheme();
  const operationGuard = useOperationGuard();
  const profilesState = useInvestmentProfilesState();
  const productsState = useInvestmentProductsState();
  const operationsState = useInvestmentOperationsState();
  const categoriesState = useInvestmentCategoriesState();
  const personsState = usePersonsState();
  const { status, ready, retry } = combineLiveStates([profilesState, productsState, operationsState, categoriesState, personsState, transactionsState]);
  const profile = profilesState.data[0];
  const walletSnapshot = useInvestmentWalletSnapshot();
  const wallet = walletSnapshot.data;
  const transferCategories = categoriesState.data.filter((category) => category.isTransfer && category.deletedAt == null);
  const selfPerson = personsState.data.find((person) => person.isSelf) ?? personsState.data[0];
  const [amountMode, setAmountMode] = useState<"all" | "partial">("all");
  const [amountRaw, setAmountRaw] = useState("");
  const [amountMinor, setAmountMinor] = useState<number | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [dateMode, setDateMode] = useState<"month" | "day">("day");
  const [monthKey, setMonthKey] = useState<MonthKey>(monthKeyOf(todayISO()));
  const [dateStr, setDateStr] = useState(todayISO());
  const [busy, setBusy] = useState(false);
  const amountPlaceholder = useRotatingPlaceholder(tr.placeholders.amount, amountRaw.length === 0);
  React.useEffect(() => {
    if (categoryId || transferCategories.length !== 1) return;
    setCategoryId(transferCategories[0]!.id);
  }, [categoryId, transferCategories]);
  const selectedAmount = amountMode === "all" ? wallet?.cashMinor ?? null : amountMinor;
  const amountError = amountMode === "partial" && selectedAmount != null && wallet && selectedAmount > wallet.cashMinor
    ? tr.investments.refundExceedsCash(formatMinorCompact(wallet.cashMinor))
    : null;
  const dateless = dateMode === "month";
  const walletStart = profile?.startedOn ?? null;
  const effectiveDate = dateless ? monthOnlyTransferDate(monthKey, walletStart) : dateStr;
  // The wallet counts only movements from its start, so money taken out
  // before it would leave the ledger and never leave the wallet.
  const dateError = walletStart != null && effectiveDate < walletStart ? tr.investments.refundBeforeStart(dateLabel(walletStart)) : null;
  const dateValid = (dateless || isISODate(dateStr)) && dateError == null;
  const canSave = ready
    && wallet != null
    && selectedAmount != null
    && selectedAmount > 0
    && selectedAmount <= wallet.cashMinor
    && categoryId != null
    && selfPerson != null
    && dateValid
    && !busy;
  const [attempted, setAttempted] = useState(false);
  const missingAmount = selectedAmount == null || selectedAmount <= 0;
  const draftSnapshot = JSON.stringify({ amountMode, amountRaw, categoryId, dateMode, monthKey, dateStr });
  // The baseline is the form as the DATA leaves it, not as the first render
  // leaves it: the single transfer category is assigned by an effect once the
  // categories load, so a snapshot taken on mount differed from the very next
  // one and the screen declared itself dirty before the user had touched
  // anything.
  const settled = ready && (transferCategories.length !== 1 || categoryId != null);
  const { allowExit } = useDirtyExitGuard(useDraftDirty(draftSnapshot, settled) && !busy);
  const close = () => navigateBack(router, "/(tabs)/investments");

  const save = async () => {
    if (busy) return;
    if (!canSave || !selectedAmount || !categoryId || !selfPerson) {
      setAttempted(true);
      // "All of it" has no field to mark when there is nothing to move.
      if (amountMode === "all" && missingAmount) void appError(tr.investments.noCashToMove);
      return;
    }
    await operationGuard.run(async () => {
      setBusy(true);
      try {
        assertISODate(effectiveDate);
        const createdId = await addTransaction(userId, {
          type: "transfer",
          amountMinor: -selectedAmount,
          currency: "TRY",
          fxRate: null,
          amountTryMinor: -selectedAmount,
          effectiveDate,
          isAggregate: dateless,
          categoryId,
          paymentSourceId: null,
          personId: selfPerson.id,
          note: null,
        });
        scheduleSync(userId);
        showSaveResult({
          name: categoriesState.data.find((category) => category.id === categoryId)?.name ?? tr.saved.fallbackName,
          amountMinor: selectedAmount,
          detail: balanceLine(wallet.cashMinor, -selectedAmount, tr.saved.freeCash),
          undo: () => deleteTransaction(userId, createdId).then(() => scheduleSync(userId)),
        });
        allowExit(close);
      } catch (error) {
        devError("investment.refund", error);
        void appError(tr.errors.saveFailed);
      } finally {
        setBusy(false);
      }
    });
  };

  if (!ready) {
    return (
      <DataGateScreen status={status} retry={retry}>
        <Stack.Screen options={{ title: tr.investments.refundTitle }} />
      </DataGateScreen>
    );
  }
  if (!profile) return <Redirect href="/(tabs)/investments" />;
  if (walletSnapshot.error) {
    return (
      <Screen>
        <Stack.Screen options={{ title: tr.investments.refundTitle }} />
        <DataStateNotice status="stale" retry={retry} />
      </Screen>
    );
  }

  return (
    <Screen width="workspace">
      <Stack.Screen options={{ title: tr.investments.refundTitle }} />
      <Card style={{ marginBottom: spacing.lg }}>
        <PanelHeader icon={WalletCards} title={tr.investments.refundAmountTitle} description={tr.investments.refundAmountHint} />
        <View style={{ padding: spacing.md, borderRadius: radius.md, backgroundColor: palette.primarySoft, marginBottom: spacing.md }}>
          <Text style={[type.small, { color: palette.primaryText }]}>{tr.investments.cash}</Text>
          <Amount
            testID="investment-refund-cash-amount"
            minor={wallet?.cashMinor ?? 0}
            large
            colorized={false}
            accessibilityLabel={formatMinorCompact(wallet?.cashMinor ?? 0)}
            style={{ color: palette.textStrong, marginTop: 2 }}
          />
        </View>
        <ChipPicker
          value={amountMode}
          onChange={setAmountMode}
          options={[
            { value: "all", label: tr.investments.refundAll },
            { value: "partial", label: tr.investments.refundPartial },
          ]}
        />
        {amountMode === "partial" ? (
          <MoneyField
            label={tr.investments.refundPartialAmount}
            value={amountRaw}
            error={amountError ?? (attempted && missingAmount ? tr.required.amount : null)}
            placeholder={amountPlaceholder}
            onChangeMinor={(raw, minor) => {
              setAmountRaw(raw);
              setAmountMinor(minor);
            }}
          />
        ) : null}
      </Card>
      <Card style={{ marginBottom: spacing.lg }}>
        <PanelHeader icon={CalendarClock} title={tr.investments.refundDestinationTitle} description={tr.investments.refundDestinationHint} />
        <Select
          testID="transaction-category"
          label={tr.tx.category}
          placeholder={tr.tx.categoryPlaceholder}
          options={transferCategories.map((category) => ({ value: category.id, label: category.name, icon: categoryIconComponent(category) }))}
          value={categoryId}
          onChange={setCategoryId}
          error={attempted && categoryId == null ? tr.required.category : null}
          onCreate={categoryCreateAction({
            userId, kind: "expense", isTransfer: true, categories: categoriesState.data, onCreated: setCategoryId,
          })}
        />
        <Label>{tr.tx.whenLabel}</Label>
        <ChipPicker
          value={dateMode}
          onChange={setDateMode}
          options={[
            { value: "month", label: tr.tx.monthOnly },
            { value: "day", label: tr.tx.specificDay },
          ]}
        />
        {dateless ? <MonthStepper value={monthKey} onChange={setMonthKey} /> : <DateField label={tr.tx.effectiveDate} value={dateStr} onChange={setDateStr} />}
        {dateError ? <Body accessibilityRole="alert" style={{ color: palette.negative }}>{dateError}</Body> : null}
      </Card>
      <Button label={tr.investments.refundAction} icon={ArrowUpRight} loading={busy} onPress={() => void save()} />
    </Screen>
  );
}

/**
 * The refunds recorded against one expense, and what it comes to after them
 * (spec §2.2). A refund stays its own row in its own month; the link only says
 * which purchase it gave money back for.
 */
function ExpenseRefunds({ expense }: { expense: ExistingTx }) {
  const router = useRouter();
  const transactionsState = useAllTransactionsState();
  const refunds = transactionsState.data
    .filter((row) => row.refundOfTransactionId === expense.id)
    .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  const refundsTryMinor = refunds.reduce((sum, row) => sum + row.amountTryMinor, 0);
  const leftMinor = refundLeftMinor(expense, refunds);
  return (
    <>
      <Card>
        <PanelHeader icon={Undo2} title={tr.tx.refundsTitle} description={tr.tx.refundsHint} />
        {refunds.length > 0 ? (
          <MetricStrip
            items={[
              { label: tr.tx.refundsPurchase, minor: expense.amountTryMinor },
              { label: tr.tx.refundsTotal, minor: refundsTryMinor },
              { label: tr.tx.refundsNet, minor: expense.amountTryMinor + refundsTryMinor },
            ]}
          />
        ) : (
          <Body muted>{tr.tx.refundsEmpty}</Body>
        )}
        {leftMinor > 0 ? (
          <View style={{ marginTop: spacing.md }}>
            <Button
              icon={Undo2}
              variant="secondary"
              label={tr.tx.refundAdd}
              onPress={() => router.push({ pathname: "/transaction", params: { refundOf: expense.id } })}
            />
          </View>
        ) : null}
      </Card>
      <CardList
        items={refunds}
        keyExtractor={(row) => row.id}
        renderItem={(row) => (
          <ListRow
            title={formatMinorCompact(-row.amountMinor, row.currency)}
            subtitle={[dateLabel(row.effectiveDate), row.note].filter(Boolean).join(" · ")}
            chevron
            onPress={() => router.push({ pathname: "/transaction", params: { id: row.id } })}
          />
        )}
      />
    </>
  );
}

/** What an entry opens as: the row being edited, the expense a refund is for, or a fresh expense. */
function initialEntry(existing: ExistingTx | undefined, refundOf: ExistingTx | undefined, investmentRefund: boolean) {
  // A refund takes its expense's currency, category, source and person: the
  // repository refuses a link across currencies, and the rest is what the
  // statement that credits it will say. An edit is never a new refund.
  const basis = existing ?? refundOf;
  const currency = basis?.currency ?? "TRY";
  const reversed = existing != null && existing.amountMinor < 0;
  const occurrence = existing?.purchaseDate ?? existing?.effectiveDate ?? todayISO();
  return {
    entryType: (existing?.type ?? (investmentRefund ? "transfer" : "expense")) as EntryType,
    amountRaw: existing ? formatMinorInput(Math.abs(existing.amountMinor)) : "",
    amountMinor: existing ? Math.abs(existing.amountMinor) : null as number | null,
    isReversal: reversed || investmentRefund || refundOf != null,
    currency,
    categoryId: basis?.categoryId ?? null,
    sourceId: basis?.paymentSourceId ?? null,
    personChoice: basis?.personId ?? null,
    // New entries default to today so the amount reaches the balance at once;
    // a dateless row (isAggregate) reopens by its month.
    dateMode: (existing?.isAggregate ? "month" : "day") as "month" | "day",
    monthKey: monthKeyOf(occurrence),
    dateStr: occurrence,
    note: existing?.note ?? "",
    installment: false,
    countStr: "2",
    dueDayStr: "",
  };
}

type Entry = ReturnType<typeof initialEntry>;

/** A category an entry of `type` may be filed under. */
const acceptsEntry = (category: { kind: string; isTransfer: boolean }, type: EntryType) =>
  category.kind === (type === "income" ? "income" : "expense") && (type !== "transfer" || category.isTransfer);

/** The day whose rate prices the entry: its own day, or its month's last — today while that month is still running. */
function rateDateOf(entry: Entry, today: ISODate): ISODate {
  if (entry.dateMode === "day") return isISODate(entry.dateStr) ? entry.dateStr : today;
  return entry.monthKey === monthKeyOf(today) ? today : lastDayOf(entry.monthKey);
}

/** Why a refund cannot be written against `link`, as the repository will judge it, or null. */
function refundProblemOf(entry: Entry, link: ExistingTx | undefined, leftMinor: number, opened: boolean): string | null {
  if (!link || !(opened || entry.isReversal)) return null;
  if (!entry.isReversal || entry.entryType !== "expense" || entry.currency !== link.currency) return tr.tx.refundMismatch;
  return entry.amountMinor != null && entry.amountMinor > leftMinor ? tr.tx.refundTooLarge(formatMinorCompact(leftMinor, link.currency)) : null;
}

/** A new entry's category and source: the last ones used for its kind, or the one investment category there is. */
function useEntryDefaults({ fresh, ready, entry, patch, categories, sources }: {
  fresh: boolean;
  ready: boolean;
  entry: Entry;
  patch: (next: Partial<Entry>) => void;
  categories: { id: string; kind: string; isTransfer: boolean }[];
  sources: { id: string }[];
}) {
  React.useEffect(() => {
    if (!fresh || !ready) return;
    // Switching the entry type starts a second read while the first is still
    // in flight, and storage does not promise to answer in order. The stale
    // answer checks the kind it was STARTED with, so landing last is how an
    // income category ends up preselected on an expense — a pairing the
    // repository then refuses, after the user has filled the rest of the form.
    let current = true;
    const type = entry.entryType;
    void kv.get(`helix.last.${type}`).then((v) => {
      if (!current || !v) return;
      try {
        const parsed = JSON.parse(v) as { categoryId?: string; sourceId?: string };
        if (parsed.categoryId && categories.some((c) => c.id === parsed.categoryId && acceptsEntry(c, type))) patch({ categoryId: parsed.categoryId });
        if (parsed.sourceId && sources.some((s) => s.id === parsed.sourceId)) patch({ sourceId: parsed.sourceId });
      } catch {
        // A corrupt device-local preference is not worth reporting; the form
        // simply keeps its own defaults.
      }
    });
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.entryType, ready]);

  React.useEffect(() => {
    if (!fresh || entry.entryType !== "transfer" || !ready || entry.categoryId) return;
    const investmentCategories = categories.filter((category) => acceptsEntry(category, "transfer"));
    if (investmentCategories.length === 1) patch({ categoryId: investmentCategories[0]!.id });
  }, [categories, entry.categoryId, ready, entry.entryType, fresh, patch]);
}

/**
 * What the chosen source makes of an expense: a card charge needs the card's
 * cycle, and a card bill paid from an account takes the card's charges twice.
 * The form points at the statement payment instead of refusing, because an
 * owner who never enters card charges is right to record it that way.
 */
function cardContext(entry: Entry, sources: ExistingSource[], persons: { id: string; isSelf: boolean }[], categories: { id: string; name: string }[]) {
  const source = sources.find((candidate) => candidate.id === entry.sourceId);
  const expense = entry.entryType === "expense";
  const isCreditCardExpense = expense && source?.type === "credit_card";
  const cycle = { statementDay: source?.statementDay ?? null, dueDay: source?.dueDay ?? null };
  const ownsCard = sources.some((candidate) => candidate.type === "credit_card" && persons.some((person) => person.isSelf && person.id === candidate.personId));
  return {
    source,
    cycle,
    isCreditCardExpense,
    cardCycleValid: !isCreditCardExpense || isValidCardCycle(cycle),
    looksLikeCardBill: expense && source?.type !== "credit_card" && ownsCard
      && CARD_BILL.test(`${categories.find((category) => category.id === entry.categoryId)?.name ?? ""} ${entry.note}`),
  };
}

function useTransactionForm({ existing, refundOf, investmentRefund }: { existing?: ExistingTx; refundOf?: ExistingTx; investmentRefund: boolean }) {
  const userId = useUserId();
  const walletStarts = useWalletDrawStarts();
  const categoriesState = useCategoriesState();
  const sourcesState = useSourcesState();
  const personsState = usePersonsState();
  const transactionsState = useAllTransactionsState();
  const categories = categoriesState.data;
  const sources = sourcesState.data;
  const persons = personsState.data;
  const router = useRouter();
  const operationGuard = useOperationGuard();
  const data = combineLiveStates([categoriesState, sourcesState, personsState]);
  const walletStart = useInvestmentProfilesState().data[0]?.startedOn ?? null;
  // Read before the write lands, so the result card can say "before → after".
  const ledgerNow = useLedgerState(yearOf(todayISO())).data;
  const isEdit = existing != null;
  // Opened as a router modal normally, but a web deep-link to /transaction has
  // no back stack — fall back to a real screen so "save" always closes it.
  const close = () => navigateBack(router, investmentRefund ? "/(tabs)/investments" : "/(tabs)/cash-flow");

  const [entry, setEntry] = useState(() => initialEntry(existing, refundOf, investmentRefund));
  const patch = React.useCallback((next: Partial<Entry>) => setEntry((current) => ({ ...current, ...next })), []);
  const [busy, setBusy] = useState(false);
  // Only what a save would write: revealing the currency row or the amount
  // options changes nothing that could be lost, so it prompts about nothing.
  const { amountMinor: _parsed, categoryId, sourceId, personChoice, ...written } = entry;
  const { allowExit } = useDirtyExitGuard(useDraftDirty(JSON.stringify({ ...written, ...(isEdit ? { categoryId, sourceId, personChoice } : {}) }), data.ready) && !busy);

  useEntryDefaults({ fresh: !isEdit && !refundOf, ready: data.ready, entry, patch, categories, sources });

  useFxRates();
  const today = todayISO();
  const rate = lookupRate(userId, entry.currency, rateDateOf(entry, today));
  // A missing or dated rate is fetched here, not left to the owner to go and find.
  const rateMissing = entry.currency !== "TRY" && (rate == null || rate.isStale);
  React.useEffect(() => {
    if (rateMissing) ensureFreshRates(userId);
  }, [rateMissing, userId]);
  // Editing a foreign-currency row must NOT silently re-price it at today's
  // rate — the transaction's TRY value was snapshotted when it occurred. So
  // while the currency and the day that priced it are unchanged, keep its
  // original fxRate; a fresh entry, a currency change or a move to another
  // day uses that day's rate, as a new entry on that day would.
  // The day as the row places it, not as `rateDateOf` resolves it: that reads
  // today for the current month, so a form open past midnight would drop the
  // stored rate without the row having moved. A day the rate cache does not
  // reach keeps the stored rate rather than leaving the edit with none.
  const placedOn = entry.dateMode === "day" ? entry.dateStr : entry.monthKey;
  const yearCategories = useYearCategories(yearOf(placedOn) || yearOf(today), entry.categoryId);
  const [storedPlacement] = useState(placedOn);
  const keepsStoredRate = placedOn === storedPlacement || rate == null;
  const historicalRateTry = existing?.currency === entry.currency && entry.currency !== "TRY" && existing.fxRate && keepsStoredRate ? Number(existing.fxRate) : null;
  const effectiveRateTry = entry.currency === "TRY" ? 1 : historicalRateTry ?? rate?.rate.rateTry ?? null;

  const personId = assignedPersonId(personChoice, persons);
  // The person ROW, not just the id: a person deleted on another device while
  // this form is open arrives by sync, and the save then refuses rather than throws.
  const selectedPerson = persons.find((person) => person.id === personId) ?? null;
  const { source: selectedSource, cycle: cardCycle, isCreditCardExpense, cardCycleValid, looksLikeCardBill } = cardContext(entry, sources, persons, categories);

  // Month mode anchors to the first of the month and marks the row dateless
  // (shown by month, kept out of "upcoming"); day mode uses the exact day. A
  // month-only card charge joins that month's statement, which the repository resolves.
  const dateless = entry.dateMode === "month";
  // A month-only transfer in the wallet's first month lands on its start day,
  // or the wallet, which counts from that day, would never see it.
  // A transfer edited within its month keeps its stored day, so one written before this rule is not moved into the wallet.
  const keptTransferDate = existing?.isAggregate && existing.type === "transfer" && monthKeyOf(existing.effectiveDate) === entry.monthKey ? existing.effectiveDate : null;
  const effectiveDate = dateless
    ? entry.entryType === "transfer" ? keptTransferDate ?? monthOnlyTransferDate(entry.monthKey, walletStart) : `${entry.monthKey}-01`
    : entry.dateStr;
  const dateValid = dateless || isISODate(entry.dateStr);
  // History before the wallet stays in the ledger only; said, not refused, so an old month can still be filled in.
  const beforeWalletNote = entry.entryType === "transfer" && walletStart != null && dateValid && effectiveDate < walletStart
    ? tr.tx.beforeWalletNote(dateLabel(walletStart))
    : null;
  const count = Number(entry.countStr);
  // Off a card ("elden") the plan keeps its own payment day: the one typed,
  // else the source's, else the purchase day.
  const onCard = selectedSource?.type === "credit_card";
  const typedDueDay = entry.dueDayStr.trim() === "" ? null : Number(entry.dueDayStr.trim());
  const handDueFallback = selectedSource?.dueDay ?? (!dateless && isISODate(entry.dateStr) ? dayOf(entry.dateStr) : null);
  const handDueValid = typedDueDay == null || isMonthDay(typedDueDay);
  const installmentValid = !entry.installment || (isValidInstallmentCount(count) && count >= 2 && selectedSource != null && (onCard || handDueValid));
  // The rule itself is in `domain/transaction-draft.ts`, where a test can hold
  // it without a renderer. This screen owns the fields; that owns the answer.
  const saveable = resolveTransactionSave({
    dataReady: data.ready, type: entry.entryType, amountMinor: entry.amountMinor, isReversal: entry.isReversal, currency: entry.currency,
    rateTry: effectiveRateTry, categoryId, person: selectedPerson, dateValid, installmentValid, cardCycleValid, installment: entry.installment,
  });
  // The expense this row refunds: the one it was opened from, or the one an
  // existing refund is already linked to.
  const refundLink = refundOf ?? transactionsState.data.find((row) => existing?.refundOfTransactionId != null && row.id === existing.refundOfTransactionId);
  const leftMinor = refundLink ? refundLeftMinor(refundLink, transactionsState.data, existing?.id) : 0;
  const refundProblem = refundProblemOf(entry, refundLink, leftMinor, refundOf != null);
  const canSave = saveable != null && refundProblem == null;
  const cardStatementPreview = isCreditCardExpense && isValidCardCycle(cardCycle) && dateValid
    ? dateless ? statementPeriod(entry.monthKey, cardCycle) : statementForPurchase(entry.dateStr, cardCycle)
    : null;

  /**
   * Confirm the write with what it DID, not merely that it happened.
   *
   * Non-blocking by construction: it is the same bar every other outcome uses,
   * it dismisses itself, and it changes nothing on screen — the live queries
   * have already delivered the row underneath it, so there is no refresh, no
   * remount and no reload behind this.
   */
  const confirmSave = (summary: SaveSummary, createdId: string | null, name: string) => {
    const parts = balanceParts(summary, ledgerNow ?? null, cardStatementPreview?.dueDate ?? effectiveDate);
    if (summary.walletDraw) parts.push(tr.sources.walletPaid);
    if (parts.length === 0 && summary.effect.forecastOnly) parts.push(tr.tx.savedForecastEffect(formatMinorCompact(summary.effect.projectedMinor)));
    if (summary.otherMonth) parts.push(tr.tx.savedOtherMonth(monthLabel(summary.otherMonth as MonthKey)));
    if (summary.kind === "updated") {
      successNotice();
      showNotice(tr.saved.updated(name), parts.length > 0 ? { text: parts.join(" · ") } : undefined);
      return;
    }
    showSaveResult({
      name,
      amountMinor: saveable!.amountMinor,
      currency: entry.currency,
      detail: parts.join(" · ") || null,
      undo: createdId ? () => deleteTransaction(userId, createdId).then(() => scheduleSync(userId)) : null,
      edit: createdId ? { label: tr.common.edit, run: () => router.push({ pathname: "/transaction", params: { id: createdId } }) } : null,
    });
  };

  const saveFailure = (e: unknown) => {
    if (e instanceof CreditCardCycleRequiredError) return tr.sources.cycleRequired;
    return e instanceof RefundExceedsExpenseError && refundLink ? tr.tx.refundTooLarge(formatMinorCompact(e.remainingMinor, refundLink.currency)) : tr.errors.saveFailed;
  };

  /**
   * A purchase in instalments starts where its date puts it: on a card on the
   * statement the purchase joins, off one on the first payment day after it.
   * What fell due since is counted, not asked, so an old purchase needs only its date.
   */
  const planDueDay = onCard ? selectedSource.dueDay ?? null : typedDueDay ?? handDueFallback;
  const planStart = !entry.installment || !dateValid || (!onCard && !handDueValid) ? null
    : onCard ? monthKeyOf(cardStatementPreview?.dueDate ?? effectiveDate)
    : deriveStartMonth(0, monthKeyOf(effectiveDate), planDueDay, effectiveDate);
  const paidSoFar = planStart != null && isValidInstallmentCount(count) ? paidByToday(planStart, count, planDueDay, todayISO()) : 0;
  const writePlan = (fxRate: string | null) => {
    return createInstallmentPlan(userId, {
      title: entry.note.trim() || tr.installments.defaultTitle(formatMinorCompact(saveable!.amountMinor, entry.currency)),
      kind: "card_installment", totalAmountMinor: saveable!.amountMinor, monthlyAmountMinor: null, installmentCount: count,
      currency: entry.currency, fxRate,
      startMonth: planStart!,
      dueDay: planDueDay, paymentSourceId: sourceId, personId: saveable!.person.id, personIsSelf: saveable!.person.isSelf,
      categoryId: saveable!.categoryId, note: entry.note.trim() || null, tryFactor: saveable!.rateTry,
    });
  };

  // The button stays live: a refused press marks what is missing instead.
  const [attempted, setAttempted] = useState(false);
  const missing = {
    amount: entry.amountMinor == null || entry.amountMinor <= 0,
    category: categoryId == null,
    count: entry.installment && !(isValidInstallmentCount(count) && count >= 2),
  };
  const refuse = () => {
    setAttempted(true);
    // A reason no field shows (a missing rate, an invalid date) still gets said.
    const shown = missing.amount || missing.category || missing.count || refundProblem != null || (isCreditCardExpense && !cardCycleValid);
    if (!shown) void appError(effectiveRateTry == null ? tr.errors.fxUnavailable : tr.required.general);
  };

  /** The bar's "Düzenle" opens a page, so it is offered only once this one is leaving: taken sooner, the way back closed that page instead. */
  const leaveThen = (report: () => void) => allowExit(() => {
    close();
    report();
  });

  /** What the result card calls the record: its note, else its kalem. */
  const savedName = entry.note.trim() || categories.find((category) => category.id === saveable?.categoryId)?.name || tr.saved.fallbackName;

  const save = (thenNew: boolean) => operationGuard.run(async () => {
    if (!canSave || !saveable) return refuse();
    setBusy(true);
    try {
      assertISODate(effectiveDate);
      const fxRate = entry.currency === "TRY" ? null : String(effectiveRateTry);
      // The same eleven fields either way — an edit patches them, a new entry
      // creates them. One literal is what stops a twelfth reaching only one path.
      const fields = {
        type: entry.entryType, amountMinor: saveable.signedAmountMinor, currency: entry.currency, fxRate, amountTryMinor: saveable.tryMinor,
        effectiveDate, isAggregate: dateless, categoryId: saveable.categoryId, paymentSourceId: sourceId, personId: saveable.person.id,
        note: entry.note.trim() || null,
      };
      // What the balance sees: the signed amount, since a refund adds, and a card
      // charge on its statement's due day, where the repository dates it.
      const balanceDate = cardStatementPreview?.dueDate ?? effectiveDate;
      const saved: SavedTransaction = {
        type: entry.entryType, amountTryMinor: saveable.tryMinor, effectiveDate: balanceDate,
        status: balanceDate <= todayISO() ? "realized" : "pending", personIsSelf: saveable.person.isSelf,
        walletDraw: isWalletDraw({ type: entry.entryType, paymentSourceId: sourceId, effectiveDate: balanceDate }, walletStarts),
      };
      if (existing) {
        await updateTransaction(userId, existing, fields);
        scheduleSync(userId);
        leaveThen(() => confirmSave(buildSaveSummary({ kind: "updated", saved, today: todayISO(), enteredFor: entry.dateStr }), null, savedName));
        return;
      }
      // A plan writes many rows across many months: no single row to open and
      // no one-row balance sentence to say, so its card names the plan instead.
      const createdId = entry.installment ? null : await addTransaction(userId, refundOf ? { ...fields, refundOfTransactionId: refundOf.id } : fields);
      const planId = entry.installment ? await writePlan(fxRate) : null;
      void kv.set(`helix.last.${entry.entryType}`, JSON.stringify({ categoryId, sourceId }));
      scheduleSync(userId);
      const report = () => {
        if (planId) {
          showSaveResult({
            name: savedName, amountMinor: saveable.amountMinor, currency: entry.currency, detail: tr.saved.plan(count),
            undo: () => deletePlan(userId, planId).then(() => scheduleSync(userId)),
          });
        } else confirmSave(buildSaveSummary({ kind: "created", saved, today: todayISO(), enteredFor: entry.dateStr }), createdId, savedName);
      };
      // Staying on the form clears only the amount; the shared bar confirms the write.
      if (thenNew) {
        setAttempted(false);
        patch({ amountRaw: "", amountMinor: null, isReversal: false, note: "" });
        report();
      } else leaveThen(report);
    } catch (e) {
      // Never surface a raw engine error (English, technical) to the user.
      devError("transaction.save", e);
      void appError(saveFailure(e));
    } finally {
      setBusy(false);
    }
  });

  const chooseEntryType = (next: EntryType) => {
    selectionTapIfChanged(entry.entryType, next);
    setEntry((current) => ({
      ...current,
      entryType: next,
      isReversal: false,
      categoryId: current.categoryId && categories.some((category) => category.id === current.categoryId && acceptsEntry(category, next)) ? current.categoryId : null,
      installment: next === "expense" && current.installment,
    }));
  };

  return {
    yearCategories, existing, refundOf, isEdit, data, entry, patch, busy, save, canSave, chooseEntryType, userId, selfId: persons.find((person) => person.isSelf)?.id ?? null,
    categories, sources, persons, personId, historicalRateTry, rate, isCreditCardExpense, cardCycleValid, looksLikeCardBill,
    attempted, missing, dateless, beforeWalletNote, installmentValid, onCard, handDueFallback, handDueValid, count, paidSoFar, cardStatementPreview, refundLink, refundLeftMinor: leftMinor, refundProblem,
    tryMinor: previewTryMinor(entry.amountMinor, entry.isReversal, effectiveRateTry),
  };
}

type TransactionFormModel = ReturnType<typeof useTransactionForm>;

/** A linked refund is an expense refund and nothing else, so the type is stated rather than offered. */
function RefundOfLine({ form }: { form: TransactionFormModel }) {
  const { palette } = useTheme();
  const link = form.refundLink!;
  return (
    <View style={{ marginBottom: spacing.md, padding: spacing.md, borderRadius: radius.md, backgroundColor: palette.surfaceAlt, gap: spacing.xs }}>
      <Body style={{ color: palette.primaryText }}>
        {tr.tx.refundOfLine(
          form.categories.find((category) => category.id === link.categoryId)?.name ?? tr.common.none,
          formatMinorCompact(link.amountMinor, link.currency),
          dateLabel(link.purchaseDate ?? link.effectiveDate),
        )}
      </Body>
      <Body muted style={{ fontSize: type.small.fontSize }}>{tr.tx.refundOfLeft(formatMinorCompact(form.refundLeftMinor, link.currency))}</Body>
      {form.refundProblem ? <Body accessibilityRole="alert" style={{ color: palette.warningText }}>{form.refundProblem}</Body> : null}
    </View>
  );
}

function EntryTypePicker({ form }: { form: TransactionFormModel }) {
  const { palette } = useTheme();
  const choices: [EntryType, string, LucideIcon, string][] = [
    ["expense", tr.tx.expense, ArrowUpRight, palette.negative],
    ["income", tr.tx.income, ArrowDownLeft, palette.positive],
    ["transfer", tr.tx.transferInvest, TrendingUp, palette.primary],
  ];
  return (
    <View role="radiogroup" accessibilityLabel={tr.tx.type} style={{ flexDirection: "row", gap: spacing.sm, marginBottom: spacing.md }}>
      {choices.map(([type, label, icon, tone]) => (
        <EntryTypeChoice key={type} label={label} icon={icon} tone={tone} selected={form.entry.entryType === type} onPress={() => form.chooseEntryType(type)} />
      ))}
    </View>
  );
}

/** One line under the amount, since most entries need neither: a refund switch and the currency, each opening only what it asks for. */
function AmountOptions({ form }: { form: TransactionFormModel }) {
  const { palette } = useTheme();
  const { entry, patch } = form;
  const { entryType, isReversal } = entry;
  const canReverse = entryType !== "transfer" || (form.isEdit && isReversal);
  const chipPressStyle = (selected: boolean) => optionChipPressStyle(palette, selected);
  const ink = (selected: boolean) => (selected ? palette.primaryText : palette.text);
  const hintStyle = { fontSize: type.small.fontSize, marginBottom: spacing.md };
  return (
    <>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginBottom: spacing.md }}>
        {canReverse ? (
          <Pressable
            testID="transaction-reversal"
            accessibilityRole="switch"
            accessibilityLabel={tr.tx.reversalLabel(entryType)}
            accessibilityState={{ checked: isReversal }}
            aria-checked={isReversal}
            onPress={() => patch(isReversal ? { isReversal: false } : { isReversal: true, installment: false })}
            style={chipPressStyle(isReversal)}
          >
            <Undo2 accessible={false} size={iconSize.control} color={ink(isReversal)} />
            <Text style={[type.label, { color: ink(isReversal), fontWeight: weight.semibold }]}>{tr.tx.reversalLabel(entryType)}</Text>
          </Pressable>
        ) : null}
        <CurrencySelect testID="transaction-currency" value={entry.currency} onChange={(currency) => patch({ currency })} />
      </View>
      {/* One size for every line under the chips, whichever of them speaks. */}
      {isReversal ? <Body muted style={hintStyle}>{tr.tx.reversalHint(entryType)}</Body> : null}
      {entry.currency !== "TRY" ? (
        <Body muted style={hintStyle}>
          {form.tryMinor != null
            ? `${tr.tx.tryEquivalent(formatMinorCompact(form.tryMinor))}${!form.historicalRateTry && form.rate?.isStale ? ` · ${tr.tx.staleRate}` : ""}`
            : tr.tx.rateNotFound}
        </Body>
      ) : null}
    </>
  );
}

/** Category and source are open-ended lists — a household can carry forty categories — so each reads as one dropdown row. */
function AssignmentFields({ form }: { form: TransactionFormModel }) {
  const router = useRouter();
  const { palette } = useTheme();
  const { entry, patch } = form;
  const categoryOptions = form.yearCategories
    .filter((category) => acceptsEntry(category, entry.entryType))
    .map((category) => ({ value: category.id, label: category.name, icon: categoryIconComponent(category) }));
  return (
    <>
      <Divider />
      <SectionHeader>{tr.tx.assignment}</SectionHeader>
      <Select
        testID="transaction-category"
        label={tr.tx.categoryQuestion(entry.entryType)}
        placeholder={categoryOptions.length > 0 ? tr.tx.categoryPlaceholder : tr.tx.categoryRequiredEmpty}
        options={categoryOptions}
        value={entry.categoryId}
        onChange={(categoryId) => patch({ categoryId })}
        error={form.attempted && form.missing.category ? tr.required.category : null}
        onCreate={categoryCreateAction({
          userId: form.userId, kind: entry.entryType === "income" ? "income" : "expense", isTransfer: entry.entryType === "transfer",
          categories: form.categories, onCreated: (categoryId) => patch({ categoryId }),
        })}
      />
      {entry.entryType !== "income" ? (
        <Select
          label={tr.tx.sourceQuestion}
          placeholder={tr.tx.sourcePlaceholder}
          options={form.sources.map((s) => ({ value: s.id, label: s.name, icon: <PaymentSourceLogo name={s.name} type={s.type} logoRef={s.logoRef} /> }))}
          value={entry.sourceId}
          onChange={(sourceId) => patch({ sourceId })}
          onCreate={sourceCreateActions({
            userId: form.userId, ownerId: form.selfId, sources: form.sources,
            onCreated: (sourceId) => patch({ sourceId }), openCardSetup: () => router.push("/payment-sources"),
          })}
        />
      ) : null}
      {form.looksLikeCardBill ? (
        <View accessibilityRole="alert" style={{ marginBottom: spacing.md, gap: spacing.xs }}>
          <Body style={{ color: palette.warningText }}>{tr.tx.cardBillTitle}</Body>
          <Body muted>{tr.tx.cardBillWarning}</Body>
          <View style={{ alignItems: "flex-start", marginTop: spacing.xs }}>
            <Button size="sm" variant="secondary" label={tr.tx.cardBillAction} onPress={() => router.push("/card-statement")} />
          </View>
        </View>
      ) : null}
      <PersonAssignment label={entry.entryType === "income" ? tr.tx.personIncome : entry.entryType === "transfer" ? tr.tx.personInvestment : tr.tx.personExpense} people={form.persons} value={form.personId} onChange={(personChoice) => patch({ personChoice })} />
    </>
  );
}

function AmountCard({ form }: { form: TransactionFormModel }) {
  const { entry, patch } = form;
  // Only while the field is actually showing one. See `placeholders.ts`.
  const amountPlaceholder = useRotatingPlaceholder(tr.placeholders.amount, entry.amountRaw.length === 0);
  const transfer = entry.entryType === "transfer";
  return (
    <HeroCard>
      <PanelHeader icon={WalletCards} title={tr.tx.amountDetails} description={tr.tx.amountDetailsHint} />
      {form.refundLink ? <RefundOfLine form={form} /> : <EntryTypePicker form={form} />}
      <MoneyField
        testID="transaction-amount"
        // The code alone, no flag: a flag would join the field's accessible
        // name, announced before the person could type a number.
        label={`${tr.tx.amount} · ${entry.currency}`}
        value={entry.amountRaw}
        expression={!transfer}
        placeholder={amountPlaceholder}
        error={form.attempted && form.missing.amount ? tr.required.amount : null}
        onChangeMinor={(raw, minor) => patch({
          amountRaw: transfer ? raw.replace(/^-/, "") : raw,
          amountMinor: minor == null ? null : Math.abs(minor),
          ...(!transfer && minor != null && minor < 0 ? { isReversal: true } : {}),
        })}
      />
      <AmountOptions form={form} />
      <AssignmentFields form={form} />
    </HeroCard>
  );
}

/** Where the card-cycle hint and the way to fix a missing one sit under a date field. */
function CardCycleFix({ form }: { form: TransactionFormModel }) {
  const router = useRouter();
  return form.isCreditCardExpense && !form.cardCycleValid
    ? <Button size="sm" variant="secondary" label={tr.settings.sources} onPress={() => router.push("/payment-sources")} />
    : null;
}

function TimingFields({ form }: { form: TransactionFormModel }) {
  const { entry, patch, cardStatementPreview: preview, isCreditCardExpense } = form;
  const cardNote = isCreditCardExpense ? tr.tx.cardCycleMissing : null;
  return (
    <>
      <PanelHeader icon={CalendarClock} title={tr.tx.timing} description={tr.tx.timingHint} />
      <Label>{tr.tx.whenLabel}</Label>
      <ChipPicker
        options={[{ value: "month", label: tr.tx.monthOnly }, { value: "day", label: tr.tx.specificDay }]}
        value={entry.dateMode}
        onChange={(dateMode) => patch({ dateMode })}
      />
      {form.dateless ? (
        <FieldNote
          note={preview
            ? tr.tx.cardMonthOnlyHint(monthLabel(entry.monthKey), dateLabel(preview.statementDate), dateLabel(preview.dueDate))
            : cardNote ?? tr.tx.monthOnlyHint(monthLabel(entry.monthKey))}
        >
          <MonthStepper value={entry.monthKey} onChange={(monthKey) => patch({ monthKey })} />
        </FieldNote>
      ) : (
        <FieldNote
          note={preview
            ? tr.tx.cardPurchaseHint(dateLabel(preview.statementDate), dateLabel(preview.dueDate))
            : cardNote ?? (entry.dateStr > todayISO() ? tr.tx.futureHint : tr.tx.effectiveDateHint)}
        >
          <DateField label={isCreditCardExpense ? tr.tx.cardPurchaseDate : tr.tx.effectiveDate} value={entry.dateStr} onChange={(dateStr) => patch({ dateStr })} />
        </FieldNote>
      )}
      {form.beforeWalletNote ? <Body muted style={{ fontSize: type.small.fontSize }}>{form.beforeWalletNote}</Body> : null}
      <CardCycleFix form={form} />
    </>
  );
}

function InstallmentFields({ form }: { form: TransactionFormModel }) {
  const { entry, patch } = form;
  if (form.isEdit || form.refundOf || entry.entryType !== "expense") return null;
  return (
    <View style={{ marginVertical: spacing.md }}>
      <ChipPicker
        options={[{ value: "single", label: tr.tx.singleCharge }, { value: "installment", label: tr.tx.installmentToggle }]}
        value={entry.installment ? "installment" : "single"}
        onChange={(v) => patch({ installment: v === "installment" })}
      />
      {entry.installment ? <InstallmentDetails form={form} /> : null}
    </View>
  );
}

/** Count, what the purchase date says is paid so far, and — paid by hand rather than on a card — the day each instalment falls due. */
function InstallmentDetails({ form }: { form: TransactionFormModel }) {
  const { palette } = useTheme();
  const { entry, patch } = form;
  const noSource = entry.sourceId == null;
  return (
    <>
      <Field label={tr.tx.installmentCount} value={entry.countStr} onChangeText={(countStr) => patch({ countStr })} keyboardType="number-pad" error={form.attempted && form.missing.count ? tr.required.count : null} />
      {!form.onCard && !noSource ? (
        <FieldNote note={tr.tx.handInstallmentNote}>
          <Field
            label={tr.installments.dueDayField}
            value={entry.dueDayStr}
            onChangeText={(dueDayStr) => patch({ dueDayStr })}
            keyboardType="number-pad"
            placeholder={form.handDueFallback != null ? String(form.handDueFallback) : "1"}
            error={form.handDueValid ? null : tr.tx.dueDayInvalid}
          />
        </FieldNote>
      ) : null}
      {noSource ? <Body accessibilityRole="alert" style={{ color: palette.negative }}>{tr.tx.installmentNeedsSource}</Body> : null}
      {form.installmentValid && entry.amountMinor ? <Body muted>{installmentSplitText(entry.amountMinor, form.count, entry.currency)}</Body> : null}
      {form.installmentValid && form.paidSoFar > 0 ? <Body muted>{tr.installments.paidSoFar(form.paidSoFar, form.count)}</Body> : null}
    </>
  );
}

function CompletionFields({ form }: { form: TransactionFormModel }) {
  const { entry, existing } = form;
  const attachmentsState = useAttachmentsState();
  const notePlaceholder = useRotatingPlaceholder(tr.placeholders.note, entry.note.length === 0);
  return (
    <>
      <Divider />
      <SectionHeader>{tr.tx.completion}</SectionHeader>
      <Field testID="transaction-note" label={tr.common.note} value={entry.note} onChangeText={(note) => form.patch({ note })} multiline placeholder={notePlaceholder} />
      {/* Documents belong to a row that exists: there is nothing to attach
          them to until the transaction has been saved once. */}
      {existing ? (
        <AttachmentPanel
          userId={form.userId}
          transactionId={existing.id}
          attachments={attachmentsState.data
            .filter((attachment) => attachment.transactionId === existing.id)
            .map(({ id, transactionId, fileName, storedName, mimeType, byteSize, kind }) => ({ id, transactionId, fileName, storedName, mimeType, byteSize, kind }))}
        />
      ) : null}
      {/* Only when it says something: nearly every row IS hand-entered, and
          labelling those buries a row that arrived from a spreadsheet or a statement. */}
      {existing && provenanceOf(existing) !== "manual" ? (
        <Body muted testID="transaction-provenance" style={{ fontSize: type.small.fontSize, marginBottom: spacing.md }}>
          {tr.provenance.label(tr.provenance[provenanceOf(existing)])}
        </Body>
      ) : null}
      {/* The form's own width: a pair bounded to what two buttons need rendered
          as a small block that moved with the window. */}
      <View style={{ gap: spacing.sm, width: "100%" }}>
        <Button label={tr.common.save} onPress={() => void form.save(false)} loading={form.busy} />
        {!form.isEdit ? <Button label={tr.tx.saveAndNew} variant="secondary" onPress={() => void form.save(true)} disabled={form.busy} /> : null}
      </View>
    </>
  );
}

function TransactionForm({ existing, refundOf, investmentRefund = false }: { existing?: ExistingTx; refundOf?: ExistingTx; investmentRefund?: boolean }) {
  const form = useTransactionForm({ existing, refundOf, investmentRefund });
  const title = form.isEdit ? tr.tx.edit : tr.tx.new;
  // Desktop: Enter saves (unless the note textarea or a popup has focus).
  useSubmitOnEnter(() => void form.save(false), form.canSave && !form.busy);
  if (!form.data.ready) {
    return (
      <DataGateScreen status={form.data.status} retry={form.data.retry}>
        <Stack.Screen options={{ title }} />
      </DataGateScreen>
    );
  }
  return (
    <Screen width="workspace">
      <Stack.Screen options={{ title }} />
      <DataStateNotice status={form.data.status} retry={form.data.retry} />
      <WorkspaceSplit
        testID="transaction-workspace"
        primary={<AmountCard form={form} />}
        secondary={(
          <Card>
            <TimingFields form={form} />
            <InstallmentFields form={form} />
            <CompletionFields form={form} />
          </Card>
        )}
      />
      {existing && existing.type === "expense" && existing.amountMinor > 0 && !existing.refundOfTransactionId
        ? <ExpenseRefunds expense={existing} />
        : null}
    </Screen>
  );
}
