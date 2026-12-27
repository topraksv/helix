/**
 * Root layout: DB migrations → session bootstrap → biometric lock →
 * route guards (auth / onboarding / tabs). Everything on this path works
 * fully offline; sync, FX and notifications run opportunistically.
 */

import { useCallback, useEffect, useState } from "react";
import { Platform, Text, useColorScheme, View } from "react-native";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, useRouter, useSegments } from "expo-router";
import { screenKey } from "../domain/usage";
import { recordScreenView } from "../services/usage";
import DatabaseZap from "lucide-react-native/icons/database-zap";
import LockKeyhole from "lucide-react-native/icons/lock-keyhole";
import Head from "expo-router/head";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";
import * as SystemUI from "expo-system-ui";
import { migrateDb } from "../kit/db/migrate";
import {
  acknowledgeDatabaseRecoveryNotice,
  readDatabaseRecoveryNotice,
  type DatabaseRecoveryNotice,
} from "../parts/db-parts";
import { useSession } from "../kit/auth/session";
import { useSyncStatus } from "../kit/sync/status";
import { useAccountFrozenState, useOnboardedState } from "../data/hooks";
import { classifyBootFailure, classifyRootRoute, resolveRootGuard, type BootFailure } from "../domain/app-guard";
import { APPEARANCE_KEYS, kv } from "../kit/services/kv";
import {
  APP_PALETTES,
  circle,
  contentWidth,
  DEFAULT_PALETTE_ID,
  radius,
  resolvePaletteId,
  resolveThemePreference,
  spacing,
  ThemeContext,
  type,
  useTheme,
  weight,
} from "../ui/theme";
import { Button, Card, EmptyState, WaitingNotice } from "../ui/components";
import { useLifecycleIntent, type LifecycleIntent } from "../ui/lifecycle-intent";
import type { OperationFlowKind } from "../ui/operation-flow";

import { ErrorBoundary } from "../kit/ui/error-boundary";
import { FrozenGate } from "../ui/frozen-gate";
import { NegativeBalanceHint } from "../ui/negative-balance-hint";
import { subscribeAppearance, ThemeDissolve, type Appearance } from "../kit/ui/theme-transition";
import { tr } from "../i18n/tr";
import { loadDevicePreferences } from "../services/device-preferences";
import { DelayedLoadingIndicator, LoadingIndicator } from "../ui/loading-indicator";
import { Launch, useLaunched, useMarkDrawn } from "../kit/ui/launch";
import { FOCUS_PROPERTY } from "../kit/ui/focus-ring";
import { glassSwitch } from "../kit/ui/glass-state";
import { Ground } from "../kit/ui/ground";
import { groundSwitch } from "../kit/ui/ground-state";
import { HeaderBackButton, TransactionBackButton } from "../ui/header-back";
import { pageScreenOptions } from "../ui/header-bar";

import { devError, installCrashHandlers } from "../services/logger";
import { moveSessionKeys } from "../services/session-keys";
import { useAppLock, useNavigationAcrossLock } from "../kit/ui/app-lock";
import { useDatabaseHandoff } from "../kit/ui/database-handoff";
import { KeyboardSafeRoot } from "../kit/ui/keyboard-safe";
import { PrivacyCover } from "../ui/privacy-cover";
import {
  useFirstPullGrace,
  useForegroundSync,
  useMarketLifecycle,
  useNotificationTapRouting,
  useWorkspaceMaintenance,
} from "../ui/root-lifecycle";
import { OverlaySlot } from "../kit/ui/dialog";
import { clearUndo, showNotice, UndoSnackbar } from "../kit/ui/undo";
import { successNotice } from "../kit/ui/haptics";

