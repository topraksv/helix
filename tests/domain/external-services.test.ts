import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CURRENCY_INFO,
  currencyLabel,
  FETCHED_FX_CURRENCIES,
  isSupportedCurrency,
  isValidRateDate,
  parseOpenExchangeRates,
  parseTcmbRates,
} from "../../src/domain/fx-provider";
import { MARKET_SYMBOLS } from "../../src/domain/investment-catalog";
import {
  foldForMatch,
  nameMentions,
  nameStartsWord,
  normalizeLogoDomain,
  remoteFaviconUrl,
} from "../../src/domain/logo-domain";
import {
  buildHistorySeries,
  COIN_FINE_GRAMS,
  DEALER_MARGIN_BP,
  dealerBidTry,
  deriveMarketQuotes,
  freshMarketQuote,
  historyDelta,
  historyExtent,
  liveMarketSymbol,
  MARKET_DATA_HOST,
  MARKET_PAIRS,
  MARKET_RANGES,
  marketBuyRatio,
  marketHistorySource,
  parseKlineCloses,
  parseMarketBooks,
  validBook,
  validMarketQuote,
} from "../../src/domain/market";
import { boundedScheduledNotifications, normalizeReminderDays, privateNotificationContent, uniqueNotifications } from "../../src/domain/notifications";

/**
 * The market proxy's client half.
 *
 * `viaProxy` only runs when a direct request has already failed, so the mock
 * records whether it was reached at all — which is the property that matters
 * as much as the fallback working: a device that can reach the source must
 * never pay for the hop.
 */
const proxyCalls: { name: string; body: unknown }[] = [];
let proxyAnswer: { data: unknown; error: unknown } = { data: null, error: new Error("not deployed") };
let proxyClient: "ready" | "absent" | "throws" = "ready";
vi.mock("../../src/kit/sync/supabase", () => ({
  getSupabase: () => proxyClient === "absent" ? null : ({
    functions: {
      invoke: async (name: string, options: { body: unknown }) => {
        proxyCalls.push({ name, body: options.body });
        if (proxyClient === "throws") throw new Error("offline");
        return proxyAnswer;
      },
    },
  }),
}));

const kvStore = new Map<string, string>();
vi.mock("../../src/kit/services/kv", () => ({
  kv: {
    get: async (key: string) => kvStore.get(key) ?? null,
    set: async (key: string, value: string) => void kvStore.set(key, value),
    remove: async (key: string) => void kvStore.delete(key),
  },
}));

import {
  applyQuotes,
  connectMarkets,
  disconnectMarkets,
  fetchMarketHistory,
  hydrateSnapshot,
  markMarketConnectionInterrupted,
  marketLastKnownRateTry,
  marketSellRateTry,
  marketKlineUrl,
  MARKET_TICKER_URL,
  pollMarkets,
  retryMarkets,
  suspendMarkets,
  useMarkets,
} from "../../src/services/markets";

afterEach(() => {
  proxyClient = "ready";
  disconnectMarkets();
  kvStore.clear();
  vi.useRealTimers();
});

