/** Accessible SVG chart primitives shared by native and web. */

import React, { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, ClipPath, Defs, G, Path, Rect, Line as SvgLine, Text as SvgText } from "react-native-svg";
import type { Distribution } from "../domain/analytics";
import { compactMoneyScale, formatMinorCompact, formatMinorCompactAtScale, type CompactMoneyScale, usesCompactMoneyScale } from "../domain/money";
import { tr, upperTR } from "../i18n/tr";
import { chartFocusActive, chartFocusReducer, EMPTY_CHART_FOCUS } from "./chart-focus";
import { resolveBarAxis } from "./chart-axis";
import { Amount } from "./primitives";
import { useDrawIn } from "./motion-primitives";
import { appMotion, appType, chart, chartSeriesColors, chartTouch, radius, spacing, type, useTheme, weight } from "./theme";
import { useScrub } from "../kit/ui/chart-scrub";
import { pane } from "../kit/ui/glass";
import { useReduceTransparency } from "../kit/ui/glass-state";
import { selectionTap } from "../kit/ui/haptics";
import { interactionBleed, interactionSurface } from "../kit/ui/interaction";
import { curve, useReducedMotion } from "../kit/ui/motion";
import { useMeasuredWidth } from "./viewport";
import { shouldUseLargeAxisType } from "./responsive";

/**
 * A chart draws itself in once.
 *
 * The marks are revealed; the axes, the ruled plot and every label are not,
 * because those are the frame the data is read against and a frame that grows
 * is just movement. `strokeDashoffset` and a clip rectangle are geometry, not
 * transform, so these cannot use the native driver — one animated element per
 * chart keeps that affordable.
 */
const AnimatedPath = Animated.createAnimatedComponent(Path);
const AnimatedRect = Animated.createAnimatedComponent(Rect);
const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const AnimatedG = Animated.createAnimatedComponent(G);

/** Length of a polyline through the given points, for a dash-based reveal. */
function polylineLength(points: { x: number; y: number }[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
  }
  // A smoothed curve is a little longer than the straight run between its
  // points; overshooting the dash length only means the reveal finishes early,
  // while undershooting would leave a permanent gap.
  return total * 1.25 + 1;
}

/** Measures itself and hands the chart the width it really has. */
export function ChartFrame({
  children,
  min = 240,
  max = 1040,
}: {
  children: (width: number) => ReactNode;
  min?: number;
  max?: number;
}) {
  // Falls back to the floor, never the ceiling: growing into the measurement
  // costs one frame, starting above it overflows the container for that frame.
  const [measured, onLayout] = useMeasuredWidth(min);
  return (
    <View onLayout={onLayout} style={{ width: "100%" }}>
      {children(Math.max(min, Math.min(measured, max)))}
    </View>
  );
}

type SeriesColors = readonly [string, string, string, string, string, string, string, string];

/**
 * Ordered fills for CATEGORICAL series (distribution slices, stacked bars),
 * where a colour identifies a category and carries no judgement about it.
 *
 * Category colours come only from the brand families and neutral ramp.
 * Financial green/red remain reserved for direction and state, so a grocery
 * slice can never accidentally look like success or danger.
 */
export function useSeriesColors(): SeriesColors {
  const { scheme } = useTheme();
  // Identity must be stable: a chart memo keying on this array would never
  // hold if it were a fresh literal every render.
  return useMemo(() => chartSeriesColors(scheme) as unknown as SeriesColors, [scheme]);
}

function seriesColor(colors: SeriesColors, index: number): string {
  return colors[index % colors.length] ?? colors[0];
}

interface DonutSlice {
  label: string;
  valueMinor: number;
  color: string;
}

/** The legend's preferred column: one category name beside its share. */
const LEGEND_BASIS = 220;
/** The ring pairs with its legend only while it is at least as wide as the legend. */
const MIN_PAIRED_RING = LEGEND_BASIS;

/** Sentinel colour for a legend row that is not a slice of the ring. */
const SUPPLEMENTAL_MARK = "supplemental";

export function distributionDonutData(
  distribution: Distribution,
  colors: SeriesColors,
  categoryName: (id: string) => string,
): { slices: DonutSlice[]; supplementalSlices: DonutSlice[]; totalMinor: number } {
  const rows = [...distribution.expenseByCategory]
    .map(([id, valueMinor]) => ({ label: categoryName(id), valueMinor }))
    .concat(distribution.uncategorizedExpenseMinor === 0
      ? []
      : [{ label: tr.common.none, valueMinor: distribution.uncategorizedExpenseMinor }])
    .sort((a, b) => b.valueMinor - a.valueMinor);
  const positive = rows.filter((row) => row.valueMinor > 0);
  // Six named slices leave slots 6 and 7 for "Diğer" and the investment aside, so no two slices share a colour.
  const NAMED_SLICES = 6;
  const remainder = positive.slice(NAMED_SLICES).reduce((sum, row) => sum + row.valueMinor, 0);
  return {
    slices: [
      ...positive.slice(0, NAMED_SLICES).map((row, index) => ({ ...row, color: seriesColor(colors, index) })),
      ...(remainder > 0 ? [{ label: tr.common.other, valueMinor: remainder, color: colors[6] }] : []),
      ...(distribution.transferTotalMinor > 0
        ? [{ label: tr.dashboard.investmentAside, valueMinor: distribution.transferTotalMinor, color: colors[7] }]
        : []),
    ],
    supplementalSlices: [
      // Supplemental rows are not in the ring, so they take no categorical
      // colour: the legend draws them as a hollow neutral mark instead, which
      // says "alongside the total" rather than competing with a slice.
      ...rows.filter((row) => row.valueMinor < 0).map((row) => ({
        label: tr.dashboard.refundAside(row.label),
        valueMinor: row.valueMinor,
        color: SUPPLEMENTAL_MARK,
      })),
      ...(distribution.transferTotalMinor < 0
        ? [{ label: tr.dashboard.investmentRefundAside, valueMinor: distribution.transferTotalMinor, color: SUPPLEMENTAL_MARK }]
        : []),
    ],
    totalMinor: distribution.expenseTotalMinor + distribution.transferTotalMinor,
  };
}

