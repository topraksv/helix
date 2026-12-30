import { expect, test, type Locator, type Page } from "@playwright/test";
import { addMonthsToKey } from "../src/kit/domain/dates";
import { monthLabel, monthName } from "../src/i18n/tr";
import { addMarketExpense, collectRuntimeErrors, currentBalance, currentMonthKey, isolateExternalData, onboard, onFocusedScreen, openCashFlow, pickOption, renderedContrast, scrollsSideways } from "./helpers";

test.beforeEach(async ({ context }) => isolateExternalData(context));

/** Longer than `motion.holdToDelete`: a button that is held rather than confirmed. */
const HOLD_MS = 2_000;

/** How far an element strays, over `ms`, from where it comes to rest: whatever above it moved it, as the eye sees it. */
async function peakDrift(element: Locator, page: Page, ms = 900): Promise<number> {
  const tops: number[] = [];
  const until = Date.now() + ms;
  while (Date.now() < until) {
    tops.push(await element.evaluate((node) => node.getBoundingClientRect().top));
    await page.waitForTimeout(30);
  }
  const rest = tops.at(-1)!;
  return Math.max(...tops.map((top) => Math.abs(top - rest)));
}

/** Distance from a container's edge to the first/last child's own text. */
async function verticalInsets(page: Page, insideText: RegExp) {
  return page.getByRole("button", { name: insideText }).evaluate((btn) => {
    let card: HTMLElement | null = btn.parentElement;
    while (card && parseFloat(getComputedStyle(card).borderTopLeftRadius) < 14) card = card.parentElement;
    const box = card!.getBoundingClientRect();
    const kids = Array.from(card!.children) as HTMLElement[];
    const firstRow = (kids[0]!.firstElementChild as HTMLElement | null) ?? kids[0]!;
    return {
      top: +(firstRow.getBoundingClientRect().top - box.top).toFixed(1),
      bottom: +(box.bottom - btn.getBoundingClientRect().bottom).toFixed(1),
    };
  });
}

async function effectiveControlTextContrast(page: Page, label: string): Promise<number> {
  return page.getByRole("button", { name: label, exact: true }).evaluate((button, expectedLabel) => {
    const parse = (value: string): [number, number, number] => {
      const parts = value.match(/[\d.]+/g);
      if (!parts || parts.length < 3) throw new Error(`Unsupported color: ${value}`);
      return [Number(parts[0]), Number(parts[1]), Number(parts[2])];
    };
    const blend = (over: [number, number, number], under: [number, number, number], alpha: number) =>
      over.map((channel, index) => alpha * channel + (1 - alpha) * under[index]!) as [number, number, number];
    // A modal's glass has no painted ancestor: what it stands on is the scrim and the page under it.
    const box = button.getBoundingClientRect();
    const layers = document.elementsFromPoint(box.x + box.width / 2, box.y + box.height / 2).filter((layer) => !layer.contains(button) && !button.contains(layer));
    const beneath = ([layer, ...rest]: Element[]): [number, number, number] => {
      if (!layer) throw new Error(`No painted surface behind ${expectedLabel}`);
      const fill = getComputedStyle(layer).backgroundColor;
      const alpha = Number(fill.match(/[\d.]+/g)?.[3] ?? 1);
      return alpha === 1 ? parse(fill) : blend(parse(fill), beneath(rest), alpha);
    };
    // A fill can be an ink at an alpha, so it is laid over whatever is painted beneath it.
    const painted = (node: HTMLElement | null): [number, number, number] => {
      if (!node) return beneath(layers);
      const fill = getComputedStyle(node).backgroundColor;
      const alpha = Number(fill.match(/[\d.]+/g)?.[3] ?? 1);
      return alpha === 1 ? parse(fill) : blend(parse(fill), painted(node.parentElement), alpha);
    };
    const luminance = (rgb: [number, number, number]) =>
      rgb
        .map((channel) => channel / 255)
        .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
        .reduce((total, channel, index) => total + channel * [0.2126, 0.7152, 0.0722][index]!, 0);

    const text = Array.from(button.querySelectorAll<HTMLElement>("*"))
      .find((element) => element.children.length === 0 && element.textContent?.trim() === expectedLabel);
    if (!text) throw new Error(`No text node for ${expectedLabel}`);
    const under = painted(button.parentElement);
    const opacity = Number.parseFloat(getComputedStyle(button).opacity);
    const foreground = blend(parse(getComputedStyle(text).color), under, opacity);
    const background = blend(painted(button as HTMLElement), under, opacity);
    const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
    return (lighter! + 0.05) / (darker! + 0.05);
  }, label);
}

async function openInvestmentWorkspace(page: Page, balance: string) {
  await page.getByRole("tab", { name: "Yatırımlar", exact: true }).click();
  await page.getByRole("button", { name: "Yatırım Alanını Aç", exact: true }).click();
  await page.getByRole("textbox", { name: "Yatırıma ayırdığın serbest bakiye", exact: true }).fill(balance);
  await page.getByRole("button", { name: "Yatırım Alanını Aç", exact: true }).click();
}

async function defineProduct(page: Page, kind: string, name: string) {
  await page.getByRole("button", { name: "Yeni Ürün Tanımla" }).click();
  await page.getByRole("radio", { name: kind, exact: true }).click();
  await enterValue(page.getByRole("textbox", { name: "Ürün adı", exact: true }), name);
  await page.getByRole("button", { name: "Ürünü Kaydet", exact: true }).click();
}

async function enterAmountViaCalculator(page: Page, field: Locator, raw: string, expected: string) {
  // Firefox dropped controlled MoneyField keystrokes under CI load, so use the calculator seam.
  // The pad opens in place, under the field that asked for it.
  await field.locator("xpath=..").getByRole("button", { name: /hesap makinesini aç$/ }).click();
  const calculator = page.getByRole("button", { name: /^(Sonucu Kullan|Sonuç bir tutar olamaz)/ }).locator("xpath=..");
  await expect(calculator).toBeVisible();
  for (const character of raw) {
    await calculator.getByRole("button", { name: character, exact: true }).click();
  }
  const useResult = calculator.getByRole("button", { name: /Sonucu Kullan/ });
  await expect(useResult).toBeEnabled();
  await useResult.click();
  await expect(calculator).toHaveCount(0);
  await expect(field).toHaveValue(expected);
}

// `fill` writes the DOM value and one `input`, which a controlled field under load can lose if
// React has not committed before another re-render; the field then reads blank steps later.
// Waiting is the fix: `pressSequentially` turned "10" into "1" on Firefox, and a tight retry loop
// races itself because every `fill` clears first. A genuine drop fails HERE, naming the field.
async function enterValue(field: Locator, value: string) {
  await field.fill(value);
  try {
    await expect(field).toHaveValue(value);
    return;
  } catch {
    // Never taken rather than slow to take. One more, then the failure stands.
  }
  await field.fill(value);
  await expect(field).toHaveValue(value);
}

test("a card's trailing action leaves the same gap as its first row", async ({ page }) => {
  await onboard(page);
  // A future-dated expense gives the Upcoming card a row and its footer link.
  await onFocusedScreen(page.getByRole("button", { name: "İşlem Ekle" })).first().click();
  await page.getByRole("textbox", { name: "Tutar · TRY" }).fill("750,00");
  await pickOption(page, "Ne tür bir harcama?", /Market/);
  await page.getByRole("button", { name: /^Ödeme günü/ }).click();
  // The next month's first day: this month's last is today once a month.
  await page.getByRole("button", { name: "Sonraki ay", exact: true }).click();
  const days = await page.getByRole("button").evaluateAll((els) =>
    els.map((e) => e.getAttribute("aria-label")).filter((l): l is string => !!l && /^\d{1,2} .+ \d{4}$/u.test(l)));
  expect(days.length).toBeGreaterThan(0);
  await page.getByRole("button", { name: days[0]!, exact: true }).click();
  await page.getByRole("button", { name: "Kaydet", exact: true }).click();
  await page.getByRole("tab", { name: "Durum" }).click();

  // The empty card has a button of the same name: the row says the entry has arrived.
  await expect(page.getByText(/^İleri tarihli işlem · /)).toBeVisible();
  const insets = await verticalInsets(page, /Tüm Takvimi Gör/);
  expect(Math.abs(insets.top - insets.bottom)).toBeLessThanOrEqual(1);
});

test("palette preference repaints immediately and survives a reload", async ({ page }) => {
  await onboard(page);
  await page.goto("/helix/settings");
  // Stored value stays `ocean` while the label reads "Petrol": renaming an id would reset every device.
  const amber = page.getByRole("radio", { name: "Amber", exact: true });
  const petrol = page.getByRole("radio", { name: "Petrol", exact: true });
  await expect(amber).toHaveAttribute("aria-checked", "true");
  const amberFill = await amber.evaluate((element) => getComputedStyle(element).backgroundColor);

  await petrol.click();
  await expect(petrol).toHaveAttribute("aria-checked", "true");
  const petrolFill = await petrol.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(petrolFill).not.toBe(amberFill);
  expect(await page.evaluate(() => localStorage.getItem("helix.palette"))).toBe("ocean");

  await page.reload();
  await expect(page.getByRole("radio", { name: "Petrol", exact: true })).toHaveAttribute("aria-checked", "true");

  // A preference from a build that shipped `sand` must not strand the app.
  await page.evaluate(() => localStorage.setItem("helix.palette", "sand"));
  await page.reload();
  await expect(page.getByRole("radio", { name: "Amber", exact: true })).toHaveAttribute("aria-checked", "true");

  // The retired Servi opens as Adaçayı and stays written as it was: an older cached build still knows only that id.
  await page.evaluate(() => localStorage.setItem("helix.palette", "forest"));
  await page.reload();
  await expect(page.getByRole("radio", { name: "Adaçayı", exact: true })).toHaveAttribute("aria-checked", "true");
  expect(await page.evaluate(() => localStorage.getItem("helix.palette"))).toBe("forest");
});

test("theme fallback begins with the palette that is leaving", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(document, "startViewTransition", { configurable: true, value: undefined });
  });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await onboard(page);
  await page.goto("/helix/settings");

  await page.getByRole("radio", { name: "Petrol", exact: true }).click();
  // Read in one look: the veil lives no longer than the change it covers.
  const veil = await page.getByTestId("theme-dissolve").evaluate((element) => {
    const { backgroundColor, transitionProperty, transitionDuration } = getComputedStyle(element);
    return { backgroundColor, transitionProperty, seconds: Number.parseFloat(transitionDuration) };
  });
  // The leaving Amber background must cover the fresh Petrol paint at the first frame, or the change snaps.
  expect(veil.backgroundColor).toBe("rgb(238, 240, 238)");
  expect(veil.transitionProperty).toContain("opacity");
  expect(veil.seconds).toBeGreaterThan(0);
});

test("dragging across the footer still changes tabs", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);

  const tablist = page.getByRole("tablist");
  const box = await tablist.boundingBox();
  expect(box).not.toBeNull();
  const startX = box!.x + box!.width * 0.1;
  const subscriptionsX = box!.x + box!.width * 0.5;
  const y = box!.y + box!.height / 2;

  await page.mouse.move(startX, y);
  await page.mouse.down();
  await page.mouse.move(subscriptionsX, y, { steps: 8 });
  // The page changes where the drag lets go, not under every tab it crosses.
  await expect(page.getByRole("tab", { name: "Durum", selected: true })).toBeVisible();
  // Held still first: let go while moving, the knob is thrown on.
  await page.waitForTimeout(200);
  await page.mouse.up();
  await expect(page.getByRole("tab", { name: "Abonelikler", selected: true })).toBeVisible();
});

test("mobile web recentres a focused form field without accumulating focus work", async ({ page }) => {
  await page.addInitScript(() => {
    type ScrollCall = boolean | ScrollIntoViewOptions | undefined;
    const target = window as Window & { __helixKeyboardScrollCalls?: ScrollCall[] };
    target.__helixKeyboardScrollCalls = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function scrollIntoView(options?: boolean | ScrollIntoViewOptions) {
      target.__helixKeyboardScrollCalls!.push(options);
      return original.call(this, options);
    };
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);
  await page.goto("/helix/subscription-form");

  const note = page.getByRole("textbox", { name: "Not", exact: true });
  await expect(note).toBeVisible();
  // Let the root effect attach after first paint, so focus is measured, not mount timing.
  await page.waitForTimeout(250);
  await note.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    (window as Window & { __helixKeyboardScrollCalls?: unknown[] }).__helixKeyboardScrollCalls = [];
  });
  await note.focus();
  await expect.poll(() => page.evaluate(
    () => (window as Window & { __helixKeyboardScrollCalls?: unknown[] }).__helixKeyboardScrollCalls?.length ?? 0,
  )).toBeGreaterThan(0);
  await page.waitForTimeout(280);

  const calls = await page.evaluate(() =>
    (window as Window & { __helixKeyboardScrollCalls?: Array<boolean | ScrollIntoViewOptions | undefined> }).__helixKeyboardScrollCalls ?? [],
  );
  expect(calls).toContainEqual(expect.objectContaining({ block: "center", inline: "nearest" }));
  // One immediate pass plus one after the visual viewport settles; more means duplicate listeners.
  expect(calls).toHaveLength(2);
});

test("a tab arrives once and then stays where it is", async ({ page }) => {
  // Replaying a whole-page entrance per visit made every return move the page; it must flow.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await onboard(page);

  for (const { tab, heading } of [
    { tab: "Mali Tablo", heading: "Mali Tablo" },
    { tab: "Abonelikler", heading: "Abonelikler" },
    { tab: "Ayarlar", heading: "Ayarlar" },
  ] as const) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    const title = page.getByRole("heading", { level: 1, name: heading, exact: true });
    // Wait for REST, not the threshold: the entrance spring is underdamped (zeta 0.69) and rings
    // 0.70pt past zero, which a later sample would count as a second arrival. A quiet window cannot be caught mid-flight.
    await expect.poll(() => peakDrift(title, page, 250)).toBeLessThan(0.5);

    await page.getByRole("tab", { name: "Durum", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Durum", exact: true })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: tab, exact: true }).click();

    expect(await peakDrift(title, page), tab).toBeLessThan(0.5);
  }
});

test("every tab's title band has one height, so a tab change moves nothing under it", async ({ page }) => {
  await onboard(page);
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const bands: Record<string, { height: number; title: number }> = {};
    for (const [tab, heading] of [
      ["Durum", /^(Günaydın|İyi günler|İyi akşamlar|İyi geceler)$/],
      ["Mali Tablo", "Mali Tablo"],
      ["Abonelikler", "Abonelikler"],
      ["Yatırımlar", "Yatırımlar"],
      ["Ayarlar", "Ayarlar"],
    ] as const) {
      await page.getByRole("tab", { name: tab, exact: true }).click();
      // Visited tabs stay mounted, so the header is found by the title it carries.
      const title = page.getByRole("heading", { level: 1, name: heading, exact: true });
      await expect(title).toBeVisible();
      await expect.poll(() => peakDrift(title, page, 250)).toBeLessThan(0.5);
      bands[tab] = await title.evaluate((element) => {
        const band = element.parentElement!.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        return { height: Math.round(band.height), title: Math.round(box.top + box.height / 2 - band.top) };
      });
    }
    const first = bands.Durum;
    for (const [tab, band] of Object.entries(bands)) expect(band, `${tab} at ${width}px`).toEqual(first);
  }
});

