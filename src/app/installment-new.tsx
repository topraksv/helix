/** New / edit installment plan or loan (also supports mid-progress "4/6 paid" entry), and a loan's closure or restructure (spec §3.1). */

import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { closeInstallmentPlan, createInstallmentPlan, CreditCardCycleRequiredError, deletePlan, deleteTransaction, FxRateUnavailableError, InstallmentHistoryConflictError, InstallmentTotalTooSmallError, reopenInstallmentPlan, restorePlan, restoreTransaction, updateInstallmentPlan } from "../data/repo";
import { useAllTransactionsState, useAnsweredForId, useCategoriesState, usePersonsState, usePlansState, useSourcesState, useUserId, useYearCategories } from "../data/hooks";
import { combineLiveStates } from "../data/live-state";
import { classifyRecordId } from "../domain/route-params";
import { addMonthsToKey, type ISODate, type MonthKey, monthKeyOf, todayISO, yearOf } from "../domain/calendar";
import { isValidInstallmentCount, ownsDueDay, planAmounts, planDraft, planForSighting, planProgress, planRefundTotals, type GeneratedInstallment } from "../domain/installments";
import { formatMinorCompact, formatMinorInput } from "../domain/money";
import { installmentSplitText, withCurrency } from "../ui/installment-text";
import { dateLabel, monthLabel, tr } from "../i18n/tr";
import CalendarRange from "lucide-react-native/icons/calendar-range";
import CreditCard from "lucide-react-native/icons/credit-card";
import Landmark from "lucide-react-native/icons/landmark";
import Trash from "lucide-react-native/icons/trash";
import Undo2 from "lucide-react-native/icons/undo-2";
import { categoryIconComponent } from "../ui/category-icon";
import { PaymentSourceLogo } from "../ui/logo";
import { Body, Button, Card, CardActions, CardList, ChoiceTile, DataGateScreen, DataStateNotice, FadeIn, FieldLabel, FieldNote, IconButton, ListRow, MetricStrip, MoneyField, MonthStepper, PanelHeader, Screen, SegmentBar, Select, StatusPill, TextField, useScrollToForm } from "../ui/components";
import { FormActions } from "../kit/ui/form-actions";
import { INPUT_LIMITS } from "../domain/input";
import { DateField } from "../kit/ui/date-field";
import { radioGroupKeys } from "../kit/ui/keys";
import { Segmented } from "../kit/ui/segmented";
import { useSubmitOnEnter } from "../ui/keyboard";
import { scheduleSync } from "../sync/engine";
import { appType, iconSize, iconStroke, radius, spacing, type, useTheme, weight } from "../ui/theme";
import { navigateBack } from "../kit/ui/navigation";
import { devError } from "../services/logger";
import { lookupRate, useFxRates } from "../services/fx-fetch";
import { useOperationGuard } from "../ui/operation-guard";
import { useDirtyExitGuard, useDraftDirty } from "../kit/ui/dirty-exit";
import { WorkspaceSplit } from "../ui/workspace-layout";
import { CardCycleMissing } from "../ui/card-cycle-fields";
import { showSaveResult } from "../ui/save-result";
import { assignedPersonId, PersonAssignment } from "../ui/person-assignment";
import { categoryCreateAction, sourceCreateActions } from "../ui/inline-create";
import { appConfirm, appError } from "../kit/ui/dialog";
import { showNotice, showUndo } from "../kit/ui/undo";
import { successNotice, warningNotice } from "../kit/ui/haptics";

function InstallmentTimeline({ count, startMonth }: { count: number; startMonth: MonthKey }) {
  const { palette } = useTheme();
  const safeCount = Number.isInteger(count) && count > 0 ? count : 1;
  const visibleCount = Math.min(safeCount, 6);
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={tr.installments.timelineA11y(safeCount, monthLabel(startMonth))}
      style={{ marginBottom: spacing.lg }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
        {Array.from({ length: visibleCount }, (_, index) => {
          const month = addMonthsToKey(startMonth, index);
          return (
            <React.Fragment key={`${month}-${safeCount}`}>
              {index > 0 ? (
                <View style={{ flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: palette.border, marginTop: 16 }} />
              ) : null}
              <FadeIn delay={index * 45} style={{ alignItems: "center", width: 38 }}>
                <View
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: radius.lg,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: index === 0 ? palette.primary : palette.surfaceAlt,
                  }}
                >
                  <Text style={[type.caption, { color: index === 0 ? palette.onPrimary : palette.text, fontWeight: weight.bold }]}>
                    {index + 1}
                  </Text>
                </View>
                <Text style={[type.caption, { color: palette.textSecondary, marginTop: 3 }]}>
                  {monthLabel(month).slice(0, 3)}
                </Text>
              </FadeIn>
            </React.Fragment>
          );
        })}
      </View>
      {safeCount > visibleCount ? (
        <Body muted style={{ ...type.caption, marginTop: spacing.xs, textAlign: "right" }}>
          {tr.installments.timelineMore(safeCount - visibleCount)}
        </Body>
      ) : null}
    </View>
  );
}

