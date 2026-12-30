import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createOperationGuard } from "../../src/ui/operation-guard";
import { tr } from "../../src/i18n/tr";

describe("operation guard", () => {
  it("starts only one operation in the same tick and releases after success", async () => {
    const guard = createOperationGuard();
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const operation = vi.fn(async () => hold);

    const first = guard.run(operation);
    const second = await guard.run(operation);

    expect(second).toEqual({ started: false });
    expect(operation).toHaveBeenCalledTimes(1);
    expect(guard.active).toBe(true);

    release();
    await first;
    expect(guard.active).toBe(false);

    const third = await guard.run(async () => "ok");
    expect(third).toEqual({ started: true, value: "ok" });
  });

  it("releases after failure", async () => {
    const guard = createOperationGuard();
    await expect(guard.run(async () => Promise.reject(new Error("failed")))).rejects.toThrow("failed");
    expect(guard.active).toBe(false);
  });
});

describe("operation progress language", () => {
  it("gives every account operation its own meaningful status", () => {
    const labels = [
      tr.auth.restoringData,
      tr.operation.signingOut,
      tr.operation.localSigningOut,
      tr.auth.signOutLocalTitle,
      tr.operation.deletingAccount,
      tr.account.reactivatingBody,
    ];
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels.every((label) => label.trim().length > 0)).toBe(true);
  });

  it("uses one shared caption without repeating a second waiting message", () => {
    const components = readFileSync(join(process.cwd(), "src/ui/components.tsx"), "utf8");
    const rootLayout = readFileSync(join(process.cwd(), "src/app/_layout.tsx"), "utf8");
    const settings = readFileSync(join(process.cwd(), "src/app/(tabs)/settings/index.tsx"), "utf8");

    expect(components.match(/<OperationFlow/g)).toHaveLength(1);
    expect(rootLayout).toContain("<WaitingNotice kind={wait.kind} title={wait.title} message={wait.message} />");
    // Signing out, freezing and deleting all end the session and land on this
    // same view, so each one has to say what it is rather than borrowing the
    // first-pull sentence — and each one names itself in a heading, because a
    // sentence alone left three very different operations looking identical.
    for (const intent of ["sign-out", "local-sign-out", "delete", "freeze"]) {
      expect(rootLayout).toContain(`case "${intent}":`);
    }
    expect(settings).toContain("tr.operation.localSigningOut");
  });

  it("keeps the first-pull wait in the active theme and uses a compact presentation", () => {
    const components = readFileSync(join(process.cwd(), "src/ui/components.tsx"), "utf8");
    const rootLayout = readFileSync(join(process.cwd(), "src/app/_layout.tsx"), "utf8");
    // One theme over the whole root, so the wait and the lock, drawn before any navigator, cannot fall back to the
    // light default and put a white card on a dark page.
    expect(rootLayout.match(/<ThemeContext\.Provider/g)).toHaveLength(1);
    const provided = rootLayout.slice(rootLayout.indexOf("<ThemeContext.Provider value={theme}>"), rootLayout.indexOf("</ThemeContext.Provider>"));
    expect(provided).toContain("<Routes ");
    expect(provided).toContain("<BootNotice ");
    expect(components).toContain('presentation="waiting"');
  });

  it("gives each operation a distinct static visual signature", () => {
    const source = readFileSync(join(process.cwd(), "src/ui/operation-flow.tsx"), "utf8");
    expect(source).toContain('"sign-out": [LogOut, "secondary"]');
    expect(source).toContain('freeze: [Snowflake, "warning"]');
    expect(source).toContain('delete: [Trash, "destructive"]');
    // The signature explains an action BEFORE it starts and stays still; a
    // pre-action surface that pulses reads as work already happening. Motion
    // belongs to the waiting view, which is the one moment something really is
    // running — and it honours Reduce Motion.
    const waiting = source.indexOf("if (waiting) {");
    expect(waiting, "the waiting view must still exist to be checked").toBeGreaterThan(0);
    expect(source.slice(waiting)).toContain("<Animated.View");
    expect(source).toContain("if (reducedMotion) {");
  });

  it("keeps lifecycle entry points quiet and asks before sign-out only when records would be lost", () => {
    const settings = readFileSync(join(process.cwd(), "src/app/(tabs)/settings/index.tsx"), "utf8");
    const accountSecurity = readFileSync(join(process.cwd(), "src/app/account-security.tsx"), "utf8");
    const page = readFileSync(join(process.cwd(), "src/kit/ui/settings-page.tsx"), "utf8");
    expect(page).toContain('testID="account-sign-out-action"');
    // A synced account signs out without a question; the device-loss dialog
    // answers only the session layer's refusal over unsent records.
    const pendingBranch = settings.slice(settings.indexOf('(await leave("sign-out")) !== '));
    expect(pendingBranch).toContain("appConfirm(tr.auth.signOutPendingTitle, ");
    expect(settings.match(/appConfirm\(tr\.auth\.signOut/g), "the local-only wipe and the refusal, nothing else").toHaveLength(2);
    // Deleting a CLOUD account lives beside freezing it — the two ways an
    // account ends belong together rather than a screen apart. A local-only
    // workspace has no Account Security screen at all (no password, no e-mail,
    // nothing to freeze), so its one ending stays in Settings and is gated on
    // exactly that.
    // Held down, then the password: an ending no undo bar could take back is never one tap.
    expect(accountSecurity).toContain("<HoldButton label={tr.account.delete} disabled={freezing} onDone={() => void operationGuard.run(handleDeleteAccount)} />");
    expect(settings).toContain("localAccount={");
    expect(page).toContain("{isSupabaseConfigured ? null : localAccount}");
    const localOnlyDelete = settings.slice(settings.indexOf("localAccount={"));
    expect(localOnlyDelete).toContain("<HoldButton label={tr.account.delete} disabled={signingOut} onDone={() => void operationGuard.run(handleDeleteAccount)} />");
    expect(accountSecurity).toContain("chevron={!freezing && !deleting}");
    expect(accountSecurity).toContain("onPress={freezing || deleting ? undefined :");
  });
});
