/** Subscription add/edit modal. Price edits append to price_history (spec §4.1). */

import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import BellRing from "lucide-react-native/icons/bell-ring";
import CalendarClock from "lucide-react-native/icons/calendar-clock";
import Repeat2 from "lucide-react-native/icons/repeat-2";
import WalletCards from "lucide-react-native/icons/wallet-cards";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { CreditCardCycleRequiredError, deleteSubscriptionWithExpected, ensureSubscriptionCategory, upsertSubscription } from "../data/repo";
import { useAnsweredForId, useCategoriesState, usePersonsState, useSourcesState, useSubscriptionsState, useUserId, useYearCategories } from "../data/hooks";
import { combineLiveStates } from "../data/live-state";
import { classifyRecordId } from "../domain/route-params";
import { advanceDueDate, dueDateInMonth, nextDueAfter } from "../domain/recurrence";
import { isValidCardCycle } from "../domain/card-statements";
import { normalizedMonthlyLoadMinor } from "../domain/analytics";
import { dayOf, isMonthDay, type ISODate, monthKeyOf, todayISO, yearOf } from "../domain/calendar";
import { formatMinorCompact, formatMinorInput } from "../domain/money";
import { dateLabel, shortDateLabel, tr } from "../i18n/tr";
import { scheduleSync } from "../sync/engine";
import { categoryIconComponent } from "../ui/category-icon";
import { Logo, PaymentSourceLogo } from "../ui/logo";
import { CurrencySelect } from "../ui/currency-picker";
import { Amount, Body, Button, Card, DataGateScreen, DataStateNotice, FieldError, FieldLabel, FieldNote, MoneyField, PanelHeader, Row, Screen, Select, TextField, ToggleRow, useScrollToForm } from "../ui/components";
import { INPUT_LIMITS } from "../domain/input";
import { useSubmitOnEnter } from "../ui/keyboard";
import { DateField } from "../kit/ui/date-field";
import { Chips } from "../kit/ui/tiles";
import { CardCycleMissing } from "../ui/card-cycle-fields";
import { devError } from "../services/logger";
import { navigateBack } from "../kit/ui/navigation";
import { useOperationGuard } from "../ui/operation-guard";
import { confirmDiscard, useDirtyExitGuard, useDraftDirty } from "../kit/ui/dirty-exit";
import { MonthDayField } from "../ui/month-day-field";
import { appType, iconSize, radius, spacing, type, useTheme } from "../ui/theme";
import { WorkspaceSplit } from "../ui/workspace-layout";
import { assignedPersonId, PersonAssignment } from "../ui/person-assignment";
import { categoryCreateAction, sourceCreateActions } from "../ui/inline-create";
import { showSaveResult } from "../ui/save-result";
import { appError } from "../kit/ui/dialog";
import { showNotice } from "../kit/ui/undo";
import { successNotice } from "../kit/ui/haptics";

function EquivalentColumn({ label, minor, currency }: { label: string; minor: number | null; currency: string }) {
  const { palette } = useTheme();
  return (
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text style={[type.caption, { color: palette.textSecondary }]}>{label}</Text>
      {minor == null ? (
        <Text style={[appType.amountSm, { color: palette.text, marginTop: 2 }]}>—</Text>
      ) : (
        <Amount minor={minor} currency={currency} colorized={false} style={{ ...type.label, textAlign: "left", marginTop: 2 }} />
      )}
    </View>
  );
}