export default function PlanModal() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const record = classifyRecordId(id);
  const plansState = usePlansState();
  const existing = record?.mode === "edit" ? plansState.data.find((p) => p.id === record.id) : undefined;
  // Dated proof, not merely "the query ran": this query is not parameterised
  // by the id, so a completion from before the row was written would otherwise
  // read as "no such plan". See `useAnsweredForId`.
  const answered = useAnsweredForId(plansState, record, existing != null);
  if (!record) return <Redirect href="/(tabs)/cash-flow/installments" />;
  if (record.mode === "edit" && !existing) {
    if (!answered) {
      return <DataGateScreen width="workspace" title={tr.installments.editTitle} back="/(tabs)/cash-flow/installments" status={plansState.status} retry={plansState.retry} />;
    }
    return <Redirect href="/(tabs)/cash-flow/installments" />;
  }
  return <PlanForm key={existing?.id ?? "new"} existing={existing} />;
}

/** The plan's own rows, read as the list screen reads them, so an edit has something to edit against. */
function PlanState({ planId }: { planId: string }) {
  const transactionsState = useAllTransactionsState();
  const items: GeneratedInstallment[] = transactionsState.data
    .filter((t) => t.installmentPlanId === planId && t.installmentNo != null)
    .map((t) => ({
      installmentNo: t.installmentNo!,
      month: monthKeyOf(t.effectiveDate),
      amountMinor: t.amountTryMinor,
      effectiveDate: t.effectiveDate,
      status: t.status,
    }))
    .sort((a, b) => a.installmentNo - b.installmentNo);
  if (items.length === 0) return null;
  const progress = planProgress(items);
  const finished = progress.remaining === 0;
  const current = items.find((item) => item.status === "pending");
  return (
    <Card>
      <PanelHeader
        icon={CalendarRange}
        title={tr.installments.planStateTitle}
        description={tr.installments.planStateHint}
        right={<StatusPill tone={finished ? "ok" : "muted"} label={tr.installments.progress(progress.paid, progress.total)} />}
      />
      <SegmentBar ratio={progress.paid / Math.max(progress.total, 1)} segments={progress.total} height={8} />
      <MetricStrip
        items={[
          {
            label: tr.installments.currentInstallment,
            node: (
              <Body style={appType.amountCell}>
                {current ? tr.installments.nthOfTotal(current.installmentNo, progress.total) : tr.installments.allPaid}
              </Body>
            ),
          },
          { label: tr.installments.monthlyAmount, minor: progress.monthlyMinor },
          { label: tr.installments.remainingAmount, minor: progress.remainingMinor },
        ]}
      />
      <Body muted style={{ marginTop: spacing.md }}>
        {current
          ? tr.installments.currentMonthLine(monthLabel(current.month), monthLabel(progress.endMonth))
          : tr.installments.finishedLine(monthLabel(progress.endMonth))}
      </Body>
    </Card>
  );
}

/**
 * The refunds recorded against this purchase, and what it comes to after them.
 *
 * A refund row opens THIS screen from the ledger — plan rows always do — so this
 * is where a refund is seen, and removed if it was entered wrong.
 */
function PlanRefunds({ planId }: { planId: string }) {
  const userId = useUserId();
  const router = useRouter();
  const transactionsState = useAllTransactionsState();
  const rows = transactionsState.data.filter((t) => t.installmentPlanId === planId);
  // A closed loan's payoff is the one unnumbered row that is not a refund.
  const refunds = rows.filter((t) => t.installmentNo == null && t.amountTryMinor < 0).sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  const { purchaseMinor, refundedMinor, leftMinor } = planRefundTotals(rows, (t) => t.amountTryMinor);
  const remove = (id: string, amountMinor: number) => {
    void (async () => {
      try {
        const snapshot = await deleteTransaction(userId, id);
        scheduleSync(userId);
        if (snapshot) {
          warningNotice();
          showUndo(tr.installments.refundDeleted(formatMinorCompact(-amountMinor)), () => restoreTransaction(userId, snapshot).then(() => scheduleSync(userId)), "warning", { text: tr.installments.refundDeletedDetail });
        }
      } catch {
        void appError(tr.errors.saveFailed);
      }
    })();
  };
  // The summary and the way in are one card; the refunds themselves are rows in
  // a list of their own, which is how every other list here draws its dividers
  // and lets a row's press fill reach the card's edge.
  return (
    <>
      <Card>
        <PanelHeader icon={Undo2} title={tr.installments.refundsTitle} description={tr.installments.refundsHint} />
        {refunds.length > 0 ? (
          <MetricStrip
            items={[
              { label: tr.installments.purchaseTotal, minor: purchaseMinor },
              { label: tr.installments.refundsTotal, minor: -refundedMinor },
              { label: tr.installments.netTotal, minor: leftMinor },
            ]}
          />
        ) : (
          <Body muted>{tr.installments.refundsEmpty}</Body>
        )}
        <View style={{ marginTop: spacing.md }}>
          <Button
            icon={Undo2}
            label={tr.installments.refundAdd}
            variant="secondary"
            onPress={() => router.push({ pathname: "/installment-refund", params: { plan: planId } })}
          />
        </View>
      </Card>
      <CardList
        items={refunds}
        keyExtractor={(refund) => refund.id}
        renderItem={(refund) => (
          <ListRow
            title={formatMinorCompact(-refund.amountTryMinor)}
            subtitle={[monthLabel(monthKeyOf(refund.effectiveDate)), refund.note].filter(Boolean).join(" · ")}
            right={(
              <IconButton
                icon={Trash}
                tone="danger"
                label={`${tr.common.delete} · ${formatMinorCompact(-refund.amountTryMinor)}`}
                onPress={() => remove(refund.id, refund.amountTryMinor)}
              />
            )}
          />
        )}
      />
    </>
  );
}

