/** Mali Tablo: the ledger matrix, pivotable, with a phone month-focused mode. */

import React, { useMemo, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type ScrollViewInstance,
} from "react-native";
import { useRouter, useScrollToTop } from "expo-router";
import ArrowDownLeft from "lucide-react-native/icons/arrow-down-left";
import ArrowLeftRight from "lucide-react-native/icons/arrow-left-right";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import CalendarPlus from "lucide-react-native/icons/calendar-plus";
import ChartNoAxesColumn from "lucide-react-native/icons/chart-no-axes-column";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CreditCard from "lucide-react-native/icons/credit-card";
import Flag from "lucide-react-native/icons/flag";
import Info from "lucide-react-native/icons/info";
import Pencil from "lucide-react-native/icons/pencil";
import Plus from "lucide-react-native/icons/plus";
import Sigma from "lucide-react-native/icons/sigma";
import type { LucideIcon } from "lucide-react-native";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import { monthFlowTotals, type LedgerBundle } from "../../../domain/balance";
import { groupBy } from "../../../domain/card-statements";
import { buildCashFlowMatrixModel, type CashFlowMatrixColumn } from "../../../domain/cash-flow-matrix";
import { orderLedgerCategories, resolveYearColumns, type YearLayouts } from "../../../domain/year-columns";
import { makeMonthKey, type MonthKey, monthKeyOf, monthOf, todayISO, yearOf } from "../../../domain/calendar";
import { resolveMatrixMode, type MatrixMode } from "../../../domain/matrix-preferences";
import { formatMinorCompact } from "../../../domain/money";
import { dateLabel, dayLabel, monthLabel, monthName, shortMonthLabel, tr } from "../../../i18n/tr";
import { balanceDeclarationDrift, parseBalanceDeclaration } from "../../../domain/balance-declaration";
import {
  settingValue,
  useSettingValue,
  useAllTransactionsState,
  useBalanceColumns,
  useCellNotesState,
  useCategoriesState,
  useComputedColumnsState,
  useLedgerState,
  useMatrixColorsState,
  usePersonsState,
  useSettingsMapState,
  useSourcesState,
  useTxLike,
  useUserId,
} from "../../../data/hooks";
import { combineLiveStates } from "../../../data/live-state";
import { setMatrixColor, setMatrixColorLabels } from "../../../data/repo";
import { scheduleSync } from "../../../sync/engine";
import { devError } from "../../../services/logger";
import { kv } from "../../../kit/services/kv";
import { Amount, Button, Card, DataStateNotice, FadeIn, IconButton, MonthStepper, Row, Screen, Spread, usePageRoom } from "../../../ui/components";
import { CURRENT_TINT, StickyTable, STICKY_HEADER_HEIGHT, STICKY_ROW_HEIGHT } from "../../../ui/sticky-table";
import { MatrixColorSheet } from "../../../ui/matrix-color-sheet";
import { buildColorIndex, matrixColorLabel, MATRIX_COLOR_TOKENS, parseMatrixColorLabels, resolveCellToken, type MatrixColorLabels, type MatrixColorScope, type MatrixColorToken } from "../../../domain/matrix-colors";
import { HeroFigure } from "../../../kit/ui/figure";
import { interactionSurface } from "../../../kit/ui/interaction";
import { Press } from "../../../kit/ui/press";
import { LinkCard } from "../../../kit/ui/record-row";
import { Segmented } from "../../../kit/ui/segmented";
import { alpha, appType, circle, controlSize, iconSize, iconStroke, matrixColorStyle, offset, radius, spacing, type, useTheme } from "../../../ui/theme";
import { ledgerCellWidth, shouldShortenToolCaption, shouldStartTableDetailsOpen, shouldUseWideWorkspace } from "../../../ui/responsive";
import { useContentWidth } from "../../../ui/viewport";
import { CategoryIcon } from "../../../ui/category-icon";
import { Leave, appError } from "../../../kit/ui/dialog";

type MatrixModel = ReturnType<typeof buildCashFlowMatrixModel>;

function openUncategorized(router: ReturnType<typeof useRouter>, year: number) {
  router.push({
    pathname: "/cash-flow/item",
    params: { col: "__uncategorized", label: tr.cashflow.uncategorizedLegacy, year: String(year), kind: "uncategorized" },
  });
}

/** One of the five tools over the table: its icon over a caption that is always there. */
function MatrixTool({ icon: Icon, caption, label, onPress }: { icon: LucideIcon; caption: string; label: string; onPress: () => void }) {
  const { palette } = useTheme();
  return (
    <Press
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      light
      style={(state) => ({
        // As wide as its own caption plus an even share of what is left: equal fifths wrapped the longest one.
        flexGrow: 1,
        flexShrink: 1,
        minWidth: controlSize.minimumTarget,
        minHeight: controlSize.regular,
        alignItems: "center",
        gap: offset.tight,
        paddingVertical: spacing.sm,
        paddingHorizontal: offset.tight,
        borderRadius: radius.lg,
        ...interactionSurface(palette, state),
      })}
    >
      <Icon accessible={false} size={iconSize.control} color={palette.accentText} strokeWidth={iconStroke.regular} />
      <Text style={[appType.micro, { color: palette.text, textAlign: "center" }]}>{caption}</Text>
    </Press>
  );
}

/** Device-local preferences for the matrix's independent orientations. */
const GUIDE_KEY = "helix.matrix.guide";
const LEGACY_PIN_KEY = "helix.matrix.pinned";
const ROW_PIN_KEY = "helix.matrix.pinned.rows";
const COLUMN_PIN_KEY = "helix.matrix.pinned.columns";
const PIN_KEYS = { rows: ROW_PIN_KEY, columns: COLUMN_PIN_KEY } as const;
type PinMode = keyof typeof PIN_KEYS;

const PIVOT_MODES = [
  { id: "rows" as MatrixMode, name: tr.cashflow.monthsAsRows },
  { id: "columns" as MatrixMode, name: tr.cashflow.monthsAsColumns },
  { id: "cards" as MatrixMode, name: tr.cashflow.viewCards },
];

