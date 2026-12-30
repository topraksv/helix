import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useRouter } from "expo-router";
import PartyPopper from "lucide-react-native/icons/party-popper";
import type { LucideIcon } from "lucide-react-native";
import {
  useAllTransactionsState,
  useCardSettlement,
  useCategoriesState,
  useCreditCardStatementsState,
  usePendingExpectedState,
  usePersonsState,
  useRecurringIncomesState,
  useSourcesState,
  useStatementPaymentsState,
  useSubscriptionsState,
  useUserId,
} from "../data/hooks";
import { combineLiveStates } from "../data/live-state";
import { dayOf, type ISODate, monthKeyOf, todayISO } from "../domain/calendar";
import { buildUpcomingTimeline, type UpcomingTimelineItem } from "../domain/upcoming";
import { formatMinorCompact } from "../domain/money";
import { hasUnknownAmount, isVariableSubscriptionOccurrence } from "../domain/subscriptions";
import { setExpectedAmount } from "../data/repo";
import { dateLabel, monthLabel, tr, weekdayLabel } from "../i18n/tr";
import { scheduleSync } from "../sync/engine";
import { devError } from "../services/logger";
import { useSyncStatus } from "../kit/sync/status";
import { paymentKind } from "../ui/category-icon";
import { ExpectedAmountSheet } from "../ui/expected-amount-sheet";
import { Body, Card, DataStateNotice, EmptyState, ListRow, Notice, Row, Screen, SectionHeader } from "../ui/components";
import { appType, controlSize, iconSize, iconStroke, spacing, type, useTheme } from "../ui/theme";
import { Leave, appError } from "../kit/ui/dialog";
import { showNotice } from "../kit/ui/undo";
import { successNotice } from "../kit/ui/haptics";

/** The rows under a month's heading, added up; nothing where one of them has no lira amount, or the sum would leave it out unsaid. */
function ToPay({ items }: { items: readonly UpcomingTimelineItem[] }) {
  const { palette } = useTheme();
  const owed = items.filter(({ direction }) => direction !== "in");
  if (owed.length === 0 || owed.some((item) => hasUnknownAmount(item) || item.currency !== "TRY")) return null;
  return <Text style={[type.small, { color: palette.textSecondary }]}>{tr.dashboard.upcomingToPay(formatMinorCompact(owed.reduce((sum, { amountMinor }) => sum + amountMinor, 0)))}</Text>;
}

/** The day, in a column of its own so a month reads down its leading edge, and what the row is. The heading says which month. */
function RowMark({ date, icon: Icon }: { date: ISODate; icon: LucideIcon }) {
  const { palette } = useTheme();
  return (
    <Row gap={spacing.sm} accessible={false}>
      <View style={{ width: controlSize.compact, alignItems: "center" }}>
        <Text style={[type.button, { color: palette.textStrong }]}>{dayOf(date)}</Text>
        <Text style={[type.caption, { color: palette.textSecondary }]}>{weekdayLabel(date)}</Text>
      </View>
      <Icon accessible={false} size={iconSize.control} color={palette.textSecondary} strokeWidth={iconStroke.regular} />
    </Row>
  );
}

/** What the row comes to, with the word that qualifies it under it. */
function RowAmount({ amount, color, state }: { amount: string; color: string; state: string | undefined }) {
  const { palette } = useTheme();
  return (
    <View style={{ alignItems: "flex-end" }}>
      <Text style={[appType.amountCell, { color }]}>{amount}</Text>
      {state ? <Text style={[type.small, { color: palette.textSecondary }]}>{state}</Text> : null}
    </View>
  );
}