type Plan = ReturnType<typeof usePlansState>["data"][number];
type Person = ReturnType<typeof usePersonsState>["data"][number];
type PlanRow = ReturnType<typeof useAllTransactionsState>["data"][number];

/** A loan action that failed, said in words the owner can act on. */
function reportLoanActionFailure(scope: string, error: unknown): void {
  devError(scope, error);
  void appError(error instanceof FxRateUnavailableError
      ? tr.errors.fxUnavailable
      : error instanceof InstallmentHistoryConflictError
        ? tr.installments.historyConflict
        : tr.errors.saveFailed);
}

/** A saved plan as the input its own save would take, at `factor`. */
function savedPlanInput(plan: Plan, persons: Person[], factor: number) {
  return {
    title: plan.title,
    kind: plan.kind,
    totalAmountMinor: plan.totalAmountMinor,
    monthlyAmountMinor: plan.monthlyAmountMinor,
    installmentCount: plan.installmentCount,
    currency: plan.currency,
    fxRate: plan.currency === "TRY" ? null : String(factor),
    startMonth: plan.startMonth,
    dueDay: plan.dueDay,
    paymentSourceId: plan.paymentSourceId,
    personId: plan.personId,
    personIsSelf: persons.find((person) => person.id === plan.personId)?.isSelf === true,
    categoryId: plan.categoryId,
    note: plan.note,
    tryFactor: factor,
  };
}

/**
 * What a bank can still do to a running loan: close it early, or change what
 * is left of it.
 *
 * Every action works on the plan as it is SAVED, never on the form beside it,
 * so an edit half-typed there cannot leak into a payoff. A closure removes
 * instalments: the card says what goes before it is pressed, and it can always
 * be taken back — from the undo bar at once, and from the closed card for as
 * long as the loan exists.
 */
function LoanActions({ plan, persons, rateTry }: { plan: Plan; persons: Person[]; rateTry: number | null }) {
  const transactionsState = useAllTransactionsState();
  const rows = transactionsState.data.filter((t) => t.installmentPlanId === plan.id);
  const instalments = rows.filter((t) => t.installmentNo != null).sort((a, b) => a.installmentNo! - b.installmentNo!);
  const pending = instalments.filter((t) => t.status === "pending");
  if (plan.closedOn) {
    return <ClosedLoanCard plan={plan} payoff={rows.find((t) => t.installmentNo == null && t.amountMinor > 0)} />;
  }
  if (pending.length === 0) return null;
  return (
    <>
      <RestructureLoanCard plan={plan} persons={persons} rateTry={rateTry} pending={pending} paidCount={instalments.length - pending.length} />
      <CloseLoanCard plan={plan} instalments={instalments} />
    </>
  );
}

