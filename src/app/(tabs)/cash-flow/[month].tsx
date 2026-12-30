/** Month detail: per-column breakdown with transactions and cell note. One flattened FlatList, so a category with 1.000+ rows mounts lazily. */

import React, { useEffect, useState } from "react";
import { FlatList, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import ArrowLeftRight from "lucide-react-native/icons/arrow-left-right";
import CreditCard from "lucide-react-native/icons/credit-card";
import Flag from "lucide-react-native/icons/flag";
import Inbox from "lucide-react-native/icons/inbox";
import ReceiptText from "lucide-react-native/icons/receipt-text";
import Scale from "lucide-react-native/icons/scale";
import { deleteTransaction, restoreTransaction, saveCellNote } from "../../../data/repo";
import { monthFlowTotals } from "../../../domain/balance";
import { groupBy } from "../../../domain/card-statements";
import { firstDayOf, isMonthKey, lastDayOf, monthKeyOf, todayISO, yearOf } from "../../../domain/calendar";
import { selfCellEffect, type PlannedExpectation } from "../../../domain/expected";
import {
  useAttachmentsState,
  useAutoConfirmedTransactionIds,
  useBalanceColumns,
  useCategoriesState,
  useCellNotesState,
  useLedgerState,
  usePersonsState,
  usePlansState,
  useSettledTransactionsBetweenState,
  useUserId,
  useWalletDrawStarts,
} from "../../../data/hooks";
import { combineLiveStates } from "../../../data/live-state";
import { scheduleSync } from "../../../sync/engine";
import { installmentDisplayTitle } from "../../../domain/installments";
import { formatMinorCompact } from "../../../domain/money";
import { signedBalanceEffectOf } from "../../../domain/transactions";
import { transactionRowDetail } from "../../../ui/transaction-date";
import { CategoryIcon } from "../../../ui/category-icon";
import { monthLabel, tr } from "../../../i18n/tr";
import { Amount, Body, Button, Card, DataGateScreen, DataStateNotice, DisclosureChevron, EmptyState, Heading, ListRow, Row, Screen, SectionHeader, Spread, TextField, usePageRoom } from "../../../ui/components";
import { ExpectationRow, TransactionRow, transactionBadge, useCardSlice } from "../../../ui/transaction-row";
import { INPUT_LIMITS } from "../../../domain/input";
import { HeroFigure } from "../../../kit/ui/figure";
import { Press } from "../../../kit/ui/press";
import { selectionTapIfChanged, warningNotice } from "../../../kit/ui/haptics";
import { interactionBleed, interactionSurface } from "../../../kit/ui/interaction";
import { controlSize, iconSize, radius, spacing, type, useTheme } from "../../../ui/theme";
import { navigateBack } from "../../../kit/ui/navigation";
import { useDirtyExitGuard } from "../../../kit/ui/dirty-exit";
import { renderKeyboardSafeListScroll } from "../../../ui/keyboard-list";
import { appError } from "../../../kit/ui/dialog";
import { showUndo } from "../../../kit/ui/undo";

type Categories = ReturnType<typeof useCategoriesState>["data"];
type MonthTransactions = ReturnType<typeof useSettledTransactionsBetweenState>["data"];

/** The order the summary above states them in; a record whose item is gone comes last. */
const SECTIONS = [tr.cashflow.incomes, tr.cashflow.expenses, tr.cashflow.transfer, tr.common.none] as const;

type MonthListItem =
  | { kind: "summary" }
  | { kind: "empty" }
  | { kind: "section"; title: string }
  | { kind: "group-header"; categoryId: string; category: Categories[number] | undefined; txs: MonthTransactions; planned: PlannedExpectation[]; open: boolean }
  | { kind: "tx"; categoryId: string; category: Categories[number] | undefined; tx: MonthTransactions[number]; last: boolean }
  | { kind: "expected"; categoryId: string; item: PlannedExpectation; last: boolean }
  | { kind: "group-footer"; categoryId: string; category: Categories[number] | undefined };

/**
 * What the month ended on, over two sums that both close: income and expense make the net, and the opening balance,
 * the net and every other line below make the closing one.
 */
function MonthFlowSummary({ flows }: { flows: ReturnType<typeof monthFlowTotals> }) {
  const { palette } = useTheme();
  const balanceColumns = useBalanceColumns();
  const closing = formatMinorCompact(flows.closingMinor);
  const rest = [
    { icon: Flag, label: balanceColumns.openingLabel, minor: flows.openingMinor },
    { icon: ArrowLeftRight, label: tr.cashflow.transfer, minor: -flows.transferMinor },
    { icon: Scale, label: tr.cashflow.adjustment, minor: flows.adjustmentMinor },
    // A hand-paid statement moves money on the day paid, and a partial payment leaves the rest owed to the card (spec §3.7).
    { icon: CreditCard, label: tr.cashflow.cardPayments, minor: flows.cardPaymentsMinor },
    { icon: ReceiptText, label: tr.cashflow.cardOwed, minor: flows.cardOwedMinor },
  ].filter(({ minor }, at) => at === 0 || minor !== 0);
  return (
    <View testID="month-summary" style={{ gap: spacing.md }}>
      <HeroFigure
        eyebrow={balanceColumns.closingLabel}
        value={closing}
        label={tr.common.withDetail(balanceColumns.closingLabel, closing)}
        trio={[
          { label: tr.cashflow.income, value: formatMinorCompact(flows.incomeMinor), color: palette.positiveText },
          { label: tr.cashflow.expense, value: formatMinorCompact(-flows.expenseMinor), color: palette.negativeText },
          { label: tr.cashflow.net, value: formatMinorCompact(flows.incomeMinor - flows.expenseMinor) },
        ]}
      />
      <Card rows>
        {/* The mark is the size of an item's below, so every name on the page starts on one line. */}
        {rest.map(({ icon: Icon, label, minor }) => (
          <ListRow key={label} leading={<Icon accessible={false} size={iconSize.control} color={palette.textSecondary} />} title={label} value={<Amount minor={minor} />} />
        ))}
      </Card>
    </View>
  );
}

export default function MonthDetailScreen() {
  const room = usePageRoom();
  const { month } = useLocalSearchParams<{ month: string }>();
  const router = useRouter();
  const userId = useUserId();
  const categoriesState = useCategoriesState();
  const personsState = usePersonsState();
  const plansState = usePlansState();
  const categories = categoriesState.data;
  const persons = personsState.data;
  const plans = plansState.data;
  // A bad URL segment would make lastDayOf throw; query a real month, then leave.
  const validMonth = isMonthKey(month) ? month : null;
  const rangeMonth = validMonth ?? monthKeyOf(todayISO());
  const transactionsState = useSettledTransactionsBetweenState(firstDayOf(rangeMonth), lastDayOf(rangeMonth));
  const ledgerState = useLedgerState(yearOf(rangeMonth));
  const walletStarts = useWalletDrawStarts();
  const transactions = transactionsState.data;
  const bundle = ledgerState.data;
  const [expanded, setExpanded] = useState<string | null>(null);
  // Note drafts live on the screen, keyed by category: the footer editor is a
  // virtualized row, so its own state would be discarded the moment it scrolls
  // out of the render window mid-typing.
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const { palette } = useTheme();
  const slice = useCardSlice();
  useEffect(() => {
    if (!validMonth) navigateBack(router, "/(tabs)/cash-flow");
  }, [validMonth, router]);

  const ledgerMonth = bundle?.ledger.find((m) => m.month === rangeMonth);
  const personName = new Map(persons.map((p) => [p.id, p.name]));
  const selfIds = new Set(persons.filter((p) => p.isSelf).map((p) => p.id));
  const planTitle = new Map(plans.map((plan) => [plan.id, plan.title]));

  const byCategory = groupBy(transactions, (transaction) => transaction.categoryId ?? "uncategorized");
  // The summary card counts what the chain planned for this month, so each
  // category lists it too; a category holding only an expectation still gets
  // its group.
  const plannedByCategory = groupBy(
    bundle?.plannedExpectations ?? [],
    (item) => (monthKeyOf(item.dueDate) === rangeMonth ? item.categoryId ?? "uncategorized" : null),
  );

  const cellNotesState = useCellNotesState();
  const attachmentsState = useAttachmentsState();
  const autoConfirmed = useAutoConfirmedTransactionIds();
  // One pass over the attachments, not a query per row: the list is virtualized and a lookup would run every scroll frame.
  const documented = React.useMemo(
    () => new Set(attachmentsState.data.map((attachment) => attachment.transactionId)),
    [attachmentsState.data],
  );
  const cellNotes = cellNotesState.data.filter((note) => note.month === rangeMonth);
  const noteDirty = Object.entries(noteDrafts).some(
    ([categoryId, body]) => body !== (cellNotes.find((note) => note.categoryId === categoryId)?.body ?? ""),
  );
  useDirtyExitGuard(noteDirty);
  const { status: dataStatus, ready: dataReady, retry: retryData } = combineLiveStates([categoriesState, personsState, plansState, transactionsState, ledgerState, cellNotesState]);

  const removeTx = async (id: string) => {
    try {
      const snapshot = await deleteTransaction(userId, id);
      scheduleSync(userId);
      if (snapshot) {
        warningNotice();
        showUndo(tr.tx.deletedUndo, () => restoreTransaction(userId, snapshot).then(() => scheduleSync(userId)), "warning");
      }
    } catch {
      void appError(tr.errors.saveFailed);
    }
  };

  const sectionOf = (categoryId: string) => {
    const category = categories.find((c) => c.id === categoryId);
    return !category ? 3 : category.isTransfer ? 2 : category.kind === "income" ? 0 : 1;
  };
  const items: MonthListItem[] = [
    { kind: "summary" },
    ...(transactions.length === 0 && plannedByCategory.size === 0 ? [{ kind: "empty" } as const] : []),
    ...[...new Set([...byCategory.keys(), ...plannedByCategory.keys()])].sort((a, b) => sectionOf(a) - sectionOf(b)).flatMap<MonthListItem>((categoryId, at, ordered) => {
      const section = sectionOf(categoryId);
      const txs = byCategory.get(categoryId) ?? [];
      const planned = plannedByCategory.get(categoryId) ?? [];
      const category = categories.find((c) => c.id === categoryId);
      const open = expanded === categoryId;
      return [
        ...(at === 0 || sectionOf(ordered[at - 1]!) !== section ? [{ kind: "section", title: SECTIONS[section]! } as const] : []),
        { kind: "group-header", categoryId, category, txs, planned, open },
        ...(open ? txs.map((tx, index) => ({ kind: "tx" as const, categoryId, category, tx, last: index === txs.length - 1 && planned.length === 0 })) : []),
        ...(open ? planned.map((item, index) => ({ kind: "expected" as const, categoryId, item, last: index === planned.length - 1 })) : []),
        ...(open ? [{ kind: "group-footer" as const, categoryId, category }] : []),
      ];
    }),
  ];

  const renderItem = ({ item }: { item: MonthListItem }) => {
    switch (item.kind) {
      case "summary": {
        if (!ledgerMonth) return null;
        // Built from the same set as the rows below, or a future month showed a carried balance above three zeros.
        const flows = monthFlowTotals(ledgerMonth);
        return <MonthFlowSummary flows={flows} />;
      }
      case "empty":
        return <EmptyState icon={Inbox} title={tr.cashflow.emptyMonth} hint={tr.cashflow.emptyMonthHint} />;
      case "section":
        return <SectionHeader>{item.title}</SectionHeader>;
      case "group-header": {
        const { categoryId, category, txs, planned, open } = item;
        const title = category?.name ?? tr.common.none;
        const selfSum = selfCellEffect(txs, selfIds, category?.kind ?? null, planned, walletStarts);
        const note = cellNotes.find((n) => n.categoryId === categoryId);
        const counts = tr.cashflow.itemCounts(txs.length, planned.length);
        return (
          <View style={slice({ first: true, last: !open })}>
            <Press
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
              accessibilityLabel={tr.a11y.categorySummary(title, `${formatMinorCompact(selfSum)}. ${counts}`, Boolean(note))}
              onPress={() => {
                selectionTapIfChanged(expanded, open ? "" : categoryId);
                setExpanded(open ? null : categoryId);
              }}
              style={(state) => ({
                minHeight: controlSize.regular,
                justifyContent: "center",
                paddingVertical: spacing.sm,
                ...interactionBleed(),
                borderRadius: radius.sm,
                ...interactionSurface(palette, state),
              })}
            >
              <Spread>
                <View style={{ flex: 1, paddingRight: spacing.md }}>
                  <Row>
                    {category ? <CategoryIcon category={category} size={iconSize.control} /> : null}
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Heading style={{ marginVertical: 0 }}>{title}</Heading>
                      <Body muted style={type.small}>{counts}</Body>
                    </View>
                  </Row>
                  {/* The quoted note is its own indicator; no badge. */}
                  {note ? (
                    <View
                      style={{
                        marginTop: spacing.xs,
                        paddingLeft: spacing.sm,
                        borderLeftWidth: 2,
                        borderLeftColor: palette.border,
                      }}
                    >
                      <Body muted style={type.small}>{note.body}</Body>
                    </View>
                  ) : null}
                </View>
                <Row gap={spacing.sm}>
                  <Amount minor={selfSum} />
                  <DisclosureChevron open={open} />
                </Row>
              </Spread>
            </Press>
          </View>
        );
      }
      case "tx": {
        const { category, tx: t, last } = item;
        const installmentTitle = t.installmentPlanId
          ? installmentDisplayTitle(planTitle.get(t.installmentPlanId), t.note, tr.installments.plan)
          : null;
        return (
          <View style={slice({ first: false, last: false })}>
            <TransactionRow
              installmentTitle={installmentTitle}
              dateText={transactionRowDetail(t, selfIds.has(t.personId) ? null : personName.get(t.personId) ?? "")}
              note={t.note}
              pending={t.status === "pending"}
              hasDocuments={documented.has(t.id)}
              automatic={autoConfirmed.has(t.id)}
              reversalBadge={transactionBadge(t, walletStarts)}
              amountMinor={signedBalanceEffectOf(t.type, t.amountTryMinor, category?.kind ?? null)}
              onEdit={() => router.push({ pathname: "/transaction", params: { id: t.id } })}
              onDelete={() => void removeTx(t.id)}
              divider={!last}
            />
          </View>
        );
      }
      case "expected": {
        const { item: planned, last } = item;
        return (
          <View style={slice({ first: false, last: false })}>
            <ExpectationRow
              item={planned}
              onEdit={() => router.push(planned.kind === "subscription" ? { pathname: "/subscription-form", params: { id: planned.refId } } : "/incomes")}
              divider={!last}
            />
          </View>
        );
      }
      case "group-footer": {
        const existing = cellNotes.find((n) => n.categoryId === item.categoryId);
        return (
          <View style={[slice({ first: false, last: true }), { paddingBottom: spacing.md }]}>
            {item.category ? (
              <CellNoteEditor
                userId={userId}
                month={rangeMonth}
                categoryId={item.category.id}
                existing={existing}
                draft={noteDrafts[item.categoryId]}
                onDraftChange={(text) =>
                  setNoteDrafts((drafts) => ({ ...drafts, [item.categoryId]: text }))
                }
                onSaved={() =>
                  setNoteDrafts(({ [item.categoryId]: _saved, ...rest }) => rest)
                }
                onOpen={() => router.push({ pathname: "/cell-editor", params: { month: rangeMonth, categoryId: item.categoryId } })}
              />
            ) : null}
          </View>
        );
      }
    }
  };

  if (!dataReady) {
    return <DataGateScreen title={monthLabel(rangeMonth)} back="/(tabs)/cash-flow" status={dataStatus} retry={retryData} />;
  }

  return (
    // Reading measure: a summary of name/amount rows, not a grid.
    <Screen title={monthLabel(rangeMonth)} back="/(tabs)/cash-flow" scroll="list" width="form">
      <FlatList
        data={items}
        ListHeaderComponent={<DataStateNotice status={dataStatus} retry={retryData} />}
        keyExtractor={(item) =>
          item.kind === "summary" || item.kind === "empty"
            ? item.kind
            : item.kind === "section"
              ? `section:${item.title}`
            : item.kind === "tx"
              ? `tx:${item.tx.id}`
              : item.kind === "expected"
                ? `expected:${item.item.id}`
                : `${item.kind}:${item.categoryId}`
        }
        renderItem={renderItem}
        contentContainerStyle={{ paddingBottom: room }}
        renderScrollComponent={renderKeyboardSafeListScroll}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustContentInsets={false}
        showsVerticalScrollIndicator={false}
      />
    </Screen>
  );
}

/** Controlled by the screen: the draft must survive this row being virtualized out (and the group collapsing). */
function CellNoteEditor({
  userId,
  month,
  categoryId,
  existing,
  draft,
  onDraftChange,
  onSaved,
  onOpen,
}: {
  userId: string;
  month: string;
  categoryId: string;
  existing?: { id: string; body: string };
  draft: string | undefined;
  onDraftChange: (text: string) => void;
  onSaved: () => void;
  /** The cell's own page: its quick entry and everything in it. */
  onOpen: () => void;
}) {
  const text = draft ?? existing?.body ?? "";
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await saveCellNote(userId, month, categoryId, text, existing);
      scheduleSync(userId);
      onSaved();
      setSaved(true);
    } catch {
      void appError(tr.errors.saveFailed);
    } finally {
      setSaving(false);
    }
  };
  return (
    <View style={{ marginTop: spacing.sm, gap: spacing.sm }}>
      <TextField label={tr.cashflow.cellNote} value={text} onChangeText={(next) => { setSaved(false); onDraftChange(next); }} multiline maxLength={INPUT_LIMITS.note} placeholder={tr.cell.notePlaceholder} />
      <Row gap={spacing.sm} style={{ justifyContent: "space-between" }}>
        <Button label={tr.common.save} variant="secondary" size="sm" onPress={() => void save()} disabled={text === (existing?.body ?? "")} loading={saving} done={saved} />
        <Button label={tr.cashflow.openCell} variant="ghost" size="sm" onPress={onOpen} />
      </Row>
    </View>
  );
}
