/** Reconcile the balance by stating the real total (one dated adjustment); editing the start month and opening, which recomputes the whole table, is demoted to a collapsed section. Shared by the settings page and the Mali Tablo modal. */

import { useState } from "react";
import { View } from "react-native";
import { useRouter, type Href } from "expo-router";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import Scale from "lucide-react-native/icons/scale";
import Trash from "lucide-react-native/icons/trash";
import { declareMonthOpeningBalance, deleteBalanceAdjustment, restoreBalanceAdjustment, setBalanceDeclaration, setCurrentBalance, setOpeningBalance } from "../data/repo";
import { settingValue, useAdjustmentsState, useAllTransactionsState, useBalanceColumns, useCategoriesState, useLedgerState, usePlansState, useSettingsMapState, useSourcesState, useTxLike, useUserId } from "../data/hooks";
import { combineLiveStates } from "../data/live-state";
import { scheduleSync } from "../sync/engine";
import { addMonthsToKey, type MonthKey, monthKeyOf, todayISO, yearOf } from "../domain/calendar";
import { balanceDeclarationDrift, declarationAdjustmentMinor, declaredMonthOf, driftCandidates, parseBalanceDeclaration } from "../domain/balance-declaration";
import { installmentDisplayTitle } from "../domain/installments";
import { formatMinorCompact, formatMinorInput } from "../domain/money";
import { dateLabel, monthLabel, tr } from "../i18n/tr";
import { Amount, Body, Button, Card, CardActions, CardList, CardListSkeleton, DataGateScreen, DataStateNotice, FadeIn, IconButton, Label, ListRow, MoneyField, MonthStepper, Notice, PanelHeader, Screen, SectionHeader, StatusPill } from "./components";
import { useOperationGuard } from "./operation-guard";
import { userMessage } from "../kit/domain/user-error";
import { devError } from "../services/logger";
import { radius, spacing, type, useTheme, weight } from "./theme";
import { navigateBack } from "../kit/ui/navigation";
import { useDirtyExitGuard } from "../kit/ui/dirty-exit";
import { WorkspaceSplit } from "./workspace-layout";
import { appError } from "../kit/ui/dialog";
import { showNotice, showUndo } from "../kit/ui/undo";
import { warningNotice } from "../kit/ui/haptics";

function BalanceBridge({
  computedMinor,
  targetMinor,
}: {
  computedMinor: number;
  targetMinor: number;
}) {
  const { palette } = useTheme();
  const differenceMinor = targetMinor - computedMinor;
  const changed = differenceMinor !== 0;
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={`${tr.settings.computedBalance}: ${formatMinorCompact(computedMinor)}. ${tr.settings.balanceDifference}: ${formatMinorCompact(differenceMinor)}. ${tr.settings.realBalance}: ${formatMinorCompact(targetMinor)}.`}
      style={{
        flexDirection: "row",
        alignItems: "stretch",
        gap: spacing.sm,
        marginBottom: spacing.lg,
      }}
    >
      {/* Both figures stand on the floor of the row: either name may take a second line. */}
      <View style={{ flex: 1, minWidth: 0, justifyContent: "flex-end" }}>
        <Body muted style={{ ...type.caption, marginBottom: spacing.xs }}>{tr.settings.computedBalance}</Body>
        <Amount minor={computedMinor} colorized={false} style={{ ...type.label, textAlign: "left" }} />
      </View>
      <View
        style={{
          width: 82,
          flexShrink: 0,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: radius.md,
          backgroundColor: changed ? palette.warning + "14" : palette.surfaceAlt,
          paddingHorizontal: spacing.xs,
          paddingVertical: spacing.sm,
        }}
      >
        <ArrowRight accessible={false} size={15} color={changed ? palette.warningText : palette.textSecondary} />
        <Amount
          minor={differenceMinor}
          color={differenceMinor > 0 ? palette.positiveText : differenceMinor < 0 ? palette.negativeText : palette.text}
          style={{ ...type.caption, fontWeight: weight.semibold, marginTop: 2 }}
        />
      </View>
      <View style={{ flex: 1, minWidth: 0, justifyContent: "flex-end", alignItems: "flex-end" }}>
        <Body muted style={{ ...type.caption, marginBottom: spacing.xs, textAlign: "right" }}>{tr.settings.realBalance}</Body>
        <Amount minor={targetMinor} colorized={false} style={type.label} />
      </View>
    </View>
  );
}

