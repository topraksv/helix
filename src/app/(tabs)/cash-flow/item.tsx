/** Item breakdown: one column's value in every month of the year; a row opens the records behind its figure, or the whole month where no one item holds them. */

import { useMemo } from "react";
import { Text, View } from "react-native";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { creditCardSplitsByMonth } from "../../../domain/analytics";
import { evaluateMonthColumn, parseDefinition } from "../../../domain/computed-columns";
import { makeMonthKey, monthKeyOf, todayISO } from "../../../domain/calendar";
import { isValidItemParams, singleParam, type ItemKind } from "../../../domain/route-params";
import { formatMinorCompact } from "../../../domain/money";
import {
  useCategoriesState,
  useComputedColumnsState,
  useLedgerState,
  useTxLike,
  useSourcesState,
} from "../../../data/hooks";
import { combineLiveStates } from "../../../data/live-state";
import { monthLabel, monthName, tr } from "../../../i18n/tr";
import { Amount, Card, DataGateScreen, DataStateNotice, Divider, ProgressBar, Screen } from "../../../ui/components";
import { Figure } from "../../../kit/ui/figure";
import { interactionBleed, interactionSurface } from "../../../kit/ui/interaction";
import { Press } from "../../../kit/ui/press";
import { appType, controlSize, radius, spacing, type, useTheme, weight } from "../../../ui/theme";

/** Wide enough for the longest month, so twelve bars share an origin and can be compared. */
const MONTH_COLUMN = 64;
/** Holds the widest figure the compact format leaves whole, "-₺999.999,99". */
const AMOUNT_COLUMN = 108;

/**
 * `col`, `year` and `kind` are hostile input — the route is directly
 * addressable and Expo Router yields `string[]` for a repeated query key.
 * Validate before ANY of them reaches a query or a month-key derivation, and
 * recover to the table the way every other hostile deep link does.
 */
export default function ItemBreakdownScreen() {
  const { col, label, year: yearParam, kind } = useLocalSearchParams<{ col: string; label: string; year: string; kind: string }>();
  const params = isValidItemParams(col, yearParam, kind);
  if (!params) return <Redirect href="/(tabs)/cash-flow" />;
  return <ItemBreakdown col={params.col} year={params.year} kind={params.kind} label={singleParam(label)} />;
}

