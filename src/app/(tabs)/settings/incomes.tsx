/**
 * Recurring income rules. Unlike a plain category, a rule *generates* an
 * expected income on its pay day every month: it shows up under Yaklaşan
 * Ödemeler, sends a reminder, and adds to the balance when you confirm it
 * (with the real amount, since salaries vary).
 */

import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Banknote from "lucide-react-native/icons/banknote";
import { useCategoriesState, usePersonsState, useRecurringIncomesState, useUserId } from "../../../data/hooks";
import { combineLiveStates } from "../../../data/live-state";
import { deleteRecurringIncomeWithExpected, restoreDeletedRule, upsertRecurringIncome } from "../../../data/repo";
import { scheduleSync } from "../../../sync/engine";
import { shortDateLabel, tr } from "../../../i18n/tr";
import { categoryIconComponent } from "../../../ui/category-icon";
import { Body, Button, Card, CardList, CardListSkeleton, DataGateScreen, DataStateNotice, EmptyState, FadeIn, Label, MoneyField, PanelHeader, Row, Screen, SectionHeader, Select, TextField, useScrollToForm } from "../../../ui/components";
import { INPUT_LIMITS } from "../../../domain/input";
import { Chips } from "../../../kit/ui/tiles";
import { RuleRow } from "../../../ui/rule-row";
import { radius, spacing, type, useTheme, weight } from "../../../ui/theme";
import { useOperationGuard } from "../../../ui/operation-guard";
import { confirmDiscard, useDirtyExitGuard } from "../../../kit/ui/dirty-exit";
import { WorkspaceSplit } from "../../../ui/workspace-layout";
import { addDaysISO, addMonthsToKey, dayOf, daysBetweenISO, isISODate, isMonthDay, type ISODate, monthKeyOf, todayISO } from "../../../domain/calendar";
import { dueDateInMonth } from "../../../domain/recurrence";
import { formatMinorInput } from "../../../domain/money";
import { DateField } from "../../../kit/ui/date-field";
import { MonthDayField } from "../../../ui/month-day-field";
import { assignedPersonId, PersonAssignment } from "../../../ui/person-assignment";
import { categoryCreateAction } from "../../../ui/inline-create";
import { appError } from "../../../kit/ui/dialog";
import { showUndo } from "../../../kit/ui/undo";
import { warningNotice } from "../../../kit/ui/haptics";

type IncomeKind = "salary" | "rent" | "allowance" | "other";
type IncomeRecurrence = "monthly" | "weekly" | "biweekly";
const KINDS: IncomeKind[] = ["salary", "rent", "allowance", "other"];

function firstIntervalDate(anchorDate: ISODate, intervalDays: number, today: ISODate): ISODate {
  const safeAnchor = isISODate(anchorDate) ? anchorDate : today;
  if (safeAnchor >= today) return safeAnchor;
  const elapsedDays = daysBetweenISO(safeAnchor, today);
  return addDaysISO(safeAnchor, Math.ceil(elapsedDays / intervalDays) * intervalDays);
}

const cadenceLabel = (recurrence: IncomeRecurrence, payDay: number) =>
  recurrence === "monthly" ? tr.incomes.everyMonth(payDay) : tr.incomes.everyInterval(recurrence);

function IncomeCadence({
  recurrence,
  payDay,
  anchorDate,
}: {
  recurrence: IncomeRecurrence;
  payDay: number;
  anchorDate: ISODate;
}) {
  const { palette } = useTheme();
  const today = todayISO();
  const description = cadenceLabel(recurrence, payDay);
  const dates = recurrence === "monthly"
    ? (() => {
        const thisMonth = monthKeyOf(today);
        const thisMonthDate = dueDateInMonth(thisMonth, payDay);
        const firstMonth = thisMonthDate >= today ? thisMonth : addMonthsToKey(thisMonth, 1);
        return Array.from({ length: 4 }, (_, index) => {
          const month = addMonthsToKey(firstMonth, index);
          return dueDateInMonth(month, payDay);
        });
      })()
    : (() => {
        const intervalDays = recurrence === "weekly" ? 7 : 14;
        const first = firstIntervalDate(anchorDate, intervalDays, today);
        return Array.from({ length: 4 }, (_, index) => addDaysISO(first, index * intervalDays));
      })();
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={tr.incomes.cadenceA11y(`${description}: ${dates.map(shortDateLabel).join(", ")}`)}
      style={{ marginBottom: spacing.lg }}
    >
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        {dates.map((date, index) => (
          <React.Fragment key={`${recurrence}-${date}`}>
            {index > 0 ? (
              <View style={{ flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: palette.border }} />
            ) : null}
            <FadeIn
              delay={index * 38}
              style={{
                width: 48,
                height: 32,
                borderRadius: radius.lg,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: index === 0 ? palette.positive + "14" : palette.surfaceAlt,
              }}
            >
              <Text style={[type.caption, { color: index === 0 ? palette.positiveText : palette.text, fontWeight: weight.bold }]}>
                {shortDateLabel(date).replace(/ \d{4}$/, "")}
              </Text>
            </FadeIn>
          </React.Fragment>
        ))}
      </View>
      <Body muted style={{ ...type.caption, textAlign: "center", marginTop: spacing.sm }}>{description}</Body>
    </View>
  );
}

