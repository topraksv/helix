/** Subscriptions: one card on what they cost and what is next, then the active, watched and passive rules. */

import React from "react";
import { Platform, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import Activity from "lucide-react-native/icons/activity";
import Plus from "lucide-react-native/icons/plus";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Repeat from "lucide-react-native/icons/repeat";
import TrendingDown from "lucide-react-native/icons/trending-down";
import TrendingUp from "lucide-react-native/icons/trending-up";
import User from "lucide-react-native/icons/user";
import { normalizedMonthlyLoadMinor } from "../../domain/analytics";
import { groupBy } from "../../domain/card-statements";
import { lastRealizedCharges, subscriptionCostSummary, variableAmountBand } from "../../domain/subscriptions";
import { addDaysISO, daysBetweenISO, type ISODate, todayISO } from "../../domain/calendar";
import { formatMinorCompact } from "../../domain/money";
import { shortDateLabel, tr } from "../../i18n/tr";
import { useAllTransactionsState, usePersonsState, usePriceHistoryState, useSubscriptionsState, useUserId } from "../../data/hooks";
import { combineLiveStates } from "../../data/live-state";
import { deleteSubscriptionWithExpected, restoreDeletedRule } from "../../data/repo";
import { scheduleSync } from "../../sync/engine";
import { Button, Card, CardList, CardListSkeleton, DataGateScreen, DataStateNotice, DisclosureChevron, Divider, EmptyState, Row, Screen, SectionHeader } from "../../ui/components";
import { Figure } from "../../kit/ui/figure";
import { interactionBleed, interactionSurface } from "../../kit/ui/interaction";
import { Press } from "../../kit/ui/press";
import { usePullSync } from "../../kit/ui/pull-sync";
import { RuleRow, type RuleBadge } from "../../ui/rule-row";
import { Logo } from "../../ui/logo";
import { Collapse } from "../../ui/motion-primitives";
import { appType, controlSize, iconSize, iconStroke, offset, radius, spacing, type, useTheme } from "../../ui/theme";
import { WorkspaceGrid } from "../../ui/workspace-layout";
import { appError } from "../../kit/ui/dialog";
import { showUndo } from "../../kit/ui/undo";
import { warningNotice } from "../../kit/ui/haptics";

type Subscriptions = ReturnType<typeof useSubscriptionsState>["data"];
type PriceHistory = ReturnType<typeof usePriceHistoryState>["data"];
type PriceChange = ReturnType<typeof subscriptionCostSummary>["recentChanges"][number];

const HORIZON_DAYS = 31;

/** What the payments of one day come to, or null where their currencies differ. A variable rule stores 0 until invoiced: its history's band or "unknown", never ₺0,00. */
function dayAmountText(payments: Subscriptions, priceHistory: PriceHistory): string | null {
  const currency = payments[0]!.currency;
  if (payments.some((payment) => payment.currency !== currency)) return null;
  const known = payments.reduce((total, payment) => total + payment.amountMinor, 0);
  const unknown = payments.filter((payment) => payment.amountMode === "variable" && payment.amountMinor === 0);
  if (unknown.length === 0) return formatMinorCompact(known, currency);
  // What is known of a mixed day is a floor, and saying so beats both a wrong total and no figure at all.
  if (payments.length > 1) return tr.subs.atLeastAmount(formatMinorCompact(known, currency));
  const band = variableAmountBand(priceHistory.filter((row) => row.subscriptionId === payments[0]!.id), currency);
  if (!band) return tr.subs.unknownAmount;
  return band.minMinor === band.maxMinor
    ? tr.subs.expectedAround(formatMinorCompact(band.minMinor, currency))
    : tr.subs.expectedBand(formatMinorCompact(band.minMinor, currency), formatMinorCompact(band.maxMinor, currency));
}

const dayName = (payments: Subscriptions): string => payments.length === 1 ? payments[0]!.name : tr.subs.sameDayPayments(payments.length);

/** Every day with a payment inside the horizon, in order. More days than the card holds are reached sideways. */
function PaymentStops({ upcoming, priceHistory }: { upcoming: Subscriptions; priceHistory: PriceHistory }) {
  const { palette } = useTheme();
  if (upcoming.length === 0) return null;
  return (
    <View testID="subscription-payment-stops" style={{ marginTop: spacing.md, gap: spacing.sm }}>
      <Text style={[type.small, { color: palette.textSecondary }]}>{tr.subs.paymentPath}</Text>
      {/* The days past the edge are out of a keyboard's reach unless the strip itself takes focus. */}
      <ScrollView horizontal focusable={Platform.OS === "web"} accessibilityLabel={tr.subs.paymentPath} showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
        {[...groupBy(upcoming, (payment) => payment.nextDueDate)].map(([date, payments]) => {
          const amount = dayAmountText(payments, priceHistory);
          return (
            <View key={date} accessible style={{ paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.md, backgroundColor: palette.surfaceAlt }}>
              <Text style={[type.label, { color: palette.textStrong }]}>{shortDateLabel(date as ISODate)}</Text>
              <Text style={[type.small, { color: palette.textSecondary }]}>{dayName(payments)}</Text>
              {amount ? <Text style={[type.small, { color: palette.textSecondary, fontVariant: ["tabular-nums"] }]}>{amount}</Text> : null}
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

/** A rule's old price and its new one. Direction is a glyph and a spoken word, never colour alone. */
function PriceChangeLine({ change }: { change: PriceChange }) {
  const { palette } = useTheme();
  const rose = change.toMinor > change.fromMinor;
  const Glyph = rose ? TrendingUp : TrendingDown;
  const [from, to] = [formatMinorCompact(change.fromMinor, change.currency), formatMinorCompact(change.toMinor, change.currency)];
  return (
    <View
      accessible
      accessibilityLabel={tr.subs.priceChangeRow(change.name, from, to, rose ? tr.subs.priceRose : tr.subs.priceFell, shortDateLabel(change.changedOn))}
      style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingVertical: spacing.sm }}
    >
      <Glyph accessible={false} size={iconSize.compact} color={rose ? palette.negativeText : palette.positiveText} strokeWidth={iconStroke.regular} />
      <Text style={[type.small, { flex: 1, minWidth: 0, color: palette.text }]}>{`${change.name} · ${shortDateLabel(change.changedOn)}`}</Text>
      <Text style={[type.small, { color: palette.textSecondary, fontVariant: ["tabular-nums"] }]}>{`${from} → ${to}`}</Text>
    </View>
  );
}

/** The last price change as one row; the ones before it open under it. */
function PriceChanges({ changes }: { changes: PriceChange[] }) {
  const { palette } = useTheme();
  const [open, setOpen] = React.useState(false);
  const [latest, ...earlier] = changes;
  if (!latest) return null;
  return (
    <>
      <Divider />
      <PriceChangeLine change={latest} />
      {earlier.length > 0 ? (
        <>
          <Press
            accessibilityRole="button"
            accessibilityLabel={tr.subs.otherPriceChanges(earlier.length)}
            aria-expanded={open}
            accessibilityState={{ expanded: open }}
            onPress={() => setOpen(!open)}
            style={(state) => ({
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              minHeight: controlSize.minimumTarget,
              borderRadius: radius.sm,
              ...interactionBleed(),
              ...interactionSurface(palette, state),
            })}
          >
            <Text style={[type.label, { color: palette.accentText }]}>{tr.subs.otherPriceChanges(earlier.length)}</Text>
            <DisclosureChevron open={open} color={palette.accentText} />
          </Press>
          <Collapse open={open}>
            {earlier.map((change) => <PriceChangeLine key={`${change.subscriptionId}:${change.changedOn}`} change={change} />)}
          </Collapse>
        </>
      ) : null}
    </>
  );
}

/** What the active rules cost a month and a year, the payment that is next, and how their prices moved. */
function SubscriptionSummary({ subscriptions, active, priceHistory, today }: {
  subscriptions: Subscriptions;
  /** The owner's own active rules; a watched person's are not theirs to pay. */
  active: Subscriptions;
  priceHistory: PriceHistory;
  today: ISODate;
}) {
  const { palette } = useTheme();
  const cost = React.useMemo(() => subscriptionCostSummary(subscriptions, priceHistory, today), [subscriptions, priceHistory, today]);
  const schedule = [...active].sort((a, b) => a.nextDueDate.localeCompare(b.nextDueDate));
  const nextDate = schedule[0]!.nextDueDate as ISODate;
  const nextPayments = schedule.filter((subscription) => subscription.nextDueDate === nextDate);
  const nextName = dayName(nextPayments);
  const nextFacts = tr.common.joined(shortDateLabel(nextDate), dayAmountText(nextPayments, priceHistory) ?? undefined);
  const horizonEnd = addDaysISO(today, HORIZON_DAYS - 1);
  const upcoming = schedule.filter((subscription) => subscription.nextDueDate <= horizonEnd);
  const automatic = active.filter((subscription) => subscription.autoPay).length;
  const manual = active.length - automatic;
  const monthly = formatMinorCompact(cost.monthlyTryMinor);
  const quiet = [type.small, { color: palette.textSecondary }] as const;
  return (
    <View testID="subscription-cost-summary">
      <Card>
        <Text style={quiet}>{tr.subs.monthlyCost}</Text>
        <Figure value={monthly} label={tr.common.withDetail(tr.subs.monthlyCost, monthly)} style={{ ...appType.amountLead, color: palette.textStrong }} />
        <Text style={[type.label, { color: palette.textSecondary, marginTop: offset.tight }]}>{tr.subs.annualCost(formatMinorCompact(cost.annualTryMinor))}</Text>
        {cost.excludedCurrencyCount > 0 ? <Text style={[quiet, { marginTop: spacing.xs }]}>{tr.subs.costExcluded(cost.excludedCurrencyCount)}</Text> : null}
        {/* A variable bill with no invoice enters the total as zero, so the omission is declared. */}
        {cost.unknownAmountCount > 0 ? <Text style={[quiet, { marginTop: spacing.xs }]}>{tr.subs.costUnknownExcluded(cost.unknownAmountCount)}</Text> : null}
        <Divider />
        <View
          testID="subscription-cycle-summary"
          accessible
          accessibilityRole="image"
          accessibilityLabel={`${tr.subs.nextCharge}: ${tr.common.joined(nextName, nextFacts)}. ${tr.subs.scheduleOverviewA11y(active.length, upcoming.length, automatic, manual)}`}
          style={{ gap: offset.tight }}
        >
          <Row gap={spacing.sm}>
            <Text style={[quiet, { flex: 1 }]}>{tr.subs.nextCharge}</Text>
            <Text style={quiet}>{tr.dashboard.inDays(Math.max(0, daysBetweenISO(today, nextDate)))}</Text>
          </Row>
          {/* The first stop below says it; past the horizon there is no stop to. */}
          {upcoming.length === 0 ? (
            <Row gap={spacing.sm} style={{ flexWrap: "wrap", rowGap: 0 }}>
              <Text style={[type.label, { flexGrow: 1, color: palette.textStrong }]}>{nextName}</Text>
              <Text style={[type.label, { color: palette.text }]}>{nextFacts}</Text>
            </Row>
          ) : null}
          <Text style={quiet}>{tr.subs.scheduleSummary(upcoming.length, automatic, manual)}</Text>
        </View>
        <PaymentStops upcoming={upcoming} priceHistory={priceHistory} />
        <PriceChanges changes={cost.recentChanges} />
      </Card>
    </View>
  );
}

export default function SubscriptionsScreen() {
  const userId = useUserId();
  const subscriptionsState = useSubscriptionsState();
  const personsState = usePersonsState();
  const transactionsState = useAllTransactionsState();
  const priceHistoryState = usePriceHistoryState();
  const subscriptions = subscriptionsState.data;
  const persons = personsState.data;
  const router = useRouter();
  const pull = usePullSync();
  const today = todayISO();
  const { status: dataStatus, ready: dataReady, retry: retryData } = combineLiveStates([subscriptionsState, personsState, transactionsState, priceHistoryState]);

  // Last realized charge per rule, so an auto-paid cycle is not read as unpaid. Memoized: it walks every transaction.
  const lastChargeBySubscription = React.useMemo(() => lastRealizedCharges(transactionsState.data), [transactionsState.data]);

  if (!dataReady) {
    return <DataGateScreen title={tr.subs.title} width="workspace" status={dataStatus} retry={retryData} skeleton={<CardListSkeleton />} />;
  }

  const activeSubs = subscriptions.filter((s) => s.isActive);
  const selfIds = new Set(persons.filter((person) => person.isSelf).map((person) => person.id));
  const active = activeSubs.filter((subscription) => selfIds.has(subscription.personId));
  const watched = activeSubs.filter((subscription) => !selfIds.has(subscription.personId));
  const passive = subscriptions.filter((s) => !s.isActive);

  const remove = async (id: string, name: string) => {
    try {
      const snapshot = await deleteSubscriptionWithExpected(userId, id);
      scheduleSync(userId);
      if (snapshot) {
        warningNotice();
        showUndo(`${name} · ${tr.common.deleted}`, () => {
          return restoreDeletedRule(userId, snapshot).then(() => scheduleSync(userId));
        }, "warning");
      }
    } catch {
      void appError(tr.errors.saveFailed);
    }
  };

  const renderSub = (s: (typeof subscriptions)[number]) => {
    const inTrial = s.trialEndDate != null && s.trialEndDate >= today;
    const lastCharge = lastChargeBySubscription.get(s.id);
    const amountUnknown = s.amountMode === "variable" && s.amountMinor === 0;
    // A watched row names its owner in the badge strip.
    const watchedPersonName = selfIds.has(s.personId)
      ? null
      : persons.find((person) => person.id === s.personId)?.name ?? null;
    const badges: RuleBadge[] = s.isActive
      ? [
          { text: tr.subs.nextDue(shortDateLabel(s.nextDueDate)) },
          ...(watchedPersonName ? [{ text: watchedPersonName, icon: User }] : []),
          ...(lastCharge ? [{ text: tr.subs.lastCharged(shortDateLabel(lastCharge)) }] : []),
          ...(s.amountMode === "variable" ? [{ text: tr.subs.variableAmountBadge, icon: Activity }] : []),
          ...(inTrial ? [{ text: tr.subs.trialEnds(shortDateLabel(s.trialEndDate!)), tone: "warning" as const }] : []),
          ...(s.autoPay ? [{ text: tr.subs.autoPay, icon: Repeat }] : []),
        ]
      : [{ text: tr.subs.canceled }];
    const openEdit = () => router.push({ pathname: "/subscription-form", params: { id: s.id } });
    return (
      <RuleRow
        key={s.id}
        leading={<Logo name={s.name} domain={s.websiteDomain} size={40} />}
        title={s.name}
        badges={badges}
        amountMinor={s.amountMinor}
        amountUnknown={amountUnknown}
        currency={s.currency}
        amountNote={
          !amountUnknown && s.intervalMonths > 1
            ? tr.subs.perMonth(formatMinorCompact(normalizedMonthlyLoadMinor(s.amountMinor, s.intervalMonths), s.currency))
            : undefined
        }
        onPress={openEdit}
        onEdit={openEdit}
        onDelete={() => void remove(s.id, s.name)}
      />
    );
  };

  return (
    <Screen
      title={tr.subs.title}
      // One shared measure across primary tabs; groups pair into columns on desktop.
      width="workspace"
      actions={<Button icon={Plus} size="sm" label={tr.common.add} accessibilityLabel={tr.subs.add} onPress={() => router.push("/subscription-form")} />}
      onRefresh={pull}
    >
      <DataStateNotice status={dataStatus} retry={retryData} />
      {active.length > 0 ? (
        <SubscriptionSummary subscriptions={subscriptions} active={active} priceHistory={priceHistoryState.data} today={today} />
      ) : null}
      {active.length === 0 && watched.length === 0 && passive.length === 0 ? (
        <EmptyState icon={RefreshCw} title={tr.subs.emptyTitle} hint={tr.subs.emptyHint} />
      ) : null}
      <WorkspaceGrid
        testID="subscription-groups"
        masses={[active.length, watched.length, passive.length]}
      >
        {active.length > 0 ? (
          <View>
            <SectionHeader>{tr.common.active}</SectionHeader>
            <CardList items={active} keyExtractor={(subscription) => subscription.id} renderItem={renderSub} />
          </View>
        ) : null}
        {watched.length > 0 ? (
          <View>
            <SectionHeader>{tr.subs.watchedSection}</SectionHeader>
            <CardList items={watched} keyExtractor={(subscription) => subscription.id} renderItem={renderSub} />
          </View>
        ) : null}
        {passive.length > 0 ? (
          <View>
            <SectionHeader>{tr.common.inactive}</SectionHeader>
            <CardList items={passive} keyExtractor={(subscription) => subscription.id} renderItem={renderSub} />
          </View>
        ) : null}
      </WorkspaceGrid>
    </Screen>
  );
}