type Bundle = NonNullable<ReturnType<typeof useLedgerState>["data"]>;
type Adjustment = ReturnType<typeof useAdjustmentsState>["data"][number];

/**
 * A money field that shows a stored figure until the owner types over it.
 * Pristine means mirroring the store, so the field never shows a stale
 * first-render snapshot of a figure that loads later.
 */
function useMirroredAmount(stored: number | null) {
  const [draft, setDraft] = useState<{ raw: string; minor: number | null } | null>(null);
  const minor = draft ? draft.minor : stored;
  return {
    value: draft?.raw ?? (stored == null ? "" : formatMinorInput(stored)),
    minor,
    touched: draft != null,
    changed: stored != null && minor != null && minor !== stored,
    onChange: (raw: string, next: number | null) => setDraft({ raw, minor: next }),
    reset: () => setDraft(null),
  };
}

/** The primary tool: type what the account really holds, stored as one adjustment dated today. */
function useCurrentBalanceForm(computed: number | null) {
  const userId = useUserId();
  const target = useMirroredAmount(computed);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  if (saved && target.touched) setSaved(false);
  // A second press lands before the button is drawn held, and would write the correction twice.
  const guard = useOperationGuard();
  const save = () => guard.run(async () => {
    if (computed == null || target.minor == null || !target.changed) return;
    setSaving(true);
    try {
      // The note carries what the delta cannot: an adjustment row stores only
      // the difference, so "+₺95.000,00" on its own never said what the balance
      // went from or to.
      await setCurrentBalance(userId, target.minor, computed, tr.settings.balanceAdjustmentNote(formatMinorCompact(computed), formatMinorCompact(target.minor)));
      // Remember what was confirmed, not just the delta that made it true. It
      // is the only way a later screen can say "you told me this on that day".
      await setBalanceDeclaration(userId, target.minor, todayISO());
      scheduleSync(userId);
      // Stays put: correcting a balance is usually followed by looking at what
      // it did to the history right below. The field re-derives from the new
      // computed balance once the draft is dropped.
      target.reset();
      setSaved(true);
      showNotice(tr.settings.balanceAdjustmentSaved);
    } catch (e) {
      devError("balance.current", e);
      void appError(userMessage(e, tr.errors.saveFailed));
    } finally {
      setSaving(false);
    }
  });
  return { target, saving, saved, save };
}

/** A month's opening, stated (spec §2.2). Unlike the reconciliation it holds: records entered later before that month leave it where it was. */
function useDeclarationForm(bundle: Bundle | null, adjustments: Adjustment[]) {
  const userId = useUserId();
  const currentMonth = monthKeyOf(todayISO());
  const [monthChoice, setMonthChoice] = useState<MonthKey | null>(null);
  const month = monthChoice ?? currentMonth;
  const opening = bundle?.ledger.find((entry) => entry.month === month)?.openingMinor ?? null;
  const amount = useMirroredAmount(opening);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  if (saved && amount.touched) setSaved(false);
  const save = async () => {
    if (!bundle || !amount.changed || amount.minor == null || opening == null) return;
    setSaving(true);
    try {
      const existing = adjustments.find((row) => row.declaredMinor != null && declaredMonthOf(row.date) === month);
      const before = existing ? { declaredMinor: existing.declaredMinor!, amountMinor: existing.amountMinor } : null;
      const delta = declarationAdjustmentMinor(amount.minor, opening, existing ? bundle.declarationDeltaById.get(existing.id) ?? 0 : 0);
      const id = await declareMonthOpeningBalance(userId, month, amount.minor, delta);
      scheduleSync(userId);
      amount.reset();
      setSaved(true);
      showUndo(tr.settings.declarationSaved, () => (before
        ? declareMonthOpeningBalance(userId, month, before.declaredMinor, before.amountMinor)
        : deleteBalanceAdjustment(userId, id)
      ).then(() => scheduleSync(userId)));
    } catch (e) {
      devError("balance.declaration", e);
      void appError(userMessage(e, tr.errors.saveFailed));
    } finally {
      setSaving(false);
    }
  };
  return {
    month,
    currentMonth,
    amount,
    saving,
    saved,
    save,
    choose: (next: MonthKey) => {
      setSaved(false);
      setMonthChoice(next);
      amount.reset();
    },
  };
}

