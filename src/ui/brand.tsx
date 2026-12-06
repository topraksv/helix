/**
 * The mark drawing itself, and the name writing itself under it. The art is a
 * lazy chunk, so the first screen does not wait for it; the moving parts are
 * the kit's (`mark-intro`), off the JavaScript thread on a phone.
 */

import { useId } from "react";
import { View } from "react-native";
import Svg, { Defs, G, Mask, Path, Rect } from "react-native-svg";

import { DrawStroke, type Intro, Unfold, useIntro, WrittenName } from "../kit/ui/mark-intro";
import { CONCEAL, lazyArt, MARK_HIDDEN, type Span, type Stroke } from "../kit/ui/mark-parts";
import { PALETTES, useTheme } from "./theme";

/** The drawing's width over its height, known before its chunk arrives. */
const MARK_ASPECT = 468.6 / 611.38;

/** A cold start's mark. */
export const LAUNCH_HEIGHT = 130;

const { preload, useArt } = lazyArt(() => import("./brand-art"));
export const preloadBrandMark = preload;

const SAGE = "#8B9583";

/** Milliseconds from the first frame, as the kit's timing table gives them. */
const TIMELINE = {
  strands: { at: 0, for: 900 },
  rungs: { at: 180, every: 60, for: 300 },
  vines: { at: 420, for: 360 },
  leaves: { at: 900, every: 70, for: 220, turn: 8 },
  /** The name under the mark on a cold start: it starts writing as the strands are half drawn and finishes with the last leaf. */
  name: { at: 450 },
} as const;

/**
 * The name as the kit's wordmark files set it, turned from beside the mark to
 * under it with the lockup's gap: half the mark's width at the name's size.
 * Its cap height is those files' own, not the lockup's 1.6 scaled to the
 * splash mark, which would make the name nearly three times the mark's width.
 * Its pen's soft edge is half a cap.
 */
const NAME_CAP = 44;
const NAME_GAP = (1.6 * NAME_CAP * MARK_ASPECT) / 2;

/** One stroke's mask, with the rungs' gaps cut out of it where given. */
function DrawMask({ id, intro, stroke, span, gaps }: { id: string; intro: Intro; stroke: Stroke; span: Span; gaps?: readonly (readonly [number, number, number, number])[] }) {
  return (
    <Mask id={id}>
      <DrawStroke intro={intro} stroke={stroke} span={span} cap="butt" />
      {gaps?.map(([x, y, width, height]) => <Rect key={y} x={x} y={y} width={width} height={height} fill={CONCEAL} />)}
    </Mask>
  );
}

export function BrandMark({
  height,
  duration,
  named = false,
  onDrawn,
}: {
  height: number;
  named?: boolean;
  /** Called a frame after the intro's last, by the clock that draws it. */
  onDrawn?: () => void;
  /** The whole intro in milliseconds, the kit's timeline scaled evenly to fit.
   *  Omitted, the mark is drawn at rest: it draws itself on
   *  a cold start and nowhere else. */
  duration?: number;
}) {
  const { palette, paletteId } = useTheme();
  const drawing = useArt();
  const { strands, rungs, vines, leaves, name } = TIMELINE;
  const natural = leaves.at + leaves.every * ((drawing?.LEAVES.length ?? 1) - 1) + leaves.for;
  const intro = useIntro({ duration, natural, ready: drawing !== undefined, onDrawn });
  // `useId` answers with colons, which a `url(#…)` reference cannot hold.
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const ink = palette.textStrong;
  const clay = PALETTES[paletteId].light.primary;
  const width = Math.round(height * MARK_ASPECT);
  const box = { width, height };
  if (!drawing) return <View {...MARK_HIDDEN} style={box} />;
  const { LEAVES, RUNG_DRAW, RUNG_GAPS, RUNGS_SOLO, STRAND_A, STRAND_B, STRAND_DRAW, VIEW_BOX, VINE_DRAW, WORDMARK, WORDMARK_BOX, WORDMARK_CAP } = drawing;
  return (
    <View {...MARK_HIDDEN} style={box}>
      <Svg width={width} height={height} viewBox={VIEW_BOX}>
        {intro ? (
          <>
            <Defs>
              {STRAND_DRAW.map((stroke, i) => <DrawMask key={i} id={`${id}s${i}`} intro={intro} stroke={stroke} span={strands} gaps={RUNG_GAPS} />)}
              {/* Every rung in one mask, each stroke on its own beat: the three paths under it are painted once, and no seam shows where two rungs' masks met. */}
              <Mask id={`${id}r`}>
                {RUNG_DRAW.map((stroke, i) => (
                  <DrawStroke key={i} intro={intro} stroke={stroke} span={{ at: rungs.at + rungs.every * i, for: rungs.for }} cap="butt" />
                ))}
              </Mask>
              {VINE_DRAW.map((stroke, i) => <DrawMask key={i} id={`${id}v${i}`} intro={intro} stroke={stroke} span={vines} />)}
            </Defs>
            <Path d={STRAND_A} fill={ink} mask={`url(#${id}s0)`} />
            <Path d={STRAND_B} fill={ink} mask={`url(#${id}s1)`} />
            <G mask={`url(#${id}r)`}>
              <Path d={STRAND_A} fill={ink} />
              <Path d={STRAND_B} fill={ink} />
              <Path d={RUNGS_SOLO} fill={ink} />
            </G>
            <Path d={STRAND_B} fill={ink} mask={`url(#${id}v0)`} />
            <Path d={STRAND_A} fill={ink} mask={`url(#${id}v1)`} />
          </>
        ) : (
          <>
            <Path d={STRAND_A} fill={ink} />
            <Path d={STRAND_B} fill={ink} />
            <Path d={RUNGS_SOLO} fill={ink} />
          </>
        )}
        {LEAVES.map((leaf, i) => {
          const drawn = <Path key={i} d={leaf.d} fill={leaf.fill === "clay" ? clay : SAGE} fillRule="evenodd" />;
          return intro ? (
            <Unfold key={i} intro={intro} pivot={leaf.pivot} turn={leaf.turn * leaves.turn} span={{ at: leaves.at + leaves.every * i, for: leaves.for }}>
              {drawn}
            </Unfold>
          ) : (
            drawn
          );
        })}
      </Svg>
      {/* Hung below the mark's box, so the mark keeps the place the native splash gave it. */}
      {named && (
        <View style={{ position: "absolute", top: height + NAME_GAP, left: (width - (WORDMARK_BOX[2] * NAME_CAP) / WORDMARK_CAP) / 2 }}>
          <WrittenName
            id={id}
            intro={intro}
            span={{ at: name.at, for: natural - name.at }}
            art={{ d: WORDMARK, box: WORDMARK_BOX, cap: WORDMARK_CAP }}
            cap={NAME_CAP}
            edge={0.5}
            ink={ink}
          />
        </View>
      )}
    </View>
  );
}