export default function UpcomingScreen() {
  const userId = useUserId();
  const router = useRouter();
  const sync = useSyncStatus();
  const { palette } = useTheme();
  const transactionsState = useAllTransactionsState();
  const categoriesState = useCategoriesState();
  const personsState = usePersonsState();
  const expectedState = usePendingExpectedState();
  const subscriptionsState = useSubscriptionsState();
  const incomesState = useRecurringIncomesState();
  const sourcesState = useSourcesState();
  const statementsState = useCreditCardStatementsState();
  const paymentsState = useStatementPaymentsState();
  const { status, ready, retry } = combineLiveStates([transactionsState, categoriesState, personsState, expectedState, subscriptionsState, incomesState, sourcesState, statementsState, paymentsState]);
  const categories = categoriesState.data;
  const { transactions: txLike, byStatement } = useCardSettlement();
  const statementPaidMinor = useMemo(
    () => new Map([...byStatement.values()].map((settled) => [settled.statementId, settled.paidMinor])),
    [byStatement],
  );
  const today = todayISO();
  const categoryById = useMemo(() => new Map(categories.map((category) => [category.id, category.name])), [categories]);
  // Walks every transaction the account has, so it follows the data rather than the render.
  const timeline = useMemo(() => buildUpcomingTimeline({
    expected: expectedState.data,
    transactions: txLike,
    expectedSources: [
      ...subscriptionsState.data.map((subscription) => ({
        id: subscription.id,
        name: subscription.name,
        sourceType: "subscription" as const,
        categoryName: subscription.categoryId ? categoryById.get(subscription.categoryId) ?? null : null,
      })),
      ...incomesState.data.map((income) => ({
        id: income.id,
        name: income.name,
        sourceType: "recurring_income" as const,
        categoryName: income.categoryId ? categoryById.get(income.categoryId) ?? null : null,
      })),
    ],
    categories: categories.map((category) => ({ id: category.id, name: category.name })),
    cards: sourcesState.data.filter((source) => source.type === "credit_card"),
    statements: statementsState.data,
    statementPaidMinor,
    today,
  }), [expectedState.data, txLike, subscriptionsState.data, incomesState.data, categories, categoryById, sourcesState.data, statementsState.data, statementPaidMinor, today]);
  const grouped = useMemo(() => [...timeline.reduce((groups, item) => {
    const month = monthKeyOf(item.date);
    const current = groups.get(month) ?? [];
    current.push(item);
    groups.set(month, current);
    return groups;
  }, new Map<string, UpcomingTimelineItem[]>()).entries()], [timeline]);
  const subscriptionById = useMemo(() => new Map(subscriptionsState.data.map((subscription) => [subscription.id, subscription])), [subscriptionsState.data]);
  /** What pays a rule or an entry, by name. A statement's row is already named after its card. */
  const paidWith = useMemo(() => {
    const names = new Map(sourcesState.data.map((source) => [source.id, source.name]));
    return new Map([...subscriptionsState.data, ...txLike.filter((tx) => tx.status === "pending")].map(({ id, paymentSourceId }) => [id, names.get(paymentSourceId ?? "")]));
  }, [sourcesState.data, subscriptionsState.data, txLike]);
  const [editingAmount, setEditingAmount] = useState<UpcomingTimelineItem | null>(null);

  const isVariableSubscription = (item: UpcomingTimelineItem) =>
    item.kind === "expected"
    && item.expectedId != null
    && isVariableSubscriptionOccurrence({ kind: item.sourceType, refId: item.refId }, subscriptionById);

  const openItem = (item: UpcomingTimelineItem) => {
    if (item.status === "late") return router.push("/attention");
    if (isVariableSubscription(item)) return setEditingAmount(item);
    if (item.kind === "transaction") return router.push({ pathname: "/transaction", params: { id: item.refId } });
    if (item.sourceType === "subscription") return router.push({ pathname: "/subscription-form", params: { id: item.refId } });
    if (item.sourceType === "recurring_income") return router.push("/incomes");
    // The statement's own screen answers "what is on it, and is it paid?"; the catch-all below is the screen for adding a card.
    if (item.sourceType === "card_statement") {
      return router.push({ pathname: "/card-statement", params: { card: item.refId, ...(item.statementId ? { statement: item.statementId } : {}) } });
    }
    return router.push("/payment-sources");
  };

  const saveAmount = async (amountMinor: number) => {
    if (!editingAmount?.expectedId) return;
    await setExpectedAmount(userId, editingAmount.expectedId, amountMinor);
    scheduleSync(userId);
    successNotice();
    showNotice(tr.subs.amountEntrySaved);
  };

  return (
    <Screen title={tr.upcoming.title} back="/(tabs)" width="form">
      <DataStateNotice status={status} retry={retry} />
      {sync.state === "error" ? <Notice tone="warning" text={tr.upcoming.offline} /> : null}
      <Leave>
        {editingAmount ? (
          <ExpectedAmountSheet
            currency={editingAmount.currency}
            currentMinor={editingAmount.amountMinor}
            isEstimated={editingAmount.amountIsEstimated === true}
            onSave={saveAmount}
            onClose={() => setEditingAmount(null)}
            onError={(error) => {
              devError("upcoming.amount", error);
              void appError(tr.errors.saveFailed);
            }}
          />
        ) : null}
      </Leave>
      {!ready ? null : grouped.length === 0 ? (
        <EmptyState icon={PartyPopper} title={tr.dashboard.noUpcoming} hint={tr.dashboard.upcomingHint} />
      ) : (
        <>
          <Body muted>{tr.dashboard.upcomingHint}</Body>
          {grouped.map(([month, items]) => (
            <View key={month}>
              <SectionHeader trailing={<ToPay items={items} />}>{monthLabel(month)}</SectionHeader>
              <Card rows>
                {items.map((item) => {
                  const unknown = hasUnknownAmount(item);
                  const comesIn = item.direction === "in";
                  const kind = paymentKind(item, subscriptionById);
                  const amount = unknown ? tr.subs.unknownAmount : `${comesIn ? "+" : ""}${formatMinorCompact(comesIn ? item.amountMinor : -item.amountMinor, item.currency)}`;
                  const color = unknown ? palette.textSecondary : comesIn ? palette.positiveText : palette.negativeText;
                  const state = tr.common.joined(item.status === "late" ? tr.dashboard.late : undefined, item.amountIsEstimated && !unknown ? tr.subs.estimatedBadge : undefined) || undefined;
                  return (
                    <ListRow
                      key={item.key}
                      onPress={() => openItem(item)}
                      leading={<RowMark date={item.date} icon={kind.icon} />}
                      title={item.name ?? item.categoryName ?? tr.common.paymentFallback}
                      subtitle={tr.common.joined(kind.label, paidWith.get(item.refId), item.paidMinor ? tr.dashboard.cardStatementPaid(formatMinorCompact(item.paidMinor)) : undefined)}
                      value={<RowAmount amount={amount} color={color} state={state} />}
                      says={tr.common.joined(dateLabel(item.date), weekdayLabel(item.date), amount, state)}
                    />
                  );
                })}
              </Card>
            </View>
          ))}
        </>
      )}
    </Screen>
  );
}