/** Cash takes the ramp's last entry: `surfaceStrong` fails 3:1 as a mark, and assets fill from the front. */
export function walletDonutSlices(input: {
  cashLabel: string;
  cashMinor: number;
  /** Every asset type in canonical order. The index IS the colour slot, so a
   *  type that empties out must stay in this list rather than be filtered. */
  assets: readonly { label: string; valueMinor: number }[];
  colors: SeriesColors;
}): DonutSlice[] {
  const cashColor = seriesColor(input.colors, input.colors.length - 1);
  return [
    ...(input.cashMinor > 0
      ? [{ label: input.cashLabel, valueMinor: input.cashMinor, color: cashColor }]
      : []),
    ...input.assets.flatMap((asset, index) =>
      asset.valueMinor > 0
        ? [{ label: asset.label, valueMinor: asset.valueMinor, color: seriesColor(input.colors, index) }]
        : []),
  ];
}

/**
 * The chart-focus rules, bound to React.
 *
 * The rules themselves live in `chart-focus.ts` so they can be tested without
 * a renderer; this is only the wiring. The link runs both ways because a ring
 * and its legend are two drawings of one list: locking an arc lights its
 * legend row, and locking a legend row thickens its arc.
 */
interface ChartFocus {
  active: number | null;
  locked: number | null;
  /** A tap or click: lock this one, or release it if it is already locked. */
  toggle: (index: number) => void;
  /** A pointer arriving. Ignored while something is locked. */
  preview: (index: number) => void;
  /** A pointer leaving the element it previewed. */
  endPreview: (index: number) => void;
  /** Empty space in either half of the chart. */
  clear: () => void;
}

function useChartFocus(): ChartFocus {
  const [state, dispatch] = React.useReducer(chartFocusReducer, EMPTY_CHART_FOCUS);
  const toggle = React.useCallback((index: number) => { selectionTap(); dispatch({ type: "toggle", index }); }, []);
  const preview = React.useCallback((index: number) => dispatch({ type: "preview", index }), []);
  const endPreview = React.useCallback((index: number) => dispatch({ type: "endPreview", index }), []);
  const clear = React.useCallback(() => dispatch({ type: "clear" }), []);
  return { active: chartFocusActive(state), locked: state.locked, toggle, preview, endPreview, clear };
}

/**
 * Carries one arc `chartTouch.sliceOut` along `bisector` (degrees) while it is the chosen one. Each arc has its own
 * value, because one returns while the next leaves. The group moves and not the path: on a phone only a `G` turns an
 * animated `translateX` into the matrix it is drawn by, and a path would stand still until the travel ended.
 */
function SliceTravel({ chosen, bisector, children }: { chosen: boolean; bisector: number; children: ReactNode }) {
  const reducedMotion = useReducedMotion();
  const [travel] = useState(() => new Animated.Value(0));
  const heading = useRef(0);
  useEffect(() => {
    const toValue = chosen ? 1 : 0;
    // Nothing to run for an arc that is not going anywhere, which is every arc when the ring first draws in.
    const still = heading.current === toValue;
    heading.current = toValue;
    if (reducedMotion) {
      travel.setValue(toValue);
      return;
    }
    if (still) return;
    // No stop on the way out: the value's next start or `setValue` ends this one, and a stop alone would strand the arc midway.
    Animated.timing(travel, { toValue, duration: chartTouch.sliceMs, easing: curve(chartTouch.sliceEase), useNativeDriver: false }).start();
  }, [chosen, reducedMotion, travel]);
  const out = polar(0, 0, chartTouch.sliceOut, bisector);
  return (
    <AnimatedG
      translateX={travel.interpolate({ inputRange: [0, 1], outputRange: [0, out.x] })}
      translateY={travel.interpolate({ inputRange: [0, 1], outputRange: [0, out.y] })}
    >
      {children}
    </AnimatedG>
  );
}

/**
 * Donut with gaps between its arcs and a paired legend. Supplemental rows share the
 * exact legend hierarchy but are excluded from the arcs, total and percentages
 * (for example signed refund rows that cannot form negative arc geometry).
 */