function SubscriptionFormArtwork({
  name,
  cycle,
  intervalMonths,
  amountMinor,
  amountMode,
  currency,
  schedule,
  nextDueDate,
  followingDueDate,
}: {
  name: string;
  cycle: "monthly" | "yearly" | "custom";
  intervalMonths: number;
  amountMinor: number | null;
  amountMode: "fixed" | "variable";
  currency: string;
  schedule: string;
  nextDueDate: ISODate | null;
  followingDueDate: ISODate | null;
}) {
  const { palette } = useTheme();
  const cycleLabel = cycle === "monthly" ? tr.subs.monthly : cycle === "yearly" ? tr.subs.yearly : tr.subs.custom;
  const interval = cycle === "monthly" ? 1 : cycle === "yearly" ? 12 : Math.max(1, Math.min(12, intervalMonths || 1));
  // 0 is the "no estimate yet" sentinel for a variable subscription, not a
  // real forecast — treat it the same as unset rather than showing "₺0,00".
  const knownMinor = amountMinor == null || amountMinor === 0 ? null : amountMinor;
  const monthlyMinor = knownMinor == null ? null : normalizedMonthlyLoadMinor(knownMinor, interval);
  // The year's total divided once, as `subscriptionCostSummary` does: twelve
  // rounded months put ₺1.199,04 here for a ₺1.199 yearly plan.
  const annualMinor = knownMinor == null ? null : normalizedMonthlyLoadMinor(knownMinor * 12, interval);
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={tr.subs.previewA11y(
        name || tr.subs.formIdentity,
        cycleLabel,
        schedule || tr.common.none,
        monthlyMinor == null ? tr.common.none : formatMinorCompact(monthlyMinor, currency),
      )}
      style={{
        marginBottom: spacing.lg,
        gap: spacing.md,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
        <Logo name={name || tr.subs.title} domain="" size={46} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[type.heading, { color: palette.text }]}>{name || tr.subs.formIdentity}</Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.xs, marginTop: spacing.xs }}>
            <Repeat2 accessible={false} size={iconSize.compact} color={palette.accentText} />
            <Text style={[type.small, { color: palette.textSecondary }]}>{cycleLabel}</Text>
            <Text style={[type.small, { color: palette.textSecondary, flexShrink: 1 }]}>
              · {schedule || (cycle === "yearly" ? tr.subs.yearlyRenewalDate : tr.subs.billingDay)}
            </Text>
          </View>
        </View>
      </View>

      {/* One date to read; the one after it is a note under it, not a second box to compare. */}
      <View style={{ paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.md, backgroundColor: palette.primarySoft }}>
        <Text style={[type.small, { color: palette.textSecondary }]}>{tr.subs.nextCharge}</Text>
        <Text style={[type.label, { color: palette.primaryText, marginTop: 2 }]}>{nextDueDate ? dateLabel(nextDueDate) : "—"}</Text>
        {followingDueDate ? (
          <Text style={[type.small, { color: palette.textSecondary, marginTop: 2 }]}>{tr.subs.followingCharge(shortDateLabel(followingDueDate))}</Text>
        ) : null}
      </View>

      {/* A variable bill has no monthly or annual equivalent to state: the
          number in the field is a guess, and multiplying a guess by twelve
          presents it as a commitment. That column pair is replaced by what is
          actually true about the rule. */}
      {amountMode === "variable" ? (
        <View>
          <Text style={[type.caption, { color: palette.textSecondary }]}>{tr.tx.amount}</Text>
          <Text style={[type.label, { color: palette.text, marginTop: 2 }]}>{tr.subs.variesEachMonth}</Text>
          <Text style={[type.small, { color: palette.textSecondary, marginTop: 2 }]}>
            {monthlyMinor == null
              ? tr.subs.noEstimateYet
              : tr.subs.estimatePerMonth(formatMinorCompact(monthlyMinor, currency))}
          </Text>
        </View>
      ) : (
        <View style={{ flexDirection: "row", alignItems: "stretch" }}>
          <EquivalentColumn label={tr.subs.monthlyEquivalent} minor={monthlyMinor} currency={currency} />
          <View style={{ width: StyleSheet.hairlineWidth, backgroundColor: palette.border, marginHorizontal: spacing.sm }} />
          <EquivalentColumn label={tr.subs.annualEquivalent} minor={annualMinor} currency={currency} />
        </View>
      )}
    </View>
  );
}

export default function SubscriptionFormModal() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const record = classifyRecordId(id);
  const subscriptionsState = useSubscriptionsState();
  const existing = record?.mode === "edit" ? subscriptionsState.data.find((s) => s.id === record.id) : undefined;
  // Dated proof, not merely "the query ran": this query is not parameterised
  // by the id, so a completion from before the row was written would otherwise
  // read as "no such subscription". See `useAnsweredForId`.
  const answered = useAnsweredForId(subscriptionsState, record, existing != null);
  if (!record) return <Redirect href="/(tabs)/subscriptions" />;
  if (record.mode === "edit" && !existing) {
    if (!answered) {
      return <DataGateScreen width="workspace" title={tr.subs.edit} back="/(tabs)/subscriptions" status={subscriptionsState.status} retry={subscriptionsState.retry} />;
    }
    return <Redirect href="/(tabs)/subscriptions" />;
  }
  return <SubscriptionForm key={existing?.id ?? "new"} existing={existing} />;
}