export default function CashflowScreen() {
  const currentYear = yearOf(todayISO());
  const [year, setYear] = useState(currentYear);
  const ledgerState = useLedgerState(year);
  const categoriesState = useCategoriesState();
  const computedState = useComputedColumnsState();
  const settingsState = useSettingsMapState();
  const sourcesState = useSourcesState();
  const personsState = usePersonsState();
  const allTxState = useAllTransactionsState();
  const cellNotesState = useCellNotesState();
  const matrixColorsState = useMatrixColorsState();
  const bundle = ledgerState.data;
  const categories = categoriesState.data;
  const computed = computedState.data;
  const settings = settingsState.data;
  const hiddenComputed = useSettingValue<string[]>(settings, "computed_columns_hidden", []);
  // "You told me X; this table says Y." The declaration is the last balance the
  // user checked against a real account.
  const balanceDeclaration = parseBalanceDeclaration(settingValue<unknown>(settings, "balance_declared", null));
  const storedColorLabels = useSettingValue<unknown>(settings, "matrix_color_labels", null);
  const colorLabels = useMemo(() => parseMatrixColorLabels(storedColorLabels), [storedColorLabels]);
  const balanceDrift = balanceDeclarationDrift(balanceDeclaration, bundle?.actualBalanceMinor ?? null);
  const visibleComputed = useMemo(() => computed.filter((c) => !hiddenComputed.includes(c.id)), [computed, hiddenComputed]);
  const sources = sourcesState.data;
  const allTx = allTxState.data;
  const { status: dataStatus, retry: retryData } = combineLiveStates([ledgerState, categoriesState, computedState, settingsState, sourcesState, personsState, allTxState, cellNotesState, matrixColorsState]);
  const contentWidth = useContentWidth();
  const wide = shouldUseWideWorkspace(contentWidth);
  const router = useRouter();
  const { palette } = useTheme();
  // A phone opens on one month, which fits its width without a sideways
  // scroll; a wide workspace has room for the year-wide row mode. Once the
  // owner chooses, that persisted preference wins over device width.
  const defaultMode: MatrixMode = wide ? "rows" : "cards";
  const [mode, setMode] = useState<MatrixMode>(defaultMode);
  const [hasSavedMode, setHasSavedMode] = useState<boolean | null>(null);
  const [focusMonthNumber, setFocusMonthNumber] = useState(monthOf(todayISO()));
  const [pinnedByMode, setPinnedByMode] = useState<Record<PinMode, string | null>>({ rows: null, columns: null });
  const [tableAreaH, setTableAreaH] = useState(0);
  const [tableAreaW, setTableAreaW] = useState(0);
  // Rounded, so a sub-pixel layout report cannot rebuild the grid. A zero report is the
  // tab hidden under a form (web lays it out as display:none): taking it unmounted the
  // grid on every form open and rebuilt every cell on the way back.
  const onTableAreaLayout = React.useCallback((event: LayoutChangeEvent) => {
    const height = Math.round(event.nativeEvent.layout.height);
    const width = Math.round(event.nativeEvent.layout.width);
    if (height === 0 || width === 0) return;
    setTableAreaH((current) => (current === height ? current : height));
    setTableAreaW((current) => (current === width ? current : width));
  }, []);
  // Starts open on desktop; a close is remembered per device so the guide is not re-taught.
  const [showTableDetails, setShowTableDetails] = useState(() => shouldStartTableDetailsOpen(contentWidth));
  // The tab's repeat-press behavior needs the active month-focused scroller.
  const monthFocusScrollRef = React.useRef<ScrollViewInstance>(null);
  const tableRef = useRef<ScrollViewInstance>(null);
  const room = usePageRoom();
  React.useEffect(() => {
    void kv.get("helix.matrix.mode").then((v) => {
      setHasSavedMode(Boolean(v));
      setMode(v ? resolveMatrixMode(v) : defaultMode);
    });
    void Promise.all([kv.get(PIN_KEYS.rows), kv.get(PIN_KEYS.columns), kv.get(LEGACY_PIN_KEY)]).then(async ([rowsPin, columnsPin, legacyPin]) => {
      // The legacy key held one pin for whichever orientation was open. Seed both slots only when
      // neither new slot exists, or a deliberately cleared pin would come back.
      const hasNewPreferences = rowsPin !== null || columnsPin !== null;
      const migratedPin = !hasNewPreferences ? legacyPin || null : null;
      setPinnedByMode({
        rows: hasNewPreferences ? rowsPin || null : migratedPin,
        columns: hasNewPreferences ? columnsPin || null : migratedPin,
      });
      if (migratedPin) {
        await Promise.all([
          kv.set(ROW_PIN_KEY, migratedPin),
          kv.set(COLUMN_PIN_KEY, migratedPin),
          kv.remove(LEGACY_PIN_KEY),
        ]);
      }
    });
    void kv.get(GUIDE_KEY).then((v) => {
      if (v) setShowTableDetails(v === "true");
    });
  }, [defaultMode]);
  React.useEffect(() => {
    if (hasSavedMode === false) setMode(defaultMode);
  }, [defaultMode, hasSavedMode]);
  const changeMode = (v: MatrixMode) => {
    setMode(v);
    if (v === "cards") setShowTableDetails(false);
    setHasSavedMode(true);
    void kv.set("helix.matrix.mode", v);
  };
  // Stable callback: MatrixTable is memoized and an inline arrow would defeat it.
  const togglePin = React.useCallback((key: string) => {
    if (mode === "cards") return;
    const pinMode: PinMode = mode === "columns" ? "columns" : "rows";
    const next = pinnedByMode[pinMode] === key ? null : key;
    setPinnedByMode((current) => ({ ...current, [pinMode]: next }));
    if (pinMode === "rows") void kv.set(ROW_PIN_KEY, next ?? "");
    else void kv.set(COLUMN_PIN_KEY, next ?? "");
  }, [mode, pinnedByMode]);
  const focusMonth = makeMonthKey(year, focusMonthNumber);

  // Derived from the data, not the render: this maps the whole ledger.
  const creditCardIds = useMemo(
    () => new Set(sources.filter((src) => src.type === "credit_card").map((src) => src.id)),
    [sources],
  );
  const txLike = useTxLike();

  // The floor is the first month holding data, not the anchor: an import's anchor would otherwise offer empty years.
  const firstMonth = bundle
    ? (bundle.firstRecordedMonth != null && bundle.firstRecordedMonth > bundle.startMonth
        ? bundle.firstRecordedMonth
        : bundle.startMonth)
    : null;
  const minYear = firstMonth ? yearOf(firstMonth) : currentYear;
  const lastTransaction = allTx.at(-1);
  const lastDataYear = lastTransaction ? yearOf(lastTransaction.effectiveDate) : currentYear;
  const maxYear = Math.max(currentYear, lastDataYear);

  // Per-year columns (see domain/year-columns.ts for the resolution rules).
  const columnYears = useSettingValue<Record<string, string[]>>(settings, "column_years", {});
  const yearLayouts = useSettingValue<YearLayouts>(settings, "year_layouts", {});
  const dataCats = useMemo(() => {
    const used = new Set<string>();
    bundle?.yearMonths.forEach((m) => m.byCategory.forEach((v, cid) => { if (v !== 0) used.add(cid); }));
    return used;
  }, [bundle]);
  const orderedCategories = useMemo(() => orderLedgerCategories(categories), [categories]);
  const columnCategories = useMemo(
    () => resolveYearColumns(orderedCategories, columnYears, year, maxYear, dataCats, yearLayouts[String(year)]),
    [orderedCategories, columnYears, yearLayouts, year, maxYear, dataCats],
  );
  // Every live category id — used to expose a repair link for legacy rows whose
  // category is missing, without inventing a special non-editable table column.
  const liveCategoryIds = useMemo(() => new Set(categories.map((c) => c.id)), [categories]);
  const today = todayISO();
  const balanceColumns = useBalanceColumns();
  const tableMatrix = useMemo(
    () => bundle
      ? buildCashFlowMatrixModel({
          year,
          yearMonths: bundle.yearMonths,
          categories: columnCategories,
          computedColumns: visibleComputed,
          transactions: txLike,
          creditCardIds,
          liveCategoryIds,
          today,
          openingLabel: balanceColumns.openingLabel,
          closingLabel: balanceColumns.closingLabel,
          showOpening: balanceColumns.showOpening,
          startMonth: firstMonth ?? bundle.startMonth,
        })
      : null,
    [bundle, firstMonth, year, columnCategories, visibleComputed, txLike, creditCardIds, liveCategoryIds, today, balanceColumns],
  );

  const yearSwitcher = (
    <Row gap={0}>
      <IconButton icon={ChevronLeft} label={String(year - 1)} onPress={() => setYear(year - 1)} disabled={year <= minYear} />
      <Text style={[type.button, { color: palette.text, minWidth: controlSize.minimumTarget, textAlign: "center", fontVariant: ["tabular-nums"] }]}>{year}</Text>
      <IconButton icon={ChevronRight} label={String(year + 1)} onPress={() => setYear(year + 1)} disabled={year >= maxYear} />
    </Row>
  );

  const orientation = mode === "columns" ? "monthsAsColumns" : "monthsAsRows";
  const showTable = mode !== "cards";
  // This tab hosts its own scroller and swaps between two, so tab-press-to-top follows the mounted one.
  useScrollToTop(showTable ? tableRef : monthFocusScrollRef);
  // Named after what the items are in the view being read: the table's rows, its columns, or, in one month, themselves.
  const [editCaption, editLabel] = ({
    columns: [tr.cashflow.toolRows, tr.cashflow.editRows],
    rows: [tr.cashflow.toolColumns, tr.cashflow.editColumns],
    cards: [tr.cashflow.toolItems, tr.bulk.editItems],
  } as const)[mode];
  // Open the column/row editor as a modal so closing returns to Mali Tablo
  // (not into the Settings tab).
  const editColumns = () => router.push("/columns-editor");

  return (
    // `wide`: the one dense grid, which the workspace cap would force into sideways scrolling.
    <Screen title={tr.cashflow.title} actions={yearSwitcher} width="wide" scroll="list">
      <Spread style={{ marginBottom: spacing.md }}>
        <View style={{ flexGrow: wide ? 0 : 1 }}>
          <Button icon={Plus} label={tr.cashflow.addTransaction} onPress={() => router.push("/transaction")} />
        </View>
        {/* Not beside the layouts: there it took the width "Aylar sütunda" needs for one line. */}
        {showTable ? (
          <IconButton
            icon={Info}
            label={tr.cashflow.tableGuide}
            expanded={showTableDetails}
            onPress={() => setShowTableDetails((visible) => {
              void kv.set(GUIDE_KEY, String(!visible));
              return !visible;
            })}
          />
        ) : null}
      </Spread>
      {/* One strip at every width, so the screen is not relearned when the window changes. */}
      <Card testID="cash-flow-action-toolbar" bleed>
        <View style={{ flexDirection: "row", padding: spacing.xs }}>
          <MatrixTool icon={Pencil} caption={editCaption} label={editLabel} onPress={editColumns} />
          <MatrixTool icon={CreditCard} caption={tr.cashflow.toolInstallments} label={tr.cashflow.installments} onPress={() => router.push("/cash-flow/installments")} />
          <MatrixTool icon={ChartNoAxesColumn} caption={tr.cashflow.toolAnalysis} label={tr.cashflow.analysis} onPress={() => router.push("/cash-flow/analytics")} />
          <MatrixTool icon={CalendarPlus} caption={tr.cashflow.toolBulk} label={tr.cashflow.bulkEntry} onPress={() => router.push("/bulk-entry")} />
          <MatrixTool icon={Flag} caption={shouldShortenToolCaption(contentWidth) ? tr.cashflow.toolOpeningShort : tr.cashflow.toolOpening} label={tr.cashflow.openingLink} onPress={() => router.push("/opening-balance")} />
        </View>
      </Card>

      <DataStateNotice status={dataStatus} retry={retryData} />
      {balanceDrift != null && balanceDeclaration ? (
        // The ledger is where the mismatch is visible, so it is where the way
        // out belongs: the figure the user confirmed against a real account
        // against the one this table now computes.
        <View style={{ marginBottom: spacing.md }}>
          <LinkCard
            leading={<TriangleAlert accessible={false} size={iconSize.tile} color={palette.warningText} strokeWidth={iconStroke.quiet} />}
            title={tr.settings.balanceDriftTitle}
            detail={tr.settings.balanceDriftBody(
              formatMinorCompact(balanceDeclaration.minor),
              formatMinorCompact(bundle?.actualBalanceMinor ?? 0),
              dateLabel(balanceDeclaration.at),
            )}
            hint={tr.cashflow.openingLink}
            onOpen={() => router.push("/opening-balance")}
          />
        </View>
      ) : null}

      {/* No empty state: an unanchored ledger draws at zero, and DataStateNotice owns loading and failure. */}
      {bundle == null ? null : (
        <View style={{ flex: 1 }}>
          <View style={{ marginBottom: spacing.md }}>
            <Segmented label={tr.cashflow.tableLayout} options={PIVOT_MODES} chosen={mode} onChoose={changeMode} />
          </View>
          {/* Fade only, height in one step: animating height re-lays out the grid every frame. */}
          {showTable && tableMatrix && showTableDetails ? (
            <FadeIn>
              <TableDetailsPanel
                hasUncategorized={tableMatrix.hasUncategorized}
                uncategorizedTotal={tableMatrix.uncategorizedTotal}
                colorLabels={colorLabels}
                onOpenUncategorized={() => openUncategorized(router, year)}
              />
            </FadeIn>
          ) : null}
          {showTable ? (
            <View style={{ flex: 1 }} onLayout={onTableAreaLayout}>
              {tableAreaH > 0 ? (
                <MatrixTable
                  scrollRef={tableRef}
                  year={year}
                  bundle={bundle}
                  matrix={tableMatrix!}
                  cellNotes={cellNotesState.data}
                  orientation={orientation}
                  compact={!wide}
                  measuredHeight={tableAreaH}
                  measuredWidth={tableAreaW}
                  colors={matrixColorsState.data}
                  colorLabels={colorLabels}
                  pinnedKey={pinnedByMode[mode === "columns" ? "columns" : "rows"]}
                  onTogglePin={togglePin}
                />
              ) : null}
            </View>
          ) : (
            <ScrollView ref={monthFocusScrollRef} showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: room }}>
              <MonthFocusTable
                wide={wide}
                year={year}
                month={focusMonth}
                years={[minYear, maxYear]}
                onMonthChange={(key) => {
                  setYear(yearOf(key));
                  setFocusMonthNumber(monthOf(key));
                }}
                bundle={bundle}
                matrix={tableMatrix!}
                columnCategories={columnCategories}
                cellNotes={cellNotesState.data}
                pendingShown={settingValue<boolean>(settings, "show_pending_in_table", true)}
              />
            </ScrollView>
          )}
        </View>
      )}
    </Screen>
  );
}

