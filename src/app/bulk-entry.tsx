/** Bulk history entry (approved feature): fill a whole past month like an
 *  Excel row — one total per category, saved as aggregate transactions. */

import { useState } from "react";
import { View } from "react-native";
import { useRouter } from "expo-router";
import { bulkMonthEntry } from "../data/repo";
import { useCategoriesState, usePersonsState, useUserId } from "../data/hooks";
import { combineLiveStates } from "../data/live-state";
import { addMonthsToKey, monthKeyOf, todayISO } from "../domain/calendar";
import { categoryTableEntryType } from "../domain/transactions";
import { monthLabel, tr } from "../i18n/tr";
import CalendarRange from "lucide-react-native/icons/calendar-range";
import ArrowDownLeft from "lucide-react-native/icons/arrow-down-left";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import TrendingUp from "lucide-react-native/icons/trending-up";
import { Body, Button, Card, DataGateScreen, DataStateNotice, EmptyState, MoneyField, MonthStepper, Notice, OperationStatusNotice, PanelHeader, Row, Screen, StatusPill } from "../ui/components";
import { FormActions } from "../kit/ui/form-actions";
import { scheduleSync } from "../sync/engine";
import { userMessage } from "../kit/domain/user-error";
import { devError } from "../services/logger";
import { spacing, type } from "../ui/theme";
import { OperationCancelledError, useTrackedOperation } from "../ui/operation-guard";
import { confirmDiscard, useDirtyExitGuard } from "../kit/ui/dirty-exit";
import { appError } from "../kit/ui/dialog";

export default function BulkEntryModal() {
  const userId = useUserId();
  const categoriesState = useCategoriesState();
  const personsState = usePersonsState();
  const categories = categoriesState.data;
  const persons = personsState.data;
  const router = useRouter();
  const [month, setMonth] = useState(addMonthsToKey(monthKeyOf(todayISO()), -1));
  const [values, setValues] = useState<Record<string, { raw: string; minor: number | null }>>({});
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [committing, setCommitting] = useState(false);
  const operation = useTrackedOperation();
  const busy = operation.state.active;
  const draftSnapshot = JSON.stringify(
    Object.entries(values)
      .map(([id, value]) => [id, value.raw.trim()] as const)
      .filter(([, raw]) => raw !== "")
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  const dirty = draftSnapshot !== "[]" && !busy;
  useDirtyExitGuard(dirty);
  const { status: dataStatus, ready: dataReady, retry: retryData } = combineLiveStates([categoriesState, personsState]);

  const selfId = persons.find((p) => p.isSelf)?.id;
  const rows = [...categories].sort((a, b) => a.sortOrder - b.sortOrder);
  const groups = [
    { title: tr.tx.income, icon: ArrowDownLeft, items: rows.filter((c) => c.kind === "income") },
    { title: tr.tx.expense, icon: ArrowUpRight, items: rows.filter((c) => c.kind === "expense" && !c.isTransfer) },
    { title: tr.tx.transferInvest, icon: TrendingUp, items: rows.filter((c) => c.kind === "expense" && c.isTransfer) },
  ].filter((group) => group.items.length > 0);

  const entries = rows
    .map((c) => ({ category: c, minor: values[c.id]?.minor ?? null }))
    .filter((e) => e.minor != null && e.minor > 0);
  const invalid = rows.some((c) => {
    const v = values[c.id];
    return v && v.raw.trim() !== "" && v.minor === null;
  });
  const changeMonth = (next: string) => {
    confirmDiscard(dirty, () => {
      setValues({});
      setSavedMsg(null);
      setMonth(next);
    });
  };

  // Kaydet stays live: an unreadable amount is marked under its field, an empty month says so.
  const save = async () => {
    if (busy || !selfId) return;
    setAttempted(true);
    if (invalid) return;
    if (entries.length === 0) return void appError(tr.bulk.nothingToSave);
    await operation.run(async ({ signal }) => {
      try {
        if (signal.aborted) throw signal.reason;
        setCommitting(true);
        await bulkMonthEntry(
          userId,
          month,
          selfId,
          entries.map((e) => ({
            categoryId: e.category.id,
            type: categoryTableEntryType(e.category),
            amountMinor: e.minor!,
          })),
        );
        scheduleSync(userId);
        // The month stays and its fields empty: the confirmation line says the
        // write landed, and figures left behind read as still unsaved.
        setValues({});
        setSavedMsg(tr.bulk.saved(monthLabel(month)));
      } catch (e) {
        if (e instanceof OperationCancelledError) return;
        devError("bulk-entry.save", e);
        void appError(userMessage(e, tr.errors.saveFailed));
      } finally {
        setCommitting(false);
      }
    });
  };

  if (!dataReady) return <DataGateScreen title={tr.bulk.title} back="/(tabs)/cash-flow" status={dataStatus} retry={retryData} />;

  return (
    <Screen title={tr.bulk.title} back="/(tabs)/cash-flow">
      <DataStateNotice status={dataStatus} retry={retryData} />
      <MonthStepper value={month} onChange={changeMonth} max={addMonthsToKey(monthKeyOf(todayISO()), -1)} />
      {rows.length === 0 ? (
        <EmptyState
          icon={CalendarRange}
          title={tr.bulk.emptyCategoriesTitle}
          hint={tr.bulk.emptyCategoriesHint}
          action={<Button label={tr.tx.addCategoryButton} onPress={() => router.push("/columns-editor")} />}
        />
      ) : (
        <>
          <Row style={{ marginBottom: spacing.md }}>
            <Body muted style={{ ...type.small, flex: 1 }}>{tr.bulk.amountsHint}</Body>
            <StatusPill label={tr.bulk.filledCount(entries.length)} tone="muted" />
          </Row>
          {groups.map((group) => (
            <Card key={group.title}>
              <PanelHeader icon={group.icon} title={group.title} />
              {group.items.map((c) => (
                <MoneyField
                  key={c.id}
                  inline
                  label={c.name}
                  accessibilityLabel={`${c.name} · ${group.title}`}
                  value={values[c.id]?.raw ?? ""}
                  // The rotating examples ("1.250,00", "400+500") overflow a phone's narrow box and read as cut text.
                  placeholder={tr.placeholders.zeroAmount}
                  onChangeMinor={(raw, minor) => setValues((v) => ({ ...v, [c.id]: { raw, minor } }))}
                  error={attempted && values[c.id]?.raw.trim() && values[c.id]?.minor === null ? tr.bulk.invalidAmount : null}
                />
              ))}
            </Card>
          ))}
          <View style={{ alignItems: "flex-start", marginLeft: -spacing.lg, marginBottom: spacing.sm }}>
            <Button size="sm" variant="ghost" label={tr.bulk.editItems} onPress={() => router.push("/columns-editor")} />
          </View>
          <Body muted style={{ ...type.small, marginBottom: spacing.md }}>{tr.bulk.hint}</Body>
          {savedMsg ? <Notice tone="success" text={savedMsg} /> : null}
          <OperationStatusNotice
            state={operation.state}
            label={tr.operation.saving}
            onCancel={committing ? undefined : operation.cancel}
          />
          <FormActions onSave={() => void save()} loading={busy} back="/(tabs)/cash-flow" />
        </>
      )}
    </Screen>
  );
}