type ExistingSubscription = ReturnType<typeof useSubscriptionsState>["data"][number];

interface SubscriptionFields {
  name: string;
  amountRaw: string;
  amountMinor: number | null;
  amountMode: "fixed" | "variable";
  currency: string;
  cycle: "monthly" | "yearly" | "custom";
  intervalStr: string;
  billingDayStr: string;
  yearlyRenewalDate: ISODate | null;
  categoryId: string | null;
  sourceId: string | null;
  personChoice: string | null;
  isActive: boolean;
  autoPay: boolean;
  isTrial: boolean;
  trialDate: string | null;
  note: string;
}

const NEW_SUBSCRIPTION: SubscriptionFields = {
  name: "", amountRaw: "", amountMinor: null, amountMode: "fixed", currency: "TRY", cycle: "monthly",
  intervalStr: "1", billingDayStr: "1", yearlyRenewalDate: null, categoryId: null, sourceId: null, personChoice: null,
  isActive: true, autoPay: false, isTrial: false, trialDate: null, note: "",
};

/** What the form opens as: the rule being edited, or a new monthly one. */
function initialSubscription(existing: ExistingSubscription | undefined): SubscriptionFields {
  if (!existing) return NEW_SUBSCRIPTION;
  // 0 on a variable rule is the "no estimate yet" sentinel, not a real
  // amount — the field reopens empty rather than pre-filling "0,00".
  const amountKnown = !(existing.amountMode === "variable" && existing.amountMinor === 0);
  return {
    name: existing.name,
    amountRaw: amountKnown ? formatMinorInput(existing.amountMinor) : "",
    amountMinor: amountKnown ? existing.amountMinor : null,
    amountMode: existing.amountMode,
    currency: existing.currency,
    cycle: existing.cycle,
    intervalStr: String(existing.intervalMonths),
    billingDayStr: String(existing.billingDay),
    yearlyRenewalDate: existing.cycle === "yearly" ? existing.nextDueDate : null,
    categoryId: existing.categoryId,
    sourceId: existing.paymentSourceId,
    personChoice: existing.personId,
    isActive: existing.isActive,
    autoPay: existing.autoPay,
    isTrial: existing.trialEndDate != null,
    trialDate: existing.trialEndDate,
    note: existing.note ?? "",
  };
}

/** The first charge on or after today: this month's billing day while it is still ahead, else the next one. */
function firstDueDate(today: ISODate, billingDay: number, intervalMonths: number): ISODate {
  const thisMonth = dueDateInMonth(monthKeyOf(today), billingDay);
  return thisMonth >= today ? thisMonth : nextDueAfter(today, today, intervalMonths, billingDay);
}

