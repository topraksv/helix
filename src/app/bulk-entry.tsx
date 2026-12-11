/** Bulk history entry (approved feature): fill a whole past month like an
 *  Excel row — one total per category, saved as aggregate transactions. */

import { useState } from "react";
import { View } from "react-native";
import { useRouter } from "expo-router";
import { bulkMonthEntry } from "../data/repo";
import { useCategoriesState, usePersonsState, useUserId } from "../data/hooks";
import { combineLiveStates } from "../data/live-state";
import { isCurrentOrFutureMonth } from "../domain/entry-month";
import { addMonthsToKey, monthKeyOf, todayISO } from "../kit/domain/dates";
import { categoryTableEntryType } from "../domain/transactions";
import { monthLabel, tr } from "../i18n/tr";
import CalendarRange from "lucide-react-native/icons/calendar-range";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import ListPlus from "lucide-react-native/icons/list-plus";
import { Badge, Body, Button, Card, DataGateScreen, DataStateNotice, EmptyState, Heading, IconButton, MoneyField, OperationStatusNotice, PanelHeader, Screen, Spread } from "../ui/components";
import { appAlert } from "../kit/ui/dialog";
import { scheduleSync } from "../sync/engine";
import { userMessage } from "../kit/domain/user-error";
import { devError } from "../services/logger";
import { spacing } from "../ui/theme";
import { OperationCancelledError, useTrackedOperation } from "../ui/operation-guard";
import { useDirtyExitGuard } from "../kit/ui/dirty-exit";
import { WorkspaceGrid } from "../ui/workspace-layout";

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
  const { confirmDiscard } = useDirtyExitGuard(draftSnapshot !== "[]" && !busy);
  const { status: dataStatus, ready: dataReady, retry: retryData } = combineLiveStates([categoriesState, personsState]);

  const selfId = persons.find((p) => p.isSelf)?.id;
  const rows = [...categories].sort((a, b) => (a.kind === b.kind ? a.sortOrder - b.sortOrder : a.kind === "expense" ? -1 : 1));

  const entries = rows
    .map((c) => ({ category: c, minor: values[c.id]?.minor ?? null }))
    .filter((e) => e.minor != null && e.minor > 0);
  const invalid = rows.some((c) => {
    const v = values[c.id];
    return v && v.raw.trim() !== "" && v.minor === null;
  });
  const changeMonth = (next: string) => {
    confirmDiscard(() => {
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
    if (entries.length === 0) return void appAlert(tr.bulk.nothingToSave, tr.errors.title);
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
        void appAlert(userMessage(e, tr.errors.saveFailed), tr.errors.title);
      } finally {
        setCommitting(false);
      }
    });
  };

  if (!dataReady) return <DataGateScreen status={dataStatus} retry={retryData} />;

  return (
    <Screen width="workspace">
      <DataStateNotice status={dataStatus} retry={retryData} />
      <Card>
        <PanelHeader
          icon={ListPlus}
          title={tr.bulk.amountsTitle}
          description={tr.bulk.amountsHint}
          right={<Badge text={tr.bulk.filledCount(entries.length)} tone="muted" />}
        />
        <Spread style={{ marginBottom: spacing.md }}>
          <IconButton icon={ChevronLeft} label={tr.bulk.month} onPress={() => changeMonth(addMonthsToKey(month, -1))} />
          <Heading style={{ marginVertical: 0 }}>{monthLabel(month)}</Heading>
          <IconButton
            icon={ChevronRight}
            label={tr.bulk.month}
            onPress={() => changeMonth(addMonthsToKey(month, 1))}
            disabled={isCurrentOrFutureMonth(addMonthsToKey(month, 1))}
          />
        </Spread>
        {rows.length === 0 ? (
          <>
            <EmptyState
              icon={CalendarRange}
              title={tr.bulk.emptyCategoriesTitle}
              hint={tr.bulk.emptyCategoriesHint}
            />
            <Button
              label={tr.tx.addCategoryButton}
              variant="secondary"
              onPress={() => router.push("/columns-editor")}
            />
          </>
        ) : (
          <>
            <WorkspaceGrid
              testID="bulk-entry-workspace"
              // Every amount box stands in the same column as the one above it,
              // including the last one when the count is odd.
              grow={false}
            >
              {rows.map((c) => (
                <View key={c.id}>
                  <MoneyField
                    label={`${c.name} · ${c.kind === "income" ? tr.settings.kindIncome : tr.settings.kindExpense}`}
                    value={values[c.id]?.raw ?? ""}
                    // The rotating examples ("1.250,00", "400+500") overflow a phone's inline box and read as cut text.
                    placeholder={tr.placeholders.zeroAmount}
                    onChangeMinor={(raw, minor) => setValues((v) => ({ ...v, [c.id]: { raw, minor } }))}
                    error={attempted && values[c.id]?.raw.trim() && values[c.id]?.minor === null ? tr.bulk.invalidAmount : null}
                    inline
                  />
                </View>
              ))}
            </WorkspaceGrid>
            <Body muted style={{ marginBottom: spacing.md }}>{tr.bulk.hint}</Body>
            {savedMsg ? <Body style={{ marginBottom: spacing.md }}>✅ {savedMsg}</Body> : null}
            <OperationStatusNotice
              state={operation.state}
              label={tr.operation.saving}
              onCancel={committing ? undefined : operation.cancel}
            />
            <View style={{ gap: spacing.sm, width: "100%" }}>
              <Button label={tr.common.save} onPress={() => void save()} loading={busy} />
            </View>
          </>
        )}
      </Card>
    </Screen>
  );
}
