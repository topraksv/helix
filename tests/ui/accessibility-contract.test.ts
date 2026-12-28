/**
 * STATIC accessibility invariants — absence checks only.
 *
 * A presence check over source text is false confidence: it passes when the
 * prop sits in a comment and never proves the attribute reached an element.
 * `e2e/a11y-semantics.spec.ts` holds those contracts against the rendered DOM.
 *
 * What stays here is the class of invariant a rendered test CANNOT prove: that
 * a prop appears NOWHERE in the source. An absence check over text is sound in
 * the direction that matters — any occurrence, even in a comment, fails the test
 * and a human looks. The opposite error (a prop smuggled in via a computed key)
 * is not reachable in this codebase and would be caught by the axe and layout
 * sweeps anyway.
 */

import { readFileSync } from "node:fs";
import { sourceFiles } from "../source-corpus";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appType, maxFontScale, proseLeading, type } from "../../src/ui/theme";
import { tr } from "../../src/i18n/tr";

const root = process.cwd();
const source = (path: string) => readFileSync(join(root, path), "utf8");

describe("text wraps before it is ever shortened", () => {
  /**
   * Ordinary data must never be shortened: an item label clamped to two lines
   * renders the owner's "Kredi Kartı Tek Çekim tek çekim" as "Kredi Kartı Tek
   * Çekim tek çe…" — the shortened part being exactly what separates it from
   * the next item. Screen and header titles are not clamped for the same reason.
   *
   * The ledger keeps one bound, and only the ledger: a name is user-authored,
   * and unbounded wrapping hands the table's geometry to whatever someone
   * types. Three lines is past every real item name, `softWrapLabel` breaks a
   * long single token so it wraps at all, and the full text stays in the
   * accessible label.
   */
  it("only user-authored names may shorten, and only where the row cannot grow", () => {
    // A name the user typed: the ledger's own label and the screen title a
    // drill-down inherits from it. Everything else wraps, but for three places
    // of the kit's: the title that shrinks into the bar once its full self has
    // scrolled away, a field's caption inside its border, and a chip's name.
    const offenders = sourceFiles("src", { atLeast: 150 }).filter((file) =>
      /(numberOfLines|ellipsizeMode)\s*=/.test(source(file)),
    );
    expect(offenders).toEqual(["src/kit/ui/components.tsx", "src/kit/ui/fields.tsx", "src/kit/ui/tiles.tsx", "src/ui/header-bar.tsx", "src/ui/sticky-table.tsx"]);
    const table = source("src/ui/sticky-table.tsx");
    expect(table).toContain("const LABEL_MAX_LINES = 3;");
    // Every clamp reads the shared bound, so one file cannot drift to two.
    expect(table.match(/numberOfLines=\{/g)).toHaveLength(3);
    expect(table.match(/numberOfLines=\{LABEL_MAX_LINES\}/g)).toHaveLength(3);
    // The header has one row, so it stops at two lines rather than three.
    expect(source("src/ui/header-bar.tsx")).toContain("numberOfLines={2}");
  });

  it("the ledger still speaks the full label when the visible one is shortened", () => {
    const table = source("src/ui/sticky-table.tsx");
    expect(table).toContain("accessibilityLabel={accessibilityLabel ?? label}");
    expect(table).toContain("accessibilityLabel={r.accessibilityLabel ?? r.label}");
    expect(table).toContain("softWrapLabel(");
  });
});

describe("Dynamic Type is never opted out of", () => {
  /**
   * React Native's default is `allowFontScaling={true}`, so every Text and
   * TextInput already follows the OS font-size setting. Opting OUT is the
   * tradeoff WCAG 1.4.4 forbids and stays banned outright.
   *
   * A CEILING is a different thing, and banning it outright is wrong in one
   * direction and unenforceable in the other: iOS accessibility sizes
   * reach roughly 3.1x, and three of this app's surfaces have geometry measured
   * in points — the ledger's 116pt label column and its fitted cell widths, the
   * 56pt floating tab bar. At 3.1x those labels do not become large, they
   * become an ellipsis, which this repository's own rule forbids as well.
   *
   * So the rule is exact rather than absolute: a ceiling may only ever be
   * `maxFontScale.measuredBox`, which is 2 — precisely the 200% WCAG 1.4.4
   * asks for. A literal, or a token worth less than 2, is what would actually
   * cost a user something, and that is what fails here.
   */
  it("no component disables font scaling", () => {
    // A digit strip needs its row's exact height, so it multiplies the size by the system's scale itself, up to the same ceiling.
    const offenders = sourceFiles("src", { atLeast: 150 }).flatMap((file) =>
      source(file).split("\n").flatMap((line, index) =>
        /allowFontScaling\s*=\s*\{?\s*false/.test(line) && !line.includes("glyphs.text") ? [`${file}:${index + 1}`] : []),
    );
    expect(offenders).toEqual([]);
    expect(source("src/kit/ui/figure.tsx")).toContain("const size = written.fontSize * Math.min(fontScale, maxFontScale.measuredBox);");
  });

  it("caps the font multiplier only at the shared 200% token", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles("src", { atLeast: 150 })) {
      for (const [index, line] of source(file).split("\n").entries()) {
        if (!line.includes("maxFontSizeMultiplier")) continue;
        if (line.includes("maxFontSizeMultiplier={maxFontScale.measuredBox}")) continue;
        offenders.push(`${file}:${index + 1}`);
      }
    }
    expect(offenders, "a text ceiling that is not the shared 200% token").toEqual([]);
  });

  it("keeps the shared ceiling at the 200% WCAG 1.4.4 asks for", () => {
    expect(maxFontScale.measuredBox).toBe(2);
  });

  /**
   * A role carries its line box, and React Native scales the two together (iOS
   * multiplies both by the font-size multiplier, Android reads both as sp), so
   * Dynamic Type never outgrows it. What clips is a box too tight for its own
   * size: under 1.1 the marks of ç, ğ and İ are cut.
   *
   * `proseLeading` is the one wider box: a RATIO, applied on web only, to prose
   * only, derived from the role's own fontSize.
   */
  it("gives every role of the shared type scale a line box its marks fit in", () => {
    for (const [name, role] of Object.entries({ ...type, ...appType })) {
      expect(role.lineHeight, `${name} clips its marks`).toBeGreaterThanOrEqual(role.fontSize * 1.1);
    }
  });

  it("keeps prose leading a web-only ratio, never a native constant", () => {
    expect(proseLeading).toBeGreaterThan(1.4);
    expect(proseLeading).toBeLessThan(1.7);
    // Two call sites, and both are derived rather than written: prose, guarded,
    // and a figure's own role scaled to the size it was fitted to.
    const leadingLines = (path: string) => source(path).split("\n").filter((line) => /lineHeight:/.test(line));
    const prose = leadingLines("src/kit/ui/states.tsx");
    expect(prose).toHaveLength(1);
    expect(prose[0]).toContain('Platform.OS === "web"');
    expect(prose[0]).toContain("type.body.fontSize * proseLeading");
    const figures = leadingLines("src/ui/primitives.tsx");
    expect(figures).toHaveLength(1);
    expect(figures[0]).toContain("(fittedSize * role.lineHeight) / role.fontSize");
  });
});

