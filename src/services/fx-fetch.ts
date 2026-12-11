/**
 * FX rate fetching (spec §2.4). Primary: TCMB today.xml (official TRY rates,
 * free, keyless). Fallback: exchangerate-api's open endpoint (keyless). Rates cache into the
 * fx_rates table; lookups fall back to the last known rate with a stale flag.
 */

import { Platform } from "react-native";
import { create } from "zustand";
import { deterministicId, naturalKeys } from "../db/ids";
import { writeRows } from "../kit/db/mutations";
import { getSqliteAsync } from "../kit/db/client";
import { runSyncSessionTask } from "../sync/engine";
import { todayISO, type ISODate } from "../kit/domain/dates";
import { pickRate, type FxRate, type RateLookup } from "../domain/fx";
import {
  FETCHED_FX_CURRENCIES,
  isValidRateDate,
  parseOpenExchangeRates,
  parseTcmbRates,
  type ProviderRateBatch,
} from "../domain/fx-provider";

export const SUPPORTED_CURRENCIES = ["TRY", ...FETCHED_FX_CURRENCIES] as const;
export type Currency = (typeof SUPPORTED_CURRENCIES)[number];

const FETCH_TIMEOUT_MS = 10_000;
const MAX_RATE_RESPONSE_BYTES = 1_000_000;

async function boundedFetchText(url: string, signal?: AbortSignal): Promise<string> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort);
  const timer = setTimeout(abort, FETCH_TIMEOUT_MS);
  try {
    if (signal?.aborted) throw new Error("Aborted");
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const declaredLength = Number(res.headers.get("content-length") ?? 0);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_RATE_RESPONSE_BYTES) {
      throw new Error("FX response too large");
    }
    const text = await res.text();
    if (text.length > MAX_RATE_RESPONSE_BYTES) throw new Error("FX response too large");
    return text;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

async function fetchFromTcmb(signal?: AbortSignal): Promise<ProviderRateBatch> {
  return parseTcmbRates(await boundedFetchText("https://www.tcmb.gov.tr/kurlar/today.xml", signal));
}

async function fetchFromOpenRates(signal?: AbortSignal): Promise<ProviderRateBatch> {
  // The whole table is one 3 KB document, so there is nothing to gain by asking
  // for a subset — and asking for one would put the currency list in the URL,
  // which is a second place for it to drift from `FETCHED_FX_CURRENCIES`.
  const text = await boundedFetchText("https://open.er-api.com/v6/latest/TRY", signal);
  return parseOpenExchangeRates(JSON.parse(text) as unknown);
}

/** Shared throttle for every rate fetch, whichever entry point starts it. */
let lastEnsureAt = 0;

/** Fetch and cache the provider's latest dated rates; cache covers failures. */
export async function refreshRates(userId: string, signal?: AbortSignal): Promise<boolean> {
  // The throttle belongs to the FETCH, not to one wrapper. `root-lifecycle.ts`
  // calls this directly on boot (it needs to await it inside the session task);
  // a throttle set only by the wrapper would stay at 0 there, and a converter
  // mounting within the next minute would fire a SECOND request for the same rates.
  lastEnsureAt = Date.now();
  // TCMB is unreachable from the browser (CORS), so web uses the open-rates source only.
  const providers = Platform.OS === "web" ? [fetchFromOpenRates] : [fetchFromTcmb, fetchFromOpenRates];
  let batch: ProviderRateBatch | null = null;
  for (const fetchBatch of providers) {
    try {
      batch = await fetchBatch(signal);
      break;
    } catch {
      // Next provider.
    }
  }
  if (!batch) return false;
  if (signal?.aborted) return false;
  const sqlite = await getSqliteAsync();
  const existingRows = await sqlite.getAllAsync<{ currency: string; rate_try: string; deleted_at: string | null }>(
    `SELECT currency, rate_try, deleted_at FROM fx_rates WHERE user_id = ? AND rate_date = ?`,
    [userId, batch.rateDate],
  );
  const existing = new Map(existingRows.map((row) => [row.currency, row]));
  const writes = [] as { table: "fx_rates"; row: Record<string, unknown> }[];
  for (const r of batch.rates) {
    const current = existing.get(r.currency);
    if (current && current.deleted_at == null && Number(current.rate_try) === r.rateTry) continue;
    writes.push({
      table: "fx_rates",
      row: {
        id: await deterministicId(naturalKeys.fxRate(userId, r.currency, batch.rateDate)),
        currency: r.currency,
        rateDate: batch.rateDate,
        rateTry: String(r.rateTry),
        deletedAt: null,
      },
    });
  }
  if (signal?.aborted) return false;
  if (writes.length > 0) await writeRows(userId, writes, false);
  if (signal?.aborted) return false;
  await loadRateCache(userId);
  return true;
}