describe("external FX provider validation", () => {
  it("keeps TCMB's declared business date and unit-adjusted selling rates", () => {
    const batch = parseTcmbRates(`<?xml version="1.0"?><Tarih_Date Tarih="14.07.2026" Date="07/14/2026">
      <Currency CurrencyCode="USD"><Unit>1</Unit><ForexSelling>40.5000</ForexSelling></Currency>
      <Currency CurrencyCode="GBP"><Unit>100</Unit><ForexSelling>5250.0000</ForexSelling></Currency>
      <Currency CurrencyCode="JPY"><Unit>100</Unit><ForexSelling>27.0000</ForexSelling></Currency>
    </Tarih_Date>`);
    // JPY is the case the `Unit` division exists for: TCMB really does quote it
    // per 100, so a parser that ignored the field would price a yen at 27 lira.
    expect(batch).toEqual({
      rateDate: "2026-07-14",
      rates: [
        { currency: "USD", rateTry: 40.5 },
        { currency: "GBP", rateTry: 52.5 },
        { currency: "JPY", rateTry: 0.27 },
      ],
    });
  });

  /**
   * Pinned so widening the picker stays a deliberate act. Every code here is
   * carried by BOTH providers, which is what keeps a phone and a browser
   * showing the same set — TCMB sends no CORS headers, so web reads only the
   * fallback.
   */
  it("offers a curated set both providers carry", () => {
    // The ordered list is pinned in the catalogue test below; the service-layer
    // `SUPPORTED_CURRENCIES` pulls React Native in, and is `["TRY", ...this]`.
    expect(FETCHED_FX_CURRENCIES).not.toContain("TRY");
  });

  /**
   * A wider currency list must not widen what counts as a LIVE rate. The market
   * socket carries two pairs; everything else has only a dated cache, and a
   * ledger-writing conversion that accepted a dated rate as live would book a
   * yesterday's number as today's.
   */
  it("keeps the live market rate to the two pairs the socket actually carries", () => {
    // Asserted on behaviour: a grep over markets.ts stops matching once Stryker instruments it.
    expect(liveMarketSymbol("USD")).toBe("USDTRY");
    expect(liveMarketSymbol("EUR")).toBe("EURTRY");
    for (const currency of FETCHED_FX_CURRENCIES) {
      if (currency === "USD" || currency === "EUR") continue;
      expect(liveMarketSymbol(currency), `${currency} has no live pair`).toBeNull();
    }
    expect(liveMarketSymbol("TRY")).toBeNull();
  });

  it("rejects undated or empty TCMB payloads instead of stamping today", () => {
    expect(() => parseTcmbRates(`<Currency CurrencyCode="USD"><ForexSelling>40</ForexSelling></Currency>`)).toThrow();
    expect(() => parseTcmbRates(`<Tarih_Date Date="02/30/2026"></Tarih_Date>`)).toThrow();
  });

  it("validates the open FX feed and stores the date IT declares", () => {
    // 2026-07-25T09:00:00Z — the moment the provider published, not the moment
    // the app happened to read it.
    const published = 1_784_970_000;
    expect(parseOpenExchangeRates({ result: "success", time_last_update_unix: published, rates: { USD: 0.025, EUR: 0.02, BAD: 10 } })).toEqual({
      rateDate: "2026-07-25",
      rates: [
        { currency: "USD", rateTry: 40 },
        { currency: "EUR", rateTry: 50 },
      ],
    });
    // A provider-reported failure, a missing timestamp and an unusable rate are
    // all refusals rather than a stamped-today guess.
    expect(() => parseOpenExchangeRates({ result: "error", time_last_update_unix: published, rates: { USD: 0.025 } })).toThrow();
    expect(() => parseOpenExchangeRates({ result: "success", rates: { USD: 0.025 } })).toThrow();
    expect(() => parseOpenExchangeRates({ result: "success", time_last_update_unix: published, rates: { USD: 0 } })).toThrow();
  });

  it("pins the complete curated currency identity catalog", () => {
    expect(FETCHED_FX_CURRENCIES).toEqual([
      "USD", "EUR", "GBP", "CHF", "JPY", "AUD", "CAD", "SEK", "NOK", "DKK", "CNY", "KRW", "RON",
      "RUB", "AED", "SAR", "AZN", "KWD", "ALL", "BGN", "GEL",
    ]);
    expect(CURRENCY_INFO).toEqual({
      TRY: { flag: "🇹🇷", name: "Türk Lirası" },
      USD: { flag: "🇺🇸", name: "Amerikan Doları" },
      EUR: { flag: "🇪🇺", name: "Euro" },
      GBP: { flag: "🇬🇧", name: "İngiliz Sterlini" },
      CHF: { flag: "🇨🇭", name: "İsviçre Frangı" },
      JPY: { flag: "🇯🇵", name: "Japon Yeni" },
      AUD: { flag: "🇦🇺", name: "Avustralya Doları" },
      CAD: { flag: "🇨🇦", name: "Kanada Doları" },
      SEK: { flag: "🇸🇪", name: "İsveç Kronu" },
      NOK: { flag: "🇳🇴", name: "Norveç Kronu" },
      DKK: { flag: "🇩🇰", name: "Danimarka Kronu" },
      CNY: { flag: "🇨🇳", name: "Çin Yuanı" },
      KRW: { flag: "🇰🇷", name: "Güney Kore Wonu" },
      RON: { flag: "🇷🇴", name: "Rumen Leyi" },
      RUB: { flag: "🇷🇺", name: "Rus Rublesi" },
      AED: { flag: "🇦🇪", name: "BAE Dirhemi" },
      SAR: { flag: "🇸🇦", name: "Suudi Riyali" },
      AZN: { flag: "🇦🇿", name: "Azerbaycan Manatı" },
      KWD: { flag: "🇰🇼", name: "Kuveyt Dinarı" },
      ALL: { flag: "🇦🇱", name: "Arnavut Leki" },
      BGN: { flag: "🇧🇬", name: "Bulgar Levası" },
      GEL: { flag: "🇬🇪", name: "Gürcistan Larisi" },
    });
    for (const currency of [...FETCHED_FX_CURRENCIES, "TRY"] as const) expect(isSupportedCurrency(currency)).toBe(true);
  });

  it("anchors provider dates and XML attributes exactly", () => {
    expect(isValidRateDate("2026-07-18")).toBe(true);
    expect(isValidRateDate("x2026-07-18")).toBe(false);
    expect(isValidRateDate("2026-07-18x")).toBe(false);
    for (const xml of [
      '<Tarih_DateX Date="07/18/2026"><Currency CurrencyCode="USD"><Unit>1</Unit><ForexSelling>40</ForexSelling></Currency></Tarih_DateX>',
      '<Tarih_Date Date="7/18/2026"><Currency CurrencyCode="USD"><Unit>1</Unit><ForexSelling>40</ForexSelling></Currency></Tarih_Date>',
      '<Tarih_Date Date="07/8/2026"><Currency CurrencyCode="USD"><Unit>1</Unit><ForexSelling>40</ForexSelling></Currency></Tarih_Date>',
      '<Tarih_Date Date="07/18/26"><Currency CurrencyCode="USD"><Unit>1</Unit><ForexSelling>40</ForexSelling></Currency></Tarih_Date>',
    ]) expect(() => parseTcmbRates(xml)).toThrow("TCMB response has no valid rate date");
    expect(parseTcmbRates('<Tarih_Date Date="07/18/2026"><Currency CurrencyCode="USD"><Unit>1</Unit><ForexSelling>40</ForexSelling></Currency></Tarih_Date>'))
      .toEqual({ rateDate: "2026-07-18", rates: [{ currency: "USD", rateTry: 40 }] });
    expect(parseTcmbRates('<Tarih_Date Tarih="18.07.2026"><Currency CurrencyCode="USD"><Unit>2</Unit><ForexSelling>80</ForexSelling></Currency></Tarih_Date>'))
      .toEqual({ rateDate: "2026-07-18", rates: [{ currency: "USD", rateTry: 40 }] });
    expect(parseTcmbRates('<Tarih_Date Source="TCMB" Date="07/18/2026"><Currency CurrencyCode="USD"><Unit>1</Unit><ForexSelling>40</ForexSelling></Currency></Tarih_Date>'))
      .toEqual({ rateDate: "2026-07-18", rates: [{ currency: "USD", rateTry: 40 }] });
    expect(parseTcmbRates('<Tarih_Date Source="TCMB" Tarih="18.07.2026"><Currency CurrencyCode="USD"><Unit>1</Unit><ForexSelling>40</ForexSelling></Currency></Tarih_Date>'))
      .toEqual({ rateDate: "2026-07-18", rates: [{ currency: "USD", rateTry: 40 }] });
    expect(parseTcmbRates('<Tarih_Date Date="07/18/2026" CurrencyCode="EUR"><Unit>1</Unit><ForexSelling>50</ForexSelling><Currency CurrencyCode="USD"><Unit>1</Unit><ForexSelling>40</ForexSelling></Currency></Tarih_Date>'))
      .toEqual({ rateDate: "2026-07-18", rates: [{ currency: "USD", rateTry: 40 }] });
    for (const xml of [
      '<Tarih_Date Date="07/18/2026"><Currency><ForexSelling>40</ForexSelling></Currency></Tarih_Date>',
      '<Tarih_Date Date="07/18/2026"><Currency Foo="bar"><ForexSelling>40</ForexSelling></Currency></Tarih_Date>',
      '<Tarih_Date Date="07/18/2026"><Currency CurrencyCode="USD"><Unit>0</Unit><ForexSelling>40</ForexSelling></Currency></Tarih_Date>',
      '<Tarih_Date Date="07/18/2026"><Currency CurrencyCode="USD"><Unit>-100</Unit><ForexSelling>40</ForexSelling></Currency></Tarih_Date>',
      '<Tarih_Date Date="07/18/2026"><Currency CurrencyCode="USD"><Unit>1</Unit></Currency></Tarih_Date>',
      '<Tarih_Date Date="07/18/2026"><Currency CurrencyCode="USD"><Unit>1</Unit><ForexSelling>1000001</ForexSelling></Currency></Tarih_Date>',
    ]) expect(() => parseTcmbRates(xml)).toThrow("TCMB response has no supported rates");
    expect(parseTcmbRates('<Tarih_Date Date="07/18/2026"><Currency CurrencyCode="USD"><Unit>1</Unit><ForexSelling>1000000</ForexSelling></Currency></Tarih_Date>'))
      .toEqual({ rateDate: "2026-07-18", rates: [{ currency: "USD", rateTry: 1_000_000 }] });
  });

  it("rejects a decimal TCMB Unit instead of treating it as the implicit unit", () => {
    expect(() => parseTcmbRates(
      '<Tarih_Date Date="07/18/2026"><Currency CurrencyCode="USD"><Unit>1.5</Unit><ForexSelling>60</ForexSelling></Currency></Tarih_Date>',
    )).toThrow("TCMB response has no supported rates");
  });

  /**
   * A missing `<Unit>` is refused for the same reason a malformed one is.
   * TCMB quotes JPY, KRW and RUB per hundred, and all three are fetched, so
   * reading an absent element as "one" is not a harmless default — it is a
   * hundredfold error on the currencies most likely to carry the element that
   * went missing.
   */
  it("refuses a currency block that declares no unit at all", () => {
    expect(() => parseTcmbRates(
      '<Tarih_Date Date="07/18/2026"><Currency CurrencyCode="JPY"><ForexSelling>60</ForexSelling></Currency></Tarih_Date>',
    )).toThrow("TCMB response has no supported rates");
  });

  it("enforces quote boundaries rather than accepting zero or over-limit rates", () => {
    const published = 1_784_332_800;
    const batch = (rate: number) => parseOpenExchangeRates({ result: "success", time_last_update_unix: published, rates: { USD: rate } });
    expect(batch(0.000001).rates).toEqual([{ currency: "USD", rateTry: 1_000_000 }]);
    expect(() => batch(0)).toThrow("FX response has no supported rates");
    expect(() => batch(0.0000009)).toThrow("FX response has no supported rates");
    expect(() => parseOpenExchangeRates({ result: "success", time_last_update_unix: 0, rates: { USD: 0.025 } })).toThrow("Invalid FX response");
    for (const invalidPublished of [null, "1", Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      expect(() => parseOpenExchangeRates({ result: "success", time_last_update_unix: invalidPublished, rates: { USD: 0.025 } }))
        .toThrow("Invalid FX response");
    }
    for (const rates of [null, [], "rates"]) {
      expect(() => parseOpenExchangeRates({ result: "success", time_last_update_unix: published, rates }))
        .toThrow("Invalid FX response");
    }
    for (const rate of ["0.025", Number.NaN, Number.POSITIVE_INFINITY, -1, 0]) {
      expect(() => parseOpenExchangeRates({ result: "success", time_last_update_unix: published, rates: { USD: rate } }))
        .toThrow("FX response has no supported rates");
    }
    expect(() => batch(Number.MIN_VALUE)).toThrow("FX response has no supported rates");
    expect(isSupportedCurrency("toString")).toBe(false);
    expect(isSupportedCurrency({ toString: () => "TRY" })).toBe(false);
    expect(() => parseOpenExchangeRates({ result: "failure" })).toThrow("FX provider reported a failure");
  });

  it("accepts only real provider calendar dates in the supported era", () => {
    expect(isValidRateDate("2000-02-29")).toBe(true);
    expect(isValidRateDate("2200-12-31")).toBe(true);
    for (const invalid of ["1999-12-31", "2201-01-01", "2026-00-01", "2026-13-01", "2026-02-29", "2026-01-00"]) {
      expect(isValidRateDate(invalid), invalid).toBe(false);
    }
  });

  it("parses the Turkish TCMB date and discards unsupported or invalid quotes", () => {
    const batch = parseTcmbRates(`
      <Tarih_Date Tarih="18.07.2026">
        <Currency CurrencyCode="USD"><Unit>1</Unit><ForexSelling>40.5</ForexSelling></Currency>
        <Currency CurrencyCode="EUR"><Unit>0</Unit><ForexSelling>47</ForexSelling></Currency>
        <Currency CurrencyCode="GBP"><Unit>1</Unit><ForexSelling>0</ForexSelling></Currency>
        <Currency CurrencyCode="XXX"><Unit>1</Unit><ForexSelling>10</ForexSelling></Currency>
      </Tarih_Date>
    `);
    expect(batch).toEqual({ rateDate: "2026-07-18", rates: [{ currency: "USD", rateTry: 40.5 }] });
  });

  it("rejects malformed open-feed containers and ignores bad quotes beside a valid one", () => {
    for (const invalid of [null, [], "success", { result: "success", time_last_update_unix: 1, rates: [] }]) {
      expect(() => parseOpenExchangeRates(invalid), JSON.stringify(invalid)).toThrow("Invalid FX response");
    }
    expect(parseOpenExchangeRates({
      result: "success",
      time_last_update_unix: 1_784_332_800,
      rates: { USD: 0.025, EUR: Number.NaN, GBP: -1, CHF: "0.02" },
    }).rates).toEqual([{ currency: "USD", rateTry: 40 }]);
    expect(isSupportedCurrency("TRY")).toBe(true);
    expect(isSupportedCurrency("USD")).toBe(true);
    expect(isSupportedCurrency("BTC")).toBe(false);
    expect(isSupportedCurrency(null)).toBe(false);
  });
});

/**
 * A currency is named the same way everywhere, which is the rule the
 * transaction form broke: flags on its picker chips, "₺ TRY" hard-coded on the
 * row above them.
 */
describe("how a currency names itself", () => {
  it("puts the flag in front of the code for every currency it offers", () => {
    for (const code of [...FETCHED_FX_CURRENCIES, "TRY"] as const) {
      expect(currencyLabel(code), code).toBe(`${CURRENCY_INFO[code].flag} ${code}`);
    }
  });

  it("falls back to the bare code rather than to a blank", () => {
    // A code the table has not met still has to name itself: a leading space
    // or an empty chip would be worse than no flag.
    expect(currencyLabel("XDR")).toBe("XDR");
    expect(currencyLabel("")).toBe("");
  });
});

describe("remote logo boundary", () => {
  it("normalizes public hostnames and encodes the favicon query", () => {
    expect(normalizeLogoDomain("https://WWW.Netflix.com/account")).toBe("www.netflix.com");
    expect(remoteFaviconUrl("netflix.com")).toBe("https://www.google.com/s2/favicons?domain=netflix.com&sz=256");
  });

  it("rejects credentials, ports and local, IP or reserved targets", () => {
    for (const value of [
      "user:pass@example.com",
      "localhost",
      "127.0.0.1",
      "service.local",
      "corp.internal",
      "example.test",
      "example.invalid",
      "example.com:8080",
    ]) {
      expect(normalizeLogoDomain(value)).toBeNull();
    }
  });

  it("pins Turkish folding and public-host validation details", () => {
    expect(foldForMatch("ıİşŞğĞüÜöÖçÇ")).toBe("iissgguuoocc");
    expect(normalizeLogoDomain("example.com")).toBe("example.com");
    expect(normalizeLogoDomain("127.0.0.1.example.com")).toBe("127.0.0.1.example.com");
    expect(normalizeLogoDomain("127.0.0.1")).toBeNull();
    expect(normalizeLogoDomain("example.com.attacker")).toBe("example.com.attacker");
    expect(normalizeLogoDomain(" example.com ")).toBe("example.com");
    expect(normalizeLogoDomain("https://:password@example.com")).toBeNull();
    expect(normalizeLogoDomain("local")).toBeNull();
    expect(normalizeLogoDomain("example")).toBeNull();
    expect(normalizeLogoDomain("x.local")).toBeNull();
    expect(normalizeLogoDomain("11.22.33.x")).toBe("11.22.33.x");
    expect(normalizeLogoDomain("11.22.33.44")).toBeNull();
    const maxHost = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
    expect(maxHost).toHaveLength(253);
    expect(normalizeLogoDomain(maxHost)).toBe(maxHost);
    const oversizedHost = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(62)}`;
    expect(oversizedHost).toHaveLength(254);
    expect(normalizeLogoDomain(oversizedHost)).toBeNull();
    expect(normalizeLogoDomain("h2://example.com")).toBe("example.com");
    const exactRawLimit = `https://example.com/${"a".repeat(492)}`;
    expect(exactRawLimit).toHaveLength(512);
    expect(normalizeLogoDomain(exactRawLimit)).toBe("example.com");
    expect(normalizeLogoDomain(`${exactRawLimit}a`)).toBeNull();
  });

  it("folds Turkish text and matches only complete words", () => {
    // Without folding, `/internet/i` misses "İnternet": İ upper-cases to itself.
    expect(foldForMatch("  İŞ GÜÇ  ")).toBe("is guc");
    expect(foldForMatch("İGDAŞ Doğalgaz")).toBe("igdas dogalgaz");
    expect(nameMentions("İnternet aboneliği", "internet")).toBe(true);
    expect(nameMentions("Ailem için Netflix", "netflix")).toBe(true);
    expect(nameMentions("Ev interneti", "internet")).toBe(false);
    expect(nameMentions("Maximum kart", "max")).toBe(false);
    expect(nameMentions("İSKİ faturası", "iski")).toBe(true);
    expect(nameMentions("Netflix", "net")).toBe(false);
    expect(nameMentions("Netflix", "flix")).toBe(false);
    expect(nameMentions("Netflix", "")).toBe(false);
    expect(nameMentions("Müzik", "video")).toBe(false);
    expect(nameMentions("", "")).toBe(false);
    expect(nameMentions("", "video")).toBe(false);
  });

  it("rejects absent, oversized, malformed, and invalid-label favicon domains", () => {
    expect(normalizeLogoDomain(undefined)).toBeNull();
    expect(normalizeLogoDomain("x".repeat(513))).toBeNull();
    expect(normalizeLogoDomain("https://bad_label.example.com")).toBeNull();
    expect(normalizeLogoDomain("https://-bad.example.com")).toBeNull();
    expect(normalizeLogoDomain("https://example.com:444")).toBeNull();
    expect(normalizeLogoDomain("://not a url")).toBeNull();
    expect(remoteFaviconUrl("localhost")).toBeNull();
  });

  /**
   * The scheme test is ANCHORED, and an anchor is invisible until something
   * matches in the wrong place.
   *
   * The IP test is anchored too, but nothing can reach past it: WHATWG parses
   * any host whose last label is numeric as IPv4, so `a1.2.3.4` is refused by
   * `new URL` before the pattern is ever consulted. That anchor cannot be
   * demonstrated from the outside, and a test that pretended otherwise would
   * be asserting the parser rather than this guard.
   */
  it("looks for a scheme only where a scheme can be", () => {
    // "://" inside a path does not make the string a URL of its own. Read
    // unanchored, the value is handed to `new URL` unprefixed, which throws,
    // and a perfectly good domain resolves to nothing.
    expect(normalizeLogoDomain("example.com/a://b")).toBe("example.com");
    expect(normalizeLogoDomain("1.2.3.4")).toBeNull();
    expect(normalizeLogoDomain("https://1.2.3.4")).toBeNull();
  });
});