function useSubscriptionForm(existing: ExistingSubscription | undefined, toTop: () => void) {
  const userId = useUserId();
  const categoriesState = useCategoriesState();
  const sourcesState = useSourcesState();
  const personsState = usePersonsState();
  const sources = sourcesState.data;
  const persons = personsState.data;
  const router = useRouter();
  const operationGuard = useOperationGuard();
  const close = () => navigateBack(router, "/(tabs)/subscriptions");
  const data = combineLiveStates([categoriesState, sourcesState, personsState]);
  const [fields, setFields] = useState(() => initialSubscription(existing));
  const patch = (next: Partial<SubscriptionFields>) => setFields((current) => ({ ...current, ...next }));
  const [busy, setBusy] = useState(false);
  const [showCategoryOffer, setShowCategoryOffer] = useState(false);
  const { amountMinor: _parsed, ...draft } = fields;
  const dirty = useDraftDirty(JSON.stringify(draft), data.ready) && !busy;
  const { allowExit } = useDirtyExitGuard(dirty);

  const { cycle, amountMode } = fields;
  const billingDay = cycle === "yearly" && fields.yearlyRenewalDate ? dayOf(fields.yearlyRenewalDate) : Number(fields.billingDayStr);
  const intervalMonths = cycle === "monthly" ? 1 : cycle === "yearly" ? 12 : Number(fields.intervalStr);
  const scheduleValid = isMonthDay(billingDay) && Number.isInteger(intervalMonths) && intervalMonths >= 1;
  const personId = assignedPersonId(fields.personChoice, persons);
  const selectedSource = sources.find((source) => source.id === fields.sourceId);
  const sourceValid = selectedSource?.type !== "credit_card" || isValidCardCycle(selectedSource);
  // A variable bill's cost is genuinely unknown until the first invoice
  // arrives, so it is the one field that may stay empty; a fixed
  // subscription always names a real recurring charge.
  const amountValid = amountMode === "variable" ? fields.amountMinor == null || fields.amountMinor >= 0 : fields.amountMinor != null && fields.amountMinor > 0;
  const valid = data.ready && fields.name.trim() !== "" && amountValid && scheduleValid && (cycle !== "yearly" || fields.yearlyRenewalDate != null)
    && (!fields.isTrial || fields.trialDate != null) && personId != null && sourceValid;
  // The button stays live: a refused press marks what is missing instead.
  const [attempted, setAttempted] = useState(false);
  const missing = {
    name: fields.name.trim() === "",
    amount: !amountValid,
    interval: cycle === "custom" && !(Number.isInteger(intervalMonths) && intervalMonths >= 1),
    day: cycle !== "yearly" && !isMonthDay(billingDay),
    renewal: cycle === "yearly" && fields.yearlyRenewalDate == null,
    trial: fields.isTrial && fields.trialDate == null,
  };
  const expenseCategories = categoriesState.data.filter((category) => category.kind === "expense");
  const yearCategories = useYearCategories(yearOf(todayISO()), fields.categoryId);
  const selectedCategoryId = expenseCategories.some((category) => category.id === fields.categoryId) ? fields.categoryId : null;
  const today = todayISO();
  const previewDueDate = cycle === "yearly" ? fields.yearlyRenewalDate : scheduleValid ? firstDueDate(today, billingDay, intervalMonths) : null;
  const followingDueDate = previewDueDate && scheduleValid ? advanceDueDate(previewDueDate, intervalMonths, billingDay) : null;

  const nextDueDateFor = (): ISODate => {
    const now = todayISO();
    if (cycle === "yearly" && fields.yearlyRenewalDate) return fields.yearlyRenewalDate;
    // An edit that keeps the day and interval keeps the charge it was waiting for.
    if (existing?.billingDay === billingDay && existing.intervalMonths === intervalMonths) return existing.nextDueDate;
    return existing ? nextDueAfter(now, now, intervalMonths, billingDay) : firstDueDate(now, billingDay, intervalMonths);
  };

  const announce = (savedId: string, nextDueDate: ISODate) => {
    const name = fields.name.trim();
    if (existing) {
      successNotice();
      return showNotice(tr.saved.updated(name));
    }
    showSaveResult({
      name, amountMinor: fields.amountMinor || null, currency: fields.currency,
      detail: tr.saved.subscription(dateLabel(nextDueDate)),
      undo: () => deleteSubscriptionWithExpected(userId, savedId).then(() => scheduleSync(userId)),
      edit: { label: tr.common.edit, run: () => router.push({ pathname: "/subscription-form", params: { id: savedId } }) },
    });
  };

  const persist = async (categoryId: string) => {
    const nextDueDate = nextDueDateFor();
    try {
      const savedId = await upsertSubscription(userId, {
        id: existing?.id,
        name: fields.name.trim(),
        amountMinor: fields.amountMinor ?? 0,
        amountMode,
        currency: fields.currency,
        cycle,
        intervalMonths,
        billingDay,
        nextDueDate,
        paymentSourceId: fields.sourceId,
        categoryId,
        personId: personId!,
        isActive: fields.isActive,
        trialEndDate: fields.isTrial ? fields.trialDate : null,
        autoPay: fields.autoPay,
        // Logos are derived from the name; a stored domain still serves as a favicon fallback.
        websiteDomain: existing?.websiteDomain || null,
        note: fields.note.trim() || null,
      });
      announce(savedId, nextDueDate);
    } finally {
      scheduleSync(userId);
    }
    allowExit(close);
  };

  const save = () => {
    if (busy) return;
    if (!valid) {
      setAttempted(true);
      if (missing.name || missing.amount) toTop();
      if (!Object.values(missing).some(Boolean) && sourceValid) void appError(tr.required.general);
      return;
    }
    if (!selectedCategoryId) {
      setAttempted(true);
      setShowCategoryOffer(true);
      return;
    }
    return operationGuard.run(async () => {
      setBusy(true);
      try {
        await persist(selectedCategoryId);
      } catch (e) {
        devError("subscription.save", e);
        void appError(e instanceof CreditCardCycleRequiredError ? tr.sources.cycleRequired : tr.errors.saveFailed);
      } finally {
        setBusy(false);
      }
    });
  };

  const acceptCategoryOffer = () => operationGuard.run(async () => {
    if (!valid) return;
    setBusy(true);
    try {
      const categoryId = await ensureSubscriptionCategory(userId, tr.subs.suggestedCategoryName);
      patch({ categoryId });
      setShowCategoryOffer(false);
      await persist(categoryId);
    } catch (e) {
      devError("subscription.category", e);
      void appError(tr.errors.saveFailed);
    } finally {
      setBusy(false);
    }
  });

  // What the schedule fields say under themselves once a save has been refused.
  const scheduleErrors = {
    interval: attempted && missing.interval ? tr.required.general : null,
    renewal: attempted && missing.renewal ? tr.required.date : null,
    day: (fields.billingDayStr !== "" || attempted) && missing.day ? tr.incomes.dayError : null,
  };
  return {
    existing, data, fields, patch, busy, valid, save, attempted, missing, scheduleErrors, acceptCategoryOffer, cancel: () => confirmDiscard(dirty, () => allowExit(close)), persons, sources, personId, sourceValid, userId,
    expenseCategories, yearCategories, selectedCategoryId, showCategoryOffer, setShowCategoryOffer, previewDueDate, followingDueDate,
  };
}