/** What each item of a month still waits for: its first day where nothing has happened yet, else how many its rules still expect. */
function awaitedByItem({ txLike, plannedExpectations }: LedgerBundle, month: MonthKey): Map<string | null, string> {
  const entries = txLike.filter((tx) => tx.personIsSelf && !tx.walletDraw && monthKeyOf(tx.effectiveDate) === month);
  const settled = new Set(entries.filter((tx) => tx.status !== "pending").map((tx) => tx.categoryId));
  const coming = [
    ...plannedExpectations.filter((item) => monthKeyOf(item.dueDate) === month).map((item) => ({ id: item.categoryId, day: item.dueDate })),
    ...entries.filter((tx) => !settled.has(tx.categoryId)).map((tx) => ({ id: tx.categoryId, day: tx.effectiveDate })),
  ].sort((a, b) => a.day.localeCompare(b.day));
  return new Map([...groupBy(coming, ({ id }) => id)].map(([id, days]) => [id, tr.cashflow.awaited(dayLabel(days[0]!.day), settled.has(id) ? days.length : null)]));
}

/** Card view of the same memoized matrix model the table renders. */
function MonthFocusTable({
  wide,
  year,
  month,
  years,
  onMonthChange,
  bundle,
  matrix,
  columnCategories,
  cellNotes,
  pendingShown,
}: {
  pendingShown: boolean;
  wide: boolean;
  year: number;
  month: MonthKey;
  years: readonly [number, number];
  onMonthChange: (month: MonthKey) => void;
  bundle: LedgerBundle;
  matrix: MatrixModel;
  columnCategories: ReturnType<typeof useCategoriesState>["data"];
  cellNotes: ReturnType<typeof useCellNotesState>["data"];
}) {
  const { palette } = useTheme();
  const router = useRouter();
  const balanceColumns = useBalanceColumns();
  const monthData = bundle.yearMonths.find((item) => item.month === month);
  const flows = monthData ? monthFlowTotals(monthData) : null;
  const noteByCategory = new Map(
    cellNotes.filter((note) => note.month === month).map((note) => [note.categoryId, note.body]),
  );
  // Hidden with the amounts themselves, where the owner keeps coming entries out of the table.
  const awaited = useMemo(() => (pendingShown ? awaitedByItem(bundle, month) : null), [pendingShown, bundle, month]);
  const adjustmentNote = monthData?.adjustmentMinor
    ? tr.cashflow.adjustedCell(formatMinorCompact(monthData.adjustmentMinor))
    : undefined;

  const categoryOf = (column: CashFlowMatrixColumn) => columnCategories.find((item) => item.id === column.categoryId);
  // Named by kind and never reordered: the owner arranges the items, and `arranged` keeps each kind together.
  const groupOf = (column: CashFlowMatrixColumn): string => {
    const kind = categoryOf(column)?.kind;
    return kind === "expense" ? tr.cashflow.expenses : kind === "income" ? tr.cashflow.incomes : tr.cashflow.monthResult;
  };

  const actionFor = (column: CashFlowMatrixColumn): (() => void) | undefined => {
    if (column.categoryId) {
      return () => router.push({ pathname: "/cell-editor", params: { month, categoryId: column.categoryId! } });
    }
    if (column.key === "closing" && adjustmentNote) return () => router.push("/opening-balance");
    if (column.system) return undefined;
    return () => router.push({
      pathname: "/cash-flow/item",
      params: {
        col: column.key,
        label: column.label,
        year: String(year),
        kind: "computed",
      },
    });
  };

  return (
    <View>
      <MonthStepper value={month} onChange={onMonthChange} min={makeMonthKey(years[0], 1)} max={makeMonthKey(years[1], 12)} />

      {flows ? (
        <View testID="month-focus-card" style={{ marginBottom: spacing.md }}>
          <HeroFigure
            eyebrow={balanceColumns.closingLabel}
            value={formatMinorCompact(flows.closingMinor)}
            label={tr.common.withDetail(balanceColumns.closingLabel, formatMinorCompact(flows.closingMinor))}
            trio={[
              { icon: ArrowDownLeft, label: tr.cashflow.income, value: formatMinorCompact(flows.incomeMinor), color: palette.positiveText },
              { icon: ArrowUpRight, label: tr.cashflow.expense, value: formatMinorCompact(-flows.expenseMinor), color: palette.negativeText },
              { icon: ArrowLeftRight, label: tr.cashflow.transfer, value: formatMinorCompact(-flows.transferMinor) },
            ]}
            action={(
              <View style={{ alignItems: wide ? "flex-start" : "stretch" }}>
                <Button variant="secondary" label={tr.cashflow.openMonth} onPress={() => router.push(`/cash-flow/${month}`)} />
              </View>
            )}
          />
        </View>
      ) : null}

      <Card bleed>
        {matrix.columns.map((column, index) => {
          const category = categoryOf(column);
          const previous = matrix.columns[index - 1];
          const group = previous && groupOf(previous) === groupOf(column) ? null : groupOf(column);
          const value = column.values.get(month) ?? null;
          const printed = hasPrintableValue(value, column.system);
          const note = column.key === "closing"
            ? adjustmentNote
            : column.categoryId
              ? noteByCategory.get(column.categoryId)
              : undefined;
          const onPress = actionFor(column);
          // Said without a figure as well: a bill whose amount is not known yet is no empty item.
          const waits = awaited?.get(column.categoryId);
          const under = [waits, note].filter(Boolean).join("\n");
          return [
            group ? <MonthGroupLabel key={group} first={index === 0} name={group} /> : null,
            <Pressable
              key={column.key}
              disabled={!onPress}
              onPress={onPress}
              role={onPress ? "button" : "group"}
              accessibilityLabel={tr.a11y.matrixCell(monthLabel(month), column.label, printed ? formatMinorCompact(value) : waits ? tr.subs.unknownAmount : tr.a11y.emptyValue, Boolean(note))}
              accessibilityHint={under || undefined}
              style={(state) => ({
                minHeight: controlSize.regular,
                flexDirection: "row",
                alignItems: "center",
                paddingLeft: spacing.sm,
                paddingRight: spacing.md,
                borderBottomWidth: index < matrix.columns.length - 1 ? StyleSheet.hairlineWidth : 0,
                borderColor: palette.border,
                ...interactionSurface(palette, state),
              })}
            >
              <View
                style={{
                  width: iconSize.tile,
                  flexShrink: 0,
                  alignItems: "center",
                  marginRight: spacing.sm,
                }}
              >
                {/* One drawing language for every column mark. */}
                {column.computed ? (
                  <Sigma accessible={false} size={iconSize.control} color={palette.textSecondary} />
                ) : category ? (
                  <CategoryIcon category={category} size={iconSize.control} color={palette.accentText} />
                ) : (
                  <Flag accessible={false} size={iconSize.control} color={palette.textSecondary} />
                )}
              </View>
              <View style={{ flex: 1, minWidth: 0, paddingVertical: spacing.sm }}>
                <Text testID="table-row-label" style={[type.label, { color: onPress ? palette.text : palette.textSecondary }]}>
                  {column.label}
                </Text>
                {under ? (
                  <Text style={[type.small, { color: palette.textSecondary, marginTop: offset.tight }]}>
                    {under}
                  </Text>
                ) : null}
              </View>
              {printed ? (
                <Amount
                  testID="matrix-value"
                  minor={value}
                  colorized={false}
                  color={value < 0 ? palette.negativeText : palette.text}
                  style={[appType.amountSm, { width: 108, textAlign: "right", fontSize: type.small.fontSize }]}
                />
              ) : <Text aria-hidden style={[appType.amountSm, { color: palette.textSecondary }]}>–</Text>}
            </Pressable>,
          ];
        })}
        {matrix.hasUncategorized ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => openUncategorized(router, year)}
            style={(state) => ({ padding: spacing.md, ...interactionSurface(palette, state, { base: palette.warning + alpha.noticeTint }) })}
          >
            <Spread>
              <Text style={[type.label, { color: palette.warningText, flex: 1 }]}>{tr.cashflow.uncategorizedLegacy}</Text>
              <Amount
                minor={matrix.uncategorizedTotal}
                colorized={false}
                color={palette.warningText}
                style={{ textAlign: "right" }}
              />
            </Spread>
            <Text style={[type.small, { color: palette.textSecondary, marginTop: offset.tight }]}>{tr.cashflow.uncategorizedRepairHint}</Text>
          </Pressable>
        ) : null}
      </Card>
    </View>
  );
}