describe("live market freshness", () => {
  it("keeps USD and EUR in the visible live-market contract", () => {
    expect(MARKET_SYMBOLS.map(({ code }) => code)).toEqual([
      "ALTIN",
      "CEYREK_YENI",
      // The provider's full coin. `TEK` and `ATA` are separate quotes, so
      // dropping either one silently removes a coin the owner tracks.
      "TEK_YENI",
      "ATA_YENI",
      "USDTRY",
      "EURTRY",
    ]);
  });

  it("accepts only finite positive two-sided quotes", () => {
    expect(validMarketQuote("40.2", 40.5)).toBe(true);
    expect(validMarketQuote("NaN", 40.5)).toBe(false);
    expect(validMarketQuote(40, 0)).toBe(false);
    expect(validMarketQuote(40, 1_000_001)).toBe(false);
  });

  it("never treats future or expired receipt timestamps as fresh", () => {
    expect(freshMarketQuote(1_000, 1_500, 600)).toBe(true);
    expect(freshMarketQuote(1_000, 1_601, 600)).toBe(false);
    expect(freshMarketQuote(2_000, 1_500, 600)).toBe(false);
  });

  it("accepts both exact market ceilings and exact freshness age", () => {
    expect(validMarketQuote(1_000_000, 1_000_000)).toBe(true);
    expect(validMarketQuote(1_000_001, 1)).toBe(false);
    expect(validMarketQuote(1, 1_000_001)).toBe(false);
    expect(validMarketQuote(Number.POSITIVE_INFINITY, 1)).toBe(false);
    expect(validMarketQuote(-1, 1)).toBe(false);
    expect(validMarketQuote(0, 1)).toBe(false);
    expect(freshMarketQuote(1_000, 1_600, 600)).toBe(true);
    expect(freshMarketQuote(1_000, 1_601, 600)).toBe(false);
  });
});

