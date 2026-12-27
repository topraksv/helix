import { appError, appPrompt } from "../kit/ui/dialog";
import { tr } from "../i18n/tr";

/** The last word before an ending: what it does and the password in one dialog. True once `verify` took the password; a refusal is said here. */
export async function confirmWithPassword(verify: (password: string) => Promise<string | null>, { title, body, confirmLabel }: { title: string; body: string; confirmLabel: string }): Promise<boolean> {
  const password = await appPrompt(title, `${body} ${tr.account.passwordToContinue}`, { kind: "password", placeholder: tr.auth.password, confirmLabel });
  if (password == null) return false;
  const refused = await verify(password);
  if (refused) void appError(refused);
  return refused == null;
}
