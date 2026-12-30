/**
 * Currency converter shown under the calculator. Converts freely between the
 * app's supported currencies (TRY/USD/EUR/GBP), cross-rating through TRY.
 * Fresh USD/EUR quotes reuse the live-market connection already owned by the
 * app; the dated local FX cache covers GBP, offline use and feed outages. This
 * read-only helper never opens a separate network request or writes a row.
 */

import { useCallback, useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { useFocusEffect } from "expo-router";
import ArrowDownUp from "lucide-react-native/icons/arrow-down-up";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import { todayISO } from "../domain/calendar";
import { formatMinorCompact } from "../domain/money";
import { converterRate, crossConvertMinor } from "../domain/fx";
import { ensureFreshRates, loadRateCache, lookupRate, useFxRates, type Currency } from "../services/fx-fetch";
import { CurrencySelect } from "./currency-picker";
import { marketLastKnownRateTry, useMarkets } from "../services/markets";
import { useUserId } from "../data/hooks";
import { dayLabel, marketPriceLabel, momentLabel, tr } from "../i18n/tr";
import { Amount, Body, FieldLabel, IconButton, MoneyField, Row, StatusPill } from "./components";
import { radius, spacing, type, useTheme } from "./theme";

type Rate = NonNullable<ReturnType<typeof converterRate>>;

/** A won is a few kuruş: rounded to two decimals, the rate said would not give the result shown. */
const rateLabel = (rate: number) => (rate < 1 ? `₺${rate.toLocaleString("tr-TR", { maximumSignificantDigits: 4 })}` : marketPriceLabel(rate));

/** "1 USD = ₺42,15 · 30 Aralık 14:20"; the lira has no rate to state. */
function rateLine(currency: Currency, { rateTry, from }: Rate): string | null {
  if (currency === "TRY") return null;
  return tr.calc.rateUsed(currency, rateLabel(rateTry), from.kind === "fx" ? dayLabel(from.rateDate) : momentLabel(from.receivedAt));
}

export function CurrencyConverter() {
  const { palette } = useTheme();
  const userId = useUserId();
  const [raw, setRaw] = useState("");
  const [minor, setMinor] = useState<number | null>(null);
  const [from, setFrom] = useState<Currency>("USD");
  const [to, setTo] = useState<Currency>("TRY");
  // Re-render when a background FX refresh lands after mount.
  useFxRates();
  useMarkets((state) => state.prices);
  useEffect(() => {
    void loadRateCache(userId).catch(() => {});
  }, [userId]);

  const rateFrom = converterRate(marketLastKnownRateTry(from), lookupRate(userId, from));
  const rateTo = converterRate(marketLastKnownRateTry(to), lookupRate(userId, to));
  const ready = rateFrom != null && rateTo != null;
  // Of another day, whoever said it; a quote of a moment ago only states its moment.
  const stale = [rateFrom, rateTo].some((rate) => rate && !rate.fresh && (rate.from.kind === "fx" || todayISO(new Date(rate.from.receivedAt)) !== todayISO()));

  // A dated or missing rate refreshes while the screen is open — never require
  // an app restart. Throttled + session-scoped inside `ensureFreshRates`.
  const needsRefresh = !ready || !rateFrom.fresh || !rateTo.fresh;
  useFocusEffect(
    useCallback(() => {
      if (needsRefresh) ensureFreshRates(userId);
    }, [needsRefresh, userId]),
  );
  const resultMinor = minor != null && ready ? crossConvertMinor(minor, rateFrom.rateTry, rateTo.rateTry) : null;
  const resultOutOfRange = minor != null && ready && resultMinor == null;

  const swap = () => {
    setFrom(to);
    setTo(from);
  };

  return (
    <View>
      <MoneyField
        label={tr.calc.convertFrom}
        value={raw}
        placeholder={tr.placeholders.example(tr.placeholders.zeroAmount)}
        onChangeMinor={(r, m) => {
          setRaw(r);
          setMinor(m);
        }}
      />
      <Row style={{ marginBottom: spacing.md }}>
        <CurrencySelect value={from} onChange={setFrom} resting={null} />
      </Row>

      <View style={{ alignItems: "center", marginVertical: spacing.xs }}>
        <IconButton icon={ArrowDownUp} label={tr.calc.swap} onPress={swap} />
      </View>

      <FieldLabel>{tr.calc.convertTo}</FieldLabel>
      <Row>
        <CurrencySelect value={to} onChange={setTo} resting={null} />
      </Row>

      <View
        style={{
          marginTop: spacing.md,
          backgroundColor: palette.surfaceAlt,
          borderRadius: radius.md,
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.md,
          alignItems: "flex-end",
        }}
      >
        {resultMinor != null ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={{ alignSelf: "stretch" }}
            contentContainerStyle={{ flexGrow: 1, justifyContent: "flex-end", alignItems: "flex-end" }}
          >
            <Amount
              minor={resultMinor}
              currency={to}
              large
              colorized={false}
              accessibilityLabel={formatMinorCompact(resultMinor, to)}
              style={{ color: palette.text, textAlign: "right" }}
            />
          </ScrollView>
        ) : (
          <Body muted>{resultOutOfRange ? tr.calc.resultUnavailable : ready ? tr.calc.enterAmount : tr.calc.rateMissing}</Body>
        )}
      </View>
      {ready ? (
        <Body muted style={{ ...type.small, marginTop: spacing.sm }}>
          {[...new Set([rateLine(from, rateFrom), rateLine(to, rateTo)])].filter(Boolean).join("\n")}
        </Body>
      ) : null}
      {ready && stale ? (
        <View style={{ marginTop: spacing.sm, alignItems: "flex-start" }}>
          <StatusPill icon={TriangleAlert} label={tr.calc.staleRate} tone="warning" />
        </View>
      ) : null}
    </View>
  );
}
