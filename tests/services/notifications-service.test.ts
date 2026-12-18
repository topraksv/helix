// The real plan runs over the real schema; the kit's reminders and the key-value store are stand-ins, so what is held here is Helix's own: what rings, what the lock screen shows, and what turning it off takes with it.
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const os = vi.hoisted(() => ({
  calls: [] as string[],
  store: new Map<string, string>(),
  enableAnswer: true,
  failing: null as null | "disable" | "cancel",
  db: null as DatabaseSync | null,
}));

vi.mock("../../src/kit/services/reminders", () => ({
  enableReminders: async (me: string) => {
    os.calls.push(`enable:${me}`);
    return os.enableAnswer;
  },
  disableReminders: async () => {
    os.calls.push("disable");
    if (os.failing === "disable") throw new Error("storage refused");
  },
  cancelReminders: async () => {
    os.calls.push(`cancel:${os.store.get(DETAILS)}`);
    if (os.failing === "cancel") throw new Error("cancel failed");
  },
  savePrivacy: async (hidden: boolean, save: () => Promise<void>) => {
    if (hidden) os.calls.push(`cancel:${os.store.get(DETAILS)}`);
    await save();
  },
  replanReminders: async (me: string) => {
    os.calls.push(`replan:${me}:${os.store.get(DETAILS)}`);
  },
}));
vi.mock("../../src/kit/services/kv", () => ({
  kv: {
    get: async (key: string) => os.store.get(key) ?? null,
    set: async (key: string, value: string) => void os.store.set(key, value),
  },
}));
vi.mock("../../src/kit/db/client", async () => {
  const { sqliteClientMock } = await import("../helpers");
  return sqliteClientMock(() => os.db!);
});
vi.mock("../../src/db/ids", () => ({ newId: () => "id", deterministicId: async (key: string) => key, naturalKeys: {} }));
vi.mock("../../src/sync/engine", () => ({ scheduleSync: () => undefined }));

import { todayISO } from "../../src/domain/calendar";
import { formatMinorCompact } from "../../src/domain/money";
import { dateLabel, tr } from "../../src/i18n/tr";
import { migrationStatements } from "../helpers";

type Service = typeof import("../../src/services/notifications");
type Parts = typeof import("../../src/parts/reminder-parts");

const USER = "notify-user";
const STAMP = "2026-08-01T00:00:00.000Z";
const DETAILS = "helix.notification-details";
const details = (on = true) => os.store.set(DETAILS, String(on));

function run(sql: string, ...args: unknown[]): void {
  os.db!.prepare(sql).run(...(args as never[]));
}

function expected(id: string, direction: "in" | "out", refId: string, dueDate: string, amountMinor: number, extra: { status?: string; estimated?: boolean; deleted?: boolean } = {}): void {
  run(
    `INSERT INTO expected_payments (id, user_id, created_at, updated_at, deleted_at, direction, kind, ref_id, due_date, amount_minor, currency, status, amount_is_estimated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'TRY', ?, ?)`,
    id, USER, STAMP, STAMP, extra.deleted ? STAMP : null, direction, direction === "in" ? "recurring_income" : "subscription",
    refId, dueDate, amountMinor, extra.status ?? "pending", extra.estimated ? 1 : 0,
  );
}