/** What the guard's waiting view should say, given what the user just did. */
function waitingState(
  intent: LifecycleIntent | null,
  newSignup: boolean,
): { kind: OperationFlowKind; title: string; message: string } {
  switch (intent) {
    case "sign-out":
      return { kind: "sign-out", title: tr.operation.signingOutTitle, message: tr.operation.signingOut };
    case "local-sign-out":
      return { kind: "local-sign-out", title: tr.operation.localSigningOutTitle, message: tr.operation.localSigningOut };
    case "delete":
      return { kind: "delete", title: tr.operation.deletingAccountTitle, message: tr.operation.deletingAccount };
    case "freeze":
      return { kind: "freeze", title: tr.operation.freezingTitle, message: tr.operation.freezePhase.syncing };
    case "reactivate":
      return { kind: "reactivate", title: tr.operation.reactivateTitle, message: tr.auth.restoringData };
    default:
      // No lifecycle operation: this is the first pull after a sign-in, and a
      // brand-new account has nothing to pull.
      return newSignup
        ? { kind: "initialize", title: tr.operation.initializeTitle, message: tr.auth.restoringDataFresh }
        : { kind: "restore", title: tr.operation.restoreTitle, message: tr.auth.restoringData };
  }
}

/**
 * The two endings the boot screen can reach, side by side.
 *
 * A table rather than four ternaries in the render: the same question asked
 * four times is four places for the answers to drift apart.
 */
const BOOT_ENDINGS = {
  // Another tab MIGHT have it — nothing has answered yet, so a reload is still
  // worth offering.
  busy: { title: tr.errors.bootBusyTitle, lead: tr.errors.bootBusyLead, steps: tr.errors.bootBusySteps, action: tr.errors.bootBusyAction, blocked: false },
  // Another tab has answered: a reload would land back here, so the screen says it is waiting; the page reloads itself when that tab closes.
  busyHeld: { title: tr.errors.bootBusyTitle, lead: tr.errors.bootBusyLead, steps: tr.errors.bootBusySteps, action: tr.errors.bootBusyWaiting, blocked: true },
  unknown: { title: tr.errors.bootFailedTitle, lead: tr.errors.bootFailedHint, steps: [], action: tr.common.retry, blocked: false },
} as const;

/** Which of the three endings this failure is, once the other tabs have had
 *  their say. Out here rather than inline so the render stays a lookup. */
function bootEndingFor(failure: BootFailure | null, heldElsewhere: boolean) {
  if (failure !== "busy") return BOOT_ENDINGS.unknown;
  return heldElsewhere ? BOOT_ENDINGS.busyHeld : BOOT_ENDINGS.busy;
}

/**
 * The screen a tab reaches when the app could not start: what happened, and the two things a person has to do as
 * numbered steps. `onShown` lets the launch screen leave for it.
 */
function BootNotice({ ending, retrying, onShown, onRetry }: { ending: ReturnType<typeof bootEndingFor>; retrying: boolean; onShown: () => void; onRetry: () => void }) {
  const { palette } = useTheme();
  const prose = [type.body, { color: palette.text }];
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      onLayout={onShown}
      style={{ width: "100%", maxWidth: contentWidth.focus, padding: spacing.lg }}
    >
      <Card style={{ gap: spacing.lg }}>
        <Text accessibilityRole="header" aria-level={1} style={[type.title, { color: palette.textStrong }]}>{ending.title}</Text>
        <Text style={prose}>{ending.lead}</Text>
        {ending.steps.map((step, index) => (
          <View key={step} style={{ flexDirection: "row", gap: spacing.md }}>
            <View style={{ width: STEP_MARK, height: STEP_MARK, borderRadius: circle(STEP_MARK), alignItems: "center", justifyContent: "center", backgroundColor: palette.primary }}>
              <Text style={[type.small, { color: palette.onPrimary, fontWeight: weight.bold }]}>{index + 1}</Text>
            </View>
            <Text style={[prose, { flex: 1 }]}>{step}</Text>
          </View>
        ))}
        {ending.blocked ? (
          /* A status, not a refused control: nothing is meant to happen on press. */
          <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md, padding: spacing.md, borderRadius: radius.md, backgroundColor: palette.surfaceAlt }}>
            <LoadingIndicator color={palette.text} label={ending.action} />
            <Text style={[type.label, { flex: 1, color: palette.text }]}>{ending.action}</Text>
          </View>
        ) : (
          <Button label={ending.action} loading={retrying} onPress={onRetry} />
        )}
      </Card>
    </View>
  );
}