/**
 * The prices are DERIVED now, not read off a dealer's socket, so the
 * arithmetic is the contract. Everything below is what stands between three
 * public order books and the six numbers on the Summary card.
 */
describe("deriving market prices from order books", () => {
  const books = {
    goldTry: { bid: 311_035, ask: 311_346.035 },
    usdTry: { bid: 40, ask: 40.5 },
    eurUsd: { bid: 1.1, ask: 1.2 },
  };
  const bySymbol = (payload: unknown) => parseMarketBooks(payload);

  it("refuses a book whose ask sits below its bid", () => {
    // A crossed book is not a tight spread, it is a broken read — and it would
    // print a selling price below the buying price next to it.
    expect(validBook({ bid: 40, ask: 41 })).toBe(true);
    expect(validBook({ bid: 40, ask: 40 })).toBe(true);
    expect(validBook({ bid: 41, ask: 40 })).toBe(false);
    expect(validBook({ bid: 0, ask: 41 })).toBe(false);
    expect(validBook({ bid: Number.NaN, ask: 41 })).toBe(false);
    expect(validBook({ bid: 40, ask: Number.POSITIVE_INFINITY })).toBe(false);
  });

  it("leaves an ounce the room its own unit needs", () => {
    // A book quotes a TROY OUNCE. Gold stood at 213_855 lira an ounce when this
    // was written, so a ceiling sized for a GRAM would have gone dark on a
    // price that was merely high — a currency that has halved more than once in
    // a decade reaches a million.
    expect(validBook({ bid: 213_855, ask: 213_900 })).toBe(true);
    expect(validBook({ bid: 5_000_000, ask: 5_000_100 })).toBe(true);
    expect(validBook({ bid: 100_000_000, ask: 100_000_000 })).toBe(true);
    expect(validBook({ bid: 100_000_000, ask: 100_000_001 })).toBe(false);
  });

  it("still refuses a gram, a coin or a rate that has left the plausible", () => {
    // The per-quote ceiling is the narrow one, and it is what the card shows.
    const absurd = { ...books, goldTry: { bid: 40_000_000, ask: 40_000_100 } };
    const codes = deriveMarketQuotes(absurd).map((quote) => quote.code);
    expect(codes).not.toContain("ALTIN");
    expect(codes).toContain("USDTRY");
  });

  it("reads the three books it needs out of the exchange response", () => {
    const parsed = bySymbol([
      { symbol: "USDTTRY", bidPrice: "40", askPrice: "40.5" },
      { symbol: "EURUSDT", bidPrice: "1.1", askPrice: "1.2" },
      { symbol: "PAXGTRY", bidPrice: "311035", askPrice: "311346.035" },
    ]);
    expect(parsed).toEqual(books);
  });

  it("returns nothing at all when any one of them is missing", () => {
    // Half a card of live prices beside half a card of silently stale ones is
    // worse than a card that says it has nothing.
    const gold = { symbol: "PAXGTRY", bidPrice: "311035", askPrice: "311346.035" };
    const usd = { symbol: "USDTTRY", bidPrice: "40", askPrice: "40.5" };
    const eur = { symbol: "EURUSDT", bidPrice: "1.1", askPrice: "1.2" };
    expect(bySymbol([usd, eur])).toBeNull();
    expect(bySymbol([gold, eur])).toBeNull();
    expect(bySymbol([gold, usd])).toBeNull();
    expect(bySymbol([gold, usd, eur])).not.toBeNull();
  });

  it("refuses anything that is not a list of quoted symbols", () => {
    expect(bySymbol(null)).toBeNull();
    expect(bySymbol({ PAXGTRY: { bidPrice: "1", askPrice: "2" } })).toBeNull();
    expect(bySymbol("[]")).toBeNull();
    expect(bySymbol([])).toBeNull();
  });

  it("skips entries it cannot read instead of failing on them", () => {
    const good = [
      { symbol: "PAXGTRY", bidPrice: "311035", askPrice: "311346.035" },
      { symbol: "USDTTRY", bidPrice: "40", askPrice: "40.5" },
      { symbol: "EURUSDT", bidPrice: "1.1", askPrice: "1.2" },
    ];
    // A null entry is the one that would throw if it reached a property read,
    // and a response is a stranger's JSON: it can hold anything.
    expect(bySymbol(["nonsense", null, undefined, 7, { bidPrice: "1", askPrice: "2" }, ...good])).toEqual(books);
    // A crossed or unreadable book for a symbol we need is the same as no book.
    expect(bySymbol([{ symbol: "PAXGTRY", bidPrice: "9", askPrice: "1" }, good[1], good[2]])).toBeNull();
  });

  it("turns one troy ounce in lira into one gram in lira", () => {
    const quotes = deriveMarketQuotes(books);
    const gram = quotes.find((quote) => quote.code === "ALTIN");
    expect(gram?.sellTry).toBeCloseTo(10_010, 6);
    // The buying side is the selling side less the dealer margin, never the
    // exchange's own bid: an order book's two sides are within a rounding of
    // each other, which said the owner could sell gold at what they paid.
    expect(gram?.buyTry).toBeCloseTo(dealerBidTry(10_010, DEALER_MARGIN_BP.metal), 6);
    expect(gram!.buyTry).toBeLessThan(gram!.sellTry);
  });

  it("keeps the dealer margin a proportion of what is being asked", () => {
    expect(dealerBidTry(100, 0)).toBe(100);
    expect(dealerBidTry(100, 100)).toBeCloseTo(99, 9);
    expect(dealerBidTry(200, 40)).toBeCloseTo(199.2, 9);
    // Gold is bought and sold across a far wider counter than currency is, and
    // the euro across a wider one than the dollar — it reaches lira through
    // two legs, which is also how its ask is composed.
    expect(DEALER_MARGIN_BP.metal).toBeGreaterThan(DEALER_MARGIN_BP.eur);
    expect(DEALER_MARGIN_BP.eur).toBeGreaterThan(DEALER_MARGIN_BP.usd);
    expect(DEALER_MARGIN_BP.usd).toBeGreaterThan(0);
  });

  it("prices each coin at the fine gold it legally contains", () => {
    const quotes = deriveMarketQuotes(books);
    const at = (code: string) => quotes.find((quote) => quote.code === code);
    // Each coin carries its own premium over its gold on both sides.
    expect(at("CEYREK_YENI")?.sellTry).toBeCloseTo(10_010 * COIN_FINE_GRAMS.CEYREK_YENI! * 1.016, 6);
    expect(at("TEK_YENI")?.sellTry).toBeCloseTo(10_010 * COIN_FINE_GRAMS.TEK_YENI! * 1.012, 6);
    expect(at("ATA_YENI")?.sellTry).toBeCloseTo(10_010 * COIN_FINE_GRAMS.ATA_YENI! * 1.0079, 6);
    expect(at("CEYREK_YENI")?.buyTry).toBeCloseTo(10_010 * COIN_FINE_GRAMS.CEYREK_YENI! * 1.0073, 6);
    expect(at("TEK_YENI")?.buyTry).toBeCloseTo(10_010 * COIN_FINE_GRAMS.TEK_YENI! * 1.0073, 6);
    expect(at("ATA_YENI")?.buyTry).toBeCloseTo(10_010 * COIN_FINE_GRAMS.ATA_YENI! * 1.0034, 6);
    // Smaller coin, less gold: the ordering is the specification, not a detail.
    expect(COIN_FINE_GRAMS.CEYREK_YENI!).toBeLessThan(COIN_FINE_GRAMS.TEK_YENI!);
    expect(COIN_FINE_GRAMS.TEK_YENI!).toBeLessThan(COIN_FINE_GRAMS.ATA_YENI!);
  });

  it("crosses the euro through both legs of the selling side", () => {
    // Buying euros with lira crosses two asks, so that is the rate quoted; the
    // buying side is that rate less the dealer margin. Averaging the pair
    // first would quote a rate nobody could trade at.
    const quotes = deriveMarketQuotes(books);
    const eur = quotes.find((quote) => quote.code === "EURTRY");
    expect(eur?.sellTry).toBeCloseTo(1.2 * 40.5, 9);
    expect(eur?.buyTry).toBeCloseTo(dealerBidTry(1.2 * 40.5, DEALER_MARGIN_BP.eur), 9);
    const usd = quotes.find((quote) => quote.code === "USDTRY");
    expect(usd?.sellTry).toBe(40.5);
    expect(usd?.buyTry).toBeCloseTo(dealerBidTry(40.5, DEALER_MARGIN_BP.usd), 9);
  });

  it("produces exactly the symbols the card is built to show", () => {
    // The catalog decides which tiles exist and this decides which have prices.
    // They are two lists in two files, so they are checked against each other.
    const derived = deriveMarketQuotes(books).map((quote) => quote.code).sort();
    expect(derived).toEqual(MARKET_SYMBOLS.map(({ code }) => code).sort());
  });

  it("drops a derived price that lands outside what a quote may be", () => {
    // An ounce priced in the tens of millions makes a gram that still passes,
    // but a coin made of it does not. Whatever survives the arithmetic is
    // checked again, because the arithmetic is what can carry a bad book past
    // the first check.
    const absurd = { ...books, goldTry: { bid: 4_000_000, ask: 5_000_000 } };
    const codes = deriveMarketQuotes(absurd).map((quote) => quote.code);
    expect(codes).not.toContain("TEK_YENI");
    expect(codes).toContain("USDTRY");
  });
});