/** What the rows under it have in common, which is also what says their direction: the figures are magnitudes. */
function MonthGroupLabel({ name, first }: { name: string; first: boolean }) {
  const { palette } = useTheme();
  return (
    <Text
      accessibilityRole="header"
      aria-level={2}
      style={[type.label, {
        color: palette.textSecondary,
        paddingHorizontal: spacing.md,
        paddingTop: first ? spacing.md : spacing.lg,
        paddingBottom: spacing.sm,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderColor: palette.border,
      }]}
    >
      {name}
    </Text>
  );
}

function TableDetailsPanel({
  hasUncategorized,
  uncategorizedTotal,
  colorLabels,
  onOpenUncategorized,
}: {
  colorLabels: MatrixColorLabels | null;
  hasUncategorized: boolean;
  uncategorizedTotal: number;
  onOpenUncategorized: () => void;
}) {
  const { palette } = useTheme();
  return (
    <Card testID="cash-flow-table-details-content">
      <View style={{ gap: spacing.sm }}>
        <Text accessibilityRole="header" aria-level={2} style={[type.heading, { color: palette.textStrong }]}>{tr.cashflow.tableGuide}</Text>
        <Text style={[type.small, { color: palette.textSecondary }]}>{tr.cashflow.tableHint}</Text>
        {/* The marks use the owner's own colour names, so the guide lists them rather than a fixed sentence. */}
        <View>
          <Text style={[type.small, { color: palette.textSecondary }]}>{tr.cashflow.tableColorHint}</Text>
          <View
            accessible
            accessibilityRole="image"
            accessibilityLabel={`${tr.matrixColor.legend}: ${MATRIX_COLOR_TOKENS
              .map((token) => matrixColorLabel(token, colorLabels, tr.matrixColor.token))
              .join(", ")}`}
            style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.sm }}
          >
            {MATRIX_COLOR_TOKENS.map((token) => {
              const mark = matrixColorStyle(palette, token);
              return (
                <View
                  key={token}
                  accessible={false}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: spacing.xs,
                    paddingVertical: offset.tuck,
                    paddingHorizontal: spacing.sm,
                    borderRadius: radius.full,
                    backgroundColor: mark.fill,
                    borderLeftWidth: 3,
                    borderLeftColor: mark.edge,
                  }}
                >
                  <Text style={[type.caption, { color: palette.text }]}>
                    {matrixColorLabel(token, colorLabels, tr.matrixColor.token)}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>
        {hasUncategorized ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr.cashflow.uncategorizedLegacy}
            onPress={onOpenUncategorized}
            style={(state) => ({
              padding: spacing.sm,
              borderRadius: radius.sm,
              ...interactionSurface(palette, state, { base: palette.warning + alpha.noticeTint }),
              flexDirection: "row",
              alignItems: "center",
              gap: spacing.sm,
            })}
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[type.label, { color: palette.warningText }]}>{tr.cashflow.uncategorizedLegacy}</Text>
              <Text style={[type.small, { color: palette.textSecondary }]}>{tr.cashflow.uncategorizedRepairHint}</Text>
            </View>
            <Amount
              minor={uncategorizedTotal}
              colorized={false}
              color={uncategorizedTotal < 0 ? palette.negativeText : palette.text}
              style={{ textAlign: "right" }}
            />
            <ChevronRight accessible={false} size={iconSize.control} color={palette.textSecondary} />
          </Pressable>
        ) : null}
      </View>
    </Card>
  );
}