/** A boot step's number, in a circle the size of the line beside it. */
const STEP_MARK = type.body.lineHeight;

/** The damaged file was set aside and a clean workspace opened: said once, before anything is entered in it. */
function RecoveryNotice({ notice, onShown, onContinue }: { notice: DatabaseRecoveryNotice; onShown: () => void; onContinue: () => void }) {
  const { palette } = useTheme();
  const prose = [type.body, { color: palette.text }];
  return (
    <View onLayout={onShown} style={{ width: "100%", maxWidth: contentWidth.focus, padding: spacing.lg }}>
      <Card style={{ gap: spacing.lg }}>
        <Text accessibilityRole="header" aria-level={1} style={[type.title, { color: palette.textStrong }]}>{tr.databaseRecovery.title}</Text>
        <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={prose}>
          {notice.preservedFileName ? tr.databaseRecovery.preserved(notice.preservedFileName) : tr.databaseRecovery.recreated}
        </Text>
        <Text style={prose}>{tr.databaseRecovery.next}</Text>
        <Button label={tr.databaseRecovery.continue} onPress={onContinue} />
      </Card>
    </View>
  );
}

SplashScreen.preventAutoHideAsync().catch(() => {});

// At module scope, and as early as this file runs: a crash during the first
// render or the first migration is exactly the one worth recording, and a
// handler installed inside an effect would not be there yet to catch it.
installCrashHandlers();

/** Every screen reads the database, so none draws until it is migrated; a failure gets its own screen. "retrying"
 *  keeps that screen up with its button busy rather than dropping to plain ground. */