type Income = ReturnType<typeof useRecurringIncomesState>["data"][number];

interface IncomeDraft {
  kind: IncomeKind;
  name: string;
  /** The kind provides the default title until a title is typed. */
  nameTouched: boolean;
  amountRaw: string;
  amountMinor: number | null;
  payDayStr: string;
  recurrence: IncomeRecurrence;
  anchorDate: ISODate;
  personChoice: string | null;
  categoryChoice: string | null;
}

const newIncomeDraft = (): IncomeDraft => ({
  kind: "salary", name: "", nameTouched: false, amountRaw: "", amountMinor: null, payDayStr: "15", recurrence: "monthly",
  anchorDate: todayISO(), personChoice: null, categoryChoice: null,
});

const incomeDraftOf = (income: Income): IncomeDraft => ({
  kind: income.kind as IncomeKind,
  name: income.name,
  nameTouched: true,
  amountRaw: formatMinorInput(income.defaultAmountMinor),
  amountMinor: income.defaultAmountMinor,
  payDayStr: String(income.payDay),
  recurrence: income.recurrence,
  anchorDate: income.anchorDate ?? todayISO(),
  personChoice: income.personId,
  categoryChoice: income.categoryId ?? null,
});

/**
 * Whether the form says anything its starting point does not. The owner's own
 * category choice is compared, not the derived fallback: a legacy income with
 * no category resolves to a default nobody picked, which is not an edit.
 */
function incomeDraftDirty(draft: IncomeDraft, start: IncomeDraft): boolean {
  const said = (d: IncomeDraft) => [d.kind, d.nameTouched ? d.name.trim() : "", d.amountRaw.trim(), d.payDayStr, d.recurrence, d.anchorDate, d.personChoice, d.categoryChoice];
  return JSON.stringify(said(draft)) !== JSON.stringify(said(start));
}

/** The income column a rule files under until the owner picks one: the salary column, else the first. */
function defaultIncomeCategory(categories: { id: string; name: string }[]) {
  const salary = tr.template.categoryNames.salary.toLocaleLowerCase("tr-TR");
  return (categories.find((c) => c.name.toLocaleLowerCase("tr-TR").includes(salary)) ?? categories[0])?.id ?? null;
}

/** What each field says under itself once a save has been refused. */
function incomeFieldErrors(
  draft: { amountMinor: number | null; payDayStr: string },
  attempted: boolean,
  dayValid: boolean,
  categoryId: string | null,
) {
  return {
    amount: attempted && !(draft.amountMinor != null && draft.amountMinor > 0) ? tr.required.amount : null,
    day: (draft.payDayStr !== "" || attempted) && !dayValid ? tr.incomes.dayError : null,
    category: attempted && categoryId == null ? tr.required.category : null,
  };
}