type SubscriptionFormModel = ReturnType<typeof useSubscriptionForm>;

function SubscriptionIdentityCard({ form }: { form: SubscriptionFormModel }) {
  const { fields, patch } = form;
  const variable = fields.amountMode === "variable";
  return (
    <Card>
      <SubscriptionFormArtwork
        name={fields.name}
        cycle={fields.cycle}
        intervalMonths={Number(fields.intervalStr)}
        amountMinor={fields.amountMinor}
        amountMode={fields.amountMode}
        currency={fields.currency}
        nextDueDate={form.previewDueDate}
        followingDueDate={form.followingDueDate}
        schedule={fields.cycle === "yearly"
          ? (fields.yearlyRenewalDate ? dateLabel(fields.yearlyRenewalDate) : "")
          : (fields.billingDayStr ? tr.subs.daySchedule(fields.billingDayStr) : "")}
      />
      <TextField
        label={tr.subs.name}
        value={fields.name}
        onChangeText={(name) => patch({ name })}
        maxLength={INPUT_LIMITS.text}
        examples={tr.placeholders.subscription}
        error={form.attempted && form.missing.name ? tr.required.name : null}
        style={{ marginBottom: spacing.sm }}
      />
      {/* The choice between a fixed and a variable amount changes what the
          field below it is for — asked first, "tahmini tutar" and an
          empty field both read as intentional instead of unfinished. */}
      <View style={{ marginBottom: spacing.sm }}>
        <ToggleRow title={tr.subs.variableAmount} subtitle={tr.subs.variableAmountHint} value={variable} onValueChange={(value) => patch({ amountMode: value ? "variable" : "fixed" })} />
      </View>
      <MoneyField
        label={`${variable ? tr.subs.estimatedAmountFieldLabel : tr.tx.amount} · ${fields.currency}`}
        value={fields.amountRaw}
        onChangeMinor={(amountRaw, amountMinor) => patch({ amountRaw, amountMinor })}
        error={form.attempted && form.missing.amount ? tr.required.amount : null}
      />
      <Row>
        <CurrencySelect testID="subscription-currency" value={fields.currency} onChange={(currency) => patch({ currency })} />
      </Row>
    </Card>
  );
}

