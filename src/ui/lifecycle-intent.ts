/**
 * What the app is in the middle of doing to the account.
 *
 * Sign-out, freeze and delete all fall back to the root waiting view, which must name the operation rather than "syncing".
 *
 * The guard renders before the navigator and its providers, so this is a module
 * store rather than context: the action records what it is about to do, the
 * waiting view reads it, and it clears itself once the operation resolves.
 */

import { useState, useSyncExternalStore } from "react";
import { useSession } from "../kit/auth/session";
import { isSupabaseConfigured } from "../kit/sync/supabase";
import { tr } from "../i18n/tr";
import type { OperationFlowKind } from "./operation-flow";
import { appConfirm, appError } from "../kit/ui/dialog";

export type LifecycleIntent = Extract<
  OperationFlowKind,
  "sign-out" | "local-sign-out" | "delete" | "freeze" | "reactivate"
>;

let current: LifecycleIntent | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

// An intent outlives the operation that set it, since the waiting view reads it while the session tears down. The
// next session ends it, before anything draws: its first pull would announce the sign-out that came before.
useSession.subscribe((now, before) => {
  if (now.userId && now.userId !== before.userId) clearLifecycleIntent();
});

/** Record what the user just confirmed. Cleared by `clearLifecycleIntent`. */
export function setLifecycleIntent(intent: LifecycleIntent): void {
  current = intent;
  emit();
}

export function clearLifecycleIntent(): void {
  if (current === null) return;
  current = null;
  emit();
}

export function useLifecycleIntent(): LifecycleIntent | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => current,
  );
}

/**
 * Deleting the account, from Settings (a local workspace, asked in a dialog) or Account Security (a cloud account,
 * whose `confirm` asks for the password). The intent outlives the call so the waiting screen can name the operation.
 */
export function useAccountDeletion(confirm = () => appConfirm(tr.account.deleteConfirm1Title, tr.account.deleteConfirm1Body, tr.common.delete)) {
  const { deleteAccount, signOut } = useSession();
  const [deleting, setDeleting] = useState(false);
  const run = async () => {
    if (deleting || !(await confirm())) return;
    setLifecycleIntent("delete");
    setDeleting(true);
    try {
      // A workspace with no account is deleted by emptying the device, which the person has just confirmed.
      const error = isSupabaseConfigured ? await deleteAccount() : await signOut({ force: true });
      if (error) {
        clearLifecycleIntent();
        void appError(error);
      }
    } finally {
      setDeleting(false);
    }
  };
  return { deleting, deleteAccount: run };
}
