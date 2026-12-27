/**
 * Who the welcome tour is for.
 *
 * It was gated on a device-local flag alone, and a flag on the device cannot
 * answer a question about the account. A workspace with years of records in it
 * still looks brand new to a browser profile that has never held that key — a
 * second browser, a private window, cleared site data, a new phone. The flag
 * remembers "already seen"; it does not decide on its own.
 *
 * A source check rather than a render one: `tests/auth/session.test.ts` already
 * proves when `isNewSignup` is true — only for the session that created the
 * account — so holding the tour to that signal is the whole of this rule.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { tr } from "../../src/i18n/tr";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const art = read("src/parts/tour-art.tsx");
const gate = art.slice(art.indexOf("export async function holdsData("), art.indexOf("function Panel("));

describe("the welcome tour opens once, for a new account", () => {
  it("asks the session first: an account used for years never depends on what this browser remembers", () => {
    expect(gate).toMatch(/if \(isSupabaseConfigured && !useSession\.getState\(\)\.isNewSignup\) return true;/);
    expect(gate.indexOf("isNewSignup")).toBeLessThan(gate.indexOf("kv.get("));
  });

  it("does not open again on a device that saw it before the kit's key", () => {
    expect(art).toContain('const SEEN_BEFORE_KEY = "helix.tour.done";');
    expect(gate).toContain('return (await kv.get(SEEN_BEFORE_KEY)) === "true";');
  });

  it("draws a screen for every slide", () => {
    // The last drawing is the one no `step ===` names.
    expect(art.match(/if \(step === \d\)/g)).toHaveLength(tr.tour.slides.length - 1);
  });
});
