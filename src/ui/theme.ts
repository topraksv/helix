/** The kit's design tokens, and what Helix alone adds to them: money's direction, its marks, its figures and its charts. */

import { createContext, useContext } from "react";
import type { MatrixColorToken } from "../domain/matrix-colors";
import {
  controlSize,
  isThemePreference,
  type Palette as KitPalette,
  type PaletteId,
  PALETTES,
  spacing,
  type ThemePreference,
  weight,
} from "../kit/ui/theme";

export * from "../kit/ui/theme";

export interface Palette extends KitPalette {
  /** `surface` renginin `EB` alpha eklenmiş hali. */
  surfaceTranslucent: string;
  /** Finansal yön rolleri; genel durum UI'ında kullanılmamalı. */
  positive: string;
  positiveText: string;
  negative: string;
  negativeText: string;
  /**
   * The fourth contextual-mark hue: a yellow between amber and green.
   *
   * It exists because Mali Tablo's marks need four hues a person can tell
   * apart at a glance, and the semantic set had three. `warning` is an amber at
   * hue ~34°; this sits at ~54°, which is the separation that makes "gecikti"
   * and "kontrol edilmeli" two different colours rather than two shades of the
   * same one. Not a status role: nothing outside the marks should reach for it.
   */
  caution: string;
  cautionText: string;
}

const CAUTION = {
  light: { caution: "#877E2B", cautionText: "#665F1D" },
  dark: { caution: "#C8C176", cautionText: "#DEDA9C" },
} as const;

/** Money's direction is the kit's own success and error, so income stays green and expense red in every palette. */
function financial(palette: KitPalette, scheme: "light" | "dark"): Palette {
  return {
    ...palette,
    surfaceTranslucent: palette.surface + "EB",
    positive: palette.success,
    positiveText: palette.successText,
    negative: palette.error,
    negativeText: palette.errorText,
    ...CAUTION[scheme],
  };
}

const schemes = (id: PaletteId) => ({
  light: financial(PALETTES[id].light, "light"),
  dark: financial(PALETTES[id].dark, "dark"),
});

/** The kit's palettes with Helix's roles; `PALETTES` stays the kit's own, which has no money in it. */
export const APP_PALETTES: Record<PaletteId, { light: Palette; dark: Palette }> = { clay: schemes("clay"), ocean: schemes("ocean"), sage: schemes("sage") };

export const DEFAULT_PALETTE_ID: PaletteId = "clay";

/** Varsayılan marka paletini kullanan eski kodlar için geriye uyumlu alias'lar. */
export const lightPalette = APP_PALETTES[DEFAULT_PALETTE_ID].light;
export const darkPalette = APP_PALETTES[DEFAULT_PALETTE_ID].dark;

/** Tanınmayan tema tercihi sistemi izler. */
export function resolveThemePreference(value: string | null): ThemePreference {
  return isThemePreference(value) ? value : "system";
}

/** A dashboard breathes more than the kit's list does. */
export const appDensity = {
  dashboard: { sectionGap: spacing.xl, cardPadding: spacing.xl, rowGap: spacing.md },
} as const;

/** The first-open tour's drawings: a skeleton of the screen each slide names, and its step dots. */
export const tour = { art: 122, text: 66, line: 5, block: 20, mark: 30, dot: { width: 6, active: 18 } } as const;

/** The launch mark's drawing, which the first screen waits for (`src/kit/ui/launch.tsx`). */
export const brandMark = { launch: { draw: 2000 } } as const;

export const appMotion = {
  loading: 1200,
  /** A chart drawing itself in once, after its data has settled. */
  draw: 1150,
  /** An error the user has to notice without being shouted at: three
   *  oscillations inside the standard duration. */
  shake: 320,
  toggleSpring: { speed: 20, bounciness: 6 },
  /**
   * A list arriving as a list rather than as a slab.
   *
   * `step` is the gap between neighbours and `budget` is the ceiling the whole
   * cascade must finish inside — past about half a second a stagger stops
   * reading as choreography and starts reading as lag, so a long list
   * compresses its step instead of running longer.
   */
  stagger: { step: 28, budget: 320 },
} as const;

/** The delay an item at `index` waits before entering. */
export function staggerDelay(index: number, count = 1): number {
  if (index <= 0) return 0;
  const step = count > 1
    ? Math.min(appMotion.stagger.step, appMotion.stagger.budget / (count - 1))
    : appMotion.stagger.step;
  return Math.min(index * step, appMotion.stagger.budget);
}

/** Shared chart grammar: series meaning is chosen by the caller, geometry is
 * chosen here. The palette supplies semantic colors; charts never invent one. */
export const chart = {
  gridOpacity: 0.18,
  baselineOpacity: 0.58,
  lineWidth: 2.5,
  donutWidth: 20,
  markerRadius: 4,
  barRadius: 4,
  // An axis label is a drawing input, one step under the type scale's floor; the centre sizes are ratios of the ring, which is drawn at 152, 236 or 300.
  axisFontSize: 10,
  axisFontSizeLarge: 11,
  centreLabelRatio: 0.062,
  centreValueRatio: 0.098,
  // A queried slice grows and the rest thin: emphasis by width, never by opacity, since any alpha breaks the ramp's 3:1.
  // `donutLift` thickens the chosen arc and `donutThin` narrows the rest, both about the same centre line.
  donutLift: 3,
  donutThin: 7,
} as const;