describe("the past of one instrument", () => {
  it("builds every tile's history from the same books as its price", () => {
    expect(marketHistorySource("USDTRY")).toEqual({ symbols: ["USDTTRY"], factor: 1 });
    // The euro has no lira book of its own, so it is one book times the other.
    expect(marketHistorySource("EURTRY")).toEqual({ symbols: ["EURUSDT", "USDTTRY"], factor: 1 });
    expect(marketHistorySource("ALTIN")).toEqual({ symbols: ["PAXGTRY"], factor: 1 / 31.1035 });
    expect(marketHistorySource("ATA_YENI")).toEqual({
      symbols: ["PAXGTRY"],
      factor: COIN_FINE_GRAMS.ATA_YENI! * 1.0079 / 31.1035,
    });
    expect(marketHistorySource("BITCOIN")).toBeNull();
  });

  it("draws the buying line at the ratio the live tile buys at", () => {
    const quotes = deriveMarketQuotes({
      goldTry: { bid: 311_000, ask: 311_035 },
      usdTry: { bid: 41.9, ask: 42 },
      eurUsd: { bid: 1.15, ask: 1.16 },
    });
    expect(quotes).toHaveLength(MARKET_SYMBOLS.length);
    for (const quote of quotes) expect(marketBuyRatio(quote.code), quote.code).toBeCloseTo(quote.buyTry / quote.sellTry, 12);
    expect(marketBuyRatio("ALTIN")).toBeCloseTo(0.9894, 12);
    expect(marketBuyRatio("BITCOIN")).toBeNull();
  });

  it("covers every tile the card can open", () => {
    // A tile that routes to a chart with no source behind it is a dead end.
    for (const { code } of MARKET_SYMBOLS) expect(marketHistorySource(code)).not.toBeNull();
  });

  it("offers four ranges, each bounded by its own request", () => {
    const ranges = Object.values(MARKET_RANGES);
    expect(Object.keys(MARKET_RANGES)).toEqual(["day", "week", "month", "year"]);
    // The count IS the request bound: nothing here can ask for the exchange's
    // thousand-candle maximum by accident.
    for (const range of ranges) expect(range.limit).toBeLessThanOrEqual(60);
    // The candle sizes themselves, because they are what the request asks for:
    // an empty interval is a rejected request, and a wrong one is a chart that
    // silently covers a different span than its own label claims.
    expect(ranges.map((range) => range.interval)).toEqual(["1h", "4h", "1d", "1w"]);
  });

  it("reads candle closes and refuses anything that is not one", () => {
    const closes = parseKlineCloses([
      [1_000, "1", "2", "0.5", "1.5"],
      [2_000, "1", "2", "0.5", "1.75"],
    ]);
    expect(closes && [...closes.entries()]).toEqual([[1_000, 1.5], [2_000, 1.75]]);
    expect(parseKlineCloses("nope")).toBeNull();
    expect(parseKlineCloses(null)).toBeNull();
    expect(parseKlineCloses({ candles: [] })).toBeNull();
    expect(parseKlineCloses([])).toBeNull();
    // A string is indexable, so without the shape check "12345" would read as a
    // candle opening at 1 and closing at 5.
    expect(parseKlineCloses(["12345"])).toBeNull();
    // Every unusable candle drops out; a response of nothing but rubbish is
    // no history at all rather than an empty chart claiming to be one.
    expect(parseKlineCloses(["x", [null, "1", "2", "3", "4"], [1_000, "1", "2", "3", "0"]])).toBeNull();
    const partial = parseKlineCloses([[0, "1", "2", "3", "4"], [3_000, "1", "2", "3", "9"]]);
    expect(partial && [...partial.keys()]).toEqual([3_000]);
  });

  it("scales one series and crosses two, keeping only paired moments", () => {
    const ounce = new Map([[2_000, 62.207], [1_000, 31.1035]]);
    const single = buildHistorySeries([ounce], 1 / 31.1035);
    // Sorted by time whatever order the exchange sent them in.
    expect(single.map((point) => point.at)).toEqual([1_000, 2_000]);
    expect(single[0]!.valueTry).toBeCloseTo(1, 9);
    expect(single[1]!.valueTry).toBeCloseTo(2, 9);

    const eurUsd = new Map([[1_000, 1.1], [2_000, 1.2]]);
    const usdTry = new Map([[1_000, 40], [3_000, 41]]);
    const crossed = buildHistorySeries([eurUsd, usdTry], 1);
    // 2_000 has no dollar candle to cross against, so it is dropped rather than
    // paired with a price from another hour — a number that was never true.
    expect(crossed).toEqual([{ at: 1_000, valueTry: 44 }]);
    expect(buildHistorySeries([], 1)).toEqual([]);
  });

  it("says what a range moved in lira as well as per cent", () => {
    // A percentage answers "how much" and not "how much money", and on an
    // instrument priced in the tens of thousands those are different
    // questions. Both come off the same two endpoints, so they cannot
    // disagree about which points they read.
    expect(historyDelta([{ at: 1, valueTry: 100 }, { at: 2, valueTry: 110 }]))
      .toEqual({ absoluteTry: 10, ratio: expect.closeTo(0.1, 9) });
    expect(historyDelta([{ at: 1, valueTry: 100 }, { at: 2, valueTry: 90 }]))
      .toEqual({ absoluteTry: -10, ratio: expect.closeTo(-0.1, 9) });
    expect(historyDelta([{ at: 1, valueTry: 100 }])).toBeNull();
    expect(historyDelta([])).toBeNull();
    // A zero opening price has no ratio, so there is no delta to report.
    expect(historyDelta([{ at: 1, valueTry: 0 }, { at: 2, valueTry: 90 }])).toBeNull();
  });

  it("reads the floor and ceiling from every point, not from the ends", () => {
    // A month that opened and closed at the same price still has a low and a
    // high, and those are what say whether today's figure is high.
    const points = [
      { at: 1, valueTry: 100 },
      { at: 2, valueTry: 140 },
      { at: 3, valueTry: 80 },
      { at: 4, valueTry: 100 },
    ];
    expect(historyExtent(points)).toEqual({ low: 80, high: 140 });
    expect(historyExtent([{ at: 1, valueTry: 42 }])).toEqual({ low: 42, high: 42 });
    expect(historyExtent([])).toBeNull();
  });;

  it("asks the exchange for one symbol's candles over the chosen range", () => {
    const url = new URL(marketKlineUrl("PAXGTRY", "1d", 30));
    expect(url.hostname).toBe(MARKET_DATA_HOST);
    expect(url.pathname).toBe("/api/v3/klines");
    expect(url.searchParams.get("symbol")).toBe("PAXGTRY");
    expect(url.searchParams.get("interval")).toBe("1d");
    expect(url.searchParams.get("limit")).toBe("30");
  });
});