describe("password-manager metadata on the sign-in form", () => {
  /**
   * The ONE assertion that could not be moved to a rendered test.
   *
   * `/(auth)/sign-in` is unreachable from the E2E fixture: the suite bootstraps a
   * LOCAL-ONLY workspace, which carries a `userId`, so `resolveRootGuard` treats
   * the session as signed in and redirects every auth route to `/(tabs)`
   * (`tests/domain/app-guard.test.ts` pins that redirect). Reaching the screen would
   * mean signing out first, which wipes the workspace the rest of the run needs.
   *
   * So this stays a source check, and it is recorded as such rather than
   * presented as render proof. The behaviour it guards — a password manager
   * offering the right credential — is a browser/OS integration that is
   * verified on a real device, not in a headless run.
   */
  it("declares email, mode-correct password and one-time-code autofill hints", () => {
    const signIn = source("src/app/(auth)/sign-in.tsx");
    const fields = source("src/kit/ui/fields.tsx");
    expect(signIn).toContain("{...EMAIL_FIELD}");
    expect(fields).toMatch(/EMAIL_FIELD = \{[^}]*autoComplete: "email"/);
    expect(signIn).toContain('autoComplete={creating ? "new-password" : "current-password"}');
    // Only sign-in asks for the current password; sign-up and reset make a new one.
    expect(signIn).toMatch(/signIn: \{[^\n]*password: "current"/);
    expect(signIn).toMatch(/signUp: \{[^\n]*password: "new"/);
    expect(signIn).toMatch(/reset: \{[^\n]*password: "new"/);
    // The e-mailed code is offered above the keyboard on iOS and by Android's autofill.
    expect(signIn).toContain("<CodeField");
    expect(fields).toContain('autoComplete: "one-time-code"');
    expect(fields).toContain('textContentType: "oneTimeCode"');
  });
});

describe("auth quiet actions", () => {
  /** A link that is half a sentence needs the other half beside it, and read in sequence the two run on. */
  it("says what each action does without needing the sentence beside it", () => {
    for (const label of [tr.auth.toSignUp, tr.auth.toSignIn, tr.auth.forgotPassword, tr.auth.backToSignIn]) {
      expect(label.trim().split(/\s+/).length, label).toBeGreaterThan(1);
    }
  });

  it("stacks them, each saying what it does on its own", () => {
    const signIn = source("src/app/(auth)/sign-in.tsx");
    const start = signIn.indexOf("function ModeLinks(");
    const links = signIn.slice(start, signIn.indexOf("</View>", start));
    expect(links).not.toContain('flexDirection: "row"');
    expect(links).toContain('alignItems: "center"');
    const buttons = links.match(/<Button\b.*/g) ?? [];
    expect(buttons).toHaveLength(3);
    for (const button of buttons) expect(button).toContain('variant="ghost" size="sm"');
  });
});
