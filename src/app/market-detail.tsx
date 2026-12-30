/**
 * One market instrument, with its past.
 *
 * The history is built from the same public order books as the live price, by
 * the same arithmetic (`domain/market.ts`), so the chart and the tile cannot
 * tell different stories. It is fetched on demand and never cached: a chart
 * that quietly shows last week's shape is worse than one that admits it has
 * nothing. It re-fetches while open, because the price above it moves on its
 * own; only the newest candle moves, at the same rate for every range, so one
 * cadence serves all.
 */

import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import TrendingDown from "lucide-react-native/icons/trending-down";
import TrendingUp from "lucide-react-native/icons/trending-up";
import { INVESTMENT_MARKET_TITLES } from "../domain/investment-catalog";
import { historyDelta, historyExtent, marketBuyRatio, type MarketHistoryPoint, type MarketRange } from "../domain/market";
import { fetchMarketHistory, useMarkets } from "../services/markets";
import { clockOrDateTimeLabel, marketPriceLabel, marketRateLabel, tr } from "../i18n/tr";
import { Body, Button, Card, MetricStrip, Notice, Row, Screen, StatusPill } from "../ui/components";
import { ChartFrame, Lines, useSeriesColors } from "../ui/charts";
import { useScreenFocus } from "../ui/motion-primitives";
import { DelayedLoadingIndicator } from "../ui/loading-indicator";
import { Figure } from "../kit/ui/figure";
import { Segmented } from "../kit/ui/segmented";
import { appType, iconSize, iconStroke, spacing, type, useTheme } from "../ui/theme";

const RANGES: readonly MarketRange[] = ["day", "week", "month", "year"];
/** Selling leads, as on the tile above: it is what buying more would cost. */
const SIDES = ["sell", "buy"] as const;

/** Only the newest candle moves, at the same rate for every range, so one cadence serves all. */
const HISTORY_REFRESH_MS = 60_000;

/** Held while the points load, so the card does not grow under a finger. */
const CHART_HEIGHT = 220;

const CLOCK_FORMAT = new Intl.DateTimeFormat("tr-TR", { hour: "2-digit", minute: "2-digit" });

/** Short enough that six labels fit across a 200px plot; a day knows its date from the picker, a year needs no day of month. */
function pointLabel(at: number, range: MarketRange): string {
  const when = new Date(at);
  if (range === "day") return CLOCK_FORMAT.format(when);
  const month = tr.months[when.getMonth()]?.slice(0, 3) ?? "";
  return range === "year"
    ? `${month} ${String(when.getFullYear()).slice(2)}`
    : `${when.getDate()} ${month}`;
}

/** One side of the quote: its name over a price that rolls as the feed moves. */
function Quote({ label, tryPrice }: { label: string; tryPrice: number }) {
  const { palette } = useTheme();
  const price = marketPriceLabel(tryPrice);
  return (
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text style={[type.small, { color: palette.textSecondary }]}>{label}</Text>
      <Figure value={price} label={tr.common.withDetail(label, price)} style={{ ...appType.amountLead, color: palette.textStrong }} />
    </View>
  );
}

/** What the line above leaves unsaid: how far the price moved over the period, and between which two. */
function RangeSummary({ low, high, current, changeLabel, delta }: {
  low: number;
  high: number;
  current: number;
  changeLabel: string;
  /** Null when the period holds one quote, so there is no move to state. */
  delta: { absoluteTry: number; ratio: number } | null;
}) {
  const { palette } = useTheme();
  const ratio = delta?.ratio ?? 0;
  const color = ratio === 0 ? palette.textSecondary : ratio > 0 ? palette.positiveText : palette.negativeText;
  const Direction = ratio === 0 ? null : ratio > 0 ? TrendingUp : TrendingDown;
  const change = delta == null
    ? tr.markets.unchanged
    : `%${marketRateLabel(delta.ratio * 100)} · ${delta.absoluteTry > 0 ? "+" : ""}${marketPriceLabel(delta.absoluteTry)}`;
  const price = (value: number) => <Text selectable style={[appType.amountCell, { color: palette.text }]}>{marketPriceLabel(value)}</Text>;
  return (
    <>
      <Row gap={spacing.xs} style={{ marginTop: spacing.md, flexWrap: "wrap" }}>
        <Text style={[type.label, { color: palette.textSecondary }]}>{changeLabel}</Text>
        {Direction ? <Direction accessible={false} size={iconSize.compact} color={color} strokeWidth={iconStroke.mark} /> : null}
        <Text selectable style={[type.label, { color, fontVariant: ["tabular-nums"] }]}>{change}</Text>
      </Row>
      <MetricStrip
        style={{ marginTop: spacing.md }}
        items={[
          { label: tr.markets.rangeLow, node: price(low) },
          { label: tr.markets.rangeNow, node: price(current) },
          { label: tr.markets.rangeHigh, node: price(high) },
        ]}
      />
    </>
  );
}