function ClosedLoanCard({ plan, payoff }: { plan: Plan; payoff: PlanRow | undefined }) {
  const userId = useUserId();
  const operationGuard = useOperationGuard();
  const [busy, setBusy] = useState(false);
  const closedOn = plan.closedOn as ISODate;
  const reopen = () => {
    // Taking the reopen back closes the loan again exactly as it was closed.
    const closure = { closedOn, payoffMinor: payoff?.amountMinor ?? 0, note: payoff?.note ?? null };
    void operationGuard.run(async () => {
      setBusy(true);
      try {
        await reopenInstallmentPlan(userId, plan.id);
        scheduleSync(userId);
        successNotice();
        showUndo(tr.installments.reopenedNotice, () => closeInstallmentPlan(userId, plan.id, closure).then(() => scheduleSync(userId)));
      } catch (error) {
        reportLoanActionFailure("installment.reopen", error);
      } finally {
        setBusy(false);
      }
    });
  };
  return (
    <Card>
      <PanelHeader
        icon={Landmark}
        title={tr.installments.closedTitle}
        description={tr.installments.closedLine(dateLabel(closedOn), payoff ? formatMinorCompact(payoff.amountMinor, plan.currency) : null)}
      />
      <Body muted style={{ ...type.small, marginBottom: spacing.md }}>{tr.installments.reopenOutcome}</Body>
      <Button icon={Undo2} variant="secondary" label={tr.installments.reopenAction} onPress={reopen} loading={busy} disabled={busy} />
    </Card>
  );
}

function RestructureLoanCard({
  plan,
  persons,
  rateTry,
  pending,
  paidCount,
}: {
  plan: Plan;
  persons: Person[];
  rateTry: number | null;
  pending: PlanRow[];
  paidCount: number;
}) {
  const userId = useUserId();
  const operationGuard = useOperationGuard();
  const nextMonthly = pending[0]?.amountMinor ?? plan.monthlyAmountMinor ?? null;
  const [monthlyRaw, setMonthlyRaw] = useState(nextMonthly != null ? formatMinorInput(nextMonthly) : "");
  const [monthlyMinor, setMonthlyMinor] = useState<number | null>(nextMonthly);
  const [remainingStr, setRemainingStr] = useState(String(pending.length));
  const [busy, setBusy] = useState(false);
  const remaining = Number(remainingStr);
  const amountOk = monthlyMinor != null && monthlyMinor > 0;
  const countOk = Number.isInteger(remaining) && remaining >= 1 && isValidInstallmentCount(paidCount + remaining);
  const valid = amountOk && countOk && rateTry != null;
  const [attempted, setAttempted] = useState(false);
  const restructure = () => void operationGuard.run(async () => {
    if (busy) return;
    if (!valid) {
      setAttempted(true);
      if (rateTry == null) void appError(tr.errors.fxUnavailable);
      return;
    }
    setBusy(true);
    try {
      // The plan as saved, which is also what taking this back restores.
      const before = savedPlanInput(plan, persons, rateTry);
      await updateInstallmentPlan(userId, plan.id, { ...before, totalAmountMinor: null, monthlyAmountMinor: monthlyMinor, installmentCount: paidCount + remaining });
      scheduleSync(userId);
      successNotice();
      showUndo(tr.installments.restructuredNotice, () => updateInstallmentPlan(userId, plan.id, before).then(() => scheduleSync(userId)));
    } catch (error) {
      reportLoanActionFailure("installment.restructure", error);
    } finally {
      setBusy(false);
    }
  });
  return (
    <Card>
      <PanelHeader icon={CalendarRange} title={tr.installments.restructureTitle} description={tr.installments.restructureHint} />
      <MoneyField
        label={withCurrency(tr.installments.restructureMonthly, plan.currency)}
        value={monthlyRaw}
        error={attempted && !amountOk ? tr.required.amount : null}
        onChangeMinor={(raw, minor) => {
          setMonthlyRaw(raw);
          setMonthlyMinor(minor);
        }}
      />
      <TextField
        label={tr.installments.restructureRemaining}
        value={remainingStr}
        onChangeText={setRemainingStr}
        keyboardType="number-pad"
        maxLength={INPUT_LIMITS.numeric}
        error={attempted && !countOk ? tr.required.general : null}
        style={{ marginBottom: spacing.md }}
      />
      {valid ? (
        <Body muted style={{ ...type.small, marginBottom: spacing.md }}>
          {tr.installments.restructurePreview(
            remaining,
            formatMinorCompact(monthlyMinor, plan.currency),
            monthLabel(addMonthsToKey(monthKeyOf(pending[0]!.effectiveDate), remaining - 1)),
          )}
        </Body>
      ) : null}
      <CardActions variant="secondary" label={tr.installments.restructureAction} onSave={restructure} loading={busy} />
    </Card>
  );
}

