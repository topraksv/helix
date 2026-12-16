/**
 * Outbox sync (spec §10.1) on the kit's core (`src/kit/sync/engine.ts`, `scheduler.ts`): push → pull → merge,
 * one run at a time, last-write-wins on the server's `updated_at`. What stays here is Helix's: the pull order
 * and its probe, the cash rows held across tables, the work a completed sync carries, and the session tasks a
 * sign-out waits for. Its value checks and conversions are `RULES` in `src/parts/sync-parts.ts`.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { Platform } from "react-native";
import Constants from "expo-constants";
import { getSqliteAsync } from "../kit/db/client";
import { requeueSyncDeadLetter } from "./dead-letter-retry";
import { UNPULLED, type SyncedTableName } from "../parts/schema";
import { getSupabase } from "../kit/sync/supabase";
import { useSyncStatus } from "../kit/sync/status";
import { tr } from "../i18n/tr";
import { runSessionEpochTask, type SessionEpochToken } from "../kit/sync/session-epoch";
import { cursorIsAtServerHead, isUuidShaped, parsePullCursor, PULL_EPOCH, type PullCursor } from "../kit/sync/merge-policy";
import { assertActive, prefetch, pullTable, pushTable, sessionEpoch, TABLES, type ServerHead } from "../kit/sync/engine";
import { scheduler } from "../kit/sync/scheduler";
import { devError, devWarning } from "../services/logger";
import { uploadDiagnostics, type DiagnosticUpload, type DiagnosticUploadPort } from "../services/diagnostics";
import { reportUsage, type UsageUploadPort } from "../services/usage";
import { eraseDeviceAttachments, purgeRemoteAttachments, reconcileAttachments, unsentAttachments } from "./attachment-mirror";

/** `settings` first: its `onboarded` flag releases the first-pull wait. */
const PULL_ORDER: readonly SyncedTableName[] = ["settings", ...TABLES.filter((table) => table !== "settings")];

/** Set when the server answers "no such function", so a sync does not rediscover it; not persisted, so the next launch sees an applied migration. */
let changeProbeUnavailable = false;

/** Each table's keyset head in one request; null (pull every table) when the probe is unusable. A table the answer omits is pulled too: the function's table list is a copy that can fall behind. */
async function fetchServerHeads(supabase: SupabaseClient, token: SessionEpochToken): Promise<Map<string, PullCursor | null> | null> {
  if (changeProbeUnavailable) return null;
  const { data, error } = await supabase.rpc("sync_cursors").abortSignal(token.signal);
  if (error) {
    // PGRST202 (no such function) alone degrades quietly; an auth or network error must reach the run for the refresh and backoff.
    if (error.code !== "PGRST202") throw new Error(`pull probe: ${error.message}`);
    devWarning("sync", "sync_cursors() is not applied; pulling every table");
    changeProbeUnavailable = true;
    return null;
  }
  const heads = new Map<string, PullCursor | null>();
  for (const row of (data ?? []) as ServerHead[]) {
    if (typeof row?.table_name !== "string") continue;
    if (row.max_updated_at == null && row.max_id == null) heads.set(row.table_name, null);
    else if (typeof row.max_updated_at === "string" && isUuidShaped(row.max_id)) heads.set(row.table_name, { ts: row.max_updated_at, id: row.max_id });
  }
  return heads;
}

async function pushOutbox(supabase: SupabaseClient, userId: string, token: SessionEpochToken, ceiling: number): Promise<void> {
  // Tables refused per reason across the push: `sync_dead_letters` never leaves the device, so the incident log is the only way to know what is stuck.
  const quarantined = new Map<string, Set<string>>();
  // Across tables, so a child of a held parent waits with it.
  const held = new Set<string>();
  for (const table of TABLES) {
    for (const reason of await pushTable(supabase, table, userId, ceiling, token, held)) {
      quarantined.set(reason, (quarantined.get(reason) ?? new Set()).add(table));
    }
  }
  // Grouped by reason: the ring holds twelve events, so a push that refuses a thousand rows still cannot evict the rest.
  for (const [reason, tables] of quarantined) devWarning("sync.quarantine", `${reason} ${[...tables].join(" ")}`);
}

/** How many pulled rows replaced a version this device already showed, for the run's settle. */
let replaced = 0;