function useIncomeForm(incomes: Income[], onEditStart: () => void) {
  const userId = useUserId();
  const operationGuard = useOperationGuard();
  // Persons and categories load live, so their defaults are derived.
  const persons = usePersonsState().data;
  const incomeCategories = useCategoriesState().data.filter((c) => c.kind === "income");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState(newIncomeDraft);
  const [busy, setBusy] = useState(false);
  const patch = (next: Partial<IncomeDraft>) => setDraft((current) => ({ ...current, ...next }));
  const editing = editingId ? incomes.find((income) => income.id === editingId) : undefined;
  const dirty = incomeDraftDirty(draft, editing ? incomeDraftOf(editing) : newIncomeDraft()) && !busy;
  useDirtyExitGuard(dirty);
  const personId = assignedPersonId(draft.personChoice, persons);
  const categoryId = draft.categoryChoice ?? defaultIncomeCategory(incomeCategories);
  // The kind provides the default title; a hand-typed title always wins.
  const name = draft.nameTouched && draft.name.trim() !== "" ? draft.name : tr.incomeKinds[draft.kind];
  const dayValid = isMonthDay(draft.payDayStr);
  const scheduleValid = draft.recurrence === "monthly" ? dayValid : Boolean(draft.anchorDate);
  const valid = name.trim() !== "" && draft.amountMinor != null && draft.amountMinor > 0 && scheduleValid && personId != null && categoryId != null;

  // The button stays live: a refused press marks what is missing instead.
  const [attempted, setAttempted] = useState(false);
  const [saved, setSaved] = useState(false);
  if (saved && dirty) setSaved(false);
  const reset = () => {
    setAttempted(false);
    setSaved(false);
    setEditingId(null);
    setDraft(newIncomeDraft());
  };

  const save = () => operationGuard.run(async () => {
    if (busy) return;
    if (!valid) return setAttempted(true);
    setBusy(true);
    try {
      const monthly = draft.recurrence === "monthly";
      await upsertRecurringIncome(userId, {
        id: editingId ?? undefined,
        name: name.trim(),
        kind: draft.kind,
        defaultAmountMinor: draft.amountMinor!,
        currency: "TRY",
        payDay: monthly ? Number(draft.payDayStr) : dayOf(draft.anchorDate),
        recurrence: draft.recurrence,
        anchorDate: monthly ? null : draft.anchorDate,
        personId: personId!,
        categoryId: categoryId!,
        isActive: editing ? editing.isActive : true,
        note: editing?.note ?? null,
      });
      scheduleSync(userId);
      reset();
      setSaved(true);
    } catch {
      void appError(tr.errors.saveFailed);
    } finally {
      setBusy(false);
    }
  });

  const errors = incomeFieldErrors(draft, attempted, dayValid, categoryId);
  return {
    editingId, draft, patch, busy, valid, saved, save, reset, errors, persons, personId, incomeCategories, categoryId, dayValid, userId,
    startEdit: (income: Income) => confirmDiscard(dirty, () => {
      setSaved(false);
      setEditingId(income.id);
      setDraft(incomeDraftOf(income));
      onEditStart();
    }),
  };
}

