/**
 * The records the cloud refused (spec §10.3): what each is, why, what the last
 * retry learned, and a way to stop hearing about a row that can never be sent.
 */

import { useState } from "react";
import { View } from "react-native";
import CloudCheck from "lucide-react-native/icons/cloud-check";
import FileDown from "lucide-react-native/icons/file-down";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import { isSupabaseConfigured } from "../kit/sync/supabase";
import * as Sharing from "expo-sharing";
import { useSyncDeadLettersState, useUserId } from "../data/hooks";
import { dismissSyncDeadLetter, retrySyncDeadLetter } from "../data/repo";
import { buildExportText, saveFile } from "../services/export-import";
import { devError } from "../services/logger";
import { syncNow } from "../sync/engine";
import { isMonthKey, todayISO } from "../domain/calendar";
import { dateTimeLabel, monthLabel, tr } from "../i18n/tr";
import {
  Body,
  Button,
  Card,
  DataStateNotice,
  EmptyState,
  Screen,
} from "../ui/components";
import { spacing, type, useTheme } from "../ui/theme";
import { appError } from "../kit/ui/dialog";
import { HoldButton } from "../kit/ui/hold-button";
import { showNotice } from "../kit/ui/undo";
import { successNotice } from "../kit/ui/haptics";

/** What the last retry learned about one row, keyed by dead-letter id. */
type Outcome = "requeued" | "missing" | "unsupported" | "unrepairable";

/**
 * The one field of a quarantined payload a person would recognise.
 *
 * Whatever the table, a record is a name, a month or a day — and one of those
 * turns "hücre notu kaydı" into "hücre notu kaydı · Ağustos 2026", which is a
 * row somebody can go and look at.
 */
function subjectOf(payload: string): string | null {
  let row: Record<string, unknown>;
  try {
    row = JSON.parse(payload) as Record<string, unknown>;
  } catch {
    return null;
  }
  for (const key of ["name", "title", "month", "effective_date", "date", "key"]) {
    const value = row[key];
    if (typeof value !== "string" || value.trim() === "") continue;
    return isMonthKey(value) ? monthLabel(value) : value;
  }
  return null;
}

