/** Settings hub: the workspace, its backups, how the app looks, what this device does, the account and help. */

import { useEffect, useRef, useState } from "react";
import { Platform, Text, View } from "react-native";
import { useContentWidth } from "../../../ui/viewport";
import { shouldPairFilterCards } from "../../../ui/responsive";
import { useRouter } from "expo-router";
import * as DocumentPicker from "expo-document-picker";
import * as Sharing from "expo-sharing";
import * as LocalAuthentication from "expo-local-authentication";
import AlarmClock from "lucide-react-native/icons/alarm-clock";
import MessageSquare from "lucide-react-native/icons/message-square";
import Banknote from "lucide-react-native/icons/banknote";
import Bell from "lucide-react-native/icons/bell";
import BookOpen from "lucide-react-native/icons/book-open";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import Calculator from "lucide-react-native/icons/calculator";
import CalendarClock from "lucide-react-native/icons/calendar-clock";
import Columns3 from "lucide-react-native/icons/columns-3";
import Eye from "lucide-react-native/icons/eye";
import FileDown from "lucide-react-native/icons/file-down";
import FileSpreadsheet from "lucide-react-native/icons/file-spreadsheet";
import FileText from "lucide-react-native/icons/file-text";
import FileUp from "lucide-react-native/icons/file-up";
import Flag from "lucide-react-native/icons/flag";
import KeyRound from "lucide-react-native/icons/key-round";
import LogOut from "lucide-react-native/icons/log-out";
import Minus from "lucide-react-native/icons/minus";
import Plus from "lucide-react-native/icons/plus";
import ScanFace from "lucide-react-native/icons/scan-face";
import Target from "lucide-react-native/icons/target";
import Trash from "lucide-react-native/icons/trash";
import Users from "lucide-react-native/icons/users";
import Wallet from "lucide-react-native/icons/wallet";
import Wrench from "lucide-react-native/icons/wrench";
import type { LucideIcon } from "lucide-react-native";
import { SIGN_OUT_PENDING_CHANGES, useSession } from "../../../kit/auth/session";
import { useSettingsMapState, settingValue, useUserId } from "../../../data/hooks";
import { combineLiveStates } from "../../../data/live-state";
import { pendingSyncChangeCount, setPendingTableVisibility, setReminderDays } from "../../../data/repo";
import { buildExportText, buildWorkbookBytes, importBundle, saveFile } from "../../../services/export-import";
import { MAX_BACKUP_BYTES, parseExportBundleText } from "../../../services/backup-validation";
import { WORKBOOK_MIME } from "../../../services/workbook-export";
import { replanReminders } from "../../../kit/services/reminders";
import { readRemindersOn } from "../../../kit/services/reminder-switch";
import { disableNotifications, enableNotifications, updateNotificationDetails } from "../../../services/notifications";
import { scheduleSync, syncNow, unsentAttachments } from "../../../sync/engine";
import { isSupabaseConfigured } from "../../../kit/sync/supabase";
import { userMessage } from "../../../kit/domain/user-error";
import { devError } from "../../../services/logger";
import { TourModal } from "../../../kit/ui/tour";
import { lockName } from "../../../kit/services/app-lock";
import { LOCK_KEY } from "../../../parts/identity";
import { kv } from "../../../kit/services/kv";
import { useDevicePreferences } from "../../../services/device-preferences";
import { dateLabel, tr } from "../../../i18n/tr";
import { Body, Card, DataStateNotice, Divider, IconButton, ListRow, OperationStatusNotice, Row, Screen, SectionHeader, ToggleRow } from "../../../ui/components";
import { OperationCancelledError, useOperationGuard, useTrackedOperation, type TrackedOperationContext } from "../../../ui/operation-guard";
import { density, radius, spacing, type, useTheme, weight } from "../../../ui/theme";
import { Appearance, SyncCard } from "../../../kit/ui/settings-blocks";
import { selectionTap } from "../../../kit/ui/haptics";
import { todayISO } from "../../../domain/calendar";
import { formatMinorCompact } from "../../../domain/money";
import { readPickedText } from "../../../kit/services/picked-file";
import { DelayedLoadingIndicator } from "../../../ui/loading-indicator";
import { OperationFlow } from "../../../ui/operation-flow";
import { restoreWithoutNegativeBalanceHint } from "../../../ui/negative-balance-hint";
import { clearLifecycleIntent, setLifecycleIntent, useAccountDeletion } from "../../../ui/lifecycle-intent";
import { appConfirm, appError } from "../../../kit/ui/dialog";
import { showNotice } from "../../../kit/ui/undo";

