/**
 * Helix's own text roles, amounts and small status marks. Leaf layer: renders no other Helix component, so nothing
 * here can join an import cycle. `components.tsx` re-exports it.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Animated,
  Easing,
  Platform,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type StyleProp,
  type TextProps,
  type TextStyle,
  type ViewProps,
  type ViewStyle,
  type TextInstance,
} from "react-native";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import type { LucideIcon } from "lucide-react-native";
import { formatMinorCompact } from "../domain/money";
import { initialAmountFontSize, nextAmountFontSize, type AmountScale, shouldMeasureAmountFit } from "./amount-layout";
import { initialsBadgeColor } from "./badge-color";
import { Button } from "../kit/ui/controls";
import { useReducedMotion } from "../kit/ui/motion";
import { useCountUp } from "./motion-primitives";
import { upperTR } from "../i18n/tr";
import { appMotion, appType, controlSize, generatedBadgeForeground, iconSize, motion, radius, spacing, staggerDelay, type, useTheme, weight } from "./theme";

/**
 * The chevron on anything that opens and closes.
 *
 * Every disclosure in the app swapped one glyph for another — `ChevronUp` for
 * `ChevronDown` — which is a cut, and a cut in the one control whose entire job
 * is to say that something is about to move. One glyph, rotated, is also one
 * icon import instead of two at each call site.
 */
export function DisclosureChevron({
  open,
  size = iconSize.control,
  color,
}: {
  open: boolean;
  size?: number;
  color?: string;
}) {
  const { palette } = useTheme();
  const reducedMotion = useReducedMotion();
  const [progress] = useState(() => new Animated.Value(open ? 1 : 0));
  const settled = useRef(open);
  useEffect(() => {
    // A list of thirty closed disclosures should not run thirty 120ms
    // animations from a value to itself just because they mounted.
    if (settled.current === open) return;
    settled.current = open;
    if (reducedMotion) {
      progress.setValue(open ? 1 : 0);
      return;
    }
    const animation = Animated.timing(progress, {
      toValue: open ? 1 : 0,
      duration: motion.feedback,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== "web",
    });
    animation.start();
    return () => animation.stop();
  }, [open, progress, reducedMotion]);
  return (
    <Animated.View
      accessible={false}
      style={{ transform: [{ rotate: progress.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "180deg"] }) }] }}
    >
      <ChevronDown accessible={false} size={size} color={color ?? palette.textSecondary} strokeWidth={2} />
    </Animated.View>
  );
}

/** Shared reduced-motion-aware entrance. */
export function FadeIn({
  children,
  delay = 0,
  rise = true,
  style,
  replayToken,
  testID,
  accessibilityRole,
  accessibilityLiveRegion,
}: {
  children: ReactNode;
  delay?: number;
  /**
   * Whether it lifts into place as well as fading.
   *
   * A block that REPLACES another one in the same box must not: the tour's
   * slides are keyed on the step, so each "next" restarted the rise and the
   * whole card visibly hopped. Something arriving into empty space still
   * lifts; something taking another's seat only fades.
   */
  rise?: boolean;
  style?: StyleProp<ViewStyle>;
  /** Reset and replay without remounting the child tree. */
  replayToken?: string | number;
  testID?: string;
  accessibilityRole?: ViewProps["accessibilityRole"];
  accessibilityLiveRegion?: ViewProps["accessibilityLiveRegion"];
}) {
  const [progress] = useState(() => new Animated.Value(0));
  const reducedMotion = useReducedMotion();
  useEffect(() => {
    if (reducedMotion) {
      progress.setValue(1);
      return;
    }
    progress.setValue(0);
    const anim = Animated.spring(progress, {
      toValue: 1,
      delay,
      useNativeDriver: Platform.OS !== "web",
      ...motion.spring.entrance,
    });
    anim.start();
    return () => anim.stop();
  }, [progress, delay, reducedMotion, replayToken]);
  return (
    <Animated.View
      testID={testID}
      accessibilityRole={accessibilityRole}
      accessibilityLiveRegion={accessibilityLiveRegion}
      style={[
        {
          opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: "clamp" }),
          transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [rise ? 10 : 0, 0] }) }],
        },
        style,
      ]}
    >
      {children}
    </Animated.View>
  );
}

export function Row({ children, style, gap = spacing.md, ...props }: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  gap?: number;
} & Omit<ViewProps, "children" | "style">) {
  return <View {...props} style={[{ flexDirection: "row", alignItems: "center", gap }, style]}>{children}</View>;
}

export function Spread({ children, style, ...props }: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
} & Omit<ViewProps, "children" | "style">) {
  return <View {...props} style={[{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }, style]}>{children}</View>;
}