describe("reading the books over the network", () => {
  const bookTicker = [
    { symbol: "PAXGTRY", bidPrice: "311035", askPrice: "311346.035" },
    { symbol: "USDTTRY", bidPrice: "40", askPrice: "40.5" },
    { symbol: "EURUSDT", bidPrice: "1.1", askPrice: "1.2" },
  ];
  const respond = (body: unknown, ok = true) =>
    vi.fn(async () => ({ ok, status: ok ? 200 : 503, json: async () => body }) as unknown as Response);

  const withFetch = (impl: ReturnType<typeof respond>) => {
    vi.stubGlobal("fetch", impl);
    return impl;
  };

  it("asks the proxy only after the direct request has failed", async () => {
    proxyCalls.length = 0;
    proxyAnswer = { data: bookTicker, error: null };
    // A direct answer: the hop must not happen at all.
    withFetch(respond(bookTicker));
    await pollMarkets();
    expect(proxyCalls, "a reachable source never pays for the proxy").toEqual([]);
    expect(useMarkets.getState().status).toBe("live");

    // Now the source is unreachable, which is the owner's own case: two
    // devices, two connections, a name that does not resolve.
    disconnectMarkets();
    proxyCalls.length = 0;
    withFetch(respond(null, false));
    await pollMarkets();
    expect(proxyCalls.map((call) => call.name)).toEqual(["market-proxy"]);
    expect(proxyCalls[0]!.body).toEqual({ kind: "ticker" });
    expect(useMarkets.getState().status, "and the quotes arrive anyway").toBe("live");
  });

  it("asks the proxy for candles too, naming the symbol and interval it wants", async () => {
    proxyCalls.length = 0;
    proxyAnswer = { data: [[1, "1", "1", "1", "40", "1", 2, "1", 1, "1", "1", "0"]], error: null };
    withFetch(respond(null, false));
    const points = await fetchMarketHistory("USDTRY", "month");
    expect(points, "a chart the direct request could not draw").not.toBeNull();
    expect(proxyCalls[0]!.body).toEqual({ kind: "klines", symbol: "USDTTRY", interval: "1d", limit: 30 });
  });

  it("fails exactly as before when the proxy is not deployed", async () => {
    proxyCalls.length = 0;
    proxyAnswer = { data: null, error: new Error("Function not found") };
    withFetch(respond(null, false));
    expect(await fetchMarketHistory("USDTRY", "month"), "no history, and no exception").toBeNull();
    disconnectMarkets();
    await pollMarkets();
    expect(useMarkets.getState().status, "the same offline state the app already had").not.toBe("live");
  });

  it("reads an unconfigured or throwing proxy as no answer", async () => {
    withFetch(respond(null, false));
    for (const client of ["absent", "throws"] as const) {
      proxyClient = client;
      proxyCalls.length = 0;
      disconnectMarkets();
      await pollMarkets();
      expect(useMarkets.getState().status, client).toBe("error");
      expect(await fetchMarketHistory("USDTRY", "month"), client).toBeNull();
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("turns one response into the whole card", async () => {
    withFetch(respond(bookTicker));
    useMarkets.setState({ prices: {}, status: "connecting", lastEventAt: null });
    await pollMarkets();
    const state = useMarkets.getState();
    expect(state.status).toBe("live");
    expect(Object.keys(state.prices).sort()).toEqual(MARKET_SYMBOLS.map(({ code }) => code).sort());
    expect(state.prices.ALTIN?.sellTry).toBeCloseTo(10_010, 6);
  });

  it("treats a refusal, a broken payload and a dead network the same way", async () => {
    // All three mean the same thing to the card: the last known prices stay up
    // and stop being called live. Telling them apart would be a distinction
    // with nothing behind it.
    for (const failing of [respond(bookTicker, false), respond([{ symbol: "PAXGTRY", bidPrice: "1", askPrice: "2" }]), vi.fn(async () => { throw new Error("offline"); })]) {
      useMarkets.setState({
        status: "live",
        prices: { ALTIN: { code: "ALTIN", buyTry: 1, sellTry: 2, direction: "", at: "", receivedAt: 1 } },
        lastEventAt: 1,
      });
      withFetch(failing as ReturnType<typeof respond>);
      await pollMarkets();
      expect(useMarkets.getState().status).toBe("stale");
      expect(useMarkets.getState().prices.ALTIN?.sellTry).toBe(2);
    }
  });

  it("throws away a response that outlived the feed it was asked for", async () => {
    // Sign out mid-request and the reply still arrives. Applying it would put
    // prices back on a card the app has already torn down.
    let release!: (value: unknown) => void;
    const gate = new Promise((resolve) => { release = resolve; });
    withFetch(vi.fn(async () => {
      await gate;
      return { ok: true, status: 200, json: async () => bookTicker } as unknown as Response;
    }) as ReturnType<typeof respond>);
    useMarkets.setState({ prices: {}, status: "connecting", lastEventAt: null });
    const inFlight = pollMarkets();
    disconnectMarkets();
    release(null);
    await inFlight;
    expect(useMarkets.getState()).toMatchObject({ prices: {}, status: "idle" });

    // A failure that arrives after the teardown is just as stale as a success.
    proxyAnswer = { data: null, error: new Error("not deployed") };
    let fail!: () => void;
    const refused = new Promise((_, reject) => { fail = () => reject(new Error("offline")); });
    withFetch(vi.fn(() => refused) as unknown as ReturnType<typeof respond>);
    const failing = pollMarkets();
    disconnectMarkets();
    fail();
    await failing;
    expect(useMarkets.getState().status).toBe("idle");
  });

  it("keeps a feed that resumes inside the grace period", async () => {
    vi.useFakeTimers();
    withFetch(respond(bookTicker));
    connectMarkets();
    await vi.advanceTimersByTimeAsync(0);
    suspendMarkets(1_200);
    connectMarkets();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(useMarkets.getState().status).toBe("live");
  });

  it("starts one poll loop and keeps reading on the interval", async () => {
    vi.useFakeTimers();
    const fetcher = withFetch(respond(bookTicker));
    connectMarkets();
    connectMarkets(); // idempotent: a second caller must not start a second loop
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    disconnectMarkets();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("reads again on request without starting a second loop", async () => {
    vi.useFakeTimers();
    const fetcher = withFetch(respond(bookTicker));
    // Nothing running yet: the request has to start the loop.
    retryMarkets();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    // Already running: read now, but do not stack a second interval on top.
    retryMarkets();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("fetches a chart from one book, or from two crossed together", async () => {
    const candles = (closes: [number, string][]) => closes.map(([at, close]) => [at, "0", "0", "0", close]);
    const gold = withFetch(respond(candles([[1_000, "31103.5"], [2_000, "62207"]])));
    const gram = await fetchMarketHistory("ALTIN", "month");
    expect(gold).toHaveBeenCalledTimes(1);
    expect(gram?.map((point) => Math.round(point.valueTry))).toEqual([1_000, 2_000]);

    // The euro needs both books, so it makes both requests and pairs them.
    const both = vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => candles(url.includes("EURUSDT") ? [[1_000, "1.1"]] : [[1_000, "40"]]),
    }) as unknown as Response);
    vi.stubGlobal("fetch", both);
    expect(await fetchMarketHistory("EURTRY", "day")).toEqual([{ at: 1_000, valueTry: 44 }]);
    expect(both).toHaveBeenCalledTimes(2);
  });

  it("has no chart to offer rather than an empty one", async () => {
    withFetch(respond([]));
    // An instrument with no book behind it never reaches the network at all.
    expect(await fetchMarketHistory("BITCOIN", "day")).toBeNull();
    // A response with nothing usable in it is no history, not a flat line.
    expect(await fetchMarketHistory("ALTIN", "day")).toBeNull();
    // Two books that never share a moment cross into no points at all.
    vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => [[url.includes("EURUSDT") ? 1_000 : 2_000, "0", "0", "0", "1.1"]],
    }) as unknown as Response));
    expect(await fetchMarketHistory("EURTRY", "day")).toBeNull();
    withFetch(respond([], false));
    expect(await fetchMarketHistory("ALTIN", "week")).toBeNull();
  });

  it("gives up on a source that never answers, and on a snapshot the store refuses", async () => {
    vi.useFakeTimers();
    proxyAnswer = { data: null, error: new Error("not deployed") };
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))))));
    const [poll, history] = [pollMarkets(), fetchMarketHistory("ALTIN", "day")];
    await vi.advanceTimersByTimeAsync(8_000);
    await poll;
    expect(await history).toBeNull();
    expect(useMarkets.getState().status).not.toBe("live");
    vi.spyOn(kvStore, "set").mockImplementationOnce(() => { throw new Error("full"); });
    applyQuotes(deriveMarketQuotes({ goldTry: { bid: 311_000, ask: 311_035 }, usdTry: { bid: 41.9, ask: 42 }, eurUsd: { bid: 1.15, ask: 1.16 } }), Date.now() + 60_000);
    expect(useMarkets.getState().status).toBe("live");
  });
});

