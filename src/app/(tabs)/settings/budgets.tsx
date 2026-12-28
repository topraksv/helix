import { useState } from "react";
import { View } from "react-native";
import Pencil from "lucide-react-native/icons/pencil";
import Target from "lucide-react-native/icons/target";
import Trash from "lucide-react-native/icons/trash";
import { useAllTransactionsState, useCategoryBudgetsState, useCategoriesState, usePersonsState, useTxLike, useUserId } from "../../../data/hooks";
import { combineLiveStates } from "../../../data/live-state";
import { deleteCategoryBudget, restoreCategoryBudget, upsertCategoryBudget } from "../../../data/repo";
import { budgetProgress } from "../../../domain/budgets";
import { monthKeyOf, todayISO } from "../../../domain/calendar";
import { formatMinorCompact, formatMinorInput } from "../../../domain/money";
import { tr } from "../../../i18n/tr";
import { scheduleSync } from "../../../sync/engine";
import { categoryIconComponent } from "../../../ui/category-icon";
import { Body, Button, Card, CardList, CardListSkeleton, DataGateScreen, DataStateNotice, EmptyState, IconButton, ListRow, MoneyField, MonthStepper, PanelHeader, ProgressBar, Row, Screen, SectionHeader, SegmentBar, Select, useScrollToForm } from "../../../ui/components";
import { confirmDiscard, useDirtyExitGuard } from "../../../kit/ui/dirty-exit";
import { useOperationGuard } from "../../../ui/operation-guard";
import { WorkspaceSplit } from "../../../ui/workspace-layout";
import { spacing, type, useTheme } from "../../../ui/theme";
import { appError } from "../../../kit/ui/dialog";
import { showUndo } from "../../../kit/ui/undo";
import { warningNotice } from "../../../kit/ui/haptics";

function BudgetMeter({ spentMinor, limitMinor }: { spentMinor: number; limitMinor: number }) {
  const { palette } = useTheme();
  const ratio = Math.max(0, limitMinor > 0 ? spentMinor / limitMinor : 0);
  const over = spentMinor > limitMinor;
  const progress = tr.budgets.progress(formatMinorCompact(spentMinor), formatMinorCompact(limitMinor));
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={progress}
      style={{ marginBottom: spacing.lg }}
    >
      <SegmentBar ratio={ratio} tone={over ? palette.negative : palette.positive} />
      <Body muted style={{ ...type.caption, textAlign: "center", marginTop: spacing.sm }}>
        {progress}
      </Body>
    </View>
  );
}

