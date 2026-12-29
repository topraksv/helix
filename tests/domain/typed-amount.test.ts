import { describe, expect, it } from "vitest";

import * as money from "../../src/domain/money";
import { typeAmount, type TypedAmount } from "../../src/kit/domain/typed-amount";

// Each app formats its field under its own name.
const own = money as unknown as Record<string, ((raw: string) => string) | undefined>;
const format = (own.formatMoneyInputLive ?? own.formatPriceInput)!;

/** The field after each key, "⌫" taking the last character back. */
const typing = (keys: string) =>
  [...keys].reduce<TypedAmount | null>((last, key) => {
    const shown = last?.text ?? "";
    return typeAmount(shown, key === "⌫" ? shown.slice(0, -1) : shown + key, last, format);
  }, null)!;
const typed = (keys: string) => typing(keys).text;
/** The same where the phone sends each key before the field's own text reaches it, and before it is drawn. */
const typedFast = (keys: string) => [...keys].reduce<TypedAmount | null>((last, _, at) => typeAmount("", keys.slice(0, at + 1), last, format), null)!.text;
/** `text` with its comma a typed dot. */
const dotted = (text: string): TypedAmount => ({ typed: text, text, open: true });

describe("typeAmount", () => {
  it("keeps every digit of an amount typed with its thousands marks", () => {
    expect(typed("1.234.567,89")).toBe("1.234.567,89");
    expect(typed("100.000,00")).toBe("100.000,00");
    expect(typed("1.234.567.89")).toBe("1.234.567,89");
    expect(typed("1234567,89")).toBe("1.234.567,89");
  });

  it("reads a dot as the comma while fewer than three digits follow it", () => {
    expect(typed("45.")).toBe("45,");
    expect(typed("45.9")).toBe("45,9");
    expect(typed("45.90")).toBe("45,90");
    expect(typed("1.2⌫⌫")).toBe("1");
    expect(typed("1.2⌫345")).toBe("1.345");
  });

  it("makes it the comma again when the third digit is taken back or a fourth follows", () => {
    expect(typed("45.900⌫")).toBe("45,90");
    expect(typed("45.900⌫⌫5")).toBe("45,95");
    expect(typed("45.900⌫0")).toBe("45.900");
    expect(typed("34.5678")).toBe("34,56");
    expect(typed("34.56789")).toBe("34,56");
    expect(typed("1.234.567⌫8")).toBe("1.234.568");
  });

  it("never turns kuruş typed after a comma into thousands", () => {
    expect(typed("1,234")).toBe("1,23");
    expect(typed("1.234,567")).toBe("1.234,56");
    expect(typed("1.2⌫⌫,345")).toBe("1,34");
    expect(typed("1.,234")).toBe("1,23");
    expect(typed("1,.234")).toBe("1,23");
    expect(typed("1,5.00")).toBe("1,50");
  });

  it("keeps an amount below one lira below it", () => {
    expect(typed("0.500")).toBe("0,50");
    expect(typed(".500")).toBe("0,50");
    expect(typed("10.500")).toBe("10.500");
  });

  it("reads fast keys as slow ones", () => {
    for (const keys of ["45.9", "45.90", "1.234.567,89", "1.234.567.89", "1234567,89", "100.000,00", "0.500"]) expect(typedFast(keys), keys).toBe(typed(keys));
    // Drawn by the phone, not yet known to the screen.
    expect(["45,9", "45,90", "45,900"].reduce((last, text) => typeAmount("45", text, last, format), dotted("45,")).text).toBe("45.900");
  });

  it("reads a pasted sum's last mark as the comma where one or two digits follow it", () => {
    const pasted = (text: string, over = "") => typeAmount(over, text, null, format).text;
    expect(["45.90", "1250.5", "1,250.50", "1.234.567,89", "12.345"].map((text) => pasted(text))).toEqual(["45,90", "1.250,5", "1.250,50", "1.234.567,89", "12.345"]);
    expect(pasted("12.34", "12.345")).toBe("1.234");
    expect(typeAmount("45", "45.90", typing("45"), format).text).toBe("45,90");
    const redrawn = typeAmount("12.345", "12.34", null, format);
    expect(["12.3", "912.34"].map((text) => typeAmount("1.234", text, redrawn, format).text)).toEqual(["123", "91.234"]);
    const price = typeAmount("", "45.90", null, format);
    expect(["48.90", "45.9"].map((text) => typeAmount("45,90", text, price, format).text)).toEqual(["48,90", "45,9"]);
    expect(typeAmount("1.250,75", "1.250,750", typeAmount("45,9", "1250,75", typing("45.9"), format), format).text).toBe("1.250,75");
  });

  it("leaves an amount the field was given, and a digit put in its middle, as kuruş", () => {
    expect(typeAmount("1.250,50", "1.250,501", dotted("1,25"), format)).toEqual({ typed: "1.250,501", text: "1.250,50", open: false });
    expect(typeAmount("1,25", "1,250", dotted("1,2"), format).text).toBe("1,25");
    expect(typeAmount("1,25", "1,925", dotted("1,25"), format).text).toBe("1,92");
    expect(typeAmount("1.234", "1.34", dotted("1.234"), format).text).toBe("134");
    expect(typeAmount("1,25", "", dotted("1,25"), format)).toEqual({ typed: "", text: "", open: false });
    expect(typeAmount("1,25", "1,25+", dotted("1,25"), (raw) => raw).open).toBe(false);
  });
});