function CloseLoanCard({ plan, instalments }: { plan: Plan; instalments: PlanRow[] }) {
  const userId = useUserId();
  const operationGuard = useOperationGuard();
  const today = todayISO();
  const [closedOn, setClosedOn] = useState<ISODate>(today);
  const [payoffRaw, setPayoffRaw] = useState("");
  const [payoffMinor, setPayoffMinor] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  // A loan closed before its first instalment never ran; that one is deleted.
  const closesAfterFirst = instalments.some((t) => t.effectiveDate <= closedOn);
  const valid = payoffMinor != null && payoffMinor >= 0 && closedOn <= today && closesAfterFirst;
  const removed = instalments.filter((t) => t.effectiveDate > closedOn).length;
  const [attempted, setAttempted] = useState(false);
  const close = () => {
    if (busy) return;
    if (!valid) {
      setAttempted(true);
      // A day before the first instalment is said by the line above the button.
      return;
    }
    void operationGuard.run(async () => {
      setBusy(true);
      try {
        await closeInstallmentPlan(userId, plan.id, { closedOn, payoffMinor, note: note.trim() || null });
        scheduleSync(userId);
        warningNotice();
        showUndo(tr.installments.closedNotice, () => reopenInstallmentPlan(userId, plan.id).then(() => scheduleSync(userId)), "warning");
      } catch (error) {
        reportLoanActionFailure("installment.close", error);
      } finally {
        setBusy(false);
      }
    });
  };
  return (
    <Card>
      <PanelHeader icon={Landmark} title={tr.installments.closeTitle} description={tr.installments.closeHint} />
      <View testID="date-field" style={{ marginBottom: spacing.md }}>
        <DateField label={tr.installments.closedOnField} value={closedOn} onChange={setClosedOn} max={today} />
      </View>
      <MoneyField
        label={withCurrency(tr.installments.payoffAmount, plan.currency)}
        value={payoffRaw}
        error={attempted && !(payoffMinor != null && payoffMinor >= 0) ? tr.required.amount : null}
        onChangeMinor={(raw, minor) => {
          setPayoffRaw(raw);
          setPayoffMinor(minor);
        }}
      />
      <TextField label={tr.installments.closeNote} value={note} onChangeText={setNote} maxLength={INPUT_LIMITS.text} style={{ marginBottom: spacing.md }} />
      {/* What goes, said over the button: it closes at once, and the undo bar takes it back. */}
      <Body style={{ ...type.small, marginBottom: spacing.md }}>
        {!closesAfterFirst
          ? tr.installments.closeBeforeFirst
          : valid ? tr.installments.closeOutcome(dateLabel(closedOn), formatMinorCompact(payoffMinor, plan.currency), removed) : tr.installments.closePreview(removed)}
      </Body>
      <View style={{ alignItems: "flex-start" }}>
        <IconButton icon={Landmark} tone="danger" label={tr.installments.closeAction} text={tr.installments.closeAction} onPress={close} disabled={busy} />
      </View>
    </Card>
  );
}

function saveFailureMessage(error: unknown): string {
  if (error instanceof CreditCardCycleRequiredError) return tr.sources.cycleRequired;
  if (error instanceof InstallmentTotalTooSmallError) return tr.installments.totalTooSmall;
  return error instanceof InstallmentHistoryConflictError ? tr.installments.historyConflict : tr.errors.saveFailed;
}

/** How the entered figure splits: a monthly amount's total, or a whole purchase's first and later instalments. */
function amountInfo(mode: "total" | "monthly", amountMinor: number, count: number, currency: string): string | null {
  return mode === "monthly"
    ? tr.installments.monthlyTotalInfo(count, formatMinorCompact(amountMinor, currency), formatMinorCompact(amountMinor * count, currency))
    : installmentSplitText(amountMinor, count, currency);
}

type ExistingPlan = ReturnType<typeof usePlansState>["data"][number];

interface PlanFields {
  kind: "card_installment" | "loan";
  title: string;
  amountRaw: string;
  amountMinor: number | null;
  countText: string;
  /** "6.000 in 6" and "1.000 a month, 6 times" are one plan said two ways; until chosen, it follows the kind. */
  modeChoice: "total" | "monthly" | null;
  startChoice: MonthKey | null;
  sourceId: string | null;
  personChoice: string | null;
  categoryId: string | null;
  /** A loan's own payment day; without one a loan from an account with no day put every instalment on the 1st. */
  dueDayText: string;
}

const NEW_PLAN: PlanFields = {
  kind: "card_installment", title: "", amountRaw: "", amountMinor: null, countText: "6", modeChoice: null,
  startChoice: null, sourceId: null, personChoice: null, categoryId: null, dueDayText: "",
};

function planFields(plan: ExistingPlan | undefined): PlanFields {
  if (!plan) return NEW_PLAN;
  // Whichever figure the plan was saved with: imported plans carry a monthly amount even on a card.
  const amountMinor = plan.totalAmountMinor ?? plan.monthlyAmountMinor;
  return {
    kind: plan.kind, title: plan.title, amountRaw: amountMinor != null ? formatMinorInput(amountMinor) : "", amountMinor,
    countText: String(plan.installmentCount), modeChoice: plan.totalAmountMinor != null ? "total" : "monthly",
    startChoice: plan.startMonth, sourceId: plan.paymentSourceId, personChoice: plan.personId, categoryId: plan.categoryId,
    // Read only where the plan owns its day (`ownsDueDay`); on a card the card's day wins.
    dueDayText: plan.dueDay != null ? String(plan.dueDay) : "",
  };
}