export function Donut({
  slices,
  supplementalSlices = [],
  totalMinor,
  size = 168,
}: {
  slices: DonutSlice[];
  supplementalSlices?: DonutSlice[];
  /** Optional net total shown in the center. Arc geometry still uses positive
   *  slices, allowing negative refund rows to remain supplemental. */
  totalMinor?: number;
  size?: number;
}) {
  const { palette } = useTheme();
  // `size` is a ceiling: the ring and legend pair only while the box holds both, and the phone app never pairs them (a ring beside clipped names).
  const [boxWidth, onBoxLayout] = useMeasuredWidth(size + LEGEND_BASIS + spacing.lg);
  const ringBudget = boxWidth - LEGEND_BASIS - spacing.lg - 2;
  const sideBySide = Platform.OS === "web" && ringBudget >= MIN_PAIRED_RING;
  const fittedSize = sideBySide ? Math.min(size, ringBudget) : size;
  const arcTotal = slices.reduce((sum, s) => sum + Math.max(s.valueMinor, 0), 0);
  const displayTotal = totalMinor ?? arcTotal;
  const largest = slices.reduce<DonutSlice | null>(
    (current, slice) => slice.valueMinor > 0 && (!current || slice.valueMinor > current.valueMinor) ? slice : current,
    null,
  );
  const largestPercent = largest && arcTotal > 0 ? Math.round((largest.valueMinor / arcTotal) * 100) : 0;
  const r = fittedSize / 2 - 14;
  // Room for a slice that has moved out, on every side: a phone clips an SVG to its own box. The wrapper takes it back as
  // a negative margin, so the page is laid out around the ring alone.
  const room = chartTouch.sliceOut;
  const cx = fittedSize / 2 + room;
  const cy = fittedSize / 2 + room;
  const strokeWidth = chart.donutWidth;
  const centreLabelSize = Math.max(chart.axisFontSize, Math.round(fittedSize * chart.centreLabelRatio));
  const centreValueSize = Math.max(type.label.fontSize, Math.round(fittedSize * chart.centreValueRatio));
  const circumference = 2 * Math.PI * r;
  // Redrawn whenever the arcs change, not only on first render.
  const draw = useDrawIn(true, appMotion.draw, slices.map((s) => `${s.label}:${s.valueMinor}`).join("|"));

  // The readout lives in state, not a shared value: it changes when the finger crosses into another arc, not per frame.
  const focus = useChartFocus();
  const active = focus.active;

  // Each arc carries the index of the SLICE it draws, not its own position in
  // this list. A slice worth nothing gets no arc, so the two lists drift apart
  // the moment one appears — and the legend selects by slice while the ring
  // selects by arc. One index space, named on the arc.
  const arcs: (DonutSlice & { path: string; sweep: number; bisector: number; sliceIndex: number })[] = [];
  let start = -90;
  for (const [sliceIndex, slice] of slices.entries()) {
    if (slice.valueMinor <= 0) continue;
    const sweep = arcTotal > 0 ? (slice.valueMinor / arcTotal) * 360 : 0;
    const end = start + sweep;
    // The gap comes out of the arc: a line drawn over it would have to be the card's colour, and the card is glass.
    const gap = Math.min(sweep / 2, ((chart.donutGap / 2) * 360) / circumference);
    arcs.push({ ...slice, path: describeArc(cx, cy, r, start + gap, end - gap), sweep, bisector: start + sweep / 2, sliceIndex });
    start = end;
  }
  const activeSlice = active == null ? null : arcs.find((arc) => arc.sliceIndex === active) ?? null;
  const chartSummary = tr.a11y.donutChart(
    formatMinorCompact(displayTotal),
    [...slices, ...supplementalSlices]
      .map((slice) => `${slice.label}: ${formatMinorCompact(slice.valueMinor)}`)
      .join(", ") || tr.analysis.chartEmpty,
  );

  return (
    // Side by side the two halves span the row, so a wide card reads as one
    // chart rather than a centred island with a margin on each side. Stacked —
    // every phone, and a narrow browser — the ring centres over its legend.
    <View
      onLayout={onBoxLayout}
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: sideBySide ? "flex-start" : "center",
        gap: spacing.lg,
        flexWrap: "wrap",
      }}
    >
      {/* The ring sits ON a release target rather than containing one. Anything
          the arcs do not paint — the hole in the middle, the corners of the
          box — is "none of them", so a lock can always be let go without
          hunting for the slice that set it, which on a three-percent arc is a
          target a few pixels wide. A backdrop rather than a transparent circle
          inside the SVG: react-native-svg's web build does not deliver a press
          on an unpainted fill, so the circle looked right and did nothing. */}
      <View accessible accessibilityRole="image" accessibilityLabel={chartSummary} style={{ position: "relative" }}>
        {/* `zIndex` is load-bearing, not decoration. An absolutely positioned
            sibling paints ABOVE an in-flow one whatever the DOM order, so
            without this the release surface covered the ring and swallowed
            every press meant for an arc — the slices stopped responding
            entirely. Measured with `elementFromPoint` on a real arc. */}
        <Pressable
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          onPress={focus.clear}
          style={[StyleSheet.absoluteFill, { zIndex: 0 }]}
        />
        <View style={{ zIndex: 1, margin: -room }} pointerEvents="box-none">
        {/* `box-none`: the SVG's own box is not a target, only the shapes it
            paints are. Without it the square around the ring swallowed every
            press — including the one in the hole that means "release". */}
        <Svg accessible={false} pointerEvents="box-none" width={fittedSize + 2 * room} height={fittedSize + 2 * room}>
          {/* The empty ring, left out once there is a slice: it would show
              through the gaps between the arcs. `controlBorder` is meant to
              be seen on whichever surface it lands on; `border` is a divider
              and reads 1.2:1.
              `tests/ui/theme-contrast.test.ts` holds it against both. */}
          {arcs.length > 0 ? null : <Circle cx={cx} cy={cy} r={r} stroke={palette.controlBorder} strokeWidth={strokeWidth} fill="none" />}
          {arcs.map((a, i) => {
            const width = active == null
              ? strokeWidth
              : active === a.sliceIndex
                ? strokeWidth + chart.donutLift
                : strokeWidth - chart.donutThin;
            const press = {
              // A press LOCKS the slice: it survives the finger lifting and the
              // pointer moving away, and pressing it again releases it.
              onPress: () => focus.toggle(a.sliceIndex),
              // Native `Path` has no hover; on web react-native-svg forwards
              // these to the DOM element, which is where a pointer lives. A
              // hover only previews, so it cannot displace a deliberate lock.
              onPressIn: () => focus.preview(a.sliceIndex),
            };
            if (a.sweep >= 359.9) {
              // A one-category ring is still drawn in, like every other donut.
              return (
                <AnimatedCircle
                  key={i}
                  {...press}
                  cx={cx}
                  cy={cy}
                  r={r}
                  stroke={a.color}
                  strokeWidth={width}
                  fill="none"
                  // A point past the whole: a dash exactly as long as the ring left a hairline where it closes.
                  strokeDasharray={[circumference + 1, circumference]}
                  strokeDashoffset={draw.interpolate({ inputRange: [0, 1], outputRange: [circumference + 1, 0] })}
                />
              );
            }
            const arcLength = (a.sweep / 360) * circumference;
            return (
              <SliceTravel key={i} chosen={active === a.sliceIndex} bisector={a.bisector}>
                <AnimatedPath
                  {...press}
                  d={a.path}
                  stroke={a.color}
                  // The chosen slice steps out and thickens. The rest only thin, about the same centre line, so the ring
                  // they leave holds its place; fading them would drop the ramp's weakest colour under 3:1.
                  strokeWidth={width}
                  fill="none"
                  strokeLinecap="butt"
                  strokeDasharray={[arcLength, circumference]}
                  strokeDashoffset={draw.interpolate({ inputRange: [0, 1], outputRange: [arcLength, 0] })}
                />
              </SliceTravel>
            );
          })}
          {/* The ring is drawn at 152, 236 or 300 depending on the viewport,
              so its middle is sized from the ring and not from a constant: at
              300 a fixed 13pt figure read as a footnote inside its own chart.
              Neither line names a face: in a browser an SvgText takes the
              page's own, which `+html.tsx` sets on `body`; without it the
              fallback is Times. */}
          <SvgText
            x={cx}
            y={cy - centreValueSize * 0.55}
            textAnchor="middle"
            fontWeight={weight.semibold}
            fontSize={centreLabelSize}
            fill={activeSlice ? activeSlice.color : palette.textSecondary}
            pointerEvents="none"
          >
            {activeSlice && arcTotal > 0
              ? `%${Math.round((activeSlice.valueMinor / arcTotal) * 100)}`
              : upperTR(tr.analysis.chartTotal)}
          </SvgText>
          <SvgText
            x={cx}
            y={cy + centreValueSize * 0.78}
            textAnchor="middle"
            fontWeight={weight.bold}
            fontSize={centreValueSize}
            fill={palette.text}
            pointerEvents="none"
          >
            {formatMinorCompact(activeSlice ? activeSlice.valueMinor : displayTotal)}
          </SvgText>

        </Svg>
        </View>
      </View>
      {/* Paired legend list: identity never color-alone (relief rule) */}
      <View
        style={{
          flexGrow: 1,
          flexShrink: 1,
          flexBasis: LEGEND_BASIS,
          minWidth: 160,
          position: "relative",
          // Stretched to the ring's height only beside it, so the space below the last row can release a lock.
          alignSelf: "stretch",
          justifyContent: sideBySide ? "center" : "flex-start",
          gap: 6,
        }}
      >
        {/* Empty space in the legend releases the lock, the same way the hole
            in the ring does. Rendered FIRST and stretched behind the rows, so a
            row always wins the touch and only the gaps between them reach this.
            Without it the only way out of a selection was to re-find the row
            that made it. */}
        <Pressable
          accessible={false}
          // Not a control: it has no name, no role and nothing to announce. It
          // exists so a stray tap means "none of them" instead of nothing.
          importantForAccessibility="no-hide-descendants"
          onPress={focus.clear}
          style={[StyleSheet.absoluteFill, { zIndex: 0 }]}
        />
        {largest ? (
          <View
            // A read-only caption must not eat a press meant for the legend's release area behind it.
            pointerEvents="none"
            style={{
              alignSelf: "stretch",
              paddingHorizontal: spacing.sm,
              paddingVertical: spacing.sm,
              borderRadius: radius.sm,
              backgroundColor: palette.surfaceAlt,
              marginBottom: 2,
            }}
          >
            <Text style={[type.small, { color: palette.text, fontWeight: weight.semibold }]}>
              {tr.analysis.chartLargestShare(largest.label, largestPercent)}
            </Text>
          </View>
        ) : null}
        {/* A ghost legend row, no sentence: the ring is already drawn empty. The bar keeps the legend column its width so the card does not resize when the first holding arrives. */}
        {[...slices, ...supplementalSlices].length === 0 ? (
          <View testID="donut-empty-state" style={{ gap: spacing.sm, marginBottom: 2 }}>
            <View style={{ height: 4, borderRadius: 2, backgroundColor: palette.surfaceAlt }} />
          </View>
        ) : null}
        {[...slices, ...supplementalSlices].map((s, i) => {
          const supplemental = i >= slices.length;
          const share = !supplemental && arcTotal > 0 ? Math.round((s.valueMinor / arcTotal) * 100) : 0;
          // A supplemental row is not a slice of the ring, so there is nothing
          // for it to select — it stays a plain row.
          const selectable = !supplemental && s.valueMinor > 0;
          const isActive = selectable && active === i;
          return (
            // The row is the pointer's way in: `onHoverIn` is web-only and a no-op on native, where the tap does the same job.
            <Pressable
              key={`${s.label}-${i}`}
              disabled={!selectable}
              onPress={selectable ? () => focus.toggle(i) : undefined}
              onHoverIn={selectable ? () => focus.preview(i) : undefined}
              onHoverOut={selectable ? () => focus.endPreview(i) : undefined}
              accessibilityRole={selectable ? "button" : undefined}
              accessibilityState={selectable ? { selected: isActive } : undefined}
              accessibilityLabel={selectable
                ? `${s.label} · ${arcTotal > 0 ? `%${share} · ` : ""}${formatMinorCompact(s.valueMinor)}`
                : undefined}
              // `interactionSurface` owns the hover and pressed fill for the
              // whole app; the handlers above exist because the RING also has
              // to know, and a style callback may not set state.
              style={(state) => [
                {
                  gap: 6,
                  marginBottom: 2,
                  // Explicit inset: the legend is no card, so the default (reach the card's edge) would spill the fill into the gap beside the ring.
                  ...interactionBleed(spacing.xs),
                  // At 2px the lit band was thinner than the text inside it.
                  paddingVertical: spacing.xs,
                  borderRadius: radius.sm,
                },
                selectable
                  ? interactionSurface(palette, state, { base: isActive ? palette.primarySoft : "transparent" })
                  : null,
              ]}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                {supplemental ? (
                  <View
                    style={{
                      width: 9,
                      height: 9,
                      borderRadius: 3,
                      borderWidth: 1.5,
                      borderColor: palette.textSecondary,
                    }}
                  />
                ) : (
                  <View style={{ width: 9, height: 9, borderRadius: 3, backgroundColor: s.color }} />
                )}
                <Text style={[type.small, { color: palette.text, flex: 1, fontWeight: isActive ? weight.semibold : weight.regular }]}>{s.label}</Text>
                <Text
                  style={[type.small, { color: palette.textSecondary, fontVariant: ["tabular-nums"] }]}
                >
                  {supplemental
                    ? formatMinorCompact(s.valueMinor)
                    : `${arcTotal > 0 ? `%${share}` : ""} · ${formatMinorCompact(s.valueMinor)}`}
                </Text>
              </View>
              {!supplemental ? (
                <View style={{ marginLeft: 17, height: 4, borderRadius: 2, overflow: "hidden", backgroundColor: palette.surfaceAlt }}>
                  <View style={{ width: `${share}%`, height: "100%", borderRadius: 2, backgroundColor: s.color }} />
                </View>
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

interface LineSeries {
  label: string;
  color: string;
  /** One value per x slot (minor units); null = missing. */
  points: (number | null)[];
}

/**
 * Turn a run of points into a smooth path: Catmull-Rom as cubic Bézier, so the curve passes through every real value.
 * Control points are clamped into their segment's range, or a spike after a flat run dips below zero and draws a value that never existed.
 */
function smoothPath(points: { x: number; y: number }[]): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M${points[0]!.x},${points[0]!.y}`;
  let d = `M${points[0]!.x},${points[0]!.y}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const p3 = points[i + 2] ?? p2;
    const lo = Math.min(p1.y, p2.y);
    const hi = Math.max(p1.y, p2.y);
    const clamp = (value: number) => Math.min(hi, Math.max(lo, value));
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = clamp(p1.y + (p2.y - p0.y) / 6);
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = clamp(p2.y - (p3.y - p1.y) / 6);
    d += ` C${c1x},${c1y} ${c2x},${c2y} ${p2.x},${p2.y}`;
  }
  return d;
}

/** Contiguous runs of real values; a null breaks the line rather than bridging it. */
function segmentsOf(points: (number | null)[]): number[][] {
  const runs: number[][] = [];
  let run: number[] = [];
  points.forEach((value, index) => {
    if (value == null) {
      if (run.length) runs.push(run);
      run = [];
    } else {
      run.push(index);
    }
  });
  if (run.length) runs.push(run);
  return runs;
}

/** The floating value box the bars show for a chosen column. Absolutely positioned: the chart must be the same height with a finger on it, or it moves under the finger. */
function ChartReadout({ text }: { text: string }) {
  const { palette, scheme } = useTheme();
  const flat = useReduceTransparency();
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: 0, alignItems: "center" }}>
      <View
        style={{
          ...pane(scheme, "thick", flat),
          borderRadius: radius.sm,
          paddingHorizontal: spacing.sm,
          paddingVertical: 2,
          maxWidth: "100%",
        }}
      >
        <Text style={[type.small, { color: palette.text, textAlign: "center" }]}>{text}</Text>
      </View>
    </View>
  );
}

/** Multi-series line chart on a ruled field: a tinted plot ruled both ways, the value axis labelled down the left, the zero line at full strength. */
export function Lines({
  series,
  xLabels,
  height = 200,
  width = 320,
  baseline = "zero",
}: {
  series: LineSeries[];
  xLabels: string[];
  height?: number;
  width?: number;
  /** Where the axis starts: `zero` for money over time (else a wobble becomes a cliff); `range` for a price, which zero would flatten. */
  baseline?: "zero" | "range";
}) {
  const { palette } = useTheme();
  // No right gutter: the one series is named by the card's heading.
  const draw = useDrawIn(true, appMotion.draw, series.map((s) => `${s.label}:${s.points.join(",")}`).join("|"));
  const clipId = `line-reveal-${React.useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const lastIndex = Math.max(0, xLabels.length - 1);
  // The point being read; the last one with a value until a finger or a key chooses another. A shorter window clamps it.
  const [chosen, setChosen] = React.useState<number | null>(null);
  const newest = xLabels.reduce((last, _, at) => (series.some((item) => item.points[at] != null) ? at : last), 0);
  const index = Math.min(chosen ?? newest, lastIndex);
  const scrub = useScrub({ count: xLabels.length, index, onIndex: setChosen });
  const values = series.flatMap((s) => s.points.filter((p): p is number => p != null));
  if (values.length === 0) return null;
  const lowest = Math.min(...values);
  const highest = Math.max(...values);
  const min = baseline === "zero" ? Math.min(0, lowest) : lowest;
  // The `+ 1` is not cosmetic: `y()` divides by `max - min`, so a series whose
  // values never move (a pegged rate, an all-zero month) would divide by zero.
  const max = baseline === "zero" ? Math.max(highest, 1) : (highest > min ? highest : min + 1);
  // One chart is one ruler. Including the rounded ticks prevents a value just
  // below the compact threshold from producing a rounded million tick in the
  // long exact format.
  const TICKS = 5;
  const ticks = Array.from({ length: TICKS }, (_, i) => max - ((max - min) / (TICKS - 1)) * i);
  const axisScale = chartAxisScale([...values, ...ticks]);
  // Same two steps `Bars` picks between; the gutter is measured from the size drawn.
  const axisFontSize = shouldUseLargeAxisType(width) ? chart.axisFontSizeLarge : chart.axisFontSize;
  const padding = { left: chartAxisLabelGutter(ticks, axisFontSize, 54, axisScale), right: 12, top: 12, bottom: 24 };
  const plotW = width - padding.left - padding.right;
  const plotH = height - padding.top - padding.bottom;
  const x = (i: number) => padding.left + (xLabels.length <= 1 ? plotW / 2 : (i / (xLabels.length - 1)) * plotW);
  const y = (v: number) => padding.top + plotH - ((v - min) / (max - min)) * plotH;
  const chartSummary = tr.a11y.lineChart(series.map((item) => {
    const itemValues = item.points
      .map((point, index) => point == null ? null : `${xLabels[index] ?? index + 1}: ${formatMinorCompact(point)}`)
      .filter((point): point is string => point != null)
      .join(", ");
    return `${item.label}: ${itemValues}`;
  }).join(". "));

  // One rule for the gridlines and the labels, counted by how wide the plot is and how long the labels are.
  // 0.66em, not the value gutter's 0.72em: that one guards a clip, while these mixed-case words average narrower and 0.72 drops a thirty-day range from four dates to three.
  const widestLabel = xLabels.reduce((widest, label) => Math.max(widest, label.length), 0);
  // The two end labels are anchored to the plot edges rather than centred, so
  // the gap either side of them has to carry one and a half labels between
  // midpoints rather than one.
  const minLabelGap = widestLabel * axisFontSize * 0.66 * 1.5 + spacing.md;
  const labelStep = Math.max(
    1,
    // Never more than the six a wide chart was already drawing…
    Math.ceil(xLabels.length / 6),
    // …and never so many that two of them touch. Slots are counted between
    // LABELLED indices, not across the whole plot: the last labelled slot is
    // rarely the last point, so the labels span a fraction of the width and a
    // count fitted to the full plot overflows that fraction.
    Math.ceil(minLabelGap * Math.max(1, xLabels.length - 1) / Math.max(1, plotW)),
  );
  const labelledIndex = (index: number): boolean => index % labelStep === 0;

  const read = {
    x: x(index),
    label: xLabels[index] ?? String(index + 1),
    points: series
      .map((item) => ({ label: item.label, point: item.points[index] ?? null, color: item.color }))
      .filter((reading): reading is { label: string; point: number; color: string } => reading.point != null),
  };
  const reading = read.points.length === 0 ? read.label : `${read.label} · ${read.points.map(({ point }) => formatMinorCompact(point)).join(" · ")}`;

  return (
    <View>
      <Text aria-hidden style={[type.label, { color: palette.text, marginBottom: spacing.xs, fontVariant: ["tabular-nums"] }]}>{reading}</Text>
      <View accessible accessibilityRole="image" accessibilityLabel={chartSummary}>
      <Svg accessible={false} width={width} height={height}>
        <Defs>
          <ClipPath id={clipId}>
            <AnimatedRect
              x={padding.left}
              y={0}
              height={height}
              width={draw.interpolate({ inputRange: [0, 1], outputRange: [0, plotW] })}
            />
          </ClipPath>
        </Defs>
        <Rect
          x={padding.left}
          y={padding.top}
          width={plotW}
          height={plotH}
          rx={radius.sm}
          fill={palette.surfaceAlt}
        />
        {ticks.map((value) => (
          <React.Fragment key={`h${value}`}>
            <SvgLine
              x1={padding.left}
              y1={y(value)}
              x2={padding.left + plotW}
              y2={y(value)}
              stroke={palette.controlBorder}
              strokeWidth={1}
              opacity={Math.abs(value) < 1 ? chart.baselineOpacity : chart.gridOpacity}
            />
            <SvgText
              x={padding.left - 8}
              y={y(value) + 3}
              fontWeight={weight.medium}
              fontSize={axisFontSize}
              fill={palette.textSecondary}
              textAnchor="end"
            >
              {formatChartAxis(Math.round(value), axisScale)}
            </SvgText>
          </React.Fragment>
        ))}
        {xLabels.map((_, i) => labelledIndex(i) ? (
          <SvgLine
            key={`v${i}`}
            x1={x(i)}
            y1={padding.top}
            x2={x(i)}
            y2={padding.top + plotH}
            stroke={palette.controlBorder}
            strokeWidth={1}
            opacity={chart.gridOpacity - 0.06}
          />
        ) : null)}
        {series.map((s) => {
          const runs = segmentsOf(s.points);
          const end = s.points.reduce<number>((last, point, at) => (point != null ? at : last), -1);
          return (
            <React.Fragment key={s.label}>
              {runs.map((run) => {
                const pts = run.map((i) => ({ x: x(i), y: y(s.points[i]!) }));
                const line = smoothPath(pts);
                // The fill closes the same curve down to the axis floor, which is the axis's own start: on a price axis zero would wash a band over the x labels.
                const floor = y(baseline === "zero" ? 0 : min);
                const area = `${line} L${pts.at(-1)!.x},${floor} L${pts[0]!.x},${floor} Z`;
                const length = polylineLength(pts);
                return (
                  <React.Fragment key={run[0]}>
                    <Path d={area} fill={s.color} opacity={0.12} clipPath={`url(#${clipId})`} />
                    <AnimatedPath
                      d={line}
                      stroke={s.color}
                      strokeWidth={chart.lineWidth}
                      fill="none"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={[length, length]}
                      strokeDashoffset={draw.interpolate({ inputRange: [0, 1], outputRange: [length, 0] })}
                    />
                  </React.Fragment>
                );
              })}
              {/* Each series ends at its own last value, which is not always the newest month. */}
              {end >= 0 ? <Circle cx={x(end)} cy={y(s.points[end]!)} r={chart.markerRadius} fill={s.color} stroke={palette.surface} strokeWidth={2} /> : null}
            </React.Fragment>
          );
        })}
        {xLabels.map((l, i) =>
          labelledIndex(i) ? (
            <SvgText
              key={`x${i}`}
              x={x(i)}
              y={height - 6}
              fontWeight={weight.medium}
              fontSize={axisFontSize}
              fill={palette.textSecondary}
              // Centred everywhere but the two ends, which have nothing to
              // spread into: half of a centred first label lay across the value
              // gutter, and half of a centred last one outside the SVG.
              textAnchor={i === 0 ? "start" : i === lastIndex ? "end" : "middle"}
            >
              {l}
            </SvgText>
          ) : null,
        )}
        {/* The rule under the markers, so a point is never covered by the line saying which one it is. */}
        {chosen == null ? null : <SvgLine x1={read.x} y1={padding.top} x2={read.x} y2={padding.top + plotH} stroke={palette.textSecondary} strokeWidth={1} />}
        {chosen == null ? null : read.points.map((point) => (
          <Circle key={point.label} cx={read.x} cy={y(point.point)} r={chart.markerRadius} fill={point.color} stroke={palette.surface} strokeWidth={2} />
        ))}
      </Svg>
      </View>
      <View {...scrub} accessibilityLabel={tr.analysis.chartRead} aria-valuetext={reading} style={[scrub.style, { position: "absolute", left: padding.left, right: padding.right, bottom: 0, height }]} />
    </View>
  );
}