export default function MarketDetailScreen() {
  const params = useLocalSearchParams<{ code?: string }>();
  const code = typeof params.code === "string" ? params.code : "";
  const title = INVESTMENT_MARKET_TITLES.find((item) => item.code === code);
  const price = useMarkets((state) => state.prices[code]);
  // A chart failure is usually the feed's failure; without this it reads as a chart bug.
  const status = useMarkets((state) => state.status);
  const feedLive = status === "live";
  // Said once an attempt has failed: a feed still being reached is neither.
  const offline = status === "stale" || status === "error";
  const { palette } = useTheme();
  const colors = useSeriesColors();

  const [range, setRange] = useState<MarketRange>("month");
  const [side, setSide] = useState<(typeof SIDES)[number]>("sell");
  // Keyed by what it was fetched for: a series of another range is not this range's chart.
  const key = `${code}:${range}`;
  const [fetched, setFetched] = useState<{ key: string; points: MarketHistoryPoint[] | null } | null>(null);
  const fetchedPoints = fetched?.key === key ? fetched.points : null;
  // The candles are the selling side; the buying side is the same line at the tile's own ratio.
  const ratio = side === "buy" ? marketBuyRatio(code) ?? 1 : 1;
  const points = fetchedPoints?.map((point) => ({ at: point.at, valueTry: point.valueTry * ratio })) ?? null;
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  // A chart nobody is looking at must not fetch.
  const focused = useScreenFocus();

  useEffect(() => {
    if (!title) return;
    let live = true;
    // The spinner belongs to an empty chart, not to a refresh.
    setFetched((current) => {
      if (current?.key !== key || current.points === null) setLoading(true);
      return current;
    });
    void fetchMarketHistory(code, range).then((result) => {
      if (!live) return;
      // A failed refresh keeps the points already shown for this range: they were true when fetched.
      setFetched((current) => (result === null && current?.key === key && current.points !== null ? current : { key, points: result }));
      setLoading(false);
    });
    return () => {
      live = false;
    };
  }, [code, range, key, title, attempt]);

  useEffect(() => {
    if (!title || !focused) return;
    const timer = setInterval(() => setAttempt((value) => value + 1), HISTORY_REFRESH_MS);
    return () => clearInterval(timer);
  }, [title, focused]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  // A code naming no instrument is a hand-edited URL.
  if (!title) {
    return (
      <Screen title={tr.markets.title} back="/(tabs)" width="workspace">
        <Notice tone="warning" text={tr.markets.unknownInstrument} />
      </Screen>
    );
  }

  const delta = points ? historyDelta(points) : null;
  const extent = points ? historyExtent(points) : null;

  return (
    <Screen title={title.label} back="/(tabs)" width="workspace" actions={offline ? <StatusPill tone="muted" label={tr.markets.offline} /> : price && feedLive ? <StatusPill tone="ok" label={tr.markets.live} /> : undefined}>
      <Card>
        {price ? (
          <>
            <Row style={{ alignItems: "flex-start" }}>
              <Quote label={tr.markets.sell} tryPrice={price.sellTry} />
              <Quote label={tr.markets.buy} tryPrice={price.buyTry} />
            </Row>
            <Text style={[type.small, { color: palette.textSecondary, marginTop: spacing.sm }]}>
              {feedLive ? tr.markets.updatedAt(clockOrDateTimeLabel(price.receivedAt)) : `${tr.markets.updatedAt(clockOrDateTimeLabel(price.receivedAt))}. ${tr.markets.snapshotNote}`}
            </Text>
          </>
        ) : (
          <Body muted>{tr.markets.noData}</Body>
        )}
      </Card>

      <Card>
        <View style={{ gap: spacing.sm, marginBottom: spacing.md }}>
          <Segmented label={tr.markets.side} chosen={side} onChoose={setSide} options={SIDES.map((id) => ({ id, name: tr.markets[id] }))} />
          <Segmented label={tr.markets.period} chosen={range} onChoose={setRange} options={RANGES.map((id) => ({ id, name: tr.markets.range[id] }))} />
        </View>
        {loading ? (
          <View style={{ minHeight: CHART_HEIGHT, alignItems: "center", justifyContent: "center" }}>
            <DelayedLoadingIndicator label={tr.markets.historyLoading} />
          </View>
        ) : points == null ? (
          <View style={{ minHeight: CHART_HEIGHT, alignItems: "center", justifyContent: "center", gap: spacing.md }}>
            <Body muted style={{ textAlign: "center" }}>
              {feedLive ? tr.markets.historyUnavailable : tr.markets.historyFeedDown}
            </Body>
            <Button label={tr.markets.retryNow} variant="secondary" onPress={retry} />
          </View>
        ) : (
          <>
            <ChartFrame>
              {(chartWidth) => (
                <Lines
                  width={chartWidth}
                  height={CHART_HEIGHT}
                  baseline="range"
                  xLabels={points.map((point) => pointLabel(point.at, range))}
                  series={[{
                    label: `${title.label} ${tr.markets[side]}`,
                    color: colors[0]!,
                    // Minor units, so axis and readout format prices like the ledger formats money.
                    points: points.map((point) => Math.round(point.valueTry * 100)),
                  }]}
                />
              )}
            </ChartFrame>
            {extent ? (
              <RangeSummary
                low={extent.low}
                high={extent.high}
                current={points[points.length - 1]?.valueTry ?? extent.high}
                changeLabel={tr.markets.rangeChange(tr.markets.range[range])}
                delta={delta}
              />
            ) : null}
          </>
        )}
      </Card>
      <Text style={[type.caption, { color: palette.textSecondary, textAlign: "center" }]}>{tr.markets.sourceNote}</Text>
    </Screen>
  );
}