describe("live market store", () => {
  const quotes = (sellTry: number) => [{ code: "ALTIN", buyTry: sellTry - 10, sellTry }];

  it("reuses only fresh USD/EUR quotes for conversion", () => {
    const now = 10_000;
    useMarkets.setState({
      status: "live",
      prices: {
        USDTRY: { code: "USDTRY", buyTry: 40, sellTry: 40.5, direction: "", at: "", receivedAt: now },
        EURTRY: { code: "EURTRY", buyTry: 47, sellTry: 47.5, direction: "", at: "", receivedAt: now - 60_001 },
      },
      lastEventAt: now,
    });
    expect(marketSellRateTry("USD", now)).toBe(40.5);
    expect(marketSellRateTry("EUR", now)).toBeNull();
    expect(marketSellRateTry("GBP", now)).toBeNull();
  });

  it("exposes the card's last-known rate with an honest live flag for the converter", () => {
    const now = 10_000;
    useMarkets.setState({ status: "idle", prices: {}, lastEventAt: null });
    expect(marketLastKnownRateTry("USD", now), "nothing on the card").toBeNull();
    useMarkets.setState({ prices: { USDTRY: { code: "USDTRY", buyTry: 0, sellTry: 0, direction: "", at: "", receivedAt: now } } });
    expect(marketLastKnownRateTry("USD", now), "a quote that is no price").toBeNull();
    useMarkets.setState({
      status: "stale",
      prices: {
        USDTRY: { code: "USDTRY", buyTry: 40, sellTry: 40.5, direction: "", at: "", receivedAt: now },
        EURTRY: { code: "EURTRY", buyTry: 47, sellTry: 47.5, direction: "", at: "", receivedAt: now - 60_001 },
      },
      lastEventAt: now,
    });
    // Fresh quote → live; expired quote still converts but is flagged dated —
    // the converter mirrors exactly what the Summary card displays.
    expect(marketLastKnownRateTry("USD", now)).toEqual({ rateTry: 40.5, receivedAt: now, live: true });
    expect(marketLastKnownRateTry("EUR", now)).toEqual({ rateTry: 47.5, receivedAt: now - 60_001, live: false });
    // Unsupported currency or a future-stamped quote stays unusable.
    expect(marketLastKnownRateTry("GBP", now)).toBeNull();
    expect(marketLastKnownRateTry("USD", now - 1_000)).toBeNull();
  });

  /**
   * An order book states a price, not a trend. The only honest source of "up"
   * is the previous price this session actually saw, so the arrow is computed
   * here rather than believed.
   */
  it("reads the arrow off its own previous price, and shows none for the first", () => {
    applyQuotes(quotes(4_010), 2_000_000);
    expect(useMarkets.getState().prices.ALTIN?.direction).toBe("");
    applyQuotes(quotes(4_020), 2_010_000);
    expect(useMarkets.getState().prices.ALTIN?.direction).toBe("up");
    applyQuotes(quotes(4_015), 2_020_000);
    expect(useMarkets.getState().prices.ALTIN?.direction).toBe("down");
    applyQuotes(quotes(4_015), 2_030_000);
    expect(useMarkets.getState().prices.ALTIN?.direction).toBe("");
  });

  it("ignores symbols the card does not show and quotes it cannot use", () => {
    useMarkets.setState({ prices: {}, status: "connecting", lastEventAt: null });
    applyQuotes([{ code: "DOGECOIN", buyTry: 1, sellTry: 2 }], 3_000_000);
    expect(useMarkets.getState().status).toBe("connecting");
    applyQuotes([{ code: "ALTIN", buyTry: 0, sellTry: 0 }], 3_005_000);
    expect(useMarkets.getState().status).toBe("connecting");
    applyQuotes(quotes(4_010), 3_010_000);
    expect(useMarkets.getState().status).toBe("live");
    expect(useMarkets.getState().prices.DOGECOIN).toBeUndefined();
  });

  /**
   * A conversion writes into the ledger, so it may only use a rate the app can
   * still vouch for: the right symbol, a positive price, and freshness.
   */
  it("refuses a live rate that is missing, non-positive or stale", () => {
    const at = 4_000_000;
    applyQuotes([{ code: "USDTRY", buyTry: 40, sellTry: 41 }], at);
    expect(marketSellRateTry("USD", at)).toBe(41);
    // A pair the feed does not carry has no live rate whatever is in the store.
    expect(marketSellRateTry("GBP", at)).toBeNull();
    // Past the staleness window the same quote stops counting as live.
    expect(marketSellRateTry("USD", at + 10 * 60_000)).toBeNull();
  });

  it("keeps showing last-known prices after a failed poll while conversion freshness expires", () => {
    vi.useFakeTimers();
    useMarkets.setState({
      status: "live",
      prices: {
        USDTRY: { code: "USDTRY", buyTry: 40, sellTry: 40.5, direction: "", at: "", receivedAt: 1_000 },
      },
      lastEventAt: 1_000,
    });

    markMarketConnectionInterrupted();
    expect(useMarkets.getState().status).toBe("stale");
    expect(useMarkets.getState().prices.USDTRY?.sellTry).toBe(40.5);

    // After a full minute of silence the card still shows the dated quote…
    vi.advanceTimersByTime(60_000);
    expect(useMarkets.getState().status).toBe("stale");
    expect(useMarkets.getState().prices.USDTRY?.sellTry).toBe(40.5);
    expect(useMarkets.getState().lastEventAt).toBe(1_000);
    // …but the conversion path refuses the expired quote.
    expect(marketSellRateTry("USD", 1_000 + 60_001)).toBeNull();
  });

  it("reports a hard error after silence only when there is nothing to show", () => {
    vi.useFakeTimers();
    useMarkets.setState({ status: "connecting", prices: {}, lastEventAt: null });
    markMarketConnectionInterrupted();
    expect(useMarkets.getState().status).toBe("error");
  });

  // A poll reports the same interruption every ten seconds for as long as the
  // network is away. Both states have to settle, or the markets card re-renders
  // six times a minute to say exactly what it already said.
  it("reports an error, not a stale card, when the quotes are gone by the end of the silence", () => {
    vi.useFakeTimers();
    useMarkets.setState({
      status: "live",
      prices: { USDTRY: { code: "USDTRY", buyTry: 40, sellTry: 40.5, direction: "", at: "", receivedAt: 1_000 } },
      lastEventAt: 1_000,
    });
    markMarketConnectionInterrupted();
    useMarkets.setState({ prices: {} });
    vi.advanceTimersByTime(60_000);
    expect(useMarkets.getState().status).toBe("error");
  });

  it("stops notifying once an empty-feed interruption has been reported", () => {
    vi.useFakeTimers();
    useMarkets.setState({ status: "connecting", prices: {}, lastEventAt: null });
    const seen: string[] = [];
    const stop = useMarkets.subscribe((state) => seen.push(state.status));

    markMarketConnectionInterrupted();
    markMarketConnectionInterrupted();
    markMarketConnectionInterrupted();
    stop();

    expect(seen).toEqual(["error"]);
    expect(useMarkets.getState().status).toBe("error");
  });

  it("stops notifying once a stale-feed interruption has been reported", () => {
    vi.useFakeTimers();
    useMarkets.setState({
      status: "live",
      prices: { USDTRY: { code: "USDTRY", buyTry: 40, sellTry: 40.5, direction: "", at: "", receivedAt: 1_000 } },
      lastEventAt: 1_000,
    });
    const seen: string[] = [];
    const stop = useMarkets.subscribe((state) => seen.push(state.status));

    markMarketConnectionInterrupted();
    markMarketConnectionInterrupted();
    markMarketConnectionInterrupted();
    stop();

    expect(seen).toEqual(["stale"]);
    expect(useMarkets.getState().status).toBe("stale");
  });

  it("hydrates the persisted snapshot as dated display data, never as live rates", async () => {
    kvStore.set(
      "helix.markets.snapshot",
      JSON.stringify({
        lastEventAt: 5_000,
        prices: {
          USDTRY: { code: "USDTRY", buyTry: 40, sellTry: 40.5, direction: "up", at: "dün", receivedAt: 5_000 },
          BAD: { code: "BAD", buyTry: -1, sellTry: 0, direction: "", at: "", receivedAt: 5_000 },
        },
      }),
    );
    useMarkets.setState({ status: "connecting", prices: {}, lastEventAt: null });
    await hydrateSnapshot();
    const state = useMarkets.getState();
    expect(state.prices.USDTRY?.sellTry).toBe(40.5);
    expect(state.prices.USDTRY?.direction).toBe(""); // old trend is meaningless
    expect(state.prices.BAD).toBeUndefined();
    expect(state.lastEventAt).toBe(5_000);
    // The snapshot keeps its original receipt time: conversion stays blocked.
    expect(marketSellRateTry("USD", 5_000 + 60_001)).toBeNull();
  });

  it("hydrates only a feed still waiting for its first quote, and drops an unreadable time", async () => {
    const snapshot = (lastEventAt: unknown) => JSON.stringify({
      lastEventAt,
      prices: { USDTRY: { code: "USDTRY", buyTry: 40, sellTry: 40.5, direction: "", at: 7, receivedAt: 5_000 } },
    });
    kvStore.set("helix.markets.snapshot", snapshot("later"));
    useMarkets.setState({ status: "idle", prices: {}, lastEventAt: null });
    await hydrateSnapshot();
    expect(useMarkets.getState().prices, "a feed that was torn down stays empty").toEqual({});
    useMarkets.setState({ status: "error" });
    await hydrateSnapshot();
    expect(useMarkets.getState().prices.USDTRY).toMatchObject({ sellTry: 40.5, at: "", fromSnapshot: true });
    expect(useMarkets.getState().lastEventAt).toBeNull();
  });

  it("shows no arrow on the first live price after a restart", async () => {
    // A hydrated quote is not a price this session watched move; it came off
    // the disk across a gap where the app was not looking. Comparing against it
    // would draw a trend out of two unrelated moments.
    kvStore.set(
      "helix.markets.snapshot",
      JSON.stringify({
        lastEventAt: 5_000,
        prices: { ALTIN: { code: "ALTIN", buyTry: 3_000, sellTry: 3_010, direction: "", at: "dün", receivedAt: 5_000 } },
      }),
    );
    useMarkets.setState({ status: "connecting", prices: {}, lastEventAt: null });
    await hydrateSnapshot();

    applyQuotes(quotes(4_010), 35_000);
    expect(useMarkets.getState().prices.ALTIN?.direction).toBe("");
    applyQuotes(quotes(4_020), 45_000);
    expect(useMarkets.getState().prices.ALTIN?.direction).toBe("up");
  });

  it("never lets a snapshot overwrite live quotes that already arrived", async () => {
    kvStore.set(
      "helix.markets.snapshot",
      JSON.stringify({
        lastEventAt: 5_000,
        prices: { USDTRY: { code: "USDTRY", buyTry: 39, sellTry: 39.5, direction: "", at: "", receivedAt: 5_000 } },
      }),
    );
    useMarkets.setState({
      status: "live",
      prices: { USDTRY: { code: "USDTRY", buyTry: 40, sellTry: 40.5, direction: "", at: "", receivedAt: 9_000 } },
      lastEventAt: 9_000,
    });
    await hydrateSnapshot();
    expect(useMarkets.getState().prices.USDTRY?.sellTry).toBe(40.5);
    expect(useMarkets.getState().lastEventAt).toBe(9_000);
  });

  it("keeps one polling lifecycle alive through a transient app-state change", () => {
    vi.useFakeTimers();
    useMarkets.setState({
      status: "live",
      prices: {
        ALTIN: { code: "ALTIN", buyTry: 4_000, sellTry: 4_010, direction: "", at: "", receivedAt: 1_000 },
      },
      lastEventAt: 1_000,
    });

    suspendMarkets(1_200);
    suspendMarkets(5_000); // already leaving: the first grace stands
    vi.advanceTimersByTime(1_199);
    expect(useMarkets.getState().status).toBe("live");
    vi.advanceTimersByTime(1);
    expect(useMarkets.getState()).toMatchObject({ prices: {}, status: "idle" });
    suspendMarkets(1_200);
    disconnectMarkets(); // a sign-out within the grace leaves no teardown behind
    expect(vi.getTimerCount()).toBe(0);
  });

  it("asks the exchange only for the pairs the card is built from", () => {
    // The URL itself, not a regex over the service's source: grepping an
    // instrumented file finds nothing, and an assertion like that once took the
    // whole mutation gate down in its dry run.
    const url = new URL(MARKET_TICKER_URL);
    expect(url.protocol).toBe("https:");
    expect(url.hostname).toBe(MARKET_DATA_HOST);
    expect(JSON.parse(url.searchParams.get("symbols") ?? "null")).toEqual([...MARKET_PAIRS]);
  });
});