/** The historical anchor: rarely needed, but necessary when the setup month or balance was wrong. Kept apart from today's reconciliation. */
function useOpeningForm(settings: ReturnType<typeof useSettingsMapState>["data"]) {
  const userId = useUserId();
  const currentStart = settingValue<string>(settings, "start_month", monthKeyOf(todayISO()));
  const currentOpening = settingValue<number>(settings, "opening_balance_minor", 0);
  const [startChoice, setStartChoice] = useState<string | null>(null);
  const opening = useMirroredAmount(currentOpening);
  const [saving, setSaving] = useState(false);
  const startMonth = startChoice ?? currentStart;
  /** Whether the anchor was written; the whole table recomputes from it, so the screen closes after. */
  const save = async (): Promise<boolean> => {
    if (opening.minor == null) return false;
    setSaving(true);
    try {
      await setOpeningBalance(userId, startMonth, opening.minor);
      scheduleSync(userId);
      return true;
    } catch (e) {
      devError("balance.opening", e);
      void appError(userMessage(e, tr.errors.saveFailed));
      return false;
    } finally {
      setSaving(false);
    }
  };
  const reset = () => {
    setStartChoice(null);
    opening.reset();
  };
  return { startMonth, setStartChoice, opening, saving, save, reset, dirty: opening.minor !== currentOpening || startMonth !== currentStart };
}

function CurrentBalanceCard({ form, bundle, settings }: { form: ReturnType<typeof useCurrentBalanceForm>; bundle: Bundle; settings: ReturnType<typeof useSettingsMapState>["data"] }) {
  const balanceColumns = useBalanceColumns();
  const computed = bundle.actualBalanceMinor;
  const { target } = form;
  // What the user last confirmed against a real account, and how far the ledger
  // has moved since. Every other surface links here when this is set.
  const declaration = parseBalanceDeclaration(settingValue<unknown>(settings, "balance_declared", null));
  const drift = balanceDeclarationDrift(declaration, computed);
  // Saying how far off the table is leaves the reason to memory. These are the
  // rows the app can see and a person cannot hold in their head: dated in the
  // past, still unconfirmed, and pointing the way the drift points.
  const transactions = useTxLike();
  const driftRows = drift == null ? [] : driftCandidates(drift, transactions, todayISO());
  return (
    <>
      <Card>
        <PanelHeader icon={Scale} title={tr.settings.realBalance} description={tr.settings.currentBalanceFormHint} />
        {/* On its own line: beside the title it would break the title in three on a narrow phone. */}
        <View style={{ alignItems: "flex-start", marginBottom: spacing.md }}>
          <StatusPill
            label={target.changed ? tr.settings.balanceChangeReady : drift != null ? tr.settings.balanceDriftShort : tr.settings.balanceMatchesShort}
            tone={target.changed || drift != null ? "warning" : "ok"}
          />
        </View>
        {drift != null && declaration ? (
          // The whole point of keeping the declaration: say the two numbers out
          // loud, with the date the user confirmed one of them.
          <Notice
            tone="warning"
            text={`${tr.settings.balanceDriftTitle}. ${tr.settings.balanceDriftBody(formatMinorCompact(declaration.minor), formatMinorCompact(computed), dateLabel(declaration.at))}`}
          />
        ) : null}
        <MoneyField label={tr.settings.realBalance} value={target.value} onChangeMinor={target.onChange} />
        <BalanceBridge computedMinor={computed} targetMinor={target.minor ?? computed} />
        <Body muted style={{ ...type.small, marginBottom: spacing.md }}>
          {`${tr.settings.balanceScopeHint} ${tr.settings.balanceWillMark(balanceColumns.closingLabel)}`}
        </Body>
        <CardActions onSave={() => void form.save()} disabled={!target.changed} loading={form.saving} done={form.saved} />
      </Card>
      {driftRows.length > 0 ? (
        <>
          <SectionHeader description={tr.settings.balanceDriftCandidatesHint}>{tr.settings.balanceDriftCandidates}</SectionHeader>
          <DriftRows rows={driftRows} />
        </>
      ) : null}
    </>
  );
}

