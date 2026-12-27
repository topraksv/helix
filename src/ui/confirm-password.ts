import { appError, appPrompt } from "../kit/ui/dialog";
import { tr } from "../i18n/tr";

/** Re-authentication ahead of an ending: true once `verify` took the password; a refusal is said here. */
export async function confirmWithPassword(verify: (password: string) => Promise<string | null>, { body, confirmLabel }: { body: string; confirmLabel: string }): Promise<boolean> {
  const password = await appPrompt(tr.account.confirmPasswordTitle, body, { kind: "password", placeholder: tr.auth.password, confirmLabel });
  if (password == null) return false;
  const refused = await verify(password);
  if (refused) void appError(refused);
  return refused == null;
}