// Memoized: ~300 cells, and most parent renders change none of them.
const MatrixTable = React.memo(function MatrixTable({
  year,
  bundle,
  matrix,
  cellNotes,
  orientation,
  compact,
  measuredHeight,
  measuredWidth,
  pinnedKey,
  onTogglePin,
  colors,
  colorLabels,
  scrollRef,
}: {
  year: number;
  bundle: LedgerBundle;
  matrix: MatrixModel;
  cellNotes: ReturnType<typeof useCellNotesState>["data"];
  orientation: "monthsAsRows" | "monthsAsColumns";
  compact: boolean;
  measuredHeight: number;
  measuredWidth: number;
  pinnedKey: string | null;
  onTogglePin: (key: string) => void;
  colors: ReturnType<typeof useMatrixColorsState>["data"];
  /** What the owner calls each mark hue. Account-wide, never per cell. */
  colorLabels: MatrixColorLabels | null;
  scrollRef: React.RefObject<ScrollViewInstance | null>;
}) {
  const router = useRouter();
  const { palette } = useTheme();
  const userId = useUserId();
  const today = todayISO();
  const colorIndex = React.useMemo(
    () => buildColorIndex(colors.map((row) => ({
      id: row.id,
      scope: row.scope as MatrixColorScope,
      itemKey: row.itemKey,
      month: row.month,
      token: row.token,
    }))),
    [colors],
  );
  /** The owner's name for a hue, or null when nothing is marked. */
  const nameForToken = React.useCallback(
    (token: MatrixColorToken | null) => (token ? matrixColorLabel(token, colorLabels, tr.matrixColor.token) : null),
    [colorLabels],
  );
  /** Which target the colour sheet is open for, if any. */
  const [colorTarget, setColorTarget] = React.useState<
    { scope: MatrixColorScope; itemKey: string | null; month: string | null; label: string } | null
  >(null);
  const currentMonth = monthKeyOf(today);

  // Keyed on the live-query references, so an unrelated render is a no-op.
  const noteByCell = useMemo(
    () => new Map(cellNotes.map((note) => [`${note.month}:${note.categoryId}`, note.body])),
    [cellNotes],
  );
  // A reconciled month carries a marker, or its closing figure silently stops matching the flows above.
  const adjustmentByMonth = useMemo(
    () => new Map(
      bundle.yearMonths
        .filter((month) => month.adjustmentMinor !== 0)
        .map((month) => [month.month, tr.cashflow.adjustedCell(formatMinorCompact(month.adjustmentMinor))]),
    ),
    [bundle.yearMonths],
  );
  const { months, columns } = matrix;

  // Row-focused: the fixed column holds month names, so it stays narrow. Column-focused: it holds
  // user-authored names, so it gets prose width.
  // The month rail fits the longest month name; the platform floor keeps "Temmuz" from wrapping on iOS.
  const compactMonthHeadWidth = Math.max(
    96,
    Math.ceil(
      months.reduce((longest, month) => Math.max(longest, monthName(month.month).length), 0) * 7.7
        + spacing.md * 2,
    ),
  );
  const HEAD_W = orientation === "monthsAsRows"
    ? (compact ? compactMonthHeadWidth : 96)
    : (compact ? 112 : 168);
  const HEAD_HORIZONTAL_PADDING = orientation === "monthsAsRows" && compact ? spacing.md : spacing.sm;
  const visibleColumnCount = orientation === "monthsAsRows" ? columns.length : months.length;
  const longestValueChars = columns.reduce(
    (longest, column) => Math.max(
      longest,
      ...months.map((month) => {
        const value = column.values.get(month.month) ?? 0;
        return value === 0 ? 0 : formatMinorCompact(value).length;
      }),
    ),
    0,
  );
  // A user-authored column name may be a paragraph; the header only gets to
  // ask for as much width as a reasonable one needs.
  const longestHeaderChars = orientation === "monthsAsRows"
    ? columns.reduce((longest, column) => Math.max(longest, Math.min(column.label.length, 24)), 0)
    : months.reduce((longest, month) => Math.max(longest, (compact ? shortMonthLabel(month.month) : monthName(month.month)).length), 0);
  const bodyTableWidth = Math.max(1, measuredWidth - HEAD_W);
  const CELL_W = ledgerCellWidth({
    gridWidth: bodyTableWidth,
    valueChars: longestValueChars,
    headerChars: longestHeaderChars,
    columnCount: visibleColumnCount,
    compact,
  });
  const fontSize = compact ? type.caption.fontSize : type.label.fontSize;
  // Natural content height capped at the measured space: few rows shrink, many rows scroll inside.
  const rowCount = orientation === "monthsAsRows" ? months.length : columns.length;
  // Initial sizing floor; StickyTable grows headers from their text.
  const naturalTableH = STICKY_HEADER_HEIGHT + rowCount * STICKY_ROW_HEIGHT + spacing.sm;
  // A table that ends above the tab bar is as tall as its rows; a longer one runs under it and scrolls clear.
  const room = usePageRoom();
  const ends = naturalTableH <= measuredHeight - room;
  const tableHeight = ends ? naturalTableH : Math.max(160, measuredHeight);

  // Tapping a category/computed column opens its month-by-month breakdown.
  // Opening/closing balances are derived summaries — intentionally not tappable.
  const openBreakdown = React.useCallback((key: string) => {
    const col = columns.find((c) => c.key === key);
    if (!col || col.key === "opening" || col.key === "closing") return;
    router.push({
      pathname: "/cash-flow/item",
      params: {
        col: col.categoryId ?? col.key,
        label: col.label,
        year: String(year),
        kind: col.categoryId ? "category" : "computed",
      },
    });
  }, [columns, year, router]);

  // One stable dispatcher for every cell; a per-cell closure would defeat MatrixCell's memo.
  // What a press resolves against is read when it happens, not captured: every ledger
  // write re-derives `columns`, and a dispatcher keyed on it re-rendered every cell.
  const cellTargets = React.useRef({ columns, adjustmentByMonth, openBreakdown });
  React.useLayoutEffect(() => {
    cellTargets.current = { columns, adjustmentByMonth, openBreakdown };
  });
  const onCellPress = React.useCallback((columnKey: string, month: MonthKey) => {
    const { columns, adjustmentByMonth, openBreakdown } = cellTargets.current;
    const c = columns.find((col) => col.key === columnKey);
    if (!c) return;
    if (c.categoryId) {
      router.push({ pathname: "/cell-editor", params: { month, categoryId: c.categoryId } });
      return;
    }
    // A reconciled closing figure opens the adjustment that moved it. Root route, so back and the edge swipe return here.
    if (c.key === "closing" && adjustmentByMonth.has(month)) {
      router.push("/opening-balance");
      return;
    }
    if (c.system) return;
    openBreakdown(c.key); // computed column cell → its breakdown
  }, [router]);

  /** Hold anything on the grid to mark it. The gesture carries the target, so the sheet never asks which cell and no colour control sits on the grid. */
  const openColorSheet = React.useCallback(
    (scope: MatrixColorScope, itemKey: string | null, month: string | null, label: string) =>
      setColorTarget({ scope, itemKey, month, label }),
    [],
  );
  const onCellLongPress = React.useCallback((columnKey: string, month: MonthKey) => {
    const column = cellTargets.current.columns.find((col) => col.key === columnKey);
    if (!column) return;
    openColorSheet("cell", column.categoryId ?? column.key, month, `${monthLabel(month)} · ${column.label}`);
  }, [openColorSheet]);
  const onItemLongPress = React.useCallback((key: string) => {
    const column = columns.find((col) => col.key === key);
    if (!column) return;
    openColorSheet("row", column.categoryId ?? column.key, null, column.label);
  }, [columns, openColorSheet]);
  const onMonthLongPress = React.useCallback(
    (month: string) => openColorSheet("column", null, month, monthLabel(month as MonthKey)),
    [openColorSheet],
  );

  const applyColorLabels = React.useCallback(async (labels: MatrixColorLabels) => {
    try {
      await setMatrixColorLabels(userId, labels);
      scheduleSync(userId);
    } catch (error) {
      devError("matrix-color-labels", error);
      void appError(tr.matrixColor.renameFailed);
    }
  }, [userId]);

  const applyColor = React.useCallback(async (token: MatrixColorToken | null) => {
    const target = colorTarget;
    if (!target) return;
    setColorTarget(null);
    try {
      await setMatrixColor(userId, { scope: target.scope, itemKey: target.itemKey, month: target.month }, token);
      scheduleSync(userId);
    } catch (error) {
      devError("matrix-color", error);
    }
  }, [colorTarget, userId]);

  // Deps are only what changes a cell's value, note, target or label, so StickyTable gets identical arrays.
  const { cornerLabel, stickyColumns, stickyRows, currentColumnKey } = useMemo(() => {
    const noteFor = (column: { key: string; categoryId?: string | null }, month: MonthKey): string | undefined =>
      column.key === "closing"
        ? adjustmentByMonth.get(month)
        : column.categoryId
          ? noteByCell.get(`${month}:${column.categoryId}`)
          : undefined;
    const rowMarkEdge = (itemKey: string): string | undefined => {
      const token = colorIndex.row.get(itemKey);
      return token ? matrixColorStyle(palette, token).edge : undefined;
    };
    const columnMarkEdge = (month: string): string | undefined => {
      const token = colorIndex.column.get(month);
      return token ? matrixColorStyle(palette, token).edge : undefined;
    };
    const canPressCell = (c: CashFlowMatrixColumn, month: MonthKey): boolean => {
      if (c.categoryId) return true;
      if (c.key === "closing" && adjustmentByMonth.has(month)) return true;
      return !c.system;
    };
    const cellNode = (column: CashFlowMatrixColumn, month: MonthKey, highlighted: boolean): React.ReactNode => {
      const value = column.values.get(month) ?? null;
      const note = noteFor(column, month);
      const balanceColumn = column.key === "opening" || column.key === "closing";
      const colorToken = resolveCellToken(colorIndex, column.categoryId ?? column.key, month);
      return (
        <MatrixCell
          columnKey={column.key}
          month={month}
          zeroIsMeaningful={balanceColumn}
          canPress={canPressCell(column, month)}
          onCellPress={onCellPress}
          colorToken={colorToken}
          colorName={nameForToken(colorToken)}
          onCellLongPress={onCellLongPress}
          value={value}
          note={note}
          markerTone={column.key === "closing" ? "adjustment" : "note"}
          highlighted={highlighted}
          fontSize={fontSize}
          accessibilityLabel={tr.a11y.matrixCell(
            monthLabel(month),
            column.label,
            hasPrintableValue(value, balanceColumn) ? formatMinorCompact(value) : tr.a11y.emptyValue,
            Boolean(note),
          )}
        />
      );
    };

    if (orientation === "monthsAsRows") {
      return {
        cornerLabel: tr.cashflow.monthHeader,
        currentColumnKey: undefined as string | undefined,
        stickyColumns: columns.map((c) => ({
          key: c.key,
          label: c.label,
          icon: c.computed ? Sigma : undefined,
          markEdge: rowMarkEdge(c.categoryId ?? c.key),
        })),
        stickyRows: months.map((slot) => ({
          key: slot.month,
          label: monthName(slot.month),
          accessibilityLabel: monthLabel(slot.month),
          onLabelPress: () => router.push(`/cash-flow/${slot.month}`),
          labelHighlight: slot.month === currentMonth,
          rowHighlight: slot.month === currentMonth,
          markEdge: columnMarkEdge(slot.month),
          // Highlighted per cell, not by the row wash, which sits under a marked cell's own fill and is lost.
          cells: columns.map((c) => cellNode(c, slot.month, slot.month === currentMonth)),
        })),
      };
    }
    return {
      cornerLabel: tr.cashflow.itemHeader,
      currentColumnKey: currentMonth,
      stickyColumns: months.map((slot) => ({
        key: slot.month,
        label: compact ? shortMonthLabel(slot.month) : monthName(slot.month),
        accessibilityLabel: monthName(slot.month),
        markEdge: columnMarkEdge(slot.month),
      })),
      stickyRows: columns.map((c) => ({
        key: c.key,
        label: c.label,
        icon: c.computed ? Sigma : undefined,
        onLabelPress: c.key === "opening" || c.key === "closing" ? undefined : () => openBreakdown(c.key),
        markEdge: rowMarkEdge(c.categoryId ?? c.key),
        cells: months.map((slot) => cellNode(c, slot.month, slot.month === currentMonth)),
      })),
    };
  }, [orientation, columns, months, compact, fontSize, noteByCell, adjustmentByMonth, onCellPress, onCellLongPress, colorIndex, nameForToken, palette, openBreakdown, router, currentMonth]);

  const isColumns = orientation === "monthsAsColumns";
  const validPin = pinnedKey && stickyColumns.some((c) => c.key === pinnedKey) ? pinnedKey : null;
  // Center the current month on open (only when it's in the shown year).
  const focusMonth = yearOf(currentMonth) === year ? currentMonth : undefined;

  return (
    <Card testID="cash-flow-matrix-table" bleed style={{ alignSelf: "stretch" }}>
      <StickyTable
        scrollRef={scrollRef}
        cornerLabel={cornerLabel}
        columns={stickyColumns}
        rows={stickyRows}
        headWidth={HEAD_W}
        headHorizontalPadding={HEAD_HORIZONTAL_PADDING}
        cellWidth={CELL_W}
        currentColumnKey={currentColumnKey}
        focusColumnKey={isColumns ? focusMonth : undefined}
        focusRowKey={isColumns ? undefined : focusMonth}
        pinnedKey={validPin}
        onTogglePin={onTogglePin}
        onColumnPress={isColumns ? (key) => router.push(`/cash-flow/${key}`) : openBreakdown}
        onColumnLongPress={isColumns ? onMonthLongPress : onItemLongPress}
        onRowLongPress={isColumns ? onItemLongPress : onMonthLongPress}
        height={tableHeight}
        room={ends ? 0 : room}
      />
      <Leave>
        {colorTarget ? (
          <MatrixColorSheet
            scope={colorTarget.scope}
            targetLabel={colorTarget.label}
            current={
              colorTarget.scope === "row"
                ? colorIndex.row.get(colorTarget.itemKey ?? "") ?? null
                : colorTarget.scope === "column"
                  ? colorIndex.column.get(colorTarget.month ?? "") ?? null
                  : colorIndex.cell.get(`${colorTarget.itemKey}\u0000${colorTarget.month}`) ?? null
            }
            labels={colorLabels}
            onCancel={() => setColorTarget(null)}
            onSelect={applyColor}
            onRename={applyColorLabels}
          />
        ) : null}
      </Leave>
    </Card>
  );
});