test("a pushed screen is whole in its place from the first frame it is drawn", async ({ page }) => {
  // A page that fades up or climbs into place on the web reads as a reload; the phone's own slide is the navigator's.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await onboard(page);
  await page.getByRole("tab", { name: "Abonelikler", exact: true }).click();
  // Watched frame by frame from inside the page: an arrival is shorter than one round trip to a loaded browser.
  await page.evaluate(() => {
    const seen = window as unknown as { arrival: { top: number; opacity: number }[] };
    seen.arrival = [];
    const look = () => {
      const form = [...document.querySelectorAll("button, [role='button']")].find((button) => button.textContent?.trim() === "Vazgeç");
      if (form) {
        let opacity = 1;
        for (let node: Element | null = form; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
        seen.arrival.push({ top: form.getBoundingClientRect().top, opacity });
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await page.getByRole("button", { name: "Abonelik Ekle", exact: true }).click();
  await expect(page).toHaveURL(/subscription-form/);
  await expect(page.getByRole("button", { name: "Vazgeç", exact: true })).toBeVisible();
  await page.waitForTimeout(600);

  const frames = await page.evaluate(() => (window as unknown as { arrival: { top: number; opacity: number }[] }).arrival);
  expect(frames.length).toBeGreaterThan(5);
  const rest = frames.at(-1)!.top;
  expect(Math.max(...frames.map(({ top }) => Math.abs(top - rest)))).toBeLessThan(0.5);
  expect(Math.min(...frames.map(({ opacity }) => opacity))).toBeGreaterThan(0.99);
});

test("returning from a root-level editor leaves the tab beneath it still", async ({ page }) => {
  // A root-level route blurs the whole tab navigator, a shape the tab-switch test cannot reach.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await onboard(page);
  await page.getByRole("tab", { name: "Abonelikler", exact: true }).click();
  const title = page.getByRole("heading", { level: 1, name: "Abonelikler", exact: true });
  // Through every ancestor: the fade this forbids was on a wrapper, not on the title.
  const opacity = () => title.evaluate((element) => {
    let product = 1;
    for (let node: Element | null = element; node; node = node.parentElement) product *= Number(getComputedStyle(node).opacity);
    return product;
  });
  await expect.poll(() => peakDrift(title, page, 250)).toBeLessThan(0.5);

  await page.getByRole("button", { name: "Abonelik Ekle", exact: true }).click();
  await expect(page).toHaveURL(/subscription-form/);
  await page.getByRole("button", { name: "Vazgeç", exact: true }).click();
  await expect(page).toHaveURL(/subscriptions/);

  expect(await peakDrift(title, page)).toBeLessThan(0.5);
  expect(await opacity()).toBeGreaterThan(0.99);
});

test("returning from an investment editor leaves the page still and visible", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await onboard(page);
  await openInvestmentWorkspace(page, "0");

  const title = page.getByRole("heading", { level: 1, name: "Yatırımlar", exact: true });
  const opacity = () => title.evaluate((element) => Number.parseFloat(getComputedStyle(element).opacity));
  await expect.poll(() => peakDrift(title, page, 250)).toBeLessThan(0.5);
  await expect(page.getByTestId("investment-distribution-chart")).toBeVisible();
  await expect(page.getByTestId("donut-empty-state")).toBeVisible();

  await page.getByRole("button", { name: "Yeni Ürün Tanımla" }).click();
  await expect(page).toHaveURL(/investments\/product/);
  await page.getByRole("button", { name: "Geri", exact: true }).click();
  await expect(page).toHaveURL(/investments\/?$/);

  // A nested-stack pop returns to a screen never unmounted: it must not move, and must stay visible.
  expect(await peakDrift(title, page)).toBeLessThan(0.5);
  expect(await opacity()).toBeGreaterThan(0.99);
  await expect(page.getByRole("tab", { name: "Yatırımlar", selected: true })).toBeVisible();
});

/**
 * The next back step reaches the browser 180 ms after the router asks for it. A browser under load lands one later than
 * the 100 ms expo-router waits, and the router then takes the landing for the user's own Back and reads the address.
 */
async function landNextBackLate(page: Page) {
  await page.evaluate(() => {
    document.body.removeAttribute("data-landed");
    const go = window.history.go.bind(window.history);
    window.history.go = (delta?: number) => {
      window.history.go = go;
      setTimeout(() => {
        window.addEventListener("popstate", () => document.body.setAttribute("data-landed", ""), { once: true });
        go(delta);
      }, 180);
    };
  });
}

test("a product defined on the way to an operation comes back to the same form, and an edit opens on its product @cross-browser", async ({ page }) => {
  await onboard(page);
  await openInvestmentWorkspace(page, "0");
  await defineProduct(page, "Borsa", "Birinci Hisse");
  const product = page.getByRole("button", { name: "Ürün", exact: true });
  const quantity = page.getByRole("textbox", { name: "Miktar / adet · zorunlu", exact: true });
  // The only product is filled in for the owner, which is no change of theirs to ask about on the way out.
  await page.getByRole("button", { name: "Sahip Olduğumu Ekle" }).click();
  await expect(product).toContainText("Birinci Hisse");
  await page.getByRole("button", { name: "Geri", exact: true }).click();
  // A row removed under its open form, here by the save's own Geri Al, says so and leaves; it used to stay, mute.
  await page.getByRole("button", { name: "Sahip Olduğumu Ekle" }).click();
  await enterValue(quantity, "1");
  await page.getByRole("textbox", { name: "Birim fiyat", exact: true }).fill("10");
  await page.getByRole("button", { name: "Mevcut Yatırımı Ekle", exact: true }).click();
  await page.getByRole("button", { name: /^Düzenle · Birinci Hisse/ }).click();
  // Under a screen it opened the form waits: its way out is a back step, which would close that screen instead.
  await product.click();
  await page.locator('[aria-modal="true"]').getByRole("button", { name: /Yeni Ürün Tanımla/ }).click();
  await expect(page).toHaveURL(/investments\/product/);
  await page.getByRole("button", { name: "Geri Al", exact: true }).click();
  await expect(page.getByRole("button", { name: "Geri Al", exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/investments\/product/);
  await landNextBackLate(page);
  await page.getByRole("button", { name: "Geri", exact: true }).click();
  await expect(page.getByText("Yatırım hareketi silindi", { exact: true })).toBeVisible();
  // The browser's own step lands after the form has already left: the next press waits for it, as a hand does.
  await expect(page.locator("body[data-landed]")).toHaveCount(1);
  await expect(page).not.toHaveURL(/operation/);
  await expect(page.getByRole("button", { name: /^Düzenle · / })).toHaveCount(0);
  await page.getByRole("button", { name: "Sahip Olduğumu Ekle" }).click();
  await enterValue(quantity, "3");
  await product.click();
  await page.locator('[aria-modal="true"]').getByRole("button", { name: /Yeni Ürün Tanımla/ }).click();
  await page.getByRole("radio", { name: "Borsa", exact: true }).click();
  await enterValue(page.getByRole("textbox", { name: "Ürün adı", exact: true }), "İkinci Hisse");
  // Carrying the product in the address rebuilt the form when the step landed late, or asked a touched one about leaving.
  await landNextBackLate(page);
  await page.getByRole("button", { name: "Ürünü Kaydet", exact: true }).click();
  await expect(page.locator("body[data-landed]")).toHaveCount(1);
  await expect(page).toHaveURL(/investments\/operation/);
  await expect(product).toContainText("İkinci Hisse");
  await expect(quantity).toHaveValue("3");
  await page.getByRole("textbox", { name: "Birim fiyat", exact: true }).fill("100");
  await page.getByRole("button", { name: "Mevcut Yatırımı Ekle", exact: true }).click();
  // No older form is left under the saved one to save again.
  await expect(page).not.toHaveURL(/operation/);
  await page.getByRole("button", { name: /^Düzenle · İkinci Hisse/ }).click();
  await expect(product).toContainText("İkinci Hisse");
  // Defined from an edit, the product comes back to that edit, which changes its row and adds none.
  await product.click();
  await page.locator('[aria-modal="true"]').getByRole("button", { name: /Yeni Ürün Tanımla/ }).click();
  await page.getByRole("radio", { name: "Borsa", exact: true }).click();
  await enterValue(page.getByRole("textbox", { name: "Ürün adı", exact: true }), "Üçüncü Hisse");
  await page.getByRole("button", { name: "Ürünü Kaydet", exact: true }).click();
  await expect(product).toContainText("Üçüncü Hisse");
  await expect(quantity).toHaveValue("3");
  await page.getByRole("button", { name: "Yatırım Hareketini Düzenle", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Düzenle · Üçüncü Hisse/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Düzenle · / })).toHaveCount(1);
  // An address that names no row answers the same way, where it used to open a new operation's form.
  await page.goto("/helix/investments/operation?id=01a06b2c-0000-7000-8000-000000000000&kind=buy");
  await expect(page.getByText("Yatırım hareketi silindi", { exact: true })).toBeVisible();
  await expect(page).not.toHaveURL(/operation/);
  // Opened by its address the product screen has no form to go back to: it opens one, on the product it saved.
  await page.goto("/helix/investments/product?next=buy");
  await page.getByRole("radio", { name: "Borsa", exact: true }).click();
  await enterValue(page.getByRole("textbox", { name: "Ürün adı", exact: true }), "Dördüncü Hisse");
  await page.getByRole("button", { name: "Ürünü Kaydet", exact: true }).click();
  await expect(page).toHaveURL(/investments\/operation/);
  await expect(product).toContainText("Dördüncü Hisse");
});

test("a later expense stays before incomes in the financial table", async ({ page }) => {
  await onboard(page);
  await page.goto("/helix/columns-editor");
  await page.getByRole("textbox", { name: "Kalem adı", exact: true }).fill("Sonradan eklenen gider");
  await page.getByRole("button", { name: "Ekle", exact: true }).click();
  await expect(page.getByRole("button", { name: "Düzenle · Sonradan eklenen gider", exact: true })).toBeVisible();

  await page.goto("/helix/cash-flow");
  await page.getByRole("radio", { name: "Tek ay", exact: true }).click();
  const labels = await page.getByTestId("table-row-label").allTextContents();
  expect(labels.indexOf("Sonradan eklenen gider")).toBeGreaterThanOrEqual(0);
  expect(labels.indexOf("Maaş")).toBeGreaterThanOrEqual(0);
  expect(labels.indexOf("Sonradan eklenen gider")).toBeLessThan(labels.indexOf("Maaş"));
});

test("deleting an imported column can move its records to a compatible column", async ({ page }) => {
  const errors = collectRuntimeErrors(page);
  await onboard(page);
  await page.goto("/helix/columns-editor");

  for (const name of ["2025 Gider", "2026 Gider"]) {
    await page.getByRole("textbox", { name: "Kalem adı", exact: true }).fill(name);
    await page.getByRole("button", { name: "Ekle", exact: true }).click();
    await expect(page.getByRole("button", { name: `Düzenle · ${name}`, exact: true })).toBeVisible();
  }

  await page.goto("/helix/");
  await addMarketExpense(page, "Taşınacak kayıt", "321,00", "2025 Gider");
  await expect(page.getByText(/321,00/u).filter({ visible: true }).first()).toBeVisible();
  await page.goto("/helix/columns-editor");

  await page.getByRole("button", { name: "Sil · 2025 Gider", exact: true }).click();
  const resolution = page.getByRole("dialog", { name: "“2025 Gider” Kalemini Sil", exact: true });
  await expect(resolution).toBeVisible();
  await expect(resolution.getByText(/bağlı 1 kayıt var/)).toBeVisible();
  await resolution.getByRole("radio", { name: "2026 Gider", exact: true }).click();
  await resolution.getByRole("button", { name: "Sil", exact: true }).click();
  await expect(resolution).toHaveCount(0);

  await page.goto("/helix/cash-flow");
  await expect(page.getByText("2026 Gider", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("2025 Gider", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/321,00/u).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("a column with only transactions can be deleted and left uncategorized", async ({ page }) => {
  const errors = collectRuntimeErrors(page);
  // Phone width puts the trash icon below the fold; the resolution once rendered ~2000px above the viewport.
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);
  await page.goto("/helix/columns-editor");
  await page.getByRole("textbox", { name: "Kalem adı", exact: true }).fill("Dernek Aidatı");
  await page.getByRole("button", { name: "Ekle", exact: true }).click();
  await expect(page.getByRole("button", { name: "Düzenle · Dernek Aidatı", exact: true })).toBeVisible();

  await page.goto("/helix/");
  await addMarketExpense(page, "Aidat", "150,00", "Dernek Aidatı");
  await page.goto("/helix/columns-editor");

  const trash = page.getByRole("button", { name: "Sil · Dernek Aidatı", exact: true });
  await trash.scrollIntoViewIfNeeded();
  await trash.click();
  const resolution = page.getByRole("dialog", { name: "“Dernek Aidatı” Kalemini Sil", exact: true });
  await expect(resolution).toBeVisible();
  const sheetBox = await resolution.boundingBox();
  expect(sheetBox, "the resolution sheet is laid out").not.toBeNull();
  expect(sheetBox!.y, "the sheet lands inside the viewport, not above it").toBeGreaterThan(-1);
  expect(sheetBox!.y, "the sheet lands inside the viewport, not below it").toBeLessThan(844);
  // "Kalemi boş bırak" is preselected when nothing else is compatible.
  await expect(resolution.getByRole("radio", { name: "Kalemi boş bırak", exact: true })).toHaveAttribute("aria-checked", "true");
  await resolution.getByRole("button", { name: "Sil", exact: true }).click();
  await expect(resolution).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Düzenle · Dernek Aidatı", exact: true })).toHaveCount(0);

  await page.goto("/helix/cash-flow");
  await expect(page.getByText(/150,00/u).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("deleting one of two identically-named columns still offers the other as a merge target", async ({ page }) => {
  const errors = collectRuntimeErrors(page);
  await onboard(page);
  await page.goto("/helix/columns-editor");
  const addField = page.getByRole("textbox", { name: "Kalem adı", exact: true });
  const addButton = page.getByRole("button", { name: "Ekle", exact: true });
  for (let i = 0; i < 2; i += 1) {
    await addField.fill("Market Alışverişi");
    await addButton.click();
    await expect(page.getByRole("button", { name: "Düzenle · Market Alışverişi", exact: true })).toHaveCount(i + 1);
  }

  await page.goto("/helix/");
  await openCashFlow(page);
  await onFocusedScreen(page.getByRole("button", { name: "İşlem Ekle", exact: true })).click();
  await page.getByRole("textbox", { name: "Tutar · TRY", exact: true }).fill("75,00");
  await page.getByRole("button", { name: "Ne tür bir harcama?", exact: true }).click();
  await page.locator('[aria-modal="true"]').getByRole("radio", { name: "Market Alışverişi", exact: true }).first().click();
  await page.getByRole("button", { name: "Kaydet", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Mali Tablo", exact: true })).toBeVisible();
  await page.goto("/helix/columns-editor");

  await page.getByRole("button", { name: "Sil · Market Alışverişi", exact: true }).first().click();
  const resolution = page.getByRole("dialog", { name: "“Market Alışverişi” Kalemini Sil", exact: true });
  await expect(resolution).toBeVisible();
  // The remaining same-name column is the only compatible target and is auto-selected: the "same name, two years" import case.
  await expect(resolution.getByRole("radio", { name: "Market Alışverişi", exact: true })).toHaveAttribute("aria-checked", "true");
  await resolution.getByRole("button", { name: "Sil", exact: true }).click();
  await expect(resolution).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Düzenle · Market Alışverişi", exact: true })).toHaveCount(1);

  await page.goto("/helix/cash-flow");
  await expect(page.getByText("Market Alışverişi", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/75,00/u).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("row and column pins persist independently", async ({ page }) => {
  const errors = collectRuntimeErrors(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await onboard(page);
  await openCashFlow(page);

  await page.getByRole("radio", { name: "Aylar satırda", exact: true }).click();
  const rowPin = page.getByRole("button", { name: /kolonunu sabitle$/u }).first();
  await expect(rowPin).toBeVisible();
  const rowPinLabel = await rowPin.getAttribute("aria-label");
  expect(rowPinLabel).toBeTruthy();
  await rowPin.click();
  await expect(page.getByRole("button", { name: /kolonunun sabitlemesini kaldır$/u }).first()).toBeVisible();

  await page.getByRole("radio", { name: "Aylar sütunda", exact: true }).click();
  const columnPin = page.getByRole("button", { name: /kolonunu sabitle$/u }).first();
  await expect(columnPin).toBeVisible();
  const columnPinLabel = await columnPin.getAttribute("aria-label");
  expect(columnPinLabel).toBeTruthy();
  await columnPin.click();
  await expect(page.getByRole("button", { name: /kolonunun sabitlemesini kaldır$/u }).first()).toBeVisible();

  await page.getByRole("radio", { name: "Aylar satırda", exact: true }).click();
  const rowUnpinLabel = rowPinLabel!.replace("kolonunu sabitle", "kolonunun sabitlemesini kaldır");
  await expect(page.getByRole("button", { name: rowUnpinLabel, exact: true })).toBeVisible();
  await page.getByRole("radio", { name: "Aylar sütunda", exact: true }).click();
  const columnUnpinLabel = columnPinLabel!.replace("kolonunu sabitle", "kolonunun sabitlemesini kaldır");
  await expect(page.getByRole("button", { name: columnUnpinLabel, exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

// The pinned header was one Pressable whose only action was "unpin", so a pinned month or item
// could not be opened. Both orientations are covered: same component, different `onColumnPress`.
test("a pinned column keeps every action it had while unpinned", async ({ page }) => {
  const errors = collectRuntimeErrors(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await onboard(page);
  await openCashFlow(page);

  await page.getByRole("radio", { name: "Aylar sütunda", exact: true }).click();
  const pin = page.getByRole("button", { name: /kolonunu sabitle$/u }).first();
  const month = (await pin.getAttribute("aria-label"))!.replace(" kolonunu sabitle", "");

  // Baseline, unpinned: the header opens that month's detail screen.
  await page.getByRole("button", { name: month, exact: true }).click();
  await expect(page).toHaveURL(/\/cash-flow\/\d{4}-\d{2}$/u);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Mali Tablo", exact: true })).toBeVisible();

  await page.getByRole("button", { name: `${month} kolonunu sabitle`, exact: true }).click();
  const unpin = page.getByRole("button", { name: `${month} kolonunun sabitlemesini kaldır`, exact: true });
  await expect(unpin).toBeVisible();

  // Pinned: the same header still opens the month, beside a reachable unpin.
  const pinnedHeader = page.getByRole("button", { name: month, exact: true });
  await expect(pinnedHeader).toBeVisible();
  await pinnedHeader.click();
  await expect(page).toHaveURL(/\/cash-flow\/\d{4}-\d{2}$/u);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Mali Tablo", exact: true })).toBeVisible();

  // A pinned column's cells stay editable by pointer AND by keyboard.
  const cell = page.getByRole("button", { name: new RegExp(`^${month} \\d{4}, `, "u") }).first();
  await cell.click();
  await expect(page).toHaveURL(/\/cell-editor\?/u);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Mali Tablo", exact: true })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(`^${month} \\d{4}, `, "u") }).first().focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/cell-editor\?/u);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Mali Tablo", exact: true })).toBeVisible();

  // Row-focused pins the other axis through the same component.
  await page.getByRole("radio", { name: "Aylar satırda", exact: true }).click();
  const itemPin = page.getByRole("button", { name: /kolonunu sabitle$/u }).first();
  const item = (await itemPin.getAttribute("aria-label"))!.replace(" kolonunu sabitle", "");
  await itemPin.click();
  await expect(page.getByRole("button", { name: `${item} kolonunun sabitlemesini kaldır`, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: item, exact: true })).toBeVisible();

  expect(errors).toEqual([]);
});

/** Hold anything on the grid to mark it; the mark is spoken as well as drawn. */
async function longPress(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error("long-press target has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();
}

test("a contextual colour marks a cell, survives a pin, and is announced not merely painted", async ({ page }) => {
  const errors = collectRuntimeErrors(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await onboard(page);
  await openCashFlow(page);
  await page.getByRole("radio", { name: "Aylar sütunda", exact: true }).click();

  const month = monthName(currentMonthKey());
  const year = currentMonthKey().slice(0, 4);
  const cellName = new RegExp(`^${month} ${year}, Market, `, "u");

  await longPress(page, page.getByRole("button", { name: cellName }).first());
  const sheet = page.getByTestId("matrix-color-sheet");
  await expect(sheet).toBeVisible();
  // Four named, theme-owned hues — not a colour wheel.
  for (const name of ["Ödenmedi", "Gecikti", "Kontrol edilmeli", "Ödendi"]) {
    await expect(sheet.getByRole("radio", { name: new RegExp(name, "u") })).toBeVisible();
  }
  await page.getByTestId("matrix-color-orange").click();
  await expect(sheet).toHaveCount(0);

  // Colour is never the only carrier: the mark is in the accessible name.
  const marked = page.getByRole("button", { name: new RegExp(`^${month} ${year}, Market, .*Gecikti olarak işaretli`, "u") });
  await expect(marked).toBeVisible();

  // The mark, the cell's editability and the header's action must survive the move into the fixed rail.
  await page.getByRole("button", { name: `${month} kolonunu sabitle`, exact: true }).click();
  await expect(page.getByRole("button", { name: `${month} kolonunun sabitlemesini kaldır`, exact: true })).toBeVisible();
  const pinnedMarked = page.getByRole("button", { name: new RegExp(`^${month} ${year}, Market, .*Gecikti olarak işaretli`, "u") });
  await expect(pinnedMarked).toBeVisible();
  await pinnedMarked.click();
  await expect(page).toHaveURL(/\/cell-editor\?/u);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Mali Tablo", exact: true })).toBeVisible();

  // Clearing works from the pinned position too, and removes the announcement.
  await longPress(page, page.getByRole("button", { name: new RegExp(`^${month} ${year}, Market, `, "u") }).first());
  await expect(page.getByTestId("matrix-color-sheet")).toBeVisible();
  await page.getByTestId("matrix-color-clear").click();
  await expect(page.getByRole("button", { name: new RegExp("Gecikti olarak işaretli", "u") })).toHaveCount(0);

  expect(errors).toEqual([]);
});

// A colour's name belongs to the colour for the whole account: renaming it renames every marked
// cell, the sheet, the legend and the accessible name ("renkler stabil değil").
test("renaming a mark colour renames every cell already marked with it", async ({ page }) => {
  const errors = collectRuntimeErrors(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await onboard(page);
  await openCashFlow(page);
  await page.getByRole("radio", { name: "Aylar sütunda", exact: true }).click();

  const month = monthName(currentMonthKey());
  const year = currentMonthKey().slice(0, 4);
  const cellName = new RegExp(`^${month} ${year}, Market, `, "u");

  // Mark a cell with the shipped default name.
  await longPress(page, page.getByRole("button", { name: cellName }).first());
  await page.getByTestId("matrix-color-yellow").click();
  await expect(page.getByRole("button", { name: new RegExp("Kontrol edilmeli olarak işaretli", "u") })).toBeVisible();

  // Rename that hue from the sheet.
  await longPress(page, page.getByRole("button", { name: cellName }).first());
  await page.getByRole("button", { name: "Kontrol edilmeli adını değiştir", exact: true }).click();
  const field = page.getByTestId("matrix-color-rename-yellow").getByLabel("Rengin adı");
  await field.fill("Bankaya sorulacak");
  await page.getByTestId("matrix-color-rename-save-yellow").click();

  await expect(page.getByRole("button", { name: new RegExp("Bankaya sorulacak olarak işaretli", "u") })).toBeVisible();
  await expect(page.getByRole("button", { name: new RegExp("Kontrol edilmeli olarak işaretli", "u") })).toHaveCount(0);

  const guide = page.getByTestId("cash-flow-table-details-content");
  if (await guide.count() === 0) {
    await page.getByRole("button", { name: "Mali Tabloyu Okuma Rehberi", exact: true }).click();
  }
  await expect(page.getByTestId("cash-flow-table-details-content")).toContainText("Bankaya sorulacak");
  await expect(page.getByTestId("cash-flow-table-details-content")).not.toContainText("Kontrol edilmeli");

  // It survives a reload: the name is stored, not held in the screen.
  await page.reload();
  await expect(page.getByRole("button", { name: new RegExp("Bankaya sorulacak olarak işaretli", "u") })).toBeVisible();

  expect(errors).toEqual([]);
});

// The pin is drawn inside the header's box, so a wrong-owner hover would light the header
// while the pointer is on the pin; pinning must also move nothing but the column (it lost 1px of height).
test("a column lights as one under the pointer, and pinning moves nothing but the column", async ({ page }) => {
  const errors = collectRuntimeErrors(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await onboard(page);
  await openCashFlow(page);
  await page.getByRole("radio", { name: "Aylar sütunda", exact: true }).click();

  const background = (locator: Locator) =>
    locator.evaluate((element) => getComputedStyle(element as HTMLElement).backgroundColor);
  const transparent = "rgba(0, 0, 0, 0)";

  const month = monthName(currentMonthKey());
  const header = page.getByRole("button", { name: month, exact: true });
  const pin = page.getByRole("button", { name: `${month} kolonunu sabitle`, exact: true });

  await page.mouse.move(0, 0);
  await expect.poll(() => background(header)).toBe(transparent);
  expect(await background(pin)).toBe(transparent);

  // The header lights; the pin inside it does not.
  await header.hover();
  const headerHover = await background(header);
  expect(headerHover).not.toBe(transparent);
  expect(await background(pin)).toBe(transparent);

  // The pin is nested in the header, so crossing into it keeps the whole column lit.
  await pin.hover();
  await expect.poll(() => background(header)).toBe(headerHover);
  expect(await background(pin)).toBe(transparent);

  // Pinning changes where the column is, not how tall.
  const before = await header.boundingBox();
  await pin.click();
  await expect(page.getByRole("button", { name: `${month} kolonunun sabitlemesini kaldır`, exact: true })).toBeVisible();
  const after = await page.getByRole("button", { name: month, exact: true }).boundingBox();
  expect(after?.height).toBe(before?.height);
  expect(after?.y).toBe(before?.y);

  // The pinned rail follows the same rule.
  const pinnedHeader = page.getByRole("button", { name: month, exact: true });
  const unpin = page.getByRole("button", { name: `${month} kolonunun sabitlemesini kaldır`, exact: true });
  await page.mouse.move(0, 0);
  await expect.poll(() => background(pinnedHeader)).toBe(transparent);
  await pinnedHeader.hover();
  const pinnedHover = await background(pinnedHeader);
  expect(pinnedHover).not.toBe(transparent);
  await unpin.hover();
  await expect.poll(() => background(pinnedHeader)).toBe(pinnedHover);
  expect(await background(unpin)).toBe(transparent);
  // One hover token in the product.
  expect(pinnedHover).toBe(headerHover);

  // A pinned column is still the current month.
  const rule = await page.getByRole("button", { name: month, exact: true })
    .evaluate((element) => {
      const box = (element as HTMLElement).parentElement!;
      const style = getComputedStyle(box);
      return { width: style.borderBottomWidth, color: style.borderBottomColor };
    });
  expect(rule.width).toBe("3px");
  expect(rule.color).not.toBe(transparent);

  expect(errors).toEqual([]);
});

// Dragging ASIDE dismisses the bar; a short drag springs back so a mis-touch loses nothing.
test("the confirmation bar can be pushed aside out of the way", async ({ page }) => {
  const errors = collectRuntimeErrors(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);
  await addMarketExpense(page, "E2E kaydırma");

  const bar = page.getByRole("alert").first();
  await expect(bar).toBeVisible();
  const box = await bar.boundingBox();
  if (!box) throw new Error("the confirmation bar has no box");
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

  // A short drag is not a dismissal.
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y, { steps: 4 });
  await page.mouse.up();
  await expect(bar).toBeVisible();

  // A real one is, well inside the bar's own six seconds.
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 160, from.y, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByRole("alert")).toHaveCount(0, { timeout: 3_000 });

  expect(errors).toEqual([]);
});

// The hover fill must reach the card it opens: a fill ending short reads as a fault.
test("the forecast row's lit area ends on its card", async ({ page }) => {
  const errors = collectRuntimeErrors(page);
  await onboard(page);
  await addMarketExpense(page, "E2E tahmin");

  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/helix/");
    const toggle = page.getByTestId("dashboard-forecast-toggle");
    await expect(toggle).toBeVisible();
    const gaps = await toggle.evaluate((element) => {
      const row = element.getBoundingClientRect();
      const card = element.parentElement!.getBoundingClientRect();
      const words = Array.from(element.children).map((child) => child.getBoundingClientRect());
      return {
        above: row.top - card.top,
        below: card.bottom - row.bottom,
        wordsAbove: Math.min(...words.map((box) => box.top)) - row.top,
        wordsBelow: row.bottom - Math.max(...words.map((box) => box.bottom)),
      };
    });
    // Neither bare card beyond the lit band, nor a band that runs past it.
    for (const gap of [gaps.above, gaps.below]) expect(Math.abs(gap), `${viewport.width}px`).toBeLessThanOrEqual(1);
    expect(gaps.wordsAbove, `${viewport.width}px: the row is cramped`).toBeGreaterThanOrEqual(12);
    expect(Math.abs(gaps.wordsAbove - gaps.wordsBelow)).toBeLessThanOrEqual(1);
  }

  expect(errors).toEqual([]);
});

// A `background-color` transition claims interactivity; nothing without a role may carry it.
test("only real controls advertise a hover", async ({ page }) => {
  const errors = collectRuntimeErrors(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await onboard(page);

  for (const route of ["/helix/settings", "/helix/cash-flow", "/helix/"]) {
    await page.goto(route);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    const offenders = await page.evaluate(() =>
      Array.from(document.querySelectorAll("div"))
        .filter((element) => {
          const style = getComputedStyle(element);
          return style.transitionProperty.includes("background-color")
            && element.getAttribute("role") == null
            && element.closest("[role='button'],[role='link'],[role='radio'],[role='tab'],[role='switch'],button") == null;
        })
        .map((element) => element.className)
        .slice(0, 5));
    expect(offenders, `inert containers advertising a hover on ${route}`).toEqual([]);
  }

  expect(errors).toEqual([]);
});

test("the footer keeps a restrained material in both themes", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);

  const readMaterial = () => page.getByRole("tablist").evaluate((element) => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    return {
      background: style.backgroundColor,
      backdrop: style.backdropFilter || style.getPropertyValue("-webkit-backdrop-filter"),
      bottom: box.bottom,
      viewportHeight: window.innerHeight,
    };
  });

  const light = await readMaterial();
  expect(light.background).toMatch(/^rgba\(/);
  // How solid the glass is, is the theme's; what it owes here is that every label reads on it.
  const readable = async (theme: string) => {
    for (const name of ["Durum", "Mali Tablo", "Abonelikler", "Yatırımlar", "Ayarlar"]) {
      const label = page.getByRole("tab", { name, exact: true }).getByText(name, { exact: true });
      expect(await renderedContrast(label, "text"), `${theme} · ${name}`).toBeGreaterThanOrEqual(4.5);
    }
  };
  await readable("light");
  expect(light.backdrop).toContain("blur");
  expect(light.bottom).toBeLessThanOrEqual(light.viewportHeight + 1);

  await page.goto("/helix/settings");
  await page.getByRole("radio", { name: "Koyu", exact: true }).click();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe("dark");
  const dark = await readMaterial();
  expect(dark.background).toMatch(/^rgba\(/);
  await readable("dark");
  expect(dark.backdrop).toContain("blur");
  expect(dark.background).not.toBe(light.background);
  expect(dark.bottom).toBeLessThanOrEqual(dark.viewportHeight + 1);
});

// No desktop rail: it took a column out of the window and doubled the navigation. The bar keeps its
// position and bounded width at every size, and its labels stay opaque over the glass surface.
test("navigation stays a bounded bottom bar at every width", async ({ page }) => {
  await onboard(page);
  await openCashFlow(page);

  const geometry = () => page.getByRole("tablist").evaluate((element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      x: box.x,
      bottom: box.bottom,
      width: box.width,
      height: box.height,
      background: style.backgroundColor,
      backdrop: style.backdropFilter || style.getPropertyValue("-webkit-backdrop-filter"),
    };
  });

  for (const [width, height] of [[390, 844], [768, 1024], [1024, 768], [1440, 900], [1920, 1080]] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole("tab", { name: "Mali Tablo" })).toBeVisible();
    await expect.poll(async () => (await geometry()).width > 0).toBe(true);
    const bar = await geometry();
    expect(bar.width, `the bar runs across the bottom at ${width}`).toBeGreaterThan(bar.height);
    expect(bar.bottom, `the bar stays inside the viewport at ${width}`).toBeLessThanOrEqual(height + 1);
    expect(bar.width, `the bar stays bounded at ${width}`).toBeLessThanOrEqual(560);
    // Content keeps the whole window: nothing stands beside it.
    const heading = await page.getByRole("heading", { name: "Mali Tablo", exact: true }).boundingBox();
    expect(heading!.x, `content is not pushed aside at ${width}`).toBeLessThan(width / 2);
  }

  // Glass: an alpha surface under a blur, with the ink on top at full strength.
  const bar = await geometry();
  const alpha = Number(bar.background.match(/rgba\([^)]*,\s*([\d.]+)\)/)?.[1] ?? "1");
  expect(alpha, "the navigation surface is translucent").toBeLessThan(0.85);
  expect(bar.backdrop).toContain("blur");
  const labelAlpha = await page.getByRole("tab").evaluateAll((tabs) =>
    tabs.flatMap((tab) =>
      Array.from(tab.querySelectorAll("*"))
        .filter((node) => node.textContent?.trim().length && node.children.length === 0)
        .map((node) => ({
          text: node.textContent!.trim(),
          color: getComputedStyle(node as HTMLElement).color,
          opacity: getComputedStyle(node as HTMLElement).opacity,
        })),
    ));
  expect(labelAlpha.length).toBeGreaterThanOrEqual(5);
  for (const label of labelAlpha) {
    expect(label.color, `"${label.text}" must be fully opaque`).not.toMatch(/rgba\([^)]*,\s*0?\.\d+\)/);
    expect(Number(label.opacity), `"${label.text}" must be fully opaque`).toBe(1);
  }

  // Clicking still routes through the library's cancellable tabPress contract.
  await page.getByRole("tab", { name: "Yatırımlar" }).click();
  await expect(page.getByRole("tab", { name: "Yatırımlar", selected: true })).toBeVisible();
});
test("bar-chart amounts stay readable and contained on phone and desktop", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await onboard(page);
  await addMarketExpense(page, "Sütun grafik tutarı", "987.654.321,00");
  // The expense was added from Mali Tablo; Durum behind it is hidden until it is opened.
  await page.getByRole("tab", { name: "Durum" }).click();
  // The part of the hero that names the month's net change, its label over its amount.
  const net = page.getByText("Net değişim", { exact: true }).locator("xpath=../..");
  await expect.poll(() => net.innerText()).toMatch(/(?:Mn|Mr|Tr)/u);
  await expect(currentBalance(page)).toHaveAccessibleName(/(?:Mn|Mr|Tr)$/u);
  await page.getByRole("radio", { name: "Sütun", exact: true }).click();

  for (const width of [320, 390, 1024]) {
    await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
    const labels = page.getByTestId("bar-value-label");
    await expect(labels.first()).toBeVisible();
    const axisLabels = await page.getByTestId("bar-axis-label").allTextContents();
    expect(new Set(axisLabels).size).toBeGreaterThan(2);
    expect(axisLabels.some((label) => !/^[-−]?₺?0(?:[,.]0+)?$/.test(label.trim()))).toBe(true);
    expect(axisLabels.some((label) => /(?:\u00a0|\s)(?:Mn|Mr|Tr)$/u.test(label.trim()))).toBe(true);
    const measurements = await labels.evaluateAll((elements) =>
      elements.map((element) => {
        const box = element.getBoundingClientRect();
        const parent = element.parentElement!.getBoundingClientRect();
        return {
          fontSize: Number.parseFloat(getComputedStyle(element).fontSize),
          contained:
            box.left >= parent.left - 1 &&
            box.right <= parent.right + 1 &&
            box.top >= parent.top - 1 &&
            box.bottom <= parent.bottom + 1 &&
            element.scrollWidth <= element.clientWidth + 1,
        };
      }),
    );
    expect(measurements.every(({ fontSize, contained }) => fontSize >= 14 && contained)).toBe(true);
    const chart = page.getByTestId("bar-chart-frame").first();
    // The frame measures after the viewport changes; assert the settled geometry.
    await expect.poll(() => chart.evaluate((element) => {
      const chartBox = element.getBoundingClientRect();
      const labels = Array.from(element.querySelectorAll<HTMLElement>('[data-testid="bar-axis-label"]'));
      return labels.length > 0 && labels.every((label) => {
        const box = label.getBoundingClientRect();
        return box.left >= chartBox.left - 1 && box.right <= chartBox.right + 1
          && box.top >= chartBox.top - 1 && box.bottom <= chartBox.bottom + 1;
      });
    })).toBe(true);
    expect(await scrollsSideways(page)).toBe(false);
  }
});

test("clicking a table item opens its month-value bars on desktop and mobile", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await onboard(page);
  await addMarketExpense(page, "Aylık bar görünümü", "999.999,99");

  await page.getByRole("button", { name: "Market", exact: true }).click();
  await expect(page).toHaveURL(/\/cash-flow\/item/);
  await expect(page.getByTestId("month-value-bar")).toHaveCount(12);
  await expect(page.getByTestId("month-value-amount").first()).toBeVisible();

  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/helix/cash-flow");
  await page.getByRole("radio", { name: "Aylar sütunda" }).click();
  const matrixValues = page.getByTestId("matrix-value");
  await expect(matrixValues.first()).toBeVisible();
  const matrixGeometry = await matrixValues.evaluateAll((elements) => elements
    .filter((element) => element.textContent?.includes("999"))
    .map((element) => {
      const box = element.getBoundingClientRect();
      const parent = element.parentElement!.getBoundingClientRect();
      return {
        text: element.textContent,
        height: box.height,
        contained: box.left >= parent.left - 1 && box.right <= parent.right + 1 && box.top >= parent.top - 1 && box.bottom <= parent.bottom + 1,
        oneLine: element.scrollHeight <= element.clientHeight + 1,
      };
    }));
  expect(matrixGeometry.length).toBeGreaterThan(0);
  expect(matrixGeometry.every(({ height, contained, oneLine }) => height <= 18 && contained && oneLine)).toBe(true);
  await page.getByRole("link", { name: "Market", exact: true }).click();
  await expect(page).toHaveURL(/\/cash-flow\/item/);
  const bars = page.getByTestId("month-value-bar");
  await expect(bars).toHaveCount(12);
  const barGeometry = await bars.evaluateAll((elements) => elements.map((element) => {
    const box = element.getBoundingClientRect();
    return { width: box.width, height: box.height };
  }));
  expect(barGeometry.every(({ width, height }) => width >= 32 && height >= 6)).toBe(true);
  expect(await scrollsSideways(page)).toBe(false);
  // The records behind the figure, not the whole month.
  await page.getByRole("button", { name: /999\.999/ }).click();
  await expect(page).toHaveURL(/\/cell-editor\?.*categoryId=/);
});

// A chart is drawn at an explicit pixel width, so it can exceed its box: the guess at chrome width
// once asked for 928px inside 740. Measure the container's own scroll width.
test("charts stay inside the box they are drawn in at every desktop width", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await onboard(page);
  await addMarketExpense(page, "Grafik kutusu", "98.765,43");
  await page.getByRole("tab", { name: "Durum" }).click();
  await page.getByRole("radio", { name: "Sütun", exact: true }).click();
  await expect(page.getByTestId("bar-value-label").first()).toBeVisible();

  // 1024: the rail appears; 1180: the dashboard pairs its columns; 1440: a real monitor.
  for (const width of [1024, 1180, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(async () =>
        page.getByTestId("bar-value-label").first().evaluate((label) => {
          const wider: string[] = [];
          // Card, column and screen must all be wide enough for the chart.
          for (let el: Element | null = label; el && el !== document.body; el = el.parentElement) {
            if (!(el instanceof HTMLElement)) continue;
            if (el.scrollWidth > el.clientWidth + 1) wider.push(`${el.scrollWidth}>${el.clientWidth}`);
          }
          return wider;
        }),
      )
      .toEqual([]);
  }
});

test("yearly subscriptions ask for a real renewal date", async ({ page }) => {
  await onboard(page);
  await page.goto("/helix/subscription-form");
  await page.getByRole("radio", { name: "Yıllık", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Sonraki yenileme tarihi/ })).toBeVisible();
  await expect(page.getByText("Ayın kaçında?", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Yıllık ücretin bir sonraki kez alınacağı tarihi seç.", { exact: true })).toBeVisible();
});

test("subscriptions explain recurrence and summarize the next payment path", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);
  await page.goto("/helix/subscription-form");

  await expect(page.getByRole("img", { name: /Aboneliğin Kimliği.*Aylık.*Aylık karşılığı/ })).toBeVisible();
  // One date to read; the one after it is a note, not a second box.
  await expect(page.getByText("Sonraki ödeme", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Ondan sonra: /u)).toBeVisible();
  await page.getByRole("textbox", { name: "Ad", exact: true }).fill("Müzik");
  await pickOption(page, "Ne tür bir harcama?", "Market");
  // Refused at the foot of the page, the save brings back the field it waits for.
  await page.getByRole("button", { name: "Kaydet", exact: true }).click();
  await expect(page.getByText("Tutarı yaz.", { exact: true })).toBeInViewport();
  await page.getByRole("textbox", { name: "Tutar · TRY", exact: true }).fill("199,90");
  await page.getByRole("button", { name: "Kaydet", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Abonelikler", exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: /1 aktif abonelik.*31 günde 1 ödeme.*0 otomatik, 1 elle/ })).toBeVisible();
  await expect(page.getByText("31 günde 1 ödeme · 0 otomatik · 1 elle takip", { exact: true })).toBeVisible();
  // One card: what it costs, then what is next.
  await expect(page.getByTestId("subscription-cost-summary").getByRole("img", { name: /^Aylık maliyet, ₺199,90$/u })).toBeVisible();
  await expect(page.getByText("Aylık maliyet", { exact: true })).toHaveCount(1);
  const titleRow = page.getByRole("heading", { level: 1, name: "Abonelikler", exact: true }).locator("..");
  await expect(titleRow.getByRole("button", { name: "Abonelik Ekle", exact: true })).toBeVisible();
  await expect(page.getByTestId("subscription-payment-stops").getByText("Müzik", { exact: true })).toBeVisible();
  expect(await scrollsSideways(page)).toBe(false);

  await page.setViewportSize({ width: 1200, height: 900 });
  const summary = await page.getByTestId("subscription-cycle-summary").boundingBox();
  expect(summary).not.toBeNull();
  expect(summary!.width).toBeGreaterThan(700);
});

test("variable subscriptions accept the invoice amount from the upcoming calendar", async ({ page }) => {
  const errors = collectRuntimeErrors(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);
  const balanceBeforeSubscription = await currentBalance(page).getAttribute("aria-label");
  await page.goto("/helix/subscription-form");
  await page.getByRole("textbox", { name: "Ad", exact: true }).fill("Elektrik");
  await page.getByRole("textbox", { name: "Tutar · TRY", exact: true }).fill("1.000,00");
  await page.getByRole("switch", { name: "Tutar her ay değişir", exact: true }).click();
  await pickOption(page, "Ne tür bir harcama?", "Market");
  await page.getByRole("button", { name: "Kaydet", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Abonelikler", exact: true })).toBeVisible();
  await page.goto("/helix/");
  await expect(currentBalance(page)).toHaveAttribute("aria-label", balanceBeforeSubscription!);
  await page.getByTestId("dashboard-forecast-toggle").click();
  await expect(page.getByText(/güncel bakiyen bugün için değişmez/)).toBeVisible();

  await page.goto("/helix/upcoming");
  const bill = page.getByText("Elektrik", { exact: true }).first();
  await expect(bill).toBeVisible();
  await expect(page.getByText("Tahmini", { exact: true }).first()).toBeVisible();
  await bill.click();
  const amountSheet = page.getByRole("dialog", { name: "Bu ayın gerçek tutarı", exact: true });
  await expect(amountSheet).toBeVisible();
  const invoiceAmount = page.getByRole("textbox", { name: "Bu ayın gerçek tutarı · TRY", exact: true });
  await invoiceAmount.fill("1.247,50");
  await amountSheet.getByRole("button", { name: "Kaydet", exact: true }).click();
  await expect(amountSheet).toHaveCount(0);
  await expect(page.getByText("Gerçek tutar kaydedildi.", { exact: true })).toBeVisible();
  await expect(page.getByText(/1\.247,50/).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("a variable subscription can be saved with no amount estimate at all", async ({ page }) => {
  const errors = collectRuntimeErrors(page);
  await onboard(page);
  await page.goto("/helix/subscription-form");
  await page.getByRole("textbox", { name: "Ad", exact: true }).fill("Doğalgaz");
  await page.getByRole("switch", { name: "Tutar her ay değişir", exact: true }).click();
  await pickOption(page, "Ne tür bir harcama?", "Market");
  await page.getByRole("button", { name: "Kaydet", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Abonelikler", exact: true })).toBeVisible();
  await expect(page.getByText("Tutar belirtilmedi", { exact: true }).first()).toBeVisible();

  await page.getByRole("button", { name: /Düzenle · Doğalgaz/, exact: true }).click();
  const artwork = page.getByRole("img", { name: /Doğalgaz/ });
  // A variable bill has no monthly/annual equivalent; the preview never draws a ₺0,00.
  await expect(artwork.getByText("Her ay değişir", { exact: true })).toBeVisible();
  await expect(artwork.getByText("Aylık karşılığı", { exact: true })).toHaveCount(0);
  await expect(artwork.getByText("Yıllık karşılığı", { exact: true })).toHaveCount(0);
  await expect(artwork.getByText(/₺/)).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Tahmini tutar · istersen boş bırak · TRY", exact: true })).toHaveValue("");
  expect(errors).toEqual([]);
});

test("a dirty subscription can be dismissed without saving", async ({ page }) => {
  await onboard(page);
  await page.goto("/helix/subscription-form");
  await page.getByRole("textbox", { name: "Ad", exact: true }).fill("Kaydedilmeyecek abonelik");
  await page.getByRole("button", { name: "Geri", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Kaydedilmemiş değişiklikler var", exact: true })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Vazgeç", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/helix\/subscription-form$/);
  await page.getByRole("button", { name: "Vazgeç", exact: true }).click();
  await page.getByRole("button", { name: "Değişiklikleri Sil", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Abonelikler", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/helix\/subscriptions$/);
});

test("a dirty balance correction can be cancelled, cleared and reopened safely", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);
  const amount = () => page.getByRole("textbox", { name: "Gerçek güncel bakiyen", exact: true });
  const back = () => page.getByRole("button", { name: "Geri", exact: true }).first();

  await page.goto("/helix/opening-balance");
  await amount().fill("100");
  await amount().focus();
  await back().click();
  await expect(page.getByRole("dialog")).toContainText("Kaydedilmemiş değişiklikler var");
  await page.getByRole("dialog").getByRole("button", { name: "Vazgeç", exact: true }).click();
  await amount().fill("");
  await back().click();
  await expect(page).toHaveURL(/\/helix\/cash-flow$/);

  // A fresh guard, not a stale confirmation or a transparent overlay eating the next tap.
  await page.goto("/helix/opening-balance");
  await amount().fill("100");
  await back().click();
  await page.getByRole("dialog").getByRole("button", { name: "Değişiklikleri Sil", exact: true }).click();
  await expect(page).toHaveURL(/\/helix\/cash-flow$/);
});

test("a declared balance is remembered, so the drift warning can fire", async ({ page }) => {
  const errors = collectRuntimeErrors(page);
  await onboard(page);

  // Confirm a balance the ledger does not currently show.
  await page.goto("/helix/opening-balance");
  await page.getByRole("textbox", { name: "Gerçek güncel bakiyen", exact: true }).fill("1.000,00");
  // The current-balance block owns the first "Kaydet".
  await page.getByRole("button", { name: "Kaydet", exact: true }).first().click();
  await expect(page.getByText("Bakiye güncellendi", { exact: false }).first()).toBeVisible();

  // The editor stays put after a save, so reach the ledger by route.
  await page.goto("/helix/cash-flow");
  await expect(page.getByRole("heading", { name: "Mali Tablo", exact: true })).toBeVisible();
  await onFocusedScreen(page.getByRole("button", { name: "İşlem Ekle", exact: true })).click();
  await page.getByRole("textbox", { name: "Tutar · TRY", exact: true }).fill("250,00");
  await pickOption(page, "Ne tür bir harcama?", "Market");
  await page.getByRole("button", { name: "Kaydet", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Mali Tablo", exact: true })).toBeVisible();

  // The declaration was missing from the settings decoder, so the warning could never appear.
  await page.getByRole("tab", { name: "Durum", exact: true }).click();
  await expect(page.getByText("Uyuşmuyor", { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("a pushed screen's title is read whole at narrow width", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await onboard(page);
  for (const route of ["/helix/opening-balance", "/helix/subscription-form", "/helix/settings/payment-sources"]) {
    await page.goto(route);
    const title = page.getByRole("heading", { level: 1 }).first();
    await expect(title).toBeVisible();
    const metrics = await title.evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    }));
    // The title has a row to itself and may take a second line; what it may not do is lose a letter.
    expect(metrics.scrollHeight, route).toBeLessThanOrEqual(metrics.clientHeight + 1);
    expect(metrics.scrollWidth, route).toBeLessThanOrEqual(metrics.clientWidth + 1);
  }
});

test("narrow panel headers keep their title clear of status metadata", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await onboard(page);
  await page.goto("/helix/opening-balance");
  const title = page.getByRole("heading", { name: "Gerçek güncel bakiyen", exact: true });
  await expect(title).toBeVisible();
  const metrics = await title.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { height: box.height, lines: Math.round(element.scrollHeight / box.height) };
  });
  expect(metrics.height).toBeLessThanOrEqual(24);
  expect(metrics.lines).toBe(1);
  await expect(page.getByText("Bakiye eşleşiyor", { exact: true })).toBeVisible();
});

test("a single-person workspace keeps assignment optional and compact", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);
  await onFocusedScreen(page.getByRole("button", { name: "İşlem Ekle" })).first().click();

  await expect(page.getByTestId("person-assignment-hint")).toBeVisible();
  await expect(page.getByText(/Sana ait/)).toBeVisible();
  await expect(page.getByText("Kimin harcaması", { exact: true })).toHaveCount(0);
  await page.goto("/helix/settings/persons");
  await expect(page.getByText("Şimdilik yalnızca kendi hesabını izliyorsun.", { exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "Kişi Ekle", exact: true }).fill("Deniz");
  await page.getByRole("button", { name: "Ekle", exact: true }).click();
  await expect(page.getByTestId("persons-workspace-secondary").getByText("Deniz", { exact: true })).toBeVisible();
  await page.goto("/helix/transaction");
  await expect(page.getByText("Kimin harcaması", { exact: true })).toBeVisible();
  await expect(page.getByTestId("person-assignment-hint")).toHaveCount(0);
});

test("wide tools start on one line with equal work areas", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await onboard(page);
  await page.goto("/helix/settings/tools");
  await expect(page.getByRole("heading", { name: "Araçlar", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Hesap Makinesi", exact: true })).toBeVisible();

  const geometry = await page.getByTestId("calculator-workspace").evaluate((workspace) => {
    const calculator = workspace.querySelector<HTMLElement>('[data-testid="calculator-tool"]')!;
    const converter = workspace.querySelector<HTMLElement>('[data-testid="converter-tool"]')!;
    const calculatorBox = calculator.getBoundingClientRect();
    const converterBox = converter.getBoundingClientRect();
    const calculatorCard = calculator.children[1]!.getBoundingClientRect();
    const converterCard = converter.children[1]!.getBoundingClientRect();
    return {
      calculatorTop: calculatorBox.top,
      converterTop: converterBox.top,
      calculatorWidth: calculatorBox.width,
      converterWidth: converterBox.width,
      calculatorCardTop: calculatorCard.top,
      converterCardTop: converterCard.top,
    };
  });

  expect(Math.abs(geometry.calculatorTop - geometry.converterTop)).toBeLessThanOrEqual(1);
  expect(Math.abs(geometry.calculatorCardTop - geometry.converterCardTop)).toBeLessThanOrEqual(1);
  expect(Math.abs(geometry.calculatorWidth - geometry.converterWidth)).toBeLessThanOrEqual(1);
});

// `/transaction?intent=investment-refund` is the wallet transfer from Investments: leaving it untouched must
// not ask to discard (its transfer category is assigned by an effect) nor exit to another tab.
test("leaving the wallet transfer returns to Investments without inventing a draft", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await onboard(page);
  await openInvestmentWorkspace(page, "10.000");

  await page.getByRole("button", { name: "Serbest Bakiyeyi Aktar" }).click();
  await expect(page.getByRole("heading", { name: "Serbest Bakiyeyi Aktar" })).toBeVisible();

  await page.getByRole("button", { name: "Geri", exact: true }).click();
  // No discard dialog: nothing was edited.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Yatırımlar", selected: true })).toBeVisible();
  await expect(page).toHaveURL(/investments/);
});

test("a mistaken investment journal and its selected ledger refund are removed together", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await onboard(page);
  await openInvestmentWorkspace(page, "0");

  await defineProduct(page, "Borsa", "Yanlış ürün");
  await page.getByRole("button", { name: "Sahip Olduğumu Ekle" }).click();
  await enterValue(page.getByRole("textbox", { name: "Miktar / adet · zorunlu", exact: true }), "1");
  await page.getByRole("textbox", { name: "Birim fiyat", exact: true }).fill("100.000");
  await page.getByRole("button", { name: "Mevcut Yatırımı Ekle", exact: true }).click();
  // The tiles answer from the projection, so each step waits for the journal row the last one wrote.
  await expect(page.getByRole("button", { name: /^Düzenle · Yanlış ürün · Mevcut yatırım · / })).toBeVisible();

  await page.getByRole("button", { name: "Satış Yap" }).click();
  await enterValue(page.getByRole("textbox", { name: "Miktar / adet · zorunlu", exact: true }), "1");
  await page.getByRole("textbox", { name: "Birim fiyat", exact: true }).fill("100.000");
  await page.getByRole("button", { name: "Satış Yap", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Düzenle · Yanlış ürün · Satış · / })).toBeVisible();

  await page.getByRole("button", { name: "Serbest Bakiyeyi Aktar" }).click();
  await page.getByRole("button", { name: "Mali Tabloya Aktar", exact: true }).click();

  const deleteButtons = page.getByRole("button", { name: /^Hareketi Sil/ });
  await expect(deleteButtons.first()).toBeVisible();
  const deletes = await deleteButtons
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
  expect(deletes.length).toBeGreaterThan(1);
  expect(new Set(deletes).size).toBe(deletes.length);
  await page.getByRole("button", { name: /^Düzenle · Yanlış ürün/ }).first().click();
  const removeProduct = page.getByRole("button", { name: "Yatırım Ürününü Kaldır", exact: true });
  await expect(removeProduct).toBeVisible();
  const removalRow = page.getByTestId("investment-history-removal-row");
  const measureRemovalRow = () => removalRow.evaluate((element) => {
    const parent = element.parentElement!;
    const box = parent.getBoundingClientRect();
    const { paddingLeft, paddingRight } = getComputedStyle(parent);
    return {
      row: element.getBoundingClientRect().toJSON() as DOMRect,
      // Inside its gutter, which the page's column carries as padding.
      parent: { left: box.left + Number.parseFloat(paddingLeft), right: box.right - Number.parseFloat(paddingRight) },
      hint: element.firstElementChild!.getBoundingClientRect().toJSON() as DOMRect,
      action: element.lastElementChild!.getBoundingClientRect().toJSON() as DOMRect,
    };
  });
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }] as const) {
    await page.setViewportSize(viewport);
    await expect(removalRow).toBeVisible();
    const geometry = await measureRemovalRow();
    expect(Math.abs(geometry.row.left - geometry.parent.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry.row.right - geometry.parent.right)).toBeLessThanOrEqual(1);
    expect(geometry.hint.left).toBeGreaterThanOrEqual(geometry.row.left - 1);
    expect(geometry.hint.right).toBeLessThanOrEqual(geometry.action.left);
    expect(geometry.action.right).toBeLessThanOrEqual(geometry.row.right + 1);
    expect(geometry.action.top).toBeGreaterThanOrEqual(geometry.row.top - 1);
    expect(geometry.action.top).toBeLessThanOrEqual(geometry.row.bottom + 1);
  }
  await removeProduct.click();
  await expect(page).toHaveURL(/investments\/correction/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const transfer = page.locator('[data-testid^="investment-correction-transfer-"]');
  await expect(transfer).toHaveCount(1);
  await transfer.click();
  // Said on the page before the press, since a hold asks nothing after it.
  await expect(page.getByText(/seçtiğin 1 Mali Tablo aktarımı kaldırılacak/)).toBeVisible();
  await page.getByRole("button", { name: "Ürünü Tamamen Kaldır", exact: true }).click({ delay: HOLD_MS });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/investments\/?$/);
  await expect(removeProduct).toHaveCount(0);
  await expect(page.getByText("Henüz yatırım ürünü yok", { exact: true })).toBeVisible();
  await expect(page.getByText("Yatırım Hareketleri", { exact: true })).toHaveCount(0);
});

test("investment setup, weighted sale, BES contribution and wallet refund form one flow @cross-browser", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);
  await page.getByRole("tab", { name: "Yatırımlar", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Yatırım Alanını Başlat", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Yatırım Alanını Aç", exact: true }).click();
  // Every MoneyField here uses the calculator seam (Firefox drops controlled keystrokes under CI load);
  // only Firefox-tagged tests pay a click per character.
  await enterAmountViaCalculator(
    page,
    page.getByRole("textbox", { name: "Yatırıma ayırdığın serbest bakiye", exact: true }),
    "10000",
    "10.000,00",
  );
  await page.getByRole("button", { name: "Yatırım Alanını Aç", exact: true }).click();
  await expect(page.getByText("Serbest nakit ve ürün maliyetleri", { exact: true })).toHaveCount(0);
  const addOperation = onFocusedScreen(page.getByRole("button", { name: "İşlem Ekle", exact: true }));
  await expect(addOperation).toBeVisible();

  await defineProduct(page, "Borsa", "SASA");

  await addOperation.click();
  await enterValue(page.getByRole("textbox", { name: "Miktar / adet · zorunlu", exact: true }), "10");
  await enterAmountViaCalculator(
    page,
    page.getByRole("textbox", { name: "Birim fiyat", exact: true }),
    "100",
    "100,00",
  );
  const total = page.getByRole("textbox", { name: "Toplam tutar", exact: true });
  await enterAmountViaCalculator(page, total, "2000", "2.000,00");
  await expect(page.locator("[aria-live]").filter({ hasText: "birbiriyle uyuşmuyor" })).toBeVisible();
  await enterAmountViaCalculator(page, total, "1000", "1.000,00");
  await page.getByRole("button", { name: "Alış Ekle", exact: true }).click();
  await expect(page.getByText("SASA", { exact: true }).filter({ visible: true }).first()).toBeVisible();

  await page.getByRole("button", { name: "Satış Yap" }).click();
  await enterValue(page.getByRole("textbox", { name: "Miktar / adet · zorunlu", exact: true }), "4");
  await enterAmountViaCalculator(
    page,
    page.getByRole("textbox", { name: "Birim fiyat", exact: true }),
    "150",
    "150,00",
  );
  await page.getByRole("button", { name: "Satış Yap", exact: true }).click();
  await expect(page.getByText("₺200,00", { exact: true }).filter({ visible: true }).first()).toBeVisible();

  await defineProduct(page, "BES", "Emeklilik Planım");
  await addOperation.click();
  await pickOption(page, "Ürün", "Emeklilik Planım · BES");
  await page.getByRole("radio", { name: "Yalnız katkı tutarı", exact: true }).click();
  await enterAmountViaCalculator(
    page,
    page.getByRole("textbox", { name: "Toplam katkı · zorunlu", exact: true }),
    "500",
    "500,00",
  );
  await page.getByRole("button", { name: "BES Katkısı Ekle", exact: true }).click();
  await expect(page.getByText("Pay bilgisi yok", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Serbest Bakiyeyi Aktar" }).click();
  await page.getByRole("radio", { name: "Bir kısmı", exact: true }).click();
  await enterAmountViaCalculator(
    page,
    page.getByRole("textbox", { name: "Aktarılacak tutar", exact: true }),
    "100",
    "100,00",
  );
  await page.getByRole("button", { name: "Mali Tabloya Aktar", exact: true }).click();
  // Wait for the form to close, not for a screen: `router.back()` lands on Investments or the dashboard
  // depending on history depth. The balance is asserted below on the tab this test lands on.
  await expect(page).not.toHaveURL(/\/transaction/);

  // Every tab stays mounted and a hidden screen answers geometry with its LAST layout, so land on
  // Investments explicitly before resizing.
  await page.getByRole("tab", { name: "Yatırımlar" }).click();
  await expect(page.getByRole("tab", { name: "Yatırımlar", selected: true })).toBeVisible();
  await expect(page.getByTestId("investment-cash-amount").getByRole("img", { name: "Serbest bakiye: ₺9.000,00" })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.getByTestId("investment-distribution-chart")).toBeVisible();
  // Wait for the wide arrangement: the ring is drawn at every breakpoint, so its testID proves nothing.
  await expect
    .poll(async () => page.getByTestId("investment-wallet-summary").evaluate((wallet) => {
      const cash = wallet.querySelector<HTMLElement>('[data-testid="investment-cash-amount"]');
      const chart = wallet.querySelector<HTMLElement>('[data-testid="investment-distribution-chart"]');
      if (!cash || !chart) return false;
      return chart.getBoundingClientRect().left > cash.getBoundingClientRect().right;
    }), "the hero has to settle into its side-by-side arrangement")
    .toBe(true);
  const walletGeometry = await page.getByTestId("investment-wallet-summary").evaluate((wallet) => {
    const cash = wallet.querySelector<HTMLElement>('[data-testid="investment-cash-amount"]')!;
    const transfers = wallet.querySelector<HTMLElement>('[data-testid="investment-transfer-summary"]')!;
    const metrics = wallet.querySelector<HTMLElement>('[data-testid="investment-portfolio-metrics"]')!;
    const chart = wallet.querySelector<HTMLElement>('[data-testid="investment-distribution-chart"]')!;
    const box = (element: HTMLElement) => element.getBoundingClientRect().toJSON() as DOMRect;
    return { cash: box(cash), transfers: box(transfers), metrics: box(metrics), chart: box(chart) };
  });
  expect(walletGeometry.chart.left).toBeGreaterThan(walletGeometry.cash.right);
  expect(walletGeometry.chart.width).toBeGreaterThan(walletGeometry.cash.width);
  expect(walletGeometry.metrics.left).toBeCloseTo(walletGeometry.cash.left, 0);
  expect(walletGeometry.metrics.top).toBeGreaterThanOrEqual(walletGeometry.transfers.bottom - 1);

  const productItems = page.locator('[data-testid^="investment-products-item-"]');
  const productGeometry = await productItems.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().toJSON() as DOMRect));
  expect(productGeometry.length).toBeGreaterThanOrEqual(2);
  expect(productGeometry.every((box) => Math.abs(box.left - productGeometry[0]!.left) <= 1)).toBe(true);
  expect(productGeometry[1]!.top).toBeGreaterThan(productGeometry[0]!.top);
  await page.getByRole("radio", { name: "Borsa", exact: true }).click();
  await expect(page.locator('[data-testid^="investment-products-item-"]')).toHaveCount(1);
  await page.getByRole("radio", { name: "Tümü", exact: true }).click();
  await expect(page.locator('[data-testid^="investment-products-item-"]')).toHaveCount(2);
});

test("the investment wallet keeps large balances readable at the narrowest phone width", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await onboard(page);
  await openInvestmentWorkspace(page, "987.654.321.000");

  const summary = page.getByTestId("investment-wallet-summary");
  const cash = page.getByTestId("investment-cash-amount");
  await expect(cash.getByRole("img")).toHaveAttribute("aria-label", /^Serbest bakiye: ₺987\.654\s+Mr$/u);
  const geometry = await summary.evaluate((element) => {
    const parent = element.getBoundingClientRect();
    const cashAmount = element.querySelector<HTMLElement>('[data-testid="investment-cash-amount"]')!;
    const amount = cashAmount.getBoundingClientRect();
    const descendantsFit = Array.from(element.querySelectorAll<HTMLElement>("*")).every((child) => {
      const box = child.getBoundingClientRect();
      return box.width === 0 || (box.left >= parent.left - 1 && box.right <= parent.right + 1);
    });
    return {
      parentLeft: parent.left,
      parentRight: parent.right,
      amountLeft: amount.left,
      amountRight: amount.right,
      // The figure is a strip of digits per place: the size is its glyphs', not the box around them.
      amountFontSize: Math.max(...Array.from(cashAmount.querySelectorAll<HTMLElement>("*"), (glyph) => parseFloat(getComputedStyle(glyph).fontSize))),
      descendantsFit,
    };
  });
  expect(geometry.amountLeft).toBeGreaterThanOrEqual(geometry.parentLeft - 1);
  expect(geometry.amountRight).toBeLessThanOrEqual(geometry.parentRight + 1);
  expect(geometry.amountFontSize).toBeGreaterThanOrEqual(24);
  expect(geometry.descendantsFit).toBe(true);
  // The phone draws the same ring as wider breakpoints (no ranked bars), so a holding can be selected.
  const ring = page.getByTestId("investment-distribution-chart");
  await expect(ring).toBeVisible();
  const holding = ring.getByRole("button").first();
  await expect(holding).toBeVisible();
  // Read the lit row: react-native-web emits no `aria-selected` on `role="button"`.
  const fill = async () => holding.evaluate((element) => getComputedStyle(element).backgroundColor);
  // Off the row at both readings: a hovered row previews the lock and fades out, neither of which is the row at rest.
  await page.mouse.move(0, 0);
  const resting = "rgba(0, 0, 0, 0)";
  await expect.poll(fill, "an untouched legend row has no fill").toBe(resting);
  await holding.click();
  await expect.poll(fill, "a locked legend row has to change colour").not.toBe(resting);
  await holding.click();
  await page.mouse.move(0, 0);
  await expect.poll(fill, "pressing it again releases the lock").toBe(resting);
  const actionBand = page.locator('[data-testid="investment-actions"]:visible').first();
  const actions = actionBand.getByRole("button");
  await expect(actions).toHaveCount(4);
  const actionGeometry = await actions.evaluateAll((elements) => elements.map((element) => {
    const box = element.getBoundingClientRect();
    return { left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), width: Math.round(box.width) };
  }));
  // Two by two on a phone, and one row once there is room for four.
  expect(new Set(actionGeometry.map(({ left }) => left)).size).toBe(2);
  expect(new Set(actionGeometry.map(({ top }) => top)).size).toBe(2);
  /** Each row of the grid starts its marks, names and captions on one line. */
  const levelInRows = (tops: number[], perRow: number) =>
    tops.every((top, at) => Math.abs(top - tops[at - (at % perRow)]!) <= 1);
  expect(Math.max(...actionGeometry.map(({ width }) => width)) - Math.min(...actionGeometry.map(({ width }) => width))).toBeLessThanOrEqual(1);
  expect(Math.max(...actionGeometry.map(({ right }) => right))).toBeLessThanOrEqual(320 - 16);

  const bandGeometry = await actionBand.evaluate((element) => {
    const band = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const boxes = (selector: string) => Array.from(element.querySelectorAll<HTMLElement>(selector))
      .map((child) => child.getBoundingClientRect().toJSON() as DOMRect);
    return {
      band: band.toJSON() as DOMRect,
      padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
      icons: boxes('[data-testid="investment-action-icon"]'),
      labels: boxes('[data-testid="investment-action-label"]'),
      captions: boxes('[data-testid="investment-action-caption"]'),
    };
  });
  expect(bandGeometry.padding).toEqual(["0px", "0px", "0px", "0px"]);
  const narrowBandHeight = bandGeometry.band.bottom - bandGeometry.band.top;
  expect(narrowBandHeight).toBeGreaterThan(0);
  expect(levelInRows(bandGeometry.icons.map(({ top }) => top), 2)).toBe(true);
  expect(levelInRows(bandGeometry.labels.map(({ top }) => top), 2)).toBe(true);
  expect(levelInRows(bandGeometry.captions.map(({ top }) => top), 2)).toBe(true);
  expect(actionGeometry[0]!.left).toBeGreaterThanOrEqual(bandGeometry.band.left - 1);
  expect(actionGeometry[actionGeometry.length - 1]!.right).toBeLessThanOrEqual(bandGeometry.band.right + 1);

  const actionTextGeometry = await actions.evaluateAll((elements) => elements.map((element) => {
    const textNodes = Array.from(element.querySelectorAll<HTMLElement>("*"))
      .filter((node) => node.children.length === 0 && node.textContent?.trim())
      .map((node) => ({ text: node.textContent!.trim(), box: node.getBoundingClientRect() }));
    const label = textNodes.find(({ text }) => !text.includes("döner") && !text.includes("düşmez") && !text.includes("yok") && !text.includes("çıkar"));
    const caption = textNodes.find(({ text }) => text.includes("döner") || text.includes("düşmez") || text.includes("yok") || text.includes("çıkar"));
    if (!label || !caption) throw new Error(`Missing investment action text in ${element.getAttribute("aria-label")}`);
    return {
      labelTop: Math.round(label.box.top),
      labelBottom: Math.round(label.box.bottom),
      captionTop: Math.round(caption.box.top),
      captionBottom: Math.round(caption.box.bottom),
    };
  }));
  expect(levelInRows(actionTextGeometry.map(({ labelTop }) => labelTop), 2)).toBe(true);
  expect(levelInRows(actionTextGeometry.map(({ captionTop }) => captionTop), 2)).toBe(true);
  expect(actionTextGeometry.every(({ labelBottom, captionTop }) => labelBottom <= captionTop + 1)).toBe(true);

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect.poll(() => actionBand.evaluate((element) => element.getBoundingClientRect().height)).toBeLessThan(narrowBandHeight);
  const wideBandGeometry = await actionBand.evaluate((element) => {
    const band = element.getBoundingClientRect();
    const boxes = (selector: string) => Array.from(element.querySelectorAll<HTMLElement>(selector)).map((child) => {
      const box = child.getBoundingClientRect();
      return { top: Math.round(box.top), bottom: Math.round(box.bottom) };
    });
    return {
      band: { top: band.top, bottom: band.bottom },
      icons: boxes('[data-testid="investment-action-icon"]'),
      labels: boxes('[data-testid="investment-action-label"]'),
      captions: boxes('[data-testid="investment-action-caption"]'),
    };
  });
  const wideBandHeight = wideBandGeometry.band.bottom - wideBandGeometry.band.top;
  expect(wideBandHeight).toBeLessThan(narrowBandHeight);
  expect(wideBandGeometry.icons.every(({ top }) => top === wideBandGeometry.icons[0]!.top)).toBe(true);
  expect(wideBandGeometry.labels.every(({ top }) => top === wideBandGeometry.labels[0]!.top)).toBe(true);
  expect(wideBandGeometry.captions.every(({ top }) => top === wideBandGeometry.captions[0]!.top)).toBe(true);

  const metricTextGeometry = await page.getByTestId("investment-portfolio-metrics").evaluate((element) => {
    const columns = Array.from(element.children) as HTMLElement[];
    return columns.map((column) => {
      const valueWrapper = column.lastElementChild as HTMLElement | null;
      const value = valueWrapper?.firstElementChild as HTMLElement | null;
      if (!value) throw new Error("Missing investment portfolio metric value");
      const box = value.getBoundingClientRect();
      const wrapperBox = valueWrapper!.getBoundingClientRect();
      return {
        fontSize: Number.parseFloat(getComputedStyle(value).fontSize),
        bottom: Math.round(box.bottom),
        valueHeight: Math.round(box.height),
        wrapperBottom: Math.round(wrapperBox.bottom),
      };
    });
  });
  expect(metricTextGeometry.length).toBeGreaterThanOrEqual(2);
  expect(Math.max(...metricTextGeometry.map(({ fontSize }) => fontSize)) - Math.min(...metricTextGeometry.map(({ fontSize }) => fontSize))).toBeLessThanOrEqual(0.5);
  expect(new Set(metricTextGeometry.map(({ bottom }) => bottom)).size).toBe(1);

  await page.getByRole("button", { name: "Serbest Bakiyeyi Aktar. Mali Tablo'ya çıkar", exact: true }).click();
  const refundAmount = page.getByTestId("investment-refund-cash-amount");
  await expect(refundAmount).toBeVisible();
  const refundGeometry = await refundAmount.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const parent = element.parentElement!.getBoundingClientRect();
    return { left: box.left, right: box.right, parentLeft: parent.left, parentRight: parent.right };
  });
  expect(refundGeometry.left).toBeGreaterThanOrEqual(refundGeometry.parentLeft - 1);
  expect(refundGeometry.right).toBeLessThanOrEqual(refundGeometry.parentRight + 1);
  expect(await scrollsSideways(page)).toBe(false);
});

test("the financial-table tools are one control, one row, at every width", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await onboard(page);
  await page.goto("/helix/cash-flow");

  const titleRow = page.getByRole("heading", { level: 1, name: "Mali Tablo", exact: true }).locator("..");
  await expect(titleRow.getByText(/^\d{4}$/)).toBeVisible();
  await expect(titleRow.getByRole("button", { name: "İşlem Ekle", exact: true })).toHaveCount(0);
  await expect(onFocusedScreen(page.getByRole("button", { name: "İşlem Ekle", exact: true }))).toBeVisible();

  // ONE toolbar at every width: it was six labelled buttons above a tablet and five 9px icon tiles below.
  const toolRow = page.locator("text=/^(Kalemler|Kolonlar|Satırlar|Taksitler|Analiz|Geçmiş Ay|Bakiye|Bakiyemi Düzelt)$/");
  const measure = async () => {
    const tools = page.getByRole("button").filter({ has: toolRow });
    await expect(tools).toHaveCount(5);
    return tools.evaluateAll((elements) =>
      elements.map((element) => {
        const box = element.getBoundingClientRect();
        const caption = element.querySelector("div:last-child") ?? element;
        return {
          top: Math.round(box.top),
          height: Math.round(box.height),
          captionSize: Math.round(Number.parseFloat(getComputedStyle(caption).fontSize)),
        };
      }),
    );
  };

  for (const width of [320, 360, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const strips: number[] = [];
    for (const layout of ["Aylar satırda", "Aylar sütunda", "Tek ay"]) {
      await page.getByRole("radio", { name: layout, exact: true }).click();
      await page.waitForTimeout(150);
      const boxes = await measure();
      expect(new Set(boxes.map(({ top }) => top)).size, `${width}px: one row`).toBe(1);
      expect(new Set(boxes.map(({ height }) => height)).size, `${width}px: one height`).toBe(1);
      expect(boxes[0]!.height, `${width}px: platform minimum`).toBeGreaterThanOrEqual(44);
      // Icon, one 15 px line and the padding: a caption on two lines reads 65.
      expect(boxes[0]!.height, `${width}px, ${layout}: captions on one line`).toBeLessThanOrEqual(52);
      expect(boxes.every((box) => box.captionSize >= 11), `${width}px: legible caption`).toBe(true);
      strips.push(Math.round((await page.getByRole("radiogroup", { name: "Tablo düzeni", exact: true }).boundingBox())!.height));
    }
    expect(new Set(strips).size, `${width}px: the layouts' strip is as tall in each of them`).toBe(1);
    if (width >= 360) expect(strips[0], `${width}px: the layouts on one line`).toBe(44);
  }
});

test("pivoting the financial table resets unrelated offsets and keeps complete columns", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await onboard(page);
  await page.goto("/helix/cash-flow");

  // A phone opens on one month; the column view is a choice away.
  await expect(page.getByRole("radio", { name: "Tek ay" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("radio", { name: "Aylar sütunda" }).click();
  await expect(page.getByRole("link", { name: "Faturalar", exact: true })).toBeVisible();
  const visibleMonths = await page.getByTestId("table-horizontal-header").getByRole("button").evaluateAll((buttons) => {
    // The scroller is the viewport; a fixed number of parents encoded the wrapper depth.
    const viewport = buttons[0]?.closest('[data-testid="table-horizontal-header"]')?.getBoundingClientRect();
    if (!viewport) return [];
    return buttons
      .map((button) => {
        const box = button.getBoundingClientRect();
        return { name: button.getAttribute("aria-label"), left: box.left, right: box.right };
      })
      .filter(({ name, left, right }) =>
        name != null
        && !name.startsWith("Sabitle")
        && !name.startsWith("Sabitlemeyi kaldır")
        && right > viewport.left
        && left < viewport.right,
      )
      .map(({ name, left, right }) => ({
        name,
        left,
        right,
        viewportLeft: viewport.left,
        viewportRight: viewport.right,
      }));
  });
  expect(visibleMonths.length).toBeGreaterThanOrEqual(2);
  expect(visibleMonths.every(({ left, right, viewportLeft, viewportRight }) =>
    left >= viewportLeft - 1 && right <= viewportRight + 1
  )).toBe(true);
  await page.getByRole("radio", { name: "Aylar satırda" }).click();
  const firstCategory = page.getByRole("button", { name: "Faturalar", exact: true });
  await expect(firstCategory).toBeVisible();
  const box = await firstCategory.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(16);
  expect(box!.x + box!.width).toBeLessThanOrEqual(320 - 16);
});

test("supplementary financial-table details collapse without losing recovery", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await onboard(page);
  await page.goto("/helix/cash-flow");
  await page.getByRole("radio", { name: "Aylar sütunda" }).click();

  const details = page.getByRole("button", { name: "Mali Tabloyu Okuma Rehberi", exact: true });
  const guide = page.getByTestId("cash-flow-table-details-content");
  await expect(details).toBeVisible();
  // Collapsed is unreachable, not absent: the panel stays mounted so it animates, hidden from AT and pointer.
  await expect(guide).toBeHidden();
  // Over the choice of layout, never inside the group it is no answer of nor beside it, where it took its width.
  const pivot = page.getByRole("radiogroup", { name: "Tablo düzeni", exact: true });
  await expect(pivot.getByRole("button", { name: "Mali Tabloyu Okuma Rehberi", exact: true })).toHaveCount(0);
  const [button, strip] = [(await details.boundingBox())!, (await pivot.boundingBox())!];
  expect(button.y + button.height).toBeLessThanOrEqual(strip.y);
  expect(Math.abs(button.x + button.width - (strip.x + strip.width))).toBeLessThanOrEqual(1);
  const table = page.getByTestId("cash-flow-matrix-table");
  const collapsedHeight = (await table.boundingBox())!.height;
  await details.click();
  await expect(guide).toBeVisible();
  await expect.poll(async () => (await table.boundingBox())!.height).toBeLessThan(collapsedHeight - 20);
  const expandedHeight = (await table.boundingBox())!.height;
  expect(collapsedHeight - expandedHeight).toBeGreaterThan(20);
  await details.click();
  await expect(guide).toBeHidden();
  await expect.poll(async () => (await table.boundingBox())!.height).toBeGreaterThanOrEqual(collapsedHeight - 1);
  expect(await scrollsSideways(page)).toBe(false);

  // Closing it survives a reload and a width change.
  await page.reload();
  await expect(page.getByRole("button", { name: "Mali Tabloyu Okuma Rehberi", exact: true })).toBeVisible();
  await expect(guide).toBeHidden();

  await page.setViewportSize({ width: 768, height: 844 });
  await page.goto("/helix/cash-flow");
  const desktopDetails = page.getByRole("button", { name: "Mali Tabloyu Okuma Rehberi", exact: true });
  await expect(desktopDetails).toBeVisible();
  await expect(guide).toBeHidden();
  const desktopTable = page.getByTestId("cash-flow-matrix-table");
  const desktopClosedHeight = (await desktopTable.boundingBox())!.height;
  await desktopDetails.click();
  await expect(guide).toBeVisible();
  await expect.poll(async () => (await desktopTable.boundingBox())!.height).toBeLessThan(desktopClosedHeight - 20);
  await desktopDetails.click();
  await expect(guide).toBeHidden();
});

test("desktop action systems use intentional full-width or single-stream geometry", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await onboard(page);

  await page.goto("/helix/cash-flow");
  const toolbar = page.getByTestId("cash-flow-action-toolbar");
  await expect(toolbar).toBeVisible();
  const toolbarBox = await toolbar.boundingBox();
  const contentBox = await page.getByRole("heading", { level: 1, name: "Mali Tablo", exact: true }).locator("xpath=../..").boundingBox();
  expect(toolbarBox).not.toBeNull();
  expect(contentBox).not.toBeNull();
  expect(toolbarBox!.width).toBeGreaterThanOrEqual(contentBox!.width * 0.9);

  await page.goto("/helix/subscription-form");
  const behavior = page.getByText("Takip ve Otomasyon", { exact: true });
  await expect(behavior).toBeVisible();
  const behaviorCard = behavior.locator("..").locator("..");
  const behaviorBox = await behaviorCard.boundingBox();
  const formBox = await page.getByTestId("subscription-form-workspace").boundingBox();
  expect(behaviorBox).not.toBeNull();
  expect(formBox).not.toBeNull();
  expect(behaviorBox!.width).toBeGreaterThanOrEqual(formBox!.width * 0.9);

  await page.goto("/helix/attention");
  await expect(page.getByText("Bekleyen bir şey yok.", { exact: true })).toBeVisible();
});

test("investment summary keeps financial meaning grouped on phone and desktop", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);
  await page.goto("/helix/investments");
  await page.getByRole("button", { name: "Yatırım Alanını Aç", exact: true }).click();
  await page.getByRole("textbox", { name: "Yatırıma ayırdığın serbest bakiye", exact: true }).fill("100000");
  await page.getByRole("button", { name: "Yatırım Alanını Aç", exact: true }).click();
  await defineProduct(page, "Borsa", "Uzun Vadeli Büyüme Sepeti");
  await onFocusedScreen(page.getByRole("button", { name: "İşlem Ekle", exact: true })).click();
  await pickOption(page, "Ürün", "Uzun Vadeli Büyüme Sepeti · Borsa");
  await enterValue(page.getByRole("textbox", { name: "Miktar / adet · zorunlu", exact: true }), "12");
  await page.getByRole("textbox", { name: "Birim fiyat", exact: true }).fill("1.250");

  const summary = page.getByTestId("investment-operation-summary");
  await expect(summary).toContainText("Uzun Vadeli Büyüme Sepeti");
  await expect(summary).toContainText("İşlem tarihi");
  await expect(summary).toContainText("Bakiye etkisi");
  await expect(summary).toContainText("Hesaplanan toplam");
  const mobileBox = await summary.boundingBox();
  expect(mobileBox).not.toBeNull();
  expect(mobileBox!.x).toBeGreaterThanOrEqual(16);
  expect(mobileBox!.x + mobileBox!.width).toBeLessThanOrEqual(390 - 16);

  await page.setViewportSize({ width: 1440, height: 900 });
  const desktopBox = await summary.boundingBox();
  expect(desktopBox).not.toBeNull();
  expect(desktopBox!.width).toBeGreaterThan(600);
  expect(desktopBox!.x + desktopBox!.width).toBeLessThanOrEqual(1440 - 16);
});

test("month notes use the note content as their marker without a duplicate title", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);
  await addMarketExpense(page, "Not başlığı tekrarlanmamalı");
  await page.goto(`/helix/cash-flow/${currentMonthKey()}`);

  const market = page.getByRole("button", { name: /Market/ }).first();
  await expect(market).toBeVisible();
  await market.click();
  const note = page.getByRole("textbox", { name: "Hücre notu", exact: true });
  await note.fill("Bu içerik başlık yerine görünür.");
  await page.getByRole("button", { name: "Kaydet", exact: true }).last().click();
  await expect(market).toContainText("Bu içerik başlık yerine görünür.");
  expect(await market.getByText("Not", { exact: true }).count()).toBe(0);
});

test("lifecycle confirmations say what goes and what to do first", async ({ page }) => {
  await onboard(page);
  await page.goto("/helix/settings");

  const signOutCard = page.getByTestId("account-sign-out-card");
  const signOutAction = signOutCard.getByTestId("account-sign-out-action");
  await expect(signOutAction).toBeVisible();
  expect((await signOutAction.boundingBox())!.height).toBeLessThan(90);
  const signOutButton = signOutAction.getByRole("button", { name: /Çıkış Yap/ });
  await expect(signOutButton).toBeVisible();

  await signOutButton.click();
  const signOutDialog = page.getByRole("dialog", { name: "Tüm veriler silinecek", exact: true });
  await expect(signOutDialog).toContainText("verilerin yalnızca burada saklanıyor");
  await expect(signOutDialog).toContainText("Önce 'Yedek Oluştur' ile dışa aktarmanı öneririz.");
  await page.getByRole("button", { name: "Vazgeç", exact: true }).click();
  await expect(signOutDialog).toHaveCount(0);

  // A cloud account ends on Account Security (tests/ui/operation-guard.test.ts); this local-only export
  // redirects away from it, so its ending is held here, under the sentence that says what goes.
  const deleteCard = page.getByTestId("account-delete-card");
  await expect(deleteCard).toContainText("Hesap, mali tablo, abonelikler ve ayarlar geri döndürülemeyecek şekilde silinir.");
  // A press too short for a hand is a screen reader's, which cannot hold: it is asked instead, and nothing has gone yet.
  await deleteCard.getByRole("button", { name: "Hesabı Sil", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Hesabı Sil", exact: true })).toContainText("Bu geri alınamaz.");
  await page.getByRole("button", { name: "Vazgeç", exact: true }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/helix/settings");
  await page.getByTestId("account-sign-out-action").getByRole("button", { name: /Çıkış Yap/ }).click();
  const mobileSurface = page.getByRole("dialog", { name: "Tüm veriler silinecek", exact: true });
  await expect(mobileSurface).toBeVisible();
  const mobileBox = await mobileSurface.boundingBox();
  expect(mobileBox).not.toBeNull();
  expect(mobileBox!.x).toBeGreaterThanOrEqual(0);
  expect(mobileBox!.x + mobileBox!.width).toBeLessThanOrEqual(390);
  expect(mobileBox!.y).toBeGreaterThanOrEqual(0);
  expect(mobileBox!.y + mobileBox!.height).toBeLessThanOrEqual(844);
  await expect(mobileSurface.getByRole("button", { name: "Yine de Çık", exact: true })).toBeInViewport({ ratio: 1 });
});

test("empty settings contexts return desktop width to the active editor", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await onboard(page);
  for (const [route, testID] of [
    ["/helix/settings/budgets", "budgets-workspace"],
    ["/helix/settings/computed-columns", "computed-columns-workspace"],
    ["/helix/settings/incomes", "incomes-workspace"],
    ["/helix/settings/payment-sources", "payment-sources-workspace"],
  ] as const) {
    await page.goto(route);
    const workspace = page.getByTestId(testID);
    await expect(workspace).toBeVisible();
    const primary = await workspace.getByTestId(`${testID}-primary`).boundingBox();
    const secondary = await workspace.getByTestId(`${testID}-secondary`).boundingBox();
    expect(primary).not.toBeNull();
    expect(secondary).not.toBeNull();
    expect(Math.abs(primary!.x - secondary!.x)).toBeLessThanOrEqual(2);
  }
});

test("compact financial-table pins stay beside headers and month labels keep breathing room", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await onboard(page);
  await page.goto("/helix/cash-flow");

  const assertPinBesideLabel = async (pinName: string, label: string) => {
    const metrics = await page.getByRole("button", { name: pinName, exact: true }).evaluate((pin, expectedLabel) => {
      const marker = pin.parentElement!;
      const header = marker.parentElement!;
      const labelNode = Array.from(header.querySelectorAll<HTMLElement>(
        '[data-testid="table-column-label"]',
      )).find((node) => node.textContent?.replace(/\u200B/g, "") === expectedLabel)!;
      const pinBox = pin.getBoundingClientRect();
      const headerBox = header.getBoundingClientRect();
      const labelBox = labelNode.getBoundingClientRect();
      return {
        headerHeight: headerBox.height,
        pinRightInset: headerBox.right - pinBox.right,
        pinCenterY: pinBox.top + pinBox.height / 2,
        labelCenterY: labelBox.top + labelBox.height / 2,
      };
    }, label);
    expect(metrics.headerHeight).toBeLessThanOrEqual(56);
    expect(metrics.pinRightInset).toBeLessThanOrEqual(2);
    expect(Math.abs(metrics.pinCenterY - metrics.labelCenterY)).toBeLessThanOrEqual(2);
  };

  await page.getByRole("radio", { name: "Aylar satırda" }).click();
  await assertPinBesideLabel("Faturalar kolonunu sabitle", "Faturalar");
  const billsHeader = await page.getByTestId("table-column-label").filter({ hasText: "Market" }).first().boundingBox();
  expect(billsHeader).not.toBeNull();
  expect(billsHeader!.height).toBeLessThanOrEqual(30);
  // A fresh workspace draws no month before the current one, nor (in December) the next year's: current and next, within the year.
  const monthKey = (offset: number) => addMonthsToKey(currentMonthKey(), offset);
  for (const key of [monthKey(0), monthKey(1)].filter((key) => key.startsWith(currentMonthKey().slice(0, 4)))) {
    const month = monthName(key);
    const metrics = await page.getByRole("link", { name: monthLabel(key), exact: true }).evaluate((row) => {
      const text = row.querySelector<HTMLElement>('[data-testid="table-row-label"]')!;
      const rowBox = row.getBoundingClientRect();
      const textBox = text.getBoundingClientRect();
      return {
        visibleLabel: text.textContent?.replace(/\u200B/g, ""),
        left: textBox.left - rowBox.left,
        right: rowBox.right - textBox.right,
        height: textBox.height,
      };
    });
    expect(metrics.visibleLabel).toBe(month);
    expect(metrics.left).toBeGreaterThanOrEqual(11);
    expect(metrics.right).toBeGreaterThanOrEqual(11);
    expect(metrics.height).toBeLessThanOrEqual(18);
  }

  await page.getByRole("radio", { name: "Aylar sütunda" }).click();
  await assertPinBesideLabel(`${monthName(monthKey(0))} kolonunu sabitle`, monthName(monthKey(0)).slice(0, 3));
});

test("bulk entry holds a nine-digit amount whole and breaks no name inside a word", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);
  await page.goto("/helix/bulk-entry");

  const field = page.getByRole("textbox", { name: /Faturalar/ }).first();
  await field.fill("123.456.789,99");
  await expect(field).toHaveValue("123.456.789,99");
  const fits = await field.evaluate((input: HTMLInputElement) => {
    const label = input.parentElement!.parentElement!.parentElement!.firstElementChild as HTMLElement;
    const word = document.createElement("span");
    word.style.cssText = "position:absolute;white-space:nowrap";
    label.append(word);
    const words = label.textContent!.split(" ").map((text) => {
      word.textContent = text;
      return word.getBoundingClientRect().width;
    });
    word.remove();
    return { amount: input.scrollWidth <= input.clientWidth, name: Math.max(...words) <= label.getBoundingClientRect().width };
  });
  expect(fits).toEqual({ amount: true, name: true });
});

test("shared selection tiles search, toggle and reflow long labels consistently", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/helix/");
  await page.getByRole("button", { name: "Kurulumu Özelleştir", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: /Kredi Kartı/ })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Seçeneklerde ara", exact: true })).toBeVisible();

  await onboard(page);
  await page.goto("/helix/settings/categories");

  const longName = "Kredi kartı tek çekim ödeme planı ve yıllık aidatlar";
  await page.getByRole("button", { name: "Düzenle · Faturalar", exact: true }).click();
  await page.getByRole("textbox", { name: "Düzenle · Faturalar", exact: true }).fill(longName);
  await page.getByRole("button", { name: "Kaydet", exact: true }).click();
  await expect(page.getByRole("button", { name: `Düzenle · ${longName}`, exact: true })).toBeVisible();

  await page.goto("/helix/settings/computed-columns");
  const option = page.getByRole("checkbox", { name: longName, exact: true });
  await expect(option).toHaveAttribute("aria-checked", "false");
  const optionMetrics = await option.evaluate((element, expectedLabel) => {
    const box = element.getBoundingClientRect();
    const label = Array.from(element.querySelectorAll<HTMLElement>("*"))
      .find((child) => child.children.length === 0 && child.textContent?.trim() === expectedLabel);
    return {
      height: box.height,
      contained: label ? label.scrollWidth <= label.clientWidth + 1 : false,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  }, longName);
  expect(optionMetrics.height).toBeGreaterThan(48);
  expect(optionMetrics.contained).toBe(true);
  expect(optionMetrics.pageOverflow).toBeLessThanOrEqual(1);

  await option.click();
  await expect(option).toHaveAttribute("aria-checked", "true");
  const search = page.getByRole("textbox", { name: "Seçeneklerde ara", exact: true });
  await search.fill("aidatlar");
  await expect(option).toBeVisible();
  await search.fill("bulunmayan seçenek");
  await expect(page.getByText("Aramana uyan seçenek yok.", { exact: true })).toBeVisible();

  await page.goto("/helix/workspace-template");
  await expect(page.getByRole("heading", { name: "Önerilen Kalemler", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Zaten Sende Olanlar", exact: true })).toBeVisible();
  const states = await page.getByRole("checkbox").evaluateAll((elements) =>
    elements.map((element) => ({
      disabled: element.getAttribute("aria-disabled") === "true" || (element as HTMLButtonElement).disabled,
      checked: element.getAttribute("aria-checked"),
    })),
  );
  expect(states.some(({ disabled }) => disabled)).toBe(true);
  expect(states.some(({ disabled }) => !disabled)).toBe(true);
  expect(states.every(({ checked }) => checked === "true" || checked === "false")).toBe(true);
});

test("management forms keep their purpose, status and controls visible across themes and target viewports", async ({ page }) => {
  test.setTimeout(180_000);
  await onboard(page);
  const routes = [
    { path: "/helix/settings/payment-sources", heading: "Yöntem Bilgileri", control: "Yöntem adı" },
    { path: "/helix/settings/incomes", heading: "Düzenli Gelir Ekle", control: "Başlık" },
    { path: "/helix/opening-balance", heading: "Gerçek güncel bakiyen", control: "Gerçek güncel bakiyen", status: "Bakiye eşleşiyor" },
  ];
  const viewports = [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1440, height: 900 },
    { width: 844, height: 390 },
  ];

  for (const scheme of ["Açık", "Koyu"]) {
    await page.goto("/helix/settings");
    await page.getByRole("radio", { name: scheme, exact: true }).click();
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(
      scheme === "Açık" ? "light" : "dark",
    );

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      for (const route of routes) {
        await page.goto(route.path);
        await expect(page.getByRole("heading", { name: route.heading, exact: true })).toBeVisible();
        await expect(page.getByRole("textbox", { name: route.control, exact: true })).toBeVisible();
        if (route.status) await expect(page.getByText(route.status, { exact: true })).toBeVisible();
        await expect(page.getByText("Yeni", { exact: true })).toHaveCount(0);
        const layout = await page.evaluate(() => ({
          pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          offscreen: Array.from(document.querySelectorAll<HTMLElement>('[role="button"],[role="radio"],[role="textbox"]'))
            .filter((element) => {
              const box = element.getBoundingClientRect();
              const style = getComputedStyle(element);
              return style.display !== "none" && box.width > 0 && (box.left < -1 || box.right > window.innerWidth + 1);
            })
            .map((element) => element.getAttribute("aria-label") ?? element.textContent?.trim() ?? ""),
        }));
        expect(layout.pageOverflow, `${scheme} ${viewport.width} ${route.path}`).toBeLessThanOrEqual(1);
        expect(layout.offscreen, `${scheme} ${viewport.width} ${route.path}`).toEqual([]);
      }
    }
  }
});

test("financial-table labels and amounts stay inside their cells across widths and realistic names", async ({ page }) => {
  await onboard(page);
  await page.goto("/helix/settings/categories");

  const rename = async (from: string, to: string) => {
    await page.getByRole("button", { name: `Düzenle · ${from}`, exact: true }).click();
    await page.getByRole("textbox", { name: `Düzenle · ${from}`, exact: true }).fill(to);
    await page.getByRole("button", { name: "Kaydet", exact: true }).click();
    await expect(page.getByRole("button", { name: `Düzenle · ${to}`, exact: true })).toBeVisible();
  };
  await rename("Faturalar", "Faturalar ve Aidat Ödemeleri");
  await rename("Ulaşım", "TelekomünikasyonHizmetleri");
  await page.goto("/helix/cash-flow");

  const assertCellContainment = async () => {
    await expect(async () => {
      const result = await page.locator('[data-testid="table-column-label"], [data-testid="table-row-label"], [data-testid="matrix-value"]').evaluateAll((elements) => {
        const overflows: { text: string; kind: string }[] = [];
        let amountMaxHeight = 0;
        for (const element of elements as HTMLElement[]) {
          const text = element.textContent?.trim() ?? "";
          if (!text) continue;
          const box = element.getBoundingClientRect();
          const parent = element.parentElement?.getBoundingClientRect();
          if (!parent) continue;
          const style = getComputedStyle(element);
          // The ledger label may shorten only past three lines: item names are user-authored.
          const deliberateTableClamp =
            element.dataset.testid !== "matrix-value" &&
            style.webkitLineClamp === "3" &&
            Boolean(element.getAttribute("aria-label"));
          const contained =
            box.left >= parent.left - 1 &&
            box.right <= parent.right + 1 &&
            box.top >= parent.top - 1 &&
            box.bottom <= parent.bottom + 1 &&
            (
              (
                element.scrollWidth <= element.clientWidth + 1 &&
                element.scrollHeight <= element.clientHeight + 1
              ) ||
              deliberateTableClamp
            );
          if (!contained) overflows.push({ text, kind: element.dataset.testid ?? "" });
          if (element.dataset.testid === "matrix-value") amountMaxHeight = Math.max(amountMaxHeight, box.height);
        }
        return {
          overflows,
          amountMaxHeight,
          pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(result.overflows).toEqual([]);
      expect(result.amountMaxHeight).toBeLessThanOrEqual(18);
      expect(result.pageOverflow).toBeLessThanOrEqual(1);
    }).toPass({ timeout: 5_000 });
  };

  for (const width of [320, 375, 390, 430, 768, 1024]) {
    await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
    await page.getByRole("radio", { name: "Aylar satırda" }).click();
    await assertCellContainment();
    await page.getByRole("radio", { name: "Aylar sütunda" }).click();
    await assertCellContainment();
    await page.getByRole("radio", { name: "Tek ay" }).click();
    await assertCellContainment();
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("radio", { name: "Aylar sütunda" }).click();
  const shortLabel = page.getByTestId("table-row-label").filter({ hasText: "Market" }).first();
  const longLabel = page.getByTestId("table-row-label").filter({ hasText: "Faturalar ve Aidat Ödemeleri" }).first();
  await expect(shortLabel).toHaveAttribute("aria-label", "Market");
  await expect(longLabel).toHaveAttribute("aria-label", "Faturalar ve Aidat Ödemeleri");
  const labelFlow = await Promise.all([
    shortLabel.evaluate((element) => ({
      clamp: getComputedStyle(element).webkitLineClamp,
      overflows: element.scrollHeight > element.clientHeight + 1,
    })),
    longLabel.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const box = element.getBoundingClientRect();
      return {
        clamp: getComputedStyle(element).webkitLineClamp,
        lines: new Set(
          Array.from(range.getClientRects())
            .filter((rect) => rect.top < box.bottom - 1)
            .map((rect) => Math.round(rect.top)),
        ).size,
      };
    }),
  ]);
  expect(labelFlow[0].overflows).toBe(false);
  // A real item name wraps (two lines once cut "Kredi Kartı Tek Çekim" to "…Çekim tek çe…"); three is
  // past every real name and only bounds one pathological entry.
  expect(labelFlow[1].clamp).toBe("3");
  expect(labelFlow[1].lines).toBeGreaterThan(1);
  const fullyVisible = await longLabel.evaluate(
    (element) => element.scrollHeight <= element.clientHeight + 1,
  );
  expect(fullyVisible).toBe(true);
});

test("settings workspace navigation reflows from one to two columns", async ({ page }) => {
  await onboard(page);
  await page.goto("/helix/settings");
  const links = page.getByTestId("settings-workspace-link");
  await expect(links).toHaveCount(6);
  const toolsLink = page.getByRole("button", { name: /Hızlı Hesaplamalar/ });
  await expect(toolsLink).toHaveCount(1);
  const sectionOrder = await Promise.all(
    [page.getByRole("heading", { name: "Çalışma Alanı", exact: true }), toolsLink, page.getByRole("heading", { name: "Uygulama", exact: true })]
      .map((element) => element.evaluate((node) => node.getBoundingClientRect().top)),
  );
  expect(sectionOrder[0]).toBeLessThan(sectionOrder[1]!);
  expect(sectionOrder[1]).toBeLessThan(sectionOrder[2]!);

  await page.setViewportSize({ width: 320, height: 844 });
  await expect.poll(async () => {
    const phone = await links.evaluateAll((elements) =>
      elements.map((element) => Math.round(element.getBoundingClientRect().left)),
    );
    return new Set(phone).size;
  }).toBe(1);

  await page.setViewportSize({ width: 768, height: 1024 });
  await expect.poll(async () => {
    const left = await links.evaluateAll((elements) =>
      elements.map((element) => Math.round(element.getBoundingClientRect().left)),
    );
    return new Set(left).size;
  }).toBe(2);
  const tablet = await links.evaluateAll((elements) => elements.map((element) => {
    const box = element.getBoundingClientRect();
    return { left: Math.round(box.left), top: Math.round(box.top) };
  }));
  expect(tablet[0]!.top).toBe(tablet[1]!.top);
  expect(await scrollsSideways(page)).toBe(false);
});

test("theme preference keeps browser chrome and native controls in the active scheme", async ({ page }) => {
  await onboard(page);
  await page.goto("/helix/settings");

  const light = page.getByRole("radio", { name: "Açık", exact: true });
  const dark = page.getByRole("radio", { name: "Koyu", exact: true });
  const hex = /^#[\dA-F]{6}$/i;
  /** Every `theme-color` as one value: the shell declares two, and agreeing is the property, not the first one's value. */
  const chrome = async () => {
    const colours = await page.locator('meta[name="theme-color"]').evaluateAll(
      (metas) => [...new Set(metas.map((meta) => meta.getAttribute("content")))],
    );
    return colours.length === 1 ? colours[0] : `disagreed: ${colours.join(", ")}`;
  };
  const rootScheme = () => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);

  // `color-scheme` and the `theme-color` meta settle at their own pace; wait for each separately
  // (reading the meta once after the first failed intermittently on macOS).
  await light.click();
  await expect.poll(rootScheme).toBe("light");
  await expect.poll(chrome).toMatch(hex);
  const lightChrome = await chrome();

  await dark.click();
  await expect.poll(rootScheme).toBe("dark");
  await expect.poll(chrome).not.toBe(lightChrome);
  expect(await chrome()).toMatch(hex);
});

test("disabled primary actions remain readable in every theme", async ({ page }) => {
  await onboard(page);
  for (const palette of ["Amber", "Petrol", "Adaçayı"]) {
    for (const scheme of ["Açık", "Koyu"]) {
      await page.goto("/helix/settings");
      await page.getByRole("radio", { name: palette, exact: true }).click();
      await page.getByRole("radio", { name: scheme, exact: true }).click();
      // A save button is live for a missing field (docs/UI.md §4); the one-field prompt is the primary still disabled while empty.
      await page.goto("/helix/transaction");
      await page.getByRole("button", { name: "Ne tür bir harcama?", exact: true }).click();
      await page.getByRole("button", { name: "Yeni Kalem Ekle", exact: true }).click();
      const add = page.getByRole("button", { name: "Ekle", exact: true });
      await expect(add).toBeDisabled();
      expect(await effectiveControlTextContrast(page, "Ekle"), `${palette} · ${scheme}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test("primary work surfaces reflow without page overflow across the target viewport matrix", async ({ page }) => {
  await onboard(page);
  const viewports = [
    { width: 320, height: 568 },
    { width: 375, height: 667 },
    { width: 390, height: 844 },
    { width: 430, height: 932 },
    { width: 768, height: 1024 },
    { width: 820, height: 1180 },
    { width: 1024, height: 768 },
    { width: 1280, height: 800 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ];
  const routes = ["/helix/", "/helix/cash-flow", "/helix/transaction", "/helix/settings"];

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    for (const route of routes) {
      await page.goto(route);
      await expect.poll(
        () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        `${route} must not create page-level horizontal overflow at ${viewport.width}x${viewport.height}`,
      ).toBeLessThanOrEqual(1);
    }
  }
});

for (const viewport of [{ w: 320, h: 640 }, { w: 390, h: 844 }, { w: 1280, h: 720 }]) {
  test(`the calculator opens under its field and ends inside a ${viewport.w}x${viewport.h} viewport`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.w, height: viewport.h });
    await onboard(page);
    await onFocusedScreen(page.getByRole("button", { name: "İşlem Ekle" })).first().click();
    const mark = page.getByRole("button", { name: /hesap makinesini aç/i }).first();
    await mark.click();
    await page.getByRole("button", { name: "7", exact: true }).click();
    const use = page.getByRole("button", { name: /Kullan/ });
    await expect(use).toBeVisible();
    // The page moves until the pad's last control shows: opened low on a short window it would end past the edge.
    await expect.poll(async () => {
      const box = (await use.boundingBox())!;
      return box.y >= 0 && box.y + box.height <= viewport.h && box.x >= 0 && box.x + box.width <= viewport.w;
    }).toBe(true);
    // Under the field that asked for it, not over it.
    expect((await use.boundingBox())!.y).toBeGreaterThan((await mark.boundingBox())!.y);
    // Escape closes it, as it closed the window the pad used to stand in, and focus returns to what opened it.
    await page.keyboard.press("Escape");
    await expect(use).toHaveCount(0);
    await expect(mark).toBeFocused();
    await expect(page.getByRole("heading", { name: "Yeni İşlem" })).toBeVisible();
  });
}

test("Enter typed on the open calculator works the sum out and leaves the form beneath unsaved", async ({ page }) => {
  await onboard(page);
  await page.goto("/helix/transaction");
  await page.getByRole("textbox", { name: "Tutar · TRY", exact: true }).fill("250");
  await pickOption(page, "Ne tür bir harcama?", "Market");
  await page.getByRole("button", { name: /hesap makinesini aç/i }).first().click();
  const display = page.getByLabel(/^Hesap makinesi ekranı/);
  // Focus on nothing: the form's own Enter shortcut is the one that would answer.
  await display.click();
  await page.keyboard.type("1+1");
  await page.keyboard.press("Enter");
  await expect(display).toHaveAccessibleName(/Hesap makinesi ekranı: 2\b/);
  // A text box keeps its own Enter, and beside an open pad that one saves nothing either: the sum would be left out.
  await page.getByRole("textbox", { name: "Tutar · TRY", exact: true }).press("Enter");
  // A save would have left the form within this wait.
  await page.waitForTimeout(1_000);
  await expect(page.getByRole("heading", { name: "Yeni İşlem" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a wait shows one indicator for its whole duration", async ({ page, context }) => {
  // Hold the SQLite wasm so the app stays in its boot wait.
  await context.route("**/*.wasm", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 9_000));
    await route.continue();
  });
  await page.goto("/helix/");

  // The launch mark is the one indicator: no dots, and no swap part-way (a logo once appeared after a threshold).
  const indicator = page.locator('[role="progressbar"]');
  await expect(indicator).toHaveCount(1);
  await expect(indicator).toHaveAttribute("aria-label", "Açılıyor");
  await expect(indicator.locator("svg")).not.toHaveCount(0);

  const shape = async () => indicator.evaluate((el) => ({
    boxes: el.querySelectorAll("div").length,
    images: el.querySelectorAll("img,svg").length,
  }));
  const first = await shape();

  await page.waitForTimeout(2_500);
  await expect(indicator).toHaveCount(1);
  expect(await shape()).toEqual(first);
});

test("a short boot wait never flashes a loading indicator", async ({ page, context }) => {
  await context.route("**/*.wasm", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    await route.continue();
  });
  await page.goto("/helix/");
  await expect(page.locator('[role="progressbar"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Hemen Kullanmaya Başla/ })).toBeVisible();
});

// One list per day: a day that cannot pair with the other field is not offered, and the two fields keep one baseline.
test("paired card-cycle days keep one baseline and offer only days that pair", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);
  await page.goto("/helix/settings/payment-sources");
  await page.getByRole("radio", { name: "Kredi Kartı" }).click();

  const statement = page.getByRole("button", { name: "Ekstre kesim günü", exact: true });
  const due = page.getByRole("button", { name: "Son ödeme günü", exact: true });
  const baselines = async () => {
    const [a, b] = await Promise.all([statement.boundingBox(), due.boundingBox()]);
    return { statement: Math.round(a!.y), due: Math.round(b!.y) };
  };
  const before = await baselines();
  expect(before.statement, "the paired fields start on one line").toBe(before.due);

  await pickOption(page, "Ekstre kesim günü", "Ayın son günü");
  const after = await baselines();
  expect(after.statement, "choosing a day keeps both fields on one line").toBe(after.due);

  await due.click();
  const modal = page.locator('[aria-modal="true"]');
  // The same day cannot be both: the month end is gone from the due list, and a day that pairs is there.
  await expect(modal.getByRole("radio", { name: "Ayın son günü", exact: true })).toHaveCount(0);
  await expect(modal.getByRole("radio", { name: "Ayın 10. günü", exact: true })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByText(/^Ör\. kesim ayın 15\. günü/)).toBeVisible();
});

// The fill goes to the card's padding LESS `HOVER_GUTTER` (one spacing step, set in `interactionBleed`):
// flush to the edge read as welded, short by `spacing.sm` as a gap nobody chose. Symmetric, small, never to the glyph.
test("a held list row lights its card to a deliberate gutter, not to the glyph", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);
  await page.goto("/helix/settings");

  const row = page.getByRole("button", { name: /^Bakiyemi Düzelt/ }).first();
  await expect(row).toBeVisible();
  const geometry = await row.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const label = el.querySelector("div")!.getBoundingClientRect();
    // The nearest ancestor that paints a surface of its own is the card.
    let card: HTMLElement | null = el.parentElement;
    while (card && getComputedStyle(card).borderRadius === "0px") card = card.parentElement;
    const cardBox = (card ?? el).getBoundingClientRect();
    return {
      left: box.left, right: box.right,
      textLeft: label.left, textRight: label.right,
      cardLeft: cardBox.left, cardRight: cardBox.right,
    };
  });
  expect(geometry.textLeft - geometry.left, "left inset").toBeGreaterThanOrEqual(8);
  expect(geometry.right - geometry.textRight, "right inset").toBeGreaterThanOrEqual(8);
  const leftGap = geometry.left - geometry.cardLeft;
  const rightGap = geometry.cardRight - geometry.right;
  for (const [side, gap] of [["left", leftGap], ["right", rightGap]] as const) {
    expect(gap, `${side} gutter is real`).toBeGreaterThan(2);
    expect(gap, `${side} gutter stays a hairline's width of one scale step`).toBeLessThanOrEqual(6);
  }
  expect(Math.abs(leftGap - rightGap), "the band is centred in its card").toBeLessThanOrEqual(1);
});

// The fill is painted on the pressable, which owns its padding; the box around owns position only (a header
// lit 86x48 of a 134x56 cell). Only the SOLE occupant of a slot is checked: one of five in a row is rightly narrow.
test("a control fills the slot it is the only thing in", async ({ page }) => {
  await onboard(page);
  await openCashFlow(page);
  const offenders = await page.evaluate(() => {
    const found: string[] = [];
    for (const node of Array.from(document.querySelectorAll('[role="button"],[role="radio"],[role="link"]'))) {
      const el = node as HTMLElement;
      const box = el.getBoundingClientRect();
      const parent = el.parentElement;
      if (box.width < 2 || box.height < 2 || !parent) continue;
      const occupants = Array.from(parent.children)
        .filter((child) => child.getBoundingClientRect().width > 1);
      if (occupants.length !== 1) continue;
      const slot = parent.getBoundingClientRect();
      const style = getComputedStyle(parent);
      const inset = (side: "Top" | "Right" | "Bottom" | "Left") =>
        Number.parseFloat(style[`padding${side}` as "paddingTop"] || "0");
      const missingWidth = Math.round(slot.width - inset("Left") - inset("Right") - box.width);
      const missingHeight = Math.round(slot.height - inset("Top") - inset("Bottom") - box.height);
      if (missingWidth <= 1 && missingHeight <= 1) continue;
      const name = (el.getAttribute("aria-label") || el.textContent || "?").trim().slice(0, 30);
      found.push(`${name}: ${Math.round(box.width)}x${Math.round(box.height)} in ${Math.round(slot.width)}x${Math.round(slot.height)}`);
    }
    return found;
  });
  expect(offenders, "a fill that floats inside the box it belongs to").toEqual([]);
});

// react-native-web does not implement `snapToInterval`: a 200px drag rested at 722px on an 87px grid,
// putting the sticky label over an amount and turning ₺14.500,00 into 4.500,00.
test("a dragged ledger rests on a whole month in the browser too", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);
  await openCashFlow(page);
  await page.getByRole("radio", { name: "Aylar sütunda" }).click();
  await expect(page.getByTestId("cash-flow-matrix-table")).toBeVisible();

  const body = page.getByTestId("table-horizontal-body");
  const cellWidth = await page
    .getByTestId("table-column-label")
    .first()
    .evaluate((node) => Math.round((node.parentElement!.parentElement as HTMLElement).getBoundingClientRect().width));
  expect(cellWidth).toBeGreaterThan(0);

  for (const nudge of [37, 129, 214]) {
    await body.evaluate((element, delta) => { element.scrollLeft += delta; }, nudge);
    await expect
      .poll(async () => body.evaluate((element, cell) => {
        const left = Math.round(element.scrollLeft);
        const max = Math.round(element.scrollWidth - element.clientWidth);
        return left % cell === 0 || left === max;
      }, cellWidth), { timeout: 3_000 })
      .toBe(true);
  }
});

// The guide stands beside the track: measured against the two together, the knob was too far left on later segments.
test("the financial-table pivot puts its knob under the option it belongs to", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await onboard(page);
  await openCashFlow(page);

  for (const name of ["Aylar satırda", "Aylar sütunda", "Tek ay"]) {
    const option = page.getByRole("radio", { name, exact: true });
    await expect(option, `the pivot offers "${name}"`).toHaveCount(1);
    await option.click();
    await expect(option).toHaveAttribute("aria-checked", "true");
    await expect
      .poll(async () =>
        option.evaluate((element) => {
          const strip = element.closest<HTMLElement>('[role="radiogroup"]')!;
          const track = strip.getBoundingClientRect();
          // The track itself spans the strip; what stands in it and is narrower is the knob.
          const knob = Array.from(strip.children).find((node) =>
            getComputedStyle(node).position === "absolute" && node.getBoundingClientRect().width < track.width * 0.9);
          if (!knob) return "no knob";
          const box = knob.getBoundingClientRect();
          const seg = element.getBoundingClientRect();
          const off = Math.round(box.left + box.width / 2 - (seg.left + seg.width / 2));
          return Math.abs(off) <= 2 && Math.abs(box.width - seg.width) <= 2 ? "aligned" : `off ${off} width ${Math.round(box.width - seg.width)}`;
        }),
      )
      .toBe("aligned");
  }
});
