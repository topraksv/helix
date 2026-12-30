/**
 * The attention inbox.
 *
 * Every row is a view of a record that already exists, so there is no second
 * store to drift from the ledger and no history to prune: an item leaves the
 * moment the thing it is about is dealt with, wherever that happened. What IS
 * stored is only what the owner did to a row — read, dismissed, snoozed — and
 * `domain/attention.ts` keeps that bounded.
 *
 * An expected payment is settled on its own row — paid, paid at a corrected
 * amount, or skipped — because a separate confirmation screen put the same
 * overdue bill in two places with two sets of buttons, and "Kaldır" here hid
 * the row without recording the payment.
 */

import { Children, type ComponentProps, type ReactNode, useMemo, useState } from "react";
import { Text, useWindowDimensions, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import BellOff from "lucide-react-native/icons/bell-off";
import CreditCard from "lucide-react-native/icons/credit-card";
import Scale from "lucide-react-native/icons/scale";
import {
  settingValue,
  useAllTransactionsState,
  useLedgerState,
  usePendingExpectedState,
  usePersonsState,
  usePlansState,
  useRecurringIncomesState,
  useSettingsMapState,
  useSubscriptionsState,
  useUserId,
} from "../data/hooks";
import { combineLiveStates } from "../data/live-state";
import { setAttentionState, skipExpected, unskipExpected } from "../data/repo";
import { confirmExpectedPayment } from "../ui/save-result";
import { addDaysISO, todayISO, yearOf } from "../domain/calendar";
import { formatMinorCompact } from "../domain/money";
import { balanceDeclarationDrift, parseBalanceDeclaration } from "../domain/balance-declaration";
import {
  EMPTY_ATTENTION_STATE,
  buildAttentionInbox,
  groupAttention,
  isAttentionState,
  snoozeUntil,
  unreadCount,
  type AttentionCandidate,
  type AttentionItem,
  type AttentionState,
} from "../domain/attention";
import { needsVariableAmountEntry, isVariableSubscriptionOccurrence } from "../domain/subscriptions";
import { dayLabel, tr } from "../i18n/tr";
import { scheduleSync } from "../sync/engine";
import { devError } from "../services/logger";
import { Body, Button, Card, CardActions, DataStateNotice, EmptyState, MoneyField, Row, Screen, SectionHeader, StatusPill } from "../ui/components";
import { shouldUseWideGutter } from "../kit/ui/responsive";
import { confirmDiscard, useDirtyExitGuard } from "../kit/ui/dirty-exit";
import { useOperationGuard } from "../ui/operation-guard";
import { controlSize, iconSize, iconStroke, offset, radius, spacing, type, useTheme, weight } from "../ui/theme";
import { paymentKind } from "../ui/category-icon";
import { WorkspaceGrid } from "../ui/workspace-layout";
import { appError } from "../kit/ui/dialog";
import { showNotice, showUndo } from "../kit/ui/undo";
import { successNotice, warningNotice } from "../kit/ui/haptics";

/** How far ahead an unpaid obligation is worth mentioning at all. */
const HORIZON_DAYS = 14;

export default function AttentionScreen() {
  const userId = useUserId();
  const router = useRouter();
  const { palette } = useTheme();
  const today = todayISO();

  const expectedState = usePendingExpectedState();
  const subscriptionsState = useSubscriptionsState();
  const incomesState = useRecurringIncomesState();
  const plansState = usePlansState();
  const transactionsState = useAllTransactionsState();
  const settingsState = useSettingsMapState();
  const ledgerState = useLedgerState(yearOf(today));
  const personsState = usePersonsState();
  const { status, ready, retry } = combineLiveStates([
    expectedState, subscriptionsState, incomesState, plansState, transactionsState, settingsState, ledgerState, personsState,
  ]);

  const stored = settingValue<unknown>(settingsState.data, "attention_state", null);
  const state: AttentionState = isAttentionState(stored) ? stored : EMPTY_ATTENTION_STATE;

  const candidates = useMemo<AttentionCandidate[]>(() => {
    const horizon = addDaysISO(today, HORIZON_DAYS);
    const nameOf = (refId: string): string | null =>
      subscriptionsState.data.find((rule) => rule.id === refId)?.name
      ?? incomesState.data.find((rule) => rule.id === refId)?.name
      ?? null;

    const rows: AttentionCandidate[] = [];
    for (const item of expectedState.data) {
      if (item.status !== "pending" && item.status !== "late") continue;
      if (item.dueDate > horizon) continue;
      const late = item.dueDate < today;
      rows.push({
        id: `expected:${item.id}`,
        kind: late ? "late" : item.dueDate === today ? "dueToday" : "upcoming",
        date: item.dueDate,
        amountMinor: item.amountIsEstimated && item.amountMinor === 0 ? null : item.amountMinor,
        currency: item.currency,
        target: { kind: "expected", id: item.id },
        name: nameOf(item.refId),
        // An overdue bill is not something to put off; a future one is.
        snoozable: !late,
      });
    }
    for (const rule of subscriptionsState.data) {
      if (!rule.isActive || !rule.trialEndDate) continue;
      if (rule.trialEndDate < today || rule.trialEndDate > horizon) continue;
      rows.push({
        id: `trial:${rule.id}`,
        kind: "trialEnding",
        date: rule.trialEndDate,
        amountMinor: rule.amountMinor,
        currency: rule.currency,
        target: { kind: "subscription", id: rule.id },
        name: rule.name,
        snoozable: false,
      });
    }
    // A plan's last instalment is the one worth knowing about: the obligation
    // ends, and nothing else in the app says so.
    const planById = new Map(plansState.data.map((plan) => [plan.id, plan]));
    for (const transaction of transactionsState.data) {
      if (!transaction.installmentPlanId || transaction.status !== "pending") continue;
      const plan = planById.get(transaction.installmentPlanId);
      if (!plan || transaction.installmentNo !== plan.installmentCount) continue;
      if (transaction.effectiveDate < today || transaction.effectiveDate > horizon) continue;
      rows.push({
        id: `final:${plan.id}`,
        kind: "finalInstallment",
        date: transaction.effectiveDate,
        amountMinor: transaction.amountTryMinor,
        currency: "TRY",
        target: { kind: "installmentPlan", id: plan.id },
        name: plan.title,
        snoozable: false,
      });
    }
    const declaration = parseBalanceDeclaration(settingValue<unknown>(settingsState.data, "balance_declared", null));
    const drift = balanceDeclarationDrift(declaration, ledgerState.data?.actualBalanceMinor ?? null);
    if (drift != null && drift !== 0) {
      rows.push({
        id: "balance:drift",
        kind: "driftedBalance",
        date: today,
        amountMinor: drift,
        currency: "TRY",
        target: { kind: "balance" },
        name: null,
        snoozable: true,
      });
    }
    return rows;
  }, [expectedState.data, subscriptionsState.data, incomesState.data, plansState.data, transactionsState.data, settingsState.data, ledgerState.data, today]);

  const items = useMemo(() => buildAttentionInbox(candidates, state, today), [candidates, state, today]);
  const groups = useMemo(() => groupAttention(items), [items]);
  const liveIds = useMemo(() => new Set(candidates.map((candidate) => candidate.id)), [candidates]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const operationGuard = useOperationGuard();
  const selfPersonId = personsState.data.find((person) => person.isSelf)?.id;
  const expectedById = useMemo(() => new Map(expectedState.data.map((item) => [item.id, item])), [expectedState.data]);
  const subscriptionById = useMemo(() => new Map(subscriptionsState.data.map((rule) => [rule.id, rule])), [subscriptionsState.data]);
  const incomeById = useMemo(() => new Map(incomesState.data.map((rule) => [rule.id, rule])), [incomesState.data]);
  type Expected = (typeof expectedState.data)[number];
  const nameOf = (e: Expected) => subscriptionById.get(e.refId)?.name ?? incomeById.get(e.refId)?.name ?? tr.common.paymentFallback;
  const [editing, setEditing] = useState<string | null>(null);
  const [amountRaw, setAmountRaw] = useState("");
  const [amountMinor, setAmountMinor] = useState<number | null>(null);
  const [attempted, setAttempted] = useState(false);
  const openEditor = (id: string | null) => {
    setEditing(id);
    setAmountRaw("");
    setAmountMinor(null);
    setAttempted(false);
  };
  const amountDirty = editing != null && amountRaw.trim() !== "";
  useDirtyExitGuard(amountDirty);

  const confirm = (e: Expected, actual?: number) => operationGuard.run(async () => {
    if (!selfPersonId) return;
    setBusyId(`expected:${e.id}`);
    const rule = subscriptionById.get(e.refId) ?? incomeById.get(e.refId);
    if (await confirmExpectedPayment({ userId, expected: e, name: nameOf(e), selfPersonId, rule, actualAmountMinor: actual })) openEditor(null);
    setBusyId(null);
  });

  /** A skip is a real write: guarded, reported, and undoable, since it is otherwise silent. */
  const skip = (e: Expected) => operationGuard.run(async () => {
    setBusyId(`expected:${e.id}`);
    try {
      await skipExpected(userId, e.id);
      scheduleSync(userId);
      warningNotice();
      showUndo(tr.catchup.skipped(nameOf(e)), () => unskipExpected(userId, e.id).then(() => scheduleSync(userId)), "warning");
    } catch (err) {
      devError("attention.skip", err);
      void appError(tr.errors.saveFailed);
    } finally {
      setBusyId(null);
    }
  });

  const persist = async (next: AttentionState, notice?: string, undoTo?: AttentionState) => {
    try {
      await setAttentionState(userId, next, liveIds);
      scheduleSync(userId);
      if (notice) {
        successNotice();
        if (undoTo) showUndo(notice, () => setAttentionState(userId, undoTo, liveIds).then(() => scheduleSync(userId)));
        else showNotice(notice);
      }
    } catch (error) {
      devError("attention.state", error);
    }
  };

  const markRead = (item: AttentionItem) => {
    if (!item.unread) return;
    void persist({ ...state, read: [...state.read.filter((id) => id !== item.id), item.id] });
  };

  const openItem = (item: AttentionItem) => {
    markRead(item);
    const href: Href = item.target.kind === "subscription"
      ? { pathname: "/subscription-form", params: { id: item.target.id } }
      : item.target.kind === "installmentPlan"
        ? { pathname: "/installment-new", params: { id: item.target.id } }
        : item.target.kind === "balance"
          ? ("/opening-balance" as Href)
          : ("/upcoming" as Href);
    router.push(href);
  };

  const dismiss = async (item: AttentionItem) => {
    setBusyId(item.id);
    try {
      await persist(
        { ...state, dismissed: [...state.dismissed.filter((id) => id !== item.id), item.id] },
        tr.attention.dismissed,
        state,
      );
    } finally {
      setBusyId(null);
    }
  };

  const snooze = async (item: AttentionItem) => {
    setBusyId(item.id);
    try {
      await persist(
        { ...state, snoozedUntil: { ...state.snoozedUntil, [item.id]: snoozeUntil(today) } },
        tr.attention.snoozed,
        state,
      );
    } finally {
      setBusyId(null);
    }
  };

  /** An expected payment's own answers, or null for a row that only opens somewhere. */
  const expectedActionsFor = (item: AttentionItem) => {
    const e = item.target.kind === "expected" ? expectedById.get(item.target.id) : undefined;
    if (!e) return null;
    return (
      <ExpectedActions
        expected={e}
        name={item.name ?? tr.common.paymentFallback}
        variable={isVariableSubscriptionOccurrence(e, subscriptionById)}
        needsAmount={needsVariableAmountEntry(e, subscriptionById)}
        busy={busyId === item.id}
        editing={editing === e.id}
        amountRaw={amountRaw}
        amountError={attempted && !(amountMinor != null && amountMinor > 0) ? tr.required.amount : null}
        onAmount={(raw, minor) => {
          setAmountRaw(raw);
          setAmountMinor(minor);
        }}
        onPaid={(paid) => {
          markRead(item);
          void confirm(paid);
        }}
        onEdit={(edited) => confirmDiscard(amountDirty, () => openEditor(edited.id))}
        onConfirmAmount={(confirmed) => {
          if (amountMinor != null && amountMinor > 0) void confirm(confirmed, amountMinor);
          else setAttempted(true);
        }}
        onCancelEdit={() => openEditor(null)}
        onSkip={(skipped) => void skip(skipped)}
        snooze={item.snoozable ? () => void snooze(item) : null}
      />
    );
  };

  if (!ready) {
    return (
      <Screen title={tr.attention.title} back="/(tabs)" width="workspace">
        <DataStateNotice status={status} retry={retry} />
      </Screen>
    );
  }

  const unread = unreadCount(items);

  return (
    <Screen title={tr.attention.title} back="/(tabs)" width="workspace" actions={unread > 0 ? <StatusPill tone="muted" label={tr.attention.unreadCount(unread)} /> : undefined}>
      <DataStateNotice status={status} retry={retry} />
      <Body muted style={{ marginBottom: spacing.sm }}>{tr.attention.subtitle}</Body>

      {items.length === 0 ? (
        <EmptyState icon={BellOff} title={tr.attention.empty} hint={tr.attention.emptyHint} />
      ) : (
        <WorkspaceGrid testID="attention-groups" layout="stack">
          {groups.map((group) => (
            <View key={group.group}>
              <SectionHeader>{tr.attention.groups[group.group]}</SectionHeader>
              {group.items.map((item) => {
                const { icon: Icon, words } = describe(item, item.target.kind === "expected" ? expectedById.get(item.target.id) : undefined, subscriptionById);
                return (
                  <Card key={item.id} testID={`attention-item-${item.id}`}>
                    <Row style={{ alignItems: "flex-start" }}>
                      <View accessible={false} style={{ width: controlSize.compact, height: controlSize.compact, borderRadius: radius.md, alignItems: "center", justifyContent: "center", backgroundColor: palette.surfaceAlt }}>
                        <Icon accessible={false} size={iconSize.control} color={palette.textSecondary} strokeWidth={iconStroke.regular} />
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Body style={{ fontWeight: weight.semibold }}>{item.name ?? words[0]}</Body>
                        <Row gap={spacing.sm} style={{ flexWrap: "wrap", rowGap: 0, marginTop: offset.tight }}>
                          <Text style={[type.small, { color: palette.textSecondary }]}>
                            {tr.common.joined(...(item.name ? words : []), dayLabel(item.date))}
                          </Text>
                          {/* A word, not a dot: a coloured mark alone says nothing to a reader who cannot see it. */}
                          {item.unread ? <StatusPill tone="muted" label={tr.attention.unread} /> : null}
                        </Row>
                      </View>
                      {item.amountMinor != null ? (
                        <Text style={[type.heading, { color: palette.textStrong, fontVariant: ["tabular-nums"] }]}>{formatMinorCompact(item.amountMinor, item.currency)}</Text>
                      ) : null}
                    </Row>
                    {expectedActionsFor(item) ?? (
                      <ActionRow lead={{ label: tr.attention.open, onPress: () => openItem(item) }}>
                        {item.snoozable ? <Button size="sm" variant="ghost" label={tr.attention.snooze} disabled={busyId === item.id} onPress={() => void snooze(item)} /> : null}
                        <Button size="sm" variant="ghost" label={tr.attention.done} disabled={busyId === item.id} onPress={() => void dismiss(item)} />
                      </ActionRow>
                    )}
                  </Card>
                );
              })}
            </View>
          ))}
        </WorkspaceGrid>
      )}
    </Screen>
  );
}

type ExpectedRow = ReturnType<typeof usePendingExpectedState>["data"][number];

/** What a row is about, by the mark it wears on every list, and what it waits for. `e` is the expected payment it stands for. */
function describe(item: AttentionItem, e: ExpectedRow | undefined, subscriptionById: Parameters<typeof paymentKind>[1]) {
  const waits = tr.attention.kinds[item.kind];
  if (e) {
    const { icon, label } = paymentKind({ ...e, sourceType: e.kind === "recurring_income" ? e.kind : "subscription" }, subscriptionById);
    // Money coming in is owed to nobody, whichever day it falls on.
    return { icon, words: e.direction === "in" ? [label] : [label, waits] };
  }
  const { target } = item;
  if (target.kind === "subscription") return { ...paymentKind({ sourceType: "subscription", refId: target.id, direction: "out" }, subscriptionById), words: [waits] };
  return { icon: target.kind === "balance" ? Scale : CreditCard, words: [waits] };
}

/** The filled answer leads; the quiet ones follow it, and on a phone share the line under it. */
function ActionRow({ lead, children }: { lead: ComponentProps<typeof Button>; children: ReactNode }) {
  const wide = shouldUseWideGutter(useWindowDimensions().width);
  return (
    <View style={{ marginTop: spacing.md, gap: spacing.xs, flexDirection: wide ? "row" : "column" }}>
      <Button {...lead} size={wide ? "sm" : "md"} />
      <Row gap={spacing.xs} style={{ flexWrap: "wrap" }}>{Children.map(children, (child) => child && <View style={{ flexGrow: wide ? 0 : 1 }}>{child}</View>)}</Row>
    </View>
  );
}

/** Paid, paid at another amount, or skipped: the three answers an expected payment can get, on its own row. */
function ExpectedActions({
  expected: e, name, variable, needsAmount, busy, editing, amountRaw, amountError,
  onAmount, onPaid, onEdit, onConfirmAmount, onCancelEdit, onSkip, snooze,
}: {
  expected: ExpectedRow;
  name: string;
  variable: boolean;
  needsAmount: boolean;
  busy: boolean;
  editing: boolean;
  amountRaw: string;
  amountError: string | null;
  onAmount: (raw: string, minor: number | null) => void;
  onPaid: (e: ExpectedRow) => void;
  onEdit: (e: ExpectedRow) => void;
  onConfirmAmount: (e: ExpectedRow) => void;
  onCancelEdit: () => void;
  onSkip: (e: ExpectedRow) => void;
  snooze: (() => void) | null;
}) {
  if (editing) {
    return (
      <View style={{ marginTop: spacing.md }}>
        <MoneyField
          label={`${variable ? tr.subs.amountEntryTitle : tr.catchup.fixAmount} (${e.currency})`}
          value={amountRaw}
          onChangeMinor={onAmount}
          placeholder={formatMinorCompact(e.amountMinor, e.currency)}
          error={amountError}
        />
        <CardActions label={tr.common.confirm} onSave={() => onConfirmAmount(e)} loading={busy} onCancel={onCancelEdit} dirty={amountRaw.trim() !== ""} />
      </View>
    );
  }
  const quiet = (label: string, onPress: () => void) => <Button size="sm" variant="ghost" label={label} accessibilityLabel={tr.common.withDetail(label, name)} disabled={busy} onPress={onPress} />;
  const settle = needsAmount ? tr.subs.enterAmount : e.direction === "in" ? tr.dashboard.received : tr.dashboard.markPaid;
  return (
    <ActionRow lead={{ label: settle, accessibilityLabel: tr.common.withDetail(settle, name), loading: busy, onPress: () => (needsAmount ? onEdit(e) : onPaid(e)) }}>
      {needsAmount ? null : quiet(tr.catchup.fixAmount, () => onEdit(e))}
      {snooze ? quiet(tr.attention.snooze, snooze) : null}
      {quiet(tr.common.skip, () => onSkip(e))}
    </ActionRow>
  );
}