/** Today is 10 August 2026; the horizon therefore ends on 9 September. */
function seed(): void {
  run(`INSERT INTO persons (id, user_id, created_at, updated_at, name, is_self) VALUES ('self', ?, ?, ?, 'Ben', 1)`, USER, STAMP, STAMP);
  run(
    `INSERT INTO subscriptions (id, user_id, created_at, updated_at, name, amount_minor, cycle, billing_day, next_due_date, person_id, is_active, trial_end_date)
     VALUES ('netflix', ?, ?, ?, 'Netflix', 22999, 'monthly', 15, '2026-08-15', 'self', 1, '2026-08-20'),
            ('gym', ?, ?, ?, 'Spor', 90000, 'monthly', 21, '2026-08-21', 'self', 0, '2026-08-21')`,
    USER, STAMP, STAMP, USER, STAMP, STAMP,
  );
  run(
    `INSERT INTO recurring_incomes (id, user_id, created_at, updated_at, name, default_amount_minor, pay_day, person_id)
     VALUES ('salary', ?, ?, ?, 'Maaş', 5000000, 25, 'self')`,
    USER, STAMP, STAMP,
  );
  run(`INSERT INTO settings (id, user_id, created_at, updated_at, key, value) VALUES ('reminder', ?, ?, ?, 'reminder_days', '3')`, USER, STAMP, STAMP);
  expected("today", "out", "netflix", "2026-08-10", 22999, { estimated: true });
  expected("netflix-aug", "out", "netflix", "2026-08-15", 22999);
  expected("salary-aug", "in", "salary", "2026-08-25", 5000000);
  expected("unknown", "out", "ghost", "2026-08-30", 10000);
  expected("horizon-edge", "out", "netflix", "2026-09-09", 22999);
  // Past the horizon, already paid, deleted, and already gone by: none of these remind.
  expected("beyond", "out", "netflix", "2026-09-10", 22999);
  expected("paid", "out", "netflix", "2026-08-18", 22999, { status: "paid" });
  expected("deleted", "out", "netflix", "2026-08-22", 22999, { deleted: true });
  expected("late-income", "in", "salary", "2026-08-05", 5000000);
  expected("late-bill", "out", "netflix", "2026-08-05", 22999);
  run(
    `INSERT INTO installment_plans (id, user_id, created_at, updated_at, title, kind, installment_count, start_month, person_id)
     VALUES ('phone', ?, ?, ?, 'Telefon', 'card_installment', 3, '2026-06', 'self')`,
    USER, STAMP, STAMP,
  );
  const instalment = (id: string, no: number, date: string, status: string) => run(
    `INSERT INTO transactions (id, user_id, created_at, updated_at, type, amount_minor, amount_try_minor, entry_date, effective_date, status, person_id, installment_plan_id, installment_no)
     VALUES (?, ?, ?, ?, 'expense', 10000, 10000, '2026-06-01', ?, ?, 'self', 'phone', ?)`,
    id, USER, STAMP, STAMP, date, status, no,
  );
  instalment("phone-2", 2, "2026-08-27", "pending");
  instalment("phone-3", 3, "2026-08-28", "pending");
}

const amount = (minor: number) => formatMinorCompact(minor, "TRY");
const target = (value: unknown) => ({ helixTarget: value });

/** Every detailed reminder the seed produces, soonest first. */
const DETAILED = [
  ["2026-08-10", tr.notif.dueTitle, tr.notif.dueBody("Netflix", `${tr.subs.estimatedAmount} · ${amount(22999)}`), target({ kind: "expected" })],
  ["2026-08-12", tr.notif.upcomingTitle, tr.notif.upcoming("Netflix", dateLabel("2026-08-15"), amount(22999)), target({ kind: "expected" })],
  ["2026-08-15", tr.notif.dueTitle, tr.notif.dueBody("Netflix", amount(22999)), target({ kind: "expected" })],
  ["2026-08-20", tr.notif.trialTitle, tr.notif.trialBody("Netflix", dateLabel("2026-08-20")), target({ kind: "subscription", id: "netflix" })],
  ["2026-08-25", tr.notif.salaryTitle, tr.notif.salaryBody("Maaş", amount(5000000)), target({ kind: "expected" })],
  ["2026-08-27", tr.notif.upcomingTitle, tr.notif.upcoming(tr.common.paymentFallback, dateLabel("2026-08-30"), amount(10000)), target({ kind: "expected" })],
  ["2026-08-28", tr.notif.lastInstallmentTitle, tr.notif.lastInstallmentBody("Telefon"), target({ kind: "installmentPlan", id: "phone" })],
  ["2026-08-30", tr.notif.dueTitle, tr.notif.dueBody(tr.common.paymentFallback, amount(10000)), target({ kind: "expected" })],
  ["2026-09-06", tr.notif.upcomingTitle, tr.notif.upcoming("Netflix", dateLabel("2026-09-09"), amount(22999)), target({ kind: "expected" })],
  ["2026-09-09", tr.notif.dueTitle, tr.notif.dueBody("Netflix", amount(22999)), target({ kind: "expected" })],
];