/** A plan keeps the currency it was bought in; saving it as TRY at factor 1 would rewrite 100 USD as ₺100. */
function usePlanRate(userId: string, plan: ExistingPlan | undefined) {
  const currency = plan?.currency ?? "TRY";
  useFxRates();
  return { currency, rateTry: currency === "TRY" ? 1 : lookupRate(userId, currency)?.rate.rateTry ?? null };
}

/** The plan form's fields, what they add up to, and saving it. */
function usePlanForm(existing: ExistingPlan | undefined, toTop: () => void) {
  const userId = useUserId();
  const sourcesState = useSourcesState();
  const personsState = usePersonsState();
  const categoriesState = useCategoriesState();
  const yearCategories = useYearCategories(yearOf(todayISO()));
  const transactionsState = useAllTransactionsState();
  const plansState = usePlansState();
  const operationGuard = useOperationGuard();
  const router = useRouter();
  const data = combineLiveStates([sourcesState, personsState, categoriesState, transactionsState, plansState]);
  const persons = personsState.data;
  const close = () => navigateBack(router, "/(tabs)/cash-flow/installments");
  const [fields, setFields] = useState(() => planFields(existing));
  const set = <K extends keyof PlanFields>(key: K) => (value: PlanFields[K]) => setFields((current) => ({ ...current, [key]: value }));
  const [busy, setBusy] = useState(false);
  const { allowExit } = useDirtyExitGuard(useDraftDirty(JSON.stringify(fields), data.ready) && !busy);
  const { currency, rateTry } = usePlanRate(userId, existing);
  const amountMode = fields.modeChoice ?? (fields.kind === "loan" ? "monthly" : "total");
  const personId = assignedPersonId(fields.personChoice, persons);
  const selectedSource = sourcesState.data.find((source) => source.id === fields.sourceId) ?? null;
  const draft = planDraft({ ...fields, existingStartMonth: existing?.startMonth ?? null, card: selectedSource, today: todayISO() });
  const closed = existing?.closedOn != null;
  const valid = data.ready && draft.valid && personId != null && rateTry != null && !closed;
  // The button stays live: a refused press marks what is missing instead.
  const [attempted, setAttempted] = useState(false);
  const missing = {
    title: fields.title.trim() === "",
    amount: (fields.amountMinor ?? 0) <= 0,
    count: !isValidInstallmentCount(draft.count),
    source: !draft.sourceChosen,
  };

  /** A refused press marks its fields; a reason no field shows is said once. */
  const refuse = () => {
    setAttempted(true);
    if (missing.title || missing.amount) toTop();
    const shown = Object.values(missing).some(Boolean) || !draft.cardSourceValid || !draft.dueDayValid || closed;
    if (!shown) void appError(rateTry == null ? tr.errors.fxUnavailable : tr.required.general);
  };

  /** Writes the plan and leaves the card that says what it did. */
  const write = async (input: Parameters<typeof createInstallmentPlan>[1]) => {
    if (existing) {
      await updateInstallmentPlan(userId, existing.id, input, { reschedule: draft.reschedule });
      successNotice();
      showNotice(tr.saved.updated(input.title));
      return;
    }
    const planId = await createInstallmentPlan(userId, input);
    showSaveResult({
      name: input.title, amountMinor: fields.amountMinor!, currency, detail: tr.saved.plan(draft.count),
      undo: () => deletePlan(userId, planId).then(() => scheduleSync(userId)),
    });
  };

  const save = () => operationGuard.run(async () => {
    if (!valid || !personId) return refuse();
    const amounts = {
      totalAmountMinor: amountMode === "total" ? fields.amountMinor! : null,
      monthlyAmountMinor: amountMode === "monthly" ? fields.amountMinor! : null,
      installmentCount: draft.count,
    };
    // The purchase may already be here from a workbook or a statement under another name.
    // Said, not refused: two identical purchases are two plans.
    const twin = existing ? null : planForSighting({
      month: draft.startMonth,
      amountMinor: planAmounts(amounts)[0]!,
      endMonth: addMonthsToKey(draft.startMonth, draft.count - 1),
      startMonth: draft.startMonth,
      paymentSourceId: fields.sourceId,
    }, currency === "TRY" ? plansState.data : []);
    if (twin && !(await appConfirm(tr.installments.twinTitle, tr.installments.twinBody(twin.plan.title), tr.installments.twinConfirm))) return;
    setBusy(true);
    try {
      const input = {
        title: fields.title.trim(), kind: fields.kind, ...amounts, currency, fxRate: currency === "TRY" ? null : String(rateTry),
        startMonth: draft.startMonth, dueDay: draft.dueDay, paymentSourceId: fields.sourceId, personId,
        personIsSelf: persons.find((p) => p.id === personId)!.isSelf, categoryId: fields.categoryId, note: existing?.note ?? null, tryFactor: rateTry!,
      };
      await write(input);
      scheduleSync(userId);
      allowExit(close);
    } catch (e) {
      devError("installment.save", e);
      void appError(saveFailureMessage(e));
    } finally {
      setBusy(false);
    }
  });

  // Deleting a plan tombstones every generated instalment, so the bar counts them; it brings back exactly those.
  const remove = () => operationGuard.run(async () => {
    try {
      const deleted = await deletePlan(userId, existing!.id);
      scheduleSync(userId);
      if (deleted) {
        warningNotice();
        showUndo(tr.installments.deletedNotice, () => restorePlan(userId, deleted).then(() => scheduleSync(userId)), "warning", { text: tr.installments.deletedDetail(existing!.title, deleted.length - 1) });
      }
      allowExit(close);
    } catch {
      void appError(tr.errors.saveFailed);
    }
  });

  return {
    isEdit: existing != null, data, persons, categories: categoriesState.data, yearCategories, sources: sourcesState.data, selectedSource, currency, rateTry, userId,
    fields, set, amountMode, personId, draft, closed, valid, busy, save, remove, attempted, missing,
  };
}