export default function SyncIssuesScreen() {
  const { palette } = useTheme();
  const userId = useUserId();
  const deadLettersState = useSyncDeadLettersState();
  const deadLetters = deadLettersState.data;
  const [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<Record<number, Outcome>>({});

  const retryAll = async () => {
    if (busy || deadLetters.length === 0) return;
    setBusy(true);
    try {
      const results: Record<number, Outcome> = {};
      let requeued = 0;
      for (const deadLetter of deadLetters) {
        const result = await retrySyncDeadLetter(userId, deadLetter.id);
        results[deadLetter.id] = result;
        if (result === "requeued") requeued += 1;
      }
      setOutcomes((current) => ({ ...current, ...results }));
      if (requeued > 0) {
        void syncNow(userId);
        successNotice();
        showNotice(tr.settings.syncQuarantineRetryDone(requeued));
      } else {
        // No error dialog: nothing went wrong, these rows cannot be sent as they stand, and each one now says why.
        showNotice(tr.settings.syncQuarantineRetryNone);
      }
    } catch (error) {
      devError("sync-issues.retry", error);
      void appError(tr.errors.requestFailed);
    } finally {
      setBusy(false);
    }
  };

  const dismiss = async (id: number) => {
    if (busy) return;
    setBusy(true);
    try {
      if (await dismissSyncDeadLetter(id)) showNotice(tr.settings.syncQuarantineDismissed);
    } catch (error) {
      devError("sync-issues.dismiss", error);
      void appError(tr.errors.requestFailed);
    } finally {
      setBusy(false);
    }
  };

  const backup = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const path = await saveFile(
        `helix-yedek-${todayISO()}.json`,
        await buildExportText(userId),
        "application/json",
      );
      if (path && (await Sharing.isAvailableAsync())) {
        await Sharing.shareAsync(path, { mimeType: "application/json" });
      }
    } catch (error) {
      devError("sync-issues.backup", error);
      void appError(tr.errors.requestFailed);
    } finally {
      setBusy(false);
    }
  };

  if (deadLettersState.updatedAt == null) {
    return (
      <Screen title={tr.settings.syncQuarantineTitle} back="/settings">
        <DataStateNotice status={deadLettersState.status} retry={deadLettersState.retry} />
      </Screen>
    );
  }

  if (deadLetters.length === 0) {
    return (
      <Screen title={tr.settings.syncQuarantineTitle} back="/settings">
        <EmptyState
          icon={CloudCheck}
          title={tr.settings.syncQuarantineEmpty}
          // An empty quarantine means "nothing is stuck", not "everything
          // reached the cloud". On a device with no cloud configured the
          // second sentence was simply false, and it contradicted Settings
          // one screen away.
          hint={isSupabaseConfigured ? tr.settings.syncQuarantineEmptyHint : tr.settings.syncQuarantineEmptyLocal}
        />
      </Screen>
    );
  }

  return (
    <Screen title={tr.settings.syncQuarantineTitle} back="/settings">
      <DataStateNotice status={deadLettersState.status} retry={deadLettersState.retry} />
      <Body muted>{tr.settings.syncQuarantineIntro}</Body>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginVertical: spacing.lg }}>
        <Button icon={RefreshCw} label={tr.settings.syncQuarantineRetry} loading={busy} disabled={busy} onPress={() => void retryAll()} />
        <Button icon={FileDown} variant="secondary" label={tr.settings.syncQuarantineBackup} disabled={busy} onPress={() => void backup()} />
      </View>

      {deadLetters.map((deadLetter) => {
        // Which record this is, in the owner's own words. A quarantined row is
        // already an abstraction; naming only its table makes it a second one.
        const subject = subjectOf(deadLetter.payload);
        // `tableName` is a raw DB string, not the finite `SyncedTableName`
        // union — a dead letter can carry a table name from a newer build than
        // this client's i18n map, so the lookup can still miss at runtime.
        const typeLabel = (tr.settings.syncQuarantineTypes as Record<string, string>)[deadLetter.tableName]
          ?? tr.settings.syncQuarantineTypeFallback;
        const reason = tr.settings.syncQuarantineReason[deadLetter.reason as keyof typeof tr.settings.syncQuarantineReason]
          ?? tr.settings.syncQuarantineReason.invalid_row;
        const title = tr.settings.syncQuarantineType(typeLabel);
        const outcome = outcomes[deadLetter.id];
        // Only a row that can never be sent offers to be forgotten. Offering it
        // on a row a retry would fix would be inviting someone to hide a
        // problem that was about to solve itself.
        const dismissible = outcome === "missing" || outcome === "unsupported";
        return (
          <Card key={deadLetter.id}>
            <View style={{ gap: spacing.xs }}>
              <Body>{subject ? `${title} · ${subject}` : title}</Body>
              <Body muted style={type.small}>{`${reason} · ${dateTimeLabel(deadLetter.quarantinedAt)}`}</Body>
              <Body style={{ ...type.small, color: outcome === "requeued" ? palette.successText : palette.textSecondary }}>
                {outcome ? tr.settings.syncQuarantineOutcome[outcome] : tr.settings.syncQuarantineUntried}
              </Body>
            </View>
            {dismissible ? (
              <View style={{ gap: spacing.sm, marginTop: spacing.md }}>
                <Body muted style={type.small}>{tr.settings.syncQuarantineDismissConfirm}</Body>
                <HoldButton
                  label={tr.settings.syncQuarantineDismiss}
                  name={`${tr.settings.syncQuarantineDismiss} · ${title}`}
                  hint={tr.settings.syncQuarantineDismissHint}
                  asks={{ body: tr.settings.syncQuarantineDismissConfirm, confirmLabel: tr.settings.syncQuarantineDismiss }}
                  disabled={busy}
                  onDone={() => void dismiss(deadLetter.id)}
                />
              </View>
            ) : null}
          </Card>
        );
      })}
    </Screen>
  );
}