export function Title({ children }: { children: ReactNode }) {
  const { palette } = useTheme();
  return <Text accessibilityRole="header" style={[type.title, { color: palette.textStrong, marginBottom: spacing.md }]}>{children}</Text>;
}

export function Heading({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  const { palette } = useTheme();
  return <Text accessibilityRole="header" style={[type.heading, { color: palette.text, marginVertical: spacing.sm }, style]}>{children}</Text>;
}

/**
 * The small capital line that names the block under it.
 *
 * One component, so the ten hand-written eyebrows cannot go on disagreeing
 * about size, weight and letter-spacing — five recipes for one job.
 *
 * The CASING is done differently on each platform, and deliberately:
 *
 * Web keeps `textTransform`. The document is `lang="tr"`, and browsers case
 * per the document language, so it is already correct there — and it leaves
 * the real string in the DOM, which is what a screen reader reads. Uppercasing
 * the text itself would hand assistive technology "GÜNCEL BAKİYE", which some
 * screen readers spell out letter by letter.
 *
 * Native has neither of those. React Native's transform has no locale and maps
 * "i" to "I" rather than "İ" — GÜNCEL BAKIYE, NISAN, HAZIRAN, EKIM on the
 * shipped iOS and Android builds. So the string is cased here, correctly, and
 * the untouched original is handed to accessibility alongside it.
 */
export function Eyebrow({
  children,
  color,
  style,
}: {
  children: string;
  color?: string;
  style?: StyleProp<TextStyle>;
}) {
  const { palette } = useTheme();
  const web = Platform.OS === "web";
  return (
    <Text
      accessibilityLabel={web ? undefined : children}
      style={[
        appType.eyebrow,
        { color: color ?? palette.textSecondary },
        web && { textTransform: "uppercase" as const },
        style,
      ]}
    >
      {web ? children : upperTR(children)}
    </Text>
  );
}

export function Label({
  children,
  style,
  ...props
}: {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
} & Omit<TextProps, "children" | "style">) {
  const { palette } = useTheme();
  return <Text {...props} style={[type.label, { color: palette.textSecondary, marginBottom: spacing.xs + 2 }, style]}>{children}</Text>;
}

interface AmountProps {
  minor: number;
  currency?: string;
  large?: boolean;
  hero?: boolean;
  colorized?: boolean;
  color?: string;
  /**
   * Count to its value instead of appearing at it, on every arrival.
   *
   * Opt-in, and only for a surface's ONE hero figure. A table of amounts must
   * never do this: twelve numbers moving at once is noise, and the ledger's
   * whole job is to be read. The accessible label always carries the settled
   * figure, so assistive technology never hears the intermediate frames.
   */
  count?: boolean;
  /** Spoken settled figure when the visible text intentionally uses compact notation. */
  accessibilityLabel?: string;
  style?: StyleProp<TextStyle>;
  testID?: string;
}

/**
 * Money.
 *
 * Two components, one prop, and the split is the point: the ledger renders
 * hundreds of these, so the counting hook — and the navigation subscription it
 * needs to know when the screen was re-entered — must not exist on a cell that
 * never counts. Only the figure that asked for it pays for it.
 */
export function Amount(props: AmountProps) {
  return props.count ? <CountingAmount {...props} /> : <Figure {...props} />;
}

function CountingAmount(props: AmountProps) {
  return <Figure {...props} shownMinor={useCountUp(props.minor)} />;
}

function Figure({
  minor,
  currency = "TRY",
  large,
  hero,
  colorized = true,
  color,
  accessibilityLabel,
  style,
  testID,
  shownMinor,
}: AmountProps & { shownMinor?: number }) {
  const { palette } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const role = large || hero ? type.amount : appType.amountCell;
  const shown = shownMinor ?? minor;
  const resolved = color ?? (colorized && minor < 0 ? palette.negativeText : palette.text);
  const formatted = formatMinorCompact(shown, currency);
  const settled = formatMinorCompact(minor, currency);
  const scale: AmountScale = hero ? "hero" : large ? "large" : "regular";
  const requestedFontSize = StyleSheet.flatten(style)?.fontSize;
  const initialSize = typeof requestedFontSize === "number"
    ? Math.min(initialAmountFontSize(scale), requestedFontSize)
    : initialAmountFontSize(scale);
  // Width/font-scale changes start a fresh fit pass so rotation and Dynamic
  // Type can shrink or grow without opting out of system font scaling.
  const fitKey = `${settled}|${scale}|${width}|${fontScale}|${initialSize}`;
  const [fit, setFit] = useState({ key: fitKey, size: initialSize });
  const fittedSize = fit.key === fitKey ? fit.size : initialSize;
  const textRef = useRef<TextInstance>(null);
  const availableWidth = useRef(0);
  const intrinsicWidth = useRef(0);
  // The caller named a font size, so it has already decided what fits.
  const fitsItself = typeof requestedFontSize !== "number";
  const shouldProbeOverflow = shouldMeasureAmountFit(scale, formatted, !fitsItself);
  const shrinkToNextStep = () => {
    const next = nextAmountFontSize(scale, fittedSize);
    if (next !== fittedSize) setFit({ key: fitKey, size: next });
  };
  useEffect(() => {
    if (Platform.OS !== "web" || !shouldProbeOverflow) return;
    const webNode = textRef.current as unknown as { scrollWidth?: number; clientWidth?: number } | null;
    if ((webNode?.scrollWidth ?? 0) <= (webNode?.clientWidth ?? 0) + 1) return;
    const next = nextAmountFontSize(scale, fittedSize);
    if (next !== fittedSize) setFit({ key: fitKey, size: next });
  }, [fitKey, fittedSize, formatted, scale, shouldProbeOverflow]);
  return (
    <Text
      ref={textRef}
      testID={testID}
      selectable
      accessibilityLabel={accessibilityLabel ?? settled}
      // No measurement at all when the caller named the font size. Both
      // handlers below exist to run the fit ladder, and react-native-web
      // implements `onLayout` with a ResizeObserver PER ELEMENT — so a ledger
      // that paints 504 amounts was carrying 504 observers, each doing a
      // `scrollWidth` read (a forced synchronous layout) every time anything
      // moved. Pinning a column moves everything. The ledger derives one size
      // per column from `ledgerCellWidth` and the widest amount in it before
      // it renders a single cell, so there is nothing here left to discover.
      onTextLayout={fitsItself ? (event) => {
        const widestLine = Math.max(...event.nativeEvent.lines.map((line) => line.width), 0);
        intrinsicWidth.current = widestLine;
        if (
          event.nativeEvent.lines.length <= 1
          && (availableWidth.current <= 0 || widestLine <= availableWidth.current + 1)
        ) return;
        shrinkToNextStep();
      } : undefined}
      onLayout={fitsItself ? (event) => {
        // RN Web does not consistently dispatch onTextLayout. The DOM overflow
        // probe below catches a nowrap value whose glyphs are wider than its
        // flexed box; native still uses the line width and height signals.
        const layout = event.nativeEvent.layout;
        availableWidth.current = layout.width;
        const webNode = textRef.current as unknown as { scrollWidth?: number } | null;
        if (typeof webNode?.scrollWidth === "number") intrinsicWidth.current = webNode.scrollWidth;
        const singleLineBudget = fittedSize * fontScale * 1.7;
        if (layout.height > singleLineBudget || (shouldProbeOverflow && intrinsicWidth.current > layout.width + 1)) shrinkToNextStep();
      } : undefined}
      style={[
        role,
        { color: resolved, ...(large || hero ? { alignSelf: "stretch" as const } : null), flexShrink: 1, textAlign: "right" },
        style,
        // A caller may request a smaller starting role, but never gets to
        // override a measured fit on the final style layer. That override was
        // why a long negative figure could wrap again after Amount had already
        // walked down its font ladder.
        {
          fontSize: fittedSize,
          // With the size: the fit reads a line box left at the role's own as a second line, and shrinks to the end.
          lineHeight: Math.ceil((fittedSize * role.lineHeight) / role.fontSize),
          minWidth: 0,
          maxWidth: "100%",
          ...(Platform.OS === "web" ? ({ whiteSpace: "nowrap" } as unknown as TextStyle) : {}),
        },
      ]}
    >
      {formatted}
    </Text>
  );
}

/** Placeholder shape for content not yet loaded. Slow and shallow; Reduce Motion holds it at the midpoint because the shape is the message. */
export function Skeleton({
  width,
  height,
  radius: cornerRadius = radius.sm,
  style,
}: {
  width?: number | `${number}%`;
  height: number;
  radius?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const { palette } = useTheme();
  const reducedMotion = useReducedMotion();
  const [pulse] = useState(() => new Animated.Value(reducedMotion ? 0.5 : 0));
  useEffect(() => {
    if (reducedMotion) {
      pulse.setValue(0.5);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: appMotion.loading, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0, duration: appMotion.loading, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, reducedMotion]);
  return (
    <Animated.View
      accessible={false}
      // The block is scenery while the real thing loads; the screen's own
      // `DataStateNotice` is what announces the wait.
      aria-hidden
      style={[
        {
          width,
          height,
          borderRadius: cornerRadius,
          backgroundColor: palette.surfaceAlt,
          opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] }),
        },
        style,
      ]}
    />
  );
}