/** A limit, what has been spent against it, and how far past it the month is. */
function BudgetRow({ budget, category, state, onEdit, onDelete }: {
  budget: ReturnType<typeof useCategoryBudgetsState>["data"][number];
  category: ReturnType<typeof useCategoriesState>["data"][number] | undefined;
  state: ReturnType<typeof budgetProgress>[number] | undefined;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { palette } = useTheme();
  const name = category?.name ?? tr.common.none;
  const limit = formatMinorCompact(budget.amountMinor);
  return (
    <ListRow
      title={name}
      subtitle={state ? tr.budgets.progress(formatMinorCompact(state.spentMinor), limit) : limit}
      right={(
        <Row gap={0}>
          <IconButton icon={Pencil} label={`${tr.common.edit} · ${name}`} onPress={onEdit} />
          <IconButton icon={Trash} tone="danger" label={`${tr.common.delete} · ${name}`} onPress={onDelete} />
        </Row>
      )}
      footer={(
        <View style={{ gap: spacing.xs, paddingVertical: spacing.xs }}>
          <ProgressBar budget value={state?.ratio ?? 0} />
          {state && state.remainingMinor < 0 ? <Body style={{ ...type.small, color: palette.errorText }}>{tr.budgets.over(formatMinorCompact(-state.remainingMinor))}</Body> : null}
        </View>
      )}
    />
  );
}

export default function BudgetsScreen() {
  const userId = useUserId();
  const categoriesState = useCategoriesState();
  const budgetsState = useCategoryBudgetsState();
  const transactionsState = useAllTransactionsState();
  const personsState = usePersonsState();
  const categories = categoriesState.data;
  const budgets = budgetsState.data;
  const txLike = useTxLike();
  const guard = useOperationGuard();
  const currentMonth = monthKeyOf(todayISO());
  const [month, setMonth] = useState(currentMonth);
  const [categoryChoice, setCategoryChoice] = useState<string | null>(null);
  const [amountRaw, setAmountRaw] = useState("");
  /**
   * What the editor was OPENED with. Dirtiness is this compared against the
   * field, not "is the field non-empty" — tapping an existing budget prefills
   * it, so the emptiness test called every untouched visit unsaved and asked
   * the user to discard changes they had not made.
   */
  const [loadedAmountRaw, setLoadedAmountRaw] = useState("");
  const [amountMinor, setAmountMinor] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const expenseCategories = categories.filter((category) => category.kind === "expense");
  const monthBudgets = budgets.filter((budget) => budget.month === month);
  const categoryId = categoryChoice ?? expenseCategories.find((category) => !monthBudgets.some((budget) => budget.categoryId === category.id))?.id ?? null;
  const editing = categoryChoice ? monthBudgets.find((budget) => budget.categoryId === categoryChoice) : null;
  const progress = budgetProgress(monthBudgets, txLike, month, todayISO());
  const progressById = new Map(progress.map((row) => [row.id, row]));
  const editingProgress = editing ? progressById.get(editing.id) : null;
  const categoryById = new Map(categories.map((category) => [category.id, category]));
  const dirty = amountRaw !== loadedAmountRaw && !busy;
  useDirtyExitGuard(dirty);
  const { status: dataStatus, ready: dataReady, retry: retryData } = combineLiveStates([categoriesState, budgetsState, transactionsState, personsState]);

  // The button stays live: a refused press marks what is missing instead.
  const [attempted, setAttempted] = useState(false);
  const [saved, setSaved] = useState(false);
  if (saved && dirty) setSaved(false);
  const reset = () => {
    setAttempted(false);
    setSaved(false);
    setCategoryChoice(null);
    setAmountRaw("");
    setLoadedAmountRaw("");
    setAmountMinor(null);
  };
  const changeMonth = (next: string) => {
    confirmDiscard(dirty, () => {
      reset();
      setMonth(next);
    });
  };
  const loadAmount = (minor: number | null) => {
    setSaved(false);
    const loaded = minor == null ? "" : formatMinorInput(minor);
    setAmountRaw(loaded);
    setLoadedAmountRaw(loaded);
    setAmountMinor(minor);
  };
  const { scrollRef, scrollToForm } = useScrollToForm();
  const startEdit = (budget: (typeof budgets)[number]) => {
    confirmDiscard(dirty, () => {
      setCategoryChoice(budget.categoryId);
      loadAmount(budget.amountMinor);
      scrollToForm();
    });
  };
  const canSave = !!categoryId && amountMinor != null && amountMinor > 0;
  const save = async () => {
    if (busy) return;
    if (!canSave) return setAttempted(true);
    await guard.run(async () => {
      setBusy(true);
      try {
        await upsertCategoryBudget(userId, { month, categoryId, amountMinor });
        scheduleSync(userId);
        reset();
        setSaved(true);
      } catch {
        void appError(tr.errors.saveFailed);
      } finally {
        setBusy(false);
      }
    });
  };
  const remove = async (budget: (typeof budgets)[number]) => {
    try {
      const snapshot = await deleteCategoryBudget(userId, budget.id);
      scheduleSync(userId);
      const categoryName = categoryById.get(budget.categoryId)?.name ?? tr.budgets.title;
      if (snapshot) {
        warningNotice();
        showUndo(`${categoryName} · ${tr.common.deleted}`, () => restoreCategoryBudget(userId, snapshot).then(() => scheduleSync(userId)), "warning");
      }
      if (categoryChoice === budget.categoryId) reset();
    } catch {
      void appError(tr.errors.saveFailed);
    }
  };

  const title = tr.budgets.title;
  if (!dataReady) return <DataGateScreen width="workspace" title={title} back="/(tabs)/settings" status={dataStatus} retry={retryData} skeleton={<CardListSkeleton />} />;

  return (
    <Screen title={title} back="/(tabs)/settings" width="workspace" scrollRef={scrollRef}>
      <DataStateNotice status={dataStatus} retry={retryData} />
      <WorkspaceSplit
        testID="budgets-workspace"
        wideLayout={monthBudgets.length === 0 ? "stack" : "split"}
        primary={(
          <View>
            {/* Forward only. A limit is something to steer by, and a month that
                has already happened cannot be steered — setting one there would
                only rewrite how a closed month scores itself. */}
            <MonthStepper value={month} onChange={changeMonth} min={currentMonth} />
            <Card>
              <PanelHeader icon={Target} title={editing ? tr.budgets.editTitle : tr.budgets.add} description={tr.budgets.formHint} />
              {editingProgress ? (
                <BudgetMeter spentMinor={editingProgress.spentMinor} limitMinor={editingProgress.amountMinor} />
              ) : null}
              <Select
                label={tr.budgets.category}
                options={expenseCategories.map((category) => ({ value: category.id, label: category.name, icon: categoryIconComponent(category) }))}
                value={categoryId}
                placeholder={tr.budgets.pickCategory}
                error={attempted && !categoryId ? tr.required.category : null}
                onChange={(value) => confirmDiscard(dirty, () => {
                  setCategoryChoice(value);
                  loadAmount(monthBudgets.find((budget) => budget.categoryId === value)?.amountMinor ?? null);
                })}
              />
              <MoneyField
                label={tr.budgets.amount}
                value={amountRaw}
                error={attempted && !(amountMinor != null && amountMinor > 0) ? tr.required.amount : null}
                onChangeMinor={(raw, minor) => {
                  setAmountRaw(raw);
                  setAmountMinor(minor);
                }}
              />
              <Row>
                <View style={{ flex: 1 }}>
                  <Button label={editing ? tr.common.save : tr.budgets.add} onPress={() => void save()} loading={busy} done={saved} />
                </View>
                {editing ? <Button label={tr.common.cancel} variant="ghost" onPress={reset} /> : null}
              </Row>
            </Card>
          </View>
        )}
        secondary={(
          <View>
            <SectionHeader description={tr.budgets.limitsHint}>{tr.budgets.limitsTitle}</SectionHeader>
            {monthBudgets.length === 0 ? (
              <EmptyState icon={Target} title={tr.budgets.emptyTitle} hint={tr.budgets.emptyHint} />
            ) : (
              <CardList
                items={monthBudgets}
                keyExtractor={(budget) => budget.id}
                renderItem={(budget) => <BudgetRow budget={budget} category={categoryById.get(budget.categoryId)} state={progressById.get(budget.id)} onEdit={() => startEdit(budget)} onDelete={() => void remove(budget)} />}
              />
            )}
          </View>
        )}
      />
    </Screen>
  );
}
