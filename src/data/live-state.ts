/** Helix's use of the kit's live queries: stores shared per key, the synced flags a route guard reads, and a screen's sources taken together. */

import { liveStore, type LiveQueryStatus, type LiveResult, type LiveStore } from "../kit/data/live-query";
import { devError } from "../services/logger";

const stores = new Map<string, LiveStore<unknown>>();

/**
 * One store per key, whoever asks: every key names its account, so a new account's first read is "not yet" rather
 * than the last account's answer, in the very render that asks. A store holds no rows once its last screen goes.
 */
export function sharedLiveStore<T>(key: string, query: () => PromiseLike<T[]>, tables: Parameters<typeof liveStore>[1]): LiveStore<T> {
  let store = stores.get(key) as LiveStore<T> | undefined;
  if (!store) {
    // The first three failures since the last answer go to the diagnostics a report carries; a wedged worker retries for ever.
    let failures = 0;
    store = liveStore(
      () =>
        Promise.resolve(query()).then(
          (rows) => ((failures = 0), rows),
          (error: unknown) => {
            if (failures++ < 3) devError("live-query", error);
            throw error;
          },
        ),
      tables,
    );
    stores.set(key, store as LiveStore<unknown>);
  }
  return store;
}

/**
 * Read a synced boolean setting (`onboarded`, `account_frozen`) a route guard depends on.
 * `null` means "not resolved yet" and must never be treated as `false`; `updatedAt` is the only
 * proof the query ran for the CURRENT user.
 */
export function readSyncedFlag(snapshot: Pick<LiveResult<{ value: string }>, "data" | "updatedAt">, signedIn: boolean): boolean | null {
  if (!signedIn) return null;
  if (snapshot.updatedAt == null) return null;
  try {
    return JSON.parse(snapshot.data[0]?.value ?? "false") === true;
  } catch {
    return false;
  }
}

type LiveSource = Pick<LiveResult<unknown>, "status" | "error" | "updatedAt" | "retry">;

/** Collapse several query states without hiding the most severe condition. */
function combineLiveQueryStatus(sources: readonly LiveSource[]): LiveQueryStatus {
  if (sources.some((source) => source.status === "error")) return "error";
  if (sources.some((source) => source.status === "stale")) return "stale";
  if (sources.some((source) => source.status === "loading")) return "loading";
  return "ready";
}

interface LiveStateGroup {
  /** The most severe condition any of the sources is in. */
  status: LiveQueryStatus;
  /** Every source has answered at least once for the current parameters; screens gate content on this, not status. */
  ready: boolean;
  /** The first failure, so a caller can report it without picking a source. */
  error: LiveSource["error"];
  /** The OLDEST completion among the sources, or `undefined` until all have
   *  answered — the moment the whole picture was last true. */
  updatedAt: Date | undefined;
  retry: () => void;
}

/** What a screen needs to know about the several live queries it reads. */
export function combineLiveStates(states: readonly LiveSource[]): LiveStateGroup {
  const answered = states.flatMap((state) => (state.updatedAt ? [state.updatedAt.getTime()] : []));
  // `Math.min()` of nothing is `Infinity`, an Invalid Date that `!= null` checks would accept.
  const ready = answered.length === states.length;
  return {
    status: combineLiveQueryStatus(states),
    ready,
    error: states.find((state) => state.error)?.error ?? null,
    updatedAt: ready && answered.length > 0 ? new Date(Math.min(...answered)) : undefined,
    retry: () => {
      for (const state of states) state.retry();
    },
  };
}