/** Circular icon-only button (navigation arrows, close, inline actions). */

export function Badge({
  text,
  tone = "muted",
  icon: IconCmp,
  testID,
}: {
  text: string;
  tone?: "muted" | "positive" | "negative" | "success" | "error" | "warning" | "primary";
  icon?: LucideIcon;
  testID?: string;
}) {
  const { palette } = useTheme();
  const colors = {
    muted: { bg: palette.surfaceAlt, fg: palette.textSecondary },
    positive: { bg: palette.positive + "1F", fg: palette.positiveText },
    negative: { bg: palette.negative + "1F", fg: palette.negativeText },
    success: { bg: palette.success + "1F", fg: palette.successText },
    error: { bg: palette.error + "1F", fg: palette.errorText },
    warning: { bg: palette.warning + "1F", fg: palette.warningText },
    primary: { bg: palette.primarySoft, fg: palette.primaryText },
  }[tone];
  return (
    <View
      testID={testID}
      style={{
        backgroundColor: colors.bg,
        borderRadius: radius.full,
        paddingHorizontal: spacing.sm + 2,
        paddingVertical: 3,
        // No `alignSelf`. It cannot be right for both axes: `flex-start` hung
        // the badge from the top of a row whose label wrapped, and `center`
        // then overrode `alignItems: flex-end` on the stacked budget rows and
        // left their badges floating mid-row. The container knows which axis it
        // is — rows already centre, and a COLUMN caller states its own
        // alignment so the badge shrinks to its text instead of stretching.
        flexDirection: "row",
        alignItems: "center",
        gap: spacing.xs,
      }}
    >
      {IconCmp ? <IconCmp accessible={false} size={12} color={colors.fg} strokeWidth={2} /> : null}
      <Text style={[type.small, { color: colors.fg, fontWeight: weight.medium, flexShrink: 1 }]}>{text}</Text>
    </View>
  );
}

