/** Category & column management — the personalization core: names, kinds,
 *  column visibility all belong to the user (nothing is hardcoded). */

import { useMemo, useState, type ReactNode } from "react";
import { View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { useAllTransactionsState, useBalanceColumns, useCategoriesState, useSettingsMapState, useSettingValue, useUserId } from "../../../data/hooks";
import { todayISO, yearOf } from "../../../domain/calendar";
import { orderLedgerCategories, resolveYearColumns, type YearLayouts } from "../../../domain/year-columns";
import { combineLiveStates } from "../../../data/live-state";
import { categoryReferenceUsage, createCategory, deleteCategoryWithBudgets, restoreCategoryWithBudgets, setBalanceColumns, setYearColumnOrder, setYearColumnShown, updateCategory, type CategoryReferenceUsage } from "../../../data/repo";
import { CategoryIcon } from "../../../ui/category-icon";
import { scheduleSync } from "../../../sync/engine";
import { tr } from "../../../i18n/tr";
import ArrowDownLeft from "lucide-react-native/icons/arrow-down-left";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import CalendarRange from "lucide-react-native/icons/calendar-range";
import Columns3 from "lucide-react-native/icons/columns-3";
import Scale from "lucide-react-native/icons/scale";
import LayoutTemplate from "lucide-react-native/icons/layout-template";
import Pencil from "lucide-react-native/icons/pencil";
import Plus from "lucide-react-native/icons/plus";
import Trash from "lucide-react-native/icons/trash";
import { Button, Card, CardActions, CardList, CardListSkeleton, DataGateScreen, DataStateNotice, Divider, EmptyState, IconButton, InlineDisclosure, InlineEditRow, ListRow, NamedToggle, PanelHeader, Row, Screen, StatusPill, Stepper, TextField, Toggle, ToggleRow } from "../../../ui/components";
import { CategoryDeleteSheet, UNCATEGORIZED_CHOICE } from "../../../ui/category-delete-sheet";
import { INPUT_LIMITS } from "../../../domain/input";
import { DraggableList, ReorderGrip } from "../../../kit/ui/drag-list";
import { Chips } from "../../../kit/ui/tiles";
import { iconSize, spacing } from "../../../ui/theme";
import { useOperationGuard } from "../../../ui/operation-guard";
import { confirmDiscard, useDirtyExitGuard } from "../../../kit/ui/dirty-exit";
import { WorkspaceSplit } from "../../../ui/workspace-layout";
import { MAX_BALANCE_COLUMN_LABEL } from "../../../domain/matrix-preferences";
import { Leave, appError } from "../../../kit/ui/dialog";
import { showNotice, showUndo } from "../../../kit/ui/undo";
import { warningNotice } from "../../../kit/ui/haptics";

/** The two balance columns, named by the owner; neither categories nor computed columns. */
function BalanceColumnsCard() {
  const userId = useUserId();
  const current = useBalanceColumns();
  const [editing, setEditing] = useState<"opening" | "closing" | null>(null);
  const [draft, setDraft] = useState("");

  /** A name equal to the default stores null, so a later rename of the default still reaches this account. */
  const stored = (value: string, fallback: string) => {
    const trimmed = value.trim();
    return trimmed === "" || trimmed === fallback ? null : trimmed;
  };

  const write = (next: { openingLabel: string | null; closingLabel: string | null; showOpening: boolean }) => {
    void setBalanceColumns(userId, next)
      .then(() => {
        setEditing(null);
        scheduleSync(userId);
      })
      .catch(() => void appError(tr.errors.saveFailed));
  };

  const saved = (which: "opening" | "closing") => ({
    openingLabel: which === "opening"
      ? stored(draft, tr.cashflow.opening)
      : stored(current.openingLabel, tr.cashflow.opening),
    closingLabel: which === "closing"
      ? stored(draft, tr.cashflow.closing)
      : stored(current.closingLabel, tr.cashflow.closing),
    showOpening: current.showOpening,
  });

  const row = (which: "opening" | "closing", name: string, fieldLabel: string, fallback: string, below?: ReactNode) =>
    editing === which ? (
      <InlineEditRow
        field={(
          <TextField
            label={fieldLabel}
            autoFocus
            value={draft}
            maxLength={MAX_BALANCE_COLUMN_LABEL}
            placeholder={tr.settings.balanceColumnsPlaceholder(fallback)}
            onChangeText={setDraft}
          />
        )}
        onCancel={() => setEditing(null)}
        dirty={draft !== name}
        onSave={() => write(saved(which))}
      />
    ) : (
      <ListRow
        title={name}
        right={(
          <IconButton
            icon={Pencil}
            label={`${tr.common.edit} · ${name}`}
            onPress={() => {
              setDraft(name);
              setEditing(which);
            }}
          />
        )}
        footer={below}
      />
    );

  return (
    <Card testID="balance-columns-card">
      <PanelHeader icon={Scale} title={tr.settings.balanceColumnsTitle} description={tr.settings.balanceColumnsHint} />
      {row("closing", current.closingLabel, tr.settings.balanceClosingLabel, tr.cashflow.closing)}
      <Divider flush />
      {/* The visibility switch belongs to the opening row only; the closing balance is always shown. */}
      {row("opening", current.openingLabel, tr.settings.balanceOpeningLabel, tr.cashflow.opening, (
        <NamedToggle
          name={current.openingLabel}
          text={tr.settings.columnVisible}
          value={current.showOpening}
          onValueChange={(showOpening) => write({
            openingLabel: stored(current.openingLabel, tr.cashflow.opening),
            closingLabel: stored(current.closingLabel, tr.cashflow.closing),
            showOpening,
          })}
        />
      ))}
    </Card>
  );
}

type CategoryItem = ReturnType<typeof useCategoriesState>["data"][number];

const idOf = (item: { id: string }) => item.id;

function isEditDirty(category: CategoryItem | null | undefined, name: string, investment: boolean): boolean {
  return category != null && (name.trim() !== category.name || investment !== category.isTransfer);
}

export default function CategoriesScreen({ header, back = "/(tabs)/settings" }: { header?: ReactNode; back?: Href } = {}) {
  const userId = useUserId();
  const router = useRouter();
  const categoriesState = useCategoriesState();
  const categories = categoriesState.data;
  const operationGuard = useOperationGuard();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"expense" | "income">("expense");
  const [isInvestment, setIsInvestment] = useState(false);
  const [adding, setAdding] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  // Persisted as `isTransfer`; the product calls it investment (see ARCHITECTURE.md).
  const [editInvestment, setEditInvestment] = useState(false);
  const [deleteResolution, setDeleteResolution] = useState<{
    category: CategoryItem;
    usage: CategoryReferenceUsage;
  } | null>(null);
  // Freeze the screen's scroll while a row is being dragged, so the vertical
  // drag reorders instead of scrolling the page.
  const [dragging, setDragging] = useState(false);
  const editingCategory = editingId ? categories.find((category) => category.id === editingId) : null;
  const editDraftDirty = isEditDirty(editingCategory, editName, editInvestment);
  useDirtyExitGuard(name.trim() !== "" || editDraftDirty);
  const startEditing = (category: (typeof categories)[number]) => {
    confirmDiscard(editDraftDirty, () => {
      setEditingId(category.id);
      setEditName(category.name);
      setEditInvestment(category.isTransfer);
    });
  };
  // The table is arranged year by year; this screen edits the one chosen here.
  const currentYear = yearOf(todayISO());
  const [year, setYear] = useState(currentYear);
  const settingsState = useSettingsMapState();
  const transactions = useAllTransactionsState().data;
  const columnYears = useSettingValue<Record<string, string[]>>(settingsState.data, "column_years", {});
  const layouts = useSettingValue<YearLayouts>(settingsState.data, "year_layouts", {});
  const { years, yearColumns, usedThisYear } = useMemo(() => {
    const seen = new Set([currentYear, ...Object.keys(columnYears).map(Number)]);
    const used = new Set<string>();
    for (const row of transactions) {
      const rowYear = yearOf(row.effectiveDate);
      seen.add(rowYear);
      if (rowYear === year && row.categoryId && row.amountTryMinor !== 0 && row.deletedAt == null) used.add(row.categoryId);
    }
    const sorted = [...seen].sort((a, b) => b - a);
    return {
      years: sorted,
      usedThisYear: used,
      yearColumns: resolveYearColumns(orderLedgerCategories(categories), columnYears, year, Math.max(currentYear, sorted[0]!), used, layouts[String(year)]),
    };
  }, [categories, columnYears, layouts, transactions, year, currentYear]);
  const yearIndex = years.indexOf(year);
  const pickYear = (next: number) => {
    setYear(next);
    setEditingId(null);
  };
  const [showOthers, setShowOthers] = useState(false);
  const { status: dataStatus, ready: dataReady, retry: retryData } = combineLiveStates([categoriesState]);

  const add = async () => {
    if (!name.trim()) return setAttempted(true);
    await operationGuard.run(async () => {
      setAdding(true);
      try {
        const created = await createCategory(userId, { name, kind, isTransfer: isInvestment, sortOrder: categories.length });
        await setYearColumnShown(userId, year, created, true);
        scheduleSync(userId);
        setName("");
        setAttempted(false);
        setIsInvestment(false);
      } catch {
        void appError(tr.errors.saveFailed);
      } finally {
        setAdding(false);
      }
    });
  };

  const update = async (c: (typeof categories)[number], patch: Parameters<typeof updateCategory>[2]) => {
    try {
      await updateCategory(userId, c, patch);
      scheduleSync(userId);
      return true;
    } catch {
      void appError(tr.errors.saveFailed);
      return false;
    }
  };

  const applyOrder = async (kind: "expense" | "income", orderedIds: string[]) => {
    await setYearColumnOrder(userId, year, orderedIds, yearColumns.filter((column) => column.kind !== kind).map((column) => column.id));
    scheduleSync(userId);
  };

  const showInYear = async (c: CategoryItem, shown: boolean) => {
    if (!shown && usedThisYear.has(c.id)) {
      // Nothing failed: the column stays because the year holds its figures.
      showNotice(tr.settings.columnHasDataInYear(c.name, year));
      return;
    }
    try {
      if (shown && !c.isColumn) await updateCategory(userId, c, { isColumn: true });
      await setYearColumnShown(userId, year, c.id, shown);
      scheduleSync(userId);
    } catch {
      void appError(tr.errors.saveFailed);
    }
  };

  const deleteCategory = async (c: CategoryItem, replacementChoice?: string | null) => {
    const replacementId = replacementChoice === UNCATEGORIZED_CHOICE ? null : replacementChoice;
    const snapshot = await deleteCategoryWithBudgets(userId, c.id, replacementId);
    scheduleSync(userId);
    setDeleteResolution(null);
    if (snapshot) {
      warningNotice();
      showUndo(`${c.name} · ${tr.common.deleted}`, () => {
        return restoreCategoryWithBudgets(userId, snapshot).then(() => scheduleSync(userId));
      }, "warning");
    }
  };

  const remove = async (c: CategoryItem) => {
    try {
      const usage = await categoryReferenceUsage(userId, c.id);
      if (usage.total > 0) {
        setDeleteResolution({ category: c, usage });
        return;
      }
      await deleteCategory(c);
    } catch {
      void appError(tr.errors.saveFailed);
    }
  };

  const replacementCandidates = deleteResolution
    ? categories.filter((candidate) =>
        candidate.id !== deleteResolution.category.id
        && candidate.kind === deleteResolution.category.kind
        && candidate.isTransfer === deleteResolution.category.isTransfer,
      )
    : [];

  if (!dataReady) {
    return (
      <DataGateScreen width="workspace" title={tr.settings.categories} back={back} status={dataStatus} retry={retryData} skeleton={<CardListSkeleton />}>
        {header}
      </DataGateScreen>
    );
  }

  return (
    <Screen title={tr.settings.categories} back={back} scrollEnabled={!dragging} width="workspace">
      {header}
      <DataStateNotice status={dataStatus} retry={retryData} />
      <Leave>
        {deleteResolution ? (
          <CategoryDeleteSheet
            categoryName={deleteResolution.category.name}
            usage={deleteResolution.usage}
            candidates={replacementCandidates.map((candidate) => ({ id: candidate.id, name: candidate.name }))}
            onCancel={() => setDeleteResolution(null)}
            onConfirm={async (choice) => {
              try {
                await deleteCategory(deleteResolution.category, choice);
              } catch {
                setDeleteResolution(null);
                void appError(tr.errors.saveFailed);
              }
            }}
          />
        ) : null}
      </Leave>
      <WorkspaceSplit
        testID="categories-workspace"
        wideLayout={categories.length === 0 ? "stack" : "split"}
        primary={(
          <Card>
            <PanelHeader icon={Plus} title={tr.settings.createItemTitle} description={tr.settings.createItemHint} />
            <TextField
              label={tr.settings.addCategory}
              value={name}
              onChangeText={setName}
              examples={tr.placeholders.category}
              maxLength={INPUT_LIMITS.text}
              error={attempted && !name.trim() ? tr.required.name : null}
              style={{ marginBottom: spacing.md }}
            />
            <Chips
              label={tr.tx.type}
              options={[{ id: "expense", name: tr.settings.kindExpense }, { id: "income", name: tr.settings.kindIncome }]}
              chosen={kind}
              onChoose={(value) => {
                setKind(value);
                if (value === "income") setIsInvestment(false);
              }}
            />
            {kind === "expense" ? (
              <ToggleRow title={tr.settings.investmentCategory} subtitle={tr.settings.investmentCategoryDesc} value={isInvestment} onValueChange={setIsInvestment} />
            ) : null}
            <CardActions label={tr.common.add} onSave={() => void add()} loading={adding}>
              <Button icon={LayoutTemplate} size="sm" variant="ghost" label={tr.settings.addSuggested} onPress={() => router.push("/workspace-template")} />
            </CardActions>
          </Card>
        )}
        secondary={(
          <View>
            {categories.length === 0 ? (
              <EmptyState
                icon={Columns3}
                title={tr.settings.categoriesEmptyTitle}
                hint={tr.settings.categoriesEmptyHint}
              />
            ) : (
              <Card testID="categories-year">
                <PanelHeader icon={CalendarRange} title={tr.settings.columnYearLabel} description={tr.settings.columnYearHint(year)} />
                {/* A stepper, not a chip per year: imported history wrapped the chips into ragged rows. */}
                <Stepper
                  name={String(year)}
                  onPrevious={yearIndex === years.length - 1 ? undefined : () => pickYear(years[yearIndex + 1]!)}
                  onNext={yearIndex === 0 ? undefined : () => pickYear(years[yearIndex - 1]!)}
                />
              </Card>
            )}
            {(["expense", "income"] as const).map((k) => {
              const group = yearColumns.filter((c) => c.kind === k);
              if (group.length === 0) return null;
              return (
                <Card key={k}>
                  <PanelHeader
                    icon={k === "expense" ? ArrowUpRight : ArrowDownLeft}
                    title={k === "expense" ? tr.settings.kindExpense : tr.settings.kindIncome}
                    description={tr.settings.reorderHint}
                  />
                  <DraggableList
                    items={group}
                    keyOf={idOf}
                    gap={0}
                    onReorder={(ids) => applyOrder(k, ids)}
                    onDragging={setDragging}
                    disabled={editingId != null}
                    renderRow={(c, handle, index) => (
                      <View>
                        {editingId === c.id ? (
                          <InlineEditRow
                            field={(
                              <>
                                <TextField accessibilityLabel={`${tr.common.edit} · ${c.name}`} value={editName} onChangeText={setEditName} maxLength={INPUT_LIMITS.text} />
                                {c.kind === "expense" ? (
                                  <ListRow
                                    title={tr.settings.investmentCategory}
                                    subtitle={tr.settings.investmentCategoryDesc}
                                    right={<Toggle label={`${c.name} · ${tr.settings.investmentCategory}`} value={editInvestment} onValueChange={setEditInvestment} />}
                                  />
                                ) : null}
                              </>
                            )}
                            onCancel={() => setEditingId(null)}
                            dirty={editDraftDirty}
                            saveDisabled={!editName.trim()}
                            onSave={() => {
                              void update(
                                c,
                                c.kind === "expense"
                                  ? { name: editName.trim(), isTransfer: editInvestment }
                                  : { name: editName.trim() },
                              ).then((saved) => {
                                if (saved) setEditingId(null);
                              });
                            }}
                          />
                        ) : (
                          <ListRow
                            leading={(
                              <Row gap={spacing.xs}>
                                <ReorderGrip handle={handle} label={`${tr.settings.reorderHandle} · ${c.name}`} position={index + 1} count={group.length} />
                                <CategoryIcon category={c} size={iconSize.control} />
                              </Row>
                            )}
                            title={c.name}
                            value={c.isTransfer ? <StatusPill tone="muted" testID="category-transfer-marker" label={tr.cashflow.transfer} /> : null}
                            right={(
                              <Row gap={0}>
                                <IconButton icon={Pencil} label={`${tr.common.edit} · ${c.name}`} onPress={() => startEditing(c)} />
                                <IconButton icon={Trash} tone="danger" label={`${tr.common.delete} · ${c.name}`} onPress={() => void remove(c)} />
                              </Row>
                            )}
                            footer={<NamedToggle name={c.name} text={tr.settings.columnVisibleInYear(year)} value onValueChange={(v) => void showInYear(c, v)} />}
                          />
                        )}
                        {index < group.length - 1 ? <Divider flush /> : null}
                      </View>
                    )}
                  />
                </Card>
              );
            })}
            <BalanceColumnsCard />
            {categories.length > yearColumns.length ? (
              <>
                <InlineDisclosure
                  label={tr.settings.columnsOutsideYear(categories.length - yearColumns.length, year)}
                  expanded={showOthers}
                  onPress={() => setShowOthers(!showOthers)}
                />
                {showOthers ? (
                  <View testID="categories-outside-year">
                    <CardList
                      items={categories.filter((c) => !yearColumns.some((column) => column.id === c.id))}
                      keyExtractor={idOf}
                      renderItem={(c) => (
                        <ListRow
                          leading={<CategoryIcon category={c} size={iconSize.control} />}
                          title={c.name}
                          right={<IconButton icon={Plus} label={`${tr.settings.columnAddToYear(year)} · ${c.name}`} onPress={() => void showInYear(c, true)} />}
                        />
                      )}
                    />
                  </View>
                ) : null}
              </>
            ) : null}
          </View>
        )}
      />
    </Screen>
  );
}