/**
 * The device's own name for its biometric lock, asked of the hardware. The
 * neutral name covers the frame before the query returns, so the row never
 * renders empty and never claims a sensor before the device has answered.
 */
function useBiometricLabel(): string {
  const [label, setLabel] = useState<string>(tr.lock.name);
  useEffect(() => {
    if (Platform.OS === "web") return;
    let alive = true;
    void LocalAuthentication.supportedAuthenticationTypesAsync()
      .then((types) => {
        if (!alive) return;
        setLabel(
          lockName({
            ios: Platform.OS === "ios",
            facial: types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION),
            fingerprint: types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT),
          }),
        );
      })
      .catch(() => {
        // An unreadable sensor list is not worth surfacing; the neutral name is
        // already correct.
      });
    return () => {
      alive = false;
    };
  }, []);
  return label;
}

/** The most days `setReminderDays` accepts. */
const MAX_REMINDER_DAYS = 30;
/** Room for two figures, so the buttons stay put as nine becomes ten. */
const REMINDER_FIGURE = 24;

type SettingsDestination = {
  icon: LucideIcon;
  title: string;
  subtitle: string;
  onPress: () => void;
};

function SettingsDestinationGrid({
  items,
  twoColumns,
  testID,
}: {
  items: SettingsDestination[];
  twoColumns: boolean;
  testID: string;
}) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
      {items.map(({ icon, title, subtitle, onPress }) => (
        <View
          key={title}
          testID={testID}
          style={{
            // Exactly half, no gutter: tiles tile the card.
            flexBasis: twoColumns ? "50%" : "100%",
            minWidth: 0,
            // The padding a row bleeds into. It lives on the tile rather than
            // on the card so the lit area is one tile wide.
            paddingHorizontal: density.list.cardPadding,
          }}
        >
          <ListRow
            icon={icon}
            title={title}
            subtitle={subtitle}
            chevron
            onPress={onPress}
          />
        </View>
      ))}
    </View>
  );
}

function AccountActionRow({
  testID,
  icon,
  title,
  subtitle,
  busy,
  onPress,
}: {
  testID: string;
  icon: LucideIcon;
  title: string;
  subtitle: string;
  busy: boolean;
  onPress: () => void;
}) {
  return (
    <View testID={testID}>
      <ListRow
        icon={icon}
        title={title}
        subtitle={subtitle}
        chevron={!busy}
        right={busy ? <DelayedLoadingIndicator size={7} label={title} /> : undefined}
        onPress={busy ? undefined : onPress}
      />
    </View>
  );
}