/** A ghost button whose 44pt target gives its transparent half back to the layout, so neighbours space from the words, not the box. */
const DISCLOSURE_SLACK = Math.round((controlSize.minimumTarget - 16) / 2);

export function InlineDisclosure(props: Parameters<typeof Button>[0]) {
  return (
    <View
      style={{
        alignSelf: "flex-start",
        marginTop: -DISCLOSURE_SLACK,
        // What is left after the slack is the form's own row gap, so the words
        // sit `spacing.md` from whatever follows them.
        marginBottom: spacing.md - DISCLOSURE_SLACK,
      }}
    >
      <Button {...props} size="sm" variant="ghost" />
    </View>
  );
}

/**
 * Progress as countable steps, not as a smear.
 *
 * The budget card already read this way and the owner liked it: ten segments
 * filling left to right says how much of the month is gone at a glance, and the
 * cascade says the figure was computed rather than painted. An instalment plan
 * has a natural step — 2 of 6 — so it takes one segment per instalment and the
 * bar answers "how many are left" without reading the label.
 *
 * `segments` is capped because past about a dozen the steps stop being
 * countable and a plain proportion is the honest picture.
 */
const MAX_SEGMENTS = 12;

export function SegmentBar({
  ratio,
  segments = 10,
  tone,
  height = 12,
}: {
  /** 0…1. Values outside are clamped, so an overspent budget fills completely. */
  ratio: number;
  segments?: number;
  tone?: string;
  height?: number;
}) {
  const { palette } = useTheme();
  const count = Math.max(1, Math.min(Math.round(segments), MAX_SEGMENTS));
  const filled = Math.max(0, Math.min(1, ratio));
  return (
    <View style={{ flexDirection: "row", gap: spacing.xs }}>
      {Array.from({ length: count }, (_, index) => {
        const segmentRatio = Math.max(0, Math.min(1, filled * count - index));
        return (
          <View
            key={index}
            style={{
              flex: 1,
              height,
              borderRadius: radius.sm - 2,
              backgroundColor: palette.surfaceAlt,
              overflow: "hidden",
            }}
          >
            {segmentRatio > 0 ? (
              <FadeIn
                delay={staggerDelay(index, count)}
                style={{
                  width: `${segmentRatio * 100}%` as `${number}%`,
                  height: "100%",
                  backgroundColor: tone ?? palette.positive,
                }}
              >
                <View />
              </FadeIn>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

export function InitialsBadge({ name, size = 36 }: { name: string; size?: number }) {
  const bg = initialsBadgeColor(name);
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toLocaleUpperCase("tr-TR") ?? "")
    .join("");
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: radius.md,
        backgroundColor: bg,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ color: generatedBadgeForeground, fontSize: size * 0.38, fontWeight: weight.semibold }}>{initials}</Text>
    </View>
  );
}