function ItemBreakdown({
  col,
  year,
  kind,
  label,
}: {
  col: string;
  year: number;
  kind: ItemKind;
  label: string | null;
}) {
  const router = useRouter();
  const { palette } = useTheme();
  const ledgerState = useLedgerState(year);
  const computedState = useComputedColumnsState();
  const sourcesState = useSourcesState();
  const categoriesState = useCategoriesState();
  const bundle = ledgerState.data;
  const computed = computedState.data;
  const sources = sourcesState.data;
  const categories = categoriesState.data;
  const today = todayISO();
  const currentMonth = monthKeyOf(today);
  const { status: dataStatus, ready: dataReady, retry: retryData } = combineLiveStates([ledgerState, computedState, sourcesState, categoriesState]);

  const creditCardIds = useMemo(
    () => new Set(sources.filter((src) => src.type === "credit_card").map((src) => src.id)),
    [sources],
  );
  const txLike = useTxLike();

  const dataByMonth = new Map((bundle?.yearMonths ?? []).map((month) => [month.month, month]));
  // One batched creditCardSplit for all twelve months; per-row calls rescan the ledger twelve times.
  const cardSplits = useMemo(
    () => creditCardSplitsByMonth(txLike, creditCardIds, today),
    [txLike, creditCardIds, today],
  );
  const compDef = kind === "computed" ? computed.find((column) => column.id === col) : null;
  const liveCategoryIds = new Set(categories.map((category) => category.id));
  const rows = Array.from({ length: 12 }, (_, index) => {
    const month = makeMonthKey(year, index + 1);
    const ledgerMonth = dataByMonth.get(month) ?? null;
    let value: number | null = 0;
    if (!ledgerMonth) value = null;
    else if (kind === "computed") {
      if (!compDef) value = null;
      else {
        try {
          value = evaluateMonthColumn(parseDefinition(JSON.parse(compDef.definition)), ledgerMonth, cardSplits.get(month));
        } catch {
          value = null;
        }
      }
    } else if (kind === "uncategorized") {
      let uncategorized = ledgerMonth.uncategorizedMinor;
      ledgerMonth.byCategory.forEach((amount, categoryId) => {
        if (!liveCategoryIds.has(categoryId)) uncategorized += amount;
      });
      value = uncategorized;
    } else {
      value = ledgerMonth.byCategory.get(col) ?? 0;
    }
    return { month, value };
  });

  const total = rows.reduce((sum, r) => sum + (r.value ?? 0), 0);
  // Over the months that hold something: a year still running would otherwise be averaged against months not lived yet.
  const recorded = rows.filter((row) => row.value).length;
  const maxMagnitude = Math.max(1, ...rows.map((row) => Math.abs(row.value ?? 0)));

  const title = label ?? tr.cashflow.monthDetail;
  if (!dataReady) return <DataGateScreen title={title} back="/(tabs)/cash-flow" status={dataStatus} retry={retryData} />;

  const yearTotal = tr.cashflow.yearTotal(year);
  return (
    <Screen title={title} back="/(tabs)/cash-flow" width="form">
      <DataStateNotice status={dataStatus} retry={retryData} />
      {bundle == null ? null : (
        <>
          <Card>
            <Text style={[type.small, { color: palette.textSecondary }]}>{yearTotal}</Text>
            <Figure value={formatMinorCompact(total)} label={tr.common.withDetail(yearTotal, formatMinorCompact(total))} style={{ ...appType.amountLead, color: palette.textStrong }} />
            {recorded > 0 ? (
              <Text style={[type.label, { color: palette.textSecondary, marginTop: spacing.xs }]}>{tr.cashflow.monthAverage(recorded, formatMinorCompact(Math.round(total / recorded)))}</Text>
            ) : null}
          </Card>
          <Card rows>
            {rows.map((r, i) => {
              const isCurrent = r.month === currentMonth;
              return (
                <View key={r.month}>
                  {i > 0 ? <Divider flush /> : null}
                  <Press
                    accessibilityRole="button"
                    accessibilityLabel={`${monthLabel(r.month)} · ${r.value == null ? tr.common.none : formatMinorCompact(r.value)}`}
                    onPress={() => router.push(kind === "category" ? { pathname: "/cell-editor", params: { month: r.month, categoryId: col } } : `/cash-flow/${r.month}`)}
                    style={(state) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: spacing.md,
                      minHeight: controlSize.regular,
                      borderRadius: radius.sm,
                      ...interactionBleed(),
                      ...interactionSurface(palette, state),
                    })}
                  >
                    <Text style={[type.label, { width: MONTH_COLUMN, color: isCurrent ? palette.accentText : palette.text, fontWeight: isCurrent ? weight.bold : weight.medium }]}>
                      {monthName(r.month)}
                    </Text>
                    <View testID="month-value-bar" style={{ flex: 1, minWidth: 32 }}>
                      <ProgressBar value={Math.abs(r.value ?? 0) / maxMagnitude} color={palette.primary} />
                    </View>
                    {/* One width whatever it holds, so every track ends on the same line. */}
                    <View style={{ width: AMOUNT_COLUMN, alignItems: "flex-end" }}>
                      {r.value == null || r.value === 0 ? (
                        <Text style={[appType.amountCell, { color: palette.textSecondary }]}>—</Text>
                      ) : (
                        <Amount testID="month-value-amount" minor={r.value} style={{ maxWidth: "100%", fontSize: appType.amountCell.fontSize }} />
                      )}
                    </View>
                  </Press>
                </View>
              );
            })}
          </Card>
        </>
      )}
    </Screen>
  );
}
