/**
 * Matrix cell editor (spreadsheet habit, spec follow-up): tapping a month ×
 * category cell shows its transactions, the cell note, and a quick-entry box
 * that accepts sum expressions ("300+400+500") saved as one dated row. The
 * transaction list is a real FlatList, so a 1.000+ row cell mounts lazily.
 */

import React, { useState } from "react";
import { FlatList, View } from "react-native";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import MessageSquareText from "lucide-react-native/icons/message-square-text";
import PlusCircle from "lucide-react-native/icons/circle-plus";
import Table2 from "lucide-react-native/icons/table-2";
import { addTransaction, deleteTransaction, restoreTransaction, saveCellNote } from "../data/repo";
import {
  useAttachmentsState,
  useAutoConfirmedTransactionIds,
  usePendingExpectedState,
  useCategoriesState,
  useCellNotesState,
  useLedgerState,
  usePersonsState,
  usePlansState,
  useSettledTransactionsBetweenState,
  useUserId,
  useWalletDrawStarts,
} from "../data/hooks";
import { combineLiveStates } from "../data/live-state";
import { dateForMonthEntry, firstDayOf, lastDayOf, monthKeyOf, todayISO, yearOf } from "../domain/calendar";
import { selfCellEffect, type PlannedExpectation } from "../domain/expected";
import { isValidCellParams } from "../domain/route-params";
import { installmentDisplayTitle } from "../domain/installments";
import { formatMinorCompact, parseAmountExpression } from "../domain/money";
import { categoryTableEntryType, signedBalanceEffectOf } from "../domain/transactions";
import { transactionRowDetail } from "../ui/transaction-date";
import { monthLabel, tr } from "../i18n/tr";
import { scheduleSync } from "../sync/engine";
import { Body, Card, CardActions, DataGateScreen, DataStateNotice, EmptyState, InlineEditRow, ListRow, MoneyField, PanelHeader, Screen, SectionHeader, TextField, usePageRoom } from "../ui/components";
import { ExpectationRow, TransactionRow, transactionBadge, useCardSlice } from "../ui/transaction-row";
import { INPUT_LIMITS } from "../domain/input";
import { Figure } from "../kit/ui/figure";
import { spacing, type, useTheme } from "../ui/theme";
import { useOperationGuard } from "../ui/operation-guard";
import { useDirtyExitGuard } from "../kit/ui/dirty-exit";
import { renderKeyboardSafeListScroll } from "../ui/keyboard-list";
import { appError } from "../kit/ui/dialog";
import { showUndo } from "../kit/ui/undo";
import { warningNotice } from "../kit/ui/haptics";

/**
 * Both params are hostile input: the route is directly addressable (bookmark,
 * shared link, or the Pages 404 shell resolving a bare path).
 *
 * The gate is in the outer component, so an invalid link never reaches a
 * database query; the editor below takes the validated params as required props.
 *
 * Recovery is a declarative `Redirect`, not a dead-end error screen: the
 * established contract — asserted by `e2e/resilience.spec.ts` "hostile route
 * parameters recover instead of white-screening" — is that the user lands
 * somewhere they can act from, the cash-flow table.
 */
export default function CellEditorModal() {
  const { month, categoryId } = useLocalSearchParams<{ month: string; categoryId: string }>();
  const params = isValidCellParams(month, categoryId);
  if (!params) return <Redirect href="/(tabs)/cash-flow" />;
  return <CellEditor month={params.month} categoryId={params.categoryId} />;
}