function SubscriptionScheduleCard({ form }: { form: SubscriptionFormModel }) {
  const { fields, patch } = form;
  return (
    <Card>
      <PanelHeader icon={CalendarClock} title={tr.subs.formSchedule} description={tr.subs.formScheduleHint} />
      <FieldLabel>{tr.subs.cycle}</FieldLabel>
      <Chips
        label={tr.subs.cycle}
        options={[{ id: "monthly", name: tr.subs.monthly }, { id: "yearly", name: tr.subs.yearly }, { id: "custom", name: tr.subs.custom }]}
        chosen={fields.cycle}
        onChoose={(cycle) => patch({ cycle })}
      />
      {fields.cycle === "custom" ? (
        <FieldNote note={tr.subs.intervalHint}>
          <TextField
            label={tr.subs.intervalLabel}
            value={fields.intervalStr}
            onChangeText={(intervalStr) => patch({ intervalStr })}
            keyboardType="number-pad"
            maxLength={INPUT_LIMITS.numeric}
            error={form.scheduleErrors.interval}
            style={{ marginBottom: spacing.md }}
          />
        </FieldNote>
      ) : null}
      {fields.cycle === "yearly" ? (
        <FieldNote note={tr.subs.yearlyRenewalHint}>
          <View testID="date-field" style={{ marginBottom: spacing.md }}>
            <DateField
              label={tr.subs.yearlyRenewalDate}
              value={fields.yearlyRenewalDate}
              min={todayISO()}
              onChange={(date) => patch({ yearlyRenewalDate: date, billingDayStr: String(dayOf(date)) })}
            />
            {form.scheduleErrors.renewal ? <FieldError text={form.scheduleErrors.renewal} /> : null}
          </View>
        </FieldNote>
      ) : (
        <FieldNote note={tr.subs.billingDayHint}>
          <MonthDayField
            label={tr.subs.billingDay}
            value={fields.billingDayStr}
            onChange={(billingDayStr) => patch({ billingDayStr })}
            error={form.scheduleErrors.day}
          />
        </FieldNote>
      )}
    </Card>
  );
}

function SubscriptionAssignmentCard({ form }: { form: SubscriptionFormModel }) {
  const router = useRouter();
  const { palette } = useTheme();
  const { fields, patch } = form;
  return (
    <Card>
      <PanelHeader icon={WalletCards} title={tr.subs.formAssignment} description={tr.subs.formAssignmentHint} />
      <Select
        label={tr.tx.categoryQuestion("expense")}
        placeholder={form.expenseCategories.length > 0 ? tr.tx.categoryPlaceholder : tr.tx.categoryRequiredEmpty}
        options={form.yearCategories.filter((category) => category.kind === "expense").map((category) => ({ value: category.id, label: category.name, icon: categoryIconComponent(category) }))}
        value={form.selectedCategoryId}
        error={form.attempted && !form.selectedCategoryId ? tr.required.category : null}
        onChange={(categoryId) => {
          patch({ categoryId });
          form.setShowCategoryOffer(false);
        }}
        onCreate={categoryCreateAction({
          userId: form.userId, kind: "expense", isTransfer: false, categories: form.expenseCategories,
          onCreated: (categoryId) => {
            patch({ categoryId });
            form.setShowCategoryOffer(false);
          },
        })}
      />
      {form.showCategoryOffer && !form.selectedCategoryId ? (
        <View style={{ backgroundColor: palette.primarySoft, borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.md }}>
          <Body style={{ marginBottom: spacing.sm }}>{tr.subs.categoryOffer}</Body>
          <Row gap={spacing.sm} style={{ alignItems: "center", flexWrap: "wrap" }}>
            <Button size="sm" variant="secondary" label={tr.subs.categoryOfferAccept} onPress={() => void form.acceptCategoryOffer()} loading={form.busy} />
            <Button size="sm" variant="ghost" label={tr.subs.categoryOfferDecline} onPress={() => form.setShowCategoryOffer(false)} disabled={form.busy} />
          </Row>
        </View>
      ) : null}
      <Select
        label={tr.tx.sourceQuestionRecurring}
        placeholder={tr.tx.sourcePlaceholder}
        options={form.sources.map((s) => ({ value: s.id, label: s.name, icon: <PaymentSourceLogo name={s.name} type={s.type} logoRef={s.logoRef} /> }))}
        value={fields.sourceId}
        onChange={(sourceId) => patch({ sourceId })}
        onCreate={sourceCreateActions({
          userId: form.userId, ownerId: form.persons.find((person) => person.isSelf)?.id ?? null, sources: form.sources,
          onCreated: (sourceId) => patch({ sourceId }), openCardSetup: () => router.push("/payment-sources"),
        })}
      />
      {!form.sourceValid ? (
        <CardCycleMissing onOpen={() => router.push("/payment-sources")} />
      ) : null}
      <PersonAssignment label={tr.tx.personSubscription} people={form.persons} value={form.personId} onChange={(personChoice) => patch({ personChoice })} />
    </Card>
  );
}