type PlanFormModel = ReturnType<typeof usePlanForm>;

function PlanDetailsCard({ form }: { form: PlanFormModel }) {
  const { fields, set, draft, currency, amountMode } = form;
  const { palette } = useTheme();
  const kinds = [{ id: "card_installment", label: tr.installments.plan, icon: CreditCard }, { id: "loan", label: tr.installments.loan, icon: Landmark }] as const;
  const amountLabel = amountMode === "total" ? tr.installments.totalAmount : tr.installments.monthlyAmount;
  return (
    <Card>
      <PanelHeader icon={CreditCard} title={tr.installments.planDetails} description={form.isEdit ? tr.installments.editHint : tr.installments.planDetailsHint} />
      <View role="radiogroup" {...radioGroupKeys()} accessibilityLabel={tr.installments.planType} style={{ flexDirection: "row", gap: spacing.sm, marginBottom: spacing.md }}>
        {kinds.map(({ id, label, icon: Icon }) => {
          const selected = fields.kind === id;
          return (
            <ChoiceTile key={id} label={label} selected={selected} onPress={() => set("kind")(id)} minHeight={76}>
              <Icon accessible={false} size={iconSize.tile} color={selected ? palette.accentText : palette.textSecondary} strokeWidth={iconStroke.regular} />
            </ChoiceTile>
          );
        })}
      </View>
      <TextField
        label={tr.installments.titleField}
        value={fields.title}
        onChangeText={set("title")}
        maxLength={INPUT_LIMITS.text}
        examples={tr.placeholders.installment}
        error={form.attempted && form.missing.title ? tr.required.name : null}
        style={{ marginBottom: spacing.md }}
      />
      <View style={{ marginBottom: spacing.md }}>
        <Segmented
          label={tr.tx.amount}
          options={[{ id: "total", name: tr.installments.totalAmount }, { id: "monthly", name: tr.installments.monthlyAmount }]}
          chosen={amountMode}
          onChoose={set("modeChoice")}
        />
      </View>
      <MoneyField
        label={withCurrency(amountLabel, currency)}
        value={fields.amountRaw}
        error={form.attempted && form.missing.amount ? tr.required.amount : null}
        onChangeMinor={(raw, minor) => {
          set("amountRaw")(raw);
          set("amountMinor")(minor);
        }}
      />
      <TextField
        label={tr.installments.count}
        value={fields.countText}
        onChangeText={set("countText")}
        keyboardType="number-pad"
        maxLength={INPUT_LIMITS.numeric}
        error={form.attempted && form.missing.count ? tr.required.count : null}
        style={{ marginBottom: spacing.md }}
      />
      {form.rateTry == null ? <Body muted style={{ ...type.small, marginBottom: spacing.sm }}>{tr.errors.fxUnavailable}</Body> : null}
      {form.valid && fields.amountMinor ? <Body muted style={type.small}>{amountInfo(amountMode, fields.amountMinor, draft.count, currency)}</Body> : null}
    </Card>
  );
}

/** The owner picks the first instalment's month; what fell due since is counted under it, not asked. */
function StartMonthPicker({ form }: { form: PlanFormModel }) {
  const { set, draft } = form;
  return (
    <>
      <FieldLabel>{tr.installments.startMonth}</FieldLabel>
      <MonthStepper value={draft.startMonth} onChange={set("startChoice")} />
      <InstallmentTimeline count={draft.count} startMonth={draft.startMonth} />
      {draft.paid > 0 ? <Body muted style={{ ...type.small, marginBottom: spacing.md }}>{tr.installments.paidSoFar(draft.paid, draft.count)}</Body> : null}
    </>
  );
}