/** Categorical ramp outside the brand fan, separated by lightness as well as hue; the dark ramp keeps each hue. theme-contrast.test re-measures it. */
const chartSeries = {
  light: ["#9c3548", "#008a99", "#997026", "#005fa4", "#535f06", "#006853", "#007ec4", "#a56758"],
  dark: ["#dd6f7d", "#60c4d3", "#d8a95d", "#5f98e3", "#8d9741", "#50a58d", "#c7dffe", "#eaa594"],
} as const;

/** The series ramp for a scheme as a plain function, so a test can call what the hook memoizes. */
export function chartSeriesColors(scheme: "light" | "dark"): readonly string[] {
  return chartSeries[scheme];
}

export const appControlSize = { segmented: 52, inputAccessoryWidth: 42, inputAccessoryInset: 44 } as const;

export const loadingSize = {
  progressWidth: 120,
} as const;

/** A segmented control's width is per option, with a ceiling. */
const controlWidth = {
  segmentedPerOption: 132,
  segmentedMax: 560,
} as const;

export function segmentedMaxWidth(optionCount: number): number {
  return Math.min(optionCount * controlWidth.segmentedPerOption, controlWidth.segmentedMax);
}

export const appIconSize = { accessory: 18 } as const;

export const appStateOpacity = {
  /** A control that is present, explained and refused. */
  disabled: 0.45,
  dragActive: 0.96,
} as const;

/** Platform-neutral ordering plus the Android elevation for a picked-up row. */
export const layer = { dragActive: 10 } as const;
export const elevation = { dragActive: 6 } as const;

const TABULAR = ["tabular-nums"] as "tabular-nums"[];

/** The roles Helix adds to the kit's `type`; each line box is the kit role's of the same size. */
export const appType = {
  /** A figure in a row or a cell; `amount` is the kit's hero figure. */
  amountCell: { fontSize: 15, fontWeight: weight.semibold, lineHeight: 20, fontVariant: TABULAR },
  amountSm: { fontSize: 12, fontWeight: weight.medium, lineHeight: 16, fontVariant: TABULAR },
  moneyInput: { fontSize: 17, fontWeight: weight.semibold, lineHeight: 23, fontVariant: TABULAR },
  /** No textTransform: it is locale-blind and turns Turkish "i" into "I"; use upperTR. */
  eyebrow: { fontSize: 11, fontWeight: weight.semibold, lineHeight: 15, letterSpacing: 1 },
  /** The smallest text the app is allowed to draw: markers, eyebrows, the
   *  caption under a dense tile. */
  micro: { fontSize: 11, fontWeight: weight.medium, lineHeight: 15 },
} as const;

/**
 * The dense action tile used by equal-width action rails.
 *
 * The rail has one row for an icon, one for its title and one for its
 * explanation. Its height therefore belongs to the same token contract as
 * the spacing and type it contains; a screen must not guess a pixel height
 * when a Turkish title wraps on a narrow column.
 */
export const actionTile = {
  padding: spacing.sm,
  gap: spacing.xs,
  iconSize: controlSize.compact,
  lineBox: appType.micro.fontSize * 1.2,
  lines: {
    wide: { label: 1, caption: 1 },
    compact: { label: 3, caption: 2 },
  },
} as const;

export function actionTileMetrics(compact: boolean) {
  const lines = compact ? actionTile.lines.compact : actionTile.lines.wide;
  const labelHeight = actionTile.lineBox * lines.label;
  const captionHeight = actionTile.lineBox * lines.caption;
  return {
    padding: actionTile.padding,
    gap: actionTile.gap,
    iconSize: actionTile.iconSize,
    lineBox: actionTile.lineBox,
    labelHeight,
    captionHeight,
    height: actionTile.padding * 2
      + actionTile.iconSize
      + actionTile.gap * 2
      + labelHeight
      + captionHeight,
  } as const;
}

/** The balance instrument stays neutral so the money outranks the theme. */
export function heroSurface(
  palette: Palette,
  scheme: "light" | "dark",
): { fill: string; ink: string } {
  return {
    fill: scheme === "light" ? palette.surface : palette.surfaceAlt,
    ink: palette.textStrong,
  };
}

/** Deterministik rozet renkleri için saf beyaz olmayan sabit foreground. */
export const generatedBadgeForeground = "#FBF6F1";

interface Theme {
  palette: Palette;
  scheme: "light" | "dark";
  paletteId: PaletteId;
  /** What the person chose; `scheme` is what it resolves to now. */
  preference: ThemePreference;
}

export const ThemeContext = createContext<Theme>({
  palette: lightPalette,
  scheme: "light",
  paletteId: DEFAULT_PALETTE_ID,
  preference: "system",
});

export function useTheme(): Theme {
  return useContext(ThemeContext);
}

/** 35% tint: the four hues separate while palette.text on the cell stays past AA. */
const MATRIX_MARK_FILL_ALPHA = "59";

const MARK_ROLE = { green: "success", yellow: "caution", orange: "warning", red: "error" } as const;

/**
 * A contextual mark from roles the theme already measures. `edge` is the full-strength 3px rule, `fill` the wash,
 * `ink` a mark on the fill (3:1, WCAG 1.4.11).
 */
export function matrixColorStyle(
  palette: Palette,
  token: MatrixColorToken,
): { fill: string; edge: string; ink: string } {
  const role = MARK_ROLE[token];
  return { fill: palette[role] + MATRIX_MARK_FILL_ALPHA, edge: palette[role], ink: palette[`${role}Text`] };
}

/** A screenshot on a feedback report: enough to tell one from another. */
export const screenshot = { thumb: 84 } as const;