function CellEditor({ month, categoryId }: { month: string; categoryId: string }) {
  const room = usePageRoom();
  const userId = useUserId();
  const router = useRouter();
  const categoriesState = useCategoriesState();
  const personsState = usePersonsState();
  const plansState = usePlansState();
  const categories = categoriesState.data;
  const persons = personsState.data;
  const plans = plansState.data;
  const transactionsState = useSettledTransactionsBetweenState(firstDayOf(month), lastDayOf(month));
  const transactions = transactionsState.data;
  const ledgerState = useLedgerState(yearOf(month));
  const pendingExpectedState = usePendingExpectedState();
  const autoConfirmed = useAutoConfirmedTransactionIds();
  const walletStarts = useWalletDrawStarts();
  const { palette } = useTheme();
  const cardSlice = useCardSlice();
  const [entryRaw, setEntryRaw] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const operationGuard = useOperationGuard();

  const category = categories.find((c) => c.id === categoryId);
  const selfIds = new Set(persons.filter((p) => p.isSelf).map((p) => p.id));
  const planTitle = new Map(plans.map((plan) => [plan.id, plan.title]));
  const cellTx = transactions.filter((t) => t.categoryId === categoryId);
  const cellExpected = (ledgerState.data?.plannedExpectations ?? []).filter(
    (item) => item.categoryId === categoryId && monthKeyOf(item.dueDate) === month,
  );
  const selfSum = selfCellEffect(cellTx, selfIds, category?.kind ?? null, cellExpected, walletStarts);
  const openRule = (item: PlannedExpectation) =>
    router.push(item.kind === "subscription" ? { pathname: "/subscription-form", params: { id: item.refId } } : "/incomes");

  const cellNotesState = useCellNotesState();
  const attachmentsState = useAttachmentsState();
  // Which rows in this list carry a document. One pass over the account's
  // attachments rather than a query per row: the list is virtualized and a
  // per-row lookup would run on every scroll frame.
  const documented = React.useMemo(
    () => new Set(attachmentsState.data.map((attachment) => attachment.transactionId)),
    [attachmentsState.data],
  );
  const note = cellNotesState.data.find(
    (row) => row.month === month && row.categoryId === categoryId,
  );
  const { status: dataStatus, ready: dataReady, retry: retryData } = combineLiveStates([categoriesState, personsState, plansState, transactionsState, ledgerState, cellNotesState, attachmentsState, pendingExpectedState]);

  useDirtyExitGuard(
    (entryRaw.trim() !== "" || (noteDraft != null && noteDraft !== (note?.body ?? ""))) && !busy,
  );

  const entryMinor = parseAmountExpression(entryRaw);
  // A leading minus is a sign, not an expression.
  const isExpression = entryRaw.includes("+") || entryRaw.trim().slice(1).includes("-");

  const addEntry = async () => {
    const selfId = persons.find((p) => p.isSelf)?.id;
    if (!selfId || !category) return;
    // Ekle stays live: a press with nothing readable marks the field.
    if (entryMinor == null || entryMinor === 0) return setAttempted(true);
    await operationGuard.run(async () => {
      setBusy(true);
      try {
        const today = todayISO();
        // A negative amount is a reversal of this category: an expense refund
        // reduces spending, an income correction reduces income, and an
        // investment withdrawal reduces the transfer total without changing the
        // category/type invariant.
        const baseType = categoryTableEntryType(category);
        await addTransaction(userId, {
          type: baseType,
          amountMinor: entryMinor,
          currency: "TRY",
          fxRate: null,
          amountTryMinor: entryMinor,
          effectiveDate: dateForMonthEntry(month, today),
          categoryId: category.id,
          paymentSourceId: null,
          personId: selfId,
          note: isExpression ? entryRaw.trim() : null,
          // An arithmetic expression is still one dated transaction. Aggregate
          // means an intentionally dateless monthly total, not "the user typed +".
          isAggregate: false,
        });
        scheduleSync(userId);
        setEntryRaw("");
        setAttempted(false);
      } catch {
        void appError(tr.errors.saveFailed);
      } finally {
        setBusy(false);
      }
    });
  };

  const saveNote = async (body: string) => {
    if (!category) return;
    await operationGuard.run(async () => {
      setBusy(true);
      try {
        await saveCellNote(userId, month, category.id, body, note);
        scheduleSync(userId);
        setNoteDraft(null);
      } catch {
        void appError(tr.errors.saveFailed);
      } finally {
        setBusy(false);
      }
    });
  };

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

  const title = [category?.name, monthLabel(month)].filter(Boolean).join(" · ");
  const header = (
    <View>
      <DataStateNotice status={dataStatus} retry={retryData} />
      <View testID="cell-total-row" style={{ marginBottom: spacing.lg }}>
        <Body muted style={type.label}>{tr.cell.total}</Body>
        <View testID="cell-total-amount">
          <Figure value={formatMinorCompact(selfSum)} label={formatMinorCompact(selfSum)} style={{ color: palette.textStrong }} />
        </View>
      </View>

      <Card>
        <PanelHeader icon={PlusCircle} title={tr.cell.quickEntry} description={tr.cell.quickEntryHint} />
        <MoneyField
          accessibilityLabel={tr.cell.quickEntry}
          value={entryRaw}
          onChangeMinor={(raw) => setEntryRaw(raw)}
          error={attempted && (entryMinor == null || entryMinor === 0) ? tr.required.amount : null}
          expression
        />
        {entryMinor != null && isExpression ? <Body muted style={{ marginBottom: spacing.sm }}>= {formatMinorCompact(entryMinor)}</Body> : null}
        <CardActions label={tr.common.add} onSave={() => void addEntry()} loading={busy} />
      </Card>

      {noteDraft === null ? (
        <Card rows>
          <ListRow
            icon={MessageSquareText}
            title={note?.body || tr.cell.addNote}
            subtitle={note?.body ? tr.cashflow.cellNote : tr.cell.noteHint}
            chevron
            onPress={() => setNoteDraft(note?.body ?? "")}
          />
        </Card>
      ) : (
        <Card>
          <InlineEditRow
            field={(
              <TextField
                label={tr.cashflow.cellNote}
                value={noteDraft}
                onChangeText={setNoteDraft}
                maxLength={INPUT_LIMITS.note}
                multiline
                autoFocus
                placeholder={tr.cell.notePlaceholder}
              />
            )}
            onCancel={() => setNoteDraft(null)}
            dirty={noteDraft !== (note?.body ?? "")}
            onSave={() => void saveNote(noteDraft)}
            saveDisabled={busy}
          />
        </Card>
      )}

      <SectionHeader description={tr.cell.transactionsHint}>{tr.cashflow.cellTransactions}</SectionHeader>
    </View>
  );

  if (!dataReady) return <DataGateScreen title={title} back="/(tabs)/cash-flow" status={dataStatus} retry={retryData} />;

  // What has happened, then the rules' unpaid occurrences the total already counts.
  const rows = [
    ...cellTx.map((tx) => ({ id: tx.id, tx, item: null })),
    ...cellExpected.map((item) => ({ id: item.id, tx: null, item })),
  ];
  return (
    // A single cell of the ledger: two small editors and the movements behind
    // one number. That is a form, not a workspace — given the wide column the
    // movement rows put their amount 350px from their own label.
    <Screen title={title} back="/(tabs)/cash-flow" scroll="list">
      <FlatList
        data={rows}
        keyExtractor={(row) => row.id}
        contentContainerStyle={{ paddingBottom: room }}
        renderScrollComponent={renderKeyboardSafeListScroll}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustContentInsets={false}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={header}
        ListEmptyComponent={<EmptyState icon={Table2} title={tr.cashflow.emptyMonth} hint={tr.cell.emptyHint} />}
        renderItem={({ item: { tx: t, item }, index }) => {
          const divider = index < rows.length - 1;
          return (
            <View style={cardSlice({ first: index === 0, last: !divider })}>
              {item ? (
                <ExpectationRow item={item} onEdit={() => openRule(item)} divider={divider} />
              ) : (
                <TransactionRow
                  installmentTitle={t.installmentPlanId ? installmentDisplayTitle(planTitle.get(t.installmentPlanId), t.note, tr.installments.plan) : null}
                  dateText={transactionRowDetail(t)}
                  note={t.note}
                  pending={t.status === "pending"}
                  hasDocuments={documented.has(t.id)}
                  automatic={autoConfirmed.has(t.id)}
                  reversalBadge={transactionBadge(t, walletStarts)}
                  amountMinor={signedBalanceEffectOf(t.type, t.amountTryMinor, category?.kind ?? null)}
                  onEdit={() => router.push({ pathname: "/transaction", params: { id: t.id } })}
                  onDelete={() => void removeTx(t.id)}
                  divider={divider}
                />
              )}
            </View>
          );
        }}
      />
    </Screen>
  );
}