export default function SettingsScreen() {
  const userId = useUserId();
  const { signOut } = useSession();
  const settingsState = useSettingsMapState();
  const settingsData = combineLiveStates([settingsState]);
  const settings = settingsState.data;
  const router = useRouter();
  const contentWidth = useContentWidth();
  const pairFilterCards = shouldPairFilterCards(contentWidth);
  const { palette } = useTheme();
  const [biometric, setBiometric] = useState(false);
  const biometricLabel = useBiometricLabel();
  const [localPreferencesLoaded, setLocalPreferencesLoaded] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [notifications, setNotifications] = useState(false);
  const notificationDetails = useDevicePreferences((state) => state.notificationDetails);
  const devicePreferencesLoaded = useDevicePreferences((state) => state.loaded);
  const [notificationBusy, setNotificationBusy] = useState(false);
  const reminderDays = settingValue<number>(settings, "reminder_days", 3);
  const showPending = settingValue<boolean>(settings, "show_pending_in_table", true);
  /** What was last chosen, until its write has landed: quick taps count from it rather than from the row's old value. */
  const [reminderDraft, setReminderDraft] = useState<number | null>(null);
  const shownDays = reminderDraft ?? reminderDays;
  const stepReminder = (by: number) => {
    const next = shownDays + by;
    selectionTap();
    setReminderDraft(next);
    void setReminderDays(userId, next)
      .then(() => {
        scheduleSync(userId);
        return replanReminders(userId);
      })
      .catch(() => void appError(tr.errors.saveFailed))
      // Released, so the row follows the stored value again; a newer tap's own choice stays.
      .finally(() => setReminderDraft((current) => (current === next ? null : current)));
  };
  // `updatedAt` is the only proof settings loaded; nothing saves while it is null, or an unloaded value is overwritten.
  const settingsLoaded = settingsState.updatedAt != null;

  useEffect(() => {
    void Promise.all([kv.get(LOCK_KEY), readRemindersOn()]).then(([biometricValue, remindersOn]) => {
      setBiometric(biometricValue === "true");
      setNotifications(remindersOn);
    }).finally(() => setLocalPreferencesLoaded(true));
  }, []);


  // Signing out wipes the local workspace (finance data must not linger on a
  // shared device). Before that wipe: flush the outbox with a final sync, and
  // if rows still couldn't be pushed (offline), make the user consciously
  // accept the loss instead of discovering it later.
  const [signingOut, setSigningOut] = useState(false);
  const signOutLocked = useRef(false);
  const handleSignOut = async () => {
    if (signOutLocked.current) return;
    signOutLocked.current = true;
    try {
      // Local-only mode (no Supabase): sign-out wipes the device with NO cloud
      // to restore from. Make the permanent loss explicit before proceeding.
      if (!isSupabaseConfigured) {
        const proceed = await appConfirm(tr.auth.signOutLocalTitle, tr.auth.signOutLocalWarn, tr.auth.signOutAnyway);
        if (!proceed) return;
        setLifecycleIntent("local-sign-out");
        setSigningOut(true);
        const error = await signOut({ force: true });
        if (error) {
          clearLifecycleIntent();
          void appError(error);
        }
        return;
      }
      // No question when nothing is at stake: signing out of a synced account
      // loses nothing, and the session layer refuses when something would be.
      // The session layer owns the flush and refuses to wipe rows the cloud
      // never received; this screen owns the only thing it cannot decide —
      // whether the user accepts losing them.
      setLifecycleIntent("sign-out");
      setSigningOut(true);
      const error = await signOut();
      if (error === SIGN_OUT_PENDING_CHANGES) {
        const pending = await pendingSyncChangeCount();
        const documents = await unsentAttachments(userId);
        setSigningOut(false);
        clearLifecycleIntent();
        const proceed = await appConfirm(tr.auth.signOutPendingTitle, tr.auth.signOutPendingWarn(pending, documents.count, documents.verified), tr.auth.signOutAnyway);
        if (!proceed) return;
        setLifecycleIntent("sign-out");
        setSigningOut(true);
        const forced = await signOut({ force: true });
        if (forced) {
          clearLifecycleIntent();
          void appError(forced);
        }
        return;
      }
      if (error) {
        clearLifecycleIntent();
        void appError(error);
      }
    } catch {
      clearLifecycleIntent();
      void appError(tr.errors.requestFailed);
    } finally {
      // The intent survives success because the waiting screen reads it during teardown; failure paths clear it.
      // it too.
      setSigningOut(false);
      signOutLocked.current = false;
    }
  };

  // Whole-account operations: serialised, shown as busy, and every failure surfaces.
  const dataOps = useTrackedOperation();
  const [dataBusy, setDataBusy] = useState<"export" | "workbook" | "import" | null>(null);

  const runDataOperation = async (
    kind: "export" | "workbook" | "import",
    operation: (context: TrackedOperationContext) => Promise<void>,
  ) => {
    await dataOps.run(async (context) => {
      setDataBusy(kind);
      try {
        await operation(context);
      } catch (e) {
        if (e instanceof OperationCancelledError) return;
        // Backup, CSV and restore failures arrive from the file system, the
        // share sheet or a rejected bundle. Only a message authored for the
        // user may be shown; everything else stays in the dev-only log.
        devError(`settings.${kind}`, e);
        void appError(userMessage(e, tr.errors.requestFailed));
      } finally {
        setDataBusy(null);
      }
    });
  };

  const exportJson = () =>
    runDataOperation("export", async ({ signal }) => {
      const path = await saveFile(
        `helix-yedek-${todayISO()}.json`,
        await buildExportText(userId, signal),
        "application/json",
      );
      if (signal.aborted) throw signal.reason;
      if (path && (await Sharing.isAvailableAsync())) await Sharing.shareAsync(path, { mimeType: "application/json" });
    });

  const exportWorkbook = () =>
    runDataOperation("workbook", async ({ signal }) => {
      const path = await saveFile(
        `helix-${todayISO()}.xlsx`,
        await buildWorkbookBytes(userId, signal),
        WORKBOOK_MIME,
      );
      if (signal.aborted) throw signal.reason;
      if (path && (await Sharing.isAvailableAsync())) await Sharing.shareAsync(path, { mimeType: WORKBOOK_MIME });
    });

  const importJson = async () => {
    const proceed = await appConfirm(tr.settings.import, tr.settings.importConfirm, tr.common.confirm);
    if (!proceed) return;
    const picked = await DocumentPicker.getDocumentAsync({ type: "application/json", copyToCacheDirectory: true });
    if (picked.canceled || !picked.assets[0]) return;
    const asset = picked.assets[0];
    await runDataOperation("import", async ({ signal, report }) => {
      const content = await readPickedText(
        asset,
        MAX_BACKUP_BYTES,
        tr.errors.backupTooLarge,
        tr.errors.invalidBackupFile,
      );
      if (signal.aborted) throw signal.reason;
      const bundle = parseExportBundleText(content);
      const result = await restoreWithoutNegativeBalanceHint(() => importBundle(userId, bundle, {
        signal,
        onProgress: report,
      }));
      const message =
        result.skipped > 0
          ? `${tr.settings.importSuccess(result.imported)} ${tr.errors.importSkippedRows(result.skipped)}`
          : tr.settings.importSuccess(result.imported);
      showNotice(message);
      void syncNow(userId);
    });
  };

  const operationGuard = useOperationGuard();
  const { deleting, deleteAccount: handleDeleteAccount } = useAccountDeletion();

  const workspaceDestinations: SettingsDestination[] = [
    { icon: Columns3, title: tr.settings.categories, subtitle: tr.settings.categoriesDesc, onPress: () => router.push("/settings/categories") },
    { icon: Calculator, title: tr.settings.computed, subtitle: tr.settings.computedDesc, onPress: () => router.push("/settings/computed-columns") },
    { icon: Wallet, title: tr.settings.sources, subtitle: tr.settings.sourcesDesc, onPress: () => router.push("/settings/payment-sources") },
    { icon: Users, title: tr.settings.persons, subtitle: tr.settings.personsDesc, onPress: () => router.push("/settings/persons") },
    { icon: Banknote, title: tr.settings.incomeRules, subtitle: tr.settings.incomeRulesDesc, onPress: () => router.push("/settings/incomes") },
    { icon: Target, title: tr.budgets.title, subtitle: tr.budgets.settingsDesc, onPress: () => router.push("/settings/budgets") },
  ];

  return (
    <Screen title={tr.settings.title} width="workspace">
      <DataStateNotice status={settingsData.status} retry={settingsData.retry} />
      <SectionHeader>{tr.settings.workspaceSection}</SectionHeader>
      {/* Tiles carry the padding so a row's fill covers its tile exactly. */}
      <Card bleed>
        <View style={{ paddingHorizontal: density.list.cardPadding }}>
          <ListRow icon={Flag} title={tr.settings.opening} subtitle={tr.settings.openingDesc} chevron onPress={() => router.push("/settings/opening-balance")} />
          <Divider flush />
        </View>
        <SettingsDestinationGrid
          items={workspaceDestinations}
          twoColumns={pairFilterCards}
          testID="settings-workspace-link"
        />
        <View style={{ paddingHorizontal: density.list.cardPadding }}>
          <Divider flush />
          <ListRow icon={Wrench} title={tr.settings.toolsDestination} subtitle={tr.settings.toolsDesc} chevron onPress={() => router.push("/settings/tools")} />
        </View>
      </Card>

      <SectionHeader>{tr.settings.transferSection}</SectionHeader>
      <Card rows>
        <ListRow
          icon={FileDown}
          title={tr.settings.export}
          subtitle={tr.settings.exportDesc}
          chevron={dataBusy !== "export"}
          right={dataBusy === "export" ? <DelayedLoadingIndicator size={7} label={tr.settings.export} /> : undefined}
          onPress={() => void exportJson()}
        />
        <Divider flush />
        <ListRow
          icon={FileSpreadsheet}
          title={tr.settings.exportWorkbook}
          subtitle={tr.settings.exportWorkbookDesc}
          chevron={dataBusy !== "workbook"}
          right={dataBusy === "workbook" ? <DelayedLoadingIndicator size={7} label={tr.settings.exportWorkbook} /> : undefined}
          onPress={() => void exportWorkbook()}
        />
        <Divider flush />
        <ListRow
          icon={FileUp}
          title={tr.settings.import}
          subtitle={tr.settings.importDesc}
          chevron={dataBusy !== "import"}
          right={dataBusy === "import" ? <DelayedLoadingIndicator size={7} label={tr.settings.import} /> : undefined}
          onPress={() => void importJson()}
        />
        <Divider flush />
        <ListRow icon={FileSpreadsheet} title={tr.importer.title} subtitle={tr.importer.settingsDesc} chevron onPress={() => router.push("/import-wizard")} />
        <Divider flush />
        <ListRow icon={FileText} title={tr.statement.title} subtitle={tr.statement.settingsDesc} chevron onPress={() => router.push("/statement-import")} />
      </Card>
      <OperationStatusNotice
        state={dataOps.state}
        label={
          dataBusy === "export"
            ? tr.settings.export
            : dataBusy === "workbook"
              ? tr.settings.exportWorkbook
              : tr.settings.import
        }
        onCancel={dataOps.cancel}
      />

      <SectionHeader>{tr.settings.appSection}</SectionHeader>
      <Appearance />
      <Card rows>
        <ListRow
          icon={AlarmClock}
          title={tr.settings.reminderDays}
          right={(
            <Row gap={spacing.xs}>
              <IconButton icon={Minus} label={tr.settings.reminderDaysLess} disabled={!settingsLoaded || shownDays <= 0} onPress={() => stepReminder(-1)} />
              <Text accessibilityLiveRegion="polite" style={[type.body, { color: palette.textStrong, fontWeight: weight.semibold, minWidth: REMINDER_FIGURE, textAlign: "center" }]}>{shownDays}</Text>
              <IconButton icon={Plus} label={tr.settings.reminderDaysMore} disabled={!settingsLoaded || shownDays >= MAX_REMINDER_DAYS} onPress={() => stepReminder(1)} />
            </Row>
          )}
        />
        <Divider flush />
        {Platform.OS !== "web" ? (
          <>
            <ToggleRow
              icon={ScanFace}
              title={biometricLabel}
              value={biometric}
              disabled={!localPreferencesLoaded}
              onValueChange={(v) => {
                setBiometric(v);
                void kv.set(LOCK_KEY, String(v));
              }}
            />
            <Divider flush />
            <ToggleRow
              icon={Bell}
              title={tr.settings.notifications}
              subtitle={tr.settings.notificationsDeviceHint}
              value={notifications}
              disabled={notificationBusy || !localPreferencesLoaded}
              onValueChange={(enabled) => {
                if (notificationBusy) return;
                setNotificationBusy(true);
                void (enabled ? enableNotifications(userId) : disableNotifications())
                  .then((granted) => {
                    setNotifications(enabled && granted === true);
                    if (enabled && granted === false) void appError(tr.settings.notificationsDenied);
                  })
                  .catch(() => {
                    // Put back to what the phone ended with: a failure can land after the switch was stored.
                    void readRemindersOn().then(setNotifications, () => {});
                    void appError(tr.errors.saveFailed);
                  })
                  .finally(() => setNotificationBusy(false));
              }}
            />
            <Divider flush />
            {notifications ? (
              <>
                <ToggleRow
                  icon={Eye}
                  title={tr.settings.notificationDetails}
                  subtitle={tr.settings.notificationDetailsHint}
                  value={notificationDetails}
                  disabled={notificationBusy || !devicePreferencesLoaded}
                  onValueChange={(enabled) => {
                    if (notificationBusy) return;
                    setNotificationBusy(true);
                    void (async () => {
                      if (enabled) {
                        const accepted = await appConfirm(tr.settings.notificationDetails, tr.settings.notificationDetailsConfirm, tr.settings.notificationDetailsEnable);
                        if (!accepted) return;
                      }
                      await updateNotificationDetails(userId, enabled);
                    })()
                      .catch(() => void appError(tr.errors.saveFailed))
                      .finally(() => setNotificationBusy(false));
                  }}
                />
                {/* Showing both versions is what makes this switch a visible choice. */}
                <View style={{ paddingBottom: spacing.md, gap: spacing.xs }}>
                  <Body muted style={type.small}>{tr.settings.notificationPreview}</Body>
                  <View style={{ backgroundColor: palette.surfaceAlt, borderRadius: radius.md, padding: spacing.md, gap: 2 }}>
                    <Body style={{ fontWeight: weight.medium }}>
                      {notificationDetails ? tr.notif.upcomingTitle : tr.notif.privateTitle}
                    </Body>
                    <Body muted style={type.small}>
                      {notificationDetails
                        ? tr.notif.upcoming(tr.settings.notificationSampleName, dateLabel(todayISO()), formatMinorCompact(29_90))
                        : tr.notif.privateBody}
                    </Body>
                  </View>
                </View>
                <Divider flush />
              </>
            ) : null}
          </>
        ) : null}
        <ToggleRow
          icon={CalendarClock}
          title={tr.settings.showPending}
          subtitle={tr.settings.showPendingHint}
          value={showPending}
          disabled={!settingsLoaded}
          onValueChange={(value) => {
            void setPendingTableVisibility(userId, value)
              .then(() => scheduleSync(userId))
              .catch(() => void appError(tr.errors.saveFailed));
          }}
        />
      </Card>

      {isSupabaseConfigured ? (
        <>
          <SectionHeader>{tr.settings.syncSection}</SectionHeader>
          <SyncCard />
        </>
      ) : null}

      <SectionHeader>{tr.account.section}</SectionHeader>
      {isSupabaseConfigured ? (
        <Card rows>
          <ListRow icon={KeyRound} title={tr.account.security} subtitle={tr.account.securityDesc} chevron onPress={() => router.push("/account-security")} />
        </Card>
      ) : null}
      <Card rows testID="account-sign-out-card">
        <AccountActionRow
          testID="account-sign-out-action"
          icon={LogOut}
          title={tr.auth.signOut}
          subtitle={isSupabaseConfigured ? tr.auth.signOutSignatureDescription : tr.auth.localSignOutSignatureDescription}
          busy={signingOut}
          onPress={() => void handleSignOut()}
        />
        {signingOut ? (
          <View style={{ marginBottom: spacing.md }}>
            <OperationFlow
              kind={isSupabaseConfigured ? "sign-out" : "local-sign-out"}
              label={isSupabaseConfigured ? tr.operation.signingOut : tr.operation.localSigningOut}
            />
          </View>
        ) : null}
      </Card>
      {/* Cloud accounts end on Account Security; a local workspace has no such screen, so its ending stays here. */}
      {!isSupabaseConfigured ? (
        <Card rows testID="account-delete-card">
          <AccountActionRow
            testID="account-delete-action"
            icon={Trash}
            title={tr.account.delete}
            subtitle={tr.account.deleteSignatureDescription}
            busy={deleting}
            onPress={() => void operationGuard.run(handleDeleteAccount)}
          />
          {deleting ? (
            <View style={{ marginBottom: spacing.md }}>
              <OperationFlow kind="delete" label={tr.operation.deletingAccount} />
            </View>
          ) : null}
        </Card>
      ) : null}

      <SectionHeader>{tr.settings.helpSection}</SectionHeader>
      <Card rows testID="settings-feedback">
        <ListRow icon={BookOpen} title={tr.tour.replay} subtitle={tr.tour.replayDesc} chevron onPress={() => setTourOpen(true)} />
        <Divider flush />
        {/* Privacy is reachable from Settings, not only from sign-up. */}
        <ListRow icon={ShieldCheck} title={tr.legal.title} subtitle={tr.legal.subtitle} chevron onPress={() => router.push("/privacy")} />
        <Divider flush />
        <ListRow icon={MessageSquare} title={tr.feedback.title} subtitle={tr.feedback.settingsDesc} chevron onPress={() => router.push("/feedback")} />
      </Card>
      {tourOpen ? <TourModal onClose={() => setTourOpen(false)} /> : null}

      <Body muted style={{ ...type.small, textAlign: "center", marginTop: spacing.md }}>
        {tr.app.name} · {tr.app.tagline}
      </Body>
    </Screen>
  );
}