interface BarGroup {
  label: string;
  /** One value per series (minor units); null/0 renders no bar. */
  values: (number | null)[];
}

/** Axis labels communicate scale, not ledger precision. Keep the shared money
 * formatter in the value strip and use the app's own Mn/Mr/Tr vocabulary on a
 * large chart. */
type ChartAxisScale = "full" | CompactMoneyScale;

function chartAxisScale(values: readonly (number | null)[]): ChartAxisScale {
  const largestMinor = values.reduce<number>(
    (largest, value) => value == null || !Number.isFinite(value) ? largest : Math.max(largest, Math.abs(value)),
    0,
  );
  const roundedLargestMinor = Math.round(largestMinor);
  return usesCompactMoneyScale(roundedLargestMinor) ? compactMoneyScale(roundedLargestMinor) : "full";
}

function formatChartAxis(valueMinor: number, scale: ChartAxisScale = "full"): string {
  const roundedMinor = Math.round(valueMinor);
  return scale === "full"
    ? formatMinorCompact(roundedMinor)
    : formatMinorCompactAtScale(roundedMinor, scale);
}

/** Reserves the ink width of the longest ruler label: SVG clips text starting outside its viewBox, so the gutter uses Inter's 0.72em numeric-advance ceiling. */
function chartAxisLabelGutter(values: number[], fontSize: number, minimum: number, scale: ChartAxisScale): number {
  const longest = values.reduce((width, value) => Math.max(width, formatChartAxis(value, scale).length), 0);
  return Math.ceil(Math.max(minimum, longest * fontSize * 0.72 + 12));
}

