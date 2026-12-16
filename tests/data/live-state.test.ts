import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sqlite = vi.hoisted(() => ({ listeners: new Set<() => void>() }));
vi.mock("expo-sqlite", () => ({
  addDatabaseChangeListener: (listener: () => void) => {
    sqlite.listeners.add(listener);
    return { remove: () => sqlite.listeners.delete(listener) };
  },
}));
const logged = vi.hoisted(() => [] as string[]);
vi.mock("../../src/services/logger", () => ({ devError: (scope: string) => void logged.push(scope) }));

const { combineLiveStates, readSyncedFlag, sharedLiveStore } = await import("../../src/data/live-state");

type Source<T = unknown> = Parameters<typeof combineLiveStates>[0][number] & { data: T[] };
const completeLiveQuery = <T>(data: T[], at: Date): Source<T> => ({ data, status: "ready", error: null, updatedAt: at, retry: () => {} });
const initialLiveSnapshot = <T>(): Source<T> => ({ data: [], status: "loading", error: null, updatedAt: undefined, retry: () => {} });
const failLiveQuery = <T>(previous: Source<T>, attempt: number): Source<T> => ({ ...previous, status: previous.updatedAt ? "stale" : "error", error: { attempt } });

beforeEach(() => {
  vi.useFakeTimers();
  logged.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  sqlite.listeners.clear();
});

describe("stores shared per key", () => {
  it("runs one query for every screen asking under a key, and a new account's key has not answered", async () => {
    const query = vi.fn(async () => [{ value: "true" }]);
    const a = sharedLiveStore("flag-onboarded:user-a", query, ["settings"]);
    expect(sharedLiveStore("flag-onboarded:user-a", query, ["settings"])).toBe(a);
    a.subscribe(() => {});
    a.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(query).toHaveBeenCalledTimes(1);
    expect(readSyncedFlag(a.getSnapshot(), true)).toBe(true);
    const b = sharedLiveStore("flag-onboarded:user-b", query, ["settings"]);
    expect(readSyncedFlag(b.getSnapshot(), true), "the render that asks for another account reads no answer").toBeNull();
  });

  it("reports the first three failures since the last answer, and keeps trying", async () => {
    let fails = true;
    const store = sharedLiveStore("failing:user-a", async () => {
      if (fails) throw new Error("worker wedged");
      return [1];
    }, ["settings"]);
    store.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(10_000);
    expect(logged).toEqual(["live-query", "live-query", "live-query"]);
    fails = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(store.getSnapshot()).toMatchObject({ status: "ready", data: [1] });
    fails = true;
    store.getSnapshot().retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(logged, "an answer starts the count again").toHaveLength(4);
  });
});

describe("combined live states", () => {
  const at = new Date("2026-08-06T09:00:00Z");
  const source = (snapshot: Source) => snapshot;

  it("is not ready until every source has answered, however healthy the status looks", () => {
    const answered = source(completeLiveQuery([1], at));
    const unanswered = source(initialLiveSnapshot());
    expect(combineLiveStates([answered, unanswered]).ready).toBe(false);
    expect(combineLiveStates([answered, answered]).ready).toBe(true);
  });

  it("stays ready while re-running or stale — an answered query is still answered", () => {
    const rerunning = source(completeLiveQuery([1], at));
    const stale = source(failLiveQuery(completeLiveQuery([1], at), 1));
    const group = combineLiveStates([rerunning, stale]);
    expect(group.ready).toBe(true);
    expect(group.status).toBe("stale");
  });

  it("reports the oldest completion, and never an Invalid Date", () => {
    const older = source(completeLiveQuery([1], new Date("2026-08-06T09:00:00Z")));
    const newer = source(completeLiveQuery([2], new Date("2026-08-06T09:05:00Z")));
    // The whole picture is only as current as its stalest source.
    expect(combineLiveStates([older, newer]).updatedAt?.toISOString()).toBe("2026-08-06T09:00:00.000Z");
    // An empty group has no moment at all. `Math.min()` is `Infinity` and
    // `new Date(Infinity)` passes every `!= null` check downstream as if the
    // data had genuinely loaded.
    expect(combineLiveStates([]).updatedAt).toBeUndefined();
  });

  it("retries every source, not just the one that failed", () => {
    const retried: string[] = [];
    const group = combineLiveStates([
      { ...completeLiveQuery([1], at), retry: () => retried.push("a") },
      { ...failLiveQuery(initialLiveSnapshot(), 1), retry: () => retried.push("b") },
    ]);
    group.retry();
    expect(retried).toEqual(["a", "b"]);
  });
});

describe("synced guard flags", () => {
  const row = (value: string) => [{ value }];
  const at = new Date("2026-07-19T10:00:00Z");

  it("resolves only once the query has completed for the signed-in user", () => {
    expect(readSyncedFlag(initialLiveSnapshot(), true)).toBeNull();
    expect(readSyncedFlag(completeLiveQuery(row("true"), at), true)).toBe(true);
    expect(readSyncedFlag(completeLiveQuery(row("false"), at), true)).toBe(false);
    // A genuinely absent row is a real "not set" answer, not an unresolved one.
    expect(readSyncedFlag(completeLiveQuery([], at), true)).toBe(false);
    // Corrupt persisted JSON must fail closed, never throw into a render.
    expect(readSyncedFlag(completeLiveQuery(row("{oops"), at), true)).toBe(false);
  });

  it("stays unresolved while signed out, whatever the snapshot still holds", () => {
    expect(readSyncedFlag(completeLiveQuery(row("true"), at), false)).toBeNull();
  });
});
