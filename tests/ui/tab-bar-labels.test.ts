/**
 * When the navigation bar stops drawing its labels.
 *
 * Each of the five slots is cut to its label, so what is left of the bar is
 * shared alike as the air beside every one. React Native scales a label by the
 * OS text setting, and capping the multiplier at 200% — exactly what WCAG
 * 1.4.4 asks for — stops the glyphs clipping while doing nothing at all about
 * the words: at 200% the five labels run into each other. Five names, none of
 * them readable, is worse than none.
 *
 * The trigger is the MEASURED label rather than a font scale: what fits
 * depends on the names and the font as much as on the scale.
 */

import { describe, expect, it } from "vitest";
import { tabLabelsFit } from "../../src/kit/ui/responsive";

/** The five names as the export draws them, "Durum" to "Ayarlar", at `scale` times their size. */
const average = (scale: number) => ([36.6, 55.2, 62.2, 52.7, 38.7].reduce((sum, width) => sum + width, 0) / 5) * scale;
/** A slot of the bar on a phone `width` points wide: its side insets and padding off, shared by five. */
const slot = (width: number) => (width - 32 - 8) / 5;

describe("tab bar labels", () => {
  it("draws them before anything has been measured", () => {
    // They have to render once or they can never be measured, and a bar that
    // started icon-only would have no way back.
    expect(tabLabelsFit(0, 0)).toBe(true);
    expect(tabLabelsFit(0, slot(390))).toBe(true);
    expect(tabLabelsFit(average(1), 0)).toBe(true);
  });

  it("matches the measured phone widths", () => {
    // 320px: 3.5px beside each name, which would lie across the selection's edge.
    expect(tabLabelsFit(average(1), slot(320))).toBe(false);
    // 360px: 7.5px, clear of its round ends.
    expect(tabLabelsFit(average(1), slot(360))).toBe(true);
    expect(tabLabelsFit(average(1), slot(390))).toBe(true);
  });

  it("drops them at twice the text size, and brings them back when the bar grows", () => {
    expect(tabLabelsFit(average(2), slot(430))).toBe(false);
    // A rotation or a wider window, with the same text size.
    expect(tabLabelsFit(average(2), slot(592))).toBe(false);
    expect(tabLabelsFit(average(1.5), slot(592))).toBe(true);
  });
});