async function pullAll(supabase: SupabaseClient, userId: string, token: SessionEpochToken): Promise<void> {
  const sqlite = await getSqliteAsync();
  const stored = await sqlite.getAllAsync<{ table_name: string; last_pulled_at: string }>("SELECT table_name, last_pulled_at FROM sync_state");
  const cursors = new Map(stored.map((row) => [row.table_name, parsePullCursor(row.last_pulled_at)]));
  const cursorFor = (table: SyncedTableName): PullCursor => cursors.get(table) ?? parsePullCursor(null);
  assertActive(token);
  // A workspace that has never pulled has nothing to skip, so the probe would only add a round trip.
  const heads = PULL_ORDER.some((table) => cursorFor(table).ts !== PULL_EPOCH) ? await fetchServerHeads(supabase, token) : null;
  const pending = PULL_ORDER.filter((table) => !heads?.has(table) || !cursorIsAtServerHead(cursorFor(table), heads.get(table) ?? null));
  const pages = prefetch(pending, cursorFor, supabase, token);
  replaced = 0;
  for (const table of pending) replaced += await pullTable(supabase, table, cursorFor(table), userId, token, pages.get(table)!);
  // Every row is the server's here, except one edited since, which the merge kept, or refused and held to retry:
  // its table stays unpulled until that edit is sent or let go.
  await sqlite.runAsync(
    "DELETE FROM sync_state WHERE table_name LIKE ? AND substr(table_name, ?) NOT IN (SELECT table_name FROM outbox UNION SELECT table_name FROM sync_dead_letters)",
    [`${UNPULLED}%`, UNPULLED.length + 1],
  );
}

/** The version the incident happened in, as the table's CHECK will accept it. */
const APP_VERSION = String(Constants.expoConfig?.version ?? "0").slice(0, 32);

function devicePlatform(): DiagnosticUpload["platform"] {
  return Platform.OS === "ios" ? "ios" : Platform.OS === "android" ? "android" : "web";
}

/** Screen counts go through a database function because deltas are added to what is there; an upsert would replace them. */
function usageUploadPort(): UsageUploadPort {
  return {
    async record(deltas) {
      const client = getSupabase();
      if (!client) throw new Error("unconfigured");
      const { error } = await client.rpc("record_usage", { events: deltas });
      if (error) throw new Error(error.message);
    },
  };
}

/** The only writer of `diagnostic_events`; `ignoreDuplicates` lets a device re-send its whole ring without failing the batch. */
function diagnosticUploadPort(userId: string): DiagnosticUploadPort {
  return {
    async upload(rows) {
      const client = getSupabase();
      if (!client) throw new Error("unconfigured");
      const { error } = await client
        .from("diagnostic_events")
        .upsert(rows.filter((row) => row.user_id === userId), { onConflict: "user_id,occurred_at,scope,code", ignoreDuplicates: true });
      if (error) throw new Error(error.message);
    },
  };
}

/**
 * Piggybacked on a completed sync: the one moment the app knows it has a live session and a working network. None
 * of it can fail the sync, and none reports its own failure.
 */
async function settle(supabase: SupabaseClient, userId: string): Promise<void> {
  void uploadDiagnostics(diagnosticUploadPort(userId), userId, devicePlatform(), APP_VERSION);
  void reportUsage(usageUploadPort());
  // The retention window is enforced here: there is no scheduler, and the calls only reach rows already past it.
  // The rejection handler is for a transport that rejects, which would be recorded as a crash.
  void supabase.rpc("purge_expired_diagnostics").then(undefined, () => {});
  void supabase.rpc("purge_usage_counters").then(undefined, () => {});
  // Session work rather than fired loose: it can spend a while sending a 25 MB file, and a sign-out that wiped the
  // database from under it would be reading a document that no longer has a row.
  void runSyncSessionTask(userId, (signal) => reconcileAttachments(userId, signal)).then(undefined, () => {});
  // Announce only a pull that replaced something the user could already see: their own acknowledged writes come
  // back with an identical timestamp and are not counted.
  if (replaced > 0) useSyncStatus.getState().set({ remoteChangeAt: new Date().toISOString() });
}

const core = scheduler({
  push: pushOutbox,
  pull: pullAll,
  settle,
  // Notes stay with the button, whose retry shortens one past the limit.
  retries: "table_name <> 'cell_notes'",
  requeue: (id, userId) => requeueSyncDeadLetter(userId, id),
  attention: tr.sync.errQuarantined,
  failed(raw) {
    devError("sync", raw);
    return /row-level security/i.test(raw) ? tr.sync.errRls : null;
  },
});

export const { flushOutbox, scheduleSync, startSyncSession, syncNow } = core;

const sessionTasks = new Set<Promise<unknown>>();

/**
 * Register non-sync background work (maintenance, FX, notifications) under the same user epoch. Sign-out waits
 * for registered work before wiping the database, and the callback receives an abort signal for cancellable I/O.
 */
export async function runSyncSessionTask<T>(userId: string, task: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
  const running = runSessionEpochTask(sessionEpoch, userId, task);
  sessionTasks.add(running);
  try {
    return await running;
  } finally {
    sessionTasks.delete(running);
  }
}

/** Abort the current epoch (or only `userId`'s) and wait until its run and session tasks exit. */
export async function stopSyncSession(userId?: string): Promise<void> {
  // The core stops the epoch before its first await, so the tasks gathered here are all it will cancel.
  await Promise.allSettled([core.stopSyncSession(userId), ...sessionTasks]);
}

/** Re-exported so the auth layer reaches sync through this module alone: importing `attachment-mirror` directly loads the database layer its tests mock this module to avoid. */
export { eraseDeviceAttachments, purgeRemoteAttachments, reconcileAttachments, unsentAttachments };