function PlanScheduleCard({ form }: { form: PlanFormModel }) {
  const router = useRouter();
  const { fields, set, draft } = form;
  // Cards first for an instalment purchase; a cash or bank source takes it paid by hand.
  const sourceOptions = fields.kind === "card_installment"
    ? [...form.sources].sort((a, b) => Number(b.type === "credit_card") - Number(a.type === "credit_card"))
    : form.sources;
  const ownDay = ownsDueDay(fields.kind, form.selectedSource);
  return (
    <Card>
      <PanelHeader icon={CalendarRange} title={tr.installments.scheduleAndAssignment} description={tr.installments.scheduleAndAssignmentHint} />
      <StartMonthPicker form={form} />
      {draft.reschedule ? <Body muted style={{ ...type.small, marginBottom: spacing.md }}>{tr.installments.rescheduleNote}</Body> : null}
      <Select
        label={tr.tx.sourceQuestionRecurring}
        placeholder={tr.tx.sourcePlaceholder}
        options={sourceOptions.map((s) => ({ value: s.id, label: s.name, icon: <PaymentSourceLogo name={s.name} type={s.type} logoRef={s.logoRef} /> }))}
        value={fields.sourceId}
        error={form.attempted && form.missing.source ? tr.tx.installmentNeedsSource : null}
        onChange={set("sourceId")}
        onCreate={sourceCreateActions({
          userId: form.userId, ownerId: form.persons.find((person) => person.isSelf)?.id ?? null, sources: form.sources,
          onCreated: set("sourceId"), openCardSetup: () => router.push("/payment-sources"),
        })}
      />
      {draft.cardSourceValid ? null : (
        <CardCycleMissing onOpen={() => router.push("/payment-sources")} />
      )}
      {ownDay ? (
        <FieldNote note={tr.installments.dueDayHint}>
          <TextField
            label={tr.installments.dueDayField}
            value={fields.dueDayText}
            onChangeText={set("dueDayText")}
            keyboardType="number-pad"
            maxLength={INPUT_LIMITS.numeric}
            placeholder={tr.placeholders.example(String(form.selectedSource?.dueDay ?? 1))}
            error={draft.dueDayValid ? null : tr.required.day}
            style={{ marginBottom: spacing.md }}
          />
        </FieldNote>
      ) : null}
      <PersonAssignment label={tr.tx.personExpense} people={form.persons} value={form.personId} onChange={set("personChoice")} />
      <Select
        label={tr.tx.categoryQuestion("expense")}
        placeholder={tr.tx.categoryPlaceholder}
        options={form.yearCategories.filter((c) => c.kind === "expense").map((c) => ({ value: c.id, label: c.name, icon: categoryIconComponent(c) }))}
        value={fields.categoryId}
        onChange={set("categoryId")}
        onCreate={categoryCreateAction({ userId: form.userId, kind: "expense", isTransfer: false, categories: form.categories, onCreated: set("categoryId") })}
      />
      {form.closed ? <Body muted style={type.small}>{tr.installments.closedEditLocked}</Body> : null}
    </Card>
  );
}

function PlanForm({ existing }: { existing?: ExistingPlan }) {
  const { scrollRef, scrollToForm } = useScrollToForm();
  const form = usePlanForm(existing, scrollToForm);
  const title = existing ? tr.installments.editTitle : tr.installments.newTitle;
  useSubmitOnEnter(() => void form.save(), form.valid && !form.busy);
  if (!form.data.ready) return <DataGateScreen width="workspace" title={title} back="/(tabs)/cash-flow/installments" status={form.data.status} retry={form.data.retry} />;
  return (
    <Screen title={title} back="/(tabs)/cash-flow/installments" width="workspace" scrollRef={scrollRef}>
      <DataStateNotice status={form.data.status} retry={form.data.retry} />
      {existing ? <PlanState planId={existing.id} /> : null}
      <WorkspaceSplit testID="installment-form-workspace" primary={<PlanDetailsCard form={form} />} secondary={<PlanScheduleCard form={form} />} />
      {/* Before what is done to a saved plan: each of those saves itself. */}
      <FormActions onSave={() => void form.save()} loading={form.busy} back="/(tabs)/cash-flow/installments" />
      {existing?.kind === "loan" ? <LoanActions plan={existing} persons={form.persons} rateTry={form.rateTry} /> : null}
      {existing ? (
        <>
          <PlanRefunds planId={existing.id} />
          <View style={{ alignItems: "flex-start" }}>
            <IconButton icon={Trash} tone="danger" label={tr.installments.delete} text={tr.installments.delete} onPress={() => void form.remove()} disabled={form.busy} />
          </View>
        </>
      ) : null}
    </Screen>
  );
}
