/**
 * Wiring assertions: that a call really is where the privacy rules need it.
 *
 * Behaviour lives in tests/domain/privacy.test.ts; this file pins wiring.
 * These read SOURCE TEXT, which no behavioural test can do and which no mutant
 * can survive. Under Stryker they read an INSTRUMENTED copy, so the snippets
 * never match and the dry run dies, which is why `vitest.mutation.config.mts`
 * excludes this file. They stay mandatory in the normal gate.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sourceFiles } from "../source-corpus";

const read = (path: string): string => readFileSync(join(process.cwd(), path), "utf8");
const session = read("src/kit/auth/session.ts");
const sessionParts = read("src/parts/session-parts.ts");

describe("account-scoped state and redaction wiring", () => {
  // On web the device-local store is `localStorage`, readable by any script on
  // the origin. Nothing secret may reach it. Static analysis flags the writer
  // because a value derived from `signInWithPassword` lands there — that value
  // is the user's id and e-mail, never session material — so the boundary is
  // asserted here instead of being re-argued by hand each time.
  it("keeps only non-secret device-local values in the key-value store", () => {
    const writes: string[] = [];
    for (const file of sourceFiles("src", { atLeast: 150 })) {
      const text = read(file);
      // kvSwitch and kvList forward their key: that forwarding is the one variable allowed.
      for (const match of text.matchAll(/kv\.set\(\s*([^,]+),/g)) if (!file.endsWith("kit/services/kv.ts") || match[1]!.trim() !== "key") writes.push(match[1]!.trim());
    }
    // Guards the sweep itself: an empty result would pass every assertion below.
    expect(writes.length).toBeGreaterThanOrEqual(10);

    for (const key of writes) {
      expect(key, `kv.set key expression: ${key}`).not.toMatch(/token|password|secret|credential|jwt/i);
    }
    // Every write is either a `helix.`-namespaced literal or one of the named
    // constants declared beside it; nothing dynamic and unreviewed gets in.
    const allowed = /^("helix\.[\w.-]+"|`helix\.[\w.${}]+`|[A-Z][A-Z0-9_]*_KEY)$/;
    for (const key of writes) {
      expect(key, `kv.set key expression: ${key}`).toMatch(allowed);
    }
  });

  /**
   * The same rule, for the key family that survived the entry-default fix.
   *
   * The cash-flow matrix remembers which column is pinned. That reads as a
   * layout preference and is not one: `src/domain/cash-flow-matrix.ts` builds
   * every non-system column key from `category.id` or `column.id`, so the
   * stored value is a row id out of one account's workspace. Asserted against
   * the WRITER's own constants so a renamed key breaks here rather than
   * quietly stopping being cleared.
   */
  it("clears the matrix pin's account-scoped ids with the account", () => {
    const matrix = read("src/app/(tabs)/cash-flow/index.tsx");
    const declared = sessionParts.match(/const MATRIX_PIN_KEYS = \[([^\]]+)\]/)?.[1] ?? "";
    // Every pin key the screen writes, taken from the screen, not retyped here.
    const written = [...matrix.matchAll(/const (?:LEGACY_PIN_KEY|ROW_PIN_KEY|COLUMN_PIN_KEY) = "([^"]+)"/g)]
      .map((match) => match[1]!);
    expect(written).toHaveLength(3);
    for (const key of written) {
      expect(declared, `${key} must be cleared on sign-out`).toContain(`"${key}"`);
    }
    // The pin is only account-scoped because the key IS a row id; if that ever
    // stops being true this test is measuring nothing.
    const domain = read("src/domain/cash-flow-matrix.ts");
    expect(domain).toContain("key: category.id");
  });

  /**
   * Not every `helix.` key is a device preference.
   *
   * The entry form remembers the last used category and payment source so the
   * next transaction starts where the last one ended. Those are ROW IDS from one
   * account's workspace, kept in `localStorage` on web. The reader validates
   * them against the live categories, so the next account never sees them, but
   * left behind they are the previous account's data in a store the session
   * no longer owns.
   */
  it("clears the entry form's account-scoped defaults with the account", () => {
    const form = read("src/app/transaction.tsx");
    // The writer's key shape, resolved for every financial type the form emits.
    expect(form).toContain("kv.set(`helix.last.${entry.entryType}`");
    const declared = sessionParts.match(/const ENTRY_DEFAULT_KEYS = \[([^\]]+)\]/)?.[1] ?? "";
    for (const type of ["income", "expense", "transfer"]) {
      expect(declared, `helix.last.${type} must be cleared on sign-out`).toContain(`"helix.last.${type}"`);
    }
    // The shared session runs `erase` inside every wipe: sign-out, deletion, an ended session, an account switch.
    expect(sessionParts).toMatch(/erase: \[[^\n]*eraseWorkspaceState/);
    // Assert the rule, not the literal: EVERY field the sync status store holds
    // has to be named in the reset. Pinning the exact string made this break on
    // an unrelated but correct change, and — worse — it would have stayed green
    // if a new account-scoped field had been added and left behind.
    const status = read("src/kit/sync/status.ts");
    const storeFields = [
      ...(status.match(/create<SyncStatusStore>\(\(set\) => \(\{([\s\S]*?)\}\)\)/)?.[1] ?? "")
        .matchAll(/^\s{2}(\w+):/gm),
    ].map((match) => match[1]!).filter((field) => field !== "set");
    const reset = session.match(/useSyncStatus\.getState\(\)\.set\(\{([^}]*)\}\)/)?.[1] ?? "";
    expect(storeFields.length).toBeGreaterThanOrEqual(3);
    for (const field of storeFields) {
      expect(reset, `${field} must be reset when the account changes`).toContain(`${field}:`);
    }
  });

  /**
   * The undo bar quotes a real row ("Netflix · Silindi") and its action closes
   * over the account's user id plus a row snapshot, in a module-level store that
   * outlives the screen. Signing out inside its six-second life carried both
   * across the account boundary — and the restore would have written that row
   * into the next account's freshly wiped workspace.
   */
  it("drops the undo bar when the session it belongs to ends", () => {
    const layout = read("src/app/_layout.tsx");
    expect(layout).toContain("useUndo");
    expect(layout).toMatch(/useEffect\(\(\) => \{\s*useUndo\.getState\(\)\.clear\(\);\s*\}, \[userId\]\)/);
  });

  /**
   * A backup is a file: its `user_id` columns are input, not authority. Import
   * stamps the importing account onto every row, so a bundle exported by another
   * account restores as the importer's own data and can never create a row the
   * server would accept as someone else's.
   */
  it("re-owns imported rows instead of trusting the file's user ids", () => {
    const importer = read("src/services/export-import.ts");
    expect(importer).toContain("...fromDbShape(table, raw as Record<string, unknown>), userId");
    // Export is scoped the same way, by the authenticated owner and nothing else.
    expect(importer).toContain("`SELECT * FROM ${table} WHERE user_id = ?`");
  });

  it("keeps account cleanup and notification redaction wired to real boundaries", () => {
    const notifications = read("src/services/notifications.ts");
    // Account switch, explicit sign-out, account deletion and remote session invalidation must each clear stale
    // scheduled previews: the shared session runs `close` on all four.
    expect(sessionParts).toMatch(/close: \[[^\n]*clearAccountNotifications\(true\)/);
    expect(notifications).toContain("privateNotificationContent(detailsEnabled");
    expect(notifications).toContain("tr.notif.privateBody");
    expect(notifications).toContain("else {\n    await clearAccountNotifications();\n    await setNotificationDetailsEnabled(false);");
    expect(notifications).toContain("await clearAccountNotifications(true)");
  });

  /**
   * The tap payload is stored by the OS beside the notification, so it is
   * subject to the same redaction rule as the visible copy. It may carry an
   * identity and nothing else: the amount, the rule name and the date all stay
   * in the body, which `privateNotificationContent` already neutralizes.
   */
  it("keeps the notification tap payload to identity, never financial detail", () => {
    const notifications = read("src/services/notifications.ts");
    expect(notifications).toContain("data: notificationTargetPayload(n.target)");
    expect(notifications).toContain("privateNotificationTarget(detailsEnabled, notification.target)");
    // No planned target may be built from a name or an amount.
    for (const match of notifications.matchAll(/target: \{[^}]*\}/g)) {
      // `<row>.id` is the only legitimate identity expression: `t.name`,
      // `f.title` or an amount would otherwise pass as "an id".
      expect(match[0], "notification target payload").toMatch(
        /^target: \{ kind: "(expected|subscription|installmentPlan)"(, id: \w+\.id)? \}$/,
      );
    }
  });
});
