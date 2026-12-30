/** Installments and loans, one month at a time, filterable by card; a plan with no payment that month is hidden (spec §3.1, §2.11). */

import { useState } from "react";
import { Text, View } from "react-native";
import { PaymentSourceLogo } from "../../../ui/logo";
import { useContentWidth } from "../../../ui/viewport";
import { useLocalSearchParams, useRouter, useSegments } from "expo-router";
import CreditCard from "lucide-react-native/icons/credit-card";
import Landmark from "lucide-react-native/icons/landmark";
import Plus from "lucide-react-native/icons/plus";
import Undo2 from "lucide-react-native/icons/undo-2";
import { installmentDisplayTitle, planProgress, planRowsByMonth } from "../../../domain/installments";
import { type MonthKey, monthKeyOf, todayISO } from "../../../domain/calendar";
import { formatMinorCompact } from "../../../domain/money";
import { monthLabel, tr } from "../../../i18n/tr";
import {
  useCardSettlement,
  useCategoriesState,
  usePersonsState,
  usePlansState,
  useSourcesState,
  useAllTransactionsState,
} from "../../../data/hooks";
import { combineLiveStates } from "../../../data/live-state";
import { Button, Card, CardList, CardListSkeleton, DataGateScreen, DataStateNotice, EmptyState, Heading, ListRow, MonthStepper, Row, Screen, SectionHeader, SegmentBar, Select, StatusPill } from "../../../ui/components";
import { Bars, ChartFrame, Donut, distributionDonutData, useSeriesColors } from "../../../ui/charts";
import { HeroFigure } from "../../../kit/ui/figure";
import { Segmented } from "../../../kit/ui/segmented";
import { appType, segmentedMaxWidth, spacing, type, useTheme } from "../../../ui/theme";
import { WorkspaceSplit } from "../../../ui/workspace-layout";
import { shouldUseCompactInstallmentCard, shouldUseWideWorkspace } from "../../../ui/responsive";

/** The viewed month's instalments by category; same month and filter as the header total, in Analiz's chart language so the two screens read alike. */
function InstallmentCategoryChart({
  items,
  categories,
  month,
  compact,
}: {
  items: { categoryId: string | null; amountMinor: number }[];
  categories: { id: string; name: string }[];
  month: MonthKey;
  compact: boolean;
}) {
  const colors = useSeriesColors();
  const [chartType, setChartType] = useState<"pie" | "bars">("pie");
  const byCategory = new Map<string, number>();
  let uncategorizedMinor = 0;
  let totalMinor = 0;
  for (const item of items) {
    totalMinor += item.amountMinor;
    if (item.categoryId) byCategory.set(item.categoryId, (byCategory.get(item.categoryId) ?? 0) + item.amountMinor);
    else uncategorizedMinor += item.amountMinor;
  }
  if (totalMinor <= 0) return null;
  const names = new Map(categories.map((category) => [category.id, category.name]));
  const donut = distributionDonutData(
    { expenseByCategory: byCategory, uncategorizedExpenseMinor: uncategorizedMinor, expenseTotalMinor: totalMinor, transferTotalMinor: 0, incomeTotalMinor: 0, workbookRemainderMinor: 0 },
    colors,
    (id) => names.get(id) ?? tr.common.none,
  );
  return (
    <Card testID="installments-category-chart">
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: spacing.md, marginBottom: spacing.md }}>
        <Heading style={{ marginTop: 0, marginBottom: 0, flexShrink: 1 }}>{tr.installments.byCategoryTitle(monthLabel(month))}</Heading>
        <View style={compact ? { width: "100%" } : { flexGrow: 1, flexBasis: segmentedMaxWidth(2), maxWidth: segmentedMaxWidth(2), minWidth: 160 }}>
          <Segmented
            label={tr.dashboard.chartType}
            options={[
              { id: "pie", name: tr.analysis.chartPie },
              { id: "bars", name: tr.analysis.chartBars },
            ]}
            chosen={chartType}
            onChoose={setChartType}
          />
        </View>
      </View>
      {chartType === "pie" ? (
        <Donut slices={donut.slices} supplementalSlices={donut.supplementalSlices} totalMinor={donut.totalMinor} size={compact ? 168 : 220} />
      ) : (
        <ChartFrame>
          {(chartWidth) => (
            <Bars
              width={chartWidth}
              groups={donut.slices.map((slice) => ({ label: slice.label, values: [slice.valueMinor] }))}
              series={[{ label: monthLabel(month), color: colors[0] }]}
            />
          )}
        </ChartFrame>
      )}
    </Card>
  );
}