function useDatabase() {
  const [database, setDatabase] = useState<"opening" | "ready" | "failed" | "retrying">("opening");
  const [failure, setFailure] = useState<BootFailure | null>(null);
  const [recovery, setRecovery] = useState<DatabaseRecoveryNotice | null>(null);
  const [attempt, setAttempt] = useState(0);
  // A second tab is a wait, not a failure: it ends by itself when the tab
  // holding the database goes away.
  const { heldElsewhere } = useDatabaseHandoff(database === "ready", failure === "busy");

  useEffect(() => {
    let cancelled = false;
    // Before any session read: the session reads its keys under the kit's names.
    migrateDb().then(moveSessionKeys).then(
      async () => {
        const notice = await readDatabaseRecoveryNotice();
        if (cancelled) return;
        setRecovery(notice);
        setFailure(null);
        setDatabase("ready");
      },
      (error) => {
        devError("database-migration", error);
        if (cancelled) return;
        setFailure(classifyBootFailure(String(error)));
        setDatabase("failed");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = useCallback(() => {
    // On web the usual cause is another tab holding the exclusive OPFS access handle, which leaves wa-sqlite's VFS
    // permanently "Invalid VFS state" FOR THIS DOCUMENT: re-running the migration in the same page fails identically
    // forever, while a reload (new realm, new worker) succeeds the moment the other tab is gone. `useDatabaseHandoff`
    // does this without being asked when the other tab closes; this stays for the closures it cannot hear — a crash, a
    // force-quit. Native has no such realm-scoped VFS: re-opening genuinely retries.
    if (Platform.OS === "web" && typeof window !== "undefined") return window.location.reload();
    setDatabase("retrying");
    setAttempt((n) => n + 1);
  }, []);
  const acknowledge = useCallback(() => {
    acknowledgeDatabaseRecoveryNotice();
    setRecovery(null);
  }, []);
  return { database, failed: database === "failed" || database === "retrying", ending: bootEndingFor(failure, heldElsewhere), recovery, retry, acknowledge };
}

export default function RootLayout() {
  const systemScheme = useColorScheme();
  const [appearance, setAppearanceState] = useState<Appearance | null>(null);
  const { database, failed, ending, recovery, retry, acknowledge } = useDatabase();
  // The first real screen — the routes, or a notice's own — has drawn.
  const [settled, setSettled] = useState(false);
  const settle = useCallback(() => setSettled(true), []);

  useEffect(() => {
    const unsubscribe = subscribeAppearance((next) => setAppearanceState((current) => current && { ...current, ...next }));
    // Kept on the device, not in the database, so the launch screen paints the chosen ground before the database opens.
    // The two switches are waited for with them: the first frame then draws the ground and the glass as chosen.
    Promise.all([kv.get(APPEARANCE_KEYS.theme), kv.get(APPEARANCE_KEYS.palette), groundSwitch.ready, glassSwitch.ready])
      .catch(() => [null, null] as const)
      .then(([theme, palette]) => {
        setAppearanceState({ theme: resolveThemePreference(theme), palette: resolvePaletteId(palette, DEFAULT_PALETTE_ID) });
      });
    return unsubscribe;
  }, []);

  const preference = appearance?.theme ?? "system";
  const paletteId = appearance?.palette ?? DEFAULT_PALETTE_ID;
  const scheme = preference === "system" ? (systemScheme === "dark" ? "dark" : "light") : preference;
  const theme = { palette: APP_PALETTES[paletteId][scheme], scheme, paletteId, preference };
  const { background, focus } = theme.palette;

  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    document.documentElement.style.colorScheme = scheme;
    // The shell painted the theme the page opened in; a browser shows it past the page's ends.
    document.documentElement.style.background = background;
    // The ring itself is a `:focus-visible` rule in the shell; only this side knows the live palette's colour for it.
    document.documentElement.style.setProperty(FOCUS_PROPERTY, focus);
    // A browser takes the first `theme-color` whose media matches, so the shell's two are
    // overwritten and lose their media rather than a third being added.
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
      meta.setAttribute("content", background);
      meta.removeAttribute("media");
    });
  }, [scheme, focus, background]);

  // The root view shows through wherever no screen is drawn: beside a page sliding in, and in a phone's rounded
  // corners. Unset, expo-system-ui leaves it white (black in dark). Expo Go alone repaints it white each time it comes
  // to the front, which a store build has no part of.
  useEffect(() => {
    if (Platform.OS === "web") return;
    void SystemUI.setBackgroundColorAsync(background).catch(() => {});
  }, [background]);

  // Every branch keeps `Launch` in one place: a mark remounted between them starts drawing again from nothing.
  return (
    <ThemeContext.Provider value={theme}>
      {Platform.OS === "web" && (
        <Head>
          {/* Not "Helix" alone: this is the browser tab, the search result and the headline of every shared link. */}
          <title>{tr.meta.title}</title>
        </Head>
      )}
      {appearance != null && database !== "opening" ? (
        // The ground lies outside `KeyboardSafeRoot`, which on a phone is an animated view: Skia's canvas must have no
        // animated ancestor (`ground.native.tsx`). Its colour is what shows should the ground not draw.
        <View style={{ flex: 1, backgroundColor: background }}>
          <Ground />
          <KeyboardSafeRoot>
            <View style={{ flex: 1 }}>
              {failed || recovery ? (
                <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
                  {recovery ? (
                    <RecoveryNotice notice={recovery} onShown={settle} onContinue={acknowledge} />
                  ) : (
                    <BootNotice ending={ending} retrying={database === "retrying"} onShown={settle} onRetry={retry} />
                  )}
                </View>
              ) : (
                <ErrorBoundary onShown={settle} onError={recordCrash}>
                  <Routes onSettled={settle} />
                </ErrorBoundary>
              )}
              <StatusBar style={scheme === "dark" ? "light" : "dark"} />
              {/* Last, so the palette being left covers everything under it while it fades. */}
              <ThemeDissolve />
            </View>
          </KeyboardSafeRoot>
        </View>
      ) : (
        // The web document already wears the stored ground (`+html.tsx`); a colour here would differ between the
        // static and the first client render, which hydration never repairs.
        <View style={{ flex: 1, backgroundColor: Platform.OS === "web" ? undefined : background }} />
      )}
      <Launch shown={appearance != null} ready={settled} />
    </ThemeContext.Provider>
  );
}

const recordCrash = (error: unknown) => devError("error-boundary", error);