/** Whether a cell prints anything. Zero is blank in a category cell and a real value in a balance column; one predicate keeps the drawn and spoken cell in agreement. */
function hasPrintableValue(value: number | null, zeroIsMeaningful: boolean): value is number {
  return value != null && (value !== 0 || zeroIsMeaningful);
}

// Memoized leaf; `onCellPress` must stay referentially stable or this memo is a no-op.
const MatrixCell = React.memo(function MatrixCell({
  columnKey,
  month,
  canPress,
  onCellPress,
  value,
  zeroIsMeaningful,
  note,
  markerTone = "note",
  highlighted,
  fontSize,
  accessibilityLabel,
  colorToken,
  colorName,
  onCellLongPress,
}: {
  columnKey: string;
  month: MonthKey;
  canPress: boolean;
  onCellPress: (columnKey: string, month: MonthKey) => void;
  colorToken?: MatrixColorToken | null;
  /** What the owner calls that hue — spoken, so a mark is never colour alone. */
  colorName?: string | null;
  onCellLongPress?: (columnKey: string, month: MonthKey) => void;
  value: number | null;
  /** A balance column's zero is a real number; a category cell's zero is not. */
  zeroIsMeaningful: boolean;
  note?: string;
  /** What the corner dot means, so the two never look alike. */
  markerTone?: "note" | "adjustment";
  highlighted?: boolean;
  fontSize: number;
  accessibilityLabel: string;
}) {
  const { palette } = useTheme();
  const onPress = canPress ? () => onCellPress(columnKey, month) : undefined;
  const onLongPress = onCellLongPress ? () => onCellLongPress(columnKey, month) : undefined;
  const mark = colorToken ? matrixColorStyle(palette, colorToken) : null;
  return (
    <Pressable
      disabled={!onPress && !onLongPress}
      // The grid is one tab stop; arrows move between cells (useGridKeyboard) and Enter opens the focused one.
      tabIndex={-1}
      onPress={onPress}
      onLongPress={onLongPress}
      // A cell that cannot be opened still announces month/column/value, as a labelled group.
      role={onPress ? "button" : "group"}
      // The mark is spoken as well as painted.
      accessibilityLabel={colorToken ? `${accessibilityLabel}. ${tr.matrixColor.marked(colorName ?? "")}` : accessibilityLabel}
      // Hold to mark; sighted users find it by trying, everyone else hears it here.
      accessibilityHint={[note, onLongPress ? tr.matrixColor.action : null].filter(Boolean).join(". ") || undefined}
      style={(state) => [
        {
          flex: 1,
          minWidth: 0,
          justifyContent: "center",
          paddingLeft: fontSize <= type.caption.fontSize ? 2 : spacing.sm,
          paddingRight: spacing.sm,
        },
        mark && { backgroundColor: mark.fill, borderLeftWidth: 3, borderLeftColor: mark.edge },
        interactionSurface(palette, state, { enabled: Boolean(onPress) }),
      ]}
    >
      {/* The current-month wash is an overlay: a second backgroundColor replaces the colour mark instead of compositing. */}
      {highlighted ? (
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[StyleSheet.absoluteFill, { backgroundColor: palette.primary + CURRENT_TINT }]}
        />
      ) : null}
      {hasPrintableValue(value, zeroIsMeaningful) ? (
        <View style={{ width: "100%", minWidth: 0, alignItems: "flex-end" }}>
          <Amount
            testID="matrix-value"
            minor={value}
            colorized={false}
            color={value < 0 ? palette.negativeText : palette.text}
            style={[appType.amountSm, { maxWidth: "100%", fontSize, textAlign: "right" }]}
          />
        </View>
      ) : null}
      {note ? (
        <View
          style={{
            position: "absolute",
            top: 6,
            right: 6,
            width: 6,
            height: 6,
            borderRadius: circle(6),
            // A reconciled month is not a note, so it does not wear the note's dot.
            backgroundColor: markerTone === "adjustment" ? palette.primary : palette.warning,
          }}
        />
      ) : null}
    </Pressable>
  );
});
