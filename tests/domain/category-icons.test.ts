import { describe, expect, it } from "vitest";
import { categoryIcon, conceptOf, suggestCategoryIcon } from "../../src/domain/category-icons";

describe("category icon policy", () => {
  it("keeps earlier keyword rules ahead of later matching rules", () => {
    expect(suggestCategoryIcon("Araçla Metro", "expense")).toBe("⛽");
  });

  it("recognizes Turkish keyword casing and normalizes Turkish fallback names", () => {
    expect(suggestCategoryIcon("MAAŞ", "income")).toBe("💰");
    expect(suggestCategoryIcon("Uçak Bileti", "expense")).toBe("✈️");
    expect(suggestCategoryIcon("Telefon", "expense")).toBe("📶");
    expect(suggestCategoryIcon("Fonlar", "expense")).toBe("📈");
    expect(suggestCategoryIcon("İSİMSİZ", "expense")).toBe("🗂️");
    expect(suggestCategoryIcon("isimsiz", "expense")).toBe("🗂️");
  });

  it.each(Object.entries({
    "🏠": "Kira", "🚌": "Otobüs", "🧾": "Fatura", "🩺": "Eczane", "🎓": "Okul", "👕": "Giyim", "🎬": "Sinema", "🏦": "Kredi", "💳": "Kart",
    "🏋️": "Spor", "🎁": "Hediye", "🛡️": "Sigorta", "🏛️": "Vergi", "🔧": "Tamir", "⚡": "Elektrik", "💧": "Su", "🔥": "Doğal Gaz", "🍼": "Bebek",
    "🐾": "Evcil Hayvan", "🍽️": "Restoran", "➕": "Burs",
  }))("draws %s for %s", (icon, name) => {
    expect(suggestCategoryIcon(name, "expense")).toBe(icon);
  });

  it("chooses a stable fallback for unmatched names", () => {
    expect(suggestCategoryIcon("qxz", "expense")).toBe("🎯");
    expect(suggestCategoryIcon("  qxz  ", "expense")).toBe("🎯");
  });

  it("falls back inside the income pool for an unmatched income name", () => {
    // The same name draws the same icon every time, or it would change on each render.
    const income = suggestCategoryIcon("qxz", "income");
    expect(["💰", "💵", "🪙", "📈", "🏦", "💳", "🤝", "✨"]).toContain(income);
    expect(suggestCategoryIcon("qxz", "income")).toBe(income);
    expect(suggestCategoryIcon("  QXZ  ", "income")).toBe(income);
  });

  it("uses a stored category icon before falling back to its suggestion", () => {
    expect(categoryIcon({ name: "Market", kind: "expense", icon: "🧺" })).toBe("🧺");
    expect(categoryIcon({ name: "Market", kind: "expense", icon: null })).toBe("🛒");
  });
});

/** The same vocabulary, asked whether two strings are about the same thing: a statement line finds its column by it. */
describe("what a piece of text is about", () => {
  it("answers nothing for text the vocabulary does not recognise", () => {
    expect(conceptOf("ABC XYZ 1234")).toBeNull();
    expect(conceptOf("")).toBeNull();
  });

  it("answers the same thing for two words that mean the same thing, and another for a third", () => {
    const market = conceptOf("MIGROS MARKET");
    expect(market).not.toBeNull();
    expect(conceptOf("Gıda")).toBe(market);
    expect(conceptOf("Mutfak Alışverişi")).toBe(market);
    expect(new Set([null, market, conceptOf("Kira"), conceptOf("Eczane")]).size).toBe(4);
  });

  /**
   * The first matching rule wins, exactly as the icon it also chooses does —
   * so the two answers can never disagree about the same name.
   */
  it("resolves an overlap the same way the icon does", () => {
    expect(conceptOf("Araçla Metro")).toBe(conceptOf("Yakıt"));
  });
});