function SubscriptionBehaviorCard({ form }: { form: SubscriptionFormModel }) {
  const { fields, patch, existing } = form;
  const variable = fields.amountMode === "variable";
  return (
    <Card>
      <PanelHeader icon={BellRing} title={tr.subs.formBehavior} description={tr.subs.formBehaviorHint} />
      <ToggleRow title={tr.subs.trialToggle} subtitle={tr.subs.trialToggleHint} value={fields.isTrial} onValueChange={(isTrial) => patch({ isTrial })} />
      {fields.isTrial ? (
        <View testID="date-field" style={{ marginBottom: spacing.sm }}>
          <DateField label={tr.subs.trialDate} value={fields.trialDate} onChange={(trialDate) => patch({ trialDate })} />
          {form.attempted && form.missing.trial ? <FieldError text={tr.required.date} /> : null}
        </View>
      ) : null}
      <ToggleRow title={tr.subs.autoPay} subtitle={variable ? tr.subs.variableAutoPayHint : tr.subs.autoPayHint} value={fields.autoPay} onValueChange={(autoPay) => patch({ autoPay })} />
      <ToggleRow title={tr.common.active} value={fields.isActive} onValueChange={(isActive) => patch({ isActive })} />
      <TextField
        label={tr.common.note}
        value={fields.note}
        onChangeText={(note) => patch({ note })}
        maxLength={INPUT_LIMITS.note}
        multiline
        placeholder={tr.common.optionalHint}
        style={{ marginTop: spacing.sm }}
      />
      {existing && fields.amountMinor != null && fields.amountMinor !== existing.amountMinor ? (
        <Body muted style={{ ...type.small, marginTop: spacing.md }}>
          {tr.subs.priceHistory}: {formatMinorCompact(existing.amountMinor, existing.currency)} → {formatMinorCompact(fields.amountMinor, fields.currency)}
        </Body>
      ) : null}
    </Card>
  );
}

function SubscriptionForm({ existing }: { existing?: ExistingSubscription }) {
  const { scrollRef, scrollToForm } = useScrollToForm();
  const form = useSubscriptionForm(existing, scrollToForm);
  useSubmitOnEnter(() => void form.save(), form.valid && !form.busy);
  const title = existing ? tr.subs.edit : tr.subs.add;
  if (!form.data.ready) return <DataGateScreen width="workspace" title={title} back="/(tabs)/subscriptions" status={form.data.status} retry={form.data.retry} />;
  return (
    <Screen title={title} back="/(tabs)/subscriptions" width="workspace" scrollRef={scrollRef}>
      <DataStateNotice status={form.data.status} retry={form.data.retry} />
      <WorkspaceSplit
        testID="subscription-form-workspace"
        primary={<SubscriptionIdentityCard form={form} />}
        secondary={(
          <>
            <SubscriptionScheduleCard form={form} />
            <SubscriptionAssignmentCard form={form} />
          </>
        )}
      />
      <SubscriptionBehaviorCard form={form} />
      <Row>
        <Button label={tr.common.cancel} variant="ghost" disabled={form.busy} onPress={form.cancel} />
        <View style={{ flex: 1 }}>
          <Button label={tr.common.save} onPress={() => void form.save()} loading={form.busy} />
        </View>
      </Row>
    </Screen>
  );
}