/** Bar geometry with square baseline corners and rounded data-end corners. */
function barShape(x: number, top: number, width: number, height: number, positive: boolean): string {
  const bottom = top + height;
  const curve = Math.min(4, width / 2, height / 2);
  if (positive) {
    return [
      `M${x},${bottom}`,
      `L${x},${top + curve}`,
      `Q${x},${top} ${x + curve},${top}`,
      `H${x + width - curve}`,
      `Q${x + width},${top} ${x + width},${top + curve}`,
      `V${bottom}`,
      "Z",
    ].join(" ");
  }
  return [
    `M${x},${top}`,
    `H${x + width}`,
    `V${bottom - curve}`,
    `Q${x + width},${bottom} ${x + width - curve},${bottom}`,
    `H${x + curve}`,
    `Q${x},${bottom} ${x},${bottom - curve}`,
    `V${top}`,
    "Z",
  ].join(" ");
}

/**
 * Grouped vertical bars: one cluster per x slot, one bar per series, signed values below a shared zero line.
 * Full-precision amounts are real text below the plot, not SVG labels, which are unreadable under Dynamic Type.
 */
export function Bars({
  groups,
  series,
  height = 190,
  width = 320,
}: {
  groups: BarGroup[];
  series: { label: string; color: string }[];
  height?: number;
  width?: number;
}) {
  const { palette } = useTheme();
  const draw = useDrawIn(true, appMotion.draw, groups.map((g) => `${g.label}:${g.values.join(",")}`).join("|"));
  const clipId = `bar-reveal-${React.useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  // Which column the reader is asking about, or `null`: x labels are thinned to six, so touching a column names it and prints its series without changing the chart's height.
  const focus = useChartFocus();
  const activeGroup = focus.active;
  const axis = resolveBarAxis(groups.flatMap((g) => g.values));
  if (!axis || groups.length === 0) return null;
  const { min, max, ticks } = axis;
  const span = Math.max(axis.step, max - min);
  const axisFontSize = shouldUseLargeAxisType(width) ? chart.axisFontSizeLarge : chart.axisFontSize;
  const axisScale = chartAxisScale([
    ...groups.flatMap((group) => group.values),
    ...ticks,
    ...axis.valueTicks,
  ]);
  const pad = {
    left: chartAxisLabelGutter([...ticks, ...axis.valueTicks], axisFontSize, shouldUseLargeAxisType(width) ? 64 : 58, axisScale),
    right: 10,
    top: 14,
    bottom: 28,
  };
  const plotW = Math.max(1, width - pad.left - pad.right);
  const plotH = height - pad.top - pad.bottom;
  const groupW = plotW / groups.length;
  const barGap = 2;
  const nSeries = Math.max(series.length, 1);
  // A one-month chart can be 1000px wide on desktop. Let the ruled plot use
  // that space, but do not turn three data marks into billboard-sized blocks.
  const clusterW = Math.min(groupW * 0.68, nSeries * 108 + barGap * (nSeries - 1));
  const barW = Math.max(3, (clusterW - barGap * (nSeries - 1)) / nSeries);
  const y = (v: number) => pad.top + plotH - ((v - min) / span) * plotH;
  const zeroY = y(0);
  // Collision is about pixels, not amounts: a 190px plot with six rungs puts them 30px apart. Zero is structural and always survives.
  const labelGap = axisFontSize + 3;
  // One pass in priority order, keeping a tick only if it clears every label placed; the rules are drawn for every tick, only the text yields.
  const placed: number[] = [];
  const clears = (value: number) => placed.every((other) => Math.abs(y(value) - y(other)) >= labelGap);
  for (const value of axis.valueTicks) if (clears(value)) placed.push(value);
  if (ticks.includes(0) && clears(0)) placed.push(0);
  for (const tick of ticks) if (tick !== 0 && clears(tick)) placed.push(tick);
  const labelled = new Set(placed);
  const everyN = groups.length <= 6 ? 1 : Math.ceil(groups.length / 6);
  const visibleValueCount = groups.reduce(
    (count, group) => count + group.values.filter((value) => value != null && value !== 0).length,
    0,
  );
  const showValueLedger = groups.length <= 3 && visibleValueCount <= 9;
  const reading = activeGroup == null ? null : groups[activeGroup] ?? null;
  const readout = reading
    ? [
        reading.label,
        ...reading.values.flatMap((value, index) =>
          value == null
            ? []
            : [`${series[index]?.label ?? index + 1}: ${formatMinorCompact(value)}`],
        ),
      ].join(" · ")
    : null;
  const chartSummary = tr.a11y.barChart(groups.map((group) => {
    const groupValues = group.values.map((value, index) =>
      `${series[index]?.label ?? index + 1}: ${formatMinorCompact(value ?? 0)}`,
    ).join(", ");
    return `${group.label}: ${groupValues}`;
  }).join(". "));

  return (
    <View testID="bar-chart-frame">
      <View accessible accessibilityRole="image" accessibilityLabel={chartSummary}>
        <Svg accessible={false} width={width} height={height}>
          <Defs>
            <ClipPath id={clipId}>
              {/* Anchored on zero, so a negative bar grows downward and a
                  positive one upward — the reveal follows the sign rather than
                  wiping the plot from one edge. */}
              <AnimatedRect
                x={0}
                width={width}
                y={draw.interpolate({ inputRange: [0, 1], outputRange: [zeroY, pad.top] })}
                height={draw.interpolate({ inputRange: [0, 1], outputRange: [0, height] })}
              />
            </ClipPath>
          </Defs>
          <Rect
            x={pad.left}
            y={pad.top}
            width={plotW}
            height={plotH}
            rx={chart.barRadius}
            fill={palette.surfaceAlt}
          />
          {ticks.map((value) => (
            <React.Fragment key={`tick-${value}`}>
              <SvgLine
                x1={pad.left}
                y1={y(value)}
                x2={pad.left + plotW}
                y2={y(value)}
                stroke={palette.controlBorder}
                strokeWidth={Math.abs(value) < 1 ? 1.5 : 1}
                opacity={Math.abs(value) < 1 ? chart.baselineOpacity : chart.gridOpacity + 0.04}
                strokeDasharray={Math.abs(value) < 1 ? undefined : "3 5"}
              />
              {labelled.has(value) ? (
                <SvgText
                  testID="bar-axis-label"
                  x={pad.left - 8}
                  y={y(value) + axisFontSize * 0.36}
                  fontWeight={weight.semibold}
                  fontSize={axisFontSize}
                  fill={palette.textSecondary}
                  textAnchor="end"
                >
                  {formatChartAxis(value, axisScale)}
                </SvgText>
              ) : null}
            </React.Fragment>
          ))}
          {/* The real extremes, drawn over the ruler: a solid rule and the ink
              the rest of the app gives a figure, so "what is the tallest column
              actually worth" is answered on the axis instead of being rounded
              away by the nearest reference line. */}
          {axis.valueTicks.map((value) => (
            <React.Fragment key={`value-${value}`}>
              <SvgLine
                x1={pad.left}
                y1={y(value)}
                x2={pad.left + plotW}
                y2={y(value)}
                stroke={palette.textSecondary}
                strokeWidth={1}
                opacity={0.45}
              />
              <SvgText
                testID="bar-axis-value"
                x={pad.left - 8}
                y={y(value) + axisFontSize * 0.36}
                fontWeight={weight.bold}
                fontSize={axisFontSize}
                fill={palette.text}
                textAnchor="end"
              >
                {formatChartAxis(value, axisScale)}
              </SvgText>
            </React.Fragment>
          ))}
          {/* The chosen column, marked by the ground under it rather than by
              fading the others. Fading would take the categorical ramp below
              the 3:1 floor it only just clears — see `chart.donutLift` — and
              the band is drawn BEFORE the bars so it can never sit over a
              value.

              An ACCENT band with its own outline, and not the plot's surface
              pair. The pair was `surfaceAlt` for the plot and `surface` for
              the band, which is the card's own colour: the highlight therefore
              removed the plot's tint instead of adding anything, and the chart
              read as one lit panel with a hole punched wherever the pointer
              was — the selection appearing to switch OFF the column under it.
              A tint the surfaces do not use, plus a rule around it, can only
              ever read as "this one", on either theme and on whatever card the
              chart is placed. It is the same accent the ring's locked legend
              row takes, so the two charts answer a selection the same way. */}
          {activeGroup != null ? (
            <Rect
              x={pad.left + activeGroup * groupW}
              y={pad.top}
              width={groupW}
              height={plotH}
              rx={chart.barRadius}
              fill={palette.primarySoft}
              stroke={palette.primary}
              strokeWidth={1}
            />
          ) : null}
          {groups.map((g, gi) => {
            const gx = pad.left + gi * groupW + (groupW - clusterW) / 2;
            return g.values.map((v, si) => {
              if (v == null || v === 0) return null;
              const top = v > 0 ? y(v) : zeroY;
              const h = Math.abs(y(v) - zeroY);
              const bx = gx + si * (barW + barGap);
              const color = series[si]?.color ?? palette.primary;
              return (
                <React.Fragment key={`${gi}-${si}`}>
                  <Path d={barShape(bx, top, barW, Math.max(1, h), v > 0)} fill={color} clipPath={`url(#${clipId})`} />
                </React.Fragment>
              );
            });
          })}
          {groups.map((g, gi) =>
            gi % everyN === 0 || activeGroup === gi ? (
              <SvgText
                key={`l-${gi}`}
                x={pad.left + gi * groupW + groupW / 2}
                y={height - 7}
                fontWeight={weight.semibold}
                fontSize={chart.axisFontSizeLarge}
                fill={activeGroup === gi ? palette.text : palette.textSecondary}
                textAnchor="middle"
              >
                {g.label}
              </SvgText>
            ) : null,
          )}
        </Svg>
      </View>
      {/* One transparent strip per column, laid over the plot.
          Coordinates, not gestures: the strips are where the columns already
          are, so a hover and a tap resolve to the same group without either
          one measuring a touch position. A `Pressable` gives the pointer
          `onHoverIn` on web and the finger a press target on native, and
          `pointerEvents="box-none"` on the frame keeps the strips out of the
          way of anything drawn under them. */}
      {/* Outside the plot is "no column". Rendered before the strips so a
          column always wins the touch, and only the axis gutters and the space
          above and below the bars reach this. Without it a locked column could
          only be released by pressing that exact column again. */}
      <Pressable
        accessible={false}
        tabIndex={-1}
        importantForAccessibility="no-hide-descendants"
        onPress={focus.clear}
        style={[StyleSheet.absoluteFill, { zIndex: 0 }]}
      />
      <View
        pointerEvents="box-none"
        style={{ position: "absolute", left: pad.left, top: pad.top, width: plotW, height: plotH, flexDirection: "row", zIndex: 1 }}
      >
        {groups.map((group, groupIndex) => (
          <Pressable
            key={`hit-${group.label}-${groupIndex}`}
            style={{ flex: 1 }}
            // Twelve invisible strips per chart, so they must not be twelve
            // tab stops. The chart already carries its whole reading in one
            // `accessibilityLabel`; these exist for a finger and a pointer.
            accessible={false}
            tabIndex={-1}
            importantForAccessibility="no-hide-descendants"
            // Same two signals as the ring: a press LOCKS the column and
            // survives the pointer leaving; a hover only previews and cannot
            // displace a lock. Pressing the locked column releases it, and so
            // does the area outside the plot.
            onPress={() => focus.toggle(groupIndex)}
            onHoverIn={() => focus.preview(groupIndex)}
            onHoverOut={() => focus.endPreview(groupIndex)}
          />
        ))}
      </View>
      {readout ? <ChartReadout text={readout} /> : null}
      {showValueLedger ? (
        <View
          style={{
            width,
            flexDirection: "row",
            borderTopWidth: 1,
            borderColor: palette.border,
            marginTop: spacing.sm,
          }}
        >
          {groups.map((group, groupIndex) => (
            <View
              key={`values-${group.label}`}
              style={{
                flex: 1,
                minWidth: 0,
                gap: spacing.sm,
                paddingTop: spacing.sm,
                paddingHorizontal: spacing.sm,
                borderLeftWidth: groupIndex === 0 ? 0 : 1,
                borderColor: palette.border,
              }}
            >
              <Text
                style={[
                  type.small,
                  {
                    color: palette.textSecondary,
                    fontWeight: weight.semibold,
                    textAlign: groups.length === 1 ? "left" : "center",
                  },
                ]}
              >
                {group.label}
              </Text>
              <View
                style={{
                  flexDirection: groups.length === 1 ? "row" : "column",
                  flexWrap: "wrap",
                  gap: spacing.sm,
                }}
              >
                {group.values.map((value, seriesIndex) => {
                  if (value == null) return null;
                  const item = series[seriesIndex];
                  return (
                    <View
                      key={`${group.label}-${item?.label ?? seriesIndex}`}
                      style={{
                        flexGrow: groups.length === 1 ? 1 : 0,
                        flexBasis: groups.length === 1 ? 120 : "auto",
                        minWidth: 0,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 7,
                      }}
                    >
                      <View
                        accessible={false}
                        style={{
                          width: 3,
                          alignSelf: "stretch",
                          minHeight: 30,
                          borderRadius: 2,
                          backgroundColor: item?.color ?? palette.primary,
                        }}
                      />
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text style={[type.small, { color: palette.textSecondary }]}>
                          {item?.label ?? seriesIndex + 1}
                        </Text>
                        {/* The one money primitive owns the shared compact unit
                            and the size ladder; the chart does not choose a
                            second format for its value ledger. */}
                        <View style={{ minHeight: Math.round(appType.amountCell.fontSize * 1.4), justifyContent: "flex-end" }}>
                        <Amount
                          testID="bar-value-label"
                          minor={value}
                          colorized={false}
                          color={palette.text}
                          style={{ textAlign: groups.length === 1 ? "left" : "center" }}
                        />
                        </View>
                      </View>
                    </View>
                  );
                })}
              </View>
            </View>
          ))}
        </View>
      ) : series.length > 1 ? (
        <View style={{ flexDirection: "row", gap: spacing.md, justifyContent: "center", marginTop: 2 }}>
          {series.map((s) => (
            <View key={s.label} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: s.color }} />
              <Text style={[type.small, { color: palette.textSecondary }]}>{s.label}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function polar(cx: number, cy: number, r: number, deg: number) {
  const rad = (deg * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const start = polar(cx, cy, r, startDeg);
  const end = polar(cx, cy, r, endDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${start.x} ${start.y} A ${r} ${r} 0 ${largeArc} 1 ${end.x} ${end.y}`;
}