const byId = <T extends { id: string }>(list: readonly T[], id: string | null | undefined) => list.find((row) => row.id === id);

/** At most five, each by what it was and what paid it: a day and an amount alone do not say which record to look at. */
function DriftRows({ rows }: { rows: ReturnType<typeof driftCandidates> }) {
  const router = useRouter();
  const transactions = useAllTransactionsState().data;
  const plans = usePlansState().data;
  const categories = useCategoriesState().data;
  const sources = useSourcesState().data;
  return (
    <CardList
      items={rows}
      keyExtractor={(candidate) => candidate.id}
      renderItem={({ id, date, effectMinor }) => {
        const record = byId(transactions, id);
        return (
          <ListRow
            title={installmentDisplayTitle(byId(plans, record?.installmentPlanId)?.title, record?.note, byId(categories, record?.categoryId)?.name ?? tr.common.paymentFallback)}
            subtitle={tr.common.joined(dateLabel(date), byId(sources, record?.paymentSourceId)?.name)}
            value={<Amount minor={effectMinor} />}
            says={formatMinorCompact(effectMinor)}
            chevron
            onPress={() => router.push({ pathname: "/transaction", params: { id } })}
          />
        );
      }}
    />
  );
}

function DeclarationCard({ form, bundle }: { form: ReturnType<typeof useDeclarationForm>; bundle: Bundle }) {
  // The start month's opening IS the anchor; the historical section edits it.
  const firstDeclarable = addMonthsToKey(bundle.startMonth, 1);
  const available = firstDeclarable <= form.currentMonth;
  return (
    <>
      <SectionHeader description={available ? tr.settings.declarationHint : tr.settings.declarationUnavailable}>{tr.settings.declarationTitle}</SectionHeader>
      {available ? (
        <Card>
          <MonthStepper value={form.month} onChange={form.choose} min={firstDeclarable} max={form.currentMonth} />
          <MoneyField label={tr.settings.declarationAmount(monthLabel(form.month))} value={form.amount.value} onChangeMinor={form.amount.onChange} />
          <CardActions variant="secondary" label={tr.settings.declarationSave} onSave={() => void form.save()} disabled={!form.amount.changed} loading={form.saving} done={form.saved} />
        </Card>
      ) : null}
    </>
  );
}