/**
 * Rates are read during render (entry forms, subscription totals), so lookups
 * stay synchronous against an in-memory snapshot loaded at boot and refreshed
 * after every fetch. A zustand version counter makes the cache REACTIVE: a
 * background refresh (which lands after a screen has already mounted) bumps the
 * version so subscribers re-render and re-read the now-populated rates. Without
 * this the converter/entry preview stayed on "rate unavailable" forever after a
 * cold start, because the module cache updated silently.
 */
let rateCache: FxRate[] = [];
let rateCacheUserId: string | null = null;
let cacheRequest = 0;

const useFxCacheVersion = create<{ version: number }>(() => ({ version: 0 }));

/** Subscribe a component to rate-cache updates (re-renders when rates load). */
/* v8 ignore next 3 -- React's binding, as src/data/hooks.ts: what it reads is the cache version, gated here */
export function useFxRates(): number {
  return useFxCacheVersion((s) => s.version);
}

export async function loadRateCache(userId: string): Promise<void> {
  const request = ++cacheRequest;
  const sqlite = await getSqliteAsync();
  // Backdated entries and delayed expected payments need the last known rate
  // on or before their own date; a global row cap would evict that history.
  const rows = await sqlite.getAllAsync<{ currency: string; rate_date: string; rate_try: string }>(
    `SELECT currency, rate_date, rate_try FROM fx_rates
     WHERE user_id = ? AND deleted_at IS NULL ORDER BY rate_date DESC`,
    [userId],
  );
  if (request !== cacheRequest) return;
  rateCacheUserId = userId;
  rateCache = rows
    .map((r) => ({ currency: r.currency, rateDate: r.rate_date, rateTry: Number(r.rate_try) }))
    .filter((r) => isValidRateDate(r.rateDate) && Number.isFinite(r.rateTry) && r.rateTry > 0 && r.rateTry <= 1_000_000);
  useFxCacheVersion.setState((s) => ({ version: s.version + 1 }));
}

/** Drop in-memory rates at account boundaries and invalidate in-flight loads. */
export function clearRateCache(): void {
  cacheRequest += 1;
  rateCacheUserId = null;
  rateCache = [];
  lastEnsureAt = 0;
  useFxCacheVersion.setState((s) => ({ version: s.version + 1 }));
}

/**
 * Screen-triggered refresh: screens whose rates are stale or missing call this
 * on focus so a rate never requires an app restart to update. Session-scoped
 * (a late response can't write across accounts) and throttled, so callers can
 * invoke it freely.
 */
export function ensureFreshRates(userId: string): void {
  if (Date.now() - lastEnsureAt < 60_000) return;
  lastEnsureAt = Date.now();
  void runSyncSessionTask(userId, (signal) => refreshRates(userId, signal)).catch(() => {});
}

/** Cached rate lookup for entry forms; null when this user's cache is absent. */
export function lookupRate(userId: string, currency: string, date: ISODate = todayISO()): RateLookup | null {
  if (currency === "TRY") {
    return { rate: { currency: "TRY", rateDate: date, rateTry: 1 }, isStale: false };
  }
  if (rateCacheUserId !== userId) return null;
  return pickRate(rateCache, currency, date);
}