// The ground at the root shows through the navigators. React Navigation fills every container it draws with its
// theme's `background`, so the theme's is cleared for every navigator below, not screen by screen.
const NAVIGATION = {
  light: { ...DefaultTheme, colors: { ...DefaultTheme.colors, background: "transparent" } },
  dark: { ...DarkTheme, colors: { ...DarkTheme.colors, background: "transparent" } },
};

/** The account decides what is shown: the wait, the lock, the frozen gate or the routes. */
function Routes({ onSettled }: { onSettled: () => void }) {
  const { palette, scheme } = useTheme();
  const launched = useLaunched();
  const { userId, ready, bootstrap, isOnlineSession, isNewSignup, operation } = useSession();
  const lifecycle = useLifecycleIntent();
  const { locked, unlock } = useAppLock(ready, userId);
  const onboardedState = useOnboardedState(userId);
  const frozenState = useAccountFrozenState(userId);
  const onboarded = onboardedState.data;
  const frozen = frozenState.data;
  const segments = useSegments();
  const router = useRouter();
  const routeArea = classifyRootRoute(segments as string[]);
  // One counter, at the one place every route already passes through. It is
  // fire-and-forget by construction (`recordScreenView` never awaits) so a
  // navigation can never wait on a write, and the key is stripped of every
  // identifier before it is stored — `src/domain/usage.ts` owns that.
  useEffect(() => {
    const key = screenKey(`/${(segments as string[]).join("/")}`);
    if (key) recordScreenView(key);
  }, [segments]);

  // On a fresh device `onboarded` arrives only with the first sync pull, and until then the guard would flash onboarding. An online non-signup session gets a bounded grace, lifted once the live query has re-read the flag after the pull.
  const awaitingFirstPull = useFirstPullGrace({
    userId,
    online: isOnlineSession,
    newSignup: isNewSignup,
    onboarded,
    onboardedUpdatedAt: onboardedState.updatedAt,
    refreshOnboarded: onboardedState.retry,
  });

  useEffect(() => {
    void loadDevicePreferences();
  }, []);

  useEffect(() => {
    // DB is migrated before this component mounts. A launch that cannot decide opens on sign-in, not on nothing.
    bootstrap().catch(() => useSession.setState({ ready: true }));
  }, [bootstrap]);

  // The undo bar belongs to the session that raised it: its closure holds the previous account's row, and the store is module-level. Every teardown path changes `userId`, so this is the one place that sees all of them.
  useEffect(() => {
    clearUndo();
  }, [userId]);

  // A pull replaced rows this device already showed, so the numbers on screen
  // just changed under the user. Report it once, quietly, in the bar that
  // already carries outcome messages: no modal, nothing to dismiss, no record
  // name, no version and no conflict vocabulary. Self-originated writes are
  // excluded upstream (`remoteSupersededLocal`), so this only ever means
  // another session.
  const remoteChangeAt = useSyncStatus((state) => state.remoteChangeAt);
  useEffect(() => {
    if (remoteChangeAt) {
      successNotice();
      showNotice(tr.sync.remoteChangeNotice);
    }
  }, [remoteChangeAt]);

  const guard = resolveRootGuard({
    ready,
    locked,
    userId,
    onboarded,
    frozen,
    awaitingFirstPull,
    route: routeArea,
  });
  // Frozen account: block everything behind the reactivation gate. Only applies
  // to a signed-in, onboarded user (frozen is null when signed out); suppressed
  // on the device that is mid-freeze (it's about to sign out to the login page).
  const frozenGate = Boolean(userId && onboarded === true && frozen === true && operation !== "freeze");
  const guardQueryFailed = Boolean(
    userId &&
    ((onboardedState.status === "error" && !onboardedState.updatedAt) ||
      (frozenState.status === "error" && !frozenState.updatedAt)),
  );

  // The first screen waits for the mark to finish drawing; so does anything that navigates in it.
  const drawn = useMarkDrawn();
  useWorkspaceMaintenance(ready, userId, locked === false);
  useForegroundSync(ready, userId, locked === false);
  useMarketLifecycle(ready, userId, locked === false);
  useNavigationAcrossLock(locked, drawn && guard.view === "stack" && !frozenGate && !guardQueryFailed, userId);
  // A tapped reminder opens the record it named. Pushed, not replaced: the
  // screen underneath stays the app the user was already in, so Back and the
  // edge swipe return there rather than closing the app.
  useNotificationTapRouting(ready && drawn, userId, locked === false, (route) =>
    router.push(route as Parameters<typeof router.push>[0]));

  // A redirect only comes with the wait view, so no Stack is mounted and the
  // action lands on `__root`. A replace there gives `__root` a new key and
  // remounts this whole tree, boot and launch screen included: the mark drew
  // twice. A navigate to the same name keeps the key.
  useEffect(() => {
    if (guard.redirect) router.navigate(guard.redirect);
  }, [guard.redirect, router]);

  // Whether this render draws the page and nothing on it: the wait before the
  // first decision, or the one frame before a redirect lands. The launch screen
  // stays over these, since dissolving into an empty page and then popping the
  // screen in is the flash it exists to hide.
  const blank =
    !drawn ||
    !ready ||
    locked === null ||
    (!locked && !frozenGate && !guardQueryFailed && !awaitingFirstPull && guard.view === "wait");
  useEffect(() => {
    if (!blank) onSettled();
  }, [blank, onSettled]);

  // Only a cold start reaches this, under the launch screen: `ready` and a resolved `locked` never revert.
  if (!drawn || !ready || locked === null) return null;

  // No dialog and no undo bar beside the lock or the wait: either could name a record.
  if (locked) {
    return <EmptyState icon={LockKeyhole} title={tr.lock.title} hint={tr.lock.prompt} action={<Button label={tr.lock.button} onPress={() => void unlock()} />} />;
  }

  if (frozenGate) {
    return (
      <>
        <FrozenGate />
        <OverlaySlot />
      </>
    );
  }

  // Signing out, freezing and deleting all land here, because all three end the
  // session. Saying "Hesabın eşitleniyor" through a deletion is the app telling
  // the user the opposite of what it is doing, so the waiting view names the
  // operation the user confirmed — and `OperationFlow` already gives each kind
  // its own icon, tone and motion.
  const wait = waitingState(lifecycle, isNewSignup);
  if (guard.view === "wait" || guardQueryFailed) {
    return (
      <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
        {guardQueryFailed ? (
          /* The boot screen's sibling: the database opened, but the two queries that decide which screen to show would not answer. */
          <View
            accessibilityRole="alert"
            accessibilityLiveRegion="assertive"
            style={{ flex: 1, alignSelf: "stretch", maxWidth: contentWidth.form, width: "100%" }}
          >
            <EmptyState
              icon={DatabaseZap}
              title={tr.errors.bootFailedTitle}
              hint={tr.errors.bootFailedHint}
              action={
                <Button
                  label={tr.common.retry}
                  onPress={() => {
                    onboardedState.retry();
                    frozenState.retry();
                  }}
                />
              }
            />
          </View>
        ) : awaitingFirstPull ? (
          // A silent spinner after a correct password reads as a stall. This
          // hold is the account's first pull, and a brand-new account has
          // nothing to pull — so the two say different things.
          <WaitingNotice kind={wait.kind} title={wait.title} message={wait.message} />
        ) : !guard.redirect && launched ? (
          // Under the launch screen this would be a second progress bar
          // that nobody can see and a screen reader still announces.
          <DelayedLoadingIndicator />
        ) : null}
      </View>
    );
  }

  return (
    <>
      {/* A boundary of its own: the root's would take the lock, the undo bar and sync away with a screen that throws. */}
      <ErrorBoundary onError={recordCrash}>
        <ThemeProvider value={NAVIGATION[scheme]}>
          <Stack screenOptions={pageScreenOptions(palette)}>
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="(auth)/sign-in" options={{ headerShown: false }} />
            <Stack.Screen name="(onboarding)/setup" options={{ headerShown: false }} />
            <Stack.Screen name="transaction" options={{ title: tr.tx.new, headerLeft: () => <TransactionBackButton /> }} />
            <Stack.Screen name="installment-new" options={{ title: tr.installments.newPlan, headerLeft: () => <HeaderBackButton fallback="/(tabs)/cash-flow/installments" /> }} />
            <Stack.Screen name="installment-refund" options={{ title: tr.installments.refundTitle, headerLeft: () => <HeaderBackButton fallback="/(tabs)/cash-flow/installments" /> }} />
            <Stack.Screen name="subscription-form" options={{ title: tr.subs.add, headerLeft: () => <HeaderBackButton fallback="/(tabs)/subscriptions" /> }} />
            <Stack.Screen name="bulk-entry" options={{ title: tr.bulk.title, headerLeft: () => <HeaderBackButton fallback="/(tabs)/cash-flow" /> }} />
            <Stack.Screen name="cell-editor" options={{ title: tr.cell.title, headerLeft: () => <HeaderBackButton fallback="/(tabs)/cash-flow" /> }} />
            <Stack.Screen name="import-wizard" options={{ title: tr.importer.title, headerLeft: () => <HeaderBackButton fallback="/(tabs)/settings" /> }} />
            <Stack.Screen name="workspace-template" options={{ title: tr.template.title, headerLeft: () => <HeaderBackButton fallback="/(tabs)/settings/categories" /> }} />
            <Stack.Screen name="opening-balance" options={{ headerShown: false, title: tr.settings.opening }} />
            <Stack.Screen name="account-security" options={{ headerShown: false, title: tr.account.security }} />
            <Stack.Screen name="data-reset" options={{ headerShown: false, title: tr.dataReset.title }} />
            {/* Keep the shared column editor in a normal stack card. An iOS sheet
                owns the same vertical pan used by the reorder grip, even when
                swipe-to-dismiss is disabled; the Settings entry point works
                because it has no sheet recognizer. */}
            <Stack.Screen name="columns-editor" options={{ headerShown: false, title: tr.settings.categories }} />
            <Stack.Screen name="statement-import" options={{ title: tr.statement.title, headerLeft: () => <HeaderBackButton fallback="/(tabs)/settings" /> }} />
            <Stack.Screen name="feedback" options={{ headerShown: false, title: tr.feedback.title }} />
            {/* Outside the protected group on purpose: the notice has to be
                readable before an account exists, because the screen that asks
                for an e-mail address links to it. */}
            <Stack.Screen name="privacy" options={{ headerShown: false, title: tr.legal.title }} />
            <Stack.Screen name="sync-issues" options={{ headerShown: false, title: tr.settings.syncQuarantineTitle }} />
            <Stack.Screen name="attention" options={{ title: tr.attention.title, headerLeft: () => <HeaderBackButton fallback="/(tabs)" /> }} />
            <Stack.Screen name="upcoming" options={{ title: tr.upcoming.title, headerLeft: () => <HeaderBackButton fallback="/(tabs)" /> }} />
            <Stack.Screen name="analytics" options={{ title: tr.analysis.title, headerLeft: () => <HeaderBackButton fallback="/(tabs)" /> }} />
            <Stack.Screen name="installments" options={{ title: tr.installments.title, headerLeft: () => <HeaderBackButton fallback="/(tabs)" /> }} />
            <Stack.Screen name="card-statement" options={{ title: tr.cardStatement.title, headerLeft: () => <HeaderBackButton fallback="/(tabs)" /> }} />
            <Stack.Screen name="market-detail" options={{ title: tr.markets.title, headerLeft: () => <HeaderBackButton fallback="/(tabs)" /> }} />
            <Stack.Screen name="payment-sources" options={{ headerShown: false, title: tr.settings.sources }} />
            <Stack.Screen name="incomes" options={{ headerShown: false, title: tr.settings.incomeRules }} />
            <Stack.Screen name="budgets" options={{ headerShown: false, title: tr.budgets.title }} />
          </Stack>
        </ThemeProvider>
      </ErrorBoundary>
      {userId && routeArea === "protected" ? <NegativeBalanceHint /> : null}
      <UndoSnackbar />
      <OverlaySlot />
      <PrivacyCover enabled={Boolean(userId)} />
    </>
  );
}