function AdjustmentList({ adjustments, bundle }: { adjustments: Adjustment[]; bundle: Bundle }) {
  const userId = useUserId();
  const rows = [...adjustments].sort((a, b) => b.date.localeCompare(a.date));
  const remove = async (id: string) => {
    try {
      const snapshot = await deleteBalanceAdjustment(userId, id);
      if (!snapshot) return;
      scheduleSync(userId);
      warningNotice();
      showUndo(tr.settings.balanceAdjustmentDeleted, () => restoreBalanceAdjustment(userId, snapshot).then(() => scheduleSync(userId)), "warning");
    } catch {
      void appError(tr.errors.saveFailed);
    }
  };
  return (
    <>
      <SectionHeader description={rows.length > 0 ? tr.settings.balanceAdjustmentsHint : `${tr.settings.noBalanceAdjustments}. ${tr.settings.noBalanceAdjustmentsHint}`}>{tr.settings.balanceAdjustmentsTitle}</SectionHeader>
      <CardList
        items={rows}
        keyExtractor={(adjustment) => adjustment.id}
        renderItem={(adjustment) => {
          const declared = adjustment.declaredMinor;
          return (
            <ListRow
              title={declared != null ? tr.settings.declarationRow(monthLabel(declaredMonthOf(adjustment.date))) : dateLabel(adjustment.date)}
              subtitle={declared != null
                ? tr.common.joined(tr.settings.declarationRowHint(formatMinorCompact(declared)), adjustment.note ?? undefined)
                : adjustment.note ?? tr.settings.balanceAdjustmentFallback}
              // A declaration's stored amount is the difference on the day it
              // was written; what it corrects now is recomputed.
              value={<Amount minor={declared != null ? bundle.declarationDeltaById.get(adjustment.id) ?? adjustment.amountMinor : adjustment.amountMinor} />}
              right={<IconButton icon={Trash} tone="danger" label={`${tr.common.delete} · ${dateLabel(adjustment.date)}`} onPress={() => void remove(adjustment.id)} />}
            />
          );
        }}
      />
    </>
  );
}

function HistoricalOpeningCard({ form, onSaved }: { form: ReturnType<typeof useOpeningForm>; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <SectionHeader description={open ? tr.settings.historyOpeningHint : tr.settings.historyOpeningSummary}>{tr.settings.historyOpeningTitle}</SectionHeader>
      <Card>
        {open ? (
          <FadeIn>
            <Label>{tr.onboarding.startMonth}</Label>
            <MonthStepper value={form.startMonth} onChange={form.setStartChoice} max={monthKeyOf(todayISO())} />
            <MoneyField label={tr.onboarding.openingBalance} value={form.opening.value} onChangeMinor={form.opening.onChange} />
            <CardActions
              variant="secondary"
              onSave={() => void form.save().then((saved) => saved && onSaved())}
              disabled={!form.dirty || form.opening.minor == null}
              loading={form.saving}
              onCancel={() => {
                form.reset();
                setOpen(false);
              }}
              dirty={form.dirty}
            />
          </FadeIn>
        ) : (
          <Button variant="secondary" label={tr.settings.historyOpeningAction} onPress={() => setOpen(true)} />
        )}
      </Card>
    </>
  );
}

export function OpeningBalanceEditor({ back }: { back: Href }) {
  const router = useRouter();
  const settingsState = useSettingsMapState();
  const ledgerState = useLedgerState(yearOf(todayISO()));
  const adjustmentsState = useAdjustmentsState();
  const bundle = ledgerState.data;
  const { status, ready, retry } = combineLiveStates([settingsState, ledgerState, adjustmentsState]);
  const current = useCurrentBalanceForm(bundle?.actualBalanceMinor ?? null);
  const declaration = useDeclarationForm(bundle, adjustmentsState.data);
  const opening = useOpeningForm(settingsState.data);
  const { allowExit } = useDirtyExitGuard(
    (current.target.changed || opening.dirty || declaration.amount.touched) && !current.saving && !opening.saving && !declaration.saving,
  );

  // Wait for the ledger: its pre-load fallback must not read as a zero balance. An unset opening is not a reason to withhold this screen — it is where it gets set.
  if (!ready || bundle == null) return <DataGateScreen title={tr.settings.opening} back={back} status={status} retry={retry} skeleton={<CardListSkeleton />} />;
  return (
    <Screen title={tr.settings.opening} back={back} width="workspace">
      <DataStateNotice status={status} retry={retry} />
      <WorkspaceSplit
        testID="balance-workspace"
        primary={<CurrentBalanceCard form={current} bundle={bundle} settings={settingsState.data} />}
        secondary={(
          <View>
            <DeclarationCard form={declaration} bundle={bundle} />
            <AdjustmentList adjustments={adjustmentsState.data} bundle={bundle} />
            <HistoricalOpeningCard form={opening} onSaved={() => allowExit(() => navigateBack(router, back))} />
          </View>
        )}
      />
    </Screen>
  );
}