describe("what rings", () => {
  let parts: Parts;
  const plan = async () => (await parts.REMINDER_PARTS.plan(USER)).map((notice) => [
    todayISO(notice.at),
    notice.title,
    notice.body,
    notice.data,
  ]);

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 7, 10, 0, 30));
    os.store.clear();
    os.db = new DatabaseSync(":memory:");
    for (const statement of migrationStatements) os.db.exec(statement);
    seed();
    // Device preferences are held per process, so every case starts a fresh one.
    vi.resetModules();
    parts = await import("../../src/parts/reminder-parts");
  });

  afterEach(() => {
    os.db?.close();
    vi.useRealTimers();
  });

  it("plans every reminder due within thirty days, soonest first, at nine, and only those", async () => {
    details();

    expect(await plan()).toEqual(DETAILED);
    expect((await parts.REMINDER_PARTS.plan(USER))[0]!.at.getHours()).toBe(9);
    // Never set, the lead is three days, as the seed's own setting says.
    run("DELETE FROM settings WHERE key = 'reminder_days'");
    expect(await plan()).toEqual(DETAILED);
    const open = os.db;
    os.db = null;
    expect(await parts.REMINDER_PARTS.plan(null)).toEqual([]);
    os.db = open;
  });

  it("keeps names and amounts off the lock screen unless details were chosen, one reminder a day", async () => {
    expected("same-day", "out", "ghost", "2026-08-15", 5000);

    expect(await plan()).toEqual(DETAILED.map(([date]) => [date, tr.notif.privateTitle, tr.notif.privateBody, target({ kind: "expected" })]));
  });

  it("schedules at most sixty, soonest first", async () => {
    details();
    for (let index = 0; index < 40; index += 1) {
      expected(`bulk-${index}`, "out", "ghost", `2026-09-0${1 + (index % 8)}`, 100 + index);
    }

    const dates = (await plan()).map(([date]) => date as string);
    expect(dates).toHaveLength(60);
    expect(dates[0]).toBe("2026-08-10");
    expect([...dates].sort()).toEqual(dates);
  });

  it("warns as many days ahead as the owner chose", async () => {
    details();
    run(`UPDATE settings SET value = '5' WHERE key = 'reminder_days'`);

    const upcoming = (await plan()).filter(([, title]) => title === tr.notif.upcomingTitle).map(([date]) => date);
    expect(upcoming).toEqual(["2026-08-25", "2026-09-04"]);
  });

  it("reminds of today's income, but not ahead of a bill whose warning day is today", async () => {
    details();
    expected("salary-today", "in", "salary", "2026-08-10", 4000000);
    expected("warned-today", "out", "ghost", "2026-08-13", 7000);

    const planned = await plan();
    expect(planned).toContainEqual(["2026-08-10", tr.notif.salaryTitle, tr.notif.salaryBody("Maaş", amount(4000000)), target({ kind: "expected" })]);
    expect(planned.filter(([, , body]) => body === tr.notif.upcoming(tr.common.paymentFallback, dateLabel("2026-08-13"), amount(7000))))
      .toEqual([]);
  });

  it("skips a reminder due at this very minute", async () => {
    details();
    vi.setSystemTime(new Date(2026, 7, 10, 9, 0, 0, 0));

    expect(await plan()).toEqual(DETAILED.slice(1));
  });
});

describe("what turning reminders off, or the details, takes with it", () => {
  let service: Service;

  beforeEach(async () => {
    os.calls.length = 0;
    os.store.clear();
    os.enableAnswer = true;
    os.failing = null;
    vi.resetModules();
    service = await import("../../src/services/notifications");
  });

  it("keeps the detail choice when permission is granted, and takes it back when it is refused", async () => {
    details();
    expect(await service.enableNotifications(USER)).toBe(true);
    expect(os.store.get(DETAILS)).toBe("true");

    os.enableAnswer = false;
    expect(await service.enableNotifications(USER)).toBe(false);
    expect(os.store.get(DETAILS)).toBe("false");
    expect(os.calls).toEqual([`enable:${USER}`, `enable:${USER}`]);
  });

  it("turns the details off with the reminders, even when the device refuses to store the choice", async () => {
    details();
    os.failing = "disable";

    await expect(service.disableNotifications()).rejects.toThrow("storage refused");

    expect(os.calls).toEqual(["disable"]);
    expect(os.store.get(DETAILS)).toBe("false");
  });

  it("clears what is already on the lock screen before a rebuild without details", async () => {
    details();

    await service.updateNotificationDetails(USER, false);

    expect(os.calls, "cancelled while the old choice still stands, replanned under the new one").toEqual(["cancel:true", `replan:${USER}:false`]);

    os.calls.length = 0;
    await service.updateNotificationDetails(USER, true);
    expect(os.calls).toEqual([`replan:${USER}:true`]);
  });

  it("resets the detail choice at an account's close, also when the clear fails", async () => {
    details();
    await service.clearAccountNotifications();
    expect(os.store.get(DETAILS)).toBe("false");

    details();
    os.failing = "cancel";
    await expect(service.clearAccountNotifications()).rejects.toThrow("cancel failed");
    expect(os.store.get(DETAILS)).toBe("false");
  });
});