function IncomeFormCard({ form }: { form: ReturnType<typeof useIncomeForm> }) {
  const { draft, patch } = form;
  const submit = <Button label={form.editingId ? tr.common.save : tr.settings.addIncomeRule} onPress={() => void form.save()} loading={form.busy} done={form.saved} />;
  return (
    <Card>
      <PanelHeader icon={Banknote} title={form.editingId ? tr.incomes.editTitle : tr.incomes.formTitle} description={tr.incomes.formHint} />
      <IncomeCadence recurrence={draft.recurrence} payDay={form.dayValid ? Number(draft.payDayStr) : 15} anchorDate={draft.anchorDate} />
      <Label>{tr.incomes.kindLabel}</Label>
      <Chips label={tr.incomes.kindLabel} options={KINDS.map((id) => ({ id, name: tr.incomeKinds[id] }))} chosen={draft.kind} onChoose={(kind) => patch({ kind })} />
      <TextField
        label={tr.incomes.nameLabel}
        value={draft.nameTouched ? draft.name : ""}
        onChangeText={(name) => patch({ name, nameTouched: true })}
        placeholder={tr.placeholders.example(tr.incomeKinds[draft.kind])}
        maxLength={INPUT_LIMITS.text}
        style={{ marginBottom: spacing.md }}
      />
      <MoneyField
        label={tr.settings.defaultAmount}
        value={draft.amountRaw}
        onChangeMinor={(amountRaw, amountMinor) => patch({ amountRaw, amountMinor })}
        error={form.errors.amount}
      />
      <Label>{tr.incomes.recurrenceLabel}</Label>
      <Chips
        label={tr.incomes.recurrenceLabel}
        options={[{ id: "monthly", name: tr.incomes.monthly }, { id: "weekly", name: tr.incomes.weekly }, { id: "biweekly", name: tr.incomes.biweekly }]}
        chosen={draft.recurrence}
        onChoose={(recurrence) => patch({ recurrence })}
      />
      {draft.recurrence === "monthly" ? (
        <MonthDayField
          label={tr.settings.payDay}
          value={draft.payDayStr}
          onChange={(payDayStr) => patch({ payDayStr })}
          error={form.errors.day}
        />
      ) : (
        <View style={{ marginBottom: spacing.md }}>
          <DateField label={tr.incomes.firstPaymentDate} value={draft.anchorDate} onChange={(anchorDate) => patch({ anchorDate })} />
        </View>
      )}
      <PersonAssignment label={tr.tx.personIncome} people={form.persons} value={form.personId} onChange={(personChoice) => patch({ personChoice })} />
      <Select
        label={tr.incomes.categoryLabel}
        placeholder={form.incomeCategories.length > 0 ? tr.tx.categoryPlaceholder : tr.tx.categoryRequiredEmpty}
        options={form.incomeCategories.map((c) => ({ value: c.id, label: c.name, icon: categoryIconComponent(c) }))}
        value={form.categoryId}
        onChange={(categoryChoice) => patch({ categoryChoice })}
        error={form.errors.category}
        onCreate={categoryCreateAction({
          userId: form.userId, kind: "income", isTransfer: false, categories: form.incomeCategories,
          onCreated: (categoryChoice) => patch({ categoryChoice }),
        })}
      />
      {form.editingId ? (
        <Row>
          <View style={{ flex: 1 }}>{submit}</View>
          <Button label={tr.common.cancel} variant="ghost" onPress={form.reset} />
        </Row>
      ) : submit}
    </Card>
  );
}

export default function IncomeRulesScreen() {
  const userId = useUserId();
  const incomesState = useRecurringIncomesState();
  const personsState = usePersonsState();
  const categoriesState = useCategoriesState();
  const incomes = incomesState.data;
  const { scrollRef, scrollToForm } = useScrollToForm();
  const form = useIncomeForm(incomes, scrollToForm);
  const { status, ready, retry } = combineLiveStates([incomesState, personsState, categoriesState]);

  const remove = async (income: Income) => {
    try {
      const snapshot = await deleteRecurringIncomeWithExpected(userId, income.id);
      scheduleSync(userId);
      if (snapshot) {
        warningNotice();
        showUndo(`${income.name} · ${tr.common.deleted}`, () => restoreDeletedRule(userId, snapshot).then(() => scheduleSync(userId)), "warning");
      }
    } catch {
      void appError(tr.errors.saveFailed);
    }
  };

  const title = tr.settings.incomeRules;
  if (!ready) return <DataGateScreen width="workspace" title={title} back="/(tabs)/settings" status={status} retry={retry} skeleton={<CardListSkeleton />} />;
  return (
    <Screen title={title} back="/(tabs)/settings" width="workspace" scrollRef={scrollRef}>
      <DataStateNotice status={status} retry={retry} />
      <WorkspaceSplit
        testID="incomes-workspace"
        wideLayout={incomes.length === 0 ? "stack" : "split"}
        primary={<IncomeFormCard form={form} />}
        secondary={(
          <View>
            <SectionHeader description={tr.incomes.listHint}>{tr.incomes.listTitle}</SectionHeader>
            {incomes.length === 0 ? (
              <EmptyState icon={Banknote} title={tr.incomes.emptyTitle} hint={tr.incomes.emptyHint} />
            ) : (
              <CardList
                items={incomes}
                keyExtractor={(r) => r.id}
                renderItem={(r) => (
                  <RuleRow
                    title={r.name}
                    meta={tr.incomeKinds[r.kind]}
                    badges={[{ text: cadenceLabel(r.recurrence, r.payDay) }]}
                    amountMinor={r.defaultAmountMinor}
                    currency={r.currency}
                    onPress={() => form.startEdit(r)}
                    onEdit={() => form.startEdit(r)}
                    onDelete={() => void remove(r)}
                  />
                )}
              />
            )}
          </View>
        )}
      />
    </Screen>
  );
}