describe("notification planning guards", () => {
  it("bounds corrupt reminder settings", () => {
    expect(normalizeReminderDays(-5, 30)).toBe(0);
    expect(normalizeReminderDays(99, 30)).toBe(30);
    expect(normalizeReminderDays(4, 30)).toBe(4);
    expect(normalizeReminderDays("4", 30)).toBe(3);
  });

  it("deduplicates identical reminders without merging distinct content", () => {
    const a = { date: "2026-07-20", title: "Yaklaşan", body: "Kira" };
    const b = { date: "2026-07-20", title: "Yaklaşan", body: "Elektrik" };
    expect(uniqueNotifications([a, a, b])).toEqual([a, b]);
  });

  it("redacts merchant and amount unless lock-screen detail is explicitly enabled", () => {
    const detailed = { title: "Bugün son gün", body: "Elektrik (₺1.250,00) ödendi mi?" };
    const neutral = { title: "Helix hatırlatması", body: "Planını görmek için Helix'i aç." };
    expect(privateNotificationContent(false, detailed, neutral)).toEqual(neutral);
    expect(privateNotificationContent(true, detailed, neutral)).toEqual(detailed);
    expect(JSON.stringify(privateNotificationContent(false, detailed, neutral))).not.toContain("Elektrik");
    expect(JSON.stringify(privateNotificationContent(false, detailed, neutral))).not.toContain("1.250");
  });

  it("keeps the soonest reminders under the platform's 64-slot ceiling", () => {
    const rows = Array.from({ length: 80 }, (_, index) => ({ id: index, fireAt: new Date(80 - index) }));
    const limited = boundedScheduledNotifications(rows, 60);
    expect(limited).toHaveLength(60);
    expect(limited[0]?.fireAt.getTime()).toBe(1);
    expect(limited.at(-1)?.fireAt.getTime()).toBe(60);
  });
});

describe("word-prefix matching", () => {
  it("matches a word's own beginning and never mid-word", () => {
    expect(nameStartsWord("Worldeko", "world")).toBe(true);
    expect(nameStartsWord("eko world", "world")).toBe(true);
    expect(nameStartsWord("Yapıkredi", "kredi")).toBe(false);
    expect(nameStartsWord("", "world")).toBe(false);
    expect(nameStartsWord("Worldeko", "")).toBe(false);
  });

  it("keeps looking past a mid-word hit rather than giving up on it", () => {
    // "kredi" appears inside "yapikredi" first and as its own word second.
    expect(nameStartsWord("Yapıkredi kredi kartı", "kredi")).toBe(true);
  });

  it("folds Turkish letters on both sides, as every other match here does", () => {
    expect(nameStartsWord("İŞBANKASI kartım", "isbank")).toBe(true);
    expect(nameStartsWord("Bonusflaş", "BONUS")).toBe(true);
  });
});