/** Facts beside a plan's count. "x/y ödendi" assumes a card instalment is paid once its statement is due; a recorded payment is a fact, so the statement state says which. */
function PlanBadges({
  watchedBy,
  closedOn,
  refundedMinor,
  statementId,
  byStatement,
}: {
  watchedBy: string | undefined;
  closedOn: string | null;
  refundedMinor: number;
  statementId: string | undefined;
  byStatement: ReturnType<typeof useCardSettlement>["byStatement"];
}) {
  const statementState = statementId ? byStatement.get(statementId)?.state : undefined;
  return (
    <>
      {watchedBy ? <StatusPill tone="muted" label={`${tr.installments.watchOnly}: ${watchedBy}`} /> : null}
      {closedOn ? <StatusPill tone="muted" label={tr.installments.closedBadge} /> : null}
      {refundedMinor > 0 ? <StatusPill tone="muted" label={tr.installments.refundBadge(formatMinorCompact(refundedMinor))} /> : null}
      {statementState ? <StatusPill tone="muted" label={tr.installments.statementState[statementState]} /> : null}
    </>
  );
}

export default function InstallmentsScreen() {
  const plansState = usePlansState();
  const sourcesState = useSourcesState();
  const personsState = usePersonsState();
  const transactionsState = useAllTransactionsState();
  const categoriesState = useCategoriesState();
  const plans = plansState.data;
  const sources = sourcesState.data;
  const persons = personsState.data;
  const allTx = transactionsState.data;
  const router = useRouter();
  // The same screen under the table's tab and at the root, where Durum pushes it.
  const back = (useSegments() as string[])[0] === "(tabs)" ? "/(tabs)/cash-flow" : "/(tabs)";
  const { palette } = useTheme();
  const contentWidth = useContentWidth();
  const compact = shouldUseCompactInstallmentCard(contentWidth);
  // Beside the list on a desktop, under the month's total; under everything on
  // a phone, where the list is what the screen is opened for.
  const wide = shouldUseWideWorkspace(contentWidth);
  const [requestedMonth, setRequestedMonth] = useState(monthKeyOf(todayISO()));
  /** A card handed in from Yaklaşan Ödemeler seeds the filter; the picker still decides. */
  const { card } = useLocalSearchParams<{ card?: string }>();
  const [cardFilter, setCardFilter] = useState<string | null>(card ?? null);
  const { status: dataStatus, ready: dataReady, retry: retryData } = combineLiveStates([plansState, sourcesState, personsState, transactionsState, categoriesState]);
  const { byStatement } = useCardSettlement();

  const selfIds = new Set(persons.filter((p) => p.isSelf).map((p) => p.id));
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const personName = new Map(persons.map((p) => [p.id, p.name]));
  const noteByPlan = new Map<string, string>();
  for (const tx of allTx) {
    if (tx.installmentPlanId && tx.note && !noteByPlan.has(tx.installmentPlanId)) noteByPlan.set(tx.installmentPlanId, tx.note);
  }

  // The stepper walks instalment months only.
  // The view is clamped into that range, so opening outside it cannot dead-end Forward.
  const planMonths = allTx
    .filter((t) => t.installmentPlanId != null)
    .map((t) => monthKeyOf(t.effectiveDate))
    .sort();
  const currentMonth = monthKeyOf(todayISO());
  const firstPlanMonth = planMonths[0] ?? currentMonth;
  const lastPlanMonth = planMonths.at(-1) ?? currentMonth;
  // Derived, not stored: clamping through state would need an effect, and an
  // effect that corrects state on the render after the data arrives is the
  // one-frame flash of an out-of-range month.
  const viewMonth = requestedMonth < firstPlanMonth
    ? firstPlanMonth
    : requestedMonth > lastPlanMonth ? lastPlanMonth : requestedMonth;

  const { itemsByPlan, refundedByPlan, refundInMonth, statementInMonth } = planRowsByMonth(allTx, viewMonth);

  // The one installment (if any) a plan pays in the viewed month.
  const itemInMonth = (planId: string) => itemsByPlan.get(planId)?.find((it) => it.month === viewMonth);
  /** Whether the viewed month holds anything of this plan's: an instalment or a refund. */
  const inMonth = (planId: string) => itemInMonth(planId) != null || refundInMonth.has(planId);
  /** What the plan costs in the viewed month, its refunds netted out. */
  const netInMonth = (planId: string) => (itemInMonth(planId)?.amountMinor ?? 0) + (refundInMonth.get(planId) ?? 0);
  /** How far into the plan the viewed month is, or the paid count outside it. */
  const reachedNo = (planId: string, paidSoFar: number) => itemInMonth(planId)?.installmentNo ?? paidSoFar;
  /** Where the plan stands today, whichever month is viewed: the fixed line above the bar. */
  const asOfToday = (planId: string, paidSoFar: number, total: number) => {
    const today = itemsByPlan.get(planId)?.find((item) => item.month === currentMonth);
    return today
      ? tr.installments.thisMonthInstallment(monthLabel(currentMonth), today.installmentNo, total)
      : tr.installments.progress(paidSoFar, total);
  };

  // Cards with an instalment this month. No useMemo: the React Compiler memoizes it, and a manual memo over the closure would bail out.
  const cardIdsThisMonth = new Set<string>();
  for (const p of plans) {
    if (p.paymentSourceId && itemInMonth(p.id)) cardIdsThisMonth.add(p.paymentSourceId);
  }
  const cardOptions = [
    { value: "" as string, label: tr.installments.allCards },
    ...[...cardIdsThisMonth].map((id) => {
      const source = sourceById.get(id);
      return {
        value: id,
        label: source?.name ?? tr.installments.noSource,
        icon: source
          ? <PaymentSourceLogo name={source.name} type={source.type} logoRef={source.logoRef} />
          : undefined,
      };
    }),
  ];

  const matchesCard = (p: (typeof plans)[number]) => cardFilter == null || p.paymentSourceId === cardFilter;
  const activeThisMonth = (p: (typeof plans)[number]) => inMonth(p.id) && matchesCard(p);
  const selfPlans = plans.filter((p) => selfIds.has(p.personId) && activeThisMonth(p));
  const otherPlans = plans.filter((p) => !selfIds.has(p.personId) && activeThisMonth(p));

  // Header total = what this month's shown installments actually cost.
  const monthObligationMinor = selfPlans.reduce((sum, p) => sum + netInMonth(p.id), 0);
  const watchedObligationMinor = otherPlans.reduce((sum, p) => sum + netInMonth(p.id), 0);

  const renderPlan = (plan: (typeof plans)[number], watchedBy?: string) => {
    const items = itemsByPlan.get(plan.id) ?? [];
    const progress = planProgress(items);
    const refunded = refundedByPlan.get(plan.id) ?? 0;
    // The plan's own count: an imported plan can be missing rows.
    const total = Math.max(plan.installmentCount, progress.total);
    // The bar walks the viewed month; the paid tally sits to its right.
    const reached = reachedNo(plan.id, progress.paid);
    const Icon = plan.kind === "loan" ? Landmark : CreditCard;
    const title = installmentDisplayTitle(plan.title, noteByPlan.get(plan.id), tr.installments.plan);
    const amount = inMonth(plan.id) ? formatMinorCompact(netInMonth(plan.id)) : undefined;
    return (
      <ListRow
        icon={Icon}
        title={title}
        subtitle={sourceById.get(plan.paymentSourceId ?? "")?.name ?? tr.installments.noSource}
        value={amount ? <Text style={[appType.amountCell, { color: palette.text }]}>{amount}</Text> : undefined}
        says={tr.common.joined(amount, tr.installments.progress(progress.paid, total))}
        onPress={() => router.push({ pathname: "/installment-new", params: { id: plan.id } })}
        footer={(
          <View style={{ gap: spacing.sm, paddingTop: spacing.sm }}>
            <Row gap={spacing.xs} style={{ flexWrap: "wrap", rowGap: spacing.xs }}>
              <Text style={[type.small, { flexGrow: 1, color: palette.textSecondary }]}>{asOfToday(plan.id, progress.paid, total)}</Text>
              <PlanBadges watchedBy={watchedBy} closedOn={plan.closedOn} refundedMinor={refunded} statementId={statementInMonth.get(plan.id)} byStatement={byStatement} />
              {/* Moves with the bar under it: both say where the plan is in the month on screen. */}
              <StatusPill tone="muted" label={`${reached}/${total}`} />
            </Row>
            <SegmentBar ratio={reached / Math.max(total, 1)} segments={total} tone={palette.primary} height={8} />
          </View>
        )}
      />
    );
  };

  const nothingThisMonth = selfPlans.length === 0 && otherPlans.length === 0;
  const categoryChart = (
    <InstallmentCategoryChart
      items={selfPlans.map((plan) => ({ categoryId: plan.categoryId, amountMinor: netInMonth(plan.id) }))}
      categories={categoriesState.data}
      month={viewMonth}
      compact={compact}
    />
  );

  const title = tr.installments.title;
  if (!dataReady) return <DataGateScreen title={title} back={back} width="workspace" status={dataStatus} retry={retryData} skeleton={<CardListSkeleton />} />;

  const eyebrow = `${tr.installments.thisMonthTotal} · ${monthLabel(viewMonth)}`;
  const monthTotal = formatMinorCompact(monthObligationMinor);

  return (
    <Screen title={title} back={back} width="workspace">
      <DataStateNotice status={dataStatus} retry={retryData} />
      <WorkspaceSplit
        testID="installments-workspace"
        primary={(
          <View>
            <MonthStepper value={viewMonth} onChange={setRequestedMonth} min={firstPlanMonth} max={lastPlanMonth} />
            <View style={{ marginBottom: spacing.md }}>
              <HeroFigure eyebrow={eyebrow} value={monthTotal} label={tr.common.withDetail(eyebrow, monthTotal)} />
            </View>
            <Card>
              <Select
                label={tr.installments.cardFilter}
                options={cardOptions}
                value={cardFilter ?? ""}
                onChange={(value) => setCardFilter(value === "" ? null : value)}
                onCreate={{ label: tr.inlineCreate.addCreditCard, run: () => router.push("/payment-sources") }}
              />
              <View style={{ gap: spacing.sm }}>
                <Button icon={Plus} label={tr.installments.newPlan} onPress={() => router.push("/installment-new")} />
                {/* A refund belongs to a purchase, so the button opens a list of purchases and not an empty form. */}
                <Button icon={Undo2} label={tr.installments.refundAdd} variant="secondary" onPress={() => router.push("/installment-refund")} />
              </View>
            </Card>
            {wide ? categoryChart : null}
          </View>
        )}
        secondary={(
          <View>
            {plans.length === 0 ? (
              <EmptyState icon={CreditCard} title={tr.installments.emptyTitle} hint={tr.installments.emptyHint} />
            ) : nothingThisMonth ? (
              <EmptyState icon={CreditCard} title={tr.installments.noneThisMonth} hint={tr.installments.noneThisMonthHint} />
            ) : null}

            <CardList items={selfPlans} keyExtractor={(p) => p.id} renderItem={(p) => renderPlan(p)} />

            {otherPlans.length > 0 ? (
              <>
                <SectionHeader description={`${tr.installments.watchedMonthTotal}: ${formatMinorCompact(watchedObligationMinor)}. ${tr.installments.watchedBalanceHint}`}>
                  {tr.installments.othersSection}
                </SectionHeader>
                <CardList items={otherPlans} keyExtractor={(p) => p.id} renderItem={(p) => renderPlan(p, personName.get(p.personId) ?? "")} />
              </>
            ) : null}
          </View>
        )}
      />
      {wide ? null : categoryChart}
    </Screen>
  );
}
