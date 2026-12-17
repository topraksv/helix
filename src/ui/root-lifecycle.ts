/** Focused root hooks for first-pull grace and background work. */

import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { liveAttachmentNames, runMaintenance } from "../data/repo";
import { loadRateCache, refreshRates } from "../services/fx-fetch";
import { connectMarkets, disconnectMarkets, suspendMarkets } from "../services/markets";
import { followReminderTaps, replanReminders } from "../kit/services/reminders";
import { pruneOrphanAttachmentFiles } from "../services/attachment-store";
import { devWarning } from "../services/logger";
import { runSyncSessionTask, startSyncSession, syncNow } from "../sync/engine";
import { isSupabaseConfigured } from "../kit/sync/supabase";
import { useSyncStatus } from "../kit/sync/status";

export function useFirstPullGrace(input: {
  userId: string | null;
  online: boolean;
  newSignup: boolean;
  onboarded: boolean | null;
  /** Completion time of the live `onboarded` query feeding the route guard. */
  onboardedUpdatedAt: Date | undefined;
  /** Forces that query to re-run immediately (bypasses its debounce). */
  refreshOnboarded: () => void;
}): boolean {
  const [grace, setGrace] = useState(false);
  const lastSyncAt = useSyncStatus((state) => state.lastSyncAt);

  useEffect(() => {
    if (input.userId && input.online && !input.newSignup) {
      setGrace(true);
      const timer = setTimeout(() => setGrace(false), 8_000);
      return () => clearTimeout(timer);
    }
    setGrace(false);
    return undefined;
  }, [input.userId, input.online, input.newSignup]);

  // The first pull can finish before the live `onboarded` query re-reads what
  // it wrote. Dropping the grace on `lastSyncAt` alone let the guard route on
  // that pre-sync `false` snapshot — the logout→login "Quick Start flash". So
  // the grace lifts only after the query has completed AT/AFTER the sync; a
  // forced refresh keeps that deterministic instead of waiting for the 8 s cap.
  const syncedAtMs = lastSyncAt ? Date.parse(lastSyncAt) : null;
  const queryAtMs = input.onboardedUpdatedAt?.getTime() ?? null;
  const querySettled = syncedAtMs != null && queryAtMs != null && queryAtMs >= syncedAtMs;
  const { refreshOnboarded } = input;
  useEffect(() => {
    if (grace && syncedAtMs != null && !querySettled) refreshOnboarded();
  }, [grace, syncedAtMs, querySettled, refreshOnboarded]);
  useEffect(() => {
    if (querySettled) setGrace(false);
  }, [querySettled]);

  return grace && input.onboarded === false;
}

export function useWorkspaceMaintenance(ready: boolean, userId: string | null, unlocked: boolean): void {
  const lastKickAt = useRef(0);
  const lastKickUser = useRef<string | null>(null);

  useEffect(() => {
    if (!ready || !userId || !unlocked) return;
    // The shared session opens no sync session without a project, and every task below runs inside one; the same
    // account's second start keeps it.
    if (!isSupabaseConfigured) startSyncSession(userId);
    const kick = () => {
      if (lastKickUser.current === userId && Date.now() - lastKickAt.current < 60_000) return;
      lastKickUser.current = userId;
      lastKickAt.current = Date.now();
      void runSyncSessionTask(userId, async (signal) => {
        await runMaintenance(userId);
        if (signal.aborted) return;
        await replanReminders(userId);
        if (signal.aborted) return;
        // Attachment files can outlive their rows: an add interrupted after the
        // copy, a delete the owner did not undo, a restore that brought rows
        // from a device whose files never travelled. Nothing else removes
        // those, so they would occupy the device for ever. It runs here rather
        // than in `runMaintenance` because the filesystem is a native service
        // and the data layer stays loadable without one.
        await pruneOrphanAttachmentFiles(await liveAttachmentNames(userId));
      })
        .catch((error) => devWarning("maintenance", String(error)))
        .finally(() => void syncNow(userId));
      void runSyncSessionTask(userId, async (signal) => {
        await loadRateCache(userId);
        if (!signal.aborted) await refreshRates(userId, signal);
      }).catch((error) => devWarning("fx-refresh", String(error)));
    };
    kick();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") kick();
    });
    return () => subscription.remove();
  }, [ready, userId, unlocked]);
}

/** Pull changes made on another active device without requiring a button tap. */
export function useForegroundSync(ready: boolean, userId: string | null, unlocked: boolean): void {
  useEffect(() => {
    if (!ready || !userId || !unlocked) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const start = () => {
      stop();
      void syncNow(userId);
      timer = setInterval(() => void syncNow(userId), 30_000);
    };
    const update = (state: string | null | undefined) => state === "active" ? start() : stop();
    update(AppState.currentState);
    const subscription = AppState.addEventListener("change", update);
    return () => {
      stop();
      subscription.remove();
    };
  }, [ready, userId, unlocked]);
}

export function useMarketLifecycle(ready: boolean, userId: string | null, unlocked: boolean): void {
  useEffect(() => {
    if (!ready || !userId || !unlocked) {
      disconnectMarkets();
      return;
    }
    const update = (state: string | null | undefined) => {
      if (state === "active") connectMarkets();
      else suspendMarkets();
    };
    update(AppState.currentState);
    const subscription = AppState.addEventListener("change", update);
    return () => {
      subscription.remove();
      suspendMarkets();
    };
  }, [ready, userId, unlocked]);
}

/**
 * Open what a tapped reminder was about (`followReminderTaps` reads the launch tap and the running ones, and clears
 * a handled launch response; `domain/notifications.ts` decides where, the pathname never comes from the payload).
 *
 * Gated on an unlocked, signed-in session, so a tap can never route around the biometric lock. A cold-start tap
 * that arrives locked is still honoured once `unlocked` turns true: the OS keeps the last response, and this
 * effect re-runs.
 */
export function useNotificationTapRouting(
  ready: boolean,
  userId: string | null,
  unlocked: boolean,
  navigate: (route: { pathname: string; params?: Record<string, string> }) => void,
): void {
  // The route is read from a ref so a new navigator identity on every render
  // cannot re-subscribe (and re-deliver) the listener.
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  useEffect(() => {
    if (!ready || !userId || !unlocked) return;
    return followReminderTaps((route) => navigateRef.current(route));
  }, [ready, userId, unlocked]);
}
